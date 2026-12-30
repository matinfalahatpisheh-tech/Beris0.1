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
- No bun; use npm. Node is 24.x, so `npm run build:exe` (needs Node 25.5+) cannot run here.
- The full test suite takes 10 to 25 minutes here and makes everything else slow; a few heavy tests time out only under that load and pass alone. `server/ai/__tests__/localTransport.test.ts` ("renders real pages with what Windows already has") failed here before any change of mine.
- Git Bash sometimes fails to start or hangs under load; PowerShell plus a small node script file is the reliable way to patch files (files are CRLF).
- `data/business.db` is tracked on this branch and changes whenever the app runs; do not commit it.
