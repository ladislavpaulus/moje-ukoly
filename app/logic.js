// Sdílená logika: kalendář (svátky, prázdniny), opakování, rotace, body, formátování.

export const DAY = 864e5;
export const WD = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'];
export const ANYONE = '*';
// Společný úkol více členů: řešitel je zapsán jako "+id1,id2"
export const isGroup = (id) => typeof id === 'string' && id[0] === '+';
export const groupIds = (id) => isGroup(id) ? id.slice(1).split(',').filter(Boolean) : (id ? [id] : []);
export const makeGroup = (ids) => ids.length > 1 ? '+' + ids.join(',') : ids[0];
export const isFor = (assigneeId, memberId) => assigneeId === memberId || assigneeId === ANYONE || (isGroup(assigneeId) && groupIds(assigneeId).includes(memberId));

export function uid() {
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

// =====================================================================
// Kalendář: státní svátky ČR a školní prázdniny
// =====================================================================

// Školní prázdniny se počítají automaticky podle vyhlášky č. 16/2005 Sb.:
//  - podzimní: 2 dny přičleněné k 28. říjnu (přesné dny stanoví MŠMT; známé roky jsou v tabulce, jinak podle zvyklosti),
//  - vánoční: 23.12. až 2.1. (začíná-li 23.12. v úterý, od pondělí 22.12.; je-li 3.1. pátek, i ten),
//  - pololetní: pátek v období 29.1. až 4.2.,
//  - jarní: týden podle okresu sídla školy; okresy se v šesti turnusech každý rok posouvají o turnus dál,
//  - velikonoční: čtvrtek před Velkým pátkem,
//  - hlavní: 1.7. až 31.8. (+ 30.6., je-li pondělí; + 1.9., je-li pátek).
// K tomu si rodič může v Nastavení doplnit vlastní volno (ředitelské volno apod.).

// Skupiny okresů podle turnusu jarních prázdnin ve školním roce 2026/2027 (turnus 1 = od prvního pondělí v únoru)
export const OKRES_GROUPS_2027 = [
  ['Česká Lípa', 'Jablonec nad Nisou', 'Liberec', 'Semily', 'Havlíčkův Brod', 'Jihlava', 'Pelhřimov', 'Třebíč', 'Žďár nad Sázavou', 'Kladno', 'Kolín', 'Kutná Hora', 'Písek', 'Náchod', 'Bruntál'],
  ['Mladá Boleslav', 'Příbram', 'Tábor', 'Prachatice', 'Strakonice', 'Ústí nad Labem', 'Chomutov', 'Most', 'Jičín', 'Rychnov nad Kněžnou', 'Olomouc', 'Šumperk', 'Opava', 'Jeseník'],
  ['Benešov', 'Beroun', 'Rokycany', 'České Budějovice', 'Český Krumlov', 'Klatovy', 'Trutnov', 'Pardubice', 'Chrudim', 'Svitavy', 'Ústí nad Orlicí', 'Ostrava-město', 'Prostějov'],
  ['Praha 1 až 5', 'Blansko', 'Brno-město', 'Brno-venkov', 'Břeclav', 'Hodonín', 'Vyškov', 'Znojmo', 'Domažlice', 'Tachov', 'Louny', 'Karviná'],
  ['Praha 6 až 10', 'Cheb', 'Karlovy Vary', 'Sokolov', 'Nymburk', 'Jindřichův Hradec', 'Litoměřice', 'Děčín', 'Přerov', 'Frýdek-Místek'],
  ['Kroměříž', 'Uherské Hradiště', 'Vsetín', 'Zlín', 'Praha-východ', 'Praha-západ', 'Mělník', 'Rakovník', 'Plzeň-město', 'Plzeň-sever', 'Plzeň-jih', 'Hradec Králové', 'Teplice', 'Nový Jičín'],
];
export const OKRESY = OKRES_GROUPS_2027.flat().sort((a, b) => a.localeCompare(b, 'cs'));

// Podzimní prázdniny vyhlášené MŠMT (školní rok začínající v daném roce)
const AUTUMN_KNOWN = { 2025: ['2025-10-27', '2025-10-29'], 2026: ['2026-10-29', '2026-10-30'], 2027: ['2027-10-27', '2027-10-29'] };

let CAL = { okres: 'Brno-město', extra: [] };
const vacCache = {};
export function setCalendar(c) {
  const next = { okres: (c && c.okres) || 'Brno-město', extra: Array.isArray(c && c.extra) ? c.extra : [] };
  if (next.okres !== CAL.okres) for (const k of Object.keys(vacCache)) delete vacCache[k];
  CAL = next;
}

export function ymd(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function easterSunday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(y, month - 1, day);
}

const holidayCache = {};
export function publicHolidays(y) {
  if (holidayCache[y]) return holidayCache[y];
  const fixed = ['01-01', '05-01', '05-08', '07-05', '07-06', '09-28', '10-28', '11-17', '12-24', '12-25', '12-26'];
  const set = new Set(fixed.map(x => `${y}-${x}`));
  const e = easterSunday(y);
  const fri = new Date(e); fri.setDate(e.getDate() - 2);
  const mon = new Date(e); mon.setDate(e.getDate() + 1);
  set.add(ymd(fri)); set.add(ymd(mon));
  return (holidayCache[y] = set);
}

export function isPublicHoliday(t) { const d = new Date(t); return publicHolidays(d.getFullYear()).has(ymd(d)); }
function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }

