"""Synchronizace domácích úkolů, písemek a rozvrhu z Edookitu do aplikace Moje úkoly.

Spouští ho GitHub Actions (.github/workflows/edookit.yml) mezi 12. a 18. hodinou každou hodinu.

- Přihlásí se do Edookitu jako rodič (Plus4U e-mail + heslo) knihovnou pyedookit
  (neoficiální klient; Edookit pro rodiče nemá veřejné API).
- Pro každé dítě (přepínač žáka v Edookitu) načte domácí úkoly a písemky.
- Do aplikace zapíše úkoly příslušnému dítěti:
    * domácí úkol: "Udělat domácí úkol z češtiny" na den před odevzdáním, stručné zadání v poznámce,
    * písemka / zkoušení: "Připravit se na (velkou) písemku z matematiky" den předem, téma v poznámce,
    * "Připravit aktovku" den před dalším školním dnem, s rozvrhem toho dne v poznámce
      (včetně zrušených hodin a školních akcí místo výuky).
- Úkoly jsou bez bodů a bez srážek (source = "edookit").
- Každý záznam má pevné ID podle Edookitu, takže se nic nezdvojí; změna termínu se přenese,
  úkol, který z Edookitu zmizel (a ještě nenastal), se smaže.

Proměnné prostředí:
  EDOOKIT_SCHOOL        subdoména školy (zsslovanak)
  EDOOKIT_EMAIL         přihlašovací e-mail Plus4U
  EDOOKIT_PASSWORD      heslo Plus4U
  FIREBASE_SERVICE_ACCOUNT  JSON servisního účtu Firebase
  FAMILY_ID             ID rodiny v databázi (výchozí "rodina")
  GEMINI_API_KEY        klíč ke Google Gemini API (bezplatná úroveň) pro stručné shrnutí zadání
  ANTHROPIC_API_KEY     případně klíč k Claude API (použije se, když Gemini klíč chybí)
  Bez klíče se zadání jen jednoduše zkrátí.
"""

from __future__ import annotations

import asyncio
import hashlib
import html as htmllib
import json
import os
import re
import sys
import unicodedata
import urllib.request
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import firebase_admin
from firebase_admin import credentials, firestore
from pyedookit import EdookitClient, Session, login, transport
from bs4 import BeautifulSoup
from pyedookit.exceptions import AuthError

TZ = ZoneInfo("Europe/Prague")
SCHOOL = os.environ.get("EDOOKIT_SCHOOL", "zsslovanak").strip()
FAMILY = os.environ.get("FAMILY_ID", "rodina").strip() or "rodina"
SOURCE = "edookit"


# ---------------------------------------------------------------- pomocné
def end_of_day_ms(d: date) -> int:
    return int(datetime.combine(d, time(23, 59), TZ).timestamp() * 1000)


def remind_at_ms(due: int, remind: dict | None) -> int | None:
    """Stejný výpočet jako computeRemindAt v app/logic.js."""
    if not remind or not remind.get("time"):
        return None
    d = datetime.fromtimestamp(due / 1000, TZ).date() - timedelta(days=int(remind.get("day") or 0))
    h, m = (int(x) for x in str(remind["time"]).split(":")[:2])
    return int(datetime.combine(d, time(h, m), TZ).timestamp() * 1000)


def local_date(dt: datetime | None) -> date | None:
    if dt is None:
        return None
    return (dt.astimezone(TZ) if dt.tzinfo else dt.replace(tzinfo=TZ)).date()


def hm(dt: datetime) -> str:
    dt = dt.astimezone(TZ) if dt.tzinfo else dt
    return f"{dt.hour}.{dt.minute:02d}"


def prep(dt: datetime) -> str:
    dt = dt.astimezone(TZ) if dt.tzinfo else dt
    return "ve" if dt.hour in (2, 3, 4, 12, 13, 14, 20, 21, 22, 23) else "v"


def fold(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "")
    return "".join(c for c in s if not unicodedata.combining(c)).lower().strip()


