# Beris: where the work stands (2026-12-29)

یادداشت تحویل: این فایل می‌گوید تا این تاریخ چه کارهایی انجام شده، چه چیزی مانده و پروژه روی یک سیستم دیگر چطور بالا می‌آید.

Written for whoever (person or assistant) picks this branch up on another machine. It replaces nothing:
`docs/PROJECT_CONTINUITY.md` is the older note from the previous repository.

## The branch

- Repository: `mr-bayati-1378/hesabdari`. Work branch: `feature/two-modes-solo-island`, about 120 commits ahead of `main`. `main` is untouched.
- Every commit message is a plain sentence saying what changed for the user; `git log main..HEAD` reads as the changelog.
- Nothing here has been reviewed by a second person and no pull request is open.

## Running it

| What | Command |
|---|---|
| Install | `npm install` (npm, not bun; `bun.lock` is stale) |
| Live app with hot reload | `npm run dev`, then http://localhost:3000 |
| Type check | `npx tsc --noEmit` |
| Tests | `npx vitest run --exclude ".claude/**"` (about 7 minutes; the exclude matters when agent worktrees exist) |
| Client build | `npm run build` |
| Windows test build | `npm run build:exe`, which writes `build/exe/Beris.exe` |

- Node 22.5 or newer for `node:sqlite`; the exe build needs Node 25.5 or newer (`node --build-sea`). This was built with Node 26.13.
- The database is `data/business.db`, created empty on first start: the app opens at business registration, then at sign-in. The demo businesses exist only for the automated tests, which ask for them with `BERIS_DEMO_FIXTURES=1` (set in `vite.config.ts`). `BERIS_DB_PATH` points a command-line run at another file. `data/` and `.env` are git-ignored and never leave the machine. A change on the server side needs a restart of `npm run dev`; migrations run at start-up (the last one is `044_stock_by_product_indexes`).
- `npm run import:workbook -- "<file.xlsx>" --business ... --owner ... --phone ... --password ...` loads the distributor's
  Excel workbook (`server/import/`) into a new business through the app's own services, all or nothing, and writes a
  Persian page of differences beside the database. Stop the app first; try `--dry-run` first; `--help` lists the options
  for rows that cannot be posted as they stand. Goods lent to an earlier sale (`--advance-stock`) are the stock movements
  with `reference_type = 'workbook_advance'`.
- AI runs only on a model on the same computer. Without one the app uses its rule-based fallback; see `docs/ai-providers.md`.
- The working copy on the first machine is CRLF. `src/lib/__tests__/__snapshots__/fix_homeAggregation_equivalence.test.ts.snap` rewrites itself on every test run; discard it, never commit it.

### The Windows test build

`desktop/entry.ts` and `scripts/build-exe.mjs`. The exe is Node with the bundled server and the built client inside it.
Started from any folder, it unpacks `dist/` beside itself, creates `data/` there, takes the first free port from 3000
and opens the browser. It is a test build, not a production deployment
(`BERIS_SERVE_BUILT_CLIENT=1` instead of `NODE_ENV=production`), and it answers the same computer only
(`HOST=127.0.0.1`). In an empty folder it opens at business registration. The exe is not code-signed, so Windows may warn before running it.

## What this branch added

1. **Two modes and a one-person business** (spec and plan under `docs/superpowers/`). Simple mode: one task per screen,
   no sidebar, tabs inside the island. Pro mode: sidebar and dense tables. A business with one user hides team-only
   screens. Mode, team shape and trade are display lenses; they never change permissions or posting.
2. **The island** (`src/components/island/`): one figure and one main action per page, `Alt+N` runs the action.
3. **Beris AI** (`docs/ai-providers.md`): one AI, on the business's own computer. Personal keys and the shared Gemini
   key are gone. Beris finds the model server by itself, says in Settings what works and what is missing, scans the
   hardware, recommends models from `scripts/beris-ai/model-tiers.json` and downloads them when the owner asks. The
   setup script and the speech server are in `scripts/beris-ai/`; the exe unpacks them beside itself. Built against a
   fake model server: no real model has answered yet.