// Prázdniny školního roku, který začíná 1.9. roku Y (včetně hlavních prázdnin na jeho konci)
export function schoolVacations(Y, okres = CAL.okres) {
  const key = Y + '|' + okres;
  if (vacCache[key]) return vacCache[key];
  const out = [];
  const add = (name, from, to) => out.push({ name, from: ymd(from), to: ymd(to || from) });
  // podzimní
  if (AUTUMN_KNOWN[Y]) AUTUMN_KNOWN[Y].forEach(d => add('Podzimní prázdniny', new Date(d + 'T12:00')));
  else {
    const d28 = new Date(Y, 9, 28);
    const off = { 0: [1, 2], 1: [1, 2], 2: [-1, 1], 3: [1, 2], 4: [-1, 1], 5: [-2, -1], 6: [-2, -1] }[d28.getDay()];
    off.forEach(o => add('Podzimní prázdniny', addDays(d28, o)));
  }
  // vánoční
  let xs = new Date(Y, 11, 23);
  if (xs.getDay() === 2) xs = new Date(Y, 11, 22);
  let xe = new Date(Y + 1, 0, 2);
  if (new Date(Y + 1, 0, 3).getDay() === 5) xe = new Date(Y + 1, 0, 3);
  add('Vánoční prázdniny', xs, xe);
  // pololetní
  for (let i = 0; i < 7; i++) { const d = new Date(Y + 1, 0, 29 + i); if (d.getDay() === 5) { add('Pololetní prázdniny', d); break; } }
  // jarní
  const g = OKRES_GROUPS_2027.findIndex(list => list.includes(okres));
  if (g >= 0) {
    const turnus = (((g + (Y + 1 - 2027)) % 6) + 6) % 6;
    const feb1 = new Date(Y + 1, 1, 1);
    const firstMon = addDays(feb1, (8 - feb1.getDay()) % 7);
    const start = addDays(firstMon, 7 * turnus);
    add('Jarní prázdniny', start, addDays(start, 6));
  }
  // velikonoční
  add('Velikonoční prázdniny', addDays(easterSunday(Y + 1), -3));
  // hlavní
  const jun30 = new Date(Y + 1, 5, 30);
  const sep1 = new Date(Y + 1, 8, 1);
  add('Hlavní prázdniny', jun30.getDay() === 1 ? jun30 : new Date(Y + 1, 6, 1), sep1.getDay() === 5 ? sep1 : new Date(Y + 1, 7, 31));
  return (vacCache[key] = out);
}

