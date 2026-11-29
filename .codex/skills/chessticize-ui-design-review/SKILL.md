---
name: chessticize-ui-design-review
description: Automatically capture, pixel-inspect, and iterate on any Chessticize user-visible UI addition, layout change, visual polish, onboarding guide, marketing/web UI change, or on-demand full-app responsive layout audit (`--tier audit`) BEFORE handing off to the user or merging. Runs a fast multi-viewport Interaction Lab + dark/large-text/locale pass, escalates to targeted native Simulator capture whenever native-only boundaries change, enforces Chessticize's concrete visual and taste contracts distilled from historical review rounds, and loops author fixes until the independent visual review passes. Skip for pure core, storage, CLI, or documentation changes with zero user-visible UI delta.
---

# Chessticize Automated UI Design Review

Catch alignment drift, responsive breakage, clipping, visual clutter, native rendering defects, and copy/chrome regressions **before** the user ever opens a build or preview. Do not treat green unit tests, passing Storybook smoke, or DOM assertions as visual proof: open and inspect actual rendered pixels across the affected viewports, themes, text scales, and locales, fix every real defect, and recapture until the gate passes.

## When To Run And When To Skip

Run automatically before user handoff or PR merge whenever a change touches:

- Any screen, card, list row, modal, sheet, tab/navigation chrome, onboarding/contextual guide, chart/eval bar, or chessboard presentation in `apps/mobile/src/`.
- Responsive layout, Safe Area, typography scale, color/theme tokens, icons, animations, or Interaction Lab stories.
- Localized UI copy where string expansion can change wrapping, truncation, or button layout.
- Chessticize landing page (`site/`) or store/marketing screenshot compositions (apply the Marketing / Web slice below).

**Skip** for pure `packages/core`, `packages/storage`, CLI, build-script, or documentation changes with no user-visible UI delta.

This skill complements rather than replaces:

- [UI flow design](../../../docs/agents/ui-flow-design.md) for incremental integration and PR/Storybook handoff scope.
- [UI calibration](../chessticize-mobile-ui-calibration/SKILL.md) for full 26-shot Release iPad calibration baselines.
- [Review interaction flows](../review-interaction-flows/SKILL.md) for multi-step state-machine / lifecycle walkthroughs.
- [Write user-first copy](../write-user-first-copy/SKILL.md) for rewriting technical or ambiguous copy.

## Workflow Overview

```text
1. Select bounded review matrix (stories/screens + viewports + themes + text/locale + native trigger)
2. Capture fresh pixels (Lab first; native Simulator when native boundaries changed)
3. Run independent pixel-first critique against Chessticize Design Rules & Historical Pitfalls
4. Repair Blocker / High / low-cost Medium defects + add lowest-layer regression test
5. Recapture failed + directly adjacent viewports (verify iPad/Duo fix did not regress iPhone)
6. Repeat (up to 3 rounds) until PASS, then hand off concise evidence
```

## 1. Select A Bounded Review Matrix

Scope captures to affected screens/states plus directly adjacent layouts. Never run an unrequested 696-capture full-catalog pass for a single-screen edit, and never skip wide/narrow extremes because "iPhone portrait looked fine." For explicit milestone or pre-release **full-app responsive layout audits**, use `--tier audit` and follow [full-app-layout-audit.md](./references/full-app-layout-audit.md).

### Standard Viewport Matrix (Interaction Lab)

All preset keys live in `apps/mobile-lab/src/labDeviceFrame.ts`. Pick the relevant tier:

| Change scope | Required Lab viewports | Themes / Scales / Locales |
| --- | --- | --- |
| Ordinary component or single-screen layout | `phonePortrait`, `compactPhone`, `ipad11Landscape`, `duoInnerLandscape` | `light` + `dark` (`--audit`); `textSize:largest` when text/buttons/modals change |
| Responsive grid, new screen, or shared chrome (`--tier full`) | `phonePortrait`, `compactPhone`, `phoneLandscape`, `ipad11Portrait`, `ipad11Landscape`, `ipad13Portrait`, `ipad13Landscape`, `duoOuter`, `duoInnerPortrait`, `duoInnerLandscape`, `splitViewThird`, `stageManagerShort`, `androidPhonePortrait`, `androidTabletPortrait`, `androidTabletLandscape` | `light` + `dark` (`--audit`) + `textSize:largest` (`phonePortrait`, `compactPhone`) |
| Full-App Layout Audit (`--tier audit`, on-demand milestone sweep) | Curated 18 primary screens across 13 poses (`phonePortrait`, `compactPhone`, `phoneLandscape`, `ipad13Portrait`, `ipad13Landscape`, `duoOuter`, `duoInnerPortrait`, `duoInnerLandscape`, `splitViewThird`, `stageManagerShort`, `androidPhonePortrait`, `androidTabletPortrait`, `androidTabletLandscape`) | All 13 poses in `light` + `phonePortrait`/`ipad13Landscape` in `dark` (`--audit`) + `phonePortrait` AX5. Follow [full-app-layout-audit.md](./references/full-app-layout-audit.md) |
| Copy or localization edit (`--tier copy`) | `phonePortrait`, `compactPhone`, `ipad11Landscape` | Affected locales (prioritize expansion-heavy `de`, `fr`, `es`, `pt-BR` and CJK wrapping in `ja`, `zh-Hans`, `ko` per [Localization](../../../docs/LOCALIZATION.md)) |
| Pure refactor (zero intended visual change) | Default visual-regression set against `origin/main` baseline | Must prove 0 unintended pixel diff via `pnpm mobile:lab:visual` |

### States To Include

Do not inspect only the happy-path populated screen. Include every changed or newly introduced state:

- Default, selected, disabled, loading, empty, and sparse-data states (e.g., imported PGN with missing opponent/opening metadata, zero due reviews, 0 games).
- Before-and-after state transitions that historically cause layout jumps: active timer vs solved/failed state, previous-puzzle Unclear/Slow/Timed-out notice appearing, collapsible filters expanded vs collapsed, modal/dialog open (top and bottom of scroll).
- First-use and contextual guides in both portrait and landscape, plus upgrade visibility for returning users when onboarding changes.

### When Native Simulator Capture Is Mandatory

Storybook Lab renders React Native Web with `BoardPlaceholder`, web font metrics, and simulated safe areas. **Lab alone cannot certify** native-only surfaces. Capture real native Simulator screenshots (`iPhone` + `iPad` / `iPhone Duo` as affected) whenever the change touches:

- Chessboard rendering, coordinates, arrows, square highlights, or piece sets (Lab's placeholder hid doubled coordinates in PR #805 and piece-occluding highlights in PR #663).
- Native tab bar, iOS Liquid Glass floating top/bottom bar, scroll-under-bar insets, or Android system bars.
- Safe Area / landscape inset handling or iPhone Duo `84 pt` hardware column geometry.
- New top-level screens, full-screen modals, bottom sheets, drag-and-drop gestures, or Android scroll-lock around the board.
- Dynamic Type / AX-max native modal scrolling or keyboard interactions.

Follow the repository's Simulator concurrency and cleanup rules in `AGENTS.md`: check machine-wide booted count first, shut down by exact UDID after capture, and delete temporary simulators created for the review. Never run Detox on a simulator holding manual-test data.

## 2. Capture Fresh Pixels

### One-Command Multi-Viewport Capture + Contrast Audit (Recommended)

Use the dedicated review runner (built on `apps/mobile-lab/scripts/labBrowser.ts` and `lab-audit-page.js`):

```sh
# Standard tier: phonePortrait, compactPhone, ipad11Landscape, duoInnerLandscape (light + dark + AX5 + WCAG/dark audit)
pnpm mobile:ui:review --only "<story-id-substring>"

# Full responsive tier (new screens, shared chrome, grid/layout changes): 15 viewports incl. phoneLandscape, iPad 11/13, Duo, Split View, Stage Manager, Android phone/tablet
pnpm mobile:ui:review --tier full --only "<story-id-substring>"

# Full-App Layout Audit (pre-release, new device form factor, or shared layout/theme refactor): curated 18 primary screens x 13 device poses + dark/AX5 anchors
pnpm mobile:ui:review --tier audit

# Localization / copy expansion tier (en, de, ja, zh-Hans across phone, compact, iPad landscape)
pnpm mobile:ui:review --tier copy --only "<story-id-substring>"
```

It writes retina PNGs and a `manifest.json` under ignored `scratch/ui-review/<tier>-<timestamp>/`, flags runtime/console errors and dark-mode WCAG AA / pure-white surface findings (exiting non-zero on capture or runtime errors). Pass `--skip-build` to reuse an existing `apps/mobile-lab/storybook-static` build during fast repair rounds.

For zero-visual-change refactors against `origin/main`, use `pnpm mobile:lab:visual` as documented in [apps/mobile-lab/README.md](../../../apps/mobile-lab/README.md):

```sh
pnpm mobile:lab:validate
pnpm mobile:lab:visual baseline --ref origin/main --only "<story-id-substring>" --themes light,dark --audit
pnpm mobile:lab:visual compare --skip-build --only "<story-id-substring>" --themes light,dark --audit
```

Notes:

- Store captures and before/after comparisons under ignored `scratch/ui-review/` (never commit raw screenshots or scratch files).
- For targeted native Simulator captures, build Release when judging production chrome (Debug exposes developer-only controls) and capture with `xcrun simctl io <exact-UDID> screenshot <path>`. Record exact commit SHA, dirty state, device name, orientation, and capture layer (`Lab` vs `Native Simulator`).

## 3. Run Independent Pixel-First Critique

### Prefer An Independent Reviewer

When agent delegation tools are available (e.g., subagent or Paseo agent), hand the **raw requirements + screenshot paths + source commit/diff** to a separate image-capable reviewer that did **not** author the UI changes. Do **not** pass the author's "looks good" summary or pass verdict in the brief.

- The reviewer must open and inspect every captured PNG at readable resolution (close-inspect small text, icons, borders, coordinates, and edges).
- If no separate image-capable reviewer is available in the current environment, perform the same pixel-first inspection yourself with an adversarial mindset and explicitly label the report `Self-reviewed (no independent reviewer available)` — never disguise self-review as independent review.

### Non-Negotiable Chessticize Design Rules (Inspect Every Screenshot)

Read [historical-pitfalls.md](./references/historical-pitfalls.md) for real examples and root causes behind each rule. Check every applicable item below on the actual pixels:

1. **Multi-Viewport & Column Integrity**
   - No orphaned full-width cards or rows left dangling outside a wide-screen two-column grid (e.g., iPad / Duo landscape).
   - Long narrow lists and forms must not stretch awkwardly edge-to-edge on tablets: split into balanced **independent vertical columns** (never `flexWrap` pairs that leave huge vertical voids beneath shorter cards) or apply bounded max widths (`560 pt` results, `760 pt` forms) while keeping mobile single-column DOM order intact.
   - Regular-width portrait tablets (`ipad13Portrait`, `ipad11Portrait`, `androidTabletPortrait`) must scale portrait chessboards up cleanly (`680–720 pt`, height-clamped) and center portrait cards (`760 pt` max) rather than stranding a tiny `480 pt` phone board in empty space.
   - New session/board screens must match Puzzle session's landscape two-pane geometry: board + side rail vertically centered together, balanced board-to-rail proportion, no giant dead gap between board and rail, and no cramped board next to an oversized rail.
   - Check wide-short (`stageManagerShort`, `phoneLandscape`) and narrow (`compactPhone`, `splitViewThird`, `duoOuter`) windows for collapsed columns or clipped panels.

2. **Safe Area, Chrome & Floating Bar Clearance**
   - Titles, controls, and bottom CTAs must clear top safe areas, iOS Liquid Glass floating bars, Android system bars, and iPhone Duo's `84 pt` hardware column.
   - Lab story wrappers must apply real `useSafeAreaInsets()`, `height: viewport.height`, and the grouped `surfaceRaised` canvas so Lab captures cannot produce false greens that hide safe-area or Duo rail collisions.
   - Top-level iPad tab screens must keep the floating Liquid Glass bar visible and let scrollable content pass edge-to-edge underneath it (no pinned dead header strip).
   - Drilled-in detail screens show their own top bar without the tab's large title and keep the tab bar; focused full-screen sessions and results hide the tab bar.
   - Modals/sheets must keep close/cancel and primary buttons reachable on short landscape and AX-max viewports (scroll padding on `contentContainerStyle`, never clipped flush to the card edge).

3. **Alignment, Surface Hierarchy, Dividers & Visual Rhythm**
   - Grouped screens keep `theme.colors.surfaceRaised` on the root canvas and `theme.colors.surface` on cards/controls so elevation hierarchy holds cleanly against the safe-area shell in both Light and Dark themes.
   - Leading icon tiles, puzzle status icons, and W/L/D result badges are **vertically centered** inside their rows across Practice Home, History, Review, Games Hub, and Settings.
   - Trailing badges, chevrons, ratings, and right-column controls share a clean vertical anchor regardless of whether an optional action button or selection state appears in sibling rows.
   - Selection uses an `accentSoft` background tint — **never** an injected checkmark that shifts ratings or labels out of alignment.
   - Hairline row separators run **full bleed** under the leading icon (do not leave a broken gap under the icon).
   - Cards/panels fill their intended column width cleanly (including single stretched buttons inside `flexDirection: "row"` bars wrapped in `flex: 1`); centered summary metrics (such as Practice Home Progress) remain symmetrically centered unless the spec explicitly changes them.

4. **Clipping, Truncation, Wrapping & Localization / AX-Max Overflow**
   - Zero clipped digits, chart/EvalBar scores, badges, flex-row stepper buttons (`TextInput` needs `flexBasis: 0, flexGrow: 1, flexShrink: 1, minWidth: 0` + `overflow: "hidden"` container + `flexShrink: 0` buttons), or abruptly cut-off headers at left/right edges.
   - Multi-tag and time-filter rows scroll horizontally instead of wrapping into uneven multi-line cards; sibling cards in a list maintain uniform height.
   - Dense action buttons or pills that do not fit on one line stack or wrap cleanly into two intentional lines instead of cramping or truncating mid-word.
   - At `textSize:largest` (AX5), type hierarchy still holds (`body <= headline <= title <= large title`), rows stack label-over-control cleanly, two-button rows stack full width, and touch targets remain at least `44 x 44 pt` via shared `ui/Button`.
   - Under `de`, `fr`, `es`, `pt-BR`, `ja`, `zh-Hans`, `ko`, verify no mid-character clipping, button overflow, or overlapping columns.

5. **Subtract Clutter & Eliminate Duplicate Information**
   - No unnecessary secondary descriptions, eyebrows, or redundant labels when layout already communicates structure.
   - No duplicate encoding of the same state (e.g., colored stripe + W/L/D badge, left check/cross icon + right "Correct/Wrong" text, standalone refresh row when header icon suffices, main-screen "Up to date" / sync summary pills, or redundant "rating" / "due today" / "Moves" chrome in active sessions).
   - Ambiguous numeric columns must have clear headers or self-evident labels; destructive/filter resets must name their exact scope (`Reset filters`, never bare `Reset`).

6. **Layout Stability & Temporal Continuity**
   - The chessboard must **never jump vertically or horizontally** when instructions wrap/unwrap, timers hide on solve, or Unclear/Slow/Timed-out banners appear. Reserve fixed height or place transient feedback below the board / in an anchored rail slot.
   - Landscape side-rail headers must remain anchored when a previous-puzzle notice appears.
   - Overlays, tooltips, and dialogs (e.g., Abandon confirmation, chart scrubbers) must not collide with underlying active controls or obscure the value the user is reading.
   - Render order must be atomic: never flash arrows before the board renders or flash a stale rating from a previous run.

7. **Chessboard, Icons, Color Semantics & Onboarding Guides**
   - On native captures, zoom in on board edges and pieces: verify single crisp file/rank coordinates (no doubled `88`/`aa` overlays), square highlights beneath pieces, clean arrows, and legible contrast in both Light and Dark themes.
   - Icons share one cohesive symbol family and stroke weight (use vector symbols, never ad-hoc Unicode text glyphs).
   - Color semantics hold: yellow/amber is reserved for timing warnings and mistakes; product blue marks positive highlights (such as `NEW BEST`); dark mode has zero pure-white leftover surfaces and passes WCAG AA (`--audit`).
   - Onboarding/contextual guide callouts must match real in-session card geometry, never obscure key pieces or targets, keep arrows cleanly separated from both the callout text and target element (with breathing room in landscape), and keep Exit/Close always usable.

8. **Marketing, Store Assets & Website (When In Scope)**
   - Device frames must match real hardware proportions, continuous corner radii, and authentic bezels (iPhone Dynamic Island, real Duo folded + unfolded pairs, clean Android bezel — never elongated or iPad-like frames).
   - No stale frames from older UI versions, no stretched aspect ratios, no empty/default `600`-rating placeholder screenshots, and concise scannable landing copy matching the product hierarchy.

## 4. Finding Format And Repair Loop

Report every finding with concrete evidence (separate real defects from optional taste ideas):

```text
ID | Severity (Blocker / High / Medium / Low) | Surface (Lab / Native Sim)
Viewport / Theme / TextScale / Locale | Screenshot path
Rule violated | Expected vs Observed (pixels) | Likely component/style cause
```

### Pass / Fail Gate

- **PASS**: Every in-scope matrix row is captured and pixel-inspected, `--audit` reports zero contrast/dark-surface regressions, and **zero Blocker or High** defects remain (plus quick, obvious Medium alignment/spacing fixes are resolved rather than deferred).
- **FAIL**: Any unresolved Blocker or High defect, or an uninspected required row without an explicit tool/device limitation.

### Author Repair Loop

1. Fix all **Blocker** and **High** findings (and quick **Medium** polish where the fix is clean and low-risk) in the shared production components — never add Storybook-only workarounds.
2. Add or tighten the lowest-layer regression test (component/layout/style/i18n test) whenever the defect can be locked down programmatically.
3. Run focused tests (`pnpm mobile:test`, `pnpm mobile:typecheck`, `pnpm check:localizations` when copy changed, and `pnpm mobile:lab:validate`).
4. Recapture **every failed state/viewport PLUS adjacent viewports** (especially confirming that tablet/Duo fixes did not regress `phonePortrait` or `compactPhone`). Never reuse an old screenshot to certify a repaired commit.
5. Repeat up to **3 rounds**. If a defect still fails or hits a real environment/device limitation after 3 rounds, stop and report the exact blocker, evidence paths, and what remains unverified.

## 5. Handoff To The User

Only present the UI change for user review once the automated loop returns **PASS** (or hits an explicit documented blocker). Record the durable checkpoint in the PR body (required by the PR template and `PreToolUse` hook):

```text
UI-Design-Review: pass
UI-Review-Coverage: <tier/viewports, light+dark, AX5/locales, Lab and/or Native Simulator>
```

Keep the conversation handoff concise:

- **Verdict**: `PASS` (or `BLOCKED` / `PARTIAL` with exact unverified native or physical-device boundaries).
- **Coverage**: Viewports, themes, text scales, locales, and capture layers (`Lab` / `Native Simulator`) inspected, plus source commit SHA.
- **Self-caught & Fixed**: Brief bullet list of UI defects caught and repaired during the automated review rounds (with round count).
- **Evidence**: Key before/after comparison paths (or branch Storybook Vercel URL when requested) — never commit `scratch/` images to Git.
- **Open Decisions**: Only real product/copy decisions that require the owner's call.
