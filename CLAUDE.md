# Beris (hesabdari)

Persian, right-to-left accounting app for small businesses: React 19, TypeScript, Vite, Tailwind 4, Express and `node:sqlite`.

Read `docs/HANDOFF.md` first: it says what has been built, what was decided, what is left and how to run things.

- Reply to the owner in Persian, short and plain.
- npm, not bun. Tests: `npx vitest run --exclude ".claude/**"`. Type check: `npx tsc --noEmit`.
- Money is integer rial. AI never produces numbers that get posted; a person confirms before posting. Posted documents
  are reversed, never deleted. Permissions fail closed. Mode, team shape and trade only change what is shown.
- Write the test first and watch it fail. Check UI changes in a browser, light and dark, at about 1280px wide.
- Never commit `.env`. On branch `full-project` the demo database in `data/` is tracked at the owner's request: stop the
  server before committing it, and never put real customer data there. Push only when asked.
- The Windows test build (`npm run build:exe`) is handed out as a folder that holds only `Beris.exe` and a guide
  (`build/Beris-test-<date>/`), checked with `node scripts/exe-smoke.mjs`. `build/exe/data/` may hold a real
  business's books: it never leaves this machine and a rebuild must leave it as it was.
- An open screen follows the business through the change mark (`server/services/changeMark.ts`,
  `src/lib/liveWorkspace.ts`). A screen that loads lists of its own reloads them when `workspace.changeMark` moves.

## Standards every change follows (owner's rule, 2026-12-30)

Whatever is built or changed must follow these sources; existing work that conflicts with them is redesigned, not left.

- Interface: Nielsen Norman Group and Jakob Nielsen's ten heuristics, Laws of UX, Apple Human Interface Guidelines
  (https://developer.apple.com/design/human-interface-guidelines), Material Design.
- Code: Martin Fowler (small refactorings, one source of truth), Kent Beck (test first, simplest design that works).
- AI features: Ethan Mollick (a person stays in the loop and checks the output), Andrew Ng (start small, measure, iterate).
- The measurable floor is in `docs/design-tokens.md`, section 13: text never under 12px, contrast 4.5:1 in both themes,
  pointer targets at least 28px (44px on touch), accent text through `--brand-ink`, no internal codes in the interface.
