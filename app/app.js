import { createStore } from './store.js';
import { icon, REWARD_ICONS } from './icons.js';
import {
  ANYONE, isGroup, groupIds, makeGroup, isFor, isRecurring, DAY, WD, describeRecurrence, canUndo, startOfDay, endOfDay, hm, prep, dayLabel, dateText,
  monthKey, monthLabel, uid, computeRemindAt, remindText, timeText, dueText, spanText, spanDays, spanStart, showAt, awardsOf, computeAwards,
  setCalendar, firstDue, ymd, OKRESY, schoolVacations, PARENT_HELP_DEFAULT, baseAwards, recordAwards, penaltyId,
  PENALTY_LATE, PENALTY_MISSED, setAbsences, resolveTask, activeAbsences,
} from './logic.js';

const CFG = self.APP_CONFIG || {};
const root = document.getElementById('app');
const modalEl = document.getElementById('modal');
const toastEl = document.getElementById('toast');

let store = null;
let S = null;
let screen = '';
let installPrompt = null;
const ui = { view: 'moje', filter: 'all', month: monthKey(Date.now()), histAll: false };

const COLORS = ['#3b5bdb', '#d6336c', '#2f9e44', '#e8590c', '#7048e8', '#1098ad', '#e67700', '#c92a2a'];
const DAYS_FULL = ['neděle', 'pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota'];
const TITLES = { moje: 'Moje úkoly', vse: 'Všechny úkoly', prehled: 'Přehled', odmeny: 'Odměny', nastaveni: 'Nastavení' };

// ---------------------------------------------------------------- pomocné
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const member = (id) => (S.members || []).find(m => m.id === id);
const me = () => (S.members || []).find(m => (m.email || '').toLowerCase() === ((S.user && S.user.email) || '').toLowerCase());
const isParent = () => { const m = me(); return !!m && m.role === 'rodic'; };
const isChild = (id) => { const m = member(id); return !!m && m.role === 'dite'; };
const kids = () => (S.members || []).filter(m => m.role === 'dite');
const nameOne = (id) => id === ANYONE ? 'Kdokoli' : (member(id) ? member(id).name : '?');
const nameOf = (id) => isGroup(id) ? groupIds(id).map(nameOne).join(' + ') : nameOne(id);
const colorOf = (id) => id === ANYONE ? '#868e96' : (member(groupIds(id)[0]) ? member(groupIds(id)[0]).color : '#adb5bd');
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* nevadí */ } };
const settings = () => S.settings || {};
const pointsFor = (assigneeId) => assigneeId === ANYONE || groupIds(assigneeId).some(isChild);

function avatar(m, size = '') {
  if (!m) return `<span class="av ${size} any">${icon('users')}</span>`;
  if (m.photo) return `<span class="av ${size} ph" style="--c:${esc(m.color)}"><img src="${esc(m.photo)}" alt=""></span>`;
  return `<span class="av ${size}" style="--c:${esc(m.color)}">${esc((m.name || '?').slice(0, 1).toUpperCase())}</span>`;
}
const avatarOf = (id, size) => isGroup(id) ? `<span class="avg">${groupIds(id).map(x => avatar(member(x) || { name: '?', color: '#adb5bd' }, size)).join('')}</span>` : avatar(id === ANYONE ? null : member(id), size);

function balance(id) {
  const earned = (S.points && S.points[id]) || 0;
  const spent = (S.redemptions || []).filter(r => r.memberId === id && r.status !== 'zamitnuto')
    .reduce((a, r) => a + (Number(r.cost) || 0), 0);
  return earned - spent;
}

function rewardIcon(r) { return icon(REWARD_ICONS.includes(r.icon) ? r.icon : 'gift'); }

// Tvar slova podle rodu člena (gender: 'm' | 'f'); pro více lidí množné číslo
const isFem = (id) => { const m = member(id); return !!m && m.gender === 'f'; };
const byGender = (id, masc, fem) => (isFem(id) ? fem : masc);

function helpText(c) {
  const h = c.help;
  if (!h || !h.helpers || !h.helpers.length) return '';
  const names = h.helpers.map(nameOf).join(', ');
  if (h.type !== 'full') return `${h.helpers.length > 1 ? 'pomohli' : byGender(h.helpers[0], 'pomohl', 'pomohla')} ${names}`;
  const verb = h.helpers.length > 1 ? (h.helpers.every(isFem) ? 'udělaly' : 'udělali') : byGender(h.helpers[0], 'udělal', 'udělala');
  return `${verb} za ${byGender(c.memberId, 'něj', 'ni')} ${names}`;
}

function toast(text, actions = [], ms = 5000) {
  clearTimeout(toast.t);
  toastEl.innerHTML = `${icon('check', 'tk')}<span>${esc(text)}</span>${actions.map((a, i) => `<button type="button" data-i="${i}">${esc(a[0])}</button>`).join('')}`;
  toastEl.classList.add('show');
  toastEl.querySelectorAll('button').forEach(b => b.onclick = () => { toastEl.classList.remove('show'); actions[Number(b.dataset.i)][1](); });
  toast.t = setTimeout(() => toastEl.classList.remove('show'), ms);
}

function fail(e) {
  console.error(e);
  toast('Chyba: ' + (e && e.message ? e.message : e), [], 7000);
}

// ---------------------------------------------------------------- modální okno
function openModal(html, onMount) {
  modalEl.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  modalEl.classList.add('open');
  document.body.classList.add('noscroll');
  if (onMount) onMount(modalEl.querySelector('.sheet'));
}
function closeModal() {
  modalEl.classList.remove('open');
  modalEl.innerHTML = '';
  document.body.classList.remove('noscroll');
}
const modalOpen = () => modalEl.classList.contains('open');
modalEl.addEventListener('click', (e) => { if (e.target === modalEl) closeModal(); });

// ---------------------------------------------------------------- vykreslení
function render() {
  if (!S) return;
  setCalendar({ okres: settings().okres, extra: settings().extraOff });
  setAbsences(settings().absences, (S.members || []).map(m => m.id));
  if (!S.authChecked) return show('loading', loadingHtml());
  if (S.mode === 'firebase' && !S.user) return show('login', loginHtml(), bindLogin, true);
  if (S.famState === 'loading') return show('loading', loadingHtml());
  if (S.famState === 'missing') return show('setup', setupHtml(), bindSetup, true);
  if (!me()) return show('notmember', notMemberHtml());
  show('main', mainHtml());
  if (ui.view === 'nastaveni') bindSettingsForm();
  popupPending();
  sweep();
}

function show(name, html, bind, keep) {
  if (keep && screen === name) return;
  screen = name;
  root.innerHTML = html;
  if (bind) bind();
}

const loadingHtml = () => `<div class="center"><div class="spinner"></div></div>`;
const brand = () => `<div class="brand">${icon('home')}</div>`;

function loginHtml() {
  return `<div class="auth">${brand()}
    <h1>Moje úkoly</h1><p class="muted">Přihlas se účtem, který ti založil rodič.</p>
    <form id="loginForm" class="card">
      <label>E-mail<input name="email" type="email" autocomplete="username" required></label>
      <label>Heslo<input name="pw" type="password" autocomplete="current-password" required></label>
      <button class="btn primary wide" type="submit">Přihlásit</button>
      <button class="btn link" type="button" id="forgot">Zapomenuté heslo</button>
      <p class="err" id="loginErr"></p>
    </form>
  </div>`;
}
function bindLogin() {
  const f = document.getElementById('loginForm');
  const err = document.getElementById('loginErr');
  f.onsubmit = async (e) => {
    e.preventDefault();
    err.textContent = '';
    try { await store.login(f.email.value, f.pw.value); } catch (x) {
      err.textContent = 'Přihlášení se nepovedlo. Zkontroluj e-mail a heslo.';
    }
  };
  document.getElementById('forgot').onclick = async () => {
    if (!f.email.value) { err.textContent = 'Vyplň nejdřív e-mail.'; return; }
    try { await store.resetPassword(f.email.value); err.textContent = 'Odkaz pro nové heslo odešel na e-mail.'; } catch (x) { err.textContent = 'Nepovedlo se odeslat e-mail.'; }
  };
}

function notMemberHtml() {
  return `<div class="auth">${brand()}<h1>Účet není v rodině</h1>
    <p class="muted">Účet ${esc(S.user && S.user.email)} není mezi členy rodiny. Požádej rodiče, ať tě přidá v Nastavení.</p>
    <button class="btn" data-action="logout">${icon('logout')}Odhlásit</button></div>`;
}

// ---------- členové rodiny (včetně fotky)
function resizePhoto(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const N = 192;
      const c = document.createElement('canvas');
      c.width = N; c.height = N;
      const s = Math.min(img.width, img.height);
      c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, N, N);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Obrázek se nepodařilo načíst.')); };
    img.src = url;
  });
}

function memberRowsHtml(list) {
  return list.map((m, i) => {
    const color = m.color || COLORS[i % COLORS.length];
    return `<div class="mrow" data-id="${esc(m.id || '')}" data-photo="${esc(m.photo || '')}">
    <div class="mside">
      <label class="mphoto" title="Fotka">${avatar({ ...m, color, name: m.name || '?' }, 'lg')}<input type="file" accept="image/*" class="mfile"><span class="mcam">${icon('camera')}</span></label>
      <input class="mcolor" type="color" value="${esc(color)}" aria-label="Barva">
    </div>
    <div class="mfields">
      <input class="mname" placeholder="Jméno" value="${esc(m.name || '')}" required>
      <input class="memail" type="email" placeholder="E-mail pro přihlášení" value="${esc(m.email || '')}" required>
      <div class="row2"><select class="mrole" aria-label="Role"><option value="rodic" ${m.role === 'rodic' ? 'selected' : ''}>Rodič</option><option value="dite" ${m.role === 'dite' ? 'selected' : ''}>Dítě</option></select>
      <select class="mgender" aria-label="Rod"><option value="m" ${m.gender !== 'f' ? 'selected' : ''}>Muž</option><option value="f" ${m.gender === 'f' ? 'selected' : ''}>Žena</option></select></div>
      <button type="button" class="btn link small mnophoto" ${m.photo ? '' : 'hidden'}>Odebrat fotku</button>
    </div>
    <button type="button" class="icon-btn mdel" aria-label="Odebrat člena">${icon('x')}</button>
  </div>`;
  }).join('');
}
function familyFormHtml(list) {
  return `<form id="famForm">
    <div id="mrows">${memberRowsHtml(list)}</div>
    <button type="button" class="btn ghost" id="maddrow">${icon('plus')}Přidat člena</button>
    <p class="hint">Fotku přidáš klepnutím na kolečko. E-maily musí odpovídat účtům založeným ve Firebase. Rodiče zadávají úkoly a předávají odměny, děti úkoly plní a sbírají body.</p>
    <p class="err" id="famErr"></p>
    <button class="btn primary wide" type="submit">Uložit rodinu</button>
  </form>`;
}
function bindFamilyForm(container, onSaved) {
  const rows = container.querySelector('#mrows');
  const refreshAv = (row) => {
    const m = { name: row.querySelector('.mname').value || '?', color: row.querySelector('.mcolor').value, photo: row.dataset.photo };
    row.querySelector('.mphoto .av').outerHTML = avatar(m, 'lg');
    row.querySelector('.mnophoto').hidden = !row.dataset.photo;
  };
  container.querySelector('#maddrow').onclick = () => {
    const n = rows.children.length;
    rows.insertAdjacentHTML('beforeend', memberRowsHtml([{ role: 'dite', color: COLORS[n % COLORS.length] }]));
  };
  rows.addEventListener('click', (e) => {
    const b = e.target.closest('.mdel'); if (b) b.closest('.mrow').remove();
    const np = e.target.closest('.mnophoto'); if (np) { const r = np.closest('.mrow'); r.dataset.photo = ''; refreshAv(r); }
  });
  rows.addEventListener('input', (e) => { if (e.target.matches('.mcolor, .mname')) refreshAv(e.target.closest('.mrow')); });
  rows.addEventListener('change', async (e) => {
    if (!e.target.matches('.mfile') || !e.target.files[0]) return;
    const row = e.target.closest('.mrow');
    try { row.dataset.photo = await resizePhoto(e.target.files[0]); refreshAv(row); } catch (x) { fail(x); }
  });
  container.querySelector('#famForm').onsubmit = async (e) => {
    e.preventDefault();
    const err = container.querySelector('#famErr');
    const list = [...rows.querySelectorAll('.mrow')].map(r => ({
      id: r.dataset.id || ('m' + uid().slice(0, 8)),
      name: r.querySelector('.mname').value.trim(),
      email: r.querySelector('.memail').value.trim().toLowerCase(),
      role: r.querySelector('.mrole').value,
      gender: r.querySelector('.mgender').value,
      color: r.querySelector('.mcolor').value,
      photo: r.dataset.photo || '',
    }));
    if (!list.length) { err.textContent = 'Přidej aspoň jednoho člena.'; return; }
    if (!list.some(m => m.role === 'rodic')) { err.textContent = 'Aspoň jeden člen musí být rodič.'; return; }
    if (new Set(list.map(m => m.email)).size !== list.length) { err.textContent = 'E-maily se nesmí opakovat.'; return; }
    if (S.user && !list.some(m => m.email === S.user.email.toLowerCase())) { err.textContent = 'Mezi členy musí být i tvůj e-mail (' + S.user.email + ').'; return; }
    const btn = container.querySelector('#famForm button[type=submit]');
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Ukládám...';
    try { await store.saveFamily(list); onSaved && onSaved(); } catch (x) {
      err.textContent = 'Uložení se nepovedlo. Pokud rodina už existuje, tvůj účet do ní nepatří. (' + (x && x.code ? x.code : x) + ')';
    } finally { btn.disabled = false; btn.textContent = label; }
  };
}
function setupHtml() {
  const email = (S.user && S.user.email) || '';
  return `<div class="auth wide">${brand()}<h1>Nastavení rodiny</h1>
    <p class="muted">Zadej členy rodiny. Dělá se to jen jednou, později v Nastavení.</p>
    <div class="card">${familyFormHtml([{ name: '', email, role: 'rodic', color: COLORS[0] }])}</div>
    <button class="btn link" data-action="logout">Odhlásit</button></div>`;
}
function bindSetup() { bindFamilyForm(root, null); }

