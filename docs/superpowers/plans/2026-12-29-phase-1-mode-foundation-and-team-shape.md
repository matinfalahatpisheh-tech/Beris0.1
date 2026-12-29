# Phase 1 — Mode Foundation and Team Shape Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One source of truth for the Simple/Pro mode (per person), and an automatic solo/team "team shape" that removes team-only UI for a one-person business.

**Architecture:** Two pure functions in `src/engine/experience.ts` decide the team shape and the effective mode. `WorkspaceProvider` computes both once and exposes `uiMode`, `setUiMode` and `teamShape`; the shell, `App.tsx`, the home views and settings read only from there. Mode and team shape are display lenses: no permission, server check or engine calculation changes.

**Tech Stack:** React 19, TypeScript, Vite, Vitest + Testing Library, Tailwind 4, `motion`.

**Spec:** `docs/superpowers/specs/2026-12-29-two-modes-solo-island-design.md` (sections 8.1 and 8.2)

## Global Constraints

- Persian RTL first; every new string goes through the existing `t(fa, en)` / `tr(fa, en)` helpers with both languages.
- Logical Tailwind classes only (`ms-`/`me-`/`ps-`/`pe-`/`text-start`/`text-end`).
- Colors, radii, shadows only from tokens in `src/index.css`; motion only from `src/lib/motion.ts`.
- Mode and team shape never add or remove a permission; server code is not touched in this phase.
- `npm run lint`, `npm test` and `npm run build` stay green. An existing test changes only where the spec changed the behavior it locks.
- Commits use the repo's existing author identity (`mr-bayati-1378`) and end with the `Co-Authored-By` line.

## Decisions the spec left to the builder

- The personal mode stays in the existing browser preference record (`uiPrefs.uiModeOverride`, scoped business + user + role). Real accounts have one role, so this is per person; in the demo tenant each role keeps its own mode, which is useful there. No new storage key.
- Solo navigation: `wc_pods` and `wc_my_desk` are hidden; `wc_unified` is relabeled «کارهای من» / "My work"; `wc_approvals` is relabeled «منتظر تأیید شما» / "Waiting for you"; `wc_ocr_review` is unchanged. Hidden views stay reachable by in-app links, so nothing is lost.
- Solo ignores a stored preferred workspace and uses the default one, and the workspace switcher and shift chip are not rendered.
- The "Ledger" tab in the business space is shown in both modes (spec goal 5: nothing is hidden in Simple). The link that silently switched the whole business to Pro is removed.

## Review Focus

1. A business whose user list is empty or not yet loaded (`userCount` 0): expected to behave as solo, without crashing.
2. A solo owner who earlier chose a restricted workspace: expected to land in the default workspace with every pillar reachable.
3. A second user is added while the app is open: expected that team UI returns on the next workspace refresh, with no reload.
4. A non-owner (salesperson) toggles the mode: expected that only their own view changes and no `/api/settings` request is sent.
5. A component rendered without `WorkspaceProvider` (many existing tests): expected to keep today's behavior (`pro`, `team`).

---

### Task 1: Pure experience rules

**Files:**
- Create: `src/engine/experience.ts`
- Test: `src/engine/__tests__/experience.test.ts`

**Interfaces:**
- Produces:
  - `type TeamShape = 'solo' | 'team'`
  - `resolveTeamShape(userCount: number): TeamShape`
  - `resolveUiMode(input: { personal?: UiExperienceMode; businessDefault?: UiExperienceMode; teamShape: TeamShape }): UiExperienceMode`

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from 'vitest';
import { resolveTeamShape, resolveUiMode } from '../experience.ts';

describe('resolveTeamShape', () => {
  it('is solo for zero or one user and team for more', () => {
    expect(resolveTeamShape(0)).toBe('solo');
    expect(resolveTeamShape(1)).toBe('solo');
    expect(resolveTeamShape(2)).toBe('team');
    expect(resolveTeamShape(Number.NaN)).toBe('solo');
  });
});

