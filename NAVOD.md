# Moje úkoly - návod na zprovoznění

Aplikace běží jako webová aplikace instalovaná na plochu Androidu (PWA). Data a upozornění zajišťuje Google Firebase (zdarma), web hostuje GitHub Pages (zdarma) a upomínky odesílá GitHub Actions každých 15 minut (zdarma).

Bez nastavení Firebase běží aplikace v **ukázkovém režimu** (data jen v jednom prohlížeči).

## Co je ve složce

| Soubor / složka | K čemu je |
|---|---|
| `app/` | samotná aplikace (to se zveřejní na webu) |
| `app/config.js` | jediný soubor, kam se doplňují údaje z Firebase |
| `scripts/reminders.mjs` | odesílání připomínek, upomínek a ranního přehledu |
| `.github/workflows/` | automatické zveřejnění webu a spouštění upomínek |
| `firestore.rules` | pravidla přístupu k datům (jen členové rodiny) |

## 1. Firebase (asi 15 minut)

1. Otevři https://console.firebase.google.com a zvol **Vytvořit projekt** (např. `domaci-ukoly`). Google Analytics není potřeba.
2. **Authentication** → Začít → **E-mail/heslo** → zapnout.
   - Záložka **Users** → **Add user**: založ účet pro každého ze 4 členů (e-mail + heslo). E-mail nemusí být skutečný, např. `syn@nasedomacnost.cz`, ale pak nepůjde obnova hesla.
   - Záložka **Settings** → **User actions** → odškrtni **Enable create (sign-up)**. Tím se nikdo cizí nemůže sám zaregistrovat.
3. **Firestore Database** → Vytvořit databázi → umístění `eur3 (europe-west)` → produkční režim.
   - Záložka **Pravidla (Rules)**: smaž obsah, vlož celý soubor `firestore.rules` a dej **Publikovat**.
4. **Nastavení projektu** (ozubené kolo) → Obecné → Vaše aplikace → ikona **</>** (web) → název `Domácí úkoly` → zaregistrovat. Zobrazený blok `firebaseConfig` zkopíruj do `app/config.js` (hodnoty apiKey, authDomain, projectId, storageBucket, messagingSenderId, appId).
5. **Nastavení projektu** → **Cloud Messaging** → Web Push certificates → **Generate key pair**. Klíč zkopíruj do `vapidKey` v `app/config.js`.
6. **Nastavení projektu** → **Účty služby (Service accounts)** → **Vygenerovat nový soukromý klíč**. Stáhne se soubor JSON. **Je tajný** - nikam ho nenahrávej, použije se jen v kroku 2.4.

## 2. GitHub (asi 10 minut)

1. Na https://github.com vytvoř nový repozitář, např. `domaci-ukoly`, **Public** (GitHub Pages a neomezené minuty pro Actions jsou zdarma jen u veřejných repozitářů; v kódu nejsou žádná tajemství ani jména - členy rodiny zadáváš až v aplikaci).
2. **Add file → Upload files** a přetáhni celý obsah této složky (včetně složky `.github`). Commit.
3. **Settings → Pages** → Source: **GitHub Actions**.
4. **Settings → Secrets and variables → Actions**:
   - záložka Secrets → **New repository secret**: název `FIREBASE_SERVICE_ACCOUNT`, hodnota = celý obsah JSON souboru z kroku 1.6.
   - záložka Variables → **New repository variable**: název `APP_URL`, hodnota `https://TVUJ-UCET.github.io/domaci-ukoly/` (s lomítkem na konci).
5. **Actions** → workflow **Zveřejnění aplikace** → Run workflow. Po minutě je aplikace na adrese z `APP_URL`.
6. **Actions** → workflow **Upomínky** → Run workflow - ověření, že vše funguje (v logu bude „Hotovo. Odesláno upozornění: ...“).

## 3. Telefony