def clean(s: str | None, limit: int = 600) -> str:
    s = re.sub(r"[ \t]+", " ", (s or "")).strip()
    s = s.replace("\u2013", "-").replace("\u2014", "-")  # žádné pomlčky, jen spojovník
    return s[:limit]


# 2. pád předmětu pro názvy úkolů ("Udělat domácí úkol z češtiny")
GENITIVE = {
    "cj": "češtiny", "čj": "češtiny", "čj a lit": "češtiny", "český jazyk": "češtiny", "český jazyk a literatura": "češtiny",
    "m": "matematiky", "matematika": "matematiky",
    "aj": "angličtiny", "anglický jazyk": "angličtiny", "nj": "němčiny", "německý jazyk": "němčiny",
    "fy": "fyziky", "fyzika": "fyziky", "ch": "chemie", "chemie": "chemie",
    "z": "zeměpisu", "zeměpis": "zeměpisu", "d": "dějepisu", "dějepis": "dějepisu",
    "bi": "přírodopisu", "př": "přírodopisu", "přírodopis": "přírodopisu", "biologie": "biologie",
    "přv": "přírodovědy", "přírodověda": "přírodovědy", "vl": "vlastivědy", "vlastivěda": "vlastivědy",
    "prv": "prvouky", "prvouka": "prvouky", "inf": "informatiky", "informatika": "informatiky",
    "obč": "občanské výchovy", "občanská výchova": "občanské výchovy",
    "vv": "výtvarné výchovy", "výtvarná výchova": "výtvarné výchovy",
    "hv": "hudební výchovy", "hudební výchova": "hudební výchovy",
    "tv": "tělocviku", "tělesná výchova": "tělocviku", "pč": "pracovních činností", "pracovní činnosti": "pracovních činností",
}


def subject_gen(subject: str | None, code: str | None) -> str:
    for key in (subject, code, re.sub(r"\s*\d+$", "", code or "")):
        if key and key.strip().lower() in GENITIVE:
            return GENITIVE[key.strip().lower()]
    return f"předmětu {subject or code or '?'}"


GENERIC = re.compile(r"(dom[aá]c[ií] [uú]kol|^\S+ ?\d? - [IVX]+\.[A-Z])", re.I)
DEADLINE_BITS = re.compile(
    r"(,?\s*(nejpozději\s+)?do\s+\d{1,2}\.\s*\d{1,2}\.(\s*\d{4})?(,?\s*(do|v|ve)?\s*\d{1,2}[:.]\d{2})?\.?)"
    r"|(odevzd\w*\s+(do|nejpozději)[^.]*\.?)", re.I)
BOILER = re.compile(r"Otázky k zodpovězení budou k dispozici.*$", re.I | re.S)
GENERIC_EXAM = re.compile(r"^\s*\d*\.?\s*(pís\.?\s*práce|písemn\w*\s+prác\w*|velká písemka|malá písemka|písemka|zkoušení)\.?\s*$", re.I)


def short_text(*parts: str | None, limit: int = 120) -> str:
    """Stručný popis: první nenulový text bez termínů a šablonových vět."""
    for p in parts:
        t = clean(p, 600)
        if not t or GENERIC.search(t):
            continue
        t = BOILER.sub("", t)
        t = DEADLINE_BITS.sub("", t)
        t = re.sub(r"\s+", " ", t).strip(" .,;-")
        if t and not GENERIC_EXAM.match(t):
            return t[:limit] + ("..." if len(t) > limit else "")
    return ""


def z_(word: str) -> str:
    """Předložka z / ze: "ze zeměpisu", "z češtiny"."""
    return f"ze {word}" if word[:1].lower() in "szšž" else f"z {word}"


