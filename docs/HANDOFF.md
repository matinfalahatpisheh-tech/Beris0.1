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
