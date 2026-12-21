// Datová vrstva. Dvě varianty se stejným rozhraním:
//  - ukázkový režim (data jen v tomto prohlížeči) - když v config.js chybí Firebase,
//  - Firebase (sdílená data pro celou rodinu + push upozornění).

import { completeLogic, skipLogic, undoUpdate, uid, ANYONE, DAY, endOfDay, computeRemindAt, awardsOf, diffAwards,
  recordAwards, baseAwards, penaltyId, penaltyCandidates, penaltyRecord, groupIds } from './logic.js';

export const DEFAULT_SETTINGS = { remindTime: '16:00', remindDay: 0, digestOn: true, digestTime: '15:00', eveningOn: true, eveningTime: '20:00', okres: 'Brno-město', extraOff: [], absences: [], edookit: { enabled: true, map: {} } };

const FB = 'https://www.gstatic.com/firebasejs/10.14.1/';

export async function createStore(cfg, onChange) {
  const forceDemo = new URLSearchParams(location.search).has('demo');
  if (!forceDemo && cfg && cfg.firebase && cfg.firebase.apiKey) {
    return createFirebaseStore(cfg, onChange);
  }
  return createLocalStore(onChange);
}

// Nahradí ID členů (hodnoty i klíče) podle mapy staré -> nové; při shodě klíčů čísla sečte (body), jinak ponechá nové.
export function remapDeep(v, map) {
  if (typeof v === 'string') return v[0] === '+' ? '+' + v.slice(1).split(',').map(x => map[x] || x).join(',') : (map[v] || v);
  if (Array.isArray(v)) {
    const out = v.map(x => remapDeep(x, map));
    return out.every(x => typeof x === 'string') ? [...new Set(out)] : out;
  }
  if (v && typeof v === 'object' && v.constructor === Object) {
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      const nk = map[k] || k;
      const nx = remapDeep(x, map);
      if (nk in out) {
        if (typeof out[nk] === 'number' && typeof nx === 'number') out[nk] += nx;
        else if (!map[k]) out[nk] = nx;  // přednost má hodnota pod novým ID
      } else out[nk] = nx;
    }
    return out;
  }
  return v;
}

// Mimořádné body od rodiče (za aktivitu, známky...), mohou být i záporné
function bonusRecord(a) {
  return { kind: 'bonus', taskId: null, title: a.title, note: '', memberId: a.memberId, byId: a.byId, assigneeId: a.memberId,
    points: a.points, help: null, dueAt: endOfDay(a.doneAt), doneAt: a.doneAt, onTime: true };
}

// Změna záznamu: datum splnění, pomoc, ruční body rodiče (finals = výsledné body dítěte)
function updatedRecord(c, ch, isChild) {
  const x = { ...c };
  if (ch.doneAt !== undefined) { x.doneAt = ch.doneAt; x.onTime = x.kind === 'penalty' ? false : ch.doneAt <= x.dueAt; }
  if (ch.help !== undefined) x.help = ch.help;
  if (ch.memberId !== undefined) {  // jiní účastníci společného úkolu: úpravy bodů nepodílejících se padají
    x.memberId = ch.memberId;
    const ids = groupIds(ch.memberId);
    x.adjust = Object.fromEntries(Object.entries(x.adjust || {}).filter(([id]) => ids.includes(id)));
  }
  if (ch.finals) {
    const base = baseAwards(x, isChild);
    const adjust = { ...(x.adjust || {}) };
    for (const [id, v] of Object.entries(ch.finals)) {
      const d = v - (base[id] || 0);
      if (d) adjust[id] = d; else delete adjust[id];
    }
    x.adjust = adjust;
  }
  x.awards = recordAwards(x, isChild);
  const patch = { awards: x.awards };
  if (ch.doneAt !== undefined) Object.assign(patch, { doneAt: x.doneAt, onTime: x.onTime });
  if (ch.help !== undefined) patch.help = x.help;
  if (ch.finals || ch.memberId !== undefined) patch.adjust = x.adjust;
  if (ch.memberId !== undefined) patch.memberId = x.memberId;
  return { patch, diff: diffAwards(awardsOf(c), x.awards) };
}

function isChildIn(members) {
  return (id) => { const m = (members || []).find(x => x.id === id); return !!m && m.role === 'dite'; };
}

