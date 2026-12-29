---
name: beris-all-trades-goal
description: "Product direction the user set on 2026-12-29 — Beris must serve every trade professionally, stay uncluttered, and be customizable; where the build stopped"
metadata:
  node_type: memory
  type: project
  originSessionId: bc5983b1-b48a-49aa-aaf3-604cd634aedd
  modified: 2026-12-29T10:17:53.377Z
---

On 2026-12-29 the user said Beris must support **all trades (اصناف)** — trading, service, manufacturing and the rest — so each can work professionally, but the app must **not be crowded** and must be **customizable**. They then said "do it, and mind the UI/UX", which I took as approval of the capability-blocks approach (trade preset switches capability blocks on; menus follow; the owner can switch blocks later).

Where it stopped, same day (the user asked to wrap up, push and get an exe for testers): trade selection in Settings, the valuation-method guard and **services** are built and pushed on `feature/two-modes-solo-island`. Not started: editable chart of accounts, production, projects/contracts, serials/warranty, trade choice during business creation. The full state, decisions and leftovers are in the repo at `docs/HANDOFF.md` — read that instead of trusting this note for details.

Later on 2026-12-29 the user moved to other work on the same branch: a new header and island look, local-only AI, removing demo data, loading a real workbook, and fixing the code-reading findings. They asked for the server-side findings to be recorded and fixed later; the list with its status is `docs/audits/2026-12-29-code-reading-findings.md`.

**Why:** the user sees this as the product's reach; a trading-only app is not what they want.
**How to apply:** do not design features as trading-only; check new accounting work against service and manufacturing cases. Do not resume the remaining blocks unprompted: the user paused the build to have testers try it. See [[beris-repo-practicalities]] and [[user-working-preferences]].