export function isVacation(t) {
  const k = ymd(t);
  const y = new Date(t).getFullYear();
  const lists = [...schoolVacations(y - 1), ...schoolVacations(y), ...CAL.extra];
  return lists.some(v => v.from && k >= v.from && k <= (v.to || v.from));
}
export function isOffDay(t) { return isPublicHoliday(t) || isVacation(t); }
export function isSchoolDay(t) { const g = new Date(t).getDay(); return g >= 1 && g <= 5 && !isOffDay(t); }
export function isBeforeSchoolDay(t) { const n = new Date(t); n.setDate(n.getDate() + 1); return isSchoolDay(n.getTime()); }

// =====================================================================
// Nepřítomnost (pozastavení úkolů)
// absence = { id, from: 'YYYY-MM-DD', to: 'YYYY-MM-DD', all: true | false, members: [id], note }
// Termíny se nepřepisují, ale počítají: úkol nepřítomného se posune na den po skončení nepřítomnosti
// (při předčasném ukončení na první pracovní den po ukončení),
// u střídání ho mezitím plní přítomný člen.
// =====================================================================
let ABS = [];
let MEMBER_IDS = [];
export function setAbsences(list, memberIds) {
  ABS = (Array.isArray(list) ? list : []).filter(a => a && a.from && a.to && a.to >= a.from);
  MEMBER_IDS = memberIds || [];
}
export function absentOn(memberId, key) {
  return ABS.some(a => key >= a.from && key <= a.to && (a.all || (a.members || []).includes(memberId)));
}
function allAbsentOn(key) { return MEMBER_IDS.length > 0 && MEMBER_IDS.every(id => absentOn(id, key)); }
export function activeAbsences(now = Date.now()) { const k = ymd(now); return ABS.filter(a => a.from <= k && a.to >= k); }
export function isWorkday(t) { const g = new Date(t).getDay(); return g >= 1 && g <= 5 && !isPublicHoliday(t); }

// Skutečný termín a řešitel úkolu s ohledem na nepřítomnost
export function resolveTask(task) {
  let due = task.dueAt;
  let who = task.assigneeId;
  let shifted = false;
  let substitute = false;
  if (!due || task.done || !ABS.length) return { dueAt: due, assigneeId: who, shifted, substitute };
  const rot = (task.rotation || []).length > 1 ? task.rotation : null;
  for (let guard = 0; guard < 400; guard++) {
    const key = ymd(due);
    const absentAt = (id, k) => (id === ANYONE ? allAbsentOn(k) : isGroup(id) ? groupIds(id).every(x => absentOn(x, k)) : absentOn(id, k));
    if (!absentAt(who, key)) break;
    if (rot && who !== ANYONE) {
      const i = Math.max(0, rot.indexOf(who));
      const alt = [...rot.slice(i + 1), ...rot.slice(0, i)].find(id => !absentOn(id, key));
      if (alt) { who = alt; substitute = true; break; }
    }
    // posun na den po skončení nepřítomnosti; u předčasně ukončené na první pracovní den po jejím ukončení
    const early = ABS.some(x => x.early && key >= x.from && key <= x.to && (x.all || groupIds(who).some(id => (x.members || []).includes(id)) || who === ANYONE));
    const d = new Date(due);
    let g = 0;
    do { d.setDate(d.getDate() + 1); } while ((absentAt(who, ymd(d.getTime())) || (early && !isWorkday(d.getTime()))) && ++g < 400);
    due = endOfDay(d.getTime());
    shifted = true;
    who = task.assigneeId;
  }
  return { dueAt: due, assigneeId: who, shifted, substitute };
}

// =====================================================================
// Opakování
// =====================================================================
export function isRecurring(t) {
  return !!(t.recurrence && t.recurrence.type && t.recurrence.type !== 'none');
}

function mondayKey(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
  return x.getTime();
}