// =====================================================================
// Ukázkový režim
// =====================================================================
function createLocalStore(onChange) {
  const KEY = 'domaci-ukoly-demo-v10';
  let data = null;
  try { data = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* bez úložiště */ }
  if (!data || !data.members) data = demoData();

  const state = { mode: 'demo', authChecked: true, famState: 'ok' };

  function emit(save = true) {
    if (save) { try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* nevadí */ } }
    const me = data.members.find(m => m.id === data.me) || data.members[0];
    Object.assign(state, {
      user: { email: me.email },
      settings: { ...DEFAULT_SETTINGS, ...(data.settings || {}) },
      members: data.members,
      points: data.points,
      prefs: data.prefs || {},
      tasks: data.tasks,
      completions: data.completions,
      rewards: data.rewards,
      redemptions: data.redemptions,
      requests: data.requests || [],
      edookitStudents: data.edookitStudents || [],
      edookitStatus: data.edookitStatus || null,
    });
    onChange(state);
  }

  function addPoints(aw, sign = 1) {
    for (const [id, v] of Object.entries(aw || {})) data.points[id] = (data.points[id] || 0) + sign * v;
  }
  // Při splnění, zrušení nebo změně termínu zaniká srážka za nesplnění daného výskytu
  function dropPenalty(task) {
    const pid = penaltyId(task.id, task.dueAt);
    const p = data.completions.find(x => x.id === pid);
    if (!p) return;
    addPoints(awardsOf(p), -1);
    data.completions = data.completions.filter(x => x.id !== pid);
  }

  const api = {
    state,
    async login() {},
    async logout() {},
    async resetPassword() {},
    demoSwitch(id) { data.me = id; emit(); },
    demoReset() { data = demoData(); emit(); },
    async saveFamily(members) {
      data.members = members;
      data.emails = members.map(m => m.email);
      emit();
    },
    async saveSettings(st) { data.settings = { ...(data.settings || {}), ...st }; emit(); },
    async savePrefs(id, p) { data.prefs = { ...(data.prefs || {}), [id]: p }; emit(); },
    async saveTask(t) {
      if (t.id) {
        const i = data.tasks.findIndex(x => x.id === t.id);
        // Rodič posunul termín úkolu po termínu: srážka za původní termín padá
        if (i >= 0 && t.dueAt && t.dueAt !== data.tasks[i].dueAt && data.tasks[i].dueAt < Date.now()) dropPenalty(data.tasks[i]);
        if (i >= 0) data.tasks[i] = { ...data.tasks[i], ...t };
      } else {
        data.tasks.push({ ...t, id: uid(), createdAt: Date.now() });
      }
      emit();
    },
    async deleteTask(id) { data.tasks = data.tasks.filter(t => t.id !== id); emit(); },
    complete(task, byId, participants, opts) {
      const { upd, completion } = completeLogic(task, byId, isChildIn(data.members), Date.now(), participants, opts);
      const id = uid();
      const i = data.tasks.findIndex(x => x.id === task.id);
      if (i >= 0) data.tasks[i] = { ...data.tasks[i], ...upd };
      dropPenalty(task);
      data.completions.push({ ...completion, id });
      addPoints(completion.awards);
      emit();
      return { id, promise: Promise.resolve() };
    },
    async skip(task, byId) {
      const { upd, rec } = skipLogic(task, byId);
      const i = data.tasks.findIndex(x => x.id === task.id);
      if (i >= 0) data.tasks[i] = { ...data.tasks[i], ...upd };
      dropPenalty(task);
      data.completions.push({ ...rec, id: uid() });
      emit();
    },
    async undo(c) {
      const i = data.tasks.findIndex(x => x.id === c.taskId);
      if (i >= 0 && c.prev) data.tasks[i] = { ...data.tasks[i], ...undoUpdate(c) };
      data.completions = data.completions.filter(x => x.id !== c.id);
      addPoints(awardsOf(c), -1);
      emit();
    },
    async updateCompletion(c, ch) {
      const x = data.completions.find(y => y.id === c.id);
      if (!x) return;
      const { patch, diff } = updatedRecord(x, ch, isChildIn(data.members));
      Object.assign(x, patch);
      addPoints(diff);
      emit();
    },
    penaltySweep() {
      const list = penaltyCandidates(data.tasks, data.completions, isChildIn(data.members));
      if (!list.length) return;
      for (const t of list) {
        const rec = { ...penaltyRecord(t), id: penaltyId(t.id, t.dueAt) };
        rec.awards = recordAwards(rec, isChildIn(data.members));
        data.completions.push(rec);
        addPoints(rec.awards);
      }
      emit();
    },
    async addAdhoc(a) {
      const rec = { id: uid(), kind: 'done', taskId: null, adhoc: true, title: a.title, note: a.note || '', memberId: a.memberId,
        byId: a.byId, assigneeId: a.memberId, points: a.points, help: null, dueAt: endOfDay(a.doneAt), doneAt: a.doneAt, onTime: true };
      rec.awards = recordAwards(rec, isChildIn(data.members));
      data.completions.push(rec);
      addPoints(rec.awards);
      emit();
    },
    async addBonus(a) {
      const rec = bonusRecord(a);
      rec.id = uid();
      rec.awards = recordAwards(rec, isChildIn(data.members));
      data.completions.push(rec);
      addPoints(rec.awards);
      emit();
    },
    async request(type, task, memberId, toDue, reason) {
      (data.requests ||= []).push({ id: uid(), type, taskId: task.id, title: task.title, memberId,
        fromDue: task.dueAt, toDue: toDue || null, reason, status: 'ceka', at: Date.now() });
      emit();
    },
    async resolveRequest(r, status, byId) {
      const x = (data.requests || []).find(y => y.id === r.id);
      if (!x) return;
      Object.assign(x, { status, resolvedBy: byId, resolvedAt: Date.now() });
      const t = data.tasks.find(y => y.id === r.taskId);
      if (status === 'schvaleno' && t) {
        if (r.type === 'skip') return api.skip(t, r.memberId);
        dropPenalty(t);
        Object.assign(t, { dueAt: r.toDue, remindAt: computeRemindAt(r.toDue, t.remind), remindedFor: null, ...(t.source === 'edookit' ? { dueLocked: true } : {}) });
      }
      emit();
    },
    async saveReward(r) {
      if (r.id) {
        const i = data.rewards.findIndex(x => x.id === r.id);
        if (i >= 0) data.rewards[i] = { ...data.rewards[i], ...r };
      } else data.rewards.push({ ...r, id: uid() });
      emit();
    },
    async deleteReward(id) { data.rewards = data.rewards.filter(r => r.id !== id); emit(); },
    async redeem(reward, memberId) {
      data.redemptions.push({ id: uid(), rewardId: reward.id, title: reward.title, icon: reward.icon || 'gift',
        cost: Number(reward.cost) || 0, memberId, status: 'ceka', at: Date.now() });
      emit();
    },
    async resolveRedemption(id, status, byId) {
      const r = data.redemptions.find(x => x.id === id);
      if (r) Object.assign(r, { status, resolvedBy: byId, resolvedAt: Date.now() });
      emit();
    },
    pushAvailable: false,
    async enablePush() { throw new Error('V ukázkovém režimu upozornění nefungují. Začnou chodit po propojení s Firebase.'); },
  };
  setTimeout(() => emit(false), 0);
  return api;
}