4. **Two audits and their fixes** (`docs/audits/`): 15 roles-and-permissions findings and 15 accounting-and-inventory
   findings, all fixed, each with tests. Migrations 027 to 041.
5. **Trades** (`src/engine/trades.ts`, `src/components/trade/`): a business picks a trade in Settings; a trade is a preset
   over a few capabilities (goods, services, production, projects, serials, batch and expiry, payroll, fixed assets), and
   each capability can be switched by itself. Menus follow the switches. Stored as `settings.trade` and
   `settings.enabledModules`.
6. **Stock valuation guard** (`server/services/valuationMethodService.ts`): the method can change only when no goods have
   left stock in the open period.
7. **Services** (ready): a catalogue item is `goods` or `service` (`products.kind`). Services have their own screen
   (`src/components/catalogue/ServicesView.tsx`), never hold stock, post revenue to the new account 4200 and purchases to
   6100, and are refused by every stock operation (`server/services/catalogKindService.ts`).

8. **The header and the island's look** (`src/components/OsShellLayout.tsx`, `src/components/island/`): the island is one
   slim dark bar holding microphone, camera, upload, history, quick create, the page's figure and action, the inbox count
   and send. The header has a search pill, a new-task button, the mode switch, commands and the bell; all of them open
   the island, which stays the only place to type.
9. **An empty start and the workbook importer** (`server/import/`, `scripts/import-workbook.ts`): a new database has no
   demo business and opens at business registration, then sign-in. `npm run import:workbook` loads the distributor's
   Excel workbook into a new business through the app's own services and writes a Persian page of differences.
10. **Fixes from the code reading** (`docs/audits/2026-12-29-code-reading-findings.md`): the engine, home-figure and
    interface findings, each with a test. The top of that file says which findings are fixed, half done or untouched.

## Decisions taken on the owner's behalf

The owner delegated design. These are the calls most worth a second look:

- Salespeople cannot record receipts, cheques or expenses. Accountants cannot post their own invoices of 50 million rial
  or more. Purchase orders from 50 million rial need an approved request. Stock corrections from 10 million rial are the
  owner's.
- Accountants approve and post payroll; HR prepares it.
- Simple receipts settle the oldest open invoices first. Opening stock posts to 3100; counts and adjustments to 5300.
  Lot and expiry are mandatory for batch-tracked goods. Purchase lines without a product post to 6100.
- Accountants, like owners, may change the trade and capabilities.
- A service's cost price is always 0. An item's kind cannot change after its first posted document or stock movement.
  Orders, receipts, dispatch and warehouse returns refuse services; they go straight on an invoice.
- The setup checklist's trade step stays open until a trade is picked in Settings.

## Checked, and how

- `tsc --noEmit` is clean; the suite result is the last line of this section.
- Seen in Chrome at about 1280px, light and dark, and at about 640px in light: the header, the island at rest, open,
  collapsed and on the cheque page, and the cheque row's confirmation.
- The exe (`build/exe/Beris.exe`, built from the commit before the last two) was started from its folder with the
  imported workbook beside it: sign-in, the Simple home and the Pro dashboard opened with no errors from the app.
- The importer was run on the real workbook: about 30,000 rows in about a minute, journals balanced, no negative stock.
  Its differences page lists every row it left out. The owner has not reviewed that page yet.
- Not seen in a browser: the new-task sheet, the Beris AI card in Settings, the assistant's Excel and voice buttons,
  the period-lock, party-merge and settlement confirmations, the trial balance, photo review, the payroll note, the
  procurement page, the quick invoice form, and any list, export or print at the size of the real data.
- Not checked at all: a real AI model (see finding 9.7), the setup script beyond `-CheckOnly`, the migrations on a copy
  of older real data, and a rebuild of the exe after `scripts/build-exe.mjs` learned to keep `data/`.