// ---------- K vyřízení (pro rodiče)
// Žádost o změnu termínu ztrácí smysl, když se mezitím termín změnil nebo je úkol hotový.
function staleReq(r) {
  const t = (S.tasks || []).find(x => x.id === r.taskId);
  return !t || t.done || t.dueAt !== r.fromDue;
}
const openReq = (t) => (S.requests || []).find(r => r.taskId === t.id && r.status === 'ceka' && r.fromDue === (t.origDueAt ?? t.dueAt));

function pendingItems() {
  const red = (S.redemptions || []).filter(r => r.status === 'ceka').map(r => ({ kind: 'red', id: r.id, at: r.at, r }));
  const req = (S.requests || []).filter(r => r.status === 'ceka' && !staleReq(r)).map(r => ({ kind: 'req', id: r.id, at: r.at, r }));
  return [...red, ...req].sort((a, b) => a.at - b.at);
}

function pendingRow(p) {
  const r = p.r;
  if (p.kind === 'red') {
    return `<div class="pend">${avatarOf(r.memberId, 'sm')}<div class="pmain"><b>${esc(nameOf(r.memberId))} uplatňuje odměnu</b>
      <span>${esc(r.title)} · ${r.cost} bodů</span></div>
      <div class="pact"><button class="btn small primary" data-action="give" data-id="${esc(r.id)}">Předáno</button>
      <button class="btn small danger solid" data-action="reject" data-id="${esc(r.id)}">Zamítnout</button></div></div>`;
  }
  return `<div class="pend">${avatarOf(r.memberId, 'sm')}<div class="pmain"><b>${esc(nameOf(r.memberId))} ${r.type === 'skip' ? 'žádá o zrušení (nebylo potřeba)' : 'žádá o jiný termín'}</b>
    <span>${esc(r.title)}: ${r.type === 'skip' ? `termín ${esc(dueText(r.fromDue))}` : `${esc(dateText(r.fromDue))} → ${esc(dueText(r.toDue))}`}</span>${r.reason ? `<span class="why">„${esc(r.reason)}“</span>` : ''}</div>
    <div class="pact"><button class="btn small primary" data-action="reqyes" data-id="${esc(r.id)}">Schválit</button>
    <button class="btn small danger solid" data-action="reqno" data-id="${esc(r.id)}">Zamítnout</button></div></div>`;
}

function seenSet() { try { return new Set(JSON.parse(lsGet('domaci-ukoly-seen') || '[]')); } catch (e) { return new Set(); } }

function popupPending() {
  if (!isParent() || modalOpen()) return;
  const items = pendingItems();
  const seen = seenSet();
  const fresh = items.filter(p => !seen.has(p.id));
  if (!fresh.length) return;
  items.forEach(p => seen.add(p.id));
  lsSet('domaci-ukoly-seen', JSON.stringify([...seen].slice(-200)));
  openModal(`<h2>${icon('bell')} K vyřízení</h2><div class="plist">${items.map(pendingRow).join('')}</div>
    <div class="actions"><button class="btn ghost" data-action="close">Později</button></div>`);
}

function refreshPendingModal() {
  const list = modalEl.querySelector('.plist');
  if (!list) return;
  const items = pendingItems();
  if (!items.length) closeModal(); else list.innerHTML = items.map(pendingRow).join('');
}

// ---------- hlavní obrazovka
function mainHtml() {
  const m = me();
  const views = { moje: viewMine, vse: viewAll, prehled: viewOverview, odmeny: viewRewards, nastaveni: viewSettings };
  const nav = [['moje', 'home', 'Moje'], ['vse', 'list', 'Vše'], ['prehled', 'chart', 'Přehled'], ['odmeny', 'gift', 'Odměny'], ['nastaveni', 'sliders', 'Nastavení']];
  const d = new Date();
  const fab = isParent() && ['moje', 'vse'].includes(ui.view);
  const pend = isParent() ? pendingItems().length : 0;
  return `<header class="top"><div class="topin">
      <div><div class="date">${DAYS_FULL[d.getDay()]} ${d.getDate()}.${d.getMonth() + 1}.${S.mode === 'demo' ? ' <span class="demo">ukázka</span>' : ''}</div>
      <h1>${TITLES[ui.view]}</h1></div>
      <button class="mebtn" data-action="view" data-v="${isChild(m.id) ? 'odmeny' : 'nastaveni'}" aria-label="Můj profil">${isChild(m.id) ? `<span class="ptpill">${icon('star')}${balance(m.id)}</span>` : ''}${avatar(m)}</button>
    </div></header>
    <main class="content">${views[ui.view]()}</main>
    ${fab ? `<button class="fab" data-action="new" aria-label="Nový úkol">${icon('plus')}</button>` : ''}
    <nav class="bottom">${nav.map(([k, i, l]) => `<button class="${ui.view === k ? 'on' : ''}" data-action="view" data-v="${k}"><span class="ni">${icon(i)}${k === 'moje' && pend ? `<i class="dotn">${pend}</i>` : ''}</span>${l}</button>`).join('')}</nav>`;
}

// Otevřené úkoly se skutečným termínem a řešitelem (s ohledem na nepřítomnost)
function openTasks() {
  return (S.tasks || []).filter(t => !t.done).map(t => {
    const r = resolveTask(t);
    return { ...t, origDueAt: t.dueAt, origAssignee: t.assigneeId, dueAt: r.dueAt, assigneeId: r.assigneeId, shifted: r.shifted, substitute: r.substitute };
  });
}

function groupHtml(list, emptyHtml, showWho) {
  const t0 = startOfDay(Date.now());
  const buckets = [['Po termínu', [], 'late'], ['Dnes', [], 'today'], ['Zítra', [], 'tomorrow'], ['Příštích 7 dní', [], 'week'], ['Později', [], 'later']];
  list.slice().sort((a, b) => showAt(a) - showAt(b) || a.dueAt - b.dueAt || a.title.localeCompare(b.title, 'cs')).forEach(t => {
    let i;
    const at = showAt(t);  // úkol s rozmezím se ukazuje každý den rozmezí
    if (t.dueAt < t0) i = 0;
    else if (at < t0 + DAY) i = 1;
    else if (at < t0 + 2 * DAY) i = 2;
    else if (at < t0 + 7 * DAY) i = 3;
    else i = 4;
    buckets[i][1].push(t);
  });
  return buckets.filter(b => b[1].length || b[2] === 'today').map(([title, items, cls]) => {
    if (cls === 'today' && !items.length)  // oddíl Dnes zůstává vždy, i prázdný
      return `<section class="grp today"><h2>${title}</h2><p class="todaynone">${icon('check')}Na dnešek nejsou žádné úkoly.</p></section>`;
    if (cls === 'later') {  // vzdálené úkoly sbalené, rozbalí se klepnutím
      const open = !!ui.laterOpen;
      return `<section class="grp later ${open ? 'open' : ''}"><h2><button type="button" class="fold" data-action="later" aria-expanded="${open}">${title}<span class="count">${items.length}</span>${icon(open ? 'up' : 'down', 'fi')}</button></h2>
        ${open ? `<div class="tlist">${items.map(t => taskCard(t, cls, showWho)).join('')}</div>` : ''}</section>`;
    }
    return `<section class="grp ${cls}"><h2>${title}<span class="count">${items.length}</span></h2>
      <div class="tlist">${items.map(t => taskCard(t, cls, showWho)).join('')}</div></section>`;
  }).join('');
}

function taskCard(t, group, showWho) {
  const late = group === 'late';
  const pts = t.points && pointsFor(t.assigneeId);
  const req = openReq(t);
  return `<article class="task ${late ? 'late' : ''}" data-action="open" data-id="${esc(t.id)}" style="--c:${esc(colorOf(t.assigneeId))}">
    <button class="check" data-action="done" data-id="${esc(t.id)}" aria-label="Označit jako hotové">${icon('check')}</button>
    <div class="tb"><div class="tt">${esc(t.title)}</div>
      <div class="tm">${t.source === 'edookit' ? `<span class="school">${icon('book')}škola</span>` : ''}<span class="due">${icon('cal')}${esc(spanText(t))}</span>${t.shifted ? `<span class="shf">${icon('clock')}posunuto (nepřítomnost)</span>` : ''}${(t.rotation || []).length > 1 ? `<span class="rot" title="Úkol se střídá" aria-label="Úkol se střídá">${icon('swap')}</span>` : ''}${t.substitute ? `<span class="shf">${icon('swap')}zástup za: ${esc(nameOf(t.origAssignee))}</span>` : ''}${req ? `<span class="reqd">${icon('clock')}${req.type === 'skip' ? 'žádost o zrušení' : `žádost o ${esc(dateText(req.toDue))}`}</span>` : ''}</div>
      ${t.note ? `<div class="tn">${esc(t.note)}</div>` : ''}</div>
    <div class="tr">${pts ? `<span class="pts">${icon('star')}${t.points}</span>` : ''}${showWho ? avatarOf(t.assigneeId, 'sm') : ''}</div>
  </article>`;
}