1. V Chrome otevři adresu aplikace a přihlas se.
2. **První přihlášení rodiče**: aplikace se zeptá na členy rodiny. Zadej jména, e-maily (stejné jako ve Firebase), role (rodič / dítě) a barvy. Dělá se jen jednou, později v Nastavení.
3. Menu Chrome ⋮ → **Přidat na plochu / Instalovat aplikaci**.
4. V aplikaci **Nastavení → Zapnout upozornění na tomto telefonu** a povolit.
5. Kvůli spolehlivosti upozornění v Androidu: Nastavení → Aplikace → Chrome → Baterie → **Neomezeno**.

## 4. Škola - Edookit (volitelné)

Aplikace umí mezi 12. a 18. hodinou každou hodinu načítat z Edookitu domácí úkoly, písemky a rozvrh obou dětí:
„Udělat domácí úkol z češtiny“ (stručné zadání v poznámce) a „Připravit se na (velkou) písemku z matematiky“ (téma v poznámce) se zapíší ke splnění den předem; před každým školním dnem úkol „Připravit aktovku“ se zkráceným rozvrhem (např. „Rozvrh na zítra: Tv, Přv (písemka - rostliny)“, akce, co odpadá, upozornění na tělocvik). Školní úkoly jsou bez bodů a bez srážek.

1. Na GitHubu v repozitáři: **Settings → Secrets and variables → Actions → New repository secret**
   - `EDOOKIT_EMAIL` - přihlašovací e-mail k Plus4U,
   - `EDOOKIT_PASSWORD` - heslo k Plus4U (to, které sis nastavil v Edookitu v Nastavení → Přihlašování).
   - `GEMINI_API_KEY` - bezplatný klíč ke Google Gemini pro stručné shrnutí zadání úkolů a témat písemek. Na https://aistudio.google.com se přihlásíš svým účtem Google a zvolíš **Get API key → Create API key**. Bez klíče se zadání jen jednoduše zkrátí. (Místo Gemini lze použít i placené Claude API, secret `ANTHROPIC_API_KEY`.)
2. **Actions → Edookit → Run workflow** - první spuštění ručně. V logu bude „Hotovo. Žáci: ...“.
3. V aplikaci rodič v **Nastavení → Škola (Edookit)** zkontroluje přiřazení žáků ke členům rodiny (automaticky podle křestního jména) a stav poslední synchronizace.

Poznámky:
- Jde o neoficiální napojení (Edookit pro rodiče nemá veřejné rozhraní). Používá knihovnu pyedookit, pevně ve vyzkoušené verzi. Když Edookit změní vzhled stránek, může synchronizace přestat fungovat, dokud se neupraví; v aplikaci se to ukáže jako chyba v Nastavení → Škola.
- Text zadání úkolu nebo popisu písemky (bez jmen dětí) se kvůli shrnutí posílá do Google Gemini (u bezplatné úrovně může Google texty použít ke zlepšování svých služeb); shrnutí se dělá jen u nového nebo změněného zadání.
- Heslo je jen v tajném nastavení GitHubu. Přihlášení (relace) se ukládá do databáze do kolekce, kterou aplikace ani členové rodiny číst nemohou, takže se skript nepřihlašuje znovu při každém běhu.
- Změní-li rodič u školního úkolu termín (nebo schválí žádost dítěte o jiný termín), synchronizace ho už nepřepíše. Název a poznámka se podle Edookitu aktualizují.
- Úkol, který učitel v Edookitu smaže, z aplikace zmizí (jen pokud ještě nenastal a není splněný).

## Jak aplikace funguje