function demoData() {
  const now = new Date();
  const at = (dayOffset) => {
    const d = new Date(now);
    d.setDate(d.getDate() + dayOffset);
    return endOfDay(d.getTime());
  };
  const nextWd = (wd) => {
    const d = new Date(now);
    d.setDate(d.getDate() + 1);
    while (d.getDay() !== wd) d.setDate(d.getDate() + 1);
    return endOfDay(d.getTime());
  };
  const members = [
    { id: 'tata', name: 'Táta', email: 'tata@demo.cz', role: 'rodic', gender: 'm', color: '#2563eb' },
    { id: 'mama', name: 'Máma', email: 'mama@demo.cz', role: 'rodic', gender: 'f', color: '#db2777' },
    { id: 'dcera', name: 'Dcera', email: 'dcera@demo.cz', role: 'dite', gender: 'f', color: '#16a34a' },
    { id: 'syn', name: 'Syn', email: 'syn@demo.cz', role: 'dite', gender: 'm', color: '#ea580c' },
  ];
  const T = (o) => {
    const t = { id: uid(), note: '', points: 0, remind: { day: 0, time: '16:00' }, rotation: [], done: false,
      createdBy: 'tata', createdAt: Date.now(), recurrence: { type: 'none' }, ...o };
    t.remindAt = computeRemindAt(t.dueAt, t.remind);
    return t;
  };
  const tasks = [
    T({ title: 'Vynést koš', assigneeId: 'syn', rotation: ['syn', 'dcera'], points: 5,
      dueAt: nextWd(2), recurrence: { type: 'weekly', every: 1, days: [2, 5] } }),
    T({ title: 'Vyložit myčku', assigneeId: 'dcera', rotation: ['dcera', 'syn'], points: 3,
      dueAt: at(0), recurrence: { type: 'daily', every: 1 } }),
    T({ title: 'Vysát obývák a schody', assigneeId: 'syn', points: 10,
      dueAt: nextWd(6), recurrence: { type: 'weekly', every: 1, days: [6] } }),
    T({ title: 'Zalít květiny', assigneeId: 'dcera', points: 4, dueAt: at(-1),
      recurrence: { type: 'daily', every: 3 }, note: 'Pozor, orchidej jen trochu.' }),
    T({ title: 'Uklidit si pokoj', assigneeId: ANYONE, points: 8,
      dueAt: nextWd(0), recurrence: { type: 'weekly', every: 1, days: [0] } }),
    T({ title: 'Nakoupit na víkend', assigneeId: 'mama', dueAt: at(1), remind: { day: 1, time: '20:00' } }),
    T({ title: 'Odvézt sklo do kontejneru', assigneeId: 'tata', dueAt: at(2), remind: null }),
    T({ title: 'Vyměnit filtr v čističce', assigneeId: 'tata', dueAt: at(9),
      recurrence: { type: 'monthly', every: 3, day: new Date(at(9)).getDate() } }),
  ];
  // Historie splnění za posledních ~45 dní
  const completions = [];
  const points = { tata: 0, mama: 0, dcera: 0, syn: 0 };
  let seed = 7;
  const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
  const pool = [
    ['Vyložit myčku', 3, ['dcera', 'syn']], ['Vynést koš', 5, ['syn', 'dcera']],
    ['Vysát obývák a schody', 10, ['syn']], ['Zalít květiny', 4, ['dcera']],
    ['Uklidit si pokoj', 8, ['dcera', 'syn']], ['Nakoupit', 0, ['mama', 'tata']],
    ['Vyprat a pověsit prádlo', 0, ['mama']], ['Posekat trávník', 0, ['tata']], ['Vytřít kuchyň', 6, ['dcera', 'syn']],
  ];
  for (let d = 45; d >= 1; d--) {
    const n = 1 + Math.floor(rnd() * 3);
    for (let k = 0; k < n; k++) {
      const [title, pts, who] = pool[Math.floor(rnd() * pool.length)];
      const memberId = who[Math.floor(rnd() * who.length)];
      const dueAt = at(-d);
      const doneAt = dueAt - Math.round(rnd() * 14 * 3600e3) + (rnd() < 0.2 ? 20 * 3600e3 : 0);
      const kid = memberId === 'syn' || memberId === 'dcera';
      let help = null;
      if (kid && rnd() < 0.15) help = { type: rnd() < 0.5 ? 'partial' : 'full', helpers: [memberId === 'syn' ? 'dcera' : 'syn'] };
      const rec = { id: uid(), kind: 'done', taskId: 'old', title, memberId, byId: memberId, assigneeId: memberId,
        points: pts, help, dueAt, doneAt, onTime: doneAt <= dueAt };
      rec.awards = recordAwards(rec, (id) => id === 'syn' || id === 'dcera');
      completions.push(rec);
      for (const [id, v] of Object.entries(rec.awards)) points[id] += v;
    }
  }
  const rewards = [
    { id: uid(), title: '30 minut hraní navíc', cost: 20, icon: 'game', desc: 'Platí jen o víkendu.' },
    { id: uid(), title: 'Výběr večeře', cost: 40, icon: 'pizza', desc: 'Vybereš, co bude k večeři.' },
    { id: uid(), title: 'Zmrzlina', cost: 30, icon: 'icecream', desc: '' },
    { id: uid(), title: 'Výlet do kina', cost: 120, icon: 'film', desc: 'Film podle tvého výběru.' },
  ];
  const redemptions = [
    { id: uid(), rewardId: rewards[0].id, title: rewards[0].title, icon: 'game', cost: 20, memberId: 'syn',
      status: 'predano', at: Date.now() - 10 * DAY, resolvedBy: 'tata' },
    { id: uid(), rewardId: rewards[1].id, title: rewards[1].title, icon: 'pizza', cost: 40, memberId: 'dcera',
      status: 'ceka', at: Date.now() - 3600e3 },
  ];
  const requests = [
    { id: uid(), type: 'deadline', taskId: tasks[2].id, title: tasks[2].title, memberId: 'syn', fromDue: tasks[2].dueAt,
      toDue: tasks[2].dueAt + DAY, reason: 'V sobotu mám turnaj, udělám to v neděli.', status: 'ceka', at: Date.now() - 1800e3 },
    { id: uid(), type: 'skip', taskId: tasks[3].id, title: tasks[3].title, memberId: 'dcera', fromDue: tasks[3].dueAt,
      toDue: null, reason: 'Máma je včera zalévala sama.', status: 'ceka', at: Date.now() - 900e3 },
  ];
  const ymdL = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  // ukázka úkolů ze školy (Edookit)
  const edk = (o) => { const t = T({ ...o, source: 'edookit', createdBy: 'edookit', points: 0 }); return t; };
  tasks.push(
    edk({ id: 'edk_hw_demo1', title: 'Udělat domácí úkol z fyziky', assigneeId: 'syn', dueAt: at(2), edookitKind: 'ukol',
      note: 'Vypracujte v programu Alf - Gravitační síla' }),
    edk({ id: 'edk_ex_demo1', title: 'Připravit se na velkou písemku z matematiky', assigneeId: 'syn', dueAt: at(5), edookitKind: 'pisemka',
      note: 'Zlomky - souhrn' }),
    edk({ id: 'edk_hw_demo2', title: 'Udělat domácí úkol z češtiny', assigneeId: 'dcera', dueAt: at(1), edookitKind: 'ukol', note: 'Pracovní sešit str. 36/1, 2' }),
    edk({ id: 'edk_bag_demo1', title: 'Připravit aktovku', assigneeId: 'dcera', dueAt: at(0), edookitKind: 'aktovka',
      note: 'Rozvrh na zítra: Tv, Přv (písemka - rostliny)\nAkce: Vánoční povídání "Advent"\nOdpadá: Čj\nNezapomeň věci na tělocvik.' }),
  );

  const settings = { ...DEFAULT_SETTINGS, absences: [{ id: 'abs1', from: ymdL(Date.now() + 4 * DAY), to: ymdL(Date.now() + 8 * DAY), all: false, members: ['syn'], note: 'Lyžák' }] };
  return { me: 'tata', settings, requests, members,
    edookitStudents: ['Nicholas', 'Isabela'], edookitStatus: { ok: true, at: Date.now() - 20 * 60e3, created: 3, updated: 0, removed: 0 }, emails: members.map(m => m.email), points, tasks, completions, rewards, redemptions };
}

