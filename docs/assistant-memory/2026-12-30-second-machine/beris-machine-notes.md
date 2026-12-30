---
name: beris-machine-notes
description: "Facts about this Windows machine for the Beris project — port 3000 is taken, browser tool is the user's own Chrome, bun missing, Node 24, slow under test load"
metadata:
  node_type: memory
  type: reference
  originSessionId: 775c8dca-a1fc-4795-9834-6758cb0d9926
  modified: 2026-12-30T08:45:21.266Z
---

Found on 2026-12-30 on the machine where the repo lives at D:\hesabdari\Beris0.1 (branch `full-project` of github.com/matinfalahatpisheh-tech/Beris0.1):

- Port 3000 is used by another app of the user (a Next.js server on `::`). A Beris dev server started on 3000 was closed twice without an error. Run Beris with `$env:PORT='3210'; $env:HOST='127.0.0.1'; npm run dev` and open http://127.0.0.1:3210.
- The Playwright MCP browser is the user's own Chrome (their other tabs are listed). Work only in the Beris tab; screenshots can only be written under D:\hesabdari\.playwright-mcp.
- Demo sign-in for viewing: business «پخش و فروشگاه لبنیات بهار», the owner login and password are in `server/db.ts` (demo seed).
- No bun; use npm. The installed Node is 24.x. For `npm run build:exe` (needs 25.5+) a portable Node 26 is unpacked in `D:\hesabdari\.tools\node-v26.15.1-win-x64`: put that folder first on PATH for the one command (`$env:Path = "D:\hesabdari\.tools\node-v26.15.1-win-x64;$env:Path"; npm run build:exe`). Do not pick an alpha build from nodejs.org/dist/index.json; filter for `^v26\.`.
- The test build is `build/exe/Beris.exe` (git-ignored). Start it with `build/exe/Start-Beris.cmd`, which sets PORT=3300: the exe would otherwise take 127.0.0.1:3000 and open `localhost:3000`, which on this machine is the user's other app. A copy of the demo database sits in `build/exe/data`; a rebuild keeps that folder.
- AI on this machine (checked 2026-12-30): no Ollama, no model; 8 GB RAM, Intel HD graphics, Core i5-660 (4 threads). The project's own table recommends no model for it, so every AI feature runs on the rule-based fallback here and photo, file and voice reading cannot work. Say this plainly; the user tends to assume the AI is live.
- Server code runs under Node's type stripping in production (`node server.ts`): no constructor parameter properties, enums or namespaces in server files. `tsc` does not catch this; `server/__tests__/empty_database.test.ts` and `license_guard.test.ts` do, because they start the real server.
- A `git stash` here fails halfway when the dev server holds `data/business.db`; never stash in this repo while the server runs. Stop the server and checkpoint the database before committing `data/`.
- The full test suite takes 10 to 25 minutes here and makes everything else slow; a few heavy tests time out only under that load and pass alone. `server/ai/__tests__/localTransport.test.ts` ("renders real pages with what Windows already has") failed here before any change of mine.
- Git Bash sometimes fails to start or hangs under load; PowerShell plus a small node script file is the reliable way to patch files (files are CRLF).
- `data/business.db` is tracked on this branch and changes whenever the app runs; do not commit it.
