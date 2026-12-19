// Odesílání upomínek. Spouští ho GitHub Actions každých 15 minut (.github/workflows/upominky.yml).
//  - připomínka ve zvolený čas (v den termínu nebo den předem, podle úkolu; u rozmezí každý den rozmezí),
//  - denní přehled: úkoly na dnešek a počet úkolů po termínu (čas podle nastavení rodiny),
//  - večerní upozornění: co ještě zůstává nesplněné (dnešní i po termínu).
// Výpočty dní (konec dne, připomínky, prázdniny) musí běžet v českém čase, ne v UTC serveru.
process.env.TZ = 'Europe/Prague';
import admin from 'firebase-admin';
// Sdílená logika aplikace (workflow ji před spuštěním zkopíruje z app/logic.js)
import { setAbsences, setCalendar, resolveTask, computeRemindAt, spanDays, spanStart, groupIds, isFor } from './logic.mjs';

const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
if (!sa.project_id) { console.error('Chybí secret FIREBASE_SERVICE_ACCOUNT.'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(sa) });

const db = admin.firestore();
const FAMILY = process.env.FAMILY_ID || 'rodina';
const APP_URL = (process.env.APP_URL || '').trim();
const TZ = 'Europe/Prague';
const ANYONE = '*';
const now = Date.now();
const fam = db.collection('families').doc(FAMILY);