# ---------------------------------------------------------------- shrnutí zadání přes AI (Claude)
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-flash-latest")
CLAUDE_MODEL = os.environ.get("CLAUDE_MODEL", "claude-haiku-5-5")
AI_PROMPTS = {
    "ukol": ("Zkrať zadání domácího úkolu ze základní školy na stručný popis toho, co je potřeba udělat, "
             "nejvýš 8 slov, česky, bez termínu odevzdání, bez data a času, bez úvodních slov, bez uvozovek a bez tečky na konci. "
             "Příklad: ze zadání 'Vypracujte v programu Alf - Gravitační síla - nejpozději do 5.1. 2027, do 23:59.' "
             "vznikne 'Gravitační síla v programu Alf'. Když zadání jen odkazuje jinam (Teams, web, učebnice), "
             "uveď kde a co, např. 'Zadání v Teams' nebo 'Severní Amerika - doplnit text online'. "
             "Podtržítka a technické názvy souborů přepiš do běžné češtiny. Odpověz jen tím popisem."),
    "pisemka": ("Z popisu písemky nebo zkoušení ze základní školy vypiš jen téma (učivo), nejvýš 8 slov, česky, "
                "bez data, času a pořadového čísla písemky, bez uvozovek a bez tečky na konci. "
                "Pokud téma v textu není (např. jen '2. písemná práce' nebo informace o otázkách), odpověz přesně slovem NIC."),
}
_ai_used = 0


def _post_json(url: str, payload: dict, headers: dict) -> dict:
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), method="POST",
                                 headers={"content-type": "application/json", **headers})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read())


def _gemini(key: str, system: str, text: str) -> str:
    data = _post_json(
        f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent",
        {"systemInstruction": {"parts": [{"text": system}]},
         "contents": [{"role": "user", "parts": [{"text": text}]}],
         "generationConfig": {"temperature": 0, "maxOutputTokens": 400}},
        {"x-goog-api-key": key})
    parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
    return "".join(p.get("text", "") for p in parts if not p.get("thought"))


def _claude(key: str, system: str, text: str) -> str:
    data = _post_json("https://api.anthropic.com/v1/messages",
                      {"model": CLAUDE_MODEL, "max_tokens": 60, "temperature": 0, "system": system,
                       "messages": [{"role": "user", "content": text}]},
                      {"x-api-key": key, "anthropic-version": "2023-06-01"})
    return "".join(b.get("text", "") for b in data.get("content", []) if b.get("type") == "text")


def ai_summary(kind: str, text: str) -> str | None:
    """Vrátí shrnutí, "" pokud téma není, nebo None, když AI není k dispozici (použije se jednoduché zkrácení)."""
    global _ai_used
    gemini = os.environ.get("GEMINI_API_KEY", "").strip()
    claude = os.environ.get("ANTHROPIC_API_KEY", "").strip()
    text = clean(text, 1500)
    if not (gemini or claude) or not text or _ai_used >= 40:  # pojistka proti nečekaně velkému počtu volání
        return None
    try:
        out = _gemini(gemini, AI_PROMPTS[kind], text) if gemini else _claude(claude, AI_PROMPTS[kind], text)
        _ai_used += 1
    except Exception as err:  # noqa: BLE001
        print(f"Shrnutí přes AI se nepovedlo ({type(err).__name__}), použije se jednoduché zkrácení.")
        return None
    out = clean(out.strip().strip('"„“').rstrip("."), 100)
    if not out:
        return None
    return "" if out.upper() == "NIC" else out


def src_hash(*parts: str | None) -> str:
    return hashlib.sha1("|".join(p or "" for p in parts).encode()).hexdigest()[:16]


def homework_title(hw) -> str:
    return f"Udělat domácí úkol {z_(subject_gen(hw.subject, hw.course_code))}"


def exam_title(ex) -> str:
    label = " ".join(filter(None, [ex.title, ex.kind])).lower()
    what = "zkoušení" if "zkouš" in label else ("velkou písemku" if "velk" in label else "písemku")
    return f"Připravit se na {what} {z_(subject_gen(ex.subject, ex.course_code))}"


def lesson_note_short(note: str) -> str:
    """'V. pís. - ZLOMKY - souhrn' -> 'písemka - zlomky - souhrn'"""
    n = clean(note, 80)
    m = re.match(r"^([VM])\.\s*pís\.?\s*-?\s*(.*)$", n, re.I)
    if m:
        rest = m.group(2).strip()
        return ("písemka - " + rest.lower()) if rest else "písemka"
    return n.lower() if n.isupper() else n