- `desktop/entry.ts`, `scripts/build-exe.mjs`, the CSS files of this branch and the catalogue tabs in `src/App.tsx`
  have no automated tests.
- Whole suite, run after the last code change of 2026-12-29 (the importer reading customer sheets by header): 189 files, 1089 tests passed, 2 skipped, none failed. Only `scripts/build-exe.mjs` and documents changed after that run.

## Not done

In the order they were planned:

1. **Editable chart of accounts.** Not started. The sketch: the 17 fixed accounts stay (posting rules depend on their
   codes) and can be renamed per business; the business adds its own sub-accounts under them (for example rent and
   utilities under 6100, each bank under 1020), picks them in manual journal entries and expenses, and the trial balance
   rolls them up. A used sub-account is deactivated, never deleted. It would be a new tab in `AccountantView`.
2. **Production**: bills of material, production orders, material consumption, work in progress, product cost.
3. **Projects and contracts.**
4. **Serials and warranty.**
   Items 2 to 4 show in Settings with a "being built" tag; switching them on changes nothing yet.
5. Choosing the trade while creating a business (only Settings has it).

From the code reading of 2026-12-29 (`docs/audits/2026-12-29-code-reading-findings.md`): the server-side groups are
untouched (permissions checked on the server, accounting and stock, deployment), none reproduced yet. Three need the
owner's decision first: enterprise forms take rial while the rest of the app takes toman, a delivery return may raise
stock twice, and an accountant can move or clear the period lock. Section 9 of that file lists what turned up the same
day and was left: the 36 MB workspace load with real data, noisy home alerts, the lock file, and that no real AI model
has answered yet.

Smaller leftovers:

- No "accept with reason" for a photographed purchase whose price differs by more than 20 percent.
- Shift hours are not enforced for settlements, cheques, expenses, stock work and payroll.
- Salespeople can message any customer; the new-customer form shows credit and discount fields to them.
- Stock-correction buttons send no warehouse, so staff with several warehouses get an error until a picker exists.
- `server/ai` reads the issue-day balance; Work Center lists old converted quotes; a customer return through quarantine
  plus a later return invoice counts twice; damaged goods stay in 1200; My Desk and Today scope the sales target
  differently.
- The old modules tab (`CommandModulesBrowser`) still toggles three modules by its own route.
- The quick-create grid still says "new product" for a business that only sells services (the action itself opens the
  service form).
- A dark flash on first load was seen once.
- Existing data after the audit migrations: cheques re-deposited and corrected by hand could double; warehouses with
  negative stock refuse sales until counted; old drafts with incomplete cheques or missing lots cannot be confirmed.

## Only on the first machine

Not in the repository, so not on another machine:

- `wanted/`: the reference pictures for the header and island, and the distributor's real Excel workbook. The workbook
  holds real names and phone numbers: it must never be committed, and nothing from it may be copied into code, tests,
  commit messages or reports.
- `build/exe/`: the test build with the imported workbook in `build/exe/data/` (one business, no demo data) and its
  differences page. To move it, copy the whole folder, not only the exe.
- `data/business.db`: still the old demo database, with a backup in `data/backups/`. The dev server on port 3000 was
  not restarted after the server changes of 2026-12-29, so it still ran the older server code that day.
- Finished agent worktrees under `.claude/worktrees/`, all merged; they can be removed.
- The working ledger under `.superpowers/`. The assistant's memory files live outside the repository; a copy as of
  2026-12-29 is in `docs/assistant-memory/`.

## Added on 2026-12-30 (branch `full-project`, second machine)

Read this section first; it is newer than everything above. Where the two disagree, this one is right.

### Running it on the second machine

- `npm install`, then `$env:PORT='3210'; $env:HOST='127.0.0.1'; npm run dev` and open http://127.0.0.1:3210.
  Port 3000 is taken there by another app of the owner, and a Beris server on it gets closed.