function step(d, r) {
  const n = Math.max(1, parseInt(r.every, 10) || 1);
  if (r.type === 'daily') {
    d.setDate(d.getDate() + n);
  } else if (r.type === 'weekly') {
    const days = r.days && r.days.length ? r.days : [d.getDay()];
    const wk = mondayKey(d);
    do { d.setDate(d.getDate() + 1); } while (!days.includes(d.getDay()));
    if (n > 1 && mondayKey(d) !== wk) d.setDate(d.getDate() + 7 * (n - 1));
  } else if (r.type === 'monthly') {
    const day = r.day || d.getDate();
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(day, last));
  } else if (r.type === 'school') {
    let guard = 0;
    do { d.setDate(d.getDate() + 1); } while (!isBeforeSchoolDay(d.getTime()) && ++guard < 400);
  } else {
    d.setDate(d.getDate() + 1);
  }
}

// Další termín po dueAt; když je i ten v minulosti, posouvá se dál, dokud není dnes nebo v budoucnu.
// U volby "vynechat svátky a prázdniny" se přeskočí dny volna.
export function nextDue(dueAt, r, now = Date.now()) {
  const d = new Date(dueAt);
  let guard = 0;
  do {
    step(d, r);
    if (r.skipOff && (r.type === 'daily' || r.type === 'weekly')) {
      let g2 = 0;
      while (isOffDay(d.getTime()) && ++g2 < 400) step(d, r);
    }
  } while (d.getTime() <= now && ++guard < 3000);
  return d.getTime();
}

// První termín od daného dne (pro nově zadaný úkol "před školním dnem" nebo s vynecháním volna)
export function firstDue(dueAt, r) {
  if (!r || !r.type || r.type === 'none') return dueAt;
  if (r.type === 'school' && !isBeforeSchoolDay(dueAt)) return nextDue(dueAt, r, 0);
  if (r.type === 'weekly' && r.days && r.days.length && !r.days.includes(new Date(dueAt).getDay())) return nextDue(dueAt, { ...r, every: 1 }, 0);
  if (r.skipOff && isOffDay(dueAt) && (r.type === 'daily' || r.type === 'weekly')) return nextDue(dueAt, r, 0);
  return dueAt;
}

export function describeRecurrence(r) {
  if (!r || !r.type || r.type === 'none') return '';
  const n = Math.max(1, parseInt(r.every, 10) || 1);
  const skip = r.skipOff ? ', mimo svátky a prázdniny' : '';
  if (r.type === 'daily') return (n === 1 ? 'každý den' : `každý ${n}. den`) + skip;
  if (r.type === 'weekly') {
    const days = (r.days || []).slice()
      .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
      .map(d => WD[d]).join(', ');
    return (n === 1 ? '' : `každý ${n}. týden: `) + (days || 'týdně') + skip;
  }
  if (r.type === 'monthly') return n === 1 ? 'každý měsíc' : `každý ${n}. měsíc`;
  if (r.type === 'school') return 'před každým školním dnem';
  return '';
}

// =====================================================================
// Body: jen děti. Pomoc nastavuje ten, kdo měl úkol udělat.
// help = null | { type: 'partial' | 'full', helpers: [memberId] }
// =====================================================================
// U úkolu rodiče dostávají pomocníci body ručně (help.bonus), výchozí 1 za pomoc a 2 za splnění místo rodiče.
export const PARENT_HELP_DEFAULT = { partial: 1, full: 2 };
export function computeAwards(points, ownerId, help, isChild) {
  if (!isChild(ownerId)) {
    const out = {};
    if (help && help.helpers) for (const id of help.helpers) {
      const v = Math.max(0, Number((help.bonus || {})[id] ?? PARENT_HELP_DEFAULT[help.type] ?? 0));
      if (isChild(id) && v) out[id] = v;
    }
    return out;
  }
  const pts = Number(points) || 0;
  if (!pts) return {};
  let ids;
  if (help && help.helpers && help.helpers.length && help.type === 'full') ids = help.helpers.slice();
  else if (help && help.helpers && help.helpers.length && help.type === 'partial') ids = [ownerId, ...help.helpers];
  else ids = [ownerId];
  ids = [...new Set(ids)];
  const base = Math.floor(pts / ids.length);
  const out = {};
  ids.forEach((id, i) => { out[id] = base + (i < pts - base * ids.length ? 1 : 0); });
  for (const id of Object.keys(out)) if (!isChild(id) || !out[id]) delete out[id];
  return out;
}