- **Moje**: dnešní souhrn a tvé úkoly a úkoly „pro kohokoli“, seřazené Po termínu / Dnes / Zítra / Tento týden / Později. U úkolu je vidět termín a poznámka. Kolečkem úkol odškrtneš (lze vrátit tlačítkem Zpět).
- **Vše**: úkoly celé rodiny s filtrem podle člena.
- **Práva**: úkoly zadávají, upravují a mažou jen rodiče. Děti úkoly plní, mohou požádat o jiný termín nebo o zrušení („nebylo potřeba“) a uplatňují odměny.
- **Termín je jen den**, bez času. Včas = hotovo do konce dne termínu.
- **Opakování**: ve vybrané dny v týdnu (i každý N. týden), každý den / každý N. den, každý měsíc, **před každým školním dnem** (ne-čt, mimo svátky a prázdniny); u denního a týdenního lze **vynechat svátky a školní prázdniny**.
- **Svátky a prázdniny se počítají automaticky** podle vyhlášky č. 16/2005 Sb. (státní svátky včetně Velikonoc, podzimní, vánoční, pololetní, jarní podle okresu školy, velikonoční a hlavní prázdniny). V Nastavení stačí vybrat okres školy; přehled prázdnin na letošní a příští školní rok je tam vidět. Ručně se zadává jen mimořádné volno (ředitelské volno apod.).
- **Střídání**: opakovaný úkol se po každém splnění předá dalšímu v pořadí.
- **Nebylo potřeba**: rodič v úpravě úkolu označí, že úkol nebylo potřeba udělat (např. myčka nebyla plná). Opakovaný úkol se posune na další termín a řešitel zůstane stejný, jednorázový se uzavře; případná srážka se zruší. Dítě o totéž může požádat i s důvodem.
- **Nepřítomnost (pozastavení úkolů)**: rodič v Nastavení zadá období (od-do) pro celou rodinu nebo jen pro vybrané členy. Úkoly, které by na nepřítomnost připadly, se posunou na den po jejím konci; u střídaných úkolů je mezitím plní ten, kdo je doma. Nepřítomnost jde předčasně ukončit (posunuté úkoly pak připadnou na nejbližší pracovní den), upravit nebo smazat. Termíny se nepřepisují, jen přepočítávají, takže smazání nepřítomnosti vše vrátí.
- **Splněno mimo plán**: rodič při přidání úkolu přepne na „Už splněno mimo plán“ a zapíše, kdo co kdy udělal (i s body).
- **Body (jen děti)**:
  - za splnění body úkolu; pomoc: rozdělení bodů (pomohl), nebo všechny body pomocníkovi (udělal za mě); úkol bez bodů = pomoc bez bodů,
  - pomoc rodiči: body zadává rodič ručně, výchozí 1 bod za pomoc a 2 body za splnění místo rodiče,
  - **srážky**: nesplněno v termínu -2 (zapíše se po skončení dne termínu), splněno pozdě: body za úkol -1 (srážka -2 se tím zruší),
  - rodič může v Přehledu u každého záznamu body ručně upravit (např. zrušit srážku nastavením na 0) a změnit datum splnění.
- **Odměny**: rodič vytváří odměny s ikonou, popisem a cenou v bodech. Dítě odměnu uplatní, oběma rodičům to vyskočí v „K vyřízení“ a přijde upozornění; jeden z nich potvrdí „Předáno“ nebo zamítne (body se vrátí). V historii je vidět, kdo odměnu předal.
- **Přehled**: měsíční statistika po členech (splněno, pomoc, % včas, body dětí, nesplněno) a historie po dnech.
- **Fotky**: Nastavení → Upravit členy a fotky → klepnout na kolečko.
- **Upozornění**: připomínka u úkolu (v den termínu nebo den předem ve zvolený čas), denní přehled (úkoly na dnešek a po termínu, výchozí 15.00), večerní upozornění na to, co zůstalo nesplněné (výchozí 20.00; oba časy si každý nastaví sám v Nastavení → Moje upozornění), rodičům uplatněné odměny a žádosti dětí, dítěti vyřízení žádosti. Odesílá je GitHub každých 15 minut.

## Úpravy

Úpravy se dělají v souborech ve složce `app/` a nahrají se do GitHubu - web se zaktualizuje sám, telefony si novou verzi načtou při dalším spuštění. Upomínky jsou ve `scripts/reminders.mjs` (např. hodina ranního přehledu `DIGEST_HOUR`).

Poznámka: GitHub vypíná plánované workflowy v repozitáři, kde se 60 dní nic nezměnilo. Přijde o tom e-mail; stačí v Actions kliknout na **Enable workflow** nebo udělat jakoukoli drobnou změnu.
