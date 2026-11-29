# Chessticize Mobile Interaction Lab

The Interaction Lab is the development-only browser rendering of the real shared React Native UI. It is the living UI documentation baseline and the fastest place to review copy, spacing, hierarchy, responsive layout, and non-native interaction proposals from a phone or desktop browser.

It is not a separate HTML mockup and is not a production web app. Stories render `apps/mobile/src/components/PracticePocScreen.tsx` through React Native Web with deterministic `PracticeService` and `MemoryStore` fixtures.

## Incremental UI Integration

Keep the Lab aligned with usable product increments integrated into `main`.
Astra may merge a reviewed, automatically tested increment before final user
review. Continue device feedback and polish in later PRs. A design-only request
remains design-only; explicit requests to approve before wiring or merge still
apply. See [`docs/agents/ui-flow-design.md`](../../docs/agents/ui-flow-design.md)
for the scope and preview handoff contract.

## Publish and review the lab

Do not start a local Storybook server for design review. From the repository
root, run the headless validation:

```sh
pnpm install
pnpm mobile:lab:validate
```

Then push the issue branch, open or update its PR, and wait for the Mobile
Interaction Lab GitHub Actions workflow to publish that branch's stable Vercel
Preview. Use the hosted manager and direct story URLs for desktop and phone
review. Localhost is never the review or handoff surface.

Each scenario reloads with the same fixed clock, puzzle selection, memory state, platform capabilities, and play-function setup. Use **Reset scenario** to reload that deterministic state.

The viewport toolbar includes:

- Phone portrait: 402 × 874, with the iPhone 17 Release Safe Area.
- Phone landscape: 874 × 402, with the iPhone 17 Release Safe Area.
- Regular width: 1180 × 820.
- iPad Pro 11-inch (834 × 1194) and 13-inch (1032 × 1376), in portrait and
  landscape, and the iPhone Duo outer display (466 × 678).
- iPad Split View half (684 × 1032), one third (458 × 1032), and a short
  Stage Manager window (800 × 600). The simulator cannot resize these windows
  headlessly, so the Lab is where their layouts are reviewed.

The **Theme** toolbar item switches every story between the light and dark
themes (`darkTheme` and `lightTheme` from `apps/mobile/src/theme`). Open a
story directly in dark with `?globals=theme:dark` on the story or `iframe.html`
URL, for example `/?path=/story/practice--home&globals=theme:dark`.

A story can preview large text with the `labTextScale` parameter (for example
`parameters: { labTextScale: 1.8 }`). React Native Web does not apply the user's
text size, so the Lab multiplies the theme's type sizes and line heights, the way
Dynamic Type scales the same points on a device. A story can also start in a given
viewport and theme with story-level `globals`.

The **Text size** toolbar item shows any story at the largest accessibility size
(simulated AX5), the same simulation the large-text stories use. Open a story that
way with `globals=textSize:largest`, for example
`/?path=/story/practice--home&globals=textSize:largest`.

## Validate the lab

```sh
pnpm mobile:lab:typecheck
pnpm mobile:lab:test
pnpm mobile:storybook:build
pnpm mobile:lab:check-markers
```

Or run the typecheck, registry tests, and static build together:

```sh
pnpm mobile:lab:validate
```

Pull-request validation remains path-scoped to Interaction Lab inputs. Every
branch push validates and deploys the complete catalog through the branch's
Vercel Preview URL, or the maintained Production URL for `main`. The workflow
does not fetch the LFS puzzle pack. See
[`docs/STORYBOOK_DEPLOYMENT.md`](../../docs/STORYBOOK_DEPLOYMENT.md) for the
one-time account setup and deployment runbook.

## Automated UI design review capture

`pnpm mobile:ui:review` builds `storybook-static` (unless `--skip-build` is passed), renders selected stories at 2x scale across a preset multi-viewport tier (`standard`, `full`, `audit`, or `copy`) with light/dark themes, simulated AX5 (`textSize:largest`), optional locales, and the WCAG AA / dark-surface audit (`lab-audit-page.js`), then writes PNGs and `manifest.json` under git-ignored `scratch/ui-review/`:

```sh
pnpm mobile:ui:review --only "practice--home"
pnpm mobile:ui:review --tier full --only "settings"
pnpm mobile:ui:review --tier audit
pnpm mobile:ui:review --tier copy --only "games--hub"
```

## Visual regression

`pnpm mobile:lab:visual` pixel-diffs every registry scenario between a baseline
build and the current checkout. It builds `storybook-static`, serves it locally,
screenshots each scenario in a headless browser at phone portrait, phone
landscape and regular width. Each scenario is loaded twice and sampled several
times; screen regions that differ between samples (running timers, spinners) are
ignored, and the summary names scenarios where more than a quarter of the screen
was ignored. Use it as the no-visual-change evidence for refactors and to review
intended changes.

```sh
pnpm mobile:lab:visual baseline --ref origin/main   # build and capture the baseline from a ref
pnpm mobile:lab:visual compare                      # build and capture this checkout, then diff
```

The summary lists scenarios compared, changed, added and removed, and exits
non-zero when anything differs. Diff images (changed pixels in red) and
`summary.json` are written under `scratch/visual-regression/`, which is
git-ignored along with the baseline and current captures. Options:
`--viewports phonePortrait,regularWidth`, `--themes light,dark` (dark captures land
in `<viewport>--dark/`), `--audit`, `--only <story-id substring>`, `--skip-build`,
`--concurrency N`, and `--out <dir>`. `--audit` also runs a contrast check over the
rendered dark pages and lists text below WCAG AA and pure white or black surfaces. Omit `--ref` to capture
the baseline from the current checkout.