export function awardsOf(c) {
  if (c.awards) return c.awards;
  return c.points && c.memberId ? { [c.memberId]: c.points } : {};
}

export const PENALTY_MISSED = 2;
export const PENALTY_LATE = 1;
export const penaltyId = (taskId, dueAt) => `pen_${taskId}_${dueAt}`;

// Body záznamu bez ruční úpravy rodiče:
//  - splnění: body za úkol (podle pomoci), u pozdního splnění navíc -1 tomu, kdo měl úkol udělat,
//  - nesplněno v termínu: -2,
//  - nebylo potřeba: nic,
//  - mimořádné body od rodiče (bonus): zadané body, i záporné.
export function baseAwards(rec, isChild) {
  const kind = rec.kind || 'done';
  if (kind === 'skip') return {};
  if (kind === 'bonus') return isChild(rec.memberId) && rec.points ? { [rec.memberId]: Number(rec.points) } : {};
  if (isGroup(rec.memberId)) {  // společný úkol: každé dítě ze skupiny plné body, srážky také každému
    const out = {};
    const pts = Number(rec.points) || 0;
    const late = kind === 'done' && !rec.onTime && !rec.adhoc && !rec.noPenalty;
    for (const id of groupIds(rec.memberId).filter(isChild)) {
      const v = kind === 'penalty' ? -PENALTY_MISSED : pts - (late ? PENALTY_LATE : 0);
      if (v) out[id] = v;
    }
    return out;
  }
  if (kind === 'penalty') return isChild(rec.memberId) ? { [rec.memberId]: -PENALTY_MISSED } : {};
  const out = { ...computeAwards(rec.points, rec.memberId, rec.help, isChild) };
  if (!rec.onTime && !rec.adhoc && !rec.noPenalty && isChild(rec.memberId)) out[rec.memberId] = (out[rec.memberId] || 0) - PENALTY_LATE;
  return out;
}

// Výsledné body = základ + ruční úprava rodiče (adjust)
export function recordAwards(rec, isChild) {
  const out = baseAwards(rec, isChild);
  for (const [id, v] of Object.entries(rec.adjust || {})) out[id] = (out[id] || 0) + v;
  for (const id of Object.keys(out)) if (!out[id]) delete out[id];
  return out;
}

// Dokončení úkolu: vrací změny úkolu a záznam o splnění.
export function completeLogic(task, byId, isChild, now = Date.now(), participants = null, opts = {}) {
  const res = resolveTask(task);
  let memberId = res.assigneeId === ANYONE ? byId : res.assigneeId;
  // Společný úkol: body jen těm, kdo se skutečně podíleli
  if (isGroup(memberId) && participants && participants.length) {
    const ids = groupIds(memberId).filter(id => participants.includes(id));
    if (ids.length) memberId = makeGroup(ids);
  }
  let upd;
  // Splněno dnes navíc (střídaný úkol s termínem v dalších dnech): termín zůstává, posune se jen střídání
  const extra = !!(opts && opts.extra) && isRecurring(task) && (task.rotation || []).length > 1;
  if (isRecurring(task)) {
    let assigneeId = task.assigneeId;
    const rot = task.rotation || [];
    if (rot.length > 1) {
      const i = rot.indexOf(assigneeId);
      assigneeId = rot[(i + 1) % rot.length];
    }
    const dueAt = extra ? task.dueAt : nextDue(task.dueAt, task.recurrence, now);
    upd = extra ? { assigneeId } : { dueAt, assigneeId, remindAt: computeRemindAt(dueAt, task.remind), remindedFor: null };
  } else {
    upd = { done: true, doneAt: now };
  }
  const points = Number(task.points) || 0;
  const completion = {
    kind: 'done',
    taskId: task.id,
    title: task.title,
    memberId,
    byId,
    assigneeId: task.assigneeId,
    points,
    help: null,
    ...(task.source === 'edookit' ? { noPenalty: true, source: 'edookit' } : {}),
    dueAt: extra ? endOfDay(now) : res.dueAt,
    doneAt: now,
    onTime: extra || now <= res.dueAt,
    ...(extra ? { extra: true } : {}),
    prev: { dueAt: task.dueAt, assigneeId: task.assigneeId, done: !!task.done, remindAt: task.remindAt ?? null },
    next: {
      dueAt: upd.dueAt ?? task.dueAt,
      assigneeId: upd.assigneeId ?? task.assigneeId,
      done: upd.done ?? !!task.done,
    },
  };
  completion.awards = recordAwards(completion, isChild);
  return { upd, completion };
}