// --- čas v Praze
function parts(t) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', weekday: 'short', hour12: false,
  }).formatToParts(new Date(t)).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: p.minute, wd: p.weekday };
}
const dayKey = (t) => { const p = parts(t); return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`; };
const WD = { Sun: 'ne', Mon: 'po', Tue: 'út', Wed: 'st', Thu: 'čt', Fri: 'pá', Sat: 'so' };
function dayText(t) {
  const p = parts(t);
  if (dayKey(t) === dayKey(now)) return 'dnes';
  if (dayKey(t) === dayKey(now + 864e5)) return 'zítra';
  if (dayKey(t) === dayKey(now - 864e5)) return 'včera';
  return `${WD[p.wd]} ${p.d}.${p.m}.`;
}

// --- načtení dat
const famSnap = await fam.get();
if (!famSnap.exists) { console.log('Rodina zatím není nastavená.'); process.exit(0); }
const famData = famSnap.data();
const members = famData.members || [];
const settings = { digestOn: true, digestTime: '15:00', eveningOn: true, eveningTime: '20:00', ...(famData.settings || {}) };
setCalendar({ okres: settings.okres, extra: settings.extraOff });
setAbsences(settings.absences, members.map(m => m.id));
const devSnap = await fam.collection('devices').get();
const tokens = {};
devSnap.docs.forEach(d => { const x = d.data(); (tokens[x.memberId] ||= []).push({ token: x.token, ref: d.ref }); });
// Termín a řešitel s ohledem na nepřítomnost (stejně jako v aplikaci)
const tasks = (await fam.collection('tasks').where('done', '==', false).get()).docs.map(d => {
  const t = { id: d.id, ref: d.ref, ...d.data() };
  const r = resolveTask(t);
  const x = { ...t, origDueAt: t.dueAt, dueAt: r.dueAt, assigneeId: r.assigneeId, remindAt: computeRemindAt(r.dueAt, t.remind) };
  x.startAt = spanDays(x) > 1 ? spanStart(x) : x.dueAt;  // u rozmezí první den, kdy lze úkol splnit
  return x;
});

let sent = 0;
async function notify(memberIds, title, body, tag) {
  const list = memberIds.flatMap(id => tokens[id] || []);
  if (!list.length) return;
  const res = await admin.messaging().sendEachForMulticast({
    tokens: list.map(x => x.token),
    notification: { title, body },
    webpush: {
      notification: { ...(APP_URL ? { icon: APP_URL + 'icons/icon-192.png' } : {}), tag, renotify: true },
      ...(APP_URL.startsWith('https://') ? { fcmOptions: { link: APP_URL } } : {}),
    },
  });
  sent += res.successCount;
  // Neplatné tokeny (odinstalovaná aplikace, vypnutá upozornění) smazat
  await Promise.all(res.responses.map((r, i) => {
    const code = r.error && r.error.code;
    if (code === 'messaging/registration-token-not-registered' || code === 'messaging/invalid-registration-token') {
      return list[i].ref.delete();
    }
    return null;
  }));
}
const targets = (t) => t.assigneeId === ANYONE ? members.map(m => m.id) : groupIds(t.assigneeId);

// --- připomínky
const todayKey = dayKey(now);
for (const t of tasks) {
  // Úkol s rozmezím: připomínka každý den rozmezí (případně i den předem) až do splnění
  if (t.dueAt && spanDays(t) > 1) {
    if (!t.remind || !t.remind.time || t.remindedDay === todayKey) continue;
    const firstKey = dayKey(t.startAt - (Number(t.remind.day) === 1 ? 864e5 : 0) + 12 * 3600e3);
    if (todayKey < firstKey || todayKey > dayKey(t.dueAt)) continue;
    const [Y, M, D] = todayKey.split('-').map(Number);
    const [hh, mm] = String(t.remind.time).split(':').map(Number);
    const at = new Date(Y, M - 1, D, hh || 0, mm || 0).getTime();
    if (now < at) continue;
    if (now - at < 6 * 3600e3) {
      const last = todayKey === dayKey(t.dueAt);
      const body = todayKey < dayKey(t.startAt) ? `Od zítra, termín ${dayText(t.dueAt)}.` : last ? 'Dnes je poslední den.' : `Termín: ${dayText(t.dueAt)}`;
      await notify(targets(t), t.title, body, 'r-' + t.id);
    }
    await t.ref.update({ remindedDay: todayKey });
    continue;
  }
  if (!t.dueAt || !t.remindAt || t.remindedFor === t.dueAt || now < t.remindAt) continue;
  if (now - t.remindAt < 6 * 3600e3) {
    const late = dayKey(t.dueAt) < dayKey(now) && t.dueAt < now;
    await notify(targets(t), t.title, late ? `Termín byl ${dayText(t.dueAt)}.` : `Termín: ${dayText(t.dueAt)}`, 'r-' + t.id);
  }
  await t.ref.update({ remindedFor: t.dueAt });
}

// --- K vyřízení: rodičům hned po uplatnění odměny nebo žádosti o jiný termín, dítěti po vyřízení
const parents = members.filter(m => m.role === 'rodic').map(m => m.id);
const nameOf = (id) => groupIds(id).map(x => (members.find(m => m.id === x) || {}).name || '?').join(' + ');
const dateCz = (t) => { const p = parts(t); return `${p.d}.${p.m}.`; };
for (const d of (await fam.collection('redemptions').where('status', '==', 'ceka').get()).docs) {
  const r = d.data();
  if (r.notified) continue;
  await notify(parents, 'Odměna k předání', `${nameOf(r.memberId)}: ${r.title} (${r.cost} b.)`, 'red-' + d.id);
  await d.ref.update({ notified: true });
}
for (const d of (await fam.collection('requests').get()).docs) {
  const r = d.data();
  if (r.status === 'ceka' && !r.notified) {
    const what = r.type === 'skip' ? `${r.title} nebylo potřeba` : `${r.title} na ${dateCz(r.toDue)}`;
    await notify(parents, r.type === 'skip' ? 'Žádost o zrušení úkolu' : 'Žádost o jiný termín', `${nameOf(r.memberId)}: ${what}${r.reason ? ` - ${r.reason}` : ''}`, 'req-' + d.id);
    await d.ref.update({ notified: true });
  } else if (r.status !== 'ceka' && r.resultNotified === false) {
    const ok = r.status === 'schvaleno';
    await notify([r.memberId], ok ? (r.type === 'skip' ? 'Úkol zrušen' : 'Termín změněn') : 'Žádost zamítnuta',
      ok ? (r.type === 'skip' ? `${r.title}: nebylo potřeba, bez srážky` : `${r.title}: nový termín ${dateCz(r.toDue)}`) : `${r.title}: termín zůstává ${dateCz(r.fromDue)}`, 'req-' + d.id);
    await d.ref.update({ resultNotified: true });
  }
}

// --- denní přehled a večerní upozornění: každý člen má vlastní časy (prefs), výchozí z nastavení rodiny
const p = parts(now);
const today = dayKey(now);
const minsNow = p.h * 60 + Number(p.min);
const mins = (hhmm, def) => { const [h, m] = String(hhmm || def).split(':').map(Number); return h * 60 + (m || 0); };
const prefs = famData.prefs || {};
const sentLog = famData.notifySent || {};
const sentUpd = {};
for (const m of members) {
  const own = prefs[m.id] || {};
  const pr = {
    digestOn: own.digestOn ?? settings.digestOn, digestTime: own.digestTime || settings.digestTime,
    eveningOn: own.eveningOn ?? settings.eveningOn, eveningTime: own.eveningTime || settings.eveningTime,
  };
  const mine = tasks.filter(t => isFor(t.assigneeId, m.id));
  const log = sentLog[m.id] || {};

  const md = mins(pr.digestTime, '15:00');
  if (pr.digestOn !== false && minsNow >= md && minsNow < md + 240 && log.digest !== today) {
    const todays = mine.filter(t => dayKey(t.dueAt) === today || (dayKey(t.startAt) <= today && dayKey(t.dueAt) > today));
    const late = mine.filter(t => t.dueAt < now && dayKey(t.dueAt) !== today);
    if (todays.length || late.length) {
      const bits = [];
      if (todays.length) bits.push('Dnes: ' + todays.sort((a, b) => a.dueAt - b.dueAt).map(t => t.title + (dayKey(t.dueAt) > today ? ` (do ${dayText(t.dueAt)})` : '')).join(', '));
      if (late.length) bits.push(`Po termínu: ${late.length}`);
      await notify([m.id], 'Úkoly na dnešek', bits.join('. '), 'digest');
    }
    sentUpd[`notifySent.${m.id}.digest`] = today;
  }

  const me_ = mins(pr.eveningTime, '20:00');
  if (pr.eveningOn !== false && minsNow >= me_ && minsNow < me_ + 180 && log.evening !== today) {
    const left = mine.filter(t => dayKey(t.startAt) <= today).sort((a, b) => a.dueAt - b.dueAt);
    if (left.length) {
      const names = left.slice(0, 4).map(t => t.title).join(', ') + (left.length > 4 ? ` a další (${left.length - 4})` : '');
      await notify([m.id], `Ještě nesplněno: ${left.length}`, names, 'evening');
    }
    sentUpd[`notifySent.${m.id}.evening`] = today;
  }
}
if (Object.keys(sentUpd).length) await fam.update(sentUpd);

console.log(`Hotovo. Odesláno upozornění: ${sent}. Otevřených úkolů: ${tasks.length}.`);