// =====================================================================
// Firebase
// =====================================================================
async function createFirebaseStore(cfg, onChange) {
  const [appMod, fs, authMod] = await Promise.all([
    import(FB + 'firebase-app.js'),
    import(FB + 'firebase-firestore.js'),
    import(FB + 'firebase-auth.js'),
  ]);
  const { initializeApp } = appMod;
  const {
    initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, collection,
    onSnapshot, setDoc, updateDoc, deleteDoc, writeBatch, query, where, increment, runTransaction,
    getDocs, getDocFromServer,
  } = fs;
  const { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail } = authMod;

  const app = initializeApp(cfg.firebase);
  let db;
  try {
    db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  } catch (e) {
    db = initializeFirestore(app, {});
  }
  const auth = getAuth(app);
  const fam = doc(db, 'families', cfg.familyId || 'rodina');
  const col = (n) => collection(fam, n);

  const state = {
    mode: 'firebase', authChecked: false, user: null, famState: 'loading',
    members: [], points: {}, tasks: [], completions: [], rewards: [], redemptions: [], requests: [], settings: { ...DEFAULT_SETTINGS },
  };
  const emit = () => onChange(state);
  let unsubs = [];
  function pointsOps(b, aw, sign = 1) {
    const u = {};
    for (const [id, v] of Object.entries(aw || {})) if (v) u[`points.${id}`] = increment(sign * v);
    if (Object.keys(u).length) b.update(fam, u);
  }
  function dropPenaltyOps(b, task) {
    const p = state.completions.find(x => x.id === penaltyId(task.id, task.dueAt));
    if (!p) return;
    b.delete(doc(col('completions'), p.id));
    pointsOps(b, awardsOf(p), -1);
  }
  let onPush = null;

  function subscribeAll() {
    unsubs.push(onSnapshot(fam, (s) => {
      // Prázdná místní mezipaměť (např. po smazání dat aplikace) neznamená, že rodina neexistuje: počkat na server.
      if (!s.exists() && s.metadata.fromCache) return;
      const d = s.exists() ? s.data() : null;
      state.members = (d && d.members) || [];
      state.points = (d && d.points) || {};
      state.prefs = (d && d.prefs) || {};
      state.settings = { ...DEFAULT_SETTINGS, ...((d && d.settings) || {}) };
      state.edookitStudents = (d && d.edookitStudents) || [];
      state.edookitStatus = (d && d.edookitStatus) || null;
      state.famState = state.members.length ? 'ok' : 'missing';
      emit();
    }, () => { state.famState = 'missing'; emit(); }));
    for (const name of ['tasks', 'rewards', 'redemptions', 'requests']) {
      unsubs.push(onSnapshot(col(name), (s) => {
        state[name] = s.docs.map(d => ({ id: d.id, ...d.data() }));
        emit();
      }, () => {}));
    }
    const since = Date.now() - 400 * DAY;
    unsubs.push(onSnapshot(query(col('completions'), where('doneAt', '>=', since)), (s) => {
      state.completions = s.docs.map(d => ({ id: d.id, ...d.data() }));
      state.completionsLoaded = true;
      emit();
    }, () => {}));
  }

  onAuthStateChanged(auth, (user) => {
    unsubs.forEach(u => u());
    unsubs = [];
    state.user = user ? { email: (user.email || '').toLowerCase(), uid: user.uid } : null;
    state.authChecked = true;
    state.famState = 'loading';
    Object.assign(state, { members: [], points: {}, tasks: [], completions: [], rewards: [], redemptions: [], requests: [] });
    if (user) subscribeAll();
    emit();
  });

  const api = {
    state,
    async login(email, pw) { await signInWithEmailAndPassword(auth, email.trim(), pw); },
    async logout() { await signOut(auth); },
    async resetPassword(email) { await sendPasswordResetEmail(auth, email.trim()); },
    async saveFamily(members) {
      const first = state.famState !== 'ok';
      if (first) {
        // Pojistka: rodina už na serveru existuje, nepřepisovat ji novými členy.
        let cur = null;
        try { cur = await getDocFromServer(fam); } catch (e) { /* bez přístupu: rodina ještě není */ }
        if (cur && cur.exists() && (cur.data().members || []).length) {
          unsubs.forEach(u => u()); unsubs = []; state.famState = 'loading'; emit(); subscribeAll();
          throw new Error('Rodina už je uložená, načítám ji ze serveru.');
        }
      }
      await setDoc(fam, { members, emails: members.map(m => m.email.toLowerCase()) }, { merge: true });
      // Při prvním založení rodiny dosavadní odběry dat skončily chybou přístupu (účet ještě nebyl členem): připojit znovu.
      if (first) { unsubs.forEach(u => u()); unsubs = []; state.famState = 'loading'; emit(); subscribeAll(); }
    },
    // Oprava: přepsat staré ID členů (z dat) na současné ve všech záznamech
    async remapMembers(map) {
      const ids = Object.keys(map).filter(k => map[k] && map[k] !== k);
      if (!ids.length) return 0;
      const conv = (v) => remapDeep(v, map);
      let n = 0;
      let b = writeBatch(db); let ops = 0;
      const flush = async () => { if (ops) { await b.commit(); b = writeBatch(db); ops = 0; } };
      for (const name of ['tasks', 'completions', 'redemptions', 'requests', 'devices']) {
        const snap = await getDocs(col(name));
        for (const d of snap.docs) {
          const data = d.data();
          const nd = conv(data);
          if (JSON.stringify(nd) !== JSON.stringify(data)) { b.set(d.ref, nd); ops++; n++; if (ops >= 400) await flush(); }
        }
      }
      await flush();
      const f = (await getDocFromServer(fam)).data() || {};
      const upd = {};
      for (const k of ['points', 'prefs', 'settings', 'notifySent', 'lastDigest']) {
        if (f[k] === undefined) continue;
        const nv = conv(f[k]);
        if (JSON.stringify(nv) !== JSON.stringify(f[k])) upd[k] = nv;
      }
      if (Object.keys(upd).length) await updateDoc(fam, upd);
      return n;
    },
    async saveSettings(st) { await setDoc(fam, { settings: st }, { merge: true }); },
    async savePrefs(id, p) { await updateDoc(fam, { [`prefs.${id}`]: p }); },
    async saveTask(t) {
      const { id, ...rest } = t;
      const old = id && state.tasks.find(x => x.id === id);
      if (old && rest.dueAt && rest.dueAt !== old.dueAt && old.dueAt < Date.now()) {
        // Rodič posunul termín úkolu po termínu: srážka za původní termín padá
        const b = writeBatch(db);
        b.update(doc(col('tasks'), id), rest);
        dropPenaltyOps(b, old);
        await b.commit();
      } else if (id) await updateDoc(doc(col('tasks'), id), rest);
      else await setDoc(doc(col('tasks')), { ...rest, createdAt: Date.now() });
    },
    async deleteTask(id) { await deleteDoc(doc(col('tasks'), id)); },
    complete(task, byId, participants, opts) {
      const { upd, completion } = completeLogic(task, byId, isChildIn(state.members), Date.now(), participants, opts);
      const ref = doc(col('completions'));
      const b = writeBatch(db);
      b.update(doc(col('tasks'), task.id), upd);
      b.set(ref, completion);
      pointsOps(b, completion.awards);
      dropPenaltyOps(b, task);
      return { id: ref.id, promise: b.commit() };
    },
    async skip(task, byId) {
      const { upd, rec } = skipLogic(task, byId);
      const b = writeBatch(db);
      b.update(doc(col('tasks'), task.id), upd);
      b.set(doc(col('completions')), rec);
      dropPenaltyOps(b, task);
      await b.commit();
    },
    async undo(c) {
      const b = writeBatch(db);
      if (c.taskId && c.prev && state.tasks.some(t => t.id === c.taskId)) b.update(doc(col('tasks'), c.taskId), undoUpdate(c));
      b.delete(doc(col('completions'), c.id));
      pointsOps(b, awardsOf(c), -1);
      await b.commit();
    },
    async updateCompletion(c, ch) {
      const { patch, diff } = updatedRecord(c, ch, isChildIn(state.members));
      const b = writeBatch(db);
      b.update(doc(col('completions'), c.id), patch);
      pointsOps(b, diff);
      await b.commit();
    },
    async penaltySweep() {
      if (!state.completionsLoaded) return;
      const isChild = isChildIn(state.members);
      for (const t of penaltyCandidates(state.tasks, state.completions, isChild)) {
        const ref = doc(col('completions'), penaltyId(t.id, t.dueAt));
        const rec = penaltyRecord(t);
        rec.awards = recordAwards(rec, isChild);
        try {
          await runTransaction(db, async (tx) => {
            if ((await tx.get(ref)).exists()) return;
            tx.set(ref, rec);
            const u = {};
            for (const [id, v] of Object.entries(rec.awards)) u[`points.${id}`] = increment(v);
            if (Object.keys(u).length) tx.update(fam, u);
          });
        } catch (e) { /* bez připojení zkusí znovu příště */ }
      }
    },
    async addAdhoc(a) {
      const rec = { kind: 'done', taskId: null, adhoc: true, title: a.title, note: a.note || '', memberId: a.memberId,
        byId: a.byId, assigneeId: a.memberId, points: a.points, help: null, dueAt: endOfDay(a.doneAt), doneAt: a.doneAt, onTime: true };
      rec.awards = recordAwards(rec, isChildIn(state.members));
      const b = writeBatch(db);
      b.set(doc(col('completions')), rec);
      pointsOps(b, rec.awards);
      await b.commit();
    },
    async addBonus(a) {
      const rec = bonusRecord(a);
      rec.awards = recordAwards(rec, isChildIn(state.members));
      const b = writeBatch(db);
      b.set(doc(col('completions')), rec);
      pointsOps(b, rec.awards);
      await b.commit();
    },
    async request(type, task, memberId, toDue, reason) {
      await setDoc(doc(col('requests')), { type, taskId: task.id, title: task.title, memberId,
        fromDue: task.dueAt, toDue: toDue || null, reason, status: 'ceka', at: Date.now(), notified: false });
    },
    async resolveRequest(r, status, byId) {
      const t = state.tasks.find(y => y.id === r.taskId);
      if (status === 'schvaleno' && t && r.type === 'skip') {
        await updateDoc(doc(col('requests'), r.id), { status, resolvedBy: byId, resolvedAt: Date.now(), resultNotified: false });
        return api.skip(t, r.memberId);
      }
      const b = writeBatch(db);
      b.update(doc(col('requests'), r.id), { status, resolvedBy: byId, resolvedAt: Date.now(), resultNotified: false });
      if (status === 'schvaleno' && t) {
        b.update(doc(col('tasks'), t.id), { dueAt: r.toDue, remindAt: computeRemindAt(r.toDue, t.remind), remindedFor: null, ...(t.source === 'edookit' ? { dueLocked: true } : {}) });
        dropPenaltyOps(b, t);
      }
      await b.commit();
    },
    async saveReward(r) {
      const { id, ...rest } = r;
      if (id) await updateDoc(doc(col('rewards'), id), rest);
      else await setDoc(doc(col('rewards')), rest);
    },
    async deleteReward(id) { await deleteDoc(doc(col('rewards'), id)); },
    async redeem(reward, memberId) {
      await setDoc(doc(col('redemptions')), { rewardId: reward.id, title: reward.title, icon: reward.icon || 'gift',
        cost: Number(reward.cost) || 0, memberId, status: 'ceka', at: Date.now(), notified: false });
    },
    async resolveRedemption(id, status, byId) {
      await updateDoc(doc(col('redemptions'), id), { status, resolvedBy: byId, resolvedAt: Date.now() });
    },
    pushAvailable: !!cfg.vapidKey && 'serviceWorker' in navigator && 'Notification' in window,
    onPush(fn) { onPush = fn; },
    async enablePush(memberId) {
      if (!cfg.vapidKey) throw new Error('V config.js chybí vapidKey.');
      const m = await import(FB + 'firebase-messaging.js');
      if (!(await m.isSupported())) throw new Error('Tento prohlížeč upozornění nepodporuje. Na Androidu použij Chrome.');
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Upozornění nejsou povolena. Povol je v nastavení prohlížeče pro tuto stránku.');
      const reg = await navigator.serviceWorker.ready;
      const messaging = m.getMessaging(app);
      const token = await m.getToken(messaging, { vapidKey: cfg.vapidKey, serviceWorkerRegistration: reg });
      if (!token) throw new Error('Nepodařilo se získat token pro upozornění.');
      await setDoc(doc(col('devices'), token.replace(/\//g, '_')), {
        token, memberId, ua: navigator.userAgent.slice(0, 200), updatedAt: Date.now(),
      });
      try { localStorage.setItem('domaci-ukoly-push', memberId); } catch (e) { /* nevadí */ }
      m.onMessage(messaging, (p) => { if (onPush) onPush(p.notification || {}); });
      return true;
    },
  };

  // Pokud už upozornění jednou zapnutá byla, obnov token (mění se) a poslouchej zprávy v popředí.
  try {
    const saved = localStorage.getItem('domaci-ukoly-push');
    if (saved && api.pushAvailable && Notification.permission === 'granted') {
      onAuthStateChanged(auth, (u) => { if (u) api.enablePush(saved).catch(() => {}); });
    }
  } catch (e) { /* nevadí */ }

  return api;
}