// "Nebylo potřeba": opakovaný úkol se posune na další termín beze změny řešitele, jednorázový se uzavře.
export function skipLogic(task, byId, now = Date.now()) {
  const memberId = task.assigneeId === ANYONE ? byId : task.assigneeId;
  let upd;
  if (isRecurring(task)) {
    const dueAt = nextDue(task.dueAt, task.recurrence, Math.max(now, task.dueAt));
    upd = { dueAt, remindAt: computeRemindAt(dueAt, task.remind), remindedFor: null };
  } else {
    upd = { done: true, doneAt: now, skipped: true };
  }
  const rec = {
    kind: 'skip', taskId: task.id, title: task.title, memberId, byId, assigneeId: task.assigneeId,
    points: 0, help: null, awards: {}, dueAt: task.dueAt, doneAt: now, onTime: true,
    prev: { dueAt: task.dueAt, assigneeId: task.assigneeId, done: !!task.done, remindAt: task.remindAt ?? null },
    next: { dueAt: upd.dueAt ?? task.dueAt, assigneeId: task.assigneeId, done: upd.done ?? !!task.done },
  };
  return { upd, rec };
}

// Úkoly, za které má padnout srážka "nesplněno v termínu" (jen děti, ne úkoly pro kohokoli)
export function penaltyCandidates(tasks, records, isChild, now = Date.now()) {
  const have = new Set((records || []).map(r => r.id));
  return (tasks || []).filter(t => {
    if (t.done || t.source === 'edookit' || have.has(penaltyId(t.id, t.dueAt))) return false;
    const r = resolveTask(t);
    return r.dueAt < now && groupIds(r.assigneeId).some(isChild);
  });
}

export function penaltyRecord(t) {
  const r = resolveTask(t);
  return { kind: 'penalty', taskId: t.id, title: t.title, memberId: r.assigneeId, byId: null, assigneeId: t.assigneeId,
    points: 0, help: null, dueAt: r.dueAt, doneAt: r.dueAt, onTime: false };
}

export function canUndo(c, task) {
  return !!(task && c.next && task.dueAt === c.next.dueAt &&
    task.assigneeId === c.next.assigneeId && !!task.done === !!c.next.done);
}

export function undoUpdate(c) {
  return {
    dueAt: c.prev.dueAt,
    assigneeId: c.prev.assigneeId,
    done: !!c.prev.done,
    doneAt: null,
    remindAt: c.prev.remindAt ?? null,
    remindedFor: null,
  };
}

// Rozdíl dvou rozdělení bodů (pro připsání / odečtení)
export function diffAwards(before, after) {
  const out = {};
  for (const id of new Set([...Object.keys(before || {}), ...Object.keys(after || {})])) {
    const d = ((after || {})[id] || 0) - ((before || {})[id] || 0);
    if (d) out[id] = d;
  }
  return out;
}