- Node there is 24.x: everything runs except `npm run build:exe` (needs 25.5 or newer).
- `data/` is tracked on this branch on purpose (the owner asked for a full copy with the demo database). It holds
  demo data only. It changes whenever the app runs; stop the server before committing it.
- Demo sign-in: business «پخش و فروشگاه لبنیات بهار»; the logins and passwords are in the demo seed in `server/db.ts`.
- The full suite takes 10 to 25 minutes there. A few heavy tests time out only while the whole suite runs and pass
  alone. `server/ai/__tests__/localTransport.test.ts` ("renders real pages with what Windows already has") fails on
  that machine with or without these changes.

### The owner's standing rule

Everything built or changed follows Nielsen Norman Group, Laws of UX, Apple HIG, Material Design, Fowler, Beck,
Mollick and Ng (see `CLAUDE.md`). The measurable floor is `docs/design-tokens.md`, section 13, and
`src/lib/__tests__/a11y_floor.test.ts` keeps it.

### What changed

1. **Accessibility floor, everywhere** (`src/index.css`): no text under 12px, pointer targets at least 28px (44px on
   touch), light-theme colours that read at 4.5:1, accent text through `--brand-ink`, dark labels on accent fills in
   the dark theme (`--text-on-brand`), and visible edges for cards and fields in the light theme
   (`--border-hairline`, `--border-control`).
2. **Activity log in Persian** (`src/engine/auditText.ts`): roles and document kinds are named, not shown as codes;
   rows already stored with codes are rewritten when shown.
3. **Calm home** (`src/components/home/CalmHome.tsx`, `calmHomeModel.ts`): greeting, "needs attention" (three at
   most), money pulse (two figures and the sales of the last 14 days), insight and latest activity. The older
   sections are all still there behind «نمایش جزئیات بیشتر»; a business with nothing posted sees them open.
   The owner's reference picture is `example/داشبورد.jpg`.
4. **The island is in the header on a desk** (`src/components/island/`, `OsShellLayout.tsx`): one compact capsule
   in the centre slot (`ISLAND_HEADER_SLOT_ID`) with microphone, camera, upload, search, this page's figure and
   action, and the inbox count. It grows downwards only while open. The separate search pill, the header bell and
   the AI-contract banner are gone. Phones (under 768px) and Simple mode keep the island at the bottom with their
   tab bar.
5. **First-run setup** (`src/components/setup/SetupWizard.tsx`, `src/engine/businessDescription.ts`,
   `server/services/businessStructureService.ts`, migration `045_business_structure`, routes
   `GET/POST /api/setup/structure`): right after registration the owner describes the business in a sentence (read
   by rules, no model yet) or fills the form: trade, offices and branches with place and activities, warehouses
   with place and office, people with duties, each in several offices and warehouses. Everything is reviewed before
   saving and the setup can be left for later. People are staff records (`employees`), not sign-in accounts.
   The owner's requirements are in `example/خواسته های کارفرما .md`.

### Checked, and how

- `tsc --noEmit` clean; `npm run build` succeeds.
- Seen in Chrome at 1280px: the home and the island in light and dark, the island open, cheques, purchases, the
  sign-in page, and the whole first-run setup from registration to the app on an empty database.
- Seen at 640px in light only: cheques and the home (the phone layout).
- Not seen: Simple mode after these changes; the setup wizard in dark and at 640px; any other screen in dark beyond
  the four above.

### Not done, in the order the owner asked

