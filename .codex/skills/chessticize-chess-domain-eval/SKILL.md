---
name: chessticize-chess-domain-eval
description: Empirically evaluate changes to Chessticize chess domain logic (game review, puzzle extraction, Arrow Duel / Line difficulty estimation, opening ECO recognition & diagnosis, or Maia-2 / Stockfish heuristics) using real vendored Stockfish 18, bundled Maia-2 CoreML, a three-tier corpus discipline (Fixed Regression, Dev/Tuning, and Fresh Unseen Holdout), and paired baseline-vs-candidate A/B comparison before merging.
---

# Chessticize Chess Domain Evaluation

Unit tests with stub engines prove plumbing, not chess domain quality. Whenever a change alters thresholds, formulas, puzzle extraction, move classification, difficulty calibration, or opening diagnosis, evaluate the **actual implemented code path** against real vendored Stockfish 18 and bundled Maia-2 across real human games.

This skill completes the third quality pillar alongside [chessticize-ui-design-review](../chessticize-ui-design-review/SKILL.md) (visual/layout) and [chessticize-user-playtest](../chessticize-user-playtest/SKILL.md) (live simulator UX).

## When To Run And When To Skip

**Run** before merging whenever a change modifies:
- `packages/core/src/game-review/` (Pass-1/2 evaluation, move classification, accuracy, clock/best-move handling)
- `packages/core/src/game-puzzles/` (extraction, caliber ranking, tagging, difficulty estimation, `+300` review-band filtering)
- `packages/core/src/opening-repertoire/` (ECO/book recognition, repertoire diagnosis, blind-spot triage)
- `packages/core/src/maia-play/` or Stockfish/Maia-2 search/policy parameters

**Skip** for pure UI/styling, copy/localization, storage plumbing with unchanged domain outputs, CI, or docs-only edits.

## Three-Tier Evaluation Corpora (Anti-Overfitting Discipline)

Never treat a single fixed dataset as both your tuning workbench and your generalization proof.

| Tier | Role | Source | When to run |
| --- | --- | --- | --- |
| **1. Fixed Regression** | Guarantee historical bugs never recur | `fixtures/game-review/quality-corpus.json` + unit-test golden FENs (`mattikus m36`, `Magus_Insanus m26`, `beginner:game:098 ply=20`) | Always (fast, deterministic) |
| **2. Dev / Tuning Set** | Explore hypotheses, inspect failure modes, pick thresholds | `fixtures/playtest/beginner-improver-120.json.gz` + `fixtures/game-review/hikaru-magnus-1000.json.gz` | During development iteration |
| **3. Fresh Unseen Holdout** | Measure true generalization & catch overfitting via paired `baseline` vs `candidate` A/B | Pulled **on demand** into `/tmp/<task>/` (never committed) from live public Lichess rating-capped arenas across 4 stratified rating bands | **Once after strategy/thresholds are frozen**, before merge |

### Non-Negotiable Holdout Rules

1. **One-shot freeze**: Pull the Fresh Unseen Holdout *after* committing the candidate strategy. If the holdout surfaces a defect and you modify code to fix it, that batch is now contaminated — distill 1–2 sanitized FENs into Tier 1 unit tests, then pull a **brand-new** holdout batch for the next acceptance check.
2. **Stratified multi-account coverage**: Cover all 4 Lichess rating bands (`<1300` Novice, `1300–1649` Improver, `1650–2049` Club, `2050+` Master) across multiple distinct players and Rapid/Blitz/Bullet time controls. Never hardcode a single player account as the holdout.
3. **Zero repo pollution**: Keep pulled games, compiled Stockfish binary, Swift CoreML worker, and raw JSON reports in a single `/tmp/<task-name>/` scratch directory and delete it (plus any task-fetched `fixtures/models/*.mlmodelc*` artifacts) before finishing.

## Workflow

### Step 1: Pull a Fresh Stratified Unseen Holdout

```sh
node .codex/skills/chessticize-chess-domain-eval/scripts/fetch-unseen-holdout.mjs \
  --out /tmp/chessticize-eval/unseen-holdout.json \
  --per-band 20
```

- Queries live/recently finished public standard-chess Lichess arenas across rating caps (`≤1300`, `≤1500`, `≤1700`, `≤2000`, Open) with real clocks and openings.
- Deduplicates against `fixtures/playtest/beginner-improver-120.json.gz`, `fixtures/game-review/hikaru-magnus-1000.json.gz`, and any prior holdout batch passed via `--exclude` (failing closed if any exclusion file is unreadable), requires `>= 24` plies, balances time controls per band (`--max-speed-fraction 0.6`), caps games per player, and fails closed if any band is incomplete (unless `--allow-partial` is explicitly passed).