# ---------------------------------------------------------------- žáci (přepínač v hlavičce Edookitu)
SWITCH_RE = re.compile(
    r'id="switch(\d+)"[^>]*>.*?<span class="name">\s*([^<]+?)\s*<', re.S)
ACTIVE_RE = re.compile(
    r'<div class="active student">.*?<span class="name">\s*([^<]+?)\s*<', re.S)


async def raw_get(session: Session, path: str, params: dict | None = None) -> str:
    async with transport.http_session(None) as http:
        resp = await transport.request(http, "GET", f"{session.base_url}{path}", session.cookies,
                                       params=params, follow_redirects=True)
    return resp.text


async def students_and_switch(client: EdookitClient):
    """Vrátí [(jméno, funkce_přepnutí)] pro všechny děti rodiče."""
    page = await raw_get(client.session, "/assignments/")
    active = ACTIVE_RE.search(page)
    others = SWITCH_RE.findall(page)
    result = []

    async def stay():
        return None

    if active:
        result.append((htmllib.unescape(active.group(1)).strip(), stay))
    for sid, name in others:
        async def switch(sid=sid):
            await raw_get(client.session, "/assignments/",
                          {"header-student": sid, "do": "header-changeCurrentViewer"})
        result.append((htmllib.unescape(name).strip(), switch))
    return result


# ---------------------------------------------------------------- rozvrh (rodinný rozvrh obou dětí)
WD_SHORT = ["po", "út", "st", "čt", "pá", "so", "ne"]
WD_LONG = ["pondělí", "úterý", "středu", "čtvrtek", "pátek", "sobotu", "neděli"]
SPORT = re.compile(r"^(tv|tělesná)", re.I)


def _txt(el) -> str:
    return re.sub(r"\s+", " ", el.get_text(" ", strip=True)).strip() if el is not None else ""


def parse_family_timetable(html: str) -> dict:
    """{křestní jméno: {date: {"lessons": [...], "events": [...]}}} z rodinného rozvrhu /timetable/."""
    soup = BeautifulSoup(html, "html.parser")
    infos = {}
    for info in soup.select("div.lesson-info[id^=lesson-info-]"):
        divs = info.find_all("div", recursive=False)
        times = [t.get_text(strip=True) for t in info.select("span.date_time")]
        infos[info["id"].removeprefix("lesson-info-")] = {
            "start": times[0] if times else "",
            "name": _txt(divs[2]) if len(divs) > 2 else "",
        }
    result: dict = {}
    for box in soup.select("div[id^=snippet-familyTimetable-personTimetable-]"):
        heading = ""
        prev = box.find_previous_sibling()
        for _ in range(5):
            if prev is None:
                break
            heading = _txt(prev)
            if heading:
                break
            prev = prev.find_previous_sibling()
        first = heading.split()[0] if heading else box["id"].rsplit("-", 1)[-1]
        days: dict = {}
        for a in box.select("a.lesson"):
            marker = a.select_one("span[data-day]")
            if marker is None or not marker.get("data-day"):
                continue
            y, m, d = (int(x) for x in marker["data-day"].split("_"))
            day = days.setdefault(date(y, m, d), {"lessons": [], "events": []})
            row1 = a.select_one(".lessonRow")
            if "event" in (a.get("class") or []):
                title = _txt(row1)
                if title and title not in day["events"]:
                    day["events"].append(title)
                continue
            lid = marker.get("data-lesson-id") or ""
            info = infos.get(lid, {})
            status = "ok"
            bold = row1.find("b") if row1 else None
            if bold is not None and bold.get_text(strip=True) in ("Zrušeno", "Událost"):
                status = "zruseno" if bold.get_text(strip=True) == "Zrušeno" else "akce"
                code = _txt(row1.find("s")) if row1.find("s") else ""
            else:
                code = _txt(row1)
            extra = a.select("div > div > span")
            note = _txt(extra[-1]) if extra else ""
            day["lessons"].append({"code": code, "name": info.get("name") or code, "start": info.get("start", ""),
                                   "status": status, "note": note})
        for day in days.values():
            day["lessons"].sort(key=lambda l: tuple(int(x) for x in (l["start"] or "99:99").split(":")))
        result[first] = days
    return result