1. **Licence and machine binding** (requirement 1 of the owner's file): nothing exists. It needs decisions first:
   who issues a licence, whether activation is online or by a signed file, and what "this computer" is tied to.
2. **BI agent for the dashboard**: the owner confirmed they want an assistant that answers analytic questions on
   the dashboard and draws charts. Not started.
3. **The free-text setup with a real model**: `readBusinessDescription` is rules only and reads the trade and three
   counts. Follow-up questions by a model are not built (no local model has answered in this project yet).
4. **Editing the structure after setup**: the wizard only adds. There is no screen yet to rename, move or remove an
   office, to reopen the wizard from Settings, or to turn a staff record into a sign-in account.
5. Offices do not yet filter anything else (reports, permissions, stock): they are recorded, not used.
6. The owner was asked and has not answered: a dark «سند جدید» button in place of «تسک جدید», and the Simple/Pro
   switch beside the logo in the sidebar, as in the reference picture.
7. `package-lock.json` is still not committed (the first machine excluded it on purpose).

### Added later the same day (after the first push)

The owner answered: licensing is **online**, and the dashboard analyst should be built.

6. **Ask your data** (`src/engine/biQuestions.ts`, `src/components/home/AskYourData.tsx`): a card at the end of the calm
   home. A typed question or a ready one picks one of five analyses (sales of the last 14 days, sales by month, top
   customers, best-selling items, who owes most); the answer is one sentence, one chart, the same figures as a table
   and the basis of the calculation. Every figure comes from confirmed documents; no model is involved yet, and an
   unknown question gets a plain "I cannot answer that yet". Adding an analysis: an id, its words in `WORDS`, a
   suggestion, a branch in `runBiAnalysis`, a test.
7. **Online licence** (`license-server/`, `server/license/`, `server/routes/license.ts`,
   `src/components/LicenseGate.tsx`): the vendor runs `license-server/server.mjs` (key pair, licence keys, revoke,
   release, serve). An installation with `license-public-key.pem` beside it shows an activation screen first, sends
   the key and this computer's id to `BERIS_LICENSE_SERVER`, stores the signed answer in `data/license.json` and
   answers 402 to every other API call until then. It confirms online once a day and stops 14 days after the last
   confirmation. Development and tests have no key file, so nothing asks them. Read `license-server/README.md`.

Checked: the unit tests of both; in Chrome the analyst card in light and dark, and the whole licence path on a scratch
server (blocked before activation, wrong key refused, right key activates, still active after reload).
Not checked: the licence inside a built exe; a licence server on a real host behind HTTPS; the 14-day limit in a
running app (only in tests); the analyst on a phone-width screen.

Of the "Not done" list above, items 1 and 2 are now built in this first form. Still open for the licence: the
owner must host the server and put its address and public key into the customer build; there is no screen in
Settings that shows the licence state; the exe build does not yet set `BERIS_LICENSE_SERVER`.
Still open for the analyst: more analyses (purchases, expenses, stock, cheques), date ranges, and a model choosing
the analysis for free wording.

### Where the day ended (2026-12-30, after the second and third push)

- Pushed to `full-project`: `58a451f` (calm home, island in the header, accessibility floor, first-run setup),
  `3cf27c2` (ask your data, online licence), then this note.
- **Test build**: `build/exe/Beris.exe` was built from `3cf27c2` with a portable Node 26.15.1 and started once: it
  answered, served the page, signed in and read the demo data through its API. Its screens were not looked at in a
  browser. Start it with `build/exe/Start-Beris.cmd` (port 3300). It asks for no licence because no vendor public
  key was beside the project when it was built.
- **AI is not live on the second machine**: no Ollama and no model, and the hardware (8 GB RAM, no graphics card)
  is below the smallest tier in `docs/ai-providers.md`. The assistant, the setup reader and "ask your data" run on
  rules there; reading photos, files and voice needs a model and does not work. The owner believed the system was
  already AI-driven and was told this.
- **Reported by the owner, not reproduced**: "I see the «از داده‌ها بپرسید» card only half". At 1280, 1024 and 800
  wide the card is whole and nothing clips it; at about 900px of height it sits at the fold, so only its top shows
  until the page is scrolled. A tighter home that fitted one screen was tried and the owner refused it ("do not
  compress"), so it was reverted. Ask for a screenshot before changing anything.
- **Waiting for the owner's answer**: a dark «سند جدید» button in place of the green «تسک جدید», and the Simple/Pro
  switch beside the logo in the sidebar, both as in `example/داشبورد.jpg`.
- Not committed on purpose: the two audio recordings in `example/` (voices, public repository) and
  `package-lock.json`. A leftover local `git stash` entry on the second machine can be dropped.

Next, in the owner's order: host the licence server and wire its address and key into the customer build; a real
model on a stronger computer; more analyses for "ask your data"; a screen to edit the business structure.

## Added on 2026-12-31 (branch `full-project`, first machine)

The first machine pulled `full-project` from the second remote `beris` (fast-forward to `7d53c6b`). Its old local
database was moved to `data/backups/business-before-github-update-2026-12-31.db` (ignored by git) before the switch.
Everything below was pushed to `beris/full-project` on 2026-12-31 at the owner's request (see the last section).

### What changed

- **Logic fixes from the code reading.** Four branches were merged: the 12-30 audit of setup, licence and ask your
  data; server permissions and scope; accounting and stock; AI-read numbers and human confirmation. The per-finding
  status, the owner's open decisions and the side effects are in
  `docs/audits/2026-12-29-code-reading-findings.md`, section «وضعیت در پایان روز 2026-12-31». Migration 048
  (`048_idempotency_owner`) is the newest. Invoices now store who posted them (`confirmedBy`).
- **Two fixes met.** A repeated request key with other contents is refused (409), but a draft the assistant
  prepared is one document whatever is pressed on it later, so `/api/invoices` judges an `assistant-draft:` key by
  the key alone (`server.ts`).
- **Calm pages.** Every page opens with its title, main action and work; summaries, filters' explanations and
  secondary panels wait behind one disclosure (`src/components/os/MoreDetails.tsx`, remembered per page). The rule
  is section 14 of `docs/design-tokens.md`. Settings are grouped under three headings.
- **Sidebar.** One group is open at a time (the active one unless the person opens another), so the whole menu fits
  the height without an inner scrollbar. In-page tab bars hide while the open sidebar already lists the same pages.
  «تدارکات و کنترل سازمانی» is now in the menu.
- **Island.** In the header it shows the page's figure under a small caption, so the figure is never cut. Once the
  person scrolls it names the page, then the section under the header (`src/components/island/pageSection.ts`:
  the first `h1`, every `h2`, and anything marked `data-island-section`); pressing the name goes back to the top,
  and the search field folds to its magnifier meanwhile. A page with no `h2` shows only its title: mark its parts
  with `data-island-section="…"` to name them.

### Checked, and how

- `npx tsc --noEmit` clean; `npm run build` succeeds.
- Whole suite after all merges: 230 files, 1300 passed, 2 skipped, 1 failed (the assistant-draft replay above);
  that one was fixed and its file and the request-key file pass together. The whole suite was not run again after
  that one-line fix.
- In a browser at 1280px: the calm pages in light and dark (several also at 640px), the island at the top and
  scrolled on home, ledger, settings and my desk, the cash-flow card with its new lines, the expense form.
- **Not looked at in a browser**: most screens touched by the logic fixes (photo review locks, cheque photo form,
  old-document doubt box, the pause after several large invoices, the returns tab button, the 403 and 409 answers).

### Sign-in drops in development

After a hot reload or a full reload the app goes back to the sign-in page. With the stricter session check (2.16)
a token whose session row is gone is refused, so a restart of the dev server with a fresh session table signs
everybody out. Not investigated further.

## Later on 2026-12-31 (same branch, first machine)

The owner asked for five things in a row: no page that runs on down the screen, clutter not hidden behind
«جزئیات بیشتر», an assistant that understands the whole business well enough that Power BI is not needed, live data
for every business and every role, and a strict last check of logic and appearance. Section 14 of
`docs/design-tokens.md` holds the rules that came out of it.

### What changed

- **Lists never run on.** One pager for every list filled from the business's data (`usePagedList`, `ListPager`,
  `PagedItems` in `src/components/os/ListPager.tsx`, 8 rows by default). Settings and other long pages are tabs.
- **Details are calm too.** What waits behind the disclosure is named parts in one tab row, one part on screen at a
  time, remembered per page (`src/components/os/DetailSections.tsx`, `sections` on `MoreDetails`). Used on home, my
  desk, the party dossier, warehouse, the intelligence pages and the modules browser. The home's insight part puts
  the briefing and the insight in one column beside the key decision.
- **Scan review.** The lines of a photographed document are reviewed one at a time under a row of line numbers;
  a line that needs a look is marked there, and the photo stays beside the form (`PhotoReviewView.tsx`).
- **Ask your data and the assistant share one engine.** `src/engine/biQuery.ts` answers a measure over a period,
  broken down, ranked or compared (16 measures, 10 breakdowns), from posted documents and inside what the person
  may see. The home card (`src/components/home/AskYourData.tsx`) and the assistant's tool `analyze_business`
  (`server/ai/analysisTools.ts`) both call it, so they cannot give two figures for one question. The assistant
  also has a business profile, reconciliation tools, replies that carry their evidence (table, bars, source
  documents) and a check of the figures in a model's answer (`server/ai/businessProfile.ts`, `figureCheck.ts`,
  `src/engine/assistantReply.ts`). With no model on the computer the rules path uses the same tools.
