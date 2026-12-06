import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

process.env.TZ = "UTC";
import {
  CURRENT_SCHEMA_VERSION,
  NodeSqliteDatabase,
  PackBackedPracticeStore,
  PracticeService,
  SQLitePuzzlePackSource,
  SQLiteStore
} from "../src/index.ts";
import { SyncSQLiteStore, type SyncSqliteDatabase } from "../src/sync-sqlite-store.ts";
import { computeSchemaSnapshot, type SchemaSnapshot } from "./schema-snapshot.ts";
import type { AttemptEvent, Puzzle } from "../../core/src/index.ts";

const RELEASED_V0_FIXTURE = resolve(
  "packages/storage/test/fixtures/migrations/schema-v0-ios-1.0.0.sqlite"
);
const RELEASED_V0_SHA256 = "f9746607dcd98c642a1b111be348dd7476ee12a239c10346b64abe069e6cad5f";
const RELEASED_IOS_121_FIXTURE = resolve(
  "packages/storage/test/fixtures/migrations/schema-v8-ios-1.2.1.sqlite"
);
const RELEASED_IOS_121_SHA256 = "09ab34a656b6315189a4bc8e75baa64f1226492dce1cf5bb192d444822ee442b";
const GOLDEN_SCHEMA_SNAPSHOTS_DIR = resolve("packages/storage/test/fixtures/schema-snapshots");
const PUZZLE_FIXTURE = resolve("fixtures/puzzles/presolved-sample.json");
const SNAPSHOT_TABLES = [
  "app_review_request_state",
  "app_settings",
  "game_ply_evals",
  "games_v1_outbox",
  "games_v1_sync_state",
  "games_v1_synced_hashes",
  "games_v1_tombstones",
  "imported_games",
  "linked_accounts",
  "maia_active_game",
  "maia_preferences",
  "maia_rated_games",
  "maia_rating_anchors",
  "maia_ratings",
  "opening_game_moves",
  "opening_node_evals",
  "opening_puzzles",
  "opening_repertoire_cache",
  "opening_triage_decisions",
  "puzzles",
  "ratings",
  "sprint_sessions",
  "attempts",
  "custom_sprint_configs",
  "practice_runs",
  "progress_v2_outbox",
  "progress_v2_sync_state",
  "progress_v2_tombstones",
  "review_queue",
  "review_schedule_removals",
  "review_events",
  "survival_bests",
  "survival_preferences",
  "tactical_profile_source_state",
  "user_puzzles"
] as const;