function emptyState(text, sub) {
  return `<div class="empty">${icon('party')}<b>${text}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
}

function viewMine() {
  const m = me();
  const mine = openTasks().filter(t => isFor(t.assigneeId, m.id));
  const t0 = startOfDay(Date.now());
  const doneToday = (S.completions || []).filter(c => c.doneAt >= t0 && (c.byId === m.id || groupIds(c.memberId).includes(m.id))).length;
  const leftToday = mine.filter(t => showAt(t) < t0 + DAY).length;
  const total = doneToday + leftToday;
  const pct = total ? doneToday / total : 1;
  const mk = monthKey(Date.now());
  const monthC = (S.completions || []).filter(c => monthKey(c.doneAt) === mk);
  const sub = isChild(m.id)
    ? `${icon('star', 'st')}${monthC.reduce((a, c) => a + (awardsOf(c)[m.id] || 0), 0)} bodů tento měsíc`
    : `${icon('check')}${monthC.length} splněných úkolů v rodině tento měsíc`;
  const C = 2 * Math.PI * 26;
  const pend = isParent() ? pendingItems() : [];
  const hero = `<div class="hero">
      <svg class="ring" viewBox="0 0 64 64"><circle cx="32" cy="32" r="26" class="rbg"/><circle cx="32" cy="32" r="26" class="rfg" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct)}"/></svg>
      <div class="hnum">${total ? `${doneToday}<small>/${total}</small>` : icon('check')}</div>
      <div class="htext"><b>${total === 0 ? 'Na dnešek nic' : leftToday === 0 ? 'Dnešek máš hotový' : `Dnes zbývá ${leftToday}`}</b>
        <span>${sub}</span></div>
    </div>`;
  const pendHtml = pend.length ? `<section><h2 class="late">K vyřízení<span class="count">${pend.length}</span></h2><div class="plist card flush">${pend.map(pendingRow).join('')}</div></section>` : '';
  const install = installPrompt ? `<div class="banner">${icon('download')}<span>Přidej si aplikaci na plochu telefonu.</span><button class="btn small primary" data-action="install">Instalovat</button></div>` : '';
  const orphB = isParent() && orphanMembers().length ? `<div class="banner warnb" data-action="view" data-v="nastaveni">${icon('alert')}<span>Některé úkoly nemají člena rodiny. Oprav je v Nastavení.</span>${icon('right')}</div>` : '';
  return hero + orphB + absenceBanner() + install + pendHtml + groupHtml(mine, emptyState('Nemáš žádné úkoly', 'Užij si volno.'), false);
}

function viewAll() {
  const chips = [['all', 'Všichni', '#495057'], ...S.members.map(m => [m.id, m.name, m.color]), [ANYONE, 'Kdokoli', '#868e96']];
  let list = openTasks();
  if (ui.filter !== 'all') list = list.filter(t => t.assigneeId === ui.filter || (isGroup(t.assigneeId) && groupIds(t.assigneeId).includes(ui.filter)));
  return absenceBanner() + `<div class="chips scroll">${chips.map(([id, n, c]) => `<button class="chip ${ui.filter === id ? 'on' : ''}" style="--c:${esc(c)}" data-action="filter" data-f="${esc(id)}">${esc(n)}</button>`).join('')}</div>`
    + groupHtml(list, emptyState('Žádné otevřené úkoly'), true);
}

// ---------- přehled
function viewOverview() {
  const key = ui.month;
  const [y, mo] = key.split('-').map(Number);
  const from = new Date(y, mo - 1, 1).getTime();
  const to = new Date(y, mo, 1).getTime();
  const list = (S.completions || []).filter(c => c.doneAt >= from && c.doneAt < to).sort((a, b) => b.doneAt - a.doneAt);
  const isCurrent = key === monthKey(Date.now());
  const t0 = startOfDay(Date.now());
  const stats = S.members.map(m => {
    const done = list.filter(c => (c.kind || 'done') === 'done');
    const own = done.filter(c => groupIds(c.memberId).includes(m.id) && !(c.help && c.help.type === 'full'));
    const helped = done.filter(c => c.help && (c.help.helpers || []).includes(m.id));
    const missed = list.filter(c => c.kind === 'penalty' && groupIds(c.memberId).includes(m.id)).length;
    const late = isCurrent ? openTasks().filter(t => groupIds(t.assigneeId).includes(m.id) && t.dueAt < t0).length : 0;
    const pts = list.reduce((a, c) => a + (awardsOf(c)[m.id] || 0), 0);
    return { m, n: own.length, helped: helped.length, onTime: own.filter(c => c.onTime).length, pts, late, missed, kid: m.role === 'dite' };
  }).sort((a, b) => (b.n + b.helped) - (a.n + a.helped));
  const max = Math.max(1, ...stats.map(s => s.n + s.helped));
  const doneList = list.filter(c => (c.kind || 'done') === 'done');
  const total = doneList.length;
  const onTime = doneList.filter(c => c.onTime).length;
  const kidPts = list.reduce((a, c) => a + Object.values(awardsOf(c)).reduce((x, v) => x + v, 0), 0);

  const statRows = stats.map(s => `<div class="stat">
      ${avatar(s.m)}
      <div class="sbody"><div class="shead"><b>${esc(s.m.name)}</b><span>${s.n} úkolů${s.helped ? ` + ${s.helped}× pomoc` : ''}</span></div>
        <div class="bar"><i style="width:${Math.max(2, Math.round(s.n / max * 100))}%;--c:${esc(s.m.color)}"></i><i class="hb" style="width:${Math.round(s.helped / max * 100)}%;--c:${esc(s.m.color)}"></i></div>
        <div class="smeta"><span>včas ${s.n ? Math.round(s.onTime / s.n * 100) : 0} %</span>${s.kid ? `<span class="sp">${icon('star')}${s.pts}</span>` : ''}${s.missed ? `<span class="lt">nesplněno ${s.missed}×</span>` : ''}${s.late ? `<span class="lt">${icon('alert')}teď po termínu ${s.late}</span>` : ''}</div></div>
    </div>`).join('');

  const shown = ui.histAll ? list : list.slice(0, 25);
  const byDay = new Map();
  shown.forEach(c => { const k = startOfDay(c.doneAt); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(c); });
  const meM = me();
  const hist = [...byDay.entries()].map(([d, items]) => {
    const dl = dayLabel(d);
    const label = /^(dnes|včera)$/.test(dl) ? `${dl} ${dateText(d)}` : dl;
    return `<h3>${esc(label)}</h3><div class="hlist">` + items.map(c => {
      const editable = isParent() || ((c.kind || 'done') === 'done' && (groupIds(c.memberId).includes(meM.id) || c.byId === meM.id));
      const total = Object.values(awardsOf(c)).reduce((a, v) => a + v, 0);
      const ht = helpText(c);
      return `<div class="hrow ${editable ? 'tap' : ''}" ${editable ? `data-action="comp" data-id="${esc(c.id)}"` : ''}>${avatarOf(c.memberId, 'sm')}
        <div class="hmain"><div class="htitle">${esc(c.title)}${c.adhoc ? ' <span class="adhoc">mimo plán</span>' : ''}${c.kind === 'bonus' ? ' <span class="adhoc">body</span>' : ''}</div>
        <div class="hsub">${c.kind === 'penalty' ? `${esc(nameOf(c.memberId))} · <span class="lt">nesplněno v termínu</span>`
          : c.kind === 'skip' ? `${esc(nameOf(c.memberId))} · nebylo potřeba`
          : c.kind === 'bonus' ? `${esc(nameOf(c.memberId))} · ${bonusVerb(c)} ${esc(nameOf(c.byId))}`
          : `${esc(nameOf(c.memberId))} ${prep(c.doneAt)} ${hm(c.doneAt)}${c.onTime ? '' : ' · <span class="lt">pozdě</span>'}`}${ht ? ` · ${esc(ht)}` : ''}${c.adjust && Object.keys(c.adjust).length ? ' · body upraveny' : ''}</div></div>
        ${total ? `<span class="pts ${total < 0 ? 'minus' : ''}">${icon('star')}${total > 0 ? total : '-' + Math.abs(total)}</span>` : ''}
        ${editable ? `<span class="chev">${icon('right')}</span>` : ''}</div>`;
    }).join('') + '</div>';
  }).join('');

  return `<div class="monthnav"><button class="icon-btn" data-action="month" data-d="-1" aria-label="Předchozí měsíc">${icon('left')}</button>
      <b>${monthLabel(key)}</b>
      <button class="icon-btn" data-action="month" data-d="1" ${isCurrent ? 'disabled' : ''} aria-label="Další měsíc">${icon('right')}</button></div>
    <div class="summary"><div><b>${total}</b><span>splněno</span></div><div><b>${total ? Math.round(onTime / total * 100) : 0}<small>%</small></b><span>včas</span></div>
      <div><b>${kidPts}</b><span>bodů dětem</span></div></div>
    <section><h2>Podle členů</h2><div class="card flush">${statRows}</div></section>
    <section><h2>Historie</h2>${hist || emptyState('V tomto měsíci zatím nic')}
      ${!ui.histAll && list.length > 25 ? `<button class="btn ghost wide" data-action="histall">Zobrazit všech ${list.length}</button>` : ''}</section>`;
}

// ---------- odměny
function viewRewards() {
  const m = me();
  const parent = isParent();
  const child = isChild(m.id);
  const bal = child ? balance(m.id) : 0;
  const pending = (S.redemptions || []).filter(r => r.status === 'ceka').sort((a, b) => a.at - b.at);
  const history = (S.redemptions || []).filter(r => r.status !== 'ceka').sort((a, b) => (b.resolvedAt || b.at) - (a.resolvedAt || a.at)).slice(0, 20);
  const board = kids().sort((a, b) => balance(b.id) - balance(a.id));
  const rewards = (S.rewards || []).slice().sort((a, b) => a.cost - b.cost);
  const next = rewards.find(r => r.cost > bal);
  const hero = child ? `<div class="balance">
      <div class="bl"><span>Tvoje body</span><b>${bal}</b>${next ? `<small>Do odměny „${esc(next.title)}“ chybí ${next.cost - bal}</small>` : ''}</div>
      <div class="bi">${icon('star')}</div></div>` : '';
  return `${hero}
    <section><h2>Body dětí</h2><div class="card flush">${board.map(x => `<div class="brow">${avatar(x)}<span>${esc(x.name)}</span><b>${balance(x.id)}</b></div>`).join('') || '<p class="hint">V rodině nejsou žádné děti.</p>'}</div>
      ${parent && board.length ? `<button class="btn ghost wide" data-action="bonus">${icon('star')}Udělit nebo strhnout body</button>` : ''}</section>
    ${pending.length ? `<section><h2 class="late">Čeká na předání<span class="count">${pending.length}</span></h2><div class="tlist">${pending.map(r => `
      <div class="rew"><span class="ric">${rewardIcon(r)}</span><div class="rmain"><b>${esc(r.title)}</b><span>${esc(nameOf(r.memberId))} · ${r.cost} bodů</span></div>
      ${parent ? `<div class="pact"><button class="btn small primary" data-action="give" data-id="${esc(r.id)}">Předáno</button><button class="btn small danger solid" data-action="reject" data-id="${esc(r.id)}">Zamítnout</button></div>`
        : (r.memberId === m.id ? '<span class="tagw">čeká</span>' : '')}</div>`).join('')}</div></section>` : ''}
    <section><h2>Odměny</h2><div class="rgrid">
      ${rewards.map(r => `<div class="rcard ${child && bal >= r.cost ? 'can' : ''}" ${parent ? `data-action="editreward" data-id="${esc(r.id)}"` : ''}>
        <span class="ric">${rewardIcon(r)}</span><b>${esc(r.title)}</b>${r.desc ? `<p class="rdesc">${esc(r.desc)}</p>` : ''}<span class="cost">${icon('star')}${r.cost}</span>
        ${child ? `<button class="btn small ${bal >= r.cost ? 'primary' : ''}" data-action="redeem" data-id="${esc(r.id)}" ${bal >= r.cost ? '' : 'disabled'}>Uplatnit</button>` : ''}</div>`).join('')}
      ${parent ? `<button class="rcard add" data-action="newreward">${icon('plus')}<b>Nová odměna</b></button>` : ''}
      </div>${!rewards.length && !parent ? emptyState('Zatím žádné odměny') : ''}
    </section>
    ${history.length ? `<section><h2>Historie odměn</h2><div class="hlist">${history.map(r => `<div class="hrow">${avatarOf(r.memberId, 'sm')}
      <div class="hmain"><div class="htitle">${esc(r.title)}</div><div class="hsub">${esc(nameOf(r.memberId))} · ${dayLabel(r.resolvedAt || r.at)} · ${r.status === 'predano' ? byGender(r.resolvedBy, 'předal', 'předala') : byGender(r.resolvedBy, 'zamítl', 'zamítla')} ${esc(r.resolvedBy ? nameOf(r.resolvedBy) : '')}</div></div>
      <span class="pts neg">${r.status === 'predano' ? '-' + r.cost : '0'}</span></div>`).join('')}</div></section>` : ''}`;
}

// ---------- Edookit (školní úkoly a písemky)
function edookitSettingsHtml() {
  const st = settings();
  const ed = st.edookit || { enabled: true, map: {} };
  const status = S.edookitStatus;
  const at = status && status.at ? (status.at.toMillis ? status.at.toMillis() : status.at) : null;
  const stText = !status ? 'Synchronizace zatím neproběhla. Spouští se na GitHubu mezi 12. a 18. hodinou každou hodinu.'
    : status.ok ? `Naposledy ${dayLabel(at)} ${prep(at)} ${hm(at)}: nových ${status.created || 0}, změněných ${status.updated || 0}, smazaných ${status.removed || 0}.`
      : `Chyba ${at ? `${dayLabel(at)} ${prep(at)} ${hm(at)}` : ''}: ${status.error || 'neznámá'}`;
  const studs = S.edookitStudents || [];
  return `<section class="card"><h3 class="ch">${icon('book')}Škola (Edookit)</h3>
    <p class="hint ${status && !status.ok ? 'lt' : ''}">${esc(stText)}</p>
    <label class="switch"><input type="checkbox" id="edkOn" ${ed.enabled !== false ? 'checked' : ''}><span></span>Načítat domácí úkoly a písemky</label>
    ${studs.length ? `<div class="fl"><span>Žák v Edookitu → člen rodiny</span></div>
      ${studs.map(n => `<div class="row2 edkmap"><span class="hint grow">${esc(n)}</span><select data-student="${esc(n)}">
        <option value="">Automaticky</option>${kids().map(k => `<option value="${esc(k.id)}" ${(ed.map || {})[n] === k.id ? 'selected' : ''}>${esc(k.name)}</option>`).join('')}
        <option value="-" ${(ed.map || {})[n] === '-' ? 'selected' : ''}>Nenačítat</option></select></div>`).join('')}` : ''}
    <p class="hint">Domácí úkol („Udělat domácí úkol z ...“) i písemka („Připravit se na písemku z ...“) se zapíší ke splnění den předem, před každým školním dnem „Připravit aktovku“ se zkráceným rozvrhem. Načítá se mezi 12. a 18. hodinou. Školní úkoly jsou bez bodů a bez srážek.</p>
    <button type="button" class="btn ghost small" data-action="edksave">Uložit</button></section>`;
}

// ---------- nepřítomnost
const fmtD = (k) => { const d = new Date(k + 'T12:00'); return `${d.getDate()}.${d.getMonth() + 1}.${d.getFullYear()}`; };
function absWho(a) {
  if (a.all) return 'celá rodina';
  return (a.members || []).map(nameOf).join(', ');
}
function absenceBanner() {
  const act = activeAbsences();
  if (!act.length) return '';
  return act.map(a => `<div class="banner abs">${icon('moon')}<span><b>Pozastaveno do ${fmtD(a.to)}</b> · ${esc(absWho(a))}${a.note ? ` · ${esc(a.note)}` : ''}</span>
    ${isParent() ? `<button class="btn small ghost" data-action="absend" data-id="${esc(a.id)}">Ukončit</button>` : ''}</div>`).join('');
}
function absenceListHtml(list) {
  const k = ymd(Date.now());
  const items = (list || []).filter(a => a.to >= ymd(Date.now() - 30 * DAY)).sort((a, b) => a.from.localeCompare(b.from));
  if (!items.length) return '<p class="hint">Žádná nepřítomnost není naplánovaná.</p>';
  return items.map(a => {
    const state = a.from > k ? 'naplánováno' : a.to >= k ? 'probíhá' : 'skončilo';
    return `<div class="absrow"><div class="pmain"><b>${fmtD(a.from)} - ${fmtD(a.to)}</b><span>${esc(absWho(a))}${a.note ? ` · ${esc(a.note)}` : ''} · ${state}</span></div>
      <div class="pact">${state === 'probíhá' ? `<button type="button" class="btn small primary" data-action="absend" data-id="${esc(a.id)}">Ukončit nyní</button>` : ''}
      ${state !== 'skončilo' ? `<button type="button" class="btn small ghost" data-action="absedit" data-id="${esc(a.id)}">Upravit</button>` : ''}
      <button type="button" class="btn small danger solid" data-action="absdel" data-id="${esc(a.id)}">Smazat</button></div></div>`;
  }).join('');
}
function saveAbsences(list, msg) {
  store.saveSettings({ ...settings(), absences: list }).then(() => toast(msg)).catch(fail);
}
function absenceForm(a) {
  const tomorrow = ymd(Date.now() + DAY);
  const cur = a || { from: tomorrow, to: ymd(Date.now() + 7 * DAY), all: true, members: [], note: '' };
  openModal(`<form id="absForm"><h2>${a ? 'Upravit nepřítomnost' : 'Pozastavit úkoly'}</h2>
    <p class="hint">Opakované úkoly, které by vyšly na dobu nepřítomnosti, se posunou na den po jejím konci. Při nepřítomnosti jen některých členů plní střídané úkoly ten, kdo je doma.</p>
    <div class="row2"><label>Od<input type="date" name="from" required value="${esc(cur.from)}"></label><label>Do (včetně)<input type="date" name="to" required value="${esc(cur.to)}"></label></div>
    <label class="switch"><input type="checkbox" name="all" ${cur.all ? 'checked' : ''}><span></span>Celá rodina</label>
    <div class="chips sel" id="absWho">${S.members.map(x => `<label class="chip" style="--c:${esc(x.color)}"><input type="checkbox" value="${esc(x.id)}" ${(cur.members || []).includes(x.id) ? 'checked' : ''}>${esc(x.name)}</label>`).join('')}</div>
    <label>Poznámka<input name="note" maxlength="60" value="${esc(cur.note || '')}" placeholder="např. Dovolená, tábor"></label>
    <p class="err" id="absErr"></p>
    <div class="actions"><button type="button" class="btn ghost" data-action="close">Zrušit</button><button class="btn primary" type="submit">Uložit</button></div></form>`, (sheet) => {
    const f = sheet.querySelector('#absForm');
    const sync = () => { sheet.querySelector('#absWho').hidden = f.all.checked; };
    f.all.onchange = sync; sync();
    f.onsubmit = (e) => {
      e.preventDefault();
      const err = sheet.querySelector('#absErr');
      const members = [...sheet.querySelectorAll('#absWho input:checked')].map(i => i.value);
      if (f.to.value < f.from.value) { err.textContent = 'Konec nesmí být před začátkem.'; return; }
      if (!f.all.checked && !members.length) { err.textContent = 'Vyber, kdo nebude doma.'; return; }
      const item = { id: a ? a.id : 'a' + uid().slice(0, 8), from: f.from.value, to: f.to.value, all: f.all.checked,
        members: f.all.checked ? [] : members, note: f.note.value.trim() };
      const list = (settings().absences || []).filter(x => x.id !== item.id).concat(item);
      closeModal();
      saveAbsences(list, 'Nepřítomnost uložena');
    };
  });
}

// ---------- nastavení
function vacRowsHtml(list) {
  return list.map(v => `<div class="vrow"><input class="vname" value="${esc(v.name || '')}" placeholder="Název" aria-label="Název">
    <div class="row2"><input type="date" class="vfrom" value="${esc(v.from || '')}" aria-label="Od"><input type="date" class="vto" value="${esc(v.to || '')}" aria-label="Do"></div>
    <button type="button" class="icon-btn vdel" aria-label="Odebrat">${icon('x')}</button></div>`).join('');
}

function vacListHtml(okres) {
  const now = new Date();
  const Y = now.getMonth() >= 8 ? now.getFullYear() : now.getFullYear() - 1;
  const fmt = (v) => v.from === v.to ? dateText(new Date(v.from + 'T12:00')) + new Date(v.from + 'T12:00').getFullYear()
    : `${dateText(new Date(v.from + 'T12:00'))} - ${dateText(new Date(v.to + 'T12:00'))}${new Date(v.to + 'T12:00').getFullYear()}`;
  return [Y, Y + 1].map(y => {
    const merged = [];
    schoolVacations(y, okres).forEach(v => {
      const last = merged[merged.length - 1];
      if (last && last.name === v.name) last.extra = (last.extra || []).concat(v); else merged.push({ ...v });
    });
    return `<div class="vyear"><b>Školní rok ${y}/${y + 1}</b>${merged.map(v => `<div class="vline"><span>${esc(v.name)}</span><span>${[v, ...(v.extra || [])].map(fmt).join(', ')}</span></div>`).join('')}</div>`;
  }).join('');
}

function viewSettings() {
  const m = me();
  const parent = isParent();
  const st = settings();
  let pushState;
  if (S.mode === 'demo') pushState = 'V ukázkovém režimu upozornění nefungují.';
  else if (!store.pushAvailable) pushState = 'Nejsou nastavená (chybí vapidKey) nebo je prohlížeč nepodporuje.';
  else if (Notification.permission === 'granted' && lsGet('domaci-ukoly-push') === m.id) pushState = 'Zapnuto na tomto telefonu.';
  else if (Notification.permission === 'denied') pushState = 'Zablokováno v prohlížeči. Povol je v nastavení webu.';
  else pushState = 'Na tomto telefonu vypnuto.';
  const mp = myPrefs();
  const extra = (st.extraOff || []).slice().sort((a, b) => (a.from || '').localeCompare(b.from || ''));
  const okres = st.okres || 'Brno-město';
  const orph = parent ? orphanMembers() : [];
  return `<section class="card profile">${avatar(m, 'lg')}<div><b>${esc(m.name)}</b><span>${esc(m.email)} · ${m.role === 'rodic' ? 'rodič' : 'dítě'}</span></div></section>
    ${orph.length ? orphanHtml(orph) : ''}
    ${S.mode === 'demo' ? `<section class="card"><h3 class="ch">Ukázkový režim</h3><p class="hint">Data jsou jen v tomto prohlížeči. Vyzkoušej, jak aplikaci vidí ostatní:</p>
        <div class="chips">${S.members.map(x => `<button class="chip ${x.id === m.id ? 'on' : ''}" style="--c:${esc(x.color)}" data-action="switch" data-id="${esc(x.id)}">${esc(x.name)}</button>`).join('')}</div>
        <button class="btn small ghost" data-action="demoreset">${icon('undo')}Obnovit ukázková data</button></section>` : ''}
    <section class="card"><h3 class="ch">${icon('bell')}Moje upozornění</h3><p class="hint">${esc(pushState)}</p>
      <button class="btn primary" data-action="push" ${S.mode === 'demo' ? 'disabled' : ''}>Zapnout upozornění na tomto telefonu</button>
      <form id="myForm">
        <label class="switch"><input type="checkbox" name="digestOn" ${mp.digestOn !== false ? 'checked' : ''}><span></span>Denní přehled úkolů</label>
        <div class="row2"><span class="hint grow">Čas denního přehledu</span><input type="time" name="digestTime" value="${esc(mp.digestTime)}" required></div>
        <label class="switch"><input type="checkbox" name="eveningOn" ${mp.eveningOn !== false ? 'checked' : ''}><span></span>Večerní upozornění na nesplněné úkoly</label>
        <div class="row2"><span class="hint grow">Čas večerního upozornění</span><input type="time" name="eveningTime" value="${esc(mp.eveningTime)}" required></div>
        <button class="btn ghost small" type="submit">Uložit moje upozornění</button>
      </form></section>
    ${parent ? `<section class="card"><h3 class="ch">${icon('moon')}Nepřítomnost a pozastavení úkolů</h3>
      <div id="abslist">${absenceListHtml(st.absences)}</div>
      <button type="button" class="btn ghost small" data-action="absnew">${icon('plus')}Pozastavit úkoly</button></section>` : ''}
    ${parent ? `<form id="stForm">
      <section class="card"><h3 class="ch">${icon('sun')}Připomínky u nových úkolů</h3>
        <label>Výchozí připomínka u nových úkolů</label>
        <div class="row2"><select name="remindDay"><option value="0" ${Number(st.remindDay) === 0 ? 'selected' : ''}>V den termínu</option><option value="1" ${Number(st.remindDay) === 1 ? 'selected' : ''}>Den předem</option></select>
          <input type="time" name="remindTime" value="${esc(st.remindTime || '16:00')}" required></div>
      </section>
      <section class="card"><h3 class="ch">${icon('cal')}Školní prázdniny</h3>
        <p class="hint">Státní svátky i školní prázdniny aplikace počítá automaticky podle vyhlášky o organizaci školního roku. Stačí vybrat okres, kde sídlí škola (kvůli jarním prázdninám).</p>
        <label>Okres školy<select name="okres">${OKRESY.map(o => `<option ${o === okres ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select></label>
        <div id="vlist">${vacListHtml(okres)}</div>
        <div class="fl"><span>Další volno (ředitelské volno, škola v přírodě...)</span></div>
        <div id="vrows">${vacRowsHtml(extra)}</div>
        <button type="button" class="btn ghost small" id="vadd">${icon('plus')}Přidat volno</button>
      </section>
      <button class="btn primary wide" type="submit">Uložit nastavení</button>
    </form>` : ''}
    ${parent ? edookitSettingsHtml() : ''}
    ${installPrompt ? `<section class="card"><h3 class="ch">${icon('download')}Instalace</h3><button class="btn" data-action="install">Přidat aplikaci na plochu</button></section>` : ''}
    ${parent ? `<section class="card"><h3 class="ch">${icon('users')}Členové rodiny</h3>${S.members.map(x => `<div class="brow">${avatar(x, 'sm')}<span>${esc(x.name)}</span><small>${x.role === 'rodic' ? 'rodič' : 'dítě'}</small></div>`).join('')}
      <button class="btn ghost" data-action="family">Upravit členy a fotky</button></section>` : ''}
    ${S.mode === 'firebase' ? `<button class="btn ghost wide" data-action="logout">${icon('logout')}Odhlásit</button>` : ''}
    <p class="hint center-t">Moje úkoly · verze 1.15</p>`;
}

// ---------- oprava: záznamy se starými (neexistujícími) členy, např. po novém zadání rodiny
const foldName = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
function orphanMembers() {
  if (S.mode !== 'firebase') return [];
  const known = new Set((S.members || []).map(x => x.id));
  const info = new Map();
  const get = (id) => {
    if (!id || typeof id !== 'string' || known.has(id) || id === ANYONE || id === 'edookit') return null;
    if (!info.has(id)) info.set(id, { id, open: 0, done: 0, titles: [], students: new Set(), created: 0, resolved: 0, points: 0 });
    return info.get(id);
  };
  const title = (o, t) => { if (t && o.titles.length < 4 && !o.titles.includes(t)) o.titles.push(t); };
  (S.tasks || []).forEach(t => {
    [...groupIds(t.assigneeId), ...(t.rotation || [])].forEach(id => { const o = get(id); if (o) { if (!t.done) o.open++; title(o, t.title); if (t.edookitStudent) o.students.add(t.edookitStudent); } });
    const c = get(t.createdBy); if (c) c.created++;
  });
  (S.completions || []).forEach(c => {
    groupIds(c.memberId).forEach(id => { const o = get(id); if (o) { o.done++; title(o, c.title); } });
    const by = get(c.byId); if (by && c.byId !== c.memberId) by.done++;
  });
  (S.redemptions || []).forEach(r => { get(r.memberId); const o = get(r.resolvedBy); if (o) o.resolved++; });
  Object.entries(S.points || {}).forEach(([id, v]) => { const o = get(id); if (o) o.points += Number(v) || 0; });
  Object.values((settings().edookit || {}).map || {}).forEach(get);
  return [...info.values()].map(o => {
    const st = [...o.students];
    const guess = st.length ? (S.members.find(m => m.role === 'dite' && foldName(m.name).startsWith(foldName(st[0]).split(' ')[0]))
      || S.members.find(m => m.role === 'dite' && foldName(st[0]).startsWith(foldName(m.name)))) : null;
    return { ...o, students: st, guess: guess ? guess.id : '' };
  });
}

function orphanHtml(list) {
  return `<section class="card warn"><h3 class="ch">${icon('alert')}Záznamy bez člena rodiny</h3>
    <p class="hint">Některé úkoly a body patří členům, kteří už v rodině nejsou (nejspíš po novém zadání rodiny). Přiřaď je současným členům a dej Opravit. Úkoly, historie i body se převedou.</p>
    ${list.map((o, i) => `<div class="orph"><div class="om"><b>Neznámý člen ${i + 1}</b>
      <span>${[o.students.length ? 'škola: ' + o.students.join(', ') : '', o.open ? `otevřených úkolů ${o.open}` : '', o.done ? `v historii ${o.done}` : '', o.points ? `body ${o.points}` : '', o.created ? `zakládal(a) úkoly ${o.created}×` : '', o.resolved ? 'vyřizoval(a) odměny' : ''].filter(Boolean).map(esc).join(' · ')}</span>
      ${o.titles.length ? `<small>${o.titles.map(esc).join(', ')}</small>` : ''}</div>
      <select class="orphsel" data-old="${esc(o.id)}"><option value="">Nevím / nechat</option>${S.members.map(m => `<option value="${esc(m.id)}" ${o.guess === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></div>`).join('')}
    <button class="btn primary" data-action="orphfix">Opravit</button></section>`;
}

// Osobní nastavení upozornění (každý člen zvlášť; výchozí hodnoty z nastavení rodiny)
function myPrefs() {
  const st = settings();
  const own = ((S.prefs || {})[me().id]) || {};
  return {
    digestOn: own.digestOn ?? st.digestOn ?? true, digestTime: own.digestTime || st.digestTime || '15:00',
    eveningOn: own.eveningOn ?? st.eveningOn ?? true, eveningTime: own.eveningTime || st.eveningTime || '20:00',
  };
}

function bindSettingsForm() {
  const mf = document.getElementById('myForm');
  if (mf) mf.onsubmit = (e) => {
    e.preventDefault();
    store.savePrefs(me().id, { digestOn: mf.digestOn.checked, digestTime: mf.digestTime.value,
      eveningOn: mf.eveningOn.checked, eveningTime: mf.eveningTime.value })
      .then(() => toast('Upozornění uložena')).catch(fail);
  };
  const f = document.getElementById('stForm');
  if (!f) return;
  const rows = f.querySelector('#vrows');
  f.okres.onchange = () => { f.querySelector('#vlist').innerHTML = vacListHtml(f.okres.value); };
  f.querySelector('#vadd').onclick = () => rows.insertAdjacentHTML('beforeend', vacRowsHtml([{ name: 'Ředitelské volno', from: '', to: '' }]));
  rows.addEventListener('click', (e) => { const b = e.target.closest('.vdel'); if (b) b.closest('.vrow').remove(); });
  f.onsubmit = (e) => {
    e.preventDefault();
    const extraOff = [...rows.querySelectorAll('.vrow')].map(r => {
      const from = r.querySelector('.vfrom').value;
      const to = r.querySelector('.vto').value || from;
      return { name: r.querySelector('.vname').value.trim(), from, to: to < from ? from : to };
    }).filter(v => v.from);
    store.saveSettings({
      ...settings(),
      remindDay: Number(f.remindDay.value), remindTime: f.remindTime.value,
      okres: f.okres.value, extraOff,
    }).then(() => toast('Nastavení uloženo')).catch(fail);
  };
}

// ---------------------------------------------------------------- detail úkolu (děti)
function taskDetail(raw) {
  const m = me();
  const rv = resolveTask(raw);
  const t = { ...raw, dueAt: rv.dueAt, assigneeId: rv.assigneeId, origDueAt: raw.dueAt };
  const rec = describeRecurrence(t.recurrence);
  const rot = (t.rotation || []).length > 1 ? t.rotation.map(nameOf).join(' → ') : '';
  const rows = [
    ['users', 'Kdo', esc(nameOf(t.assigneeId))],
    ['cal', 'Termín', esc(spanText(t))],
    rec && ['repeat', 'Opakování', esc(rec)],
    rot && ['swap', 'Střídání', esc(rot)],
    t.remind && t.remind.time && ['bell', 'Připomínka', esc(remindText(t.remind, spanDays(t)))],
    t.points && pointsFor(t.assigneeId) && ['star', 'Body', '+' + t.points],
  ].filter(Boolean);
  const mineTask = isFor(t.assigneeId, m.id);
  const req = openReq(t);
  openModal(`<h2>${esc(t.title)}</h2>
    <div class="detail">${rows.map(([i, l, v]) => `<div>${icon(i)}<span>${l}</span><b>${v}</b></div>`).join('')}</div>
    ${t.note ? `<p class="note">${esc(t.note)}</p>` : ''}
    ${req ? `<p class="info">${icon('clock')}${req.type === 'skip' ? 'Žádost o zrušení' : `Žádost o termín ${esc(dueText(req.toDue))}`} čeká na rodiče.</p>` : ''}
    ${mineTask && !req ? `<div class="actions left"><button class="btn ghost small" data-action="askdate" data-id="${esc(t.id)}">${icon('cal')}Jiný termín</button>
      <button class="btn ghost small" data-action="askskip" data-id="${esc(t.id)}">${icon('x')}Nebylo potřeba</button></div>` : ''}
    <div class="actions"><button class="btn ghost" data-action="close">Zavřít</button>
      <button class="btn primary" data-action="done" data-id="${esc(t.id)}">${icon('check')}Hotovo</button></div>`);
}

function requestForm(t) {
  const min = ymd(Date.now() + DAY);
  openModal(`<form id="reqForm"><h2>Požádat o jiný termín</h2>
    <p class="hint">${esc(t.title)} · teď ${esc(dueText(t.dueAt))}</p>
    <div class="fl"><span>Nový termín</span></div>
    <input type="date" name="date" required min="${min}" value="${ymd(Math.max(t.dueAt + DAY, Date.now() + DAY))}">
    <div class="fl"><span>Proč</span></div>
    <textarea name="reason" rows="2" maxlength="300" placeholder="např. V sobotu mám turnaj"></textarea>
    <div class="actions"><button type="button" class="btn ghost" data-action="close">Zrušit</button><button class="btn primary" type="submit">Odeslat rodičům</button></div></form>`, (sheet) => {
    const f = sheet.querySelector('#reqForm');
    f.onsubmit = (e) => {
      e.preventDefault();
      const [Y, M, D] = f.date.value.split('-').map(Number);
      closeModal();
      store.request('deadline', t, me().id, endOfDay(new Date(Y, M - 1, D).getTime()), f.reason.value.trim())
        .then(() => toast('Žádost odeslána rodičům')).catch(fail);
    };
  });
}

function skipRequestForm(t) {
  openModal(`<form id="skForm"><h2>Nebylo potřeba?</h2>
    <p class="hint">${esc(t.title)} · ${esc(dueText(t.dueAt))}. Když rodič žádost schválí, úkol se bez srážky posune na další termín.</p>
    <div class="fl"><span>Proč to nebylo potřeba</span></div>
    <textarea name="reason" rows="2" maxlength="300" required placeholder="např. Myčka nebyla plná"></textarea>
    <div class="actions"><button type="button" class="btn ghost" data-action="close">Zrušit</button><button class="btn primary" type="submit">Odeslat rodičům</button></div></form>`, (sheet) => {
    const f = sheet.querySelector('#skForm');
    f.onsubmit = (e) => {
      e.preventDefault();
      closeModal();
      store.request('skip', t, me().id, null, f.reason.value.trim()).then(() => toast('Žádost odeslána rodičům')).catch(fail);
    };
  });
}

// Srážky za nesplnění v termínu (zapíše kterékoli zařízení, záznam má pevné ID, takže se nezdvojí)
let lastSweep = 0;
function sweep() {
  if (!store || !store.penaltySweep || Date.now() - lastSweep < 30000) return;
  lastSweep = Date.now();
  setTimeout(() => { try { const p = store.penaltySweep(); if (p && p.catch) p.catch(() => {}); } catch (e) { /* nevadí */ } }, 0);
}

// ---------------------------------------------------------------- mimořádné body od rodiče
function bonusVerb(c) {
  return (Number(c.points) || 0) < 0 ? byGender(c.byId, 'strhl', 'strhla') : byGender(c.byId, 'udělil', 'udělila');
}

function bonusForm() {
  const ks = kids();
  if (!ks.length) return;
  openModal(`<form id="bonusForm"><h2>Udělit nebo strhnout body</h2>
    <div class="fl"><span>Komu</span></div>
    <div class="chips sel">${ks.map((x, i) => `<label class="chip" style="--c:${esc(x.color)}"><input type="radio" name="who" value="${esc(x.id)}" ${i === 0 ? 'checked' : ''}>${esc(x.name)}</label>`).join('')}</div>
    <div class="fl"><span>Body</span></div>
    <div class="stepper"><button type="button" class="icon-btn" data-bstep="-1" aria-label="Méně">${icon('minus')}</button>
      <input type="number" name="points" min="-100" max="100" value="1" aria-label="Body"><button type="button" class="icon-btn" data-bstep="1" aria-label="Více">${icon('plus')}</button></div>
    <p class="hint">Záporné číslo body strhne (např. -2).</p>
    <div class="fl"><span>Za co</span></div>
    <input type="text" name="title" maxlength="80" placeholder="Např. jednička z matematiky, pomoc sousedce" required>
    <div class="fl"><span>Datum</span></div>
    <input type="date" name="date" value="${ymd(Date.now())}" max="${ymd(Date.now())}">
    <p class="err" id="bonusErr"></p>
    <div class="actions"><button type="button" class="btn ghost" data-action="close">Zrušit</button><button class="btn primary" type="submit">Uložit</button></div></form>`, (sheet) => {
    const f = sheet.querySelector('#bonusForm');
    sheet.querySelectorAll('[data-bstep]').forEach(b => b.onclick = () => {
      const inp = f.points;
      inp.value = Math.min(100, Math.max(-100, (parseInt(inp.value, 10) || 0) + Number(b.dataset.bstep)));
    });
    f.onsubmit = (e) => {
      e.preventDefault();
      const points = parseInt(f.points.value, 10) || 0;
      const title = f.title.value.trim();
      if (!points) { sheet.querySelector('#bonusErr').textContent = 'Zadej počet bodů (kladný nebo záporný).'; return; }
      if (!title) { sheet.querySelector('#bonusErr').textContent = 'Napiš, za co body jsou.'; return; }
      let doneAt = Date.now();
      if (f.date.value && f.date.value !== ymd(doneAt)) {
        const [Y, M, D] = f.date.value.split('-').map(Number);
        doneAt = new Date(Y, M - 1, D, 12, 0).getTime();
      }
      const memberId = f.querySelector('input[name=who]:checked').value;
      closeModal();
      store.addBonus({ title, memberId, byId: me().id, points, doneAt })
        .then(() => toast(points > 0 ? `${nameOf(memberId)} +${points} b.` : `${nameOf(memberId)} ${points} b.`)).catch(fail);
    };
  });
}

// ---------------------------------------------------------------- splněný úkol: datum, pomoc, vrácení
function completionForm(c) {
  const m = me();
  const parent = isParent();
  // Pomoc upravuje ten, kdo úkol dělal, a rodič u kohokoli (ne u společných úkolů)
  const owner = (c.kind || 'done') === 'done' && !isGroup(c.memberId) && ((c.memberId === m.id && !c.adhoc) || parent);
  const selfOwner = c.memberId === m.id;
  // U úkolu pro kohokoli (a mimo plán) může rodič změnit, kdo ho splnil
  const doerSel = parent && (c.kind || 'done') === 'done' && !isGroup(c.memberId) && (c.adhoc || c.assigneeId === ANYONE || !c.assigneeId);
  const task = (S.tasks || []).find(t => t.id === c.taskId);
  const kind = c.kind || 'done';
  // Srážku smí rodič smazat, jen když úkol už na tom termínu nevisí (jinak by se hned znovu vytvořila)
  const penLive = kind === 'penalty' && task && !task.done && penaltyId(task.id, task.dueAt) === c.id;
  const undo = kind === 'penalty' ? parent && !penLive
    : (canUndo(c, task) && (parent || c.byId === m.id) || ((c.adhoc || kind === 'bonus') && parent));
  const delRec = kind === 'bonus' || kind === 'penalty';
  const base = baseAwards(c, isChild);
  const fin = awardsOf(c);
  const kidIds = [...new Set([...groupIds(c.memberId), ...((c.help && c.help.helpers) || []), ...Object.keys(fin)])].filter(isChild);
  const grp = kind === 'done' && isGroup(c.assigneeId) && (parent || c.byId === m.id || groupIds(c.assigneeId).includes(m.id)) ? groupIds(c.assigneeId) : null;
  const h = c.help || { type: 'none', helpers: [] };
  const others = S.members;
  let ownerParent = !isChild(c.memberId);
  openModal(`<form id="compForm"><h2>${esc(c.title)}</h2>
    <p class="hint">${kind === 'bonus' ? `${esc(nameOf(c.memberId))} · ${esc(dateText(c.doneAt))} · ${bonusVerb(c)} ${esc(nameOf(c.byId))}` : `${esc(nameOf(c.memberId))} · termín ${esc(dateText(c.dueAt))} · ${kind === 'penalty' ? `<span class="lt">nesplněno v termínu (-${PENALTY_MISSED} b.)</span>` : kind === 'skip' ? 'nebylo potřeba' : `splněno ${esc(dateText(c.doneAt))} ${prep(c.doneAt)} ${hm(c.doneAt)}${c.onTime ? '' : ` <span class="lt">(pozdě, -${PENALTY_LATE} b.)</span>`}`}`}</p>
    ${parent && kind === 'done' && !c.adhoc ? `<div class="fl"><span>Datum splnění</span></div>
      <input type="date" name="date" value="${ymd(c.doneAt)}" max="${ymd(Date.now())}">
      <p class="hint">Když někdo zapomněl odškrtnout, nastav skutečný den. Splnění do dne termínu se počítá jako včas.</p>` : ''}
    ${grp ? `<div class="fl"><span>Kdo se na úkolu podílel</span></div>
      <div class="chips sel" id="parts">${grp.map(id => `<label class="chip" style="--c:${esc(colorOf(id))}"><input type="checkbox" value="${esc(id)}" ${groupIds(c.memberId).includes(id) ? 'checked' : ''}>${esc(nameOne(id))}</label>`).join('')}</div>
      <p class="hint">Body a případná srážka za pozdní splnění se počítají jen vybraným.</p>` : ''}
    ${doerSel ? `<div class="fl"><span>Kdo úkol splnil</span></div>
      <div class="chips sel" id="doer">${S.members.map(x => `<label class="chip" style="--c:${esc(x.color)}"><input type="radio" name="doer" value="${esc(x.id)}" ${x.id === c.memberId ? 'checked' : ''}>${esc(x.name)}</label>`).join('')}</div>` : ''}
    ${owner ? `<div class="fl"><span>${selfOwner ? 'Pomohl ti někdo?' : 'Pomohl někdo?'}</span></div>
      <div class="seg">
        <label><input type="radio" name="htype" value="none" ${h.type === 'none' || !c.help ? 'checked' : ''}><span>${selfOwner ? byGender(c.memberId, 'Ne, sám', 'Ne, sama') : 'Ne'}</span></label>
        <label><input type="radio" name="htype" value="partial" ${h.type === 'partial' ? 'checked' : ''}><span>S pomocí</span></label>
        <label><input type="radio" name="htype" value="full" ${h.type === 'full' ? 'checked' : ''}><span>${selfOwner ? 'Celé za mě' : 'Celé místo něj'}</span></label>
      </div>
      <div class="chips sel" id="helpers">${others.map(x => `<label class="chip" data-mid="${esc(x.id)}" style="--c:${esc(x.color)}"><input type="checkbox" value="${esc(x.id)}" ${(h.helpers || []).includes(x.id) ? 'checked' : ''}>${esc(x.name)}</label>`).join('')}</div>
      ${kids().length ? `<div id="bonus">${kids().map(x => `<div class="brow bon" data-id="${esc(x.id)}">${avatar(x, 'sm')}<span>Body pro ${esc(x.name)}</span>
        <div class="stepper sm"><button type="button" class="icon-btn" data-bstep="-1" aria-label="Méně">${icon('minus')}</button><input type="number" min="0" max="100" value="${esc((h.bonus || {})[x.id] ?? '')}" data-touched="${(h.bonus || {})[x.id] !== undefined ? '1' : ''}" aria-label="Body"><button type="button" class="icon-btn" data-bstep="1" aria-label="Více">${icon('plus')}</button></div></div>`).join('')}</div>
        <p class="hint" id="bonusHint">U úkolu rodiče se body za pomoc zadávají ručně. Výchozí je ${PARENT_HELP_DEFAULT.partial} bod za pomoc a ${PARENT_HELP_DEFAULT.full} body za splnění místo rodiče.</p>` : ''}
      <p class="hint" id="split"></p>` : ''}
    ${parent && kind !== 'skip' && kidIds.length ? `<div id="finWrap"><div class="fl"><span>Body (může upravit rodič)</span></div>
      <div id="finals">${kidIds.map(id => `<div class="brow bon fin" data-id="${esc(id)}">${avatarOf(id, 'sm')}<span>${esc(nameOf(id))}<small class="calc">vypočteno ${base[id] || 0}</small></span>
        <div class="stepper sm"><button type="button" class="icon-btn" data-bstep="-1" aria-label="Méně">${icon('minus')}</button><input type="number" min="-100" max="100" value="${fin[id] || 0}" aria-label="Body"><button type="button" class="icon-btn" data-bstep="1" aria-label="Více">${icon('plus')}</button></div></div>`).join('')}</div>
      <p class="hint">Např. zrušení srážky: nastav body na 0. Změna pomoci nebo data splnění body přepočítá.</p></div>
      <p class="hint" id="finNote" hidden>Body se po uložení přepočítají podle nové pomoci. Ručně je pak můžeš upravit znovu.</p>` : ''}
    <p class="err" id="compErr"></p>
    <div class="actions">${undo ? `<button type="button" class="btn danger" data-action="undo" data-id="${esc(c.id)}">${icon(delRec ? 'trash' : 'undo')}${delRec ? 'Smazat' : 'Vrátit'}</button>` : ''}
      <button type="button" class="btn ghost" data-action="close">Zavřít</button>${(parent && kind !== 'skip') || owner || grp ? '<button class="btn primary" type="submit">Uložit</button>' : ''}</div></form>`, (sheet) => {
    const f = sheet.querySelector('#compForm');
    const doer = () => (doerSel && (f.querySelector('input[name=doer]:checked') || {}).value) || c.memberId;
    const readHelp = () => {
      if (!owner) return undefined;
      const type = f.querySelector('input[name=htype]:checked').value;
      const helpers = [...sheet.querySelectorAll('#helpers input:checked')].map(i => i.value).filter(id => id !== doer());
      if (type === 'none' || !helpers.length) return null;
      const help = { type, helpers };
      if (ownerParent) {
        help.bonus = {};
        sheet.querySelectorAll('#bonus .bon').forEach(r => { if (helpers.includes(r.dataset.id)) help.bonus[r.dataset.id] = Math.max(0, parseInt(r.querySelector('input').value, 10) || 0); });
      }
      return help;
    };
    const sync = () => {
      if (!owner) return;
      ownerParent = !isChild(doer());
      const fw = sheet.querySelector('#finWrap');
      if (fw) {  // po změně pomoci nebo řešitele ruční body skrýt, přepočítají se
        const changed = JSON.stringify(readHelp()) !== JSON.stringify(c.help || null) || doer() !== c.memberId;
        fw.hidden = changed; sheet.querySelector('#finNote').hidden = !changed;
      }
      const type = f.querySelector('input[name=htype]:checked').value;
      sheet.querySelector('#helpers').hidden = type === 'none';
      sheet.querySelectorAll('#helpers .chip').forEach(ch => { ch.hidden = ch.dataset.mid === doer(); });
      const bonusEl = sheet.querySelector('#bonus');
      if (bonusEl) { bonusEl.hidden = !ownerParent || type === 'none'; sheet.querySelector('#bonusHint').hidden = bonusEl.hidden; }
      if (ownerParent && bonusEl) {
        const helpers = [...sheet.querySelectorAll('#helpers input:checked')].map(i => i.value);
        sheet.querySelectorAll('#bonus .bon').forEach(r => {
          r.hidden = !helpers.includes(r.dataset.id);
          const inp = r.querySelector('input');
          if (!inp.dataset.touched) inp.value = PARENT_HELP_DEFAULT[type] ?? 0;
        });
        sheet.querySelector('#split').textContent = '';
        return;
      }
      const aw = computeAwards(c.points, doer(), readHelp(), isChild);
      const parts = Object.entries(aw).map(([id, v]) => `${nameOf(id)} ${v} b.`);
      sheet.querySelector('#split').textContent = c.points ? (parts.length ? 'Body: ' + parts.join(', ') : 'Body nikdo nedostane (body jsou jen pro děti).') : 'Úkol je bez bodů, takže ani pomoc body nemá.';
    };
    f.addEventListener('change', sync);
    f.addEventListener('input', (e) => { if (e.target.closest('.bon')) e.target.dataset.touched = '1'; });
    sheet.querySelectorAll('[data-bstep]').forEach(b => b.onclick = () => {
      const inp = b.parentElement.querySelector('input');
      inp.value = Math.max(Number(inp.min || 0), (parseInt(inp.value, 10) || 0) + Number(b.dataset.bstep));
      inp.dataset.touched = '1';
    });
    sync();
    f.onsubmit = (e) => {
      e.preventDefault();
      const ch = {};
      if (parent && f.date && f.date.value && f.date.value !== ymd(c.doneAt)) {
        const [Y, M, D] = f.date.value.split('-').map(Number);
        const old = new Date(c.doneAt);
        ch.doneAt = new Date(Y, M - 1, D, old.getHours(), old.getMinutes()).getTime();
      }
      if (owner) {
        const help = readHelp();
        if (f.querySelector('input[name=htype]:checked').value !== 'none' && !help) { sheet.querySelector('#compErr').textContent = 'Vyber, kdo pomáhal.'; return; }
        if (JSON.stringify(help) !== JSON.stringify(c.help || null)) ch.help = help;
      }
      if (doerSel && doer() !== c.memberId) ch.memberId = doer();
      if (grp) {
        const sel = [...sheet.querySelectorAll('#parts input:checked')].map(i => i.value);
        if (!sel.length) { sheet.querySelector('#compErr').textContent = 'Vyber aspoň jednoho, kdo úkol udělal.'; return; }
        const nm = makeGroup(sel);
        if (nm !== c.memberId) ch.memberId = nm;
      }
      // ruční body: jen když je rodič změnil (jinak se po změně pomoci / data přepočítají samy)
      const finals = {};
      sheet.querySelectorAll('.fin').forEach(r => {
        const v = parseInt(r.querySelector('input').value, 10) || 0;
        if (v !== (fin[r.dataset.id] || 0)) finals[r.dataset.id] = v;
      });
      if (Object.keys(finals).length && ch.memberId === undefined) {
        // zachovat dřívější ruční úpravy ostatních dětí
        const after = recordAwards({ ...c, ...(ch.help !== undefined ? { help: ch.help } : {}), ...(ch.doneAt !== undefined ? { doneAt: ch.doneAt, onTime: ch.doneAt <= c.dueAt } : {}) }, isChild);
        ch.finals = { ...after, ...finals };
      }
      closeModal();
      if (Object.keys(ch).length) store.updateCompletion(c, ch).then(() => toast('Uloženo')).catch(fail);
    };
  });
}

// ---------------------------------------------------------------- formulář úkolu
function taskForm(t) {
  const editing = !!t;
  const m = me();
  const st = settings();
  const d = t ? t.dueAt : endOfDay(Date.now());
  const r = (t && t.recurrence) || { type: 'none', every: 1, days: [] };
  const span = t ? spanDays(t) : 1;
  const rot = (t && t.rotation) || [];
  const assignee = t ? t.assigneeId : ANYONE;
  const remind = t ? t.remind : { day: st.remindDay || 0, time: st.remindTime || '16:00' };
  const order = [1, 2, 3, 4, 5, 6, 0];
  const who = [...S.members.map(x => [x.id, x.name, x.color]), [ANYONE, 'Kdokoli', '#868e96']];
  const quick = [['Dnes', 0], ['Zítra', 1], ['Sobota', (6 - new Date().getDay() + 7) % 7 || 7]];
  openModal(`<form id="taskForm">
    <h2>${editing ? 'Upravit úkol' : 'Nový úkol'}</h2>
    ${editing ? '' : `<div class="seg mode"><label><input type="radio" name="mode" value="plan" checked><span>Naplánovat</span></label>
      <label><input type="radio" name="mode" value="adhoc"><span>Už splněno mimo plán</span></label></div>`}
    ${t && t.source === 'edookit' ? `<p class="info school">${icon('book')}Úkol z Edookitu. Název a poznámku přepíše další synchronizace, změněný termín zůstane.</p>` : ''}
    <input name="title" class="big" required maxlength="80" value="${esc(t ? t.title : '')}" placeholder="Co je potřeba udělat?" aria-label="Název úkolu">
    <textarea name="note" rows="2" maxlength="500" placeholder="Poznámka (nepovinné)" aria-label="Poznámka">${esc(t ? t.note : '')}</textarea>

    <div class="fl"><span id="whoLabel">Kdo to udělá</span></div>
    <div class="chips sel" id="whoChips">${who.map(([id, n, c]) => `<label class="chip ${id === ANYONE ? 'anyc' : ''}" style="--c:${esc(c)}"><input type="checkbox" name="assignee" value="${esc(id)}" ${id === assignee || (isGroup(assignee) && groupIds(assignee).includes(id)) ? 'checked' : ''}>${esc(n)}</label>`).join('')}</div>
    <p class="hint" id="whoHint">Vyber víc členů pro společný úkol: zobrazí se všem a stačí ho odškrtnout jednou. Každé dítě dostane plné body.</p>

    <div class="fl"><span id="dateLabel">Termín</span></div>
    <div class="daterow">${quick.map(([l, off]) => `<button type="button" class="chip qd" data-off="${off}">${l}</button>`).join('')}
      <input type="date" name="date" required value="${ymd(d)}" aria-label="Datum"></div>
    <div class="spanonly">
    <label class="switch"><input type="checkbox" name="spanOn" ${span > 1 ? 'checked' : ''}><span></span>Splnit kdykoli během více dnů</label>
    <div id="spanWrap" class="every"><span>Od</span><input type="date" name="from" value="${ymd(span > 1 ? spanStart({ dueAt: d, span }) : d - DAY)}" aria-label="Od kdy lze splnit"><span id="spanInfo"></span></div>
    <p class="hint" id="spanHint">Úkol se bude ukazovat a připomínat každý den od tohoto data až do termínu (posledního dne). Za nesplněný se počítá až po termínu. U opakování se rozmezí posouvá s každým termínem.</p>
    </div>

    <div class="planonly">
    <div class="fl"><span>Opakování</span></div>
    <select name="rtype" aria-label="Opakování">
      <option value="none" ${r.type === 'none' ? 'selected' : ''}>Neopakovat</option>
      <option value="weekly" ${r.type === 'weekly' ? 'selected' : ''}>Ve vybrané dny v týdnu</option>
      <option value="daily" ${r.type === 'daily' ? 'selected' : ''}>Každý den / každý N. den</option>
      <option value="monthly" ${r.type === 'monthly' ? 'selected' : ''}>Každý měsíc</option>
      <option value="school" ${r.type === 'school' ? 'selected' : ''}>Před každým školním dnem (ne-čt)</option></select>
    <div class="chips sel days" id="dayChips">${order.map(i => `<label class="chip"><input type="checkbox" value="${i}" ${(r.days || []).includes(i) ? 'checked' : ''}>${WD[i]}</label>`).join('')}</div>
    <div id="everyWrap" class="every"><span>Opakovat každý</span><input type="number" name="every" min="1" max="60" value="${r.every || 1}" aria-label="Interval"><span id="everyUnit"></span></div>
    <label class="switch" id="skipWrap"><input type="checkbox" name="skipOff" ${r.skipOff ? 'checked' : ''}><span></span>Vynechat svátky a školní prázdniny</label>
    <p class="hint" id="schoolHint">Úkol bude vždy na den před školním dnem: obvykle neděle až čtvrtek, o svátcích a prázdninách se vynechá.</p>
    <label class="switch" id="rotWrap"><input type="checkbox" name="rotOn" ${rot.length > 1 ? 'checked' : ''}><span></span>Střídat mezi členy</label>
    <div class="chips sel" id="rotChips">${S.members.map(x => `<label class="chip" style="--c:${esc(x.color)}"><input type="checkbox" value="${esc(x.id)}" ${rot.includes(x.id) ? 'checked' : ''}>${esc(x.name)}</label>`).join('')}</div>

    <div class="fl"><span>Připomínka</span></div>
    <div class="row2"><select name="rday" aria-label="Kdy připomenout">
        <option value="-1" ${!remind ? 'selected' : ''}>Nepřipomínat</option>
        <option value="0" ${remind && Number(remind.day) === 0 ? 'selected' : ''}>V den termínu</option>
        <option value="1" ${remind && Number(remind.day) === 1 ? 'selected' : ''}>Den předem</option></select>
      <input type="time" name="rtime" value="${esc((remind && remind.time) || st.remindTime || '16:00')}" aria-label="Čas připomínky"></div>
    </div>

    <div class="fl"><span>Body za splnění</span></div>
    <div class="row2 al"><div class="stepper"><button type="button" class="icon-btn" data-step="-1" aria-label="Méně">${icon('minus')}</button>
      <input type="number" name="points" min="0" max="1000" value="${t ? (t.points || 0) : 5}" aria-label="Body"><button type="button" class="icon-btn" data-step="1" aria-label="Více">${icon('plus')}</button></div>
      <span class="hint grow">Body se připisují jen dětem.</span></div>

    <p class="err" id="taskErr"></p>
    <div class="actions">
      ${editing ? `<button type="button" class="btn danger" data-action="deltask" data-id="${esc(t.id)}" aria-label="Smazat">${icon('trash')}</button>` : ''}
      ${editing ? `<button type="button" class="btn ghost" data-action="skiptask" data-id="${esc(t.id)}">Nebylo potřeba</button>` : ''}
      <button type="button" class="btn ghost" data-action="close">Zrušit</button>
      <button type="submit" class="btn primary">Uložit</button>
    </div></form>`, (sheet) => {
    const f = sheet.querySelector('#taskForm');
    const isAdhoc = () => !editing && f.querySelector('input[name=mode]:checked').value === 'adhoc';
    const spanCount = () => {
      if (!f.from.value || !f.date.value) return 0;
      const [a, b] = [f.from.value, f.date.value].map(v => { const [Y, M, D] = v.split('-').map(Number); return Date.UTC(Y, M - 1, D); });
      return Math.round((b - a) / DAY) + 1;
    };
    const sync = () => {
      const type = f.rtype.value;
      const adhoc = isAdhoc();
      sheet.querySelector('.planonly').hidden = adhoc;
      const spanOn = !adhoc && f.spanOn.checked;
      sheet.querySelector('.spanonly').hidden = adhoc;
      sheet.querySelector('#spanWrap').hidden = !spanOn;
      sheet.querySelector('#spanHint').hidden = !spanOn;
      sheet.querySelector('#dateLabel').textContent = adhoc ? 'Kdy bylo splněno' : (spanOn ? 'Termín (poslední den)' : 'Termín');
      if (spanOn && f.date.value) {
        f.from.max = f.date.value;
        const n = spanCount();
        sheet.querySelector('#spanInfo').textContent = n > 1 ? `${n} ${n < 5 ? 'dny' : 'dní'}` : '';
      }
      sheet.querySelector('#whoLabel').textContent = adhoc ? 'Kdo to udělal' : (type !== 'none' && f.rotOn.checked ? 'Teď je na řadě' : 'Kdo to udělá');
      sheet.querySelector('.anyc').hidden = adhoc;
      f.querySelector('.qd[data-off]:nth-child(3)').hidden = adhoc;
      f.date.max = adhoc ? ymd(Date.now()) : '';
      sheet.querySelector('#everyWrap').hidden = !['daily', 'weekly', 'monthly'].includes(type);
      sheet.querySelector('#dayChips').hidden = type !== 'weekly';
      sheet.querySelector('#skipWrap').hidden = !['daily', 'weekly'].includes(type);
      sheet.querySelector('#schoolHint').hidden = type !== 'school';
      sheet.querySelector('#rotWrap').hidden = type === 'none';
      sheet.querySelector('#everyUnit').textContent = { daily: '. den', weekly: '. týden', monthly: '. měsíc' }[type] || '';
      sheet.querySelector('#rotChips').hidden = type === 'none' || !f.rotOn.checked;
      f.rtime.disabled = f.rday.value === '-1';
    };
    // Kdokoli vylučuje konkrétní členy a naopak
    f.querySelectorAll('input[name=assignee]').forEach(i => i.addEventListener('change', () => {
      if (!i.checked) return;
      f.querySelectorAll('input[name=assignee]').forEach(o => { if (o !== i && (i.value === ANYONE || o.value === ANYONE)) o.checked = false; });
    }));
    f.addEventListener('change', sync); sync();
    sheet.querySelectorAll('.qd').forEach(b => b.onclick = () => { f.date.value = ymd(Date.now() + Number(b.dataset.off) * DAY); sync(); });
    f.date.addEventListener('input', sync); f.from.addEventListener('input', sync);
    sheet.querySelectorAll('[data-step]').forEach(b => b.onclick = () => {
      f.points.value = Math.max(0, (parseInt(f.points.value, 10) || 0) + Number(b.dataset.step));
    });
    if (!editing) setTimeout(() => f.title.focus(), 50);
    f.onsubmit = async (e) => {
      e.preventDefault();
      const err = sheet.querySelector('#taskErr');
      const [Y, M, D] = f.date.value.split('-').map(Number);
      const points = Math.max(0, parseInt(f.points.value, 10) || 0);
      const picked = [...f.querySelectorAll('input[name=assignee]:checked')].map(i => i.value);
      let assigneeId = picked.includes(ANYONE) || !picked.length ? ANYONE : makeGroup(picked);
      if (isAdhoc()) {
        if (assigneeId === ANYONE) { err.textContent = 'Vyber, kdo úkol splnil.'; return; }
        const now = new Date();
        const doneAt = new Date(Y, M - 1, D, now.getHours(), now.getMinutes()).getTime();
        closeModal();
        store.addAdhoc({ title: f.title.value.trim(), note: f.note.value.trim(), memberId: assigneeId, byId: m.id, points, doneAt: Math.min(doneAt, Date.now()) })
          .then(() => toast('Zapsáno do přehledu')).catch(fail);
        return;
      }
      const type = f.rtype.value;
      const days = [...sheet.querySelectorAll('#dayChips input:checked')].map(i => Number(i.value));
      if (type === 'weekly' && !days.length) { err.textContent = 'Vyber aspoň jeden den v týdnu.'; return; }
      const rotation = type !== 'none' && f.rotOn.checked ? [...sheet.querySelectorAll('#rotChips input:checked')].map(i => i.value) : [];
      if (type !== 'none' && f.rotOn.checked && rotation.length < 2) { err.textContent = 'Pro střídání vyber aspoň dva členy.'; return; }
      if (rotation.length > 1 && isGroup(assigneeId)) { err.textContent = 'Při střídání vyber jen jednoho, kdo je teď na řadě.'; return; }
      if (rotation.length > 1 && !rotation.includes(assigneeId)) assigneeId = rotation[0];
      const recurrence = type === 'none' ? { type: 'none' } : {
        type,
        ...(['daily', 'weekly', 'monthly'].includes(type) ? { every: Math.max(1, parseInt(f.every.value, 10) || 1) } : {}),
        ...(type === 'weekly' ? { days } : {}),
        ...(type === 'monthly' ? { day: D } : {}),
        ...(['daily', 'weekly'].includes(type) ? { skipOff: f.skipOff.checked } : {}),
      };
      let dueAt = endOfDay(new Date(Y, M - 1, D).getTime());
      if (!editing || dueAt !== t.dueAt || JSON.stringify(recurrence) !== JSON.stringify(t.recurrence)) dueAt = firstDue(dueAt, recurrence);
      let spanN = 1;
      if (f.spanOn.checked) {
        spanN = spanCount();
        if (spanN < 2) { err.textContent = 'Začátek rozmezí musí být dřív než termín (poslední den).'; return; }
        if (spanN > 31) { err.textContent = 'Rozmezí může mít nejvýš 31 dní.'; return; }
      }
      const rm = f.rday.value === '-1' ? null : { day: Number(f.rday.value), time: f.rtime.value || st.remindTime || '16:00' };
      const data = {
        title: f.title.value.trim(), note: f.note.value.trim(), assigneeId, rotation, dueAt, recurrence, points, span: spanN > 1 ? spanN : null,
        remind: rm, remindAt: computeRemindAt(dueAt, rm), remindedFor: null,
      };
      if (editing) {
        data.id = t.id;
        if (t.done && dueAt !== t.dueAt) { data.done = false; data.doneAt = null; }
        if (t.source === 'edookit' && dueAt !== t.dueAt) data.dueLocked = true;
      } else {
        Object.assign(data, { createdBy: m.id, done: false });
      }
      closeModal();
      store.saveTask(data).catch(fail);
      toast(editing ? 'Úkol uložen' : `Úkol přidán: ${spanText({ dueAt, span: spanN })}`);
    };
  });
}

function rewardForm(r) {
  const cur = r && REWARD_ICONS.includes(r.icon) ? r.icon : 'gift';
  openModal(`<form id="rewForm"><h2>${r ? 'Upravit odměnu' : 'Nová odměna'}</h2>
    <input name="title" class="big" required maxlength="60" value="${esc(r ? r.title : '')}" placeholder="Název odměny" aria-label="Název odměny">
    <textarea name="desc" rows="2" maxlength="300" placeholder="Popis, podmínky (nepovinné)" aria-label="Popis">${esc(r ? r.desc || '' : '')}</textarea>
    <div class="fl"><span>Ikona</span></div>
    <div class="igrid">${REWARD_ICONS.map(k => `<label><input type="radio" name="icon" value="${k}" ${k === cur ? 'checked' : ''}><span>${icon(k)}</span></label>`).join('')}</div>
    <div class="fl"><span>Cena v bodech</span></div>
    <input name="cost" type="number" min="1" max="100000" required value="${r ? r.cost : 30}" aria-label="Cena v bodech">
    <div class="actions">${r ? `<button type="button" class="btn danger" data-action="delreward" data-id="${esc(r.id)}" aria-label="Smazat">${icon('trash')}</button>` : ''}
      <button type="button" class="btn ghost" data-action="close">Zrušit</button><button class="btn primary" type="submit">Uložit</button></div></form>`, (sheet) => {
    const f = sheet.querySelector('#rewForm');
    f.onsubmit = (e) => {
      e.preventDefault();
      const data = { title: f.title.value.trim(), desc: f.desc.value.trim(), icon: f.querySelector('input[name=icon]:checked').value, cost: Math.max(1, parseInt(f.cost.value, 10) || 1) };
      if (r) data.id = r.id;
      closeModal();
      store.saveReward(data).catch(fail);
    };
  });
}

function confirmModal(text, okLabel, onOk, danger) {
  openModal(`<p class="confirm">${esc(text)}</p><div class="actions"><button class="btn ghost" data-action="close">Zpět</button>
    <button class="btn ${danger ? 'danger solid' : 'primary'}" id="okBtn">${esc(okLabel)}</button></div>`, (sheet) => {
    sheet.querySelector('#okBtn').onclick = () => { closeModal(); onOk(); };
  });
}

// ---------------------------------------------------------------- akce
function completeTask(id, el, opts = {}) {
  const t = (S.tasks || []).find(x => x.id === id);
  if (!t) return;
  const card = el && el.closest('.task');
  // Úkol, který ještě není na řadě (termín / začátek rozmezí až v dalších dnech): potvrdit
  if (!opts.confirmed && showAt(t) >= startOfDay(Date.now()) + DAY) {
    const when = spanText(resolveTask(t).dueAt === t.dueAt ? t : { ...t, dueAt: resolveTask(t).dueAt });
    const rot = isRecurring(t) && (t.rotation || []).length > 1;
    if (rot) {
      const i = t.rotation.indexOf(t.assigneeId);
      const nxt = nameOf(t.rotation[(i + 1) % t.rotation.length]);
      openModal(`<div class="confirm"><h2>${esc(t.title)}</h2><p>Úkol má termín ${esc(when)}${when.endsWith('.') ? '' : '.'} Jak splnění zaznamenat?</p></div>
        <div class="choice">
          <button class="btn primary wide" id="cExtra">Splněno dnes navíc<small>Termín zůstává, na řadě bude ${esc(nxt)}</small></button>
          <button class="btn ghost wide" id="cAhead">Splněno předem<small>Za termín ${esc(when)}, úkol se posune na další termín</small></button>
          <button class="btn ghost wide" data-action="close">Zrušit</button></div>`, (sheet) => {
        sheet.querySelector('#cExtra').onclick = () => { closeModal(); completeTask(id, null, { confirmed: true, extra: true }); };
        sheet.querySelector('#cAhead').onclick = () => { closeModal(); completeTask(id, null, { confirmed: true }); };
      });
    } else {
      confirmModal(`Úkol „${t.title}“ má termín ${when}${when.endsWith('.') ? '' : '.'} Opravdu ho chceš označit jako splněný už dnes?`, 'Ano, splněno', () => completeTask(id, null, { confirmed: true }));
    }
    return;
  }
  const ra0 = resolveTask(t).assigneeId;
  if (isGroup(ra0)) {
    // společný úkol: kdo se skutečně podílel
    const ids = groupIds(ra0);
    openModal(`<form id="partForm"><h2>${esc(t.title)}</h2>
      <div class="fl"><span>Kdo se na úkolu podílel?</span></div>
      <div class="chips sel" id="parts">${ids.map(id => `<label class="chip" style="--c:${esc(colorOf(id))}"><input type="checkbox" value="${esc(id)}" checked>${esc(nameOne(id))}</label>`).join('')}</div>
      <p class="hint">Body (a případná srážka za pozdní splnění) se započítají jen vybraným.</p>
      <p class="err" id="partErr"></p>
      <div class="actions"><button type="button" class="btn ghost" data-action="close">Zrušit</button><button class="btn primary" type="submit">${icon('check')}Hotovo</button></div></form>`, (sheet) => {
      sheet.querySelector('#partForm').onsubmit = (e) => {
        e.preventDefault();
        const sel = [...sheet.querySelectorAll('#parts input:checked')].map(i => i.value);
        if (!sel.length) { sheet.querySelector('#partErr').textContent = 'Vyber aspoň jednoho, kdo úkol udělal.'; return; }
        closeModal();
        doComplete(t, card, sel, opts);
      };
    });
    return;
  }
  doComplete(t, card, null, opts);
}

function doComplete(t, card, parts, opts = {}) {
  const run = () => {
    const meId = me().id;
    const res = store.complete(t, meId, parts, { extra: !!opts.extra });
    res.promise.catch(fail);
    const ra0 = resolveTask(t).assigneeId;
    const ra = parts && isGroup(ra0) ? makeGroup(groupIds(ra0).filter(id => parts.includes(id))) : ra0;
    const owner = ra === ANYONE ? meId : ra;
    const late = !opts.extra && Date.now() > resolveTask(t).dueAt;
    const net = (t.points || 0) - (late ? PENALTY_LATE : 0);
    const gk = groupIds(owner).filter(isChild);
    const pts = gk.length && (t.points || late) ? ` · ${gk.map(nameOne).join(' a ')} ${net >= 0 ? '+' : ''}${net} b.${late ? ' (pozdě)' : ''}${gk.length > 1 ? ' každý' : ''}` : '';
    const findC = () => (S.completions || []).find(x => x.id === res.id);
    const actions = [];
    if (owner === meId || isParent()) actions.push([owner === meId ? 'Pomoc' : 'Upravit', () => { const c = findC(); if (c) completionForm(c); }]);
    actions.push(['Zpět', () => { const c = findC(); if (c) store.undo(c).catch(fail); }]);
    toast(`Hotovo${pts}`, actions, 7000);
  };
  if (card) { card.classList.add('doneanim'); setTimeout(run, 380); } else run();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (!el || !S) return;
  const a = el.dataset.action;
  const id = el.dataset.id;
  if (a === 'done') { e.stopPropagation(); if (modalEl.contains(el)) closeModal(); completeTask(id, el); return; }
  const inModal = modalEl.contains(el);
  switch (a) {
    case 'view': ui.view = el.dataset.v; render(); window.scrollTo(0, 0); break;
    case 'filter': ui.filter = el.dataset.f; render(); break;
    case 'new': if (isParent()) taskForm(null); break;
    case 'open': {
      const t = S.tasks.find(x => x.id === id);
      if (t) (isParent() ? taskForm(t) : taskDetail(t));
      break;
    }
    case 'askdate': { const t = S.tasks.find(x => x.id === id); if (t) requestForm(t); break; }
    case 'askskip': { const t = S.tasks.find(x => x.id === id); if (t) skipRequestForm(t); break; }
    case 'skiptask': {
      const t = S.tasks.find(x => x.id === id);
      if (t) confirmModal(`Úkol „${t.title}“ (${dueText(t.dueAt)}) nebylo potřeba udělat? ${t.recurrence && t.recurrence.type !== 'none' ? 'Posune se na další termín, řešitel zůstane stejný.' : 'Úkol se uzavře.'} Případná srážka za nesplnění se zruší.`, 'Nebylo potřeba', () => {
        closeModal(); store.skip(t, me().id).then(() => toast('Označeno: nebylo potřeba')).catch(fail);
      });
      break;
    }
    case 'close': closeModal(); break;
    case 'deltask': {
      const t = S.tasks.find(x => x.id === id);
      confirmModal(`Smazat úkol „${t ? t.title : ''}“? Historie splnění zůstane.`, 'Smazat', () => store.deleteTask(id).catch(fail), true);
      break;
    }
    case 'month': {
      const [y, m] = ui.month.split('-').map(Number);
      ui.month = monthKey(new Date(y, m - 1 + Number(el.dataset.d), 1).getTime());
      ui.histAll = false;
      render();
      break;
    }
    case 'histall': ui.histAll = true; render(); break;
    case 'orphfix': {
      const map = {};
      document.querySelectorAll('.orphsel').forEach(sel => { if (sel.value) map[sel.dataset.old] = sel.value; });
      const n = Object.keys(map).length;
      if (!n) { toast('Vyber u neznámých členů, komu patří.'); break; }
      const used = Object.values(map);
      const dup = used.length !== new Set(used).size;
      confirmModal(`Převést záznamy ${n} ${n === 1 ? 'neznámého člena' : 'neznámých členů'} na vybrané členy?${dup ? ' Pozor: dva neznámé převádíš na stejného člena.' : ''}`, 'Opravit', () => {
        toast('Opravuji...', [], 20000);
        store.remapMembers(map).then((k) => toast(`Hotovo, opraveno záznamů: ${k}.`)).catch(fail);
      });
      break;
    }
    case 'later': ui.laterOpen = !ui.laterOpen; render(); break;
    case 'bonus': bonusForm(); break;
    case 'comp': { const c = S.completions.find(x => x.id === id); if (c) completionForm(c); break; }
    case 'undo': {
      const c = S.completions.find(x => x.id === id);
      if (c) confirmModal(c.kind === 'bonus' ? `Smazat body „${c.title}“? Body se odečtou zpět.` : c.kind === 'penalty' ? `Smazat záznam o nesplnění „${c.title}“? Body ze srážky se vrátí.` : `Vrátit splnění „${c.title}“?${c.adhoc ? ' Záznam se smaže.' : ' Úkol se vrátí mezi otevřené.'}`, c.kind === 'bonus' || c.kind === 'penalty' ? 'Smazat' : 'Vrátit', () => store.undo(c).catch(fail), true);
      break;
    }
    case 'redeem': {
      e.stopPropagation();
      const r = S.rewards.find(x => x.id === id);
      if (r) confirmModal(`Uplatnit odměnu „${r.title}“ za ${r.cost} bodů? Rodiče ti ji pak předají.`, 'Uplatnit', () => {
        store.redeem(r, me().id).then(() => toast('Odměna čeká na předání')).catch(fail);
      });
      break;
    }
    case 'give':
      store.resolveRedemption(id, 'predano', me().id).then(() => { toast('Odměna předána'); if (inModal) setTimeout(refreshPendingModal, 50); }).catch(fail);
      break;
    case 'reject':
      store.resolveRedemption(id, 'zamitnuto', me().id).then(() => { toast('Odměna zamítnuta, body se vrátily'); if (inModal) setTimeout(refreshPendingModal, 50); }).catch(fail);
      break;
    case 'reqyes': case 'reqno': {
      const r = (S.requests || []).find(x => x.id === id);
      if (r) store.resolveRequest(r, a === 'reqyes' ? 'schvaleno' : 'zamitnuto', me().id)
        .then(() => { toast(a === 'reqyes' ? 'Termín změněn' : 'Žádost zamítnuta'); if (inModal) setTimeout(refreshPendingModal, 50); }).catch(fail);
      break;
    }
    case 'edksave': {
      const map = {};
      document.querySelectorAll('.edkmap select').forEach(sel => { if (sel.value) map[sel.dataset.student] = sel.value; });
      store.saveSettings({ ...settings(), edookit: { enabled: document.getElementById('edkOn').checked, map } })
        .then(() => toast('Nastavení školy uloženo')).catch(fail);
      break;
    }
    case 'absnew': absenceForm(null); break;
    case 'absedit': absenceForm((settings().absences || []).find(x => x.id === id)); break;
    case 'absdel': {
      const a = (settings().absences || []).find(x => x.id === id);
      if (a) confirmModal(`Smazat nepřítomnost ${fmtD(a.from)} - ${fmtD(a.to)}? Termíny úkolů se vrátí na původní.`, 'Smazat',
        () => saveAbsences((settings().absences || []).filter(x => x.id !== id), 'Nepřítomnost smazána'), true);
      break;
    }
    case 'absend': {
      const a = (settings().absences || []).find(x => x.id === id);
      if (!a) break;
      const y = ymd(Date.now() - DAY);
      confirmModal('Ukončit nepřítomnost už teď? Posunuté úkoly se přesunou na nejbližší pracovní den.', 'Ukončit', () => {
        const list = (settings().absences || []).map(x => x.id === id ? { ...x, to: y < x.from ? null : y, early: true } : x).filter(x => x.to);
        saveAbsences(list, 'Nepřítomnost ukončena');
      });
      break;
    }
    case 'newreward': rewardForm(null); break;
    case 'editreward': rewardForm(S.rewards.find(x => x.id === id)); break;
    case 'delreward': closeModal(); store.deleteReward(id).catch(fail); break;
    case 'switch': store.demoSwitch(id); break;
    case 'demoreset': lsSet('domaci-ukoly-seen', '[]'); store.demoReset(); toast('Ukázková data obnovena'); break;
    case 'family':
      openModal(`<h2>Členové rodiny</h2>${familyFormHtml(S.members)}<div class="actions"><button class="btn ghost" data-action="close">Zavřít</button></div>`,
        (sheet) => bindFamilyForm(sheet, () => { closeModal(); toast('Uloženo'); }));
      break;
    case 'push':
      store.enablePush(me().id).then(() => { toast('Upozornění zapnuta'); render(); }).catch(fail);
      break;
    case 'install':
      if (installPrompt) { installPrompt.prompt(); installPrompt.userChoice.finally(() => { installPrompt = null; render(); }); }
      break;
    case 'logout': store.logout().catch(fail); break;
  }
});

window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; render(); });

// Překreslení každou minutu a po návratu do aplikace (mění se "dnes", "po termínu")
const idle = () => screen === 'main' && !modalOpen() && ui.view !== 'nastaveni';
setInterval(() => { if (idle()) render(); }, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && idle()) render(); });

// ---------------------------------------------------------------- start
(async function start() {
  root.innerHTML = loadingHtml();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    try { navigator.serviceWorker.register('sw.js').catch(() => {}); } catch (e) { /* např. v náhledu */ }
  }
  try {
    store = await createStore(CFG, (state) => {
      S = state;
      // Na obrazovce Nastavení nepřekreslovat pod rukama rozepsaný formulář
      if (screen === 'main' && ui.view === 'nastaveni' && document.activeElement && (document.activeElement.closest('#stForm') || document.activeElement.closest('#myForm'))) return;
      render();
    });
    if (store.onPush) store.onPush((n) => toast(`${n.title || ''} ${n.body || ''}`.trim(), [], 8000));
  } catch (e) {
    root.innerHTML = `<div class="auth"><h1>Aplikaci se nepodařilo spustit</h1><p class="muted">${esc(e.message || e)}</p></div>`;
  }
})();
