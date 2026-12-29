# Beris (hesabdari)

Persian, right-to-left accounting app for small businesses: React 19, TypeScript, Vite, Tailwind 4, Express and `node:sqlite`.

Read `docs/HANDOFF.md` first: it says what has been built, what was decided, what is left and how to run things.

- Reply to the owner in Persian, short and plain.
- npm, not bun. Tests: `npx vitest run --exclude ".claude/**"`. Type check: `npx tsc --noEmit`.
- Money is integer rial. AI never produces numbers that get posted; a person confirms before posting. Posted documents
  are reversed, never deleted. Permissions fail closed. Mode, team shape and trade only change what is shown.
- Write the test first and watch it fail. Check UI changes in a browser, light and dark, at about 1280px wide.
- Never commit `.env`, `data/`, or the self-rewriting snapshot named in the handoff. Push only when asked.