test("SQLite migrates an empty database to the current schema version", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-empty-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const store = new SQLiteStore(databasePath);
    store.migrate();
    store.close();

    const db = new DatabaseSync(databasePath);
    try {
      assert.equal(schemaVersion(db), CURRENT_SCHEMA_VERSION);
      assert.deepEqual(
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(rowName),
        [...SNAPSHOT_TABLES].sort()
      );
      assert.equal(integrityResult(db), "ok");
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      db.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v8 promotes legacy Custom Sprint configs even after an interim v7 install", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v8-run-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    setup.saveCustomSprintConfig({
      id: "legacy-regular",
      mode: "custom",
      ratingKey: "pin custom 5/20",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 15,
      maxMistakes: 3,
      themes: ["pin"],
      lastStartedAt: "2026-07-21T12:00:00.000Z",
      playCount: 2
    });
    setup.saveCustomSprintConfig({
      id: "legacy-arrow",
      mode: "arrow_duel",
      ratingKey: "sacrifice arrow_duel 5/20",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 15,
      maxMistakes: 3,
      themes: ["sacrifice"],
      lastStartedAt: "2026-07-09T12:00:00.000Z",
      playCount: 1
    });
    setup.db.exec("PRAGMA user_version = 7");
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
      assert.deepEqual(
        new PracticeService(migrated).listPracticeRuns().map((run) => run.name),
        ["Standard", "Arrow Duel", "Regular Puzzle 1", "Arrow Duel 1"]
      );
      assert.deepEqual(migrated.db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v3 migration tags only safely inferred current-generation sprint sessions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-generation-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    setupStore.seedPuzzles(await loadFixturePuzzles());
    setupStore.close();
    const legacy = new DatabaseSync(databasePath);
    legacy.exec(`
      INSERT INTO ratings (key, generation, rating, games, rating_deviation, volatility)
      VALUES
        ('standard 5/20', 0, 700, 1, 300, 0.06),
        ('standard 5/20', 1, 650, 1, 250, 0.06),
        ('arrow duel 5/30', 0, 620, 1, 300, 0.06);
      INSERT INTO sprint_sessions (
        id, mode, rating_key, rating_generation, config_json, started_at, deadline_at,
        completed_at, status, correct_count, mistake_count, rating_before, rating_after
      ) VALUES
        ('pre-reset', 'standard', 'standard 5/20', NULL, '{}',
          '2026-07-01T00:00:00.000Z', '2026-07-01T00:01:00.000Z', '2026-07-01T00:01:00.000Z',
          'won', 1, 0, 600, 700),
        ('current-generation', 'standard', 'standard 5/20', NULL, '{}',
          '2026-07-02T00:00:00.000Z', '2026-07-02T00:01:00.000Z', '2026-07-02T00:01:00.000Z',
          'won', 1, 0, 600, 650),
        ('current-active', 'standard', 'standard 5/20', NULL, '{}',
          '2026-07-03T00:00:00.000Z', '2026-07-03T00:05:00.000Z', NULL,
          'active', 0, 0, 650, NULL),
        ('generation-zero', 'arrow_duel', 'arrow duel 5/30', NULL, '{}',
          '2026-07-01T00:00:00.000Z', '2026-07-01T00:01:00.000Z', '2026-07-01T00:01:00.000Z',
          'won', 1, 0, 600, 620);
      DROP INDEX sprint_sessions_rating_generation_completed_at_id_idx;
      ALTER TABLE sprint_sessions DROP COLUMN rating_generation;
      DROP TABLE review_events;
      DROP TABLE review_queue;
      CREATE TABLE review_queue (
        puzzle_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'standard',
        rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
        due_at TEXT NOT NULL,
        interval_hours INTEGER NOT NULL,
        review_count INTEGER NOT NULL,
        success_streak INTEGER NOT NULL,
        lapse_count INTEGER NOT NULL,
        last_result TEXT NOT NULL,
        last_reviewed_at TEXT NOT NULL,
        PRIMARY KEY (puzzle_id, mode, rating_key),
        FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
      );
      CREATE TABLE review_events (
        id TEXT PRIMARY KEY,
        puzzle_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'standard',
        rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
        result TEXT NOT NULL,
        reviewed_at TEXT NOT NULL,
        next_due_at TEXT NOT NULL,
        interval_hours INTEGER NOT NULL,
        FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
      );
      INSERT INTO review_queue (
        puzzle_id, mode, rating_key, due_at, interval_hours, review_count,
        success_streak, lapse_count, last_result, last_reviewed_at
      ) VALUES (
        '00008', 'standard', 'standard 5/20', '2026-06-22T03:00:00.000Z', 30, 2,
        1, 1, 'correct', '2026-06-20T12:00:00.000Z'
      );
      INSERT INTO review_events (
        id, puzzle_id, mode, rating_key, result, reviewed_at, next_due_at, interval_hours
      ) VALUES (
        'legacy-review', '00008', 'standard', 'standard 5/20', 'correct',
        '2026-06-20T12:00:00.000Z', '2026-06-25T04:00:00.000Z', 72
      );
      DROP INDEX attempts_unclear_completed_at_idx;
      ALTER TABLE attempts DROP COLUMN unclear_updated_at;
      ALTER TABLE attempts DROP COLUMN unclear;
      DROP TABLE review_schedule_removals;
      PRAGMA user_version = 2;
    `);
    legacy.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      const generations = migrated.db
        .prepare("SELECT id, rating_generation FROM sprint_sessions ORDER BY id")
        .all()
        .map(sqliteRow);
      assert.deepEqual(generations, [
        { id: "current-active", rating_generation: 1 },
        { id: "current-generation", rating_generation: 1 },
        { id: "generation-zero", rating_generation: 0 },
        { id: "pre-reset", rating_generation: null }
      ]);
      assert.deepEqual(sqliteRow(migrated.db.prepare(
        "SELECT due_day, interval_days FROM review_queue WHERE puzzle_id = '00008'"
      ).get()), { due_day: "2026-06-21", interval_days: 2 });
      assert.deepEqual(sqliteRow(migrated.db.prepare(
        "SELECT next_due_day, interval_days FROM review_events WHERE id = 'legacy-review'"
      ).get()), { next_due_day: "2026-06-25", interval_days: 3 });
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite migrates the released iOS 1.0.0 database without losing user semantics", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-released-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    assert.equal(sha256(await readFile(RELEASED_V0_FIXTURE)), RELEASED_V0_SHA256);
    await copyFile(RELEASED_V0_FIXTURE, databasePath);

    const before = new DatabaseSync(databasePath);
    try {
      assert.equal(schemaVersion(before), 0);
      assert.equal(rowCount(before, "ratings"), 5);
      assert.equal(rowCount(before, "attempts"), 6);
      assert.equal(rowCount(before, "sprint_sessions"), 9);
    } finally {
      before.close();
    }

    const store = new SQLiteStore(databasePath);
    store.migrate();
    const service = new PracticeService(store);
    try {
      assert.equal(schemaVersionForStore(store), CURRENT_SCHEMA_VERSION);
      assert.equal(integrityResultForStore(store), "ok");
      assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);

      const ratingColumns = store.db.prepare("PRAGMA table_info(ratings)").all() as Array<{ name: string }>;
      assert.ok(ratingColumns.some((column) => column.name === "rating_deviation"));
      assert.ok(ratingColumns.some((column) => column.name === "volatility"));
      const attemptColumns = store.db.prepare("PRAGMA table_info(attempts)").all() as Array<{ name: string }>;
      assert.ok(attemptColumns.some((column) => column.name === "unclear"));
      assert.ok(attemptColumns.some((column) => column.name === "unclear_updated_at"));
      const sessionColumns = store.db.prepare("PRAGMA table_info(sprint_sessions)").all() as Array<{ name: string }>;
      assert.ok(sessionColumns.some((column) => column.name === "run_id"));
      assert.ok(sessionColumns.some((column) => column.name === "run_kind"));
      assert.ok(sessionColumns.some((column) => column.name === "run_name"));
      assert.deepEqual(service.listPracticeRuns().map((run) => ({
        name: run.name,
        mode: run.mode,
        ratingKey: run.ratingKey,
        themes: run.themes,
        homeOrder: run.homeOrder
      })), [
        {
          name: "Standard",
          mode: "standard",
          ratingKey: "standard 5/20",
          themes: undefined,
          homeOrder: 0
        },
        {
          name: "Arrow Duel",
          mode: "arrow_duel",
          ratingKey: "arrow_duel 5/30",
          themes: undefined,
          homeOrder: 1
        },
        {
          name: "Regular Puzzle 1",
          mode: "custom",
          ratingKey: "endgame custom 10/30",
          themes: ["endgame"],
          homeOrder: 2
        },
        {
          name: "Regular Puzzle 2",
          mode: "custom",
          ratingKey: "hangingPiece custom 5/20",
          themes: ["hangingPiece"],
          homeOrder: 3
        }
      ]);
      assert.equal(service.getRating("endgame custom 10/30").rating, 900);
      assert.equal(service.getRating("hangingPiece custom 5/20").rating, 805);
      assert.deepEqual(store.db.prepare("PRAGMA foreign_key_list(practice_runs)").all(), []);
      const reviewQueueColumns = store.db.prepare("PRAGMA table_info(review_queue)").all() as Array<{ name: string; notnull: number }>;
      assert.ok(reviewQueueColumns.some((column) => column.name === "due_day"));
      assert.ok(reviewQueueColumns.some((column) => column.name === "interval_days"));
      assert.ok(reviewQueueColumns.some((column) => column.name === "enrolled_at"));
      assert.equal(reviewQueueColumns.find((column) => column.name === "last_result")?.notnull, 0);
      assert.equal(reviewQueueColumns.find((column) => column.name === "last_reviewed_at")?.notnull, 0);
      assert.ok(!reviewQueueColumns.some((column) => column.name === "due_at"));
      assert.deepEqual(
        store.db.prepare("PRAGMA table_info(review_schedule_removals)").all().map((row) => (row as { name: string }).name),
        ["puzzle_id", "mode", "rating_key", "removed_at"]
      );
      assert.deepEqual(service.getRating("standard 5/20"), {
        key: "standard 5/20",
        generation: 1,
        rating: 710,
        ratingDeviation: 350,
        volatility: 0.06,
        games: 2
      });
      assert.deepEqual(service.getRating("arrow duel 5/30"), {
        key: "arrow duel 5/30",
        generation: 0,
        rating: 740,
        ratingDeviation: 350,
        volatility: 0.06,
        games: 1
      });
      assert.deepEqual(service.getSettings(), {
        appearance: "system",
        lightBoardTheme: "slate",
        darkBoardTheme: "graphite",
        pieceSet: "default",
        language: "system",
        sync: { iCloudEnabled: true },
        arrowDuel: { opponentReplyEnabled: true },
        gameReview: { autoAddRecommendedToReview: false, autoSyncCooldownMinutes: 10 },
        notifications: { reviewReminder: { mode: "fixed", fixedLocalTime: "20:30" } },
        moveFeedback: { soundEnabled: false, hapticsEnabled: true },
        premoveMode: "single",
        sprintGuides: {
          rulesSeen: false,
          activeSessionSeen: false,
          arrowDuelSeen: false,
          focusedRunSeen: false,
          arrowDuelReplyCueStage: 0
        },
        onboarding: {
          welcomeSeen: false,
          gamesGuideSeen: false,
          gameReviewGuideSeen: false
        }
      });
      assert.deepEqual(
        service.listSprintSessions().filter((session) => session.status === "active" || session.status === "paused").map((session) => ({
          id: session.id,
          status: session.status
        })),
        [
          { id: "legacy-standard-active", status: "active" },
          { id: "legacy-custom-paused", status: "paused" }
        ]
      );
      assert.deepEqual(service.listCustomSprintConfigs(), [
        {
          id: "legacy-custom-endgame",
          mode: "custom",
          ratingKey: "endgame custom 10/30",
          durationSeconds: 600,
          perPuzzleSeconds: 30,
          targetCorrect: 10,
          maxMistakes: 2,
          themes: ["endgame"],
          lastStartedAt: "2026-06-06T12:00:00.000Z",
          playCount: 1
        },
        {
          id: "legacy-custom-hanging",
          mode: "custom",
          ratingKey: "hangingPiece custom 5/20",
          durationSeconds: 300,
          perPuzzleSeconds: 20,
          targetCorrect: 5,
          maxMistakes: 3,
          themes: ["hangingPiece"],
          lastStartedAt: "2026-06-04T12:00:00.000Z",
          playCount: 3
        }
      ]);
      assert.deepEqual(
        service.getDueReviews("2026-06-12T00:00:00.000Z").map((review) => ({
          puzzleId: review.puzzleId,
          mode: review.mode,
          ratingKey: review.ratingKey,
          dueDay: review.dueDay
        })),
        [
          {
            puzzleId: "legacy-arrow",
            mode: "standard",
            ratingKey: "standard 5/20",
            dueDay: "2026-06-10"
          },
          {
            puzzleId: "legacy-arrow",
            mode: "arrow_duel",
            ratingKey: "arrow duel 5/30",
            dueDay: "2026-06-11"
          }
        ]
      );
      const migratedStandardHistory = service.getHistoryView({
        now: "2026-07-01T00:00:00.000Z",
        timeRange: "max",
        ratingKey: "standard 5/20"
      }).attempts;
      assert.deepEqual(
        migratedStandardHistory.map((attempt) => attempt.id),
        [
          "legacy-attempt-review-correct",
          "legacy-attempt-standard-wrong",
          "legacy-attempt-standard-correct"
        ]
      );
      assert.ok(
        migratedStandardHistory
          .filter((attempt) => attempt.source === "sprint")
          .every((attempt) => attempt.perPuzzleSeconds === 20)
      );
      assert.equal(
        migratedStandardHistory.find((attempt) => attempt.source === "scheduled_review")?.perPuzzleSeconds,
        undefined
      );
      assert.deepEqual(
        store.listAttempts({ mode: "arrow_duel" })[0]?.arrowDuelCandidateOrder,
        ["b2b1", "f2g3", "h6c1"]
      );
      assert.ok(store.listAttempts().every((attempt) => attempt.unclear !== true));
      assert.ok(store.listAttempts().every((attempt) => attempt.unclearUpdatedAt === undefined));
      assert.ok(service.listReviewQueue().every((review) => review.enrolledAt === undefined));

      service.saveSettings({
        appearance: "system",
        lightBoardTheme: "slate",
        darkBoardTheme: "graphite",
        pieceSet: "default",
        arrowDuel: { opponentReplyEnabled: true },
        sync: { iCloudEnabled: false },
        notifications: { reviewReminder: { mode: "off" } },
        moveFeedback: { soundEnabled: false, hapticsEnabled: true },
        premoveMode: "single",
        sprintGuides: {
          rulesSeen: true,
          activeSessionSeen: false,
          arrowDuelSeen: false,
          focusedRunSeen: false,
          arrowDuelReplyCueStage: 0
        }
      });
      service.recordReviewAttempt(
        {
          puzzleId: "legacy-standard",
          mode: "standard",
          ratingKey: "standard 5/20",
          result: "wrong",
          submittedMove: "e2e5",
          expectedMove: "e2e6",
          startedAt: "2026-07-01T12:00:00.000Z"
        },
        "2026-07-01T12:00:05.000Z"
      );
      assert.equal(store.listAttempts().length, 7);
      assert.deepEqual(service.getSettings().sync, { iCloudEnabled: false });
    } finally {
      store.close();
    }

    const afterWrite = databaseSnapshot(databasePath);
    const reopened = new SQLiteStore(databasePath);
    reopened.migrate();
    reopened.migrate();
    reopened.close();
    assert.deepEqual(databaseSnapshot(databasePath), afterWrite);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("released iOS 1.0.0 History survives when its legacy endgame Run has no indexed puzzles", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-legacy-run-pack-"));
  const databasePath = join(directory, "practice.sqlite");
  const packDb = legacyRunCompatibilityPack();
  try {
    await copyFile(RELEASED_V0_FIXTURE, databasePath);
    const userStore = new SQLiteStore(databasePath);
    userStore.migrate();
    try {
      const source = new SQLitePuzzlePackSource(
        new NodeSqliteDatabase(packDb),
        { arrowDuelEligibility: "all" }
      );
      const service = new PracticeService(
        new PackBackedPracticeStore(userStore, source)
      );
      const endgameRun = service.listPracticeRuns().find(
        (run) => run.themes?.includes("endgame")
      );
      const hangingPieceRun = service.listPracticeRuns().find(
        (run) => run.themes?.includes("hangingPiece")
      );
      assert.ok(endgameRun);
      assert.ok(hangingPieceRun);

      const historyQuery = {
        now: "2026-07-30T12:00:00.000Z",
        timeRange: "max" as const
      };
      const historyBefore = service.getHistoryView(historyQuery).attempts
        .map((attempt) => attempt.id);
      const sessionIdsBefore = service.listSprintSessions().map(
        (session) => session.id
      );
      assert.throws(
        () => service.startSprint({
          mode: "custom",
          practiceRunId: endgameRun.id
        }, "2026-07-30T12:00:00.000Z"),
        /No eligible puzzles/u
      );
      assert.deepEqual(
        service.getHistoryView(historyQuery).attempts.map(
          (attempt) => attempt.id
        ),
        historyBefore
      );
      assert.deepEqual(
        service.listSprintSessions().map((session) => session.id),
        sessionIdsBefore
      );

      const sprint = service.startSprint({
        mode: "custom",
        practiceRunId: hangingPieceRun.id
      }, "2026-07-30T12:01:00.000Z");
      assert.equal(sprint.currentPuzzle?.puzzle.id, "indexed-hanging-piece");
    } finally {
      userStore.close();
    }
  } finally {
    packDb.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite migrates the released iOS 1.2.1 database without losing user semantics", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-ios-121-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  let postMigrationAttemptId: string | undefined;
  try {
    assert.equal(
      sha256(await readFile(RELEASED_IOS_121_FIXTURE)),
      RELEASED_IOS_121_SHA256
    );
    await copyFile(RELEASED_IOS_121_FIXTURE, databasePath);

    const before = new DatabaseSync(databasePath);
    try {
      assert.equal(schemaVersion(before), 8);
      assert.equal(integrityResult(before), "ok");
      assert.deepEqual(before.prepare("PRAGMA foreign_key_check").all(), []);
      assert.deepEqual(
        computeSchemaSnapshot(new NodeSqliteDatabase(before)),
        await goldenSchemaSnapshot(8)
      );
      assert.equal(rowCount(before, "ratings"), 4);
      assert.equal(rowCount(before, "attempts"), 5);
      assert.equal(rowCount(before, "sprint_sessions"), 7);
      assert.equal(rowCount(before, "practice_runs"), 3);
      assert.equal(rowCount(before, "review_queue"), 2);
    } finally {
      before.close();
    }

    const store = new SQLiteStore(databasePath);
    store.migrate();
    const service = new PracticeService(store);
    try {
      assert.equal(schemaVersionForStore(store), CURRENT_SCHEMA_VERSION);
      assert.equal(integrityResultForStore(store), "ok");
      assert.deepEqual(store.db.prepare("PRAGMA foreign_key_check").all(), []);
      assert.deepEqual(
        computeSchemaSnapshot(store.db),
        await goldenSchemaSnapshot(CURRENT_SCHEMA_VERSION)
      );

      assert.deepEqual(service.getSettings(), {
        appearance: "system",
        lightBoardTheme: "slate",
        darkBoardTheme: "graphite",
        pieceSet: "default",
        language: "system",
        sync: { iCloudEnabled: false },
        arrowDuel: { opponentReplyEnabled: true },
        gameReview: { autoAddRecommendedToReview: false, autoSyncCooldownMinutes: 10 },
        notifications: {
          reviewReminder: { mode: "fixed", fixedLocalTime: "07:35" }
        },
        moveFeedback: { soundEnabled: false, hapticsEnabled: true },
        premoveMode: "single",
        sprintGuides: {
          rulesSeen: false,
          activeSessionSeen: false,
          arrowDuelSeen: false,
          focusedRunSeen: false,
          arrowDuelReplyCueStage: 0
        },
        onboarding: {
          welcomeSeen: false,
          gamesGuideSeen: false,
          gameReviewGuideSeen: false
        }
      });
      assert.deepEqual(service.getRating("standard 5/20"), {
        key: "standard 5/20",
        generation: 1,
        rating: 708,
        ratingDeviation: 84,
        volatility: 0.055,
        games: 2
      });
      assert.deepEqual(service.listCustomSprintConfigs(), [
        {
          id: "ios-121-custom-config",
          mode: "custom",
          ratingKey: "fork custom 7/25",
          durationSeconds: 420,
          perPuzzleSeconds: 25,
          targetCorrect: 7,
          maxMistakes: 2,
          themes: ["fork"],
          lastStartedAt: "2026-07-19T10:00:00.000Z",
          playCount: 3
        }
      ]);
      assert.deepEqual(
        service.listPracticeRuns().map((run) => ({
          id: run.id,
          name: run.name,
          ratingKey: run.ratingKey,
          perPuzzleSeconds: run.perPuzzleSeconds,
          puzzleTiming: run.puzzleTiming
        })),
        [
          {
            id: "standard",
            name: "Standard",
            ratingKey: "standard 5/20",
            perPuzzleSeconds: 20,
            puzzleTiming: { slowAfterSeconds: 40, timeoutAfterSeconds: 60 }
          },
          {
            id: "arrow-duel",
            name: "Arrow Duel",
            ratingKey: "arrow_duel 5/30",
            perPuzzleSeconds: 30,
            puzzleTiming: { slowAfterSeconds: 60, timeoutAfterSeconds: 90 }
          },
          {
            id: "ios-121-custom-run",
            name: "Fork Trainer",
            ratingKey: "fork custom 7/25",
            perPuzzleSeconds: 25,
            puzzleTiming: { slowAfterSeconds: 50, timeoutAfterSeconds: 75 }
          }
        ]
      );

      const standardHistory = service.getHistoryView({
        now: "2026-07-24T12:00:00.000Z",
        timeRange: "max",
        ratingKey: "standard 5/20"
      }).attempts;
      assert.deepEqual(
        standardHistory.map((attempt) => ({
          id: attempt.id,
          result: attempt.result,
          source: attempt.source,
          perPuzzleSeconds: attempt.perPuzzleSeconds,
          runId: attempt.runId,
          runName: attempt.runName,
          unclear: attempt.unclear
        })),
        [
          {
            id: "ios-121-review-correct",
            result: "correct",
            source: "scheduled_review",
            perPuzzleSeconds: undefined,
            runId: undefined,
            runName: undefined,
            unclear: false
          },
          {
            id: "ios-121-standard-wrong",
            result: "wrong",
            source: "sprint",
            perPuzzleSeconds: 20,
            runId: "standard",
            runName: "Standard",
            unclear: false
          },
          {
            id: "ios-121-standard-correct",
            result: "correct",
            source: "sprint",
            perPuzzleSeconds: 20,
            runId: "standard",
            runName: "Standard",
            unclear: true
          }
        ]
      );
      assert.deepEqual(
        service.listHistory({ mode: "arrow_duel" })[0]?.arrowDuelCandidateOrder,
        ["b2b1", "f2g3", "h6c1"]
      );
      assert.deepEqual(
        service.getDueReviews("2026-07-24T12:00:00.000Z").map((review) => ({
          puzzleId: review.puzzleId,
          mode: review.mode,
          ratingKey: review.ratingKey,
          dueDay: review.dueDay,
          enrolledAt: review.enrolledAt
        })),
        [
          {
            puzzleId: "ios-121-standard-puzzle",
            mode: "standard",
            ratingKey: "standard 5/20",
            dueDay: "2026-07-21",
            enrolledAt: undefined
          },
          {
            puzzleId: "ios-121-arrow-puzzle",
            mode: "arrow_duel",
            ratingKey: "arrow_duel 5/30",
            dueDay: "2026-07-22",
            enrolledAt: "2026-07-21T09:00:00.000Z"
          }
        ]
      );
      assert.deepEqual(
        service.listSprintSessions()
          .filter((session) => session.status === "active" || session.status === "paused")
          .map((session) => ({ id: session.id, status: session.status, run: session.run })),
        [
          {
            id: "ios-121-custom-paused",
            status: "paused",
            run: {
              id: "ios-121-custom-run",
              kind: "custom",
              name: "Fork Trainer"
            }
          },
          {
            id: "ios-121-standard-active",
            status: "active",
            run: { id: "standard", kind: "standard", name: "Standard" }
          }
        ]
      );
      assert.deepEqual(
        service.getPracticeProgressSummary(
          Date.parse("2026-07-24T12:00:00.000Z"),
          "standard 5/20"
        ),
        {
          correctThisWeek: 2,
          accuracyThisWeek: 67,
          ratingDeltaThisWeek: 8,
          wrongThisWeek: 1,
          netThisWeek: 1
        }
      );
      assert.deepEqual(
        service.getSprintResultSummary({
          id: "ios-121-standard-failed",
          correctCount: 0,
          mistakeCount: 1
        }),
        {
          accuracyPercent: 0,
          attemptCount: 1,
          unclear: {
            slowMarkedCount: 0,
            timedOutMarkedCount: 0,
            userMarkedCount: 0
          },
          review: {
            addedCount: 1,
            mistakeCount: 1,
            timedOutCount: 0
          }
        }
      );

      const postMigrationAttempt = service.recordReviewAttempt(
        {
          puzzleId: "ios-121-custom-puzzle",
          mode: "custom",
          ratingKey: "fork custom 7/25",
          result: "wrong",
          submittedMove: "c2c4",
          expectedMove: "c2c3",
          startedAt: "2026-07-24T12:10:00.000Z"
        },
        "2026-07-24T12:10:05.000Z"
      );
      postMigrationAttemptId = postMigrationAttempt.attempt.id;
      service.saveSettings({
        ...service.getSettings(),
        moveFeedback: { soundEnabled: false, hapticsEnabled: true },
        premoveMode: "single",
        sprintGuides: {
          rulesSeen: true,
          activeSessionSeen: true,
          arrowDuelSeen: false,
          focusedRunSeen: true,
          arrowDuelReplyCueStage: 2
        }
      });
      assert.equal(service.listHistory().length, 6);
      assert.equal(service.getSettings().moveFeedback.soundEnabled, false);
    } finally {
      store.close();
    }

    const afterWrite = databaseSnapshot(databasePath);
    const reopened = new SQLiteStore(databasePath);
    reopened.migrate();
    reopened.migrate();
    const reopenedService = new PracticeService(reopened);
    assert.equal(reopenedService.listHistory().length, 6);
    assert.equal(
      reopenedService.getHistoryAttempt(postMigrationAttemptId ?? assert.fail("expected a post-migration write"))?.result,
      "wrong"
    );
    assert.deepEqual(reopenedService.getSettings().sprintGuides, {
      rulesSeen: true,
      activeSessionSeen: true,
      arrowDuelSeen: false,
      focusedRunSeen: true,
      arrowDuelReplyCueStage: 2
    });
    reopened.close();
    assert.deepEqual(databaseSnapshot(databasePath), afterWrite);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite migration rolls back schema, data, and version after an injected failure", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-failed-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const nativeDb = new DatabaseSync(databasePath);
    nativeDb.exec(`
      CREATE TABLE ratings (
        key TEXT NOT NULL,
        generation INTEGER NOT NULL,
        rating INTEGER NOT NULL,
        games INTEGER NOT NULL,
        PRIMARY KEY (key, generation)
      );
      INSERT INTO ratings (key, generation, rating, games)
      VALUES ('standard 5/20', 0, 900, 4);
    `);
    const delegate = new NodeSqliteDatabase(nativeDb);
    let injected = false;
    const failingDb: SyncSqliteDatabase = {
      exec(sql) {
        delegate.exec(sql);
        if (!injected && sql.startsWith("PRAGMA user_version =")) {
          injected = true;
          throw new Error("injected migration failure");
        }
      },
      prepare(sql) {
        return delegate.prepare(sql);
      }
    };
    const store = new SyncSQLiteStore(failingDb, { randomId: () => "migration-test-id" });

    assert.throws(() => store.migrate(), /injected migration failure/);
    assert.equal(schemaVersion(nativeDb), 0);
    assert.deepEqual(
      nativeDb.prepare("SELECT key, generation, rating, games FROM ratings").all().map(sqliteRow),
      [{ key: "standard 5/20", generation: 0, rating: 900, games: 4 }]
    );
    assert.deepEqual(
      nativeDb.prepare("PRAGMA table_info(ratings)").all().map((row) => (row as { name: string }).name),
      ["key", "generation", "rating", "games"]
    );
    assert.equal(
      (nativeDb.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'attempts'").get() as { count: number }).count,
      0
    );
    nativeDb.close();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite rejects an unsupported future schema without changing its data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-future-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const future = new DatabaseSync(databasePath);
    future.exec(`
      CREATE TABLE future_data (id TEXT PRIMARY KEY, value TEXT NOT NULL);
      INSERT INTO future_data (id, value) VALUES ('keep-me', 'future-value');
      PRAGMA user_version = ${CURRENT_SCHEMA_VERSION + 1};
    `);
    future.close();

    const store = new SQLiteStore(databasePath);
    assert.throws(
      () => store.migrate(),
      new RegExp(`schema version ${CURRENT_SCHEMA_VERSION + 1} is newer than supported version ${CURRENT_SCHEMA_VERSION}`)
    );
    store.close();

    const verified = new DatabaseSync(databasePath);
    try {
      assert.equal(schemaVersion(verified), CURRENT_SCHEMA_VERSION + 1);
      assert.deepEqual(
        verified.prepare("SELECT id, value FROM future_data").all().map(sqliteRow),
        [{ id: "keep-me", value: "future-value" }]
      );
      assert.equal(
        (verified.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'ratings'").get() as { count: number }).count,
        0
      );
    } finally {
      verified.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite migrates a large released-schema history without dropping attempts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-large-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    await copyFile(RELEASED_V0_FIXTURE, databasePath);
    const legacy = new DatabaseSync(databasePath);
    legacy.exec("BEGIN IMMEDIATE");
    try {
      const insert = legacy.prepare(`
        INSERT INTO attempts (
          id,
          source,
          session_id,
          puzzle_id,
          mode,
          rating_key,
          result,
          submitted_move,
          expected_move,
          started_at,
          completed_at,
          rating_before,
          rating_after,
          arrow_duel_candidate_order_json
        ) VALUES (?, 'sprint', 'legacy-standard-latest', 'legacy-standard', 'standard',
          'standard 5/20', 'correct', 'e2e6', 'e2e6', ?, ?, 710, NULL, NULL)
      `);
      for (let index = 0; index < 10_000; index += 1) {
        const timestamp = new Date(Date.UTC(2025, 0, 1, 0, 0, index)).toISOString();
        insert.run(`large-attempt-${index.toString().padStart(5, "0")}`, timestamp, timestamp);
      }
      legacy.exec("COMMIT");
    } catch (error) {
      legacy.exec("ROLLBACK");
      throw error;
    } finally {
      legacy.close();
    }

    const store = new SQLiteStore(databasePath);
    store.migrate();
    store.close();

    const verified = new DatabaseSync(databasePath);
    try {
      assert.equal(schemaVersion(verified), CURRENT_SCHEMA_VERSION);
      assert.equal(rowCount(verified, "attempts"), 10_006);
      assert.equal(integrityResult(verified), "ok");
      assert.deepEqual(verified.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      verified.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite schema at the current version matches the committed golden snapshot", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-schema-snapshot-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const store = new SQLiteStore(databasePath);
    store.migrate();
    const snapshot = computeSchemaSnapshot(store.db);
    store.close();

    assert.deepEqual(snapshot, await goldenSchemaSnapshot(CURRENT_SCHEMA_VERSION));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite current schema preserves v15 attempts and admits Incomplete without a submitted move", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v16-incomplete-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    const setupService = new PracticeService(setupStore);
    setupService.loadFixturePuzzles(await loadFixturePuzzles());
    setupService.setPuzzleSelectionScopeIds(["00008"]);
    const started = setupService.startSprint({
      mode: "standard",
      practiceRunId: "standard",
      targetCorrect: 2,
      puzzleSelectionSeed: "v15-to-v16"
    }, "2026-07-31T00:00:00.000Z");
    const puzzleId = started.currentPuzzle?.puzzle.id ?? assert.fail("expected active puzzle");
    const legacyAttempt: AttemptEvent = {
      id: "v15-correct-attempt",
      source: "sprint",
      sessionId: started.id,
      puzzleId,
      mode: started.config.mode,
      ratingKey: started.config.ratingKey,
      result: "correct",
      submittedMove: "e6e7",
      expectedMove: "e6e7",
      startedAt: started.startedAt,
      completedAt: "2026-07-31T00:00:05.000Z",
      elapsedMs: 5_000,
      ratingBefore: started.ratingBefore
    };
    setupStore.recordAttempt(legacyAttempt);

    const currentAttemptSql = (setupStore.db.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attempts'"
    ).get() as { sql: string }).sql;
    const v15AttemptSql = currentAttemptSql
      .replace('CREATE TABLE "attempts"', "CREATE TABLE attempts_v15")
      .replace("result IN ('timed_out', 'incomplete')", "result = 'timed_out'")
      .replace("result NOT IN ('timed_out', 'incomplete')", "result <> 'timed_out'");
    setupStore.transaction(() => {
      setupStore.db.exec(v15AttemptSql);
      setupStore.db.exec("INSERT INTO attempts_v15 SELECT * FROM attempts");
      setupStore.db.exec("DROP TABLE attempts");
      setupStore.db.exec("ALTER TABLE attempts_v15 RENAME TO attempts");
      setupStore.db.exec(`
        CREATE INDEX attempts_completed_at_id_idx
          ON attempts(completed_at DESC, id DESC);
        CREATE INDEX attempts_rating_key_completed_at_id_idx
          ON attempts(rating_key, completed_at DESC, id DESC);
        CREATE INDEX attempts_session_result_completed_at_id_idx
          ON attempts(session_id, result, completed_at DESC, id DESC);
        CREATE INDEX attempts_puzzle_id_completed_at_id_idx
          ON attempts(puzzle_id, completed_at DESC, id DESC);
        CREATE INDEX attempts_unclear_completed_at_idx
          ON attempts(unclear, completed_at DESC);
        PRAGMA user_version = 15;
      `);
    });
    setupStore.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
      assert.equal(migrated.listAttempts()[0]?.id, legacyAttempt.id);
      const incomplete: AttemptEvent = {
        id: "v16-incomplete-attempt",
        source: legacyAttempt.source,
        sessionId: legacyAttempt.sessionId,
        puzzleId: legacyAttempt.puzzleId,
        mode: legacyAttempt.mode,
        ratingKey: legacyAttempt.ratingKey,
        result: "incomplete",
        expectedMove: legacyAttempt.expectedMove,
        startedAt: legacyAttempt.startedAt,
        completedAt: "2026-07-31T00:00:10.000Z",
        elapsedMs: 10_000,
        ratingBefore: legacyAttempt.ratingBefore,
        unclear: true,
        unclearUpdatedAt: "2026-07-31T00:00:10.000Z"
      };
      assert.doesNotThrow(() => migrated.recordAttempt(incomplete));
      assert.equal(migrated.listAttempts({ result: "incomplete" })[0]?.submittedMove, undefined);
      assert.throws(
        () => migrated.recordAttempt({
          ...incomplete,
          id: "v16-invalid-incomplete-attempt",
          submittedMove: "e6e7"
        }),
        /constraint/i
      );
      assert.deepEqual(migrated.db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v17 defaults legacy Arrow Duel Runs to ten seconds and v18 allows thirty", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v17-opponent-reply-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    setup.db.exec(`
      ALTER TABLE practice_runs DROP COLUMN opponent_reply_enabled;
      ALTER TABLE practice_runs DROP COLUMN opponent_reply_seconds;
      PRAGMA user_version = 16;
    `);
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      const standard = migrated.listPracticeRuns().find((run) => run.id === "standard");
      const arrowDuel = migrated.listPracticeRuns().find((run) => run.id === "arrow-duel");
      assert.equal(standard?.opponentReply, undefined);
      assert.deepEqual(arrowDuel?.opponentReply, {
        enabled: true,
        seconds: 10
      });
      assert.doesNotThrow(() => {
        migrated.db.prepare(
          "UPDATE practice_runs SET opponent_reply_seconds = ? WHERE id = ?"
        ).run(30, "arrow-duel");
      });
      assert.throws(() => {
        migrated.db.prepare(
          "UPDATE practice_runs SET opponent_reply_seconds = ? WHERE id = ?"
        ).run(31, "arrow-duel");
      }, /constraint/i);
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
      assert.equal(integrityResultForStore(migrated), "ok");
      assert.deepEqual(migrated.db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v18 preserves an existing v17 opponent reply duration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v18-opponent-reply-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    setup.db.prepare(
      "UPDATE practice_runs SET opponent_reply_seconds = ? WHERE id = ?"
    ).run(5, "arrow-duel");
    setup.db.exec("PRAGMA user_version = 17");
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      const arrowDuel = migrated.listPracticeRuns().find((run) => run.id === "arrow-duel");
      assert.deepEqual(arrowDuel?.opponentReply, {
        enabled: true,
        seconds: 5
      });
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
      assert.equal(integrityResultForStore(migrated), "ok");
      assert.deepEqual(migrated.db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v19 defaults legacy reply-cue familiarity and persists later progress", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v19-reply-cue-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    setup.db.exec(`
      ALTER TABLE app_settings DROP COLUMN sprint_arrow_duel_reply_cue_stage;
      PRAGMA user_version = 18;
    `);
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      assert.equal(migrated.getSettings().sprintGuides.arrowDuelReplyCueStage, 0);
      migrated.saveSettings({
        ...migrated.getSettings(),
        sprintGuides: {
          ...migrated.getSettings().sprintGuides,
          arrowDuelReplyCueStage: 2
        }
      });
      assert.throws(() => {
        migrated.db.prepare(
          "UPDATE app_settings SET sprint_arrow_duel_reply_cue_stage = 4 WHERE id = 'default'"
        ).run();
      }, /constraint/i);
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
    } finally {
      migrated.close();
    }

    const reopened = new SQLiteStore(databasePath);
    reopened.migrate();
    try {
      assert.equal(reopened.getSettings().sprintGuides.arrowDuelReplyCueStage, 2);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v20 seeds the V2 outbox and commits business writes with their outbox entries", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v20-sync-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    setup.getSettings();
    const triggers = setup.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'progress_v2_%' ORDER BY name"
    ).all() as Array<{ name: string }>;
    for (const trigger of triggers) {
      setup.db.exec(`DROP TRIGGER ${trigger.name}`);
    }
    setup.db.exec(`
      DROP TABLE progress_v2_outbox;
      DROP TABLE progress_v2_tombstones;
      DROP TABLE progress_v2_sync_state;
      PRAGMA user_version = 19;
    `);
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
      assert.deepEqual(
        (migrated.db.prepare(
          "SELECT kind FROM progress_v2_outbox GROUP BY kind ORDER BY kind"
        ).all() as Array<{ kind: string }>).map((row) => row.kind),
        ["manifest", "practice_run", "preferences"]
      );
      const beforeOutbox = rowCountForStore(migrated, "progress_v2_outbox");
      assert.throws(() => {
        migrated.transaction(() => {
          migrated.saveRating({
            key: "rollback 5/20",
            generation: 0,
            rating: 777,
            games: 0
          });
          throw new Error("forced V2 write rollback");
        });
      }, /forced V2 write rollback/);
      assert.equal(
        (migrated.db.prepare("SELECT COUNT(*) AS count FROM ratings WHERE key = 'rollback 5/20'").get() as { count: number }).count,
        0
      );
      assert.equal(rowCountForStore(migrated, "progress_v2_outbox"), beforeOutbox);

      migrated.saveRating({
        key: "committed 5/20",
        generation: 0,
        rating: 888,
        games: 0
      });
      assert.deepEqual(
        migrated.db.prepare(
          "SELECT kind, entity_key FROM progress_v2_outbox WHERE kind = 'rating'"
        ).all().map(sqliteRow),
        [{ kind: "rating", entity_key: "committed 5/20\u001f0" }]
      );
      assert.equal(integrityResultForStore(migrated), "ok");
      assert.deepEqual(migrated.db.prepare("PRAGMA foreign_key_check").all(), []);
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite repairs an early v20 outbox without losing pending work", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v20-outbox-repair-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    const triggers = setup.db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'progress_v2_%' ORDER BY name"
    ).all() as Array<{ name: string }>;
    for (const trigger of triggers) {
      setup.db.exec(`DROP TRIGGER ${trigger.name}`);
    }
    setup.db.exec(`
      ALTER TABLE progress_v2_outbox RENAME TO progress_v2_outbox_with_revision;
      CREATE TABLE progress_v2_outbox (
        kind TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        enqueued_at TEXT NOT NULL,
        PRIMARY KEY (kind, entity_key)
      );
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      SELECT kind, entity_key, enqueued_at FROM progress_v2_outbox_with_revision;
      DROP TABLE progress_v2_outbox_with_revision;
      PRAGMA user_version = 20;
    `);
    const pendingBefore = rowCountForStore(setup, "progress_v2_outbox");
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      assert.equal(rowCountForStore(migrated, "progress_v2_outbox"), pendingBefore);
      assert.equal(
        (migrated.db.prepare(
          "SELECT revision FROM progress_v2_outbox WHERE kind = 'manifest' AND entity_key = 'default'"
        ).get() as { revision: number }).revision,
        1
      );
      migrated.saveRating({
        key: "revision 5/20",
        generation: 0,
        rating: 800,
        games: 0
      });
      migrated.saveRating({
        key: "revision 5/20",
        generation: 0,
        rating: 825,
        games: 0
      });
      assert.equal(
        (migrated.db.prepare(
          "SELECT revision FROM progress_v2_outbox WHERE kind = 'rating' AND entity_key = ?"
        ).get("revision 5/20\u001f0") as { revision: number }).revision,
        2
      );
      assert.equal(integrityResultForStore(migrated), "ok");
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v21 defaults the global Arrow Duel reply preference on and persists later opt-out", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v21-opponent-reply-setting-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    setup.getSettings();
    setup.db.exec(`
      ALTER TABLE app_settings DROP COLUMN arrow_duel_opponent_reply_enabled;
      PRAGMA user_version = 20;
    `);
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      assert.equal(migrated.getSettings().arrowDuel.opponentReplyEnabled, true);
      migrated.saveSettings({
        ...migrated.getSettings(),
        arrowDuel: { opponentReplyEnabled: false }
      });
      assert.throws(() => {
        migrated.db.prepare(
          "UPDATE app_settings SET arrow_duel_opponent_reply_enabled = 2 WHERE id = 'default'"
        ).run();
      }, /constraint/i);
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
    } finally {
      migrated.close();
    }

    const reopened = new SQLiteStore(databasePath);
    reopened.migrate();
    try {
      assert.equal(reopened.getSettings().arrowDuel.opponentReplyEnabled, false);
    } finally {
      reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v22 adds device-local Survival resume, best, and preference storage", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v22-survival-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setup = new SQLiteStore(databasePath);
    setup.migrate();
    setup.db.exec(`
      DROP INDEX sprint_sessions_survival_resume_idx;
      DROP TABLE survival_bests;
      DROP TABLE survival_preferences;
      ALTER TABLE sprint_sessions DROP COLUMN resume_json;
      PRAGMA user_version = 21;
    `);
    setup.close();

    const migrated = new SQLiteStore(databasePath);
    migrated.migrate();
    try {
      assert.equal(
        (migrated.db.prepare(
          "SELECT COUNT(*) AS count FROM survival_preferences WHERE singleton_id = 1 AND guide_seen = 0"
        ).get() as { count: number }).count,
        1
      );
      assert.equal(
        (migrated.db.prepare(
          "SELECT COUNT(*) AS count FROM pragma_table_info('sprint_sessions') WHERE name = 'resume_json'"
        ).get() as { count: number }).count,
        1
      );
      assert.equal(schemaVersionForStore(migrated), CURRENT_SCHEMA_VERSION);
      assert.equal(integrityResultForStore(migrated), "ok");
    } finally {
      migrated.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v14 applies the quiet move-feedback default once", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-quiet-feedback-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    const setupService = new PracticeService(setupStore);
    setupService.saveSettings({
      ...setupService.getSettings(),
      moveFeedback: {
        soundEnabled: true,
        hapticsEnabled: true
      }
    });
    setupStore.db.exec("PRAGMA user_version = 13");
    setupStore.close();

    const migratedStore = new SQLiteStore(databasePath);
    migratedStore.migrate();
    const migratedService = new PracticeService(migratedStore);
    try {
      assert.deepEqual(migratedService.getSettings().moveFeedback, {
        soundEnabled: false,
        hapticsEnabled: true
      });
      migratedService.saveSettings({
        ...migratedService.getSettings(),
        moveFeedback: {
          soundEnabled: true,
          hapticsEnabled: true
        }
      });
    } finally {
      migratedStore.close();
    }

    const reopenedStore = new SQLiteStore(databasePath);
    reopenedStore.migrate();
    try {
      assert.deepEqual(new PracticeService(reopenedStore).getSettings().moveFeedback, {
        soundEnabled: true,
        hapticsEnabled: true
      });
    } finally {
      reopenedStore.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite repairs divergent timing schemas that omitted move feedback columns", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-divergent-timing-schema-"));
  try {
    for (const divergentVersion of [CURRENT_SCHEMA_VERSION - 1, CURRENT_SCHEMA_VERSION]) {
      const databasePath = join(directory, `practice-v${divergentVersion}.sqlite`);
      const initialStore = new SQLiteStore(databasePath);
      initialStore.migrate();
      const initialService = new PracticeService(initialStore);
      initialService.getSettings();
      initialStore.close();

      const divergentDatabase = new DatabaseSync(databasePath);
      divergentDatabase.exec(`
        DROP TRIGGER progress_v2_settings_insert;
        DROP TRIGGER progress_v2_settings_update;
        ALTER TABLE app_settings DROP COLUMN move_feedback_sound_enabled;
        ALTER TABLE app_settings DROP COLUMN move_feedback_haptics_enabled;
        PRAGMA user_version = ${divergentVersion};
      `);
      divergentDatabase.close();

      const repairedStore = new SQLiteStore(databasePath);
      repairedStore.migrate();
      const repairedService = new PracticeService(repairedStore);
      try {
        assert.deepEqual(repairedService.getSettings().moveFeedback, {
          soundEnabled: false,
          hapticsEnabled: true
        });
        assert.doesNotThrow(() => {
          repairedService.saveSettings({
            ...repairedService.getSettings(),
            moveFeedback: {
              soundEnabled: false,
              hapticsEnabled: true
            }
          });
        });
        assert.deepEqual(repairedService.getSettings().moveFeedback, {
          soundEnabled: false,
          hapticsEnabled: true
        });
      } finally {
        repairedStore.close();
      }

      const repairedDatabase = new DatabaseSync(databasePath);
      try {
        assert.equal(schemaVersion(repairedDatabase), CURRENT_SCHEMA_VERSION);
        assert.equal(integrityResult(repairedDatabase), "ok");
        assert.deepEqual(repairedDatabase.prepare("PRAGMA foreign_key_check").all(), []);
        const columns = repairedDatabase.prepare("PRAGMA table_info(app_settings)").all() as Array<{ name: string }>;
        assert.ok(columns.some((column) => column.name === "move_feedback_sound_enabled"));
        assert.ok(columns.some((column) => column.name === "move_feedback_haptics_enabled"));
      } finally {
        repairedDatabase.close();
      }

      const reopenedStore = new SQLiteStore(databasePath);
      reopenedStore.migrate();
      const reopenedService = new PracticeService(reopenedStore);
      try {
        assert.deepEqual(reopenedService.getSettings().moveFeedback, {
          soundEnabled: false,
          hapticsEnabled: true
        });
      } finally {
        reopenedStore.close();
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite schema after migrating the released iOS 1.0.0 database matches the fresh-install golden snapshot", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-schema-snapshot-legacy-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    await copyFile(RELEASED_V0_FIXTURE, databasePath);

    const store = new SQLiteStore(databasePath);
    store.migrate();
    const snapshot = computeSchemaSnapshot(store.db);
    store.close();

    assert.deepEqual(
      snapshot,
      await goldenSchemaSnapshot(CURRENT_SCHEMA_VERSION),
      "a legacy database migrated to the current version must end up with the exact same table shape as a fresh install; " +
        "if this fails after an intentional schema change, add a new migration and a new golden snapshot instead of editing this one"
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function goldenSchemaSnapshot(version: number): Promise<SchemaSnapshot> {
  const contents = await readFile(join(GOLDEN_SCHEMA_SNAPSHOTS_DIR, `v${version}.json`), "utf8");
  return JSON.parse(contents) as SchemaSnapshot;
}

async function loadFixturePuzzles(): Promise<Puzzle[]> {
  return JSON.parse(await readFile(PUZZLE_FIXTURE, "utf8")) as Puzzle[];
}

function sha256(contents: Uint8Array): string {
  return createHash("sha256").update(contents).digest("hex");
}

function schemaVersion(db: DatabaseSync): number {
  return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function schemaVersionForStore(store: SQLiteStore): number {
  return (store.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
}

function integrityResult(db: DatabaseSync): string {
  return (db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
}

function integrityResultForStore(store: SQLiteStore): string {
  return (store.db.prepare("PRAGMA integrity_check").get() as { integrity_check: string }).integrity_check;
}

function rowCount(db: DatabaseSync, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

function rowCountForStore(store: SQLiteStore, table: string): number {
  return (store.db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count;
}

function rowName(row: unknown): string {
  return (row as { name: string }).name;
}

function sqliteRow(row: unknown): Record<string, unknown> {
  return { ...(row as Record<string, unknown>) };
}

function databaseSnapshot(databasePath: string): unknown {
  const db = new DatabaseSync(databasePath);
  try {
    return {
      version: schemaVersion(db),
      schema: db
        .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name")
        .all()
        .map(sqliteRow),
      rows: Object.fromEntries(
        SNAPSHOT_TABLES.map((table) => [
          table,
          db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all().map(sqliteRow)
        ])
      )
    };
  } finally {
    db.close();
  }
}

function legacyRunCompatibilityPack(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE puzzles (
      id TEXT PRIMARY KEY,
      initial_fen TEXT NOT NULL,
      solution_moves TEXT NOT NULL,
      rating INTEGER NOT NULL,
      rating_deviation INTEGER NOT NULL,
      stockfish_eval REAL NOT NULL,
      stockfish_bestmove TEXT NOT NULL,
      stockfish_eval_after_first_move REAL NOT NULL
    );
    CREATE TABLE themes (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE
    );
    CREATE TABLE puzzle_themes (
      puzzle_id TEXT NOT NULL,
      theme_id INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      PRIMARY KEY (puzzle_id, theme_id)
    ) WITHOUT ROWID;
    CREATE INDEX puzzles_rating_idx ON puzzles(rating, id);
    CREATE INDEX puzzle_themes_theme_rating_idx
      ON puzzle_themes(theme_id, rating, puzzle_id);
    INSERT INTO themes (id, name) VALUES
      (20, 'endgame'),
      (25, 'hangingPiece');
    INSERT INTO puzzles (
      id,
      initial_fen,
      solution_moves,
      rating,
      rating_deviation,
      stockfish_eval,
      stockfish_bestmove,
      stockfish_eval_after_first_move
    ) VALUES (
      'indexed-hanging-piece',
      'r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - -',
      'f2g3 e6e7 b2b1 b3c1 b1c1 h6c1',
      805,
      77,
      -450,
      'b2b1',
      683
    );
    INSERT INTO puzzle_themes (puzzle_id, theme_id, rating)
    VALUES ('indexed-hanging-piece', 25, 805);
  `);
  return db;
}

test("SQLite v23 adds the appearance override and keeps existing settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-appearance-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    const setupService = new PracticeService(setupStore);
    setupService.saveSettings({
      ...setupService.getSettings(),
      moveFeedback: { soundEnabled: true, hapticsEnabled: false },
      notifications: { reviewReminder: { mode: "fixed", fixedLocalTime: "07:30" } }
    });
    // Rebuild the schema-v22 shape: no appearance column.
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN appearance");
    setupStore.db.exec("PRAGMA user_version = 22");
    setupStore.close();

    const migratedStore = new SQLiteStore(databasePath);
    migratedStore.migrate();
    const migratedService = new PracticeService(migratedStore);
    try {
      const settings = migratedService.getSettings();
      assert.equal(settings.appearance, "system");
      assert.deepEqual(settings.moveFeedback, { soundEnabled: true, hapticsEnabled: false });
      assert.deepEqual(settings.notifications.reviewReminder, { mode: "fixed", fixedLocalTime: "07:30" });
      migratedService.saveSettings({ ...settings, appearance: "dark" });
    } finally {
      migratedStore.close();
    }

    const reopenedStore = new SQLiteStore(databasePath);
    reopenedStore.migrate();
    try {
      assert.equal(
        (reopenedStore.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version,
        CURRENT_SCHEMA_VERSION
      );
      assert.equal(new PracticeService(reopenedStore).getSettings().appearance, "dark");
    } finally {
      reopenedStore.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v24 adds the What's New seen version, leaves it unrecorded and keeps existing settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-whats-new-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    const setupService = new PracticeService(setupStore);
    setupService.saveSettings({
      ...setupService.getSettings(),
      appearance: "dark",
      moveFeedback: { soundEnabled: true, hapticsEnabled: false },
      notifications: { reviewReminder: { mode: "fixed", fixedLocalTime: "07:30" } }
    });
    // Rebuild the schema-v23 shape: no seen-version column.
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN whats_new_seen_version");
    setupStore.db.exec("PRAGMA user_version = 23");
    setupStore.close();

    const migratedStore = new SQLiteStore(databasePath);
    migratedStore.migrate();
    const migratedService = new PracticeService(migratedStore);
    try {
      const settings = migratedService.getSettings();
      assert.equal(settings.whatsNewSeenVersion, undefined);
      assert.equal(settings.appearance, "dark");
      assert.deepEqual(settings.moveFeedback, { soundEnabled: true, hapticsEnabled: false });
      assert.deepEqual(settings.notifications.reviewReminder, { mode: "fixed", fixedLocalTime: "07:30" });
      migratedService.saveSettings({ ...settings, whatsNewSeenVersion: "1.6.0" });
    } finally {
      migratedStore.close();
    }

    const reopenedStore = new SQLiteStore(databasePath);
    reopenedStore.migrate();
    try {
      assert.equal(schemaVersionForStore(reopenedStore), CURRENT_SCHEMA_VERSION);
      assert.equal(new PracticeService(reopenedStore).getSettings().whatsNewSeenVersion, "1.6.0");
    } finally {
      reopenedStore.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v25 adds device-local board themes and piece set with default values and no sync outbox write", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-board-theme-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    const setupService = new PracticeService(setupStore);
    setupService.saveSettings({
      ...setupService.getSettings(),
      appearance: "dark",
      whatsNewSeenVersion: "1.6.0",
      moveFeedback: { soundEnabled: true, hapticsEnabled: false },
      notifications: { reviewReminder: { mode: "fixed", fixedLocalTime: "07:30" } }
    });
    setupStore.db.exec("DELETE FROM progress_v2_outbox");
    // Rebuild the schema-v24 shape: drop v25 and v26 columns.
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN light_board_theme");
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN dark_board_theme");
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN piece_set");
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN language");
    setupStore.db.exec("PRAGMA user_version = 24");
    setupStore.close();

    const migratedStore = new SQLiteStore(databasePath);
    migratedStore.migrate();
    const migratedService = new PracticeService(migratedStore);
    try {
      const settings = migratedService.getSettings();
      assert.equal(settings.lightBoardTheme, "slate");
      assert.equal(settings.darkBoardTheme, "graphite");
      assert.equal(settings.pieceSet, "default");
      assert.equal(settings.language, "system");
      assert.equal(settings.appearance, "dark");
      assert.equal(settings.whatsNewSeenVersion, "1.6.0");
      assert.deepEqual(settings.moveFeedback, { soundEnabled: true, hapticsEnabled: false });
      assert.deepEqual(settings.notifications.reviewReminder, { mode: "fixed", fixedLocalTime: "07:30" });

      migratedService.saveSettings({
        ...settings,
        lightBoardTheme: "brown",
        darkBoardTheme: "forest",
        pieceSet: "merida"
      });
      const outbox = migratedStore.db
        .prepare("SELECT kind, entity_key FROM progress_v2_outbox")
        .all();
      assert.deepEqual(outbox, []);
    } finally {
      migratedStore.close();
    }

    const reopenedStore = new SQLiteStore(databasePath);
    reopenedStore.migrate();
    try {
      assert.equal(schemaVersionForStore(reopenedStore), CURRENT_SCHEMA_VERSION);
      const persisted = new PracticeService(reopenedStore).getSettings();
      assert.equal(persisted.lightBoardTheme, "brown");
      assert.equal(persisted.darkBoardTheme, "forest");
      assert.equal(persisted.pieceSet, "merida");
    } finally {
      reopenedStore.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v26 adds device-local language preference without touching ProgressV2 outbox", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-language-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    const setupService = new PracticeService(setupStore);
    setupService.saveSettings({
      ...setupService.getSettings(),
      appearance: "dark",
      lightBoardTheme: "brown",
      darkBoardTheme: "forest",
      pieceSet: "merida",
      whatsNewSeenVersion: "1.6.0",
      moveFeedback: { soundEnabled: true, hapticsEnabled: false },
      notifications: { reviewReminder: { mode: "fixed", fixedLocalTime: "07:30" } }
    });
    setupStore.db.exec("DELETE FROM progress_v2_outbox");
    // Rebuild the schema-v25 shape: no language column.
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN language");
    setupStore.db.exec("PRAGMA user_version = 25");
    setupStore.close();

    const migratedStore = new SQLiteStore(databasePath);
    migratedStore.migrate();
    const migratedService = new PracticeService(migratedStore);
    try {
      const settings = migratedService.getSettings();
      assert.equal(settings.language, "system");
      assert.equal(settings.appearance, "dark");
      assert.equal(settings.lightBoardTheme, "brown");
      assert.equal(settings.darkBoardTheme, "forest");
      assert.equal(settings.pieceSet, "merida");
      assert.equal(settings.whatsNewSeenVersion, "1.6.0");
      assert.deepEqual(settings.moveFeedback, { soundEnabled: true, hapticsEnabled: false });
      assert.deepEqual(settings.notifications.reviewReminder, { mode: "fixed", fixedLocalTime: "07:30" });
      migratedService.saveSettings({ ...settings, language: "de" });
      // Changing language must remain device-local and must not stage a ProgressV2 preferences upload.
      const outbox = migratedStore.db
        .prepare("SELECT kind FROM progress_v2_outbox WHERE kind = 'preferences'")
        .all();
      assert.deepEqual(outbox, []);
    } finally {
      migratedStore.close();
    }

    const reopenedStore = new SQLiteStore(databasePath);
    reopenedStore.migrate();
    try {
      assert.equal(schemaVersionForStore(reopenedStore), CURRENT_SCHEMA_VERSION);
      assert.equal(new PracticeService(reopenedStore).getSettings().language, "de");
    } finally {
      reopenedStore.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v33 adds device-local 2.0 onboarding guide columns without touching ProgressV2 outbox", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-onboarding-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    const setupService = new PracticeService(setupStore);
    setupService.saveSettings({
      ...setupService.getSettings(),
      whatsNewSeenVersion: "1.7.0",
      appearance: "dark"
    });
    setupStore.db.exec("DELETE FROM progress_v2_outbox");
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN onboarding_welcome_seen");
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN onboarding_games_guide_seen");
    setupStore.db.exec("ALTER TABLE app_settings DROP COLUMN onboarding_game_review_guide_seen");
    setupStore.db.exec("PRAGMA user_version = 32");
    setupStore.close();

    const migratedStore = new SQLiteStore(databasePath);
    migratedStore.migrate();
    const migratedService = new PracticeService(migratedStore);
    try {
      const settings = migratedService.getSettings();
      assert.equal(settings.whatsNewSeenVersion, "1.7.0");
      assert.equal(settings.appearance, "dark");
      assert.deepEqual(settings.onboarding, {
        welcomeSeen: false,
        gamesGuideSeen: false,
        gameReviewGuideSeen: false
      });
      migratedService.saveSettings({
        ...settings,
        onboarding: { welcomeSeen: true, gamesGuideSeen: true, gameReviewGuideSeen: false }
      });
      const outbox = migratedStore.db
        .prepare("SELECT kind FROM progress_v2_outbox WHERE kind = 'preferences'")
        .all();
      assert.deepEqual(outbox, []);
    } finally {
      migratedStore.close();
    }

    const reopenedStore = new SQLiteStore(databasePath);
    reopenedStore.migrate();
    try {
      assert.equal(schemaVersionForStore(reopenedStore), CURRENT_SCHEMA_VERSION);
      assert.deepEqual(new PracticeService(reopenedStore).getSettings().onboarding, {
        welcomeSeen: true,
        gamesGuideSeen: true,
        gameReviewGuideSeen: false
      });
    } finally {
      reopenedStore.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("SQLite v40->v41 creates opening_triage_decisions and preserves unknown future statuses across reopen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "chessticize-v41-triage-migration-"));
  const databasePath = join(directory, "practice.sqlite");
  try {
    const setupStore = new SQLiteStore(databasePath);
    setupStore.migrate();
    setupStore.db.exec("DROP TABLE opening_triage_decisions");
    setupStore.db.exec("PRAGMA user_version = 40");
    setupStore.close();

    const migratedStore = new SQLiteStore(databasePath);
    migratedStore.migrate();
    try {
      assert.equal(schemaVersionForStore(migratedStore), CURRENT_SCHEMA_VERSION);
      migratedStore.upsertOpeningTriageDecision({
        decisionKey: "w|rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -|d1h5",
        color: "w",
        fenKey: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -",
        moveUci: "d1h5",
        status: "keep_weapon",
        updatedAt: "2026-12-05T10:00:00.000Z"
      });
      // Future client status value must store and round-trip without CHECK failure
      migratedStore.upsertOpeningTriageDecision({
        decisionKey: "b|rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -|c7c5",
        color: "b",
        fenKey: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
        moveUci: "c7c5",
        status: "future_pinned_status" as "keep_weapon",
        updatedAt: "2026-12-05T11:00:00.000Z"
      });
    } finally {
      migratedStore.close();
    }

    const reopened = new SQLiteStore(databasePath);
    reopened.migrate();
    try {
      const decisions = reopened.listOpeningTriageDecisions();
      assert.equal(decisions.length, 2);
      assert.equal(
        decisions.find((d) => d.moveUci === "d1h5")?.status,
        "keep_weapon"
      );
      assert.equal(
        decisions.find((d) => d.moveUci === "c7c5")?.status,
        "future_pinned_status"
      );
    } finally {
      reopened.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