// =====================================================================
// Termín a připomínka
// =====================================================================
export function startOfDay(t) {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

// Úkoly jsou jen na den: termín = konec dne (23.59).
export function endOfDay(t) {
  const d = new Date(t);
  d.setHours(23, 59, 0, 0);
  return d.getTime();
}

// remind = { day: 0 (v den termínu) | 1 (den předem), time: 'HH:MM' } nebo null
export function computeRemindAt(dueAt, remind) {
  if (!remind || !remind.time) return null;
  const d = new Date(dueAt);
  d.setDate(d.getDate() - (Number(remind.day) || 0));
  const [h, m] = remind.time.split(':').map(Number);
  d.setHours(h || 0, m || 0, 0, 0);
  return d.getTime();
}

// =====================================================================
// Formátování
// =====================================================================
export function hm(t) {
  const d = new Date(t);
  return d.getHours() + '.' + String(d.getMinutes()).padStart(2, '0');
}

// v / ve podle výslovnosti hodiny (ve dvě, ve tři, ve čtyři, ve dvanáct, ve třináct, ve čtrnáct, ve dvacet...)
export function prep(t) {
  const h = new Date(t).getHours();
  return [2, 3, 4, 12, 13, 14, 20, 21, 22, 23].includes(h) ? 've' : 'v';
}

export function timeText(hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${h}.${String(m).padStart(2, '0')}`;
}

export function timePrep(hhmm) {
  const h = Number((hhmm || '0').split(':')[0]);
  return [2, 3, 4, 12, 13, 14, 20, 21, 22, 23].includes(h) ? 've' : 'v';
}

export function remindText(r, span) {
  if (!r || !r.time) return '';
  if ((Number(span) || 1) > 1) return `${Number(r.day) === 1 ? 'den předem a pak každý den' : 'každý den'} ${timePrep(r.time)} ${timeText(r.time)}`;
  return `${Number(r.day) === 1 ? 'den předem' : 'v den termínu'} ${timePrep(r.time)} ${timeText(r.time)}`;
}

// ---- Úkoly s rozmezím (lze splnit kterýkoli den od začátku do termínu; termín = poslední den)
export function spanDays(t) {
  return Math.max(1, Math.min(31, Math.round(Number(t && t.span) || 1)));
}
export function spanStart(t) {
  const d = new Date(t.dueAt);
  d.setDate(d.getDate() - (spanDays(t) - 1));
  return startOfDay(d.getTime());
}
// Den, podle kterého se úkol řadí: u rozmezí dnešek (běží-li) nebo jeho začátek
export function showAt(t, now = Date.now()) {
  if (spanDays(t) <= 1) return t.dueAt;
  const t0 = startOfDay(now);
  if (t.dueAt < t0) return t.dueAt;
  return Math.max(spanStart(t), t0);
}
export function spanText(t) {
  if (spanDays(t) <= 1) return dueText(t.dueAt);
  const t0 = startOfDay(Date.now());
  if (t.dueAt < t0) return dueText(t.dueAt);
  const s = spanStart(t);
  if (s > t0) return `od ${dayLabel(s)} do ${dayLabel(t.dueAt)}`;
  if (startOfDay(t.dueAt) === t0) return 'dnes (poslední den)';
  return `do ${dayLabel(t.dueAt)}`;
}

export function dayLabel(t) {
  const diff = Math.round((startOfDay(t) - startOfDay(Date.now())) / DAY);
  if (diff === 0) return 'dnes';
  if (diff === 1) return 'zítra';
  if (diff === -1) return 'včera';
  const d = new Date(t);
  return `${WD[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.`;
}

export function dateText(t) {
  const d = new Date(t);
  return `${d.getDate()}.${d.getMonth() + 1}.`;
}

// Počet dní po termínu (0 = termín dnes nebo v budoucnu)
export function daysLate(dueAt, now = Date.now()) {
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(dueAt)) / DAY));
}

export function dueText(t) {
  const late = daysLate(t);
  if (late === 1) return `včera ${dateText(t)}`;
  if (late > 1) return `${dateText(t)} (${late} ${late >= 5 ? 'dní' : 'dny'} po termínu)`;
  const l = dayLabel(t);
  return l === 'dnes' || l === 'zítra' ? `${l} ${dateText(t)}` : l;
}

export function monthKey(t) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

export function monthLabel(key) {
  const [y, m] = key.split('-');
  return `${parseInt(m, 10)}/${y}`;
}
