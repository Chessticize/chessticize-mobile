# Core Library And CLI

This stage adds the first GUI-independent backend core for puzzle practice. It is intentionally usable from Node tests and from a plain stdio CLI before any React Native screens exist.

## Package Layout

- `packages/core`: pure domain rules. It owns sprint configuration, multi-step puzzle state, Arrow Duel validation, ELO updates, and spaced repetition scheduling. It does not import React, React Native, SQLite, native engines, navigation, or UI code. It is also published as `@chessticize/core` for server-side consumers; see [Core Package](CORE_PACKAGE.md).
- `packages/storage`: SQLite-backed local backend services. It owns migrations, puzzle fixture storage, sprint sessions, attempts, ratings, history filters, and review queue persistence.
- `apps/cli`: machine-readable stdio driver for the backend. It does not contain puzzle rules; it only parses JSON commands, calls the storage-backed practice service, and writes JSON responses.
- `fixtures/puzzles`: tiny presolved Lichess-derived puzzle fixtures used by unit, integration, and CLI E2E tests.

The dependency direction is:

```text
apps/cli -> packages/storage -> packages/core
```

## Puzzle Flow

Lichess puzzle rows store the FEN before the opponent move. The first move in `solutionMoves` is applied automatically before a normal puzzle is presented. The second move begins the user's solution. Multi-step puzzles alternate between user moves and automatic opponent replies until the solution line is complete.

The sprint timer has one scoring deadline plus one pacing target:

- The total sprint duration ends the session when it expires.
- `perPuzzleSeconds` is a target pace used to derive the expected puzzle count and rating bucket. It is not a hard per-puzzle deadline in the current sprint rules, so a correct move after that pace marker is still accepted as long as the total sprint has not expired.

Arrow Duel uses the original pre-puzzle FEN. The candidate moves are:

- Correct move: the presolved Stockfish best move.
- Wrong move: the first move from the Lichess puzzle line.

When the user chooses the wrong Arrow Duel move, the review payload includes both colored arrows plus the stored punishment line prefix.

## Puzzle Selection

Practice starts select puzzles from the active offline source using the user's
current rating bucket and the same progressive ELO bands as
`chessticize-server`: preferred +/-100, then +/-200, +/-400, +/-600, then a
full-range fallback. Theme-filtered starts keep the theme through the full-range
fallback; mixed starts can fall back without a theme.

The server uses database randomness for each fallback query. Mobile must work
fully offline, so the backend accepts an optional `puzzleSelectionSeed` and uses
a deterministic shuffle within each fallback band. The production Core Pack UI
passes a fresh seed for each new sprint, giving a new random batch while keeping
the backend reproducible for tests. The Familiar 15 test source intentionally
does not pass a seed, so it remains a fixed manual-regression sequence.

Pack-backed stores must still implement the full `PracticeStore` user-state
contract. Puzzle rows can come from a read-only bundled pack, but ratings,
sprint sessions, attempts, review queues, reminder settings, and dev-only review
date promotion remain user-store state.

## Rating Semantics

Sprint ratings use the same server-compatible Glicko-2 shape as `chessticize-server`: a new rating bucket starts at 600 with rating deviation 350 and volatility 0.06, and ratings are floored at 600. A completed sprint is one rated game against a system opponent at the user's current rating. Winning the first sprint from a fresh 600 bucket moves the rating to about 775, so cold-start calibration is intentionally much faster than a fixed-K Elo update. Failing at the floor keeps the rating at 600 while still reducing rating deviation.

Cross-device sync deduplicates completed sprint sessions by ID and replays their
won/failed outcomes in completion order from the normal or reset 600-point
generation anchor. It must not add rating deltas that separate devices already
calculated against different rating deviations. Opening the practice service or
importing a merged snapshot automatically repairs an inflated stored rating
when the retained completed-session history provides that anchor. If history
was cleared and no completed sessions remain, the isolated rating is preserved
because there is not enough evidence for a safe automatic correction.
New sessions also retain their starting game count, rating deviation, and
volatility in existing session configuration metadata so manually anchored ELO
generations can be replayed without a database-schema migration.

## Replay, Review, And History Semantics

The product uses two distinct terms:

- **Replay**: an unscored inspection and analysis surface opened from Sprint Result, Review results, or History. It supports retrying moves, stepping through lines, and Stockfish analysis. It must not create attempts, change ELO, or update Review scheduling.
- **Review**: the official spaced-repetition flow for scheduled puzzle contexts. It records Review attempts, updates the Review queue, and appears in History.

Post-Sprint Replay is a duplicate-free union of persisted attempts from that
Sprint which are marked Unclear or whose exact `(puzzle, mode, ratingKey)`
context is currently in Review. Unclear and Review membership remain
independent: an attempt in both states appears once, `Mark clear` changes only
Unclear, and `Remove from Review` changes only the Review Schedule.

Attempt history must preserve source type:

- `sprint`: an attempt made during a sprint.
- `scheduled_review`: an attempt made during official Review.

History queries should be able to include both source types, filter by either source type, and include correct as well as wrong attempts. Replay exploration is excluded from History.

Review items keep puzzle-specific scheduling state. A correct Review advances the interval. A failed Review resets or contracts the interval and keeps the puzzle in the Review cycle. Review queues may be partitioned by mode or sprint type so that Standard, legacy Blitz data, Arrow Duel, theme sprint, and custom sprint speeds do not get mixed into a single training context.

Opening a History row should produce a Replay context with the original attempt metadata and a filtered previous/next cursor. It should not create a Review attempt unless the user explicitly starts an official due Review item.

## CLI Protocol

Run the CLI with:

```sh
node --experimental-strip-types apps/cli/src/main.ts --db /tmp/chessticize-user.sqlite
```

The CLI reads one JSON object per stdin line and writes one JSON object per stdout line. It emits a ready message when startup and fixture seeding are complete.

The CLI rejects a new `startSprint` command while another sprint is active. A later UI can expose an explicit abandon/confirm flow instead of silently orphaning an active session.

Example:

```jsonl
{"command":"startSprint","mode":"standard","durationSeconds":300,"perPuzzleSeconds":20,"targetCorrect":1,"theme":"hangingPiece","now":"2026-06-20T00:00:00.000Z"}
{"command":"move","move":"e6e7","now":"2026-06-20T00:00:05.000Z"}
{"command":"move","move":"b3c1","now":"2026-06-20T00:00:10.000Z"}
{"command":"move","move":"h6c1","now":"2026-06-20T00:00:15.000Z"}
{"command":"history","result":"correct"}
{"command":"exit"}
```

Supported commands:

- `startSprint`: starts a sprint with `mode`, optional timing fields, optional target/mistake limits, optional rating/theme bounds, optional theme, optional Arrow Duel `opponentReply`, optional `puzzleSelectionSeed`, and optional deterministic `now`.
- `move`: submits a normal puzzle move, with optional deterministic `now`.
- `chooseArrow`: submits an Arrow Duel candidate, with optional deterministic `now`. It uses the same backend path as `move`; the active puzzle type decides validation.
- `beginOpponentReply`: starts the configured Arrow Duel reply clock after the tempting-move board handoff, with optional deterministic `now`.
- `state`: returns the active sprint view, or `null` when no sprint is active.
- `history`: filters attempts by `result`, `mode`, `since`, `puzzleId`, and attempt source when available.
- `dueReviews`: lists review items due by `now`, or by the current clock when omitted.
- `resetRating`: creates a new rating generation for a rating key while preserving history.
- `exit`: closes the process cleanly.

## Tests

The current focused checks are:

```sh
pnpm typecheck
pnpm test
pnpm test:unit
pnpm test:integration
pnpm test:e2e
```

GitHub Actions runs these checks in `.github/workflows/core.yml` on pull requests and pushes to `main`.

Coverage focus:

- Core unit tests cover multi-step puzzle progression, Arrow Duel review arrows, candidate and opponent-reply judgment, reply timeout and clock freezing, sprint success/failure, ELO floor/update behavior, default sprint rules, total timeout and per-puzzle pace behavior, seeded puzzle selection, and spaced repetition intervals.
- Storage integration tests use real `node:sqlite` databases for fixture seeding, puzzle selection, attempt history filters, due review queries, rating reset generations, transaction rollback, active sprint protection, and completed sprint persistence.
- CLI E2E tests spawn the real CLI process, communicate only through stdio, and verify normal multi-step sprint behavior, Arrow Duel choice and opponent-reply outcomes, history/review source semantics, and invalid command handling.