### Step 2: Run Paired Baseline vs Candidate A/B With Real Stockfish 18 + Maia-2

```sh
# Ensure bundled Maia-2 CoreML model is available on macOS (clean up afterward if fetched for this task)
node scripts/fetch-maia2-model.mjs --coreml

# Run exact paired A/B comparing baseline ref (e.g. origin/main or ios-v2.1.0-build-1) vs HEAD
node --experimental-strip-types \
  .codex/skills/chessticize-chess-domain-eval/scripts/run-domain-ab.mjs \
  --baseline origin/main \
  --candidate HEAD \
  --games /tmp/chessticize-eval/unseen-holdout.json \
  --work-dir /tmp/chessticize-eval
```

What `run-domain-ab.mjs` does automatically:
1. Compiles provenance-checked vendored Stockfish 18 from `apps/mobile/native/stockfish/Stockfish/src` + vendored NNUE in `Resources/` into `/tmp/<work-dir>/stockfish` (100% engine parity with iOS/Android; rebuilt automatically if the vendored tree changes).
2. Verifies the SHA-256 of the bundled Maia-2 CoreML weights and builds the macOS CoreML Maia-2 worker into `/tmp/<work-dir>/maia_worker` (failing closed if missing unless `--no-maia` is passed).
3. Checks out **both** `--baseline` and `--candidate` into unique per-invocation detached `git worktree`s (so uncommitted edits never leak into an advertised commit SHA unless `--allow-dirty-candidate` is explicitly passed; only worktrees owned by the invocation are cleaned up in `finally`) and runs both revisions with deterministic `defaultThreads: 1` through their exact `runFullGameReviewPipeline` (`estimateDifficulty: true`).
4. Writes `/tmp/<work-dir>/ab-report.json` and prints a stratified comparison across all 4 rating bands:
   - **Game Review**: Pass-1/2 wall time, mean accuracy, move classification counts (`book`, `great`, `blunder`, `missed_win`), per-ply classification flips, missing-`bestMove` plies, and recognized opening book ply count (`bookPliesTotal`).
   - **Puzzles**: total extracted puzzles, `missingRatingCount`, `arrow_duel` vs `line` split, `+300` band inclusion, rating distribution (`mean`, `p10`, `p50`, `p90`, `@400` floor, `@3200` ceiling), `maia2_sf_*` vs `sf_heuristic_v2` parity (`n`, `mean`, and `MAE`), and `themes`.
   - **Paired Deltas & Concrete Inspection**: puzzles paired by `(gameId, decisionPly)` that were gained, dropped, shifted by `>= 200` Elo, or flipped between rated and unrated (`ratingMissingDiffs`), with solver `decisionFen`, moves, and `winChanceSwing` for chess sanity inspection.

## Anti-Self-Deception Checklist (Mandatory Before Reporting)

Verify every item before citing numbers in a PR or closing an issue:

1. **Exact code path**: Report metrics from the actual implemented function/pipeline, never a hand-written approximation of a gate or branch.
2. **Dual-tier parity (`maia2_sf_v2` & `sf_heuristic_v2`)**: Whenever difficulty estimation changes, measure BOTH Maia-2 and SF-only paths and confirm `Maia - SF` mean/MAE does not introduce backfill rating cliffs.
3. **Distribution & tail hygiene**: Check `p10/p50/p90`, floor/ceiling pile-up (`@400`/`@3200`), and band separation (Master vs Novice) — never trust a mean alone.
4. **Untouched sibling verification**: Confirm sibling paths (e.g., Standard `line` puzzles when changing Arrow Duels) have non-null `estimatedRating` and `0` unintended drift.
5. **Inspect real flips**: Manually read at least 5–10 concrete flipped positions (FEN + `bestMove` vs `blunderMove` + eval swing) to verify chess soundness, not just aggregate percentages.
6. **Epistemic honesty**: Explicitly distinguish **model-proxy metrics** (Stockfish eval, Maia prior `q_human`, `+300` band inclusion) from **measured human first-attempt solve outcomes**. Do not claim human calibration without human solve data.

## Cleanup

Delete `/tmp/<work-dir>`, verify `git worktree list` has no leftover temporary worktrees, and remove any task-downloaded `fixtures/models/maia2-rapid-int8.mlmodelc*` files before handoff.