- **Live data.** The server keeps a change mark per business (`server/services/changeMark.ts`): it moves after any
  accepted request that is not a read, and `/api/workspace` returns it as `changeMark`. An open, visible screen
  asks `GET /api/workspace/pulse` every 5 seconds and loads the workspace again only when the mark has moved
  (`src/lib/liveWorkspace.ts`, wired in `src/App.tsx`); after a slow load it rests five times the load's duration.
  The bell, the home briefing, the work centre inbox and the enterprise tabs follow the same mark. The mark is in
  memory: correct for one server process on one database, which is how the app runs today. A second process
  would need the mark in the database.
- **Nothing fixed to the demo business.** The quick forms (cheque, expense, settlement, new item) opened with an
  invented amount, price or opening stock already filled in; they now open empty and cannot be saved without an
  amount. The ready questions of ask your data are the ones this business has figures for (`biStartersFor`).
  Tests that counted the demo business's documents now count from the business itself.
- **Found by the last check and fixed.** The home's daily briefing never sent the session and always showed
  «نشست کاربری معتبر نیست». A role the app has no desk for blanked the whole app; it is now the most limited role
  (`toKnownRoleId`), and a screen that fails to draw shows a recovery message (`AppErrorBoundary`). Internal
  names on screen were replaced by words: the assistant's tools in the activity log (new rows and stored ones,
  `humanizeAuditText`), the kind of a saved rule, three type names in labels, and the zone code in the work
  centre's shift line (`shiftText`). Four controls under the size floor
  were raised (catalogue view buttons, the period lock date, sliders, one 11px tag). A disabled save button now
  looks disabled.
