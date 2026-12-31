# Beris Intelligent Workspace V1
**Status:** Implementation specification  
**Base:** `full-project` at `7fd63e9e45912eac433bc8d1114f43cb759184e0`  
**Working branch:** `feat/intelligent-workspace-v1`  
**Rule:** every implementation stage is a separate commit; do not merge into `main` during development.

## 1. Product intent

Beris is an intelligent business operating system. This initiative is not a visual reskin and must not turn the product into an accounting application with an AI button. It establishes a coherent interaction model across people, workspaces, operations, documents and business memory.

The interface should be calm, fast, legible and context-aware. The UI may reveal advanced controls progressively, but must not weaken the accounting, inventory, audit or permission model to make a workflow look simpler.

### Non-negotiable invariants

1. Server-derived effective permissions remain authoritative. A client classifier, AI model, role label, workspace choice or page context never grants access.
2. AI may classify, extract, explain and prepare drafts. A financial, inventory, payroll or payment effect requires the existing authorized service and the required human confirmation.
3. Business data is scoped by business and, where applicable, by user, workspace, office, warehouse and record ownership. A buyer's upload is not automatically visible to every worker.
4. All financial calculations and inventory effects come from deterministic domain services, not model-generated arithmetic.
5. Writes remain atomic, idempotent, auditable and retry-safe. Preserve existing transaction boundaries and request-scope guards.
6. A proposal inferred from natural language is always reviewable before it changes organization structure or permissions.
7. Simple/Pro mode and business size are presentation choices, never authorization rules.
8. Every screen must work in Persian RTL and English LTR, light and dark themes, keyboard navigation, touch and reduced-motion settings.

## 2. Current implementation and gaps

The current branch already contains useful foundations; reuse them rather than replacing them wholesale:

- `src/components/island/BerisActivityCapsule.tsx`, `activityPresentation.ts`, `capsuleTypes.ts` and `slotIds.ts`: a status-only capsule, business/user/workspace audience filtering, private-by-default titles, progress, direct record destinations, saved display preferences and a timestamp-based personal timer. `BerisIsland.tsx` exports the dedicated `BerisDock` implementation; `BerisDock.tsx` is the import boundary. `OsShellLayout.tsx` mounts the activity capsule in a header slot and the dock at the bottom. The old `BerisIsland` export remains only as a compatibility alias.
- `src/components/os/capsuleTypes.ts` and `IslandEventCard.tsx`: typed capsule events and permission-filtered event actions.
- `src/components/OsShellLayout.tsx`, `WorkspaceContext.tsx` and `navigationRegistry.ts`: role-aware navigation, authorized quick actions and per-user UI preferences.
- `src/components/setup/SetupWizard.tsx`, `src/engine/businessDescription.ts` and `server/services/businessStructureService.ts`: first-run business description and initial office/warehouse/person relationships. The description reader currently extracts a trade and counts; it is not yet a relationship-aware AI onboarding workflow.
- `server/services/dataImportService.ts`, `src/components/ImportWizardModal.tsx`, `server/import/` and `scripts/import-workbook.ts`: staged imports, row validation, duplicate handling, dry-run-capable workbook import and batch history. The user-facing import experience is still split between separate entry points.
- `src/components/AssistantWorkspaceView.tsx`: full assistant workspace and saved conversation experience.

### Design problem to solve first

The island is currently both a status capsule and a dock/composer. These are different jobs:

- **Island:** is a persistent part of the shell, always present in a quiet role-aware resting state. It tells the user what is happening now, what needs attention and where to go; its shape and content morph with activity. It is never the place to type, browse tools or attach files.
- **Dock:** is the deliberate input surface for text, explicit voice commands, photos/files, quick tools and history. It should not impersonate a live-activity capsule.

Keep these two components visually related but structurally independent.

## 3. Interaction architecture

### 3.1 Context contract

Introduce one typed, immutable context snapshot shared by the island, dock, page-level actions and assistant request pipeline. Suggested shape:

```ts
type WorkContext = {
  businessId: string;
  userId: string;
  effectiveRoleId: RoleId;
  activeWorkspaceId: string | null;
  activeWorkspaceKind: string | null;
  page: { pillar: string; subTarget?: string; recordId?: string } | null;
  officeIds: string[];
  warehouseIds: string[];
  source: 'page' | 'dock' | 'upload' | 'voice' | 'shortcut' | 'notification';
  correlationId: string;
};
```

Do not put credentials, secrets or sensitive financial values in this client context. The server must reconstruct and validate authority from the authenticated session. Record IDs and scope hints are untrusted routing hints until the server authorizes them.

Intent resolution order:

1. Explicit destination/record chosen by the user.
2. Current page and active workspace, provided the action is valid in that context.
3. Deterministic file/document signals and known business workflow rules.
4. Classifier/AI suggestion, returned with confidence and candidate destinations.
5. Ask one concise clarification when destinations conflict or confidence is insufficient.

The classifier can suggest a route, never silently switch an operation to another person's workspace. If a buyer uploads a supplier invoice, the first destination is the buyer's authorized purchase/intake workflow, not the shared sales or general accounting queue. If the current context is ambiguous, preserve the file and ask; do not post or distribute it broadly.

### 3.2 Activity model

Extend the existing typed `CapsuleEvent`, `CapsuleMachineSnapshot` and `capsuleReducer` contracts in `src/components/os/capsuleTypes.ts`; do not create a competing second state machine. Add stable activity metadata, audience/scope, privacy classification, persisted timer timestamps and user-configurable presentation preferences through backwards-compatible adapters. Preserve the current queue and permission-filtering behavior while tests are migrated.

Suggested model:

```ts
type ActivityStatus = 'active' | 'paused' | 'completed' | 'failed' | 'dismissed';
type ActivityKind =
  | 'task' | 'timer' | 'approval' | 'document-processing'
  | 'sync' | 'delivery' | 'meeting' | 'workflow';

type BerisActivity = {
  id: string;
  kind: ActivityKind;
  status: ActivityStatus;
  title: string;
  summary?: string;          // safe for collapsed display
  progress?: { current: number; total: number };
  startedAt: string;
  updatedAt: string;
  endsAt?: string;
  target: { pillar: string; subTarget?: string; recordId?: string };
  audience: { userIds?: string[]; workspaceIds?: string[]; officeIds?: string[] };
  actionIds: string[];       // server-authorized actions only
  priority: number;
  privacy: 'public-summary' | 'private';
};
```

Requirements:

- A stable ID represents one real operation. Updates mutate that activity; they do not create a new card each time.
- Only meaningful work with a beginning and an end becomes a live activity. Do not display generic idle/online states as activities.
- The top surface has three presentations: **Compact** for one activity, **Split** for a primary activity plus one separate secondary activity bubble, and **Expanded** for progress, safe actions and related context. Split must never become a second tool dock.
- When activities share the same urgency, use deterministic kind ordering: approval/decision, document processing, command/AI, cheque, stock, reminder/timer, sync, then system. Urgency and audience scope still take precedence over kind ordering.
- The collapsed capsule shows one key fact and, at most, one concise action. Expanded view reveals progress, context, safe actions and a direct deep link to the relevant record.
- Multiple active activities are grouped into one prioritized summary; let the user open the activity list rather than cycling unpredictably through items.
- Timer values are derived from persisted start/pause timestamps. Do not rely on a running interval as the source of truth. Re-entering the app or restoring from sleep must show the correct elapsed/remaining time.
- Personal calendar displays the next relevant event and a small time-to-start indicator. Calendar editing and full schedules live in a dedicated surface, not the collapsed capsule.
- Do not expose customer names, balances, payroll details, supplier prices or document contents in a collapsed/private capsule. Redact by default and honor the user's privacy preference.
- Completion and failure states remain visible long enough to be understood, then yield to the next relevant activity. Dismissal hides the presentation; it does not cancel a server job.
- Every action is checked against the current server permission at execution time. Hiding an action is not the authorization boundary.
- Respect `prefers-reduced-motion`, reduced transparency, high contrast and focus visibility. Animation explains state change; it must not be decoration or a source of information by itself.