def bag_note(d: date, day: dict) -> str:
    """Rozvrh na zítra: Tv, Přv (písemka - rostliny) / Akce: ... / Odpadá: Čj / Nezapomeň věci na tělocvik."""
    items, sport = [], False
    for l in day["lessons"]:
        if l["status"] != "ok":
            continue
        code = l["code"] or l["name"]
        items.append(code + (f" ({lesson_note_short(l['note'])})" if l["note"] else ""))
        sport = sport or bool(SPORT.match(l["name"]) or SPORT.match(code))
    lines = ["Rozvrh na zítra: " + (", ".join(items) if items else "bez výuky")]
    if day["events"]:
        lines.append("Akce: " + ", ".join(clean(e, 80) for e in day["events"]))
    off = []
    for l in day["lessons"]:
        c = l["code"] or l["name"]
        if l["status"] != "ok" and c not in off:
            off.append(c)
    if off:
        lines.append("Odpadá: " + ", ".join(off))
    if sport:
        lines.append("Nezapomeň věci na tělocvik.")
    return "\n".join(lines)


async def timetable_ahead(session: Session, today: date, names: list[str]) -> dict:
    """Načte rodinný rozvrh od tohoto týdne dál, dokud každé dítě nemá další školní den (nejvýš 4 týdny)."""
    merged: dict = {}
    try:
        await raw_get(session, "/timetable/", {"do": "familyTimetable-resetFilter"})
        html = await raw_get(session, "/timetable/")
        for week in range(4):
            for name, days in parse_family_timetable(html).items():
                merged.setdefault(name, {}).update(days)
            done = all(any(d > today and (v["lessons"] or v["events"]) for d, v in merged.get(n, {}).items())
                       for n in names) if names else True
            if done or week == 3:
                break
            html = await raw_get(session, "/timetable/",
                                 {"familyTimetable-value": 7, "do": "familyTimetable-changeFilter"})
    finally:
        await raw_get(session, "/timetable/", {"do": "familyTimetable-resetFilter"})  # vrátit na tento týden
    return merged


# ---------------------------------------------------------------- přihlášení s uloženou relací
async def get_client(secret_ref) -> EdookitClient:
    saved = secret_ref.get()
    session = None
    if saved.exists and saved.to_dict().get("session"):
        try:
            session = Session.from_json(saved.to_dict()["session"])
        except Exception:  # noqa: BLE001
            session = None

    def save(s: Session) -> None:
        secret_ref.set({"session": s.to_json(), "updatedAt": firestore.SERVER_TIMESTAMP}, merge=True)

    if session is not None:
        client = EdookitClient(session, on_session_update=save)
        try:
            await client.get_homework()  # ověří relaci, krátkou relaci Edookitu sama obnoví
            return client
        except AuthError:
            print("Uložené přihlášení vypršelo, přihlašuji znovu.")
        except Exception as err:  # noqa: BLE001
            print(f"Uložená relace nefunguje ({type(err).__name__}), přihlašuji znovu.")

    email = os.environ.get("EDOOKIT_EMAIL", "").strip()
    password = os.environ.get("EDOOKIT_PASSWORD", "")
    if not email or not password:
        raise SystemExit("Chybí EDOOKIT_EMAIL nebo EDOOKIT_PASSWORD.")
    session = await login(SCHOOL, email, password)
    save(session)
    return EdookitClient(session, on_session_update=save)


