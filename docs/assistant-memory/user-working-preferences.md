---
name: user-working-preferences
description: "How the owner of Beris/hesabdari wants me to work — language, delegation, agents, screen size"
metadata:
  node_type: memory
  type: feedback
  originSessionId: 305cfe1e-c59e-45ea-8ce7-5519687245bc
  modified: 2026-12-29T06:40:24.095Z
---

- Reply in Persian, short and plain. The user writes Persian.
- On 2026-12-29 the user delegated design decisions fully ("I leave the design to you"). Don't stop to ask about visual choices; decide, record the call, report it.
- The user asked (2026-12-29) that subagents be model-tiered to save tokens: heavy reasoning (audits, logic) on the heavy model, lookups/inventories on a cheap model.
- The user's monitor is small: 1280x1024, and they often keep the app in a half-width window (~640px). Check every UI change at ~640px and ~1280px wide, not only at desktop width.
- They want a live build always running so they can watch changes: `npm run dev` (port 3000).

**Why:** stated directly by the user across the 2026-12-29 session.
**How to apply:** default behaviours for any session in this repo. See [[beris-repo-practicalities]].