### 3.3 The Dynamic Island surface

Desktop placement: a compact, persistent capsule in the header centre slot. Mobile: a small contextual capsule above the main navigation, never a full-width bottom dock. The resting state remains visible even when no work is active; it must not disappear or cause a layout jump. In Simple mode the capsule remains a status surface and does not become a second navigation bar.

Default activity presets (user-configurable):

- Active operation / progress
- Personal timer / time-box
- Next calendar event
- Pending approval assigned to this person
- Document scan/import processing
- Sync state only when user action or attention is needed
- One role-specific task, chosen from authorized tasks

The user can reorder, disable and pin presets. Defaults are generated from the business profile and the user's assigned workspace. Do not show options that are irrelevant or unauthorized.

AI effects are restrained: a subtle conic edge light while a real AI request is running, a short transition when classification has a result, and a clear distinction between a machine suggestion and a confirmed business action. The edge light stops for reduced-motion users and is never present in the idle state. Avoid permanent pulsing, fake progress, decorative voice waveforms and continuous background recording. Voice input starts only after an explicit press.

### 3.4 Dock and assistant composer

Create a separate `BerisDock` component. It owns deliberate input, while the island only owns current activity. The dock is a small floating surface with:

- Text entry and send
- Explicit press-to-talk voice action (no ambient listening or automatic recording)
- Image/file attachment with upload progress, cancel and retry
- A compact tools grid, populated from the active workspace and effective permissions
- Recent conversation/history access
- Fast result overlay above the dock for short answers, search results and prepared drafts
- A full assistant workspace for multi-step work, evidence, longer conversations and review

A typed or uploaded item inherits the current `WorkContext`. The user can see the detected destination before sending when the source is an upload or the destination is not certain. Support explicit destination correction. Search, reading and draft preparation should be fast; the dock must not wait for the full conversation route to mount before showing a useful result.

For photos and files, show filename/thumbnail, source page/workspace, file type and processing state. Preserve original files and traceability. A scan result is a reviewable extraction, not a posted invoice.

## 4. Organization model and onboarding

### 4.1 Organization data is not a flat form

The business profile should resolve into an explicit graph:

- Business
- Offices / branches
- Warehouses and their owning office/location
- Employees (human resource records)
- User accounts (authentication identities)
- Organization titles and reporting relationships
- Responsibilities / duties
- Workspaces / operational contexts
- Membership and scope grants
- Assigned devices/assets where supported

Do not collapse an employee into a login account. Do not infer system permissions from a title such as «حسابدار» or «مدیر فروش». Keep these distinct:

1. **Position/title:** the human-readable job.
2. **Responsibilities:** the work a person is expected to perform.
3. **System role:** the permission template applied by an authorized administrator.
4. **Scope:** the offices, warehouses, records and workspaces the person may access.
5. **Reporting line:** the organizational relationship to a manager.

A person may hold several responsibilities and work in multiple offices/warehouses, but each scope link must be explicit and auditable.

### 4.2 Progressive onboarding

The first-run assistant should accept natural language, files and follow-up answers. It proposes a structured business profile, people, offices, warehouses, departments/workspaces and relationships. Each proposed field must retain source evidence and a confidence level. Ask only about missing or contradictory high-impact information.

Flow: describe → extract proposal → review graph → resolve ambiguities → choose business size/mode → confirm → save atomically → show a short setup summary. Existing users can reopen the same structure editor without creating duplicates.

Never create user accounts, permissions, payroll values, bank details or legal identities from a guess. Natural-language recognition must not silently activate a capability or a system role.

### 4.3 Business size and adaptive complexity

Use a business profile and capability flags to adjust presentation:

- Solo: one-person workflow, personal defaults, no empty team-management surfaces.
- Small team (e.g. 2–5 people): simple people list, a few responsibilities, minimal office/warehouse relationships.
- Growing team (e.g. 6–20): group by work area, role templates plus explicit scope, manager/reporting relationships, filtered tools.
- Larger organization: departments, multiple sites, approval chains, delegated administration, detailed audit and policy controls.