- **Dev server.** Vite no longer watches `.claude/worktrees/` or `data/`, so an agent's build no longer reloads
  the page.

### Checked, and how

- Last run with nothing edited after it: `npx tsc --noEmit` clean; the whole suite 256 files, 1583 passed, 2
  skipped, none failed; `npm run build` succeeds. `app_assistant_draft_once.test.tsx` failed about one run in
  ten on a busy machine because it waited one second for the conversation screen to load; it now waits longer.
  The home snapshot file changed on purpose this time (45 label lines), so it is committed.
- Server tests on a real server process: a colleague's change moves the mark for every role and a refused change
  does not (`server/__tests__/live_change_mark.test.ts`); one purchase raises the stock, adds balanced ledger
  entries, reaches the salesperson's screen and the assistant's next answer, and one sale does the reverse
  (`server/__tests__/live_sections_connected.test.ts`).
- In a browser at 1280 by 807, both themes, signed in as the demo owner: a draft saved by the accountant appeared
  on the owner's open screen about four seconds later and left when it was discarded, with the open part and the
  list page unchanged; the role lens was switched to the salesperson and back.
  On the open work centre the same change was followed 1.7 seconds later by one read of the workspace, the bell
  and the inbox, and in the next six quiet seconds only the small pulse question was asked.
