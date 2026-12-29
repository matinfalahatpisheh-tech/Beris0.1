---
name: beris-repo-practicalities
description: "Environment facts for E:\\hesabdari that are not in the repo — git identity, package manager, CRLF patching, open work"
metadata:
  node_type: memory
  type: project
  originSessionId: 305cfe1e-c59e-45ea-8ce7-5519687245bc
  modified: 2026-12-29T06:40:30.220Z
---

- No git identity is configured on this machine. Commit with `git -c user.name="mr-bayati-1378" -c user.email="mr-bayati-1378@users.noreply.github.com" commit ... -- <paths>` (matches existing history). Never push unless the user asks: on 2026-12-29 they asked once and `feature/two-modes-solo-island` was pushed to origin (that was for that push, not a standing permission); Later the same day they asked again ("commit and push everything, the report, the memory and the open issues") and it was pushed again. `main` is untouched and no pull request is open.
- The repo has `bun.lock` but bun is not installed; use npm. `package-lock.json` is listed in `.git/info/exclude` on purpose.
- Working-copy files are CRLF (autocrlf). Multi-line Edit matches can fail; normalise line endings when patching.
- `npm test` takes about 150 s (files run serially, server tests share SQLite). A test run rewrites `src/lib/__tests__/__snapshots__/fix_homeAggregation_equivalence.test.ts.snap` with line-ending-only noise: never stage it.
- Two Chrome browsers are connected to the user's account; on 2026-12-29 they chose "Browser 1" for viewing the app.
- AI decision, changed by the user on 2026-12-29: no personal AI accounts and no outside AI at all. Only Beris's own AI, running on a model on the same computer (later on a server), and it should scan the hardware and download a fitting model when the owner presses the button. The earlier per-user keys for Gemini, OpenAI, Claude and Grok were removed. Details in `docs/ai-providers.md`.
- The dev server (`npm run dev` = `tsx server.ts`) does not reload server files; restart it after changing anything under `server/`. The user wants it kept running on port 3000.
- The full suite now takes about 7 minutes; always run it as `npx vitest run --exclude ".claude/**"` so agent worktrees are not collected.
- `npm run build:exe` makes the Windows test build at `build/exe/Beris.exe` (git-ignored). The repo carries `docs/HANDOFF.md` and a root `CLAUDE.md` written on 2026-12-29 at the user's request so another machine knows the state.
- When two background agents run test suites at once, the full suite takes over 10 minutes instead of ~150 s; run it in the background.
- `wanted/` (untracked) holds the user's reference pictures and a real distributor's Excel workbook with real names and phone numbers. Never commit it, and never copy names or numbers from it into code, tests, commit messages or reports; print counts, not rows. The remote `mr-bayati-1378/hesabdari` answered 404 without a login on 2026-12-29, so it is private.
- On this Windows machine `git merge` can stop halfway with "cannot create directory ... `__tests__`: Permission denied". What worked: put a placeholder file in every tracked `__tests__` folder before merging and delete them after.
- `build/exe/` may hold a business's real data in `build/exe/data/` (on 2026-12-29: the imported workbook for the user's friend). Before rebuilding, check nothing is running from that folder and that `data/` survives; the build script was changed that day to keep `data/`, but that was not proven by a full rebuild.
- The user sometimes starts `build/exe/Beris.exe` or the dev server themselves. Look at what is running before building or deleting, and stop only processes I started.

**Why:** each of these cost a failed command or a wrong assumption once.
**How to apply:** check before committing, installing, patching or opening the browser. See [[user-working-preferences]].