These are starting presentation bands, not fixed data-model limits. Allow exceptions and growth without data migration or a UI redesign. Preserve one consistent underlying model.

### 4.4 People, offices and warehouses editor

Replace the initial-only experience with dedicated, editable, accessible forms. Each entity has a clear overview, status, details, relationships and history.

People form: name, contact details, active/inactive status, title, responsibilities, manager, account-link state, workspace memberships, allowed office/warehouse scope and assigned assets. Sensitive HR fields stay behind server permissions and separate review.

Office form: name, type, location, activities, manager, operating hours/time zone, linked warehouses and staff.

Warehouse form: name, code, location, owning office, manager/responsible users, supported stock capabilities and status.

Save relationships explicitly; deleting or deactivating an entity must not orphan historical transactions. Use soft-deactivation and audit history where records have financial/operational references.

## 5. Workspace-aware UI

The active user, current workspace and current page jointly determine the available task tools and quick actions. A seller sees selling and customer follow-up tools; a buyer sees purchase requests, supplier documents and receiving; an accountant sees finance review and reconciliation; a warehouse operator sees stock movement, counts and receiving.

Use the existing `navigationRegistry`, WorkspaceContext and server effective permissions as the foundation. Add workspace-specific tool catalogs only where necessary. Keep one shared interaction language and avoid creating a separate product shell for every role.

Per-user preferences may store density, shortcuts, island presets and favorite tools. Business policy, role permissions and data scopes remain server-controlled. Empty/irrelevant tools should not appear just because a screen is technically reachable.

## 6. Operational page pattern

Create one reusable master-detail pattern and prove it on the sales invoice before applying it to purchases, quotations, expenses and other modules.

Invoice composition at desktop:

- Main column: customer, date, price policy, searchable item picker, editable line items, quantities, unit, discount/tax where authorized, notes and validation.
- Adjacent live preview: document appearance with the same deterministic totals as the domain service.
- Clear footer: draft state, validation issues, save draft, review and final authorized action.
- Mobile: a deliberate two-step or tabbed form/preview flow, never a compressed unreadable two-column layout.

Requirements:

- Product selection, pricing, tax and inventory availability come from authorized server/domain APIs.
- Totals use integer Rial in the domain. Display formatting must not introduce rounding drift.
- Show the financial and inventory effects before final confirmation when applicable.
- Keep validation local for speed, but repeat decisive validation on the server.
- Draft save is distinct from posting. No hidden auto-post or AI-triggered posting.
- Keep keyboard flow, sensible focus order, responsive preview and accessible validation messages.
- Use the same pattern for other modules only after the invoice pilot passes behavior, permission, accounting and inventory tests.

## 7. Historical data intake centre

Create one dedicated destination for importing old data and records, not a collection of unrelated modals. It should unify and build on existing import code.

Supported source families should be enabled only when a tested parser exists: Excel/CSV, PDF, images/scans, bank statements, invoices, customer/supplier lists, product catalogue, stock balances, and exports from other accounting systems.

Import workflow:

1. Select the data source and target business/workspace.
2. Upload and preserve an immutable source copy.
3. Detect sheets, tables, headers, formats and document types.
4. Map source columns to Beris fields; show and edit mappings.
5. Match existing people, parties, products and accounts; show possible duplicates instead of auto-merging.
6. Validate each row and expose confidence, warnings, errors and source location.
7. Run a dry-run and produce a difference/impact report.
8. Let the owner review exceptions and approve the batch.
9. Commit through existing atomic/idempotent domain services.
10. Keep row-level provenance, batch history, replay protection and a reconciliation report.

Do not let OCR/model output directly create posted financial or stock records. Low-confidence or contradictory rows remain in review. Re-running a batch must not duplicate entities or accounting effects.

## 8. Visual and accessibility standard

Follow the project's standing references: Apple HIG, Material Design, Nielsen Norman Group usability heuristics, Laws of UX, plus Fowler/Beck engineering principles. Apply the actual current page guidance, not merely a resemblance to a platform's visual style.