describe('resolveUiMode', () => {
  it('prefers the personal choice, then the business default', () => {
    expect(resolveUiMode({ personal: 'pro', businessDefault: 'simple', teamShape: 'solo' })).toBe('pro');
    expect(resolveUiMode({ businessDefault: 'simple', teamShape: 'team' })).toBe('simple');
  });
  it('falls back to simple for solo and pro for team', () => {
    expect(resolveUiMode({ teamShape: 'solo' })).toBe('simple');
    expect(resolveUiMode({ teamShape: 'team' })).toBe('pro');
  });
});
```

- [ ] **Step 2: Run** `npx vitest run src/engine/__tests__/experience.test.ts` — expected: FAIL (module not found).
- [ ] **Step 3: Implement both functions in `src/engine/experience.ts`.**
- [ ] **Step 4: Run the same command** — expected: PASS.
- [ ] **Step 5: Commit** `Add team-shape and effective-mode rules`.

### Task 2: Provider exposes `uiMode`, `setUiMode`, `teamShape`

**Files:**
- Modify: `src/contexts/WorkspaceContext.tsx`
- Modify: `src/App.tsx` (provider props only)
- Test: `src/components/__tests__/experience_context.test.tsx`

**Interfaces:**
- Consumes: Task 1 functions.
- Produces, on `WorkspaceContextValue`:
  - `uiMode: UiExperienceMode` (effective)
  - `setUiMode: (mode: UiExperienceMode) => void` (writes the personal choice; `setUiModeOverride` stays as an alias)
  - `teamShape: TeamShape`
  - Default (no provider): `uiMode: 'pro'`, `teamShape: 'team'`, `setUiMode: () => {}`.
- New optional `WorkspaceProvider` props: `userCount?: number` (default treats the business as team when omitted, so existing tests keep their behavior) and `businessUiMode?: UiExperienceMode`.
- In solo, `activeWorkspaceId` ignores `uiPrefs.preferredWorkspaceId`.

- [ ] **Step 1: Write failing tests** rendering a probe component inside `WorkspaceProvider`:
  - `userCount={1}`, no stored preference, no `businessUiMode` → `teamShape` `solo`, `uiMode` `simple`.
  - `userCount={3}` → `team`, `pro`.
  - `userCount={3}`, `businessUiMode="simple"` → `simple`; after `setUiMode('pro')` → `pro`, and localStorage record has `uiModeOverride: 'pro'`.
  - `userCount={0}` → `solo` (Review Focus 1).
  - `userCount={1}` with stored `preferredWorkspaceId: 'treasury'` and an owner auth context → `activeWorkspaceId` equals `pickDefaultWorkspaceId(...)` result, not `treasury` (Review Focus 2).
  - Rerender from `userCount={1}` to `userCount={2}` → `teamShape` becomes `team` (Review Focus 3).
  - Probe outside any provider → `pro`, `team` (Review Focus 5).
- [ ] **Step 2: Run** `npx vitest run src/components/__tests__/experience_context.test.tsx` — expected: FAIL.
- [ ] **Step 3: Implement in `WorkspaceContext.tsx`; pass `userCount={workspace.users.length}` and `businessUiMode={workspace.business.settings.uiMode}` from `App.tsx`.**
- [ ] **Step 4: Run** the test file — expected: PASS.
- [ ] **Step 5: Commit** `Expose effective mode and team shape from the workspace context`.

### Task 3: Every reader uses the one source

**Files:**
- Modify: `src/components/OsShellLayout.tsx` (mode source, `data-ui-mode` / `data-team-shape` on `<html>`)
- Modify: `src/App.tsx` (remove `uiMode` constant and both `onToggleUiMode` handlers that POST `/api/settings`; Ledger tab always present; remove the "Open Full Accounting" link)
- Modify: `src/components/TodayPulseView.tsx`, `src/components/MyDeskView.tsx` (read `ctx.uiMode` when a provider is present, else today's fallback chain; `handleModeSwitch` calls `setUiMode` only)
- Modify: `src/components/SettingsView.tsx` (two controls: «حالت من» / "My view" → `setUiMode`; «پیش‌فرض کسب‌وکار» / "Business default" → `onUpdateSettings({ uiMode })`, rendered only for the owner)
- Test: `src/components/__tests__/experience_mode_source.test.tsx`

**Interfaces:**
- Consumes: `ctx.uiMode`, `ctx.setUiMode`, `ctx.teamShape` (Task 2).
- Produces: `document.documentElement` carries `data-ui-mode="simple|pro"` and `data-team-shape="solo|team"` while the shell is mounted.

- [ ] **Step 1: Write failing tests**
  - Shell inside a provider with `businessUiMode="simple"` and no personal choice: the toggle's accessible name is «تغییر به نمای حرفه‌ای» and `<html>` has `data-ui-mode="simple"`.
  - Clicking the toggle flips `data-ui-mode` to `pro` and performs no `fetch` call (Review Focus 4; spy on `globalThis.fetch`).
  - Settings view for a salesperson renders «حالت من» and does not render «پیش‌فرض کسب‌وکار».
- [ ] **Step 2: Run** `npx vitest run src/components/__tests__/experience_mode_source.test.tsx` — expected: FAIL.
- [ ] **Step 3: Implement the edits listed under Files.**
- [ ] **Step 4: Run** the new file, then `npx vitest run src/components` — expected: PASS. Fix only tests whose locked behavior this task changed (the removed settings POST on toggle; the removed link).
- [ ] **Step 5: Commit** `Read the display mode from one source everywhere`.

### Task 4: Solo lens on navigation and shell

**Files:**
- Modify: `src/navigation/navigationRegistry.ts`
- Modify: `src/components/OsShellLayout.tsx` (apply the lens to `navGroups`; do not render `WorkspaceSwitcher`, the role switchers, or the shift label in solo — the online/offline status stays)
- Modify: `src/components/TodayPulseView.tsx` (solo: «کارهای باز» / "Open items" heading, empty text «کار بازی ندارید.» / "Nothing is waiting.", no shift text, no link to pods)
- Test: `src/navigation/__tests__/teamShapeNavigation.test.ts`, `src/components/__tests__/experience_solo_shell.test.tsx`

**Interfaces:**
- Consumes: `TeamShape` (Task 1), `ctx.teamShape` (Task 2).
- Produces: `applyTeamShapeToNavGroups(groups: NavigationGroup[], teamShape: TeamShape): NavigationGroup[]` — returns the input unchanged for `team`; for `solo` removes `wc_pods` and `wc_my_desk`, relabels `wc_unified` and `wc_approvals` as decided above, and drops any group left empty. Never mutates the registry objects.

- [ ] **Step 1: Write failing tests**
  - `applyTeamShapeToNavGroups` for an admin's groups: `team` returns the same item ids; `solo` has no `wc_pods` / `wc_my_desk`, has `wc_unified` labeled «کارهای من» and `wc_approvals` labeled «منتظر تأیید شما»; `NAVIGATION_REGISTRY` labels are unchanged afterwards.
  - Shell with `userCount={1}`: no «اتاق‌های همکاری» link, no workspace switcher, `<html data-team-shape="solo">`; with `userCount={2}` the link is present.
- [ ] **Step 2: Run** both files — expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** both files — expected: PASS.
- [ ] **Step 5: Commit** `Hide team-only navigation and controls for a one-person business`.

### Task 5: Whole-suite verification and docs

**Files:**
- Modify: `docs/design-tokens.md` (one short section: `data-ui-mode`, `data-team-shape`, what each means)

- [ ] **Step 1: Run** `npm run lint` — expected: no errors.
- [ ] **Step 2: Run** `npm test` — expected: all pass.
- [ ] **Step 3: Run** `npm run build` — expected: build succeeds.
- [ ] **Step 4: Commit** `Document the mode and team-shape attributes`.