# ---------------------------------------------------------------- hlavní běh
async def main() -> int:
    sa = json.loads(os.environ.get("FIREBASE_SERVICE_ACCOUNT") or "{}")
    if not sa.get("project_id"):
        print("Chybí FIREBASE_SERVICE_ACCOUNT.")
        return 1
    firebase_admin.initialize_app(credentials.Certificate(sa))
    db = firestore.client()
    fam = db.collection("families").document(FAMILY)
    fam_snap = fam.get()
    if not fam_snap.exists:
        print("Rodina zatím není nastavená.")
        return 0
    fam_data = fam_snap.to_dict()
    settings = fam_data.get("settings") or {}
    edk = settings.get("edookit") or {}
    if edk.get("enabled") is False:
        print("Synchronizace z Edookitu je v aplikaci vypnutá.")
        return 0
    members = fam_data.get("members") or []
    mapping: dict = edk.get("map") or {}
    remind = {"day": int(settings.get("remindDay") or 0), "time": settings.get("remindTime") or "16:00"}

    try:
        client = await get_client(fam.collection("secret").document("edookit"))
        students = await students_and_switch(client)
    except Exception as err:  # noqa: BLE001
        fam.update({"edookitStatus": {"ok": False, "at": firestore.SERVER_TIMESTAMP,
                                      "error": f"Přihlášení do Edookitu selhalo: {type(err).__name__}"}})
        raise

    today = datetime.now(TZ).date()
    found_names, created, updated, removed, done_marked = [], 0, 0, 0, 0
    try:
        timetable = await timetable_ahead(client.session, today, [n.split()[0] for n, _ in students])
    except Exception as err:  # noqa: BLE001
        print(f"Rozvrh se nepodařilo načíst ({type(err).__name__}), aktovka se tentokrát nepřipraví.")
        timetable = {}

    for name, switch in students:
        found_names.append(name)
        member_id = mapping.get(name)
        if not member_id:  # automaticky podle křestního jména
            first = fold(name.split()[0]) if name else ""
            match = [m for m in members if m.get("role") == "dite" and fold(m.get("name", "")).startswith(first)]
            member_id = match[0]["id"] if len(match) == 1 else None
        if not member_id or member_id == "-":
            print(f"{name}: není přiřazen ke členovi rodiny, přeskakuji.")
            continue

        await switch()
        homework = await client.get_homework()
        exams = await client.get_exams()
        wanted: dict[str, dict] = {}

        def due_before(d: date) -> int:
            """Splnit den předem (nejdřív dnes)."""
            return end_of_day_ms(max(d - timedelta(days=1), today))

        for hw in homework:
            d = local_date(hw.due)
            if d is None or d < today:
                continue
            raw = "\n".join(filter(None, [clean(hw.title, 200), clean(hw.text, 1200)]))
            wanted[f"edk_hw_{hw.id}"] = {"title": homework_title(hw), "note": None, "raw": raw, "src": src_hash(raw),
                                         "fallback": short_text(hw.title, hw.text),
                                         "dueAt": due_before(d), "edookitKind": "ukol",
                                         "edookitDate": end_of_day_ms(d), "edookitDone": bool(hw.done)}

        for ex in exams:
            d = local_date(ex.start)
            if d is None or d < today:
                continue
            raw = "\n".join(filter(None, [clean(ex.title, 200), clean(ex.kind, 100), clean(ex.description, 1200)]))
            wanted[f"edk_ex_{ex.id}"] = {"title": exam_title(ex), "note": None, "raw": raw, "src": src_hash(raw),
                                         "fallback": short_text(ex.description, ex.title),
                                         "dueAt": due_before(d), "edookitKind": "pisemka",
                                         "edookitDate": end_of_day_ms(d)}

        # aktovka na další školní den
        days = timetable.get(name.split()[0], {})
        nxt = min((d for d, v in days.items() if d > today and (v["events"] or any(l["status"] == "ok" for l in v["lessons"]))), default=None)
        if nxt is not None:
            prep_day = max(nxt - timedelta(days=1), today)
            wanted[f"edk_bag_{member_id}_{nxt:%Y%m%d}"] = {
                "title": "Připravit aktovku",
                "note": bag_note(nxt, days[nxt])[:500], "dueAt": end_of_day_ms(prep_day),
                "edookitKind": "aktovka", "edookitDate": end_of_day_ms(nxt)}

        # zápis do databáze
        tasks = fam.collection("tasks")
        existing = {s.id: s for s in tasks.where("source", "==", SOURCE).where("assigneeId", "==", member_id).stream()}
        batch = db.batch()
        now_ms = int(datetime.now(TZ).timestamp() * 1000)
        for tid, w in wanted.items():
            snap = existing.get(tid)
            if w.get("edookitDone"):  # v Edookitu už označeno jako hotové
                if snap is not None and not snap.to_dict().get("done"):
                    cur = snap.to_dict()
                    batch.update(tasks.document(tid), {"done": True, "doneAt": now_ms, "edookitDone": True})
                    batch.set(fam.collection("completions").document(f"edk_done_{tid}"), {
                        "kind": "done", "taskId": tid, "title": cur.get("title"), "memberId": member_id,
                        "byId": member_id, "assigneeId": member_id, "points": 0, "help": None,
                        "noPenalty": True, "source": SOURCE, "autoDone": True,
                        "dueAt": cur.get("dueAt"), "doneAt": now_ms, "onTime": now_ms <= (cur.get("dueAt") or 0),
                        "prev": {"dueAt": cur.get("dueAt"), "assigneeId": member_id, "done": False,
                                 "remindAt": cur.get("remindAt")},
                        "next": {"dueAt": cur.get("dueAt"), "assigneeId": member_id, "done": True},
                        "awards": {},
                    })
                    done_marked += 1
                continue  # hotové v Edookitu nově nezakládat
            if w.get("note") is None:  # shrnutí zadání: jen u nového nebo změněného zadání
                cur0 = snap.to_dict() if snap is not None else {}
                if cur0.get("edookitSrc") == w["src"] and "note" in cur0:
                    w["note"] = cur0["note"]
                else:
                    summary = ai_summary(w["edookitKind"], w["raw"])
                    w["note"] = w["fallback"] if summary is None else summary
            if snap is None:
                doc = {
                    "title": w["title"], "note": w["note"], "assigneeId": member_id, "rotation": [],
                    "dueAt": w["dueAt"], "recurrence": {"type": "none"}, "points": 0,
                    "remind": remind, "remindAt": remind_at_ms(w["dueAt"], remind), "remindedFor": None,
                    "done": False, "createdBy": SOURCE, "createdAt": int(datetime.now(TZ).timestamp() * 1000),
                    "source": SOURCE, "edookitKind": w["edookitKind"], "edookitStudent": name,
                }
                if w.get("edookitDate"):
                    doc["edookitDate"] = w["edookitDate"]
                if w.get("src"):
                    doc["edookitSrc"] = w["src"]
                batch.set(tasks.document(tid), doc)
                created += 1
            else:
                cur = snap.to_dict()
                if cur.get("done"):
                    continue
                patch = {}
                if cur.get("title") != w["title"]:
                    patch["title"] = w["title"]
                if cur.get("note") != w["note"]:
                    patch["note"] = w["note"]
                if w.get("src") and cur.get("edookitSrc") != w["src"]:
                    patch["edookitSrc"] = w["src"]
                if cur.get("dueAt") != w["dueAt"] and not cur.get("dueLocked"):
                    patch.update({"dueAt": w["dueAt"], "remindAt": remind_at_ms(w["dueAt"], cur.get("remind")),
                                  "remindedFor": None})
                if patch:
                    batch.update(tasks.document(tid), patch)
                    updated += 1
        # úkoly, které v Edookitu už nejsou (a ještě nenastaly), smazat
        for tid, snap in existing.items():
            cur = snap.to_dict()
            if tid in wanted or cur.get("done"):
                continue
            stale_bag = cur.get("edookitKind") == "aktovka" and cur.get("edookitDate", 0) < end_of_day_ms(today)
            if cur.get("dueAt", 0) >= end_of_day_ms(today) or stale_bag:
                batch.delete(tasks.document(tid))
                removed += 1
        batch.commit()

    fam.update({"edookitStudents": found_names,
                "edookitStatus": {"ok": True, "at": firestore.SERVER_TIMESTAMP, "error": None,
                                  "created": created, "updated": updated, "removed": removed,
                                  "doneMarked": done_marked}})
    print(f"Hotovo. Žáci: {', '.join(found_names) or '-'}. Nové: {created}, změněné: {updated}, smazané: {removed}, hotové z Edookitu: {done_marked}. "
          f"Shrnutí přes AI: {_ai_used}.")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