- Every page in the menu was measured with its details open and on every part: the tallest is 1599px (home),
  under the limit of about twice the window; no sideways scroll; no text under 12px; no pointer target under 28px
  after the four fixes; no internal names in the content. A contrast check of flat-background text found nothing
  under 4.5:1 on nine pages in each theme (text over pictures and gradients is outside that check).
- **Not checked**: widths under 1280 and touch devices in this pass, English mode, the assistant with a real model
  (this computer has none), more than one server process.

### Not done

- Ask your data has no saved reports, pinned tiles, scheduled reports or export, and payroll is not a measure.
  Gross profit needs a recorded cost on the sale.
- Server limits that make old rows unreachable in some lists (250 stock movements and party activities, 120
  activity rows, 100 missions, 12 closing tasks) are unchanged.
- The cheque form still proposes a due date 30 days out, and the invoice form a 30-day term, where the party has
  none recorded.
- The open decisions of the owner in `docs/audits/2026-12-29-code-reading-findings.md` are unchanged, and so are
  the three about the figure check (a sum the model adds up itself, figures from earlier turns, rounding within
  3 percent).
- The prototype with made-up data is still reachable at `?prototype=1`.
- A run of the tests still touches the app's own database. During two runs, an owner session and an accountant
  session of the demo business were made and ended in the same second in `data/business.db`, and the demo
  accountant's other open sessions were ended with them; so a test run signs the demo accountant out of a running
  dev server and changes the tracked database. Which test does it was not traced
  (`src/components/__tests__/phase2c1_security_hardening.test.ts` names the demo business and imports the
  server's database). Tests should run on a temporary file through `BERIS_DB_PATH`.
- Every accepted request that is not a read moves the change mark, also one that only records a conversation
  with the assistant, so each question makes the business's open screens load once.
- With no model, a question outside the assistant's rules gets the general money summary instead of «این را
  نمی‌دانم» (seen with «چند پیش‌نویس منتظر تأیید است؟»). The figures in that summary are right; the answer is to
  another question.

### Pushed, and the test build handed out (2026-12-31)

- The owner asked for commit and push. `full-project` went to the remote `beris`
  (`github.com/matinfalahatpisheh-tech/Beris0.1`), 78 commits, `7d53c6b..336b037`, then the commit that holds this
  note. `origin` (`mr-bayati-1378/hesabdari`) was not pushed to. `data/business.db` and the workbook in `wanted/`
  were left out of both commits.
- The owner asked for an exe to test on another computer. `npm run build:exe` made `build/exe/Beris.exe`
  (103 MB, build `336b037-202612310922`, Node 26.13). There is no `license-public-key.pem` in the repo root, so
  this build asks for no licence.
- **What to hand out**: `build/Beris-test-2026-12-31/` or the zip beside it (41 MB). It holds `Beris.exe` and
  `راهنما.txt` and nothing else. **Never hand out `build/exe/` itself**: its `data/` holds a real business's
  imported books from 2026-12-29. That folder survived the rebuild unchanged (same checksum before and after)
  and a copy is in `build/exe-data-backup-2026-12-31/`. All of `build/` is ignored by git.
- Checked on the handed-out exe, started in its own empty folder: it took port 3001 (3000 was busy), served the
  built client, and `node scripts/exe-smoke.mjs http://localhost:3001` passed 15 of 15: a new business registers
  and starts with no goods, parties or documents; a purchase of 40 raises stock to 40, adds balanced entries of
  28,000,000 rial and leaves the invoice unpaid in the supplier's name; the change mark moves; a sale of 5 leaves
  35; selling 500 is refused; the assistant names the customer from that business's own sale; nothing is answered
  without a session and a signed-out session is refused. The business made by the check was deleted afterwards.
- The exe answers the same computer only (`HOST=127.0.0.1`), so several roles can be tried on it only in several
  browser windows of that one computer. It was not run on a second computer or on another Windows version here.