For Beris, apply Apple's Live Activities guidance as an in-app interaction model. This implementation is a web-app capsule; it is not native ActivityKit and must not be described as an operating-system Dynamic Island integration.

**Presentation contract**
- **Minimal:** on very narrow layouts or when the user minimizes the capsule, keep only a recognizable activity mark and attention count. Do not show a second composer or navigation rail.
- **Compact:** show one active activity, its short status, and only genuine progress. Tapping the activity opens its exact related record when available. The compact surface never contains text entry, voice capture, attachments, history or tool grids.
- **Expanded:** reveal a short source-safe description, progress details, at most one primary contextual action, and a small list of other relevant active activities. A separate disclosure control opens details; the main activity target remains a direct link.
- **Multiplicity:** keep one stable primary activity and expose at most two secondary activities in the expanded view; summarize any remaining count rather than cycling unpredictably. A stable activity ID receives updates instead of generating a new item per update.
- **Lifecycle:** only operations with a clear start and end belong in the capsule. Completed or dismissed work disappears immediately; ending the UI presentation never cancels a server operation. The personal timer is capped at eight hours and uses persisted timestamps as the source of truth. Its state is stored in browser local storage per business/user on this device; it is not yet synced across devices.
- **Actions:** offer one primary action in the expanded view. Timer controls are the deliberate exception: pause/resume plus an explicit end action. Every server operation rechecks effective permissions when invoked.
- **Privacy:** summary visibility must be explicit. Missing privacy classification is treated as private and displayed only as a generic activity kind. Never expose customer, supplier, payroll, balance or document details in the collapsed state. Events should carry business, user and workspace audience scope; office and warehouse scopes are enforced when supplied.
- **Update discipline:** no fake progress, no ambient listening, no permanent waveform or idle/online activity. Update visible state only when the underlying task changes. Do not use a completed operation as a lingering live activity or spam the person with repeated updates.
- **Motion and legibility:** animations explain a real transition, stay subtle and short, and respect reduced-motion and reduced-transparency preferences. Compact text must remain readable at phone widths, in RTL and LTR, with dark and light themes.

The bottom **BerisDock** is a separate component. It owns text, explicit voice input, one attachment entry point, history and permission-filtered tools. The user can open a personalizer from the dock's tools grid to hide activity categories or pin a current activity; these preferences are local to that business/user/browser profile and never alter authorization. The current calendar tool is a scoped briefing of assigned tasks and due dates, not yet a full month/week calendar UI. The dock may open a fast result panel or the full assistant, but it is never used as the live status capsule.

Accessibility gate: WCAG 2.2 AA for web content, with the project's existing stronger floor retained where it is stricter. Test keyboard focus, focus not obscured, target sizes, contrast, reduced motion/transparency, text scaling, RTL/LTR and screen-reader names. Use semantic buttons and dialogs, correct expanded/controls state, and predictable focus return.

Design tokens should govern surfaces, blur, elevation, radius, motion and spacing. Use opaque fallbacks for reduced transparency/weak devices. Avoid huge backdrop-filter regions, unbounded animation loops, and expensive whole-page re-renders. Measure interaction latency and bundle size.

## 9. Implementation sequence and commit boundaries

Each stage must be one or more independently reviewable commits on `feat/intelligent-workspace-v1`. After each commit, verify the branch head and report its SHA before starting the next stage.

