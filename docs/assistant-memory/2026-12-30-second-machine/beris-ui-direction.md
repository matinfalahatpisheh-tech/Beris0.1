---
name: beris-ui-direction
description: "The owner's visual direction for Beris given 2026-12-30 — calm Apple-like dashboard, compact island in the top bar, visible card edges in light mode"
metadata:
  node_type: memory
  type: feedback
  originSessionId: 775c8dca-a1fc-4795-9834-6758cb0d9926
  modified: 2026-12-30T10:48:37.024Z
---

Said by the user on 2026-12-30 while reviewing the Beris app (D:\hesabdari\Beris0.1), with the reference picture `example/داشبورد.jpg`:

- "Everything is there, but it is crowded and messy." The dashboard must be calm like the reference: greeting, "needs attention", money pulse, insight + latest activity. Extra sections go behind a disclosure, not on the first screen.
- The dynamic island belongs at the top, merged with the search box, not at the bottom. Small, elegant, "exactly like Apple designs", not wide; it changes with the page and grows or shrinks with what it is doing.
- Processes, switches and banners were in bad places; do not put banner lines in the header.
- In light mode the edges of boxes were invisible everywhere (sign-in, dashboard): cards and fields must have clearly visible borders.
- They asked for a "BI agent" on the dashboard (confirmed: answers analytic questions and draws charts) and a workflow "from the user's first click to account creation" (their requirements are in `example/خواسته های کارفرما .md`). Both got a first version the same day, and licensing was decided as **online** activation; `docs/HANDOFF.md` in the repo says what is built and what is still open.
- Still unanswered by the user at the end of that session: whether «تسک جدید» should become a dark «سند جدید» button and the Simple/Pro switch move beside the logo, as in the reference picture.
- The user believes the whole system is already "AI based". In fact no local model has ever answered in this project; the setup reader and the dashboard analyst are rule-based. Say this plainly when it matters instead of letting the assumption stand.

**Why:** the user judges by look and calm first; a correct but busy screen reads as broken to them (my interpretation).

**How to apply:** for any Beris screen, start from the fewest things the person needs, keep one primary action, check light mode for visible edges, and compare with the reference picture. See [[design-and-engineering-authorities]] and [[beris-machine-notes]].