The tool uses Playwright's Chromium when installed
(`pnpm exec playwright-core install chromium-headless-shell` from `apps/mobile-lab`)
and otherwise falls back to installed Google Chrome. Capture baseline and
comparison on the same machine and browser.

## Render smoke

`pnpm mobile:lab:smoke` loads every registry scenario once from the built
`storybook-static` (run `pnpm mobile:lab:validate` or `build-storybook` first) in a
headless browser and fails, naming the scenario, when it throws while rendering:
an uncaught page error, a console error, the Storybook error overlay, a failed `play`
assertion, or a registry story missing from the Storybook index. The Interaction Lab CI job runs it after the
static build. It shares the headless loader (`scripts/labBrowser.ts`) with the visual
regression tool, uses the same browser fallback, and takes about a minute. Stories
listed in `KNOWN_STALE_PLAY` in `scripts/render-smoke.ts` are warnings only; each entry
names the issue rewriting it. Options: `--only <story-id substring>`, `--concurrency N`, and
`--static-dir <dir>`.

## Browser boundaries

- `react-native-chessboard` resolves to `BoardPlaceholder.tsx`. It preserves the requested board geometry, displays FEN/orientation/input-lock state, implements `move`, `resetBoard`, and `getState`, and exposes conspicuous **LAB ONLY** controls for correct, wrong, and complete-puzzle transitions.
- The mobile puzzle factory resolves to a browser adapter with a small deterministic synthetic pack and the real `PracticeService` plus `MemoryStore`.
- Native notification scheduling resolves to a browser adapter. Permission variants use a maintained interface-compatible fake.
- The Issue #247 Settings design story plays its documented Freesound CC0 Move
  and Capture recordings after an explicit click. It does not request browser
  vibration; its visual-only haptic result is not evidence of native iOS or
  Android feel. These preview assets are not wired into the release app.
- No simulator, device, SQLite database, notification permission, iCloud account, bundled Stockfish process, or real user data is used.

The lab does not replace native validation for board rendering and gestures, Safe Area behavior, native/predictive Back, real notification delivery, iCloud, SQLite, Stockfish, or final iOS and Android acceptance.

## Scenario registry and scope

`src/scenarioRegistry.ts` is the typed catalog, and
`src/newScenarioMarkers.json` is the review-lifecycle manifest. Every scenario
declares:

- A stable Storybook story ID.
- A Scenario Scope with included interactions and documented exits.
- A containment mode.
- An optional issue-owned New Scenario Marker.

The registry maps every member of `MobileBackTab`, `MobileBackTransient`, and `MobileBackDetail["kind"]` to a Lab Scenario or an explicit not-cataloged reason. Adding a navigation union member without updating that map fails typecheck.

Whole-screen stories are currently marked `free-roam`, matching the monolithic `PracticePocScreen` navigation seam. As presentation areas are extracted, their stories can move to contained navigation with visible boundary destinations. `System / Full App (free roam)` remains the deliberate exploratory entry.

## Add or change a scenario

1. Select the requested design-only or implementation scope under `docs/agents/ui-flow-design.md`.
2. Find the existing product-clone story for the affected screen or state and update it incrementally, preserving its stable URL. Do not add a parallel standalone page for a control that belongs on an existing screen. Add a new scenario only when the product would actually gain a new destination or materially distinct state.
3. Seed starting data through `PracticeService`, `MemoryStore`, or an interface-compatible native-boundary fake in `LabScenario.tsx`.
4. Add or update the typed definition and navigation coverage in `scenarioRegistry.ts`.
5. Export or update the Storybook story in the appropriate product group. A short play function may drive public UI actions after seeding. The complete catalog should show the expected post-implementation product; the `new` tag highlights the issue-owned delta.
6. Reset `newScenarioMarkers.json`, then add the current issue's scenario IDs and non-empty `issues` arrays for each new or materially changed scenario. Do not retain markers from an earlier design track, even when its issue remains open. Each current entry gets the issue's `issueNumber` and one-line `changeNote`. This adds `isNew: true`, the Storybook `new` tag, and the What's New card.
7. Run headless validation without starting `pnpm mobile:storybook`. Push the issue's exact commit, open or update its PR, and wait for the Mobile Interaction Lab workflow to deploy the full Storybook through the current branch's stable Vercel Preview URL. Later pushes advance only that branch URL; another branch, including one for the same issue, receives a different Preview deployment and URL, while `main` owns Production. Every deployment is public and must not require authentication. Verify the recorded branch and commit, stop rather than substitute another branch's URL, and require the workflow's unauthenticated HTTP 200 check at `/storybook/`. Record the branch, stable manager URL, direct story URL, source commit, and workflow run in the issue and PR; generated bundles, `.vercel/` project-link metadata, and hosting result files stay untracked.
8. A coherent design increment may merge to `main` before implementation. Continue later feedback in a new PR from `main`, updating the same issue-owned scenario through the new branch's dedicated deployment.
9. Retain each scenario as living UI documentation. The next new issue-scoped Storybook design resets all earlier `new` markers before adding its own; pull-request CI rejects a newly introduced issue marker while any earlier design marker remains.
10. Record remaining user acceptance and follow-up work. Wait for approval only when explicitly requested.
11. Keep focused mobile component tests for shared production UI changes. Use native validation only when the changed boundary requires it under the repository risk rules.
