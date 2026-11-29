---
name: chessticize-user-playtest
description: Run an automated, blind User-Role Playtester agent on a real iOS Simulator seeded with realistic chess player personas (beginner-improver ~1150-1300 with 120 real amateur games, heavy 1,000-game player, and fresh first-use) BEFORE handing a feature or build to the user. Catches perceived latency/freezes, confusing copy/headers/icons, navigation & scroll-restore bugs, chess/puzzle/Maia domain sanity issues, and interruption/recovery defects that static UI review and unit tests miss.
---

# Chessticize Automated User-Role Playtest

Catch the issues a **real chess player** notices in the first 5 minutes of using a build — slow tab switches under 1,000 games, unexplained columns/dots/abbreviations, Back losing scroll position, weak or duplicate puzzles, missing punish lines, Maia oddities, and interrupted-state glitches — **before** shipping to the owner's devices or TestFlight.

This skill complements [chessticize-ui-design-review](../chessticize-ui-design-review/SKILL.md):

- `chessticize-ui-design-review` verifies **static pixel & multi-viewport layout hygiene** (Lab + targeted native shots).
- `chessticize-user-playtest` verifies **live interactive product experience** through an **isolated, code-blind user persona** driving the real Release app on a dedicated temporary Simulator.

## When To Run And When To Skip

Run before user handoff, device flashing, or TestFlight whenever a change introduces or materially alters:

- A new user-facing feature or tab flow (e.g., Openings, Games Hub, Game Review, My Game Puzzles, Play with Maia, Premove, Onboarding).
- Game/puzzle extraction, difficulty rating, repertoire classification, or Maia opponent behavior.
- Cold-start data loading, SQLite queries/caches, pagination, or background analysis / lifecycle transitions.

**Skip** for pure refactors with zero behavior change, copy-only typo fixes, CI/docs changes, or isolated component polish already covered by `chessticize-ui-design-review`.

## Core Isolation Rule (Non-Negotiable)

The Playtester agent MUST run in an **independent context** (separate subagent or Paseo agent) that:

1. **Does NOT read source code, `git diff`, PR descriptions, or the author's test summary.**
2. Receives ONLY:
   - Its **Player Persona** (skill level, goals, what it knows/doesn't know).
   - A **User Mission** (what the player wants to accomplish, NOT internal testIDs or implementation details).
   - The **7-Point Observation Rubric** ([personas-and-rubric.md](./references/personas-and-rubric.md)).
   - Access to `scripts/playtest/sim-cli.mjs` and `read_file` to inspect captured PNG screenshots.
3. Reports every friction point honestly in first-person player terms + concrete evidence (screenshot path, measured tap-to-paint latency, exact observed text/behavior).

Why: an agent that read the PR knows what `"score"` or a red dot was *supposed* to mean and unconsciously forgives it. A blind player persona flags it immediately.

## Workflow Overview

```text
1. Ensure fresh Release Simulator app matches current HEAD
2. Start dedicated temporary simulator + persona DB via sim-bridge.mjs
3. Launch independent blind Playtester agent(s) (beginner-improver + heavy-1000 as scoped)
4. Collect structured Findings Report (Auto-Fix Defects vs. Product Decisions)
5. Author fixes Blocker / High / clear Medium UX bugs + adds lowest-layer regression tests
6. Rebuild & re-run Playtester on failed journeys (up to 2 repair rounds)
7. Stop bridge & verify temporary simulator is shut down and deleted (0 leaked sims)
8. Hand off concise verdict + self-caught fixes + open product decisions (never commit scratch/)
```

## 1. Prepare Fresh Release Simulator App

Use the Release build (`Chessticize.app`) so Hermes performance, real SQLite, and production chrome (no Debug-only buttons) are tested:

```sh
DETOX_IOS_DEVICE="iPhone 17" bash apps/mobile/scripts/ios-build-release-for-detox.sh
```

(Reuse an existing `apps/mobile/ios/build-release/Build/Products/Release-iphonesimulator/Chessticize.app` only if built from the exact commit under test.)

## 2. Start Simulator Bridge With A Persona Seed

First verify machine-wide booted simulator count respects `AGENTS.md` concurrency rules. Then launch `sim-bridge.mjs` in the background (`IsDaemon: true` or background task):

```sh
# Persona A: ~1150-1300 beginner/improver with 120 real amateur games (16 Stockfish-analyzed + 40 opening evals)
node scripts/playtest/sim-bridge.mjs \
  --persona beginner-improver \
  --device "iPhone 17" \
  --session-dir scratch/playtest/sessions/<run-id>
```

Available personas (seeded via `scripts/playtest/seed-persona-db.mjs` with automatic content-hashed caching under `scratch/playtest/cache/`):

- `beginner-improver`: **Alex (~1150–1300)** — 120 real anonymized Chess.com Rapid/Blitz games (`AlexBeginner`), 16 real Stockfish-analyzed games with authentic blunders/Arrow Duels/Line puzzles, 40 real Stockfish opening node evals, 104 unanalyzed games ready for live analysis.
- `heavy-1000`: **Jordan (~1600 active user)** — 1,000 distinct real games (533 Hikaru + 467 Magnus), 700 analyzed + 300 unanalyzed, 1,500 opening evals, 19,171 tree nodes, top 6 real Stockfish-analyzed games.
- `fresh-first-use`: Brand-new empty install for testing onboarding, What's New, and empty states.

Switch personas on the same running bridge without rebooting the simulator:

```sh
node scripts/playtest/sim-cli.mjs --session <session.json> switch-persona heavy-1000
```

## 3. Drive The App With `sim-cli.mjs` (Playtester Toolset)

Every action automatically saves a retina PNG screenshot, returns compact visible UI elements (label/text/id/frame/center), and measures tap-to-first-paint latency (flagging `> 300ms` as `SLOW_RESPONSE`):

```sh
CLI="node scripts/playtest/sim-cli.mjs --session scratch/playtest/sessions/<run-id>/session.json"

$CLI look --label home
$CLI tap --label "Games"                  # or --id / --text / --xy 200,780
$CLI scroll --direction down --amount 360
$CLI move-squares --from e2 --to e4 --orientation white
$CLI background --seconds 2
$CLI relaunch
$CLI appearance dark
$CLI switch-persona heavy-1000
$CLI stop                                 # Always call when finished!
```

The Playtester MUST open captured PNG screenshots with `read_file` on every new screen and after every state transition — never rely on the XML element dump alone.

## 4. Personas, Missions & 7-Point Observation Rubric

Read [personas-and-rubric.md](./references/personas-and-rubric.md) for:

- Ready-to-paste blind Playtester prompts for `beginner-improver`, `heavy-1000`, and `fresh-first-use`.
- The 7 mandatory checkpoints (First-Glance Clarity, Perceived Latency, Navigation & Scroll Memory, Chess & Puzzle Sanity, Interruption & Recovery, Native Visual Polish, and Auto-Fix vs. Product-Decision Triage).
- Required finding format and pass/fail gate.

## 5. Triage, Repair & Cleanup

- **Auto-Fix (Do Not Ask Owner)**: Blocker/High defects (freezes > 300ms with no feedback, crashes, broken navigation/Back scroll loss, confusing/unlabeled numeric columns or machine-formatted copy, broken/duplicate/unfair puzzles, Maia animation/move bugs, untranslated strings, native chrome overlaps). Fix in shared code, add lowest-layer regression test, rebuild, and re-playtest failed paths.
- **Escalate To Owner (Do Not Auto-Change)**: Pure product strategy, pricing/marketing positioning, feature scope trade-offs (e.g., whether to keep a feature or remove a mode). List cleanly under **Open Product Decisions**.
- **Mandatory Cleanup**: Always invoke `sim-cli.mjs stop` (or `xcrun simctl shutdown <udid> && xcrun simctl delete <udid>` if the bridge crashed) and verify `xcrun simctl list devices booted` shows zero task-owned simulators left running. Keep all captures inside ignored `scratch/playtest/`.
