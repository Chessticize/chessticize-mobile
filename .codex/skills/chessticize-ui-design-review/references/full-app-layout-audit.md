# Full-App Responsive Layout Audit Playbook

Use this mode of `$chessticize-ui-design-review` for **periodic or milestone cross-screen layout sweeps** — not for routine single-screen PRs.

## When To Run A Full-App Layout Audit

Run `--tier audit` when:

- Preparing a major/minor release (e.g., 2.0, 2.1) after many UI increments landed independently.
- Adding or calibrating a new device family or window class (e.g., iPhone Duo, Android Tablet, Stage Manager, Foldables).
- Refactoring shared layout primitives (`adaptivePracticeLayout`, `Theme`, `Section`/`ListRow`, `Button`, safe-area wrappers, or navigation chrome).
- The user explicitly asks for a full-app layout audit across iPhone, iPad, Duo, and Android.

## 1. Capture The Curated Matrix

Run one command from the repository root:

```sh
pnpm mobile:ui:review --tier audit
```

What it captures automatically:

- **18 curated primary screens** (`AUDIT_PRIMARY_STORY_IDS` in `apps/mobile-lab/src/uiDesignReviewPlan.ts`) covering all 5 tabs (`Practice`, `Review`, `History`, `Games`, `Settings`), active board sessions (`Sprint`, `Arrow Duel`, `Review Session`, `Attempt Detail`, `Game Review`), `Survival Hub`, `Run Editor`, `Sprint Result`, `Import Modal`, `Board Appearance`, `First-Sprint Guide`, and `Welcome Onboarding`.
- **13 device poses** in Light mode: `phonePortrait`, `compactPhone`, `phoneLandscape`, `ipad13Portrait`, `ipad13Landscape`, `duoOuter`, `duoInnerPortrait`, `duoInnerLandscape`, `splitViewThird`, `stageManagerShort`, `androidPhonePortrait`, `androidTabletPortrait`, `androidTabletLandscape`.
- **Dark-mode + WCAG/surface anchors** (`phonePortrait--dark`, `ipad13Landscape--dark`) and **AX5 large text** (`phonePortrait--ax5`) on every primary screen.
- Pass `--themes light,dark` if the audit specifically targets dark-theme parity across every pose, or `--only "<story>"` to re-verify repaired screens quickly with `--skip-build`.

### Check For Uncataloged Primary Screens

Before starting inspection, compare `AUDIT_PRIMARY_STORY_IDS` against newly shipped top-level screens or modes (for example, standalone screens like `Play with Maia` if not yet added as a dedicated story). If a primary user-facing screen is missing from `AUDIT_PRIMARY_STORY_IDS`, either:

1. Add/update its Lab story (with faithful `useSafeAreaInsets()`, `height: viewport.height`, and `surfaceRaised` canvas) and register it in `AUDIT_PRIMARY_STORY_IDS`, **or**
2. Explicitly inspect it via `system--full-app-free-roam` / targeted native Simulator capture and record it in the coverage report.

## 2. Inspect In Parallel Screen Batches (Never Flood One Turn)

Do **not** open 250+ PNGs in a single monolithic context. Partition the audit into **4–5 cohesive screen batches** (3–5 stories per batch) and inspect each batch independently (ideally using parallel image-capable reviewers that did not author the screens):

1. **Practice & Results**: `practice--home`, `practice--personal-best-hub`, `practice--built-in-run-editor`, `practice--first-sprint-guide`, `sprint-result-redesign--passed`
2. **Active Board Sessions**: `practice--active-session`, `practice--arrow-duel-prompt`, `review--review-session`, `game-review--key-moment-arrow-duel`
3. **Review & History**: `review--due-queue`, `history--populated-history`, `history--tactical-progress`, `history--attempt-detail`
4. **Games & Modals**: `games--populated`, `games--import-modal`, `release-notes--welcome-onboarding-overview`
5. **Settings**: `settings--ios-sync`, `settings--board-appearance`

For each screen, scan **across poses side-by-side** (compact phone -> phone landscape -> Duo outer/inner -> iPad 13" portrait/landscape -> Android tablet portrait/landscape -> Split View / Stage Manager -> dark anchors -> AX5) so asymmetric regressions stand out immediately.

## 3. Hunt For Systemic Cross-Screen Patterns First

Beyond single-screen defects in `SKILL.md` and `historical-pitfalls.md`, a full-app audit specifically catches **cross-screen inconsistencies**:

- **Column & void patterns**: Any `flexWrap` two-column card grid leaving vertical dead space beneath short cards (replace with independent vertical columns while preserving compact/AX5 single-column DOM order).
- **Tablet portrait board scale**: Every board-bearing screen (`Sprint`, `Review`, `Maia`, `Game Review`, `Attempt Detail`) should scale cleanly on `ipad13Portrait` and `androidTabletPortrait` (`680–720 pt`, height-clamped) instead of staying stuck at the `480 pt` phone cap.
- **Grouped canvas consistency**: Every grouped screen uses `surfaceRaised` on the root canvas and `surface` on cards/controls, with seamless safe-area shell edges.
- **Flex-row overflow & single-item stretch**: Steppers/inputs with sibling buttons (`flexBasis: 0, flexGrow: 1, flexShrink: 1, minWidth: 0` + `overflow: "hidden"` + `flexShrink: 0`) and single-button action rows (`flex: 1` wrapper).
- **Lab story wrapper fidelity**: Verify no story hides safe-area or Duo `84 pt` hardware-column collisions by omitting `useSafeAreaInsets()` or full viewport height.

## 4. Repair, Lock Down, And Verify Zero Regressions

1. Group fixes by shared root cause (shared layout helper vs screen-specific style fix vs Lab wrapper fidelity fix).
2. Add focused component/layout regression tests for every structural layout switch (e.g., two-column vs compact/AX5 stacked order, tablet vs phone board sizing, safe-area/preset invariants).
3. Recapture repaired screens with `--tier audit --only "<repaired-stories>"` (or full `--tier audit` if shared primitives changed) and confirm **Before vs After** on the fixed poses **plus** zero regressions on `phonePortrait`, `compactPhone`, and `phoneLandscape`.
4. Clean up `scratch/ui-review/` captures when finished (never commit raw screenshots), and record the exact screen count × pose count in `UI-Review-Coverage`.
