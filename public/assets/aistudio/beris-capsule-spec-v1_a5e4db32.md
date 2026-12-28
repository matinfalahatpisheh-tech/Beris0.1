# Beris — Live Capsule: Design & Build Spec v1 (for Google AI Studio)

Companion to `google-ai-studio-brief-v8-complete.md`. Reference prototype: `beris-capsule.html` (interactive, simulated data). Where this spec and the prototype disagree, the spec wins. UI strings are Persian (RTL); code and identifiers are English.

## 1. What it is
The capsule is the **single entry point and the live status surface of the whole AI system**. Everything the assistant does starts there and returns there: voice, camera, text, results, alerts, background work. One persistent shape at the bottom of the screen that **morphs** between states (it does not open separate windows).

Design intent: the softness, physical feel and clarity of Apple's Dynamic Island and macOS dock, as an **original design**. Do not copy Apple's artwork, icons, wordmarks, or any brand asset. "Apple-level" is achieved through physics, timing, consistency and device testing, not imitation.

Principles:
1. One shape, many states. Always anchored bottom-center; it grows upward.
2. Quiet by default. Idle shows only five inputs and no numbers.
3. Content follows the container: geometry animates first, content cross-fades in slightly after.
4. It never commits money. Results are **drafts**; confirm is one tap; undo is always visible after commit (draft → confirm → undo).
5. Every number shown has a «منبع» affordance; numbers come from the deterministic engine, never from the model.
6. Honest: confidence is shown; when unsure, ask **one short question**.
7. No fake urgency: no sound by default, calm pulse, one alert at a time.

## 2. States and geometry (mobile, width × height, corner radius)
| State | Size | Content |
|---|---|---|
| idle | 252×56, r28 | mic · cheque photo · **orb (command)** · invoice photo · type |
| listening | 336×84, r34 | live waveform, live transcript, stop |
| typing | 348×172, r32 | input + send, 3 context chips |
| working | 300×64, r32 | progress ring + one-line step + cancel |
| draft (result) | 348×296, r30 | tag, confidence, title, ≤3 rows, total + «منبع», soft warning/question line, primary + secondary actions |
| answer | 348×284, r30 | short headline, ≤3 sourced items, «open full page» |
| confirmed | 236×56, r28 | check, «ثبت شد», **«برگردان»** with a 6 s countdown line |
| alert | 316×64, r32 | pulse dot, one topic + one amount, «ببین» |
| bubble (split) | 56×56 circle beside idle/confirmed | background task ring → check → disappears |

Clamp width to `viewport − 24 px`. Desktop idle: 300×60 with icon magnification (Gaussian, σ≈58 px, peak ×1.38). Height values are targets; derive from content with a measured minimum.

## 3. Motion (feel)
- **Spring physics** on width, height and radius. Prototype values: stiffness 320 (width/radius), 250 (height); damping ratio default **0.7** (≈1–4 % overshoot), user-tunable 0.5–1.0 in the prototype only. In production use the repo's `motion` library: `transition={{type:'spring', stiffness:320, damping:25}}` and `layout`/shared-layout animation for the container; keep one spring config in one token file.
- **Content morph:** outgoing view: 140 ms fade + blur 7 px + scale 0.95. Incoming view: starts 70 ms after geometry begins; 340 ms, `cubic-bezier(.2,.8,.2,1)`, scale .95→1, blur→0. Views are laid out at their **final** size and centered so text never reflows during the resize.
- Orb breathes slowly (4.6 s). Waveform bars are CSS-driven (cheap). Alert pulse 1.8 s.
- **Split bubble:** a background task appears as a separate 56 px bubble next to the capsule (spring width 0→56). It appears only when the capsule is small (idle/confirmed). When a large state opens, the bubble collapses; the task keeps running; the bubble returns when the capsule is small again.
- `prefers-reduced-motion` (and an in-app toggle): no spring, no blur; 10 ms cross-fade only.
- **Performance rules:** animate the capsule only (small, absolutely positioned, isolated); everything else uses `transform`/`opacity`; never blur large areas; provide a **no-blur mode** (solid background) auto-enabled on weak devices/low-power/`prefers-reduced-transparency`; page content must never shift when the capsule changes (it overlays). Target 60 fps on a mid-range phone; report measured frame times, don't assume.

## 4. Visual language
- Dark glass capsule in both themes (light theme: near-black translucent; dark theme: lighter graphite so it separates from the screen). `backdrop-filter: blur(26px) saturate(1.7)`, 1 px inner highlight, soft long shadow.
- Accent turquoise `#34C4B3` on the capsule (brand `#0E8A7D` elsewhere), amber `#E4B24C` for attention/warnings. Font: Vazirmatn. Persian digits.
- Haptics (where supported): light tap on state change, success on confirm. No sounds by default.

