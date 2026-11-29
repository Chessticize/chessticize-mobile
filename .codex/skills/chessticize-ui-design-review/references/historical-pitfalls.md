# Historical Chessticize UI Pitfalls Reference

Distilled from ~300 Chessticize Mobile and Web sessions across Mac Studio, MacBook Air, and Mac mini M4 (plus PRs #609-#806). Use this reference during visual critique to catch the exact defects that historically required manual owner follow-ups.

## 1. Multi-Viewport & Responsive Column Breakages

- **Orphaned wide-screen rows (PR #799)**: A newly added card or row (`Practice My Game Puzzles`) sat full-width at the bottom of iPad / iPhone Duo instead of belonging to the left or right column.
- **Unbounded stretched lists on tablets (PR #799, #706)**: Single-column lists (`ReviewPanel`, forms, results) stretched across 1,000+ pt widths instead of splitting into a balanced two-column grid (`0.9:1.1`) or capping width (`560 pt` results, `760 pt` forms).
- **`flexWrap` multi-column voids (PR #801)**: Using `flexWrap` for a two-column settings/card grid paired a short card (`Language`) next to a tall card (`Appearance`), leaving a ~600 pt vertical dead void beneath the shorter card on iPad 13", Duo Inner Landscape, and Android Tablet Landscape. Use **two independent vertical columns** on wide viewports (`usesWideContent`), while preserving the original single-column DOM order on compact phones and large text.
- **Undersized portrait boards on tablets (PR #801)**: Regular-width portrait tablets (`iPad Portrait`, `Android Tablet Portrait`) inherited the compact-phone `480 pt` board cap, stranding a tiny phone-sized board in vast whitespace. Scale regular-width portrait boards up to `680–720 pt` (clamped by available content height) and center portrait headers/cards to `760 pt` max width, leaving compact phones strictly capped.
- **Missing landscape parity on new screens (PR #792)**: `GameReview` and `Play with Maia` shipped without matching Puzzle session's two-pane landscape layout.
- **Top-stuck board or unbalanced rail in landscape (PR #659, #686, #715)**: Board pinned near the top on Duo/iPad landscape instead of vertically centered with the rail; giant dead gap between board and rail; or board shrunk too small next to an oversized side panel.
- **Wide-short window collapse**: macOS / Stage Manager short windows (`stageManagerShort`) distorted the left column even when horizontal width was ample.
- **Cross-device regressions**: Fixing iPad/Duo layouts accidentally shifted iPhone portrait spacing or wrapping. Always recapture `phonePortrait` and `compactPhone` after tablet edits.

## 2. Safe Area, System Chrome & Floating Bar Overlap

- **Missing landscape safe-area insets (PR #793)**: New landscape screens omitted safe-area insets, pushing titles or controls into edges/notches.
- **Lab story wrapper fidelity false greens (PR #801)**: Story wrappers (`GameReview.stories.tsx`, `Games.stories.tsx`) that forgot `useSafeAreaInsets()`, full viewport height (`height: viewport.height`), or the grouped `surfaceRaised` background silently hid Duo `84 pt` hardware-column collisions and safe-area edge clipping in Lab screenshots. Always verify story host shells match real app safe-area and canvas chrome.
- **iOS Liquid Glass bar regressions (PR #712, 2.0 Games Hub)**: New or refactored tab screens lost the floating glass top/bottom bar on iPad/Duo, pinned a dead header strip instead of scrolling edge-to-edge under the floating bar, or placed titles too tight to the top edge.
- **Unreachable buttons & modal clipping (#706, PR #772)**: Modal close button pushed out of tap range; Android landscape clipped `"Continue to GitHub"` at the card bottom; iOS AX-max left action buttons flush against the card edge (padding on `ScrollView` `style` instead of `contentContainerStyle`); `"Got it"` overlapped the floating tab bar; inline confirmation appeared below the fold requiring scroll.
- **iPhone Duo `84 pt` hardware column**: Controls on `duoOuter` / `duoInnerLandscape` collided with the right hardware column when insets were omitted.

## 3. Alignment, Dividers & Edge Symmetry

- **Leading icon vertical drift (PR #731, `e613af5`, #743)**: Puzzle status icons, Games Hub W/L/D badges, and Settings icons drifted to top-aligned or slightly off-center. Current product rule: **vertically center** leading icon tiles and status/W-L-D badges across Practice Home, History, Review, Games Hub, and Settings.
- **Asymmetric horizontal edges**: Optional right-side buttons, chevrons, or injected selection checkmarks pushed ratings/counts out of vertical alignment with sibling rows or headers above them. Selection uses `accentSoft` background tint, never an extra checkmark.
- **Broken hairline separators**: List separators stopped at the text column instead of running full bleed beneath the leading icon.
- **Under-filled cards / single-button row collapse (PR #801)**: Containers failed to fill full column width (`Game Insights` card too narrow), or a single stretched button (`Abort`) inside a `flexDirection: "row"` action bar failed to expand full width until wrapped in a `flex: 1` container.
- **Grouped canvas surface hierarchy inversion (PR #801)**: Root screen backgrounds accidentally used `theme.colors.surface` instead of `theme.colors.surfaceRaised` (or cards inverted to `surfaceRaised` on `surface`), making grouped cards flatten into the safe-area shell instead of lifting cleanly.

## 4. Clipping, Wrapping & Multi-Locale / Large-Text Overflow

- **Flex-row `TextInput` clipping sibling buttons (PR #801)**: A `TextInput` with bare `flex: 1` inside a stepper row (`MaiaPlaySetupView`) pushed/clipped the trailing `+` button on narrow phones, iPhone landscape, Duo Outer, and Android Phone. Always pair flex inputs with `flexBasis: 0, flexGrow: 1, flexShrink: 1, minWidth: 0`, `overflow: "hidden"` on the row container, and `flexShrink: 0` on adjacent icon/step buttons.
- **Left/right numeric clipping (`1df4d41`, iPhone 17 Pro Max Review count)**: EvalBar numeric readout clipped at the left edge; small Review count badges became unreadable at narrow widths.
- **Tag/filter wrapping breaking uniform row height**: History and filter tag rows wrapped onto multiple lines instead of scrolling horizontally, destroying uniform card heights.
- **Cramped single-line action buttons**: Long localized labels (e.g., `+50 older`, German/Japanese translations) squeezed awkwardly onto one line instead of using clearer copy or wrapping cleanly into two lines.
- **Narrow key-value columns on phones**: About/Settings left label columns became too narrow to read on iPhone portrait.

## 5. Visual Clutter & Redundant Chrome

- **Double-encoded status**: Colored accent stripe + W/L/D badge on the same game row; left check/cross icon + right `"Correct"` / `"Review on ..."` label; `review due` subline breaking uniform card height.
- **Unnecessary status pills & standalone utility rows**: Main-screen `"Up to date"` / sync summary green pills; standalone refresh or duplicate `"Import PGN"` row when a compact header icon suffices.
- **Session distractions**: Extra `"Moves"`, `"due today"`, `"2 overdue"`, `"Reset"`, or `"Remove from review"` buttons appearing inside active Sprint or Scheduled Review sessions.
- **Redundant secondary text**: Repeated `"rating"` / `"due today"` labels next to self-evident numbers; unlabeled right-hand metrics (`accuracy · puzzles`) that needed a clear column header instead of guesswork.

## 6. Layout Stability & Temporal Continuity

- **Board jumps during puzzle transitions**: Solving a puzzle hid the timer or changed instruction copy from 3 lines to 1 line, causing the board to shift vertically and flicker. Always reserve stable height or place post-move feedback below the board.
- **Landscape rail bounce (PR #715)**: Appearance of a previous-puzzle notice shifted the right-rail header by 28-48 pt. Anchor the header and place transient notices below.
- **Render-order flicker & stale flashes**: Arrow Duel arrows rendered before the board finished mounting; switching runs briefly flashed a wrong ELO before settling; drag-and-drop reorder caused sibling cards to jitter on drop.
- **Missing auto-scroll & overlay collisions**: Stepping to `Next Key` failed to scroll the move list strip; Abandon confirmation slightly overlapped underlying controls; Rating Trend scrubber popup obscured the date/value under the user's finger.

## 7. Native Board, Icons & Onboarding Guide Precision

- **Native-only board defects (PR #805, #663)**: Doubled board coordinates (`88`/`aa`) in Game Review and square highlights drawing over pieces were invisible in Storybook's `BoardPlaceholder` and only caught in native pixels.
- **Android board scroll conflict**: Vertical page scroll remained unlocked while dragging pieces on Android Replay/Analysis.
- **Guide callout geometry**: Pointer arrows overlapped text, touched target controls, got clipped by headers, or lost spacing in landscape; guide cards covered white pieces on the board; guide card proportions diverged from the real in-session box; returning users missed 2.0 onboarding guides.
- **Icon & color consistency**: History/Retry/Arrow Duel icons drifted from the shared symbol style; yellow/amber leaked onto positive badges instead of staying reserved for timing/mistakes.

## 8. Copy & Interactive Promise Mismatches

- **Ambiguous controls**: Bare `"Reset"` looked like Reset History instead of `"Reset filters"`; `"+50 older"` was cryptic compared to `"Import more"`; `<Key | Key>` wrap-around confused users compared to single `"Next Key"`; internal terms (`"paused at ply"`, `"Step 1/2/3/4"`) leaked into UI copy.
- **Surprising navigation/commits**: Back button in Analysis exited the entire Replay instead of leaving Analysis; exiting a game puzzle returned to the wrong tab; keyboard checkmark auto-synced and dismissed the Import modal instead of letting users add multiple accounts.

## 9. Marketing, Store & Website Assets (When In Scope)

- **Fake device chrome (PR #720, #727, #728)**: Overly tall iPhone frames, missing Dynamic Island, wrong corner radii, white inner bezel halo on iPad masks, fake iPad-like iPhone Duo frames (must show authentic folded + unfolded Duo), or awkward Android bezels.
- **Dark-mode inner-bezel white dots & chrome threshold speckles (recurring across 1.6 / 2.0 iPhone, iPad, and iPhone Duo)**:
  - *Root cause 1 (light-template halo)*: Photo Studio A iPhone/iPad scene templates have bright white placeholder screens with a 2–3px anti-aliased light-gray transition ring along the curved inner bezel. Stopping the flood-filled screen mask short (`barrierMargin >= 1`) or Lanczos-upscaling over the original bright opening leaves a jagged dotted white ring around every dark-mode screen (`dark-arrow-duel`, `maia-play`). **Required invariant**: always pre-erase the detected screen opening dilated into the dark bezel (`barrierMargin = 0, bleedOut >= 3`) to `#050608` *before* upscaling/compositing, and keep the screen mask dilated into the dark bezel (`barrierMargin = 0, bleedOut >= 1`).
  - *Root cause 2 (discontinuous hardware-chrome threshold)*: Applying a hard `if (lum >= T) { +lift } else { dark }` luminance jump to Apple's smooth anti-aliased `phone14`/`phone15` Duo chrome PNGs creates bright gray speckle dots along curved corners. **Required invariant**: always use a continuous `smoothstep` ramp across the dark-to-titanium transition.
  - *Verification*: Always inspect 400% zoomed corners of dark-mode frames (`dark-arrow-duel`, `maia-play`) on iPhone, iPad, iPhone Duo, and Android — and keep `scripts/compose-2.0-store-screenshots.test.mjs` green in CI.
- **Asset hygiene**: Stale frame left behind after a UI update, non-native aspect-ratio stretching on the website, overly verbose landing-page paragraphs, or empty `600`-rating placeholder screenshots instead of realistic seeded progress.