| Stage | Scope | Exit criteria |
|---|---|---|
| 0 | Branch and baseline | New branch created from exact `full-project` SHA; completed. |
| 1 | This specification and implementation map | Documentation committed; existing components and contracts mapped. |
| 2 | Activity contract + pure reducer/selector tests | Typed lifecycle, stable IDs, business/user/workspace audience scope, priority, privacy and timestamp-based timer calculations covered; initial CI verified at the activity-model commit. |
| 3 | True capsule UI | Status capsule is mounted separately from the dock, uses compact/expanded layouts plus a minimal narrow-slot treatment, opens related records directly, filters by business/user/workspace, redacts unclassified details, supports a timestamp-based personal timer and saves per-user display presets. Multi-device timer sync is out of scope for this UI stage. |
| 4 | Separate dock | Dedicated `BerisDock` entry point, bottom placement, explicit voice, one attachment entry point, history, role-scoped tools, timer launch and personal calendar briefing are wired. Fast result overlay and full assistant handoff still need end-to-end verification. |
| 5 | Context routing | Tests prove page/workspace scoping, correct buyer/accountant/sales routing, ambiguity handling and no permission escalation. |
| 6 | Organization graph | Schema/API supports titles, responsibilities, accounts, memberships, reporting lines and scoped location relationships without breaking historic data. |
| 7 | Reopenable organization editor + adaptive onboarding | Reviewable proposals, confidence/source evidence and edit flows pass for solo/small/growing business profiles. |
| 8 | Workspace-specific tools | Role + workspace + scope intersection is reflected in actual actions and server authorization tests. |
| 9 | Invoice master-detail pilot | Responsive form/preview, deterministic totals, draft/final separation and accounting/stock invariants pass. |
| 10 | Historical data intake centre | Unified import UX with staged batches, confidence/provenance, dry-run, approval and idempotent commit. |
| 11 | Full regression and release review | Typecheck, full test suite, production build, browser flows, responsive/a11y/performance checks and PR review pass. |

Do not compress stages 2–10 into one giant commit. If a stage fails its tests, fix it and create a follow-up commit on the same branch before proceeding.

## 10. Test matrix

Minimum automated and browser coverage:

- Activity lifecycle: start, update, pause, complete, fail, dismiss; multiple activities; priority; stale events; timer resume after reload.
- Capsule: compact/expanded, deep link, action visibility, private-data redaction, touch, keyboard, reduced motion and reduced transparency.
- Dock: send text, cancel/retry upload, explicit voice start/stop, image/PDF attachment, history, quick tool visibility, fast overlay and full conversation continuity.
- Context: buyer vs accountant vs seller; office/warehouse scope; ambiguous intent; explicit override; classifier low confidence; stale or unauthorized record ID.
- Organization: solo, 3-person team, 20-person team, multi-office, multi-warehouse, one person in several locations, deactivation and historical references.
- Invoice: item lookup, line editing, preview parity, validation, draft reopen, duplicate submit, unauthorized final action and stock/accounting reconciliation.
- Import: header mapping, Persian digits/dates, duplicates, row-level failures, confidence review, dry-run diffs, retry and batch replay.
- Viewports: phone 360/390/430, tablet 768/1024, desktop 1280, ultrawide 1600+; light/dark; RTL/LTR.
- Performance: no expensive periodic refresh when state is unchanged; no fake progress; no unbounded polling; lazy-load secondary tools; measure time-to-first-useful-result.

Before test runs, use an isolated temporary database via `BERIS_DB_PATH`. Never let tests mutate tracked demo data or a user's business database.

## 11. Security and release blockers

The latest handoff describes tracked database, backup and secret-like files in repository history. Treat repository history as potentially exposed until reviewed. Do not rewrite history, delete a database or rotate a live secret blindly: coordinate with the repository owner/developer, determine which secrets are active, rotate and invalidate affected sessions, and preserve a verified backup first. Remove sensitive artifacts from current tracking and coordinate any history rewrite with every collaborator.

Do not distribute a test executable containing business data. Production hosting, licensing, signing, remote AI and multi-tenant SaaS are separate release decisions; this initiative must not silently hard-code a desktop-only architecture or claim production readiness.

## 12. Reference sources

- Apple Human Interface Guidelines, Live Activities: https://developer.apple.com/design/human-interface-guidelines/live-activities
- W3C, Web Content Accessibility Guidelines (WCAG) 2.2: https://www.w3.org/TR/WCAG22/
- W3C WAI-ARIA Authoring Practices, Combobox: https://www.w3.org/WAI/ARIA/apg/patterns/combobox/
- W3C WAI-ARIA Authoring Practices, Disclosure: https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/
- Existing Beris authority and design notes: `CLAUDE.md`, `docs/design-tokens.md`, `docs/assistant-memory/2026-12-30-second-machine/design-and-engineering-authorities.md`.