## 5. Interaction rules
- Tap orb or pencil → typing. Mic → listening → (auto) working → draft. Camera → working → draft. Cheque icon → working → draft (with a question if a field is low-confidence). Esc → idle.
- **Priority & stacking:** events have `background | normal | attention`. At most one `attention` shown at a time; others queue. Max two concurrent background tasks (one bubble + current state). Quiet hours supported. Never interrupt typing/listening with an alert; queue it.
- **Drafts:** primary = confirm; secondary = edit; «منبع» toggles the formula/source line; low-confidence fields become a one-line question with «بله/اصلاح».
- Undo: after confirm show «برگردان» for 6 s in the capsule; afterwards undo remains available from the activity list (24 h; permanent via reversing entry, never deletion).
- Desktop: same capsule centered at the bottom; optional macOS-style magnification on the idle icons.

## 6. Accessibility
Region `role="region"` with an `aria-live="polite"` status that announces every state change in plain Persian; all controls are real buttons with Persian `aria-label`; visible focus ring; min target 40 px in idle (56 px for primary actions); text ≥ 13 px inside the capsule, key numbers ≥ 20 px; contrast AA+; voice-only path (listen → spoken confirmation → confirm by voice); respect OS text size.

## 7. Integration contract (wire to Beris AI Core)
```ts
type CapsuleState = 'idle'|'listening'|'typing'|'working'|'draft'|'answer'|'confirmed'|'alert';
interface CapsuleEvent {
  id: string;
  kind: 'command'|'document'|'cheque'|'stock'|'reminder'|'approval'|'sync'|'system';
  priority: 'background'|'normal'|'attention';
  title: string; subtitle?: string;
  progress?: number;            // 0..1, from the real job, never faked
  confidence?: number;          // per-draft, from extraction
  draft?: { ref: string; fields: Array<{label:string; value:string; confidence?:number; sourceId?:string}>; total?: {amountRial:number; sourceId:string} };
  question?: { text: string; options: string[] };
  actions: Array<{ id: string; label: string; intent: 'primary'|'secondary'; permission?: string }>;
  expiresMs?: number;
}
```
Rules: amounts are **integer Rial from the engine**, displayed in Toman; every action checks permissions server-side; the capsule only *renders* events and *sends intents*; progress must reflect real jobs. Replace all simulated flows in the prototype with real events from the orchestrator.

## 8. Capability roadmap (build in this order, one at a time)
1. **Core states** (this spec) with simulated→real events: listen, type, work, draft, answer, confirm/undo, alert, bubble.
2. **Photo-first inputs** with real OCR confidence and the low-confidence question pattern.
3. **Context-aware idle:** the orb's suggestion and the two side icons adapt to the current page/time (e.g. warehouse → scan; end of day → close-day).
4. **Approvals peek:** «۳ مورد منتظر تأیید» → swipe through draft cards inside the capsule (maker–checker respected).
5. **Live activities:** bulk OCR (e.g. 50 documents), stock count, bank reconciliation, export, sync — all as bubbles/progress with cancel.
6. **Explain mode** («این چیست؟»): tap any number/element → one-sentence plain explanation + source.
7. **Rule compiler:** speak/type a rule → structured policy preview + test on history → confirm.
8. **Hands-free mode:** conversation with spoken answers for low-vision/older users.
9. **Offline/sync status:** «آفلاین · ۳ کار در صف» and sync progress.
10. **Helper link:** a trusted person's draft appears as a capsule notification for the owner to approve.
11. **Day loop:** morning ritual and close-day steps rendered through the capsule, with the day seal.
12. **Quick money-in matching:** «۵ میلیون از رضایی دریافت شد» → matched to open debts as a draft.
13. **Share:** send a draft invoice/reminder via SMS/Bale/Eitaa (drafts only).
14. **Inline search:** type a name → balance and last interaction inline.

## 9. Acceptance criteria
- All eight states + bubble implemented with the spring/morph rules above; reduced-motion and no-blur modes work.
- Keyboard-only and screen-reader walkthrough passes; Persian announcements for every state.
- No layout shift on the page; no horizontal scroll at 360 px; works at 1280 px with magnification.
- A frame-time report on a mid-range phone profile and a normal laptop; if 60 fps isn't met, say so and propose a cheaper variant.
- No money-affecting action without confirm; undo works; every shown number has a source.
- Unit tests for the state machine (including priority/stacking), the event contract and permission checks; existing tests still pass.
- Report what you could **not** verify (real devices, real voice, real camera, real Gemini).

## 10. Do not
Copy Apple branding or assets; show fake progress; play sounds by default; auto-commit; hide the undo; animate blur across the screen; add decorative motion that doesn't carry meaning.
