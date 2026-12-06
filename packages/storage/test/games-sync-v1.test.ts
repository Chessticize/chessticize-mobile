import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applyMaiaGameMove,
  createMaiaGameState,
  DEFAULT_MAIA_SETUP_PREFERENCES,
  resignMaiaGame,
  type ExtractedGamePuzzle,
  type ImportedGameDraft
} from "../../core/src/index.ts";
import {
  FakeGamesV1ZoneTransport,
  FakeProgressV2Transport,
  GAMES_V1_ZONE_NAME,
  GamesV1LimitExceededError,
  MemoryStore,
  mergeStoredUserPuzzles,
  openingEvalShardKey,
  openingPuzzleIdFor,
  packGamesV1ModifyBatches,
  PracticeService,
  ProgressV2ChangeTokenExpiredError,
  SQLiteStore,
  syncGamesV1,
  syncPracticeProgressV2,
  type GamesV1SyncProgress,
  type GamesV1ZoneTransport,
  type PracticeStore,
  type StoredGamePlyEval,
  type StoredOpeningNodeEval,
  type StoredOpeningPuzzle,
  type StoredUserPuzzle
} from "../src/index.ts";
import {
  hashCanonicalValue,
  mergeOpeningEvalShards,
  mergeStoredOpeningNodeEvals
} from "../src/games-sync-v1.ts";
import { PackBackedPracticeStore } from "../src/pack-backed-practice-store.ts";
import { ProgressV2SyncCancelledError } from "../src/progress-sync-v2.ts";

interface StoreHarness {
  label: string;
  create(): Promise<{
    store: PracticeStore;
    service: PracticeService;
    cleanup(): Promise<void>;
  }>;
}

const HARNESSES: StoreHarness[] = [
  {
    label: "MemoryStore",
    async create() {
      const store = new MemoryStore();
      const service = new PracticeService(store);
      service.saveSettings({
        ...service.getSettings(),
        sync: { iCloudEnabled: true }
      });
      return {
        store,
        service,
        async cleanup() {}
      };
    }
  },
  {
    label: "SQLiteStore",
    async create() {
      const dir = await mkdtemp(join(tmpdir(), "chessticize-games-v1-"));
      const dbPath = join(dir, "practice.sqlite");
      const store = new SQLiteStore(dbPath);
      store.migrate();
      const service = new PracticeService(store);
      service.saveSettings({
        ...service.getSettings(),
        sync: { iCloudEnabled: true }
      });
      return {
        store,
        service,
        async cleanup() {
          store.close();
          await rm(dir, { recursive: true, force: true });
        }
      };
    }
  }
];

function sampleGameDraft(
  id = "lichess:abc123",
  playedAt = "2026-11-25T12:00:00.000Z"
): ImportedGameDraft {
  return {
    id,
    platform: id.startsWith("chess_com:") ? "chess_com" : "lichess",
    username: "alice",
    userColor: "w",
    playedAt,
    timeControl: "600+0",
    timeClass: "rapid",
    rated: true,
    url: `https://lichess.org/${id.split(":")[1] ?? id}`,
    white: { username: "alice", rating: 1520, isAi: false },
    black: { username: "bob", rating: 1510, isAi: false },
    winner: "b",
    termination: "mate",
    eco: "C20",
    opening: "King's Pawn Game",
    pgn: "1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7#"
  };
}

function samplePlyEval(gameId: string, ply: number, deep = false): StoredGamePlyEval {
  const isWhite = ply % 2 === 1;
  return {
    gameId,
    ply,
    moveNumber: Math.ceil(ply / 2),
    color: isWhite ? "w" : "b",
    uci: isWhite ? "e2e4" : "e7e5",
    san: isWhite ? "e4" : "e5",
    fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    fenAfter: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    evalKind: "cp",
    whiteScore: 20 + ply,
    sideToMoveScore: isWhite ? 20 + ply : -(20 + ply),
    whiteWinPercent: 52,
    moverWinPercentBefore: 52,
    moverWinPercentAfter: 51,
    winPercentLoss: 1,
    bestMove: isWhite ? "e2e4" : "c7c5",
    classification: "good",
    clockBucket: "deliberate",
    isKeyMomentCandidate: false,
    fromPreExistingEval: false,
    deepVerified: deep
  };
}

function samplePlyEvals(gameId: string, deep = false): StoredGamePlyEval[] {
  return [
    {
      gameId,
      ply: 1,
      moveNumber: 1,
      color: "w",
      uci: "e2e4",
      san: "e4",
      fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      fenAfter: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
      evalKind: "cp",
      whiteScore: 20,
      sideToMoveScore: 20,
      whiteWinPercent: 52,
      moverWinPercentBefore: 52,
      moverWinPercentAfter: 52,
      winPercentLoss: 0,
      bestMove: "e2e4",
      classification: "best",
      clockBucket: "deliberate",
      isKeyMomentCandidate: false,
      fromPreExistingEval: false,
      deepVerified: deep
    },
    {
      gameId,
      ply: 2,
      moveNumber: 1,
      color: "b",
      uci: "e7e5",
      san: "e5",
      fenBefore: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
      fenAfter: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
      evalKind: "cp",
      whiteScore: 25,
      sideToMoveScore: -25,
      whiteWinPercent: 53,
      moverWinPercentBefore: 48,
      moverWinPercentAfter: 47,
      winPercentLoss: 1,
      bestMove: "c7c5",
      classification: "good",
      clockBucket: "deliberate",
      isKeyMomentCandidate: false,
      fromPreExistingEval: false,
      deepVerified: deep
    }
  ];
}

function sampleExtractedPuzzle(
  idSeed = "shared1:p4",
  overrides: Partial<ExtractedGamePuzzle> = {}
): ExtractedGamePuzzle {
  return {
    idSeed,
    ply: 4,
    moveNumber: 4,
    puzzleKind: "line",
    momentKind: "opponent_blunder_missed",
    userColor: "w",
    puzzleColor: "w",
    initialFen: "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
    solutionMoves: ["g8f6", "h5f7"],
    prevCp: 50,
    cp: 950,
    winChanceSwing: 0.45,
    themes: ["mateIn1", "short"],
    lengthTag: "oneMove",
    phaseTag: "opening",
    timeSpentSec: 8,
    caliberScore: 84,
    estimatedRating: 1350,
    ratingSource: "sf_heuristic_v1",
    ...overrides
  };
}

function makeFinishedMaiaGame(params: {
  id: string;
  timeClass?: "blitz" | "rapid" | "classical";
  userRating: number;
  outcome: "win" | "loss";
  finishedAt: string;
}) {
  const timeControl =
    params.timeClass === "blitz"
      ? { initialMinutes: 5, incrementSeconds: 0, unlimited: false }
      : params.timeClass === "classical"
        ? { initialMinutes: 30, incrementSeconds: 0, unlimited: false }
        : { initialMinutes: 10, incrementSeconds: 0, unlimited: false };
  let game = createMaiaGameState({
    id: params.id,
    preferences: {
      ...DEFAULT_MAIA_SETUP_PREFERENCES,
      timeControl,
      rated: true,
      colorPreference: "w"
    },
    userRating: params.userRating,
    nowMs: Date.parse(params.finishedAt) - 60_000
  });
  if (params.outcome === "win") {
    game = applyMaiaGameMove(game, "e2e4", { nowMs: Date.parse(params.finishedAt) - 50_000 }).state;
    game = applyMaiaGameMove(game, "e7e5", { nowMs: Date.parse(params.finishedAt) - 40_000 }).state;
    game = applyMaiaGameMove(game, "d1h5", { nowMs: Date.parse(params.finishedAt) - 30_000 }).state;
    game = applyMaiaGameMove(game, "b8c6", { nowMs: Date.parse(params.finishedAt) - 20_000 }).state;
    game = applyMaiaGameMove(game, "f1c4", { nowMs: Date.parse(params.finishedAt) - 10_000 }).state;
    game = applyMaiaGameMove(game, "g8f6", { nowMs: Date.parse(params.finishedAt) - 5_000 }).state;
    game = applyMaiaGameMove(game, "h5f7", { nowMs: Date.parse(params.finishedAt) }).state;
    return { ...game, finishedAt: params.finishedAt };
  }
  game = applyMaiaGameMove(game, "e2e4", { nowMs: Date.parse(params.finishedAt) - 20_000 }).state;
  game = applyMaiaGameMove(game, "e7e5", { nowMs: Date.parse(params.finishedAt) - 10_000 }).state;
  return resignMaiaGame(game, params.finishedAt);
}

for (const harness of HARNESSES) {
  test(`[${harness.label}] linked account sync + dual-device game download dedupes cleanly and keeps richer analysis & Maia-2 puzzle ratings`, async () => {
    const devA = await harness.create();
    const devB = await harness.create();
    const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

    try {
      // 1) Device A links lichess:alice and syncs to iCloud.
      devA.service.upsertLinkedAccount({
        platform: "lichess",
        username: "alice",
        createdAt: "2026-11-25T10:00:00.000Z",
        lastSyncedAt: "2026-11-25T10:05:00.000Z"
      });
      await syncGamesV1(devA.service, zone, { now: () => "2026-11-25T10:06:00.000Z" });

      // 2) Device B pulls the linked account.
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-25T10:07:00.000Z" });
      assert.equal(devB.service.listLinkedAccounts().length, 1);
      assert.equal(devB.service.listLinkedAccounts()[0]?.username, "alice");

      // 3) BOTH Device A and Device B independently download the SAME game from Lichess!
      const draft = sampleGameDraft("lichess:shared1");
      devA.service.upsertImportedGames([draft], "2026-11-25T12:01:00.000Z");
      devB.service.upsertImportedGames([draft], "2026-11-25T12:02:00.000Z");

      // Device B has a newer lastSyncedAt watermark and weaker pass1_done + heuristic puzzle rating.
      devB.service.upsertLinkedAccount({
        platform: "lichess",
        username: "alice",
        lastSyncedAt: "2026-11-25T12:15:00.000Z"
      });
      devB.service.saveGamePlyEvaluations("lichess:shared1", samplePlyEvals("lichess:shared1", false), {
        analysisStatus: "pass1_done",
        analysisCheckpointPly: 2,
        updatedAt: "2026-11-25T12:03:00.000Z"
      });
      devB.service.replaceGameUserPuzzles(
        "lichess:shared1",
        [sampleExtractedPuzzle("shared1:p4", { estimatedRating: 1320, ratingSource: "sf_heuristic_v1" })],
        { opponentName: "bob", playedAt: draft.playedAt, timeClass: "rapid", nowIso: "2026-11-25T12:03:30.000Z" }
      );

      // Device A finishes full deep analysis (complete) with Maia-2 puzzle rating!
      devA.service.saveGamePlyEvaluations("lichess:shared1", samplePlyEvals("lichess:shared1", true), {
        analysisStatus: "complete",
        analysisCheckpointPly: 2,
        whiteAccuracy: 88.5,
        blackAccuracy: 74.2,
        updatedAt: "2026-11-25T12:04:00.000Z"
      });
      devA.service.replaceGameUserPuzzles(
        "lichess:shared1",
        [sampleExtractedPuzzle("shared1:p4", { estimatedRating: 1475, ratingSource: "maia2_sf_v1" })],
        { opponentName: "bob", playedAt: draft.playedAt, timeClass: "rapid", nowIso: "2026-11-25T12:04:30.000Z" }
      );

      // 4) Device B pushes its weaker analysis FIRST, then Device A syncs, then Device B syncs.
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-25T12:20:00.000Z" });
      await syncGamesV1(devA.service, zone, { now: () => "2026-11-25T12:21:00.000Z" });
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-25T12:22:00.000Z" });

      // Both devices must have exactly 1 game, status = complete, deepVerified evals, maia2_sf_v1 rating, and max lastSyncedAt!
      for (const dev of [devA, devB]) {
        const accounts = dev.service.listLinkedAccounts();
        assert.equal(accounts.length, 1);
        assert.equal(accounts[0]?.lastSyncedAt, "2026-11-25T12:15:00.000Z");

        const games = dev.service.listImportedGames();
        assert.equal(games.length, 1);
        assert.equal(games[0]?.analysisStatus, "complete");
        assert.equal(games[0]?.whiteAccuracy, 88.5);
        assert.equal(games[0]?.puzzleCount, 1);
        assert.equal(
          dev.service.listGamePlyEvaluations("lichess:shared1").every((e) => e.deepVerified),
          true
        );

        const puzzles = dev.service.listUserPuzzles({ gameId: "lichess:shared1" });
        assert.equal(puzzles.length, 1);
        assert.equal(puzzles[0]?.rating, 1475);
        assert.equal(puzzles[0]?.ratingSource, "maia2_sf_v1");
      }

      // 5) Subsequent syncs must be zero-push no-ops (no echo loops!).
      const noopA = await syncGamesV1(devA.service, zone, { now: () => "2026-11-25T12:25:00.000Z" });
      const noopB = await syncGamesV1(devB.service, zone, { now: () => "2026-11-25T12:26:00.000Z" });
      assert.equal(noopA.pushedRecordCount, 0);
      assert.equal(noopB.pushedRecordCount, 0);
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  });

  test(`[${harness.label}] cascading game delete tombstones and account unlink/relink propagate reliably`, async () => {
    const devA = await harness.create();
    const devB = await harness.create();
    const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

    try {
      devA.service.upsertLinkedAccount({
        platform: "chess_com",
        username: "MagnusFan",
        createdAt: "2026-11-25T09:00:00.000Z"
      });
      const draft = sampleGameDraft("chess_com:g1");
      devA.service.upsertImportedGames([draft], "2026-11-25T09:01:00.000Z");
      devA.service.saveGamePlyEvaluations("chess_com:g1", samplePlyEvals("chess_com:g1", true), {
        analysisStatus: "complete",
        analysisCheckpointPly: 2,
        updatedAt: "2026-11-25T09:02:00.000Z"
      });
      const [createdPuzzle] = devA.service.replaceGameUserPuzzles(
        "chess_com:g1",
        [sampleExtractedPuzzle("cg1:p4")],
        { opponentName: "bob", playedAt: draft.playedAt, timeClass: "rapid", nowIso: "2026-11-25T09:02:30.000Z" }
      );
      devA.service.enrollReview(
        { puzzleId: createdPuzzle!.id, mode: "standard", ratingKey: "ug_my_games" },
        "2026-11-25T09:03:00.000Z"
      );

      await syncGamesV1(devA.service, zone, { now: () => "2026-11-25T09:05:00.000Z" });
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-25T09:06:00.000Z" });
      assert.equal(devB.service.listImportedGames().length, 1);
      assert.equal(devB.service.listUserPuzzles().length, 1);
      assert.equal(devB.service.listReviewQueue().length, 1);

      // Device A deletes the game and unlinks the account.
      devA.service.deleteImportedGame("chess_com:g1");
      devA.service.removeLinkedAccount("chess_com", "MagnusFan");
      await syncGamesV1(devA.service, zone, { now: () => "2026-11-25T09:10:00.000Z" });

      // Device B pulls tombstones -> cascading removal of game, puzzles, review queue, and account.
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-25T09:11:00.000Z" });
      assert.equal(devB.service.listImportedGames().length, 0);
      assert.equal(devB.service.listUserPuzzles().length, 0);
      assert.equal(devB.service.listReviewQueue().length, 0);
      assert.equal(devB.service.listLinkedAccounts().length, 0);

      // Device B later re-links the same account -> revives on Device A too!
      const relinkTime = new Date(Date.now() + 60_000).toISOString();
      devB.service.upsertLinkedAccount({
        platform: "chess_com",
        username: "MagnusFan",
        createdAt: relinkTime
      });
      await syncGamesV1(devB.service, zone, { now: () => relinkTime });
      await syncGamesV1(devA.service, zone, { now: () => relinkTime });
      assert.equal(devA.service.listLinkedAccounts().length, 1);
      assert.equal(devA.service.listLinkedAccounts()[0]?.username, "MagnusFan");
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  });

  test(`[${harness.label}] out-of-order Maia Play rated games converge bit-for-bit identically regardless of sync order, and deleting imported game preserves rating`, async () => {
    async function runOrder(first: "A" | "B") {
      const devA = await harness.create();
      const devB = await harness.create();
      const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);
      try {
        devA.service.setInitialMaiaRating("rapid", 1400, "2026-11-27T09:00:00.000Z");
        devB.service.setInitialMaiaRating("rapid", 1400, "2026-11-27T09:00:00.000Z");

        const g1 = makeFinishedMaiaGame({
          id: "maia-g1",
          timeClass: "rapid",
          userRating: 1400,
          outcome: "win",
          finishedAt: "2026-11-27T10:00:00.000Z"
        });
        devA.service.completeMaiaGame(g1, "2026-11-27T10:00:00.000Z");
        const g3 = makeFinishedMaiaGame({
          id: "maia-g3",
          timeClass: "rapid",
          userRating: devA.service.getMaiaRating("rapid").rating,
          outcome: "loss",
          finishedAt: "2026-11-27T10:20:00.000Z"
        });
        devA.service.completeMaiaGame(g3, "2026-11-27T10:20:00.000Z");

        const g2 = makeFinishedMaiaGame({
          id: "maia-g2",
          timeClass: "rapid",
          userRating: 1400,
          outcome: "loss",
          finishedAt: "2026-11-27T10:10:00.000Z"
        });
        devB.service.completeMaiaGame(g2, "2026-11-27T10:10:00.000Z");
        const g4 = makeFinishedMaiaGame({
          id: "maia-g4",
          timeClass: "rapid",
          userRating: devB.service.getMaiaRating("rapid").rating,
          outcome: "win",
          finishedAt: "2026-11-27T10:30:00.000Z"
        });
        devB.service.completeMaiaGame(g4, "2026-11-27T10:30:00.000Z");

        const primary = first === "A" ? devA : devB;
        const secondary = first === "A" ? devB : devA;
        await syncGamesV1(primary.service, zone, { now: () => "2026-11-27T11:00:00.000Z" });
        await syncGamesV1(secondary.service, zone, { now: () => "2026-11-27T11:01:00.000Z" });
        await syncGamesV1(primary.service, zone, { now: () => "2026-11-27T11:02:00.000Z" });

        const ratingA = devA.service.getMaiaRating("rapid");
        const ratingB = devB.service.getMaiaRating("rapid");
        assert.deepEqual(ratingA, ratingB);
        assert.equal(ratingA.games, 4);
        assert.equal(ratingA.wins, 2);
        assert.equal(ratingA.losses, 2);
        assert.equal(ratingA.draws, 0);

        const firstImportedId = devA.service.listImportedGames()[0]!.id;
        devA.service.deleteImportedGame(firstImportedId);
        await syncGamesV1(devA.service, zone, { now: () => "2026-11-27T11:05:00.000Z" });
        await syncGamesV1(devB.service, zone, { now: () => "2026-11-27T11:06:00.000Z" });
        assert.deepEqual(devA.service.getMaiaRating("rapid"), ratingA);
        assert.deepEqual(devB.service.getMaiaRating("rapid"), ratingA);
        assert.equal(devB.service.listImportedGames().length, 3);

        return ratingA;
      } finally {
        await devA.cleanup();
        await devB.cleanup();
      }
    }

    const fromAFirst = await runOrder("A");
    const fromBFirst = await runOrder("B");
    assert.deepEqual(fromAFirst, fromBFirst);
  });

  test(`[${harness.label}] ug_* attempts, review schedules, and 2.0 settings sync via GamesV1 while keeping ProgressV2 100% 1.4.2-clean`, async () => {
    const devA = await harness.create();
    const devB = await harness.create();
    const progressV2Transport = new FakeProgressV2Transport();
    const gamesV1Zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

    try {
      const draft = sampleGameDraft("lichess:ugsync");
      devA.service.upsertImportedGames([draft], "2026-11-26T08:00:00.000Z");
      const [createdPuzzle] = devA.service.replaceGameUserPuzzles(
        "lichess:ugsync",
        [sampleExtractedPuzzle("ugsync:p4")],
        { opponentName: "bob", playedAt: draft.playedAt, timeClass: "rapid", nowIso: "2026-11-26T08:01:00.000Z" }
      );
      const puzzleId = createdPuzzle!.id;

      devA.service.enrollReview(
        { puzzleId, mode: "standard", ratingKey: "ug_my_games" },
        "2026-11-26T08:02:00.000Z"
      );
      devA.service.recordReviewAttempt(
        {
          puzzleId,
          mode: "standard",
          ratingKey: "ug_my_games",
          result: "correct",
          submittedMove: "h5f7",
          expectedMove: "h5f7",
          startedAt: "2026-11-26T08:04:56.000Z"
        },
        "2026-11-26T08:05:00.000Z"
      );
      devA.service.saveSettings({
        ...devA.service.getSettings(),
        appearance: "dark",
        lightBoardTheme: "brown",
        darkBoardTheme: "forest",
        pieceSet: "merida",
        language: "zh-Hans",
        whatsNewSeenVersion: "2.0.0",
        arrowDuel: { opponentReplyEnabled: false },
        gameReview: {
          autoAddRecommendedToReview: true,
          autoSyncCooldownMinutes: 30
        }
      });
      devA.service.saveMaiaSetupPreferences({
        timeControl: { initialMinutes: 15, incrementSeconds: 10, unlimited: false },
        rated: false,
        opponentRating: 1700,
        colorPreference: "b",
        thinkingPace: "instant"
      });

      devB.service.saveSettings({
        ...devB.service.getSettings(),
        language: "ja",
        whatsNewSeenVersion: "1.4.2"
      });

      await syncPracticeProgressV2(devA.service, progressV2Transport, {
        desiredPhase: "sealed",
        deviceId: "ios-a",
        now: () => "2026-11-26T08:10:00.000Z"
      });
      await syncGamesV1(devA.service, gamesV1Zone, { now: () => "2026-11-26T08:10:01.000Z" });

      // Assert ProgressV2 NEVER contains any ug_* puzzle IDs or GamesV1 kinds (1.4.2 backward compatibility!)
      for (const record of progressV2Transport.records) {
        assert.equal(record.recordName.includes("ug_"), false, `Unexpected ug_ record in ProgressV2: ${record.recordName}`);
        assert.equal(record.recordName.startsWith("g1|"), false, `Unexpected g1 record in ProgressV2: ${record.recordName}`);
        assert.equal(record.payload.includes(puzzleId), false, `Unexpected user puzzle in ProgressV2: ${record.recordName}`);
      }

      await syncPracticeProgressV2(devB.service, progressV2Transport, {
        desiredPhase: "sealed",
        deviceId: "ios-b",
        now: () => "2026-11-26T08:11:00.000Z"
      });
      await syncGamesV1(devB.service, gamesV1Zone, { now: () => "2026-11-26T08:11:01.000Z" });

      assert.equal(devB.service.getUserPuzzle(puzzleId)?.id, puzzleId);
      assert.equal(devB.store.listAttempts({ puzzleId }).length, 1);
      assert.equal(
        devB.service.listReviewQueue().some((item) => item.puzzleId === puzzleId),
        true
      );

      const bSettings = devB.service.getSettings();
      assert.equal(bSettings.appearance, "dark");
      assert.equal(bSettings.lightBoardTheme, "brown");
      assert.equal(bSettings.darkBoardTheme, "forest");
      assert.equal(bSettings.pieceSet, "merida");
      assert.equal(bSettings.arrowDuel.opponentReplyEnabled, false);
      assert.equal(bSettings.gameReview?.autoAddRecommendedToReview, true);
      assert.equal(bSettings.gameReview?.autoSyncCooldownMinutes, 30);
      assert.equal(bSettings.language, "ja");
      assert.equal(bSettings.whatsNewSeenVersion, "1.4.2");

      assert.deepEqual(devB.service.getMaiaSetupPreferences(), {
        timeControl: { initialMinutes: 15, incrementSeconds: 10, unlimited: false },
        rated: false,
        opponentRating: 1700,
        colorPreference: "b",
        thinkingPace: "instant"
      });

      // Offline settings edit on Device B wins after sync -> reaches Device A.
      devB.service.saveSettings({
        ...devB.service.getSettings(),
        gameReview: {
          autoAddRecommendedToReview: false,
          autoSyncCooldownMinutes: 5
        }
      });
      await syncGamesV1(devB.service, gamesV1Zone, { now: () => "2026-11-26T08:20:00.000Z" });
      await syncGamesV1(devA.service, gamesV1Zone, { now: () => "2026-11-26T08:21:00.000Z" });
      assert.equal(devA.service.getSettings().gameReview?.autoAddRecommendedToReview, false);
      assert.equal(devA.service.getSettings().gameReview?.autoSyncCooldownMinutes, 5);
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  });
}

test("GamesV1 resolves multi-page child-before-parent records and recovers from expired change tokens", async () => {
  const devA = await HARNESSES[1]!.create();
  const devB = await HARNESSES[1]!.create();
  const backingZone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

  try {
    const draft = sampleGameDraft("lichess:paged1");
    devA.service.upsertImportedGames([draft], "2026-11-26T09:00:00.000Z");
    const [createdPuzzle] = devA.service.replaceGameUserPuzzles(
      "lichess:paged1",
      [sampleExtractedPuzzle("paged1:p4")],
      { opponentName: "bob", playedAt: draft.playedAt, timeClass: "rapid", nowIso: "2026-11-26T09:01:00.000Z" }
    );
    const puzzleId = createdPuzzle!.id;
    devA.service.enrollReview(
      { puzzleId, mode: "standard", ratingKey: "ug_my_games" },
      "2026-11-26T09:02:00.000Z"
    );
    await syncGamesV1(devA.service, backingZone, { now: () => "2026-11-26T09:05:00.000Z" });

    // Deliver records in REVERSE dependency order across 3 pages:
    // Page 1: ug_review_schedule, Page 2: user_puzzle, Page 3: imported_game + games_preferences
    const allRecords = backingZone.records;
    const revRecords = allRecords.filter((r) => r.kind === "ug_review_schedule");
    const puzRecords = allRecords.filter((r) => r.kind === "user_puzzle");
    const restRecords = allRecords.filter(
      (r) => r.kind !== "ug_review_schedule" && r.kind !== "user_puzzle"
    );

    let expireOnce = true;
    const pagedTransport: GamesV1ZoneTransport = {
      ensureZone: () => backingZone.ensureZone(),
      async fetchZoneChanges(previousToken?: string) {
        if (previousToken === "expired-token" && expireOnce) {
          expireOnce = false;
          throw new ProgressV2ChangeTokenExpiredError();
        }
        if (!previousToken) {
          return {
            records: revRecords as never,
            deletedRecords: [],
            nextToken: "p1",
            moreComing: true
          };
        }
        if (previousToken === "p1") {
          return {
            records: puzRecords as never,
            deletedRecords: [],
            nextToken: "p2",
            moreComing: true
          };
        }
        return {
          records: restRecords as never,
          deletedRecords: [],
          nextToken: "p3",
          moreComing: false
        };
      },
      modifyRecords: (input) => backingZone.modifyRecords(input)
    };

    devB.store.gamesV1!.writeState({
      zoneInitialized: true,
      serverChangeToken: "expired-token"
    });

    await syncGamesV1(devB.service, pagedTransport, { now: () => "2026-11-26T09:10:00.000Z" });
    assert.equal(expireOnce, false);
    assert.equal(devB.service.getImportedGame("lichess:paged1")?.id, "lichess:paged1");
    assert.equal(devB.service.getUserPuzzle(puzzleId)?.id, puzzleId);
    assert.equal(
      devB.service.listReviewQueue().some((item) => item.puzzleId === puzzleId),
      true
    );
  } finally {
    await devA.cleanup();
    await devB.cleanup();
  }
});

test("GamesV1 propagates upgraded multi-ply punishment lines and retired duplicate tombstones cleanly across devices", async () => {
  const devA = await HARNESSES[1]!.create();
  const devB = await HARNESSES[1]!.create();
  const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

  try {
    const draft = sampleGameDraft("chess_com:reanalyze-sync");
    devA.service.upsertImportedGames([draft], "2026-11-26T10:00:00.000Z");

    const move13Fen = "rn1q1rk1/pp3ppp/3bp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
    const move23BeforeWhiteFen = "3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/2R1R1K1 w - - 0 23";
    const move23DecisionFen = "3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/3RR1K1 b - - 1 23";

    const legacy1PlyMove13: ExtractedGamePuzzle = {
      idSeed: "move13:legacy",
      ply: 25,
      moveNumber: 13,
      puzzleKind: "arrow_duel",
      momentKind: "own_blunder_punished",
      userColor: "b",
      puzzleColor: "b",
      initialFen: move13Fen,
      solutionMoves: ["b8c6", "d4c6"],
      prevCp: -10,
      cp: 500,
      winChanceSwing: 0.65,
      arrowDuel: {
        bestMove: "d6g3",
        blunderMove: "b8c6",
        bestEvalWhite: 10,
        blunderEvalWhite: 500,
        punishmentLine: ["d4c6"],
        decisionFen: move13Fen
      },
      themes: ["hangingPiece"],
      lengthTag: "oneMove",
      phaseTag: "middlegame",
      caliberScore: 85
    };
    const legacyDupMove23Duel: ExtractedGamePuzzle = {
      idSeed: "move23:legacy-duel",
      ply: 46,
      moveNumber: 23,
      puzzleKind: "arrow_duel",
      momentKind: "own_blunder_punished",
      userColor: "b",
      puzzleColor: "b",
      initialFen: move23DecisionFen,
      solutionMoves: ["d2d1", "e1d1"],
      prevCp: -74,
      cp: 674,
      winChanceSwing: 0.7,
      arrowDuel: {
        bestMove: "d2e2",
        blunderMove: "d2d1",
        bestEvalWhite: 74,
        blunderEvalWhite: 674,
        punishmentLine: ["e1d1"],
        decisionFen: move23DecisionFen
      },
      themes: ["advantage"],
      lengthTag: "oneMove",
      phaseTag: "endgame",
      caliberScore: 80
    };

    const [oldMove13, oldMove23Duel] = devA.service.replaceGameUserPuzzles(
      draft.id,
      [legacy1PlyMove13, legacyDupMove23Duel],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T10:01:00.000Z" }
    );
    devA.service.enrollReview(
      { puzzleId: oldMove23Duel!.id, mode: "arrow_duel", ratingKey: "ug_my_game_puzzles:arrow_duel" },
      "2026-11-26T10:02:00.000Z"
    );

    // Sync initial legacy state to Device B.
    await syncGamesV1(devA.service, zone, { now: () => "2026-11-26T10:03:00.000Z" });
    await syncGamesV1(devB.service, zone, { now: () => "2026-11-26T10:04:00.000Z" });
    assert.equal(devB.service.listUserPuzzles({ gameId: draft.id }).length, 2);
    assert.deepEqual(devB.service.getUserPuzzle(oldMove13!.id)?.punishmentLine, ["d4c6"]);
    assert.equal(
      devB.service.listReviewQueue().some((item) => item.puzzleId === oldMove23Duel!.id),
      true
    );

    // Now Device A re-analyzes with the fixed extractor: Move 13 gets 3-ply punishment line (same ID),
    // and Move 23 consolidates to a Standard line puzzle (retiring oldMove23Duel with tombstone + Review migration).
    const upgradedMove13: ExtractedGamePuzzle = {
      ...legacy1PlyMove13,
      idSeed: "move13:new-seed",
      solutionMoves: ["b8c6", "d4c6", "b7c6", "g3d6"],
      arrowDuel: {
        ...legacy1PlyMove13.arrowDuel!,
        punishmentLine: ["d4c6", "b7c6", "g3d6"]
      },
      lengthTag: "short"
    };
    const winningMove23Line: ExtractedGamePuzzle = {
      idSeed: "move23:new-line",
      ply: 45,
      moveNumber: 23,
      puzzleKind: "line",
      momentKind: "opponent_mistake_missed",
      userColor: "b",
      puzzleColor: "b",
      initialFen: move23BeforeWhiteFen,
      solutionMoves: ["c1d1", "d2e2"],
      prevCp: -600,
      cp: -74,
      winChanceSwing: 0.7,
      themes: ["advantage"],
      lengthTag: "oneMove",
      phaseTag: "endgame",
      caliberScore: 88
    };
    const [, newMove23Line] = devA.service.replaceGameUserPuzzles(
      draft.id,
      [upgradedMove13, winningMove23Line],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T10:10:00.000Z" }
    );

    // Sync Device A -> cloud -> Device B -> cloud -> Device A (full round-trip!).
    await syncGamesV1(devA.service, zone, { now: () => "2026-11-26T10:11:00.000Z" });
    await syncGamesV1(devB.service, zone, { now: () => "2026-11-26T10:12:00.000Z" });
    await syncGamesV1(devA.service, zone, { now: () => "2026-11-26T10:13:00.000Z" });

    // Both devices must converge: 3-ply Move 13, retired oldMove23Duel gone from puzzles & Review,
    // and winningMove23Line present and enrolled in Review!
    for (const dev of [devA, devB]) {
      const puzzles = dev.service.listUserPuzzles({ gameId: draft.id });
      assert.equal(puzzles.length, 2);
      assert.deepEqual(dev.service.getUserPuzzle(oldMove13!.id)?.punishmentLine, ["d4c6", "b7c6", "g3d6"]);
      assert.equal(dev.service.getUserPuzzle(oldMove23Duel!.id)?.archived, true);
      assert.equal(dev.service.getUserPuzzle(newMove23Line!.id)?.puzzleKind, "line");
      assert.equal(
        dev.service.listReviewQueue().some((item) => item.puzzleId === oldMove23Duel!.id),
        false
      );
      assert.equal(
        dev.service.listReviewQueue().some((item) => item.puzzleId === newMove23Line!.id),
        true
      );
    }
  } finally {
    await devA.cleanup();
    await devB.cleanup();
  }
});

test("mergeStoredUserPuzzles converges commutatively on contentRevision for both line shortening and extension, and breaks equal-revision caliber ties deterministically", () => {
  const legacyShorten: StoredUserPuzzle = {
    id: "ug_ryu51",
    gameId: "chess_com:ryu",
    gamePly: 101,
    gameMoveNumber: 51,
    puzzleKind: "arrow_duel",
    momentKind: "own_mistake_punished",
    initialFen: "8/8/5bkp/5N2/8/6K1/8/8 w - - 0 51",
    solutionMoves: ["f5f6", "e7f6", "g6h6", "g3f4", "h6h5", "f4e5", "h5g4", "e5e6"],
    stockfishBestMove: "f5g5",
    punishmentLine: ["e7f6", "g6h6", "g3f4", "h6h5", "f4e5", "h5g4", "e5e6"],
    themes: ["hangingPiece"],
    rating: 1350,
    ratingSource: "sf_heuristic_v1",
    archived: false,
    createdAt: "2026-11-26T10:00:00.000Z",
    contentRevision: 1
  };
  const v2Shortened: StoredUserPuzzle = {
    ...legacyShorten,
    solutionMoves: ["f5f6", "e7f6"],
    punishmentLine: ["e7f6"],
    contentRevision: 2
  };
  assert.deepEqual(mergeStoredUserPuzzles(legacyShorten, v2Shortened).punishmentLine, ["e7f6"]);
  assert.deepEqual(mergeStoredUserPuzzles(v2Shortened, legacyShorten).punishmentLine, ["e7f6"]);

  const legacyExtend: StoredUserPuzzle = {
    ...legacyShorten,
    id: "ug_move13",
    solutionMoves: ["b8c6", "d4c6"],
    punishmentLine: ["d4c6"],
    contentRevision: 1
  };
  const v2Extended: StoredUserPuzzle = {
    ...legacyExtend,
    solutionMoves: ["b8c6", "d4c6", "b7c6", "g3d6"],
    punishmentLine: ["d4c6", "b7c6", "g3d6"],
    contentRevision: 2
  };
  assert.deepEqual(
    mergeStoredUserPuzzles(legacyExtend, v2Extended).punishmentLine,
    ["d4c6", "b7c6", "g3d6"]
  );
  assert.deepEqual(
    mergeStoredUserPuzzles(v2Extended, legacyExtend).punishmentLine,
    ["d4c6", "b7c6", "g3d6"]
  );

  // Equal revision + equal moves/createdAt but differing caliberScore across recommendation floor (59 vs 61)
  // must still converge identically in both argument orders!
  const cal59: StoredUserPuzzle = { ...v2Extended, caliberScore: 59 };
  const cal61: StoredUserPuzzle = { ...v2Extended, caliberScore: 61 };
  assert.equal(
    mergeStoredUserPuzzles(cal59, cal61).caliberScore,
    mergeStoredUserPuzzles(cal61, cal59).caliberScore
  );

  // Rating provenance hierarchy: maia2_sf_v2 > sf_heuristic_v2 > maia2_sf_v1 > sf_heuristic_v1 > game_anchor.
  // An older device syncing maia2_sf_v1 after a newer device backfilled sf_heuristic_v2 or maia2_sf_v2 must never downgrade it!
  const v1Maia: StoredUserPuzzle = { ...v2Extended, rating: 1710, ratingSource: "maia2_sf_v1" };
  const v2Sf: StoredUserPuzzle = { ...v2Extended, rating: 2380, ratingSource: "sf_heuristic_v2" };
  const v2Maia: StoredUserPuzzle = { ...v2Extended, rating: 2510, ratingSource: "maia2_sf_v2" };

  assert.equal(mergeStoredUserPuzzles(v2Sf, v1Maia).ratingSource, "sf_heuristic_v2");
  assert.equal(mergeStoredUserPuzzles(v2Sf, v1Maia).rating, 2380);
  assert.equal(mergeStoredUserPuzzles(v1Maia, v2Sf).ratingSource, "sf_heuristic_v2");
  assert.equal(mergeStoredUserPuzzles(v1Maia, v2Sf).rating, 2380);

  assert.equal(mergeStoredUserPuzzles(v2Maia, v2Sf).ratingSource, "maia2_sf_v2");
  assert.equal(mergeStoredUserPuzzles(v2Maia, v2Sf).rating, 2510);
  assert.equal(mergeStoredUserPuzzles(v2Sf, v2Maia).ratingSource, "maia2_sf_v2");
  assert.equal(mergeStoredUserPuzzles(v2Sf, v2Maia).rating, 2510);

  assert.equal(mergeStoredUserPuzzles(v2Maia, v1Maia).ratingSource, "maia2_sf_v2");
  assert.equal(mergeStoredUserPuzzles(v1Maia, v2Maia).ratingSource, "maia2_sf_v2");
});

test("GamesV1 deduplicates independently analyzed legacy+fresh devices and preserves retired-puzzle Replay history on fresh restore", async () => {
  const devLegacy = await HARNESSES[1]!.create();
  const devFresh = await HARNESSES[1]!.create();
  const devRestore = await HARNESSES[1]!.create();
  const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

  try {
    const draft = sampleGameDraft("chess_com:indep-dedup");
    const move13Fen = "rn1q1rk1/pp3ppp/3bp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
    const move23BeforeWhiteFen = "3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/2R1R1K1 w - - 0 23";
    const move23DecisionFen = "3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/3RR1K1 b - - 1 23";

    // Device 1 (legacy) has an older ID for Move 13 AND a historical attempt on Move 23 Arrow Duel before re-analysis.
    devLegacy.service.upsertImportedGames([draft], "2026-11-26T10:00:00.000Z");
    const [legacyMove13, legacyMove23Duel] = devLegacy.service.replaceGameUserPuzzles(
      draft.id,
      [
        {
          idSeed: "legacy-v1-move13-seed",
          ply: 25,
          moveNumber: 13,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "b",
          puzzleColor: "b",
          initialFen: move13Fen,
          solutionMoves: ["b8c6", "d4c6"],
          prevCp: -10,
          cp: 500,
          winChanceSwing: 0.65,
          arrowDuel: {
            bestMove: "d6g3",
            blunderMove: "b8c6",
            bestEvalWhite: 10,
            blunderEvalWhite: 500,
            punishmentLine: ["d4c6"],
            decisionFen: move13Fen
          },
          themes: ["hangingPiece"],
          lengthTag: "oneMove",
          phaseTag: "middlegame",
          caliberScore: 85
        },
        {
          idSeed: "legacy-v1-move23-duel",
          ply: 46,
          moveNumber: 23,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "b",
          puzzleColor: "b",
          initialFen: move23DecisionFen,
          solutionMoves: ["d2d1", "e1d1"],
          prevCp: -74,
          cp: 674,
          winChanceSwing: 0.7,
          arrowDuel: {
            bestMove: "d2e2",
            blunderMove: "d2d1",
            bestEvalWhite: 74,
            blunderEvalWhite: 674,
            punishmentLine: ["e1d1"],
            decisionFen: move23DecisionFen
          },
          themes: ["advantage"],
          lengthTag: "oneMove",
          phaseTag: "endgame",
          caliberScore: 80
        }
      ],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T10:01:00.000Z" }
    );
    devLegacy.service.enrollReview(
      { puzzleId: legacyMove23Duel!.id, mode: "arrow_duel", ratingKey: "ug_my_game_puzzles:arrow_duel" },
      "2026-11-26T10:02:00.000Z"
    );
    devLegacy.service.recordReviewAttempt(
      {
        puzzleId: legacyMove23Duel!.id,
        mode: "arrow_duel",
        ratingKey: "ug_my_game_puzzles:arrow_duel",
        result: "wrong",
        submittedMove: "d2d1",
        expectedMove: "d2e2"
      },
      "2026-11-26T10:03:00.000Z"
    );

    // Upgrade Device 1 locally: Move 13 retains legacyMove13.id (bumped rev), Move 23 migrates to line
    // while archiving legacyMove23Duel (because it has a historical attempt!).
    const upgradedMove13Extracted: ExtractedGamePuzzle = {
      idSeed: "v2-move13-seed:d6g3:b8c6",
      ply: 25,
      moveNumber: 13,
      puzzleKind: "arrow_duel",
      momentKind: "own_blunder_punished",
      userColor: "b",
      puzzleColor: "b",
      initialFen: move13Fen,
      solutionMoves: ["b8c6", "d4c6", "b7c6", "g3d6"],
      prevCp: -10,
      cp: 500,
      winChanceSwing: 0.65,
      arrowDuel: {
        bestMove: "d6g3",
        blunderMove: "b8c6",
        bestEvalWhite: 10,
        blunderEvalWhite: 500,
        punishmentLine: ["d4c6", "b7c6", "g3d6"],
        decisionFen: move13Fen
      },
      themes: ["hangingPiece"],
      lengthTag: "short",
      phaseTag: "middlegame",
      caliberScore: 90
    };
    const move23LineExtracted: ExtractedGamePuzzle = {
      idSeed: "v2-move23-line:c1d1:d2e2",
      ply: 45,
      moveNumber: 23,
      puzzleKind: "line",
      momentKind: "opponent_mistake_missed",
      userColor: "b",
      puzzleColor: "b",
      initialFen: move23BeforeWhiteFen,
      solutionMoves: ["c1d1", "d2e2"],
      prevCp: -600,
      cp: -74,
      winChanceSwing: 0.7,
      themes: ["advantage"],
      lengthTag: "oneMove",
      phaseTag: "endgame",
      caliberScore: 88
    };
    const [, devLegacyMove23Line] = devLegacy.service.replaceGameUserPuzzles(
      draft.id,
      [upgradedMove13Extracted, move23LineExtracted],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T10:10:00.000Z" }
    );
    devLegacy.service.enrollReview(
      { puzzleId: legacyMove13!.id, mode: "arrow_duel", ratingKey: "ug_my_game_puzzles:arrow_duel" },
      "2026-11-26T10:11:00.000Z"
    );

    // Device 2 (fresh) independently analyzes the same game BEFORE syncing, generating the new v2 ID for Move 13!
    devFresh.service.upsertImportedGames([draft], "2026-11-26T10:05:00.000Z");
    const [freshMove13] = devFresh.service.replaceGameUserPuzzles(
      draft.id,
      [upgradedMove13Extracted, move23LineExtracted],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T10:12:00.000Z" }
    );
    assert.notEqual(freshMove13!.id, legacyMove13!.id);
    devFresh.service.enrollReview(
      { puzzleId: freshMove13!.id, mode: "arrow_duel", ratingKey: "ug_my_game_puzzles:arrow_duel" },
      "2026-11-26T10:13:00.000Z"
    );

    // Sync Device 1 <-> cloud <-> Device 2 <-> cloud <-> Device 1.
    await syncGamesV1(devLegacy.service, zone, { now: () => "2026-11-26T10:20:00.000Z" });
    await syncGamesV1(devFresh.service, zone, { now: () => "2026-11-26T10:21:00.000Z" });
    await syncGamesV1(devLegacy.service, zone, { now: () => "2026-11-26T10:22:00.000Z" });

    // Re-running the same analysis on BOTH converged devices must keep active count at 2 (never
    // matching the archived duplicate ID over the active canonical ID!).
    devFresh.service.replaceGameUserPuzzles(
      draft.id,
      [upgradedMove13Extracted, move23LineExtracted],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T10:23:00.000Z" }
    );
    devLegacy.service.replaceGameUserPuzzles(
      draft.id,
      [upgradedMove13Extracted, move23LineExtracted],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T10:24:00.000Z" }
    );
    await syncGamesV1(devFresh.service, zone, { now: () => "2026-11-26T10:25:00.000Z" });
    await syncGamesV1(devLegacy.service, zone, { now: () => "2026-11-26T10:26:00.000Z" });

    // Both independently analyzed devices must converge to 2 active puzzles (1 for Move 13, 1 for Move 23),
    // exact puzzleCount === 2, and 2 active Review schedules (no duplicate Move 13 schedule!).
    for (const dev of [devLegacy, devFresh]) {
      const active = dev.service.listUserPuzzles({ gameId: draft.id });
      assert.equal(active.length, 2);
      assert.equal(dev.service.getImportedGame(draft.id)?.puzzleCount, 2);
      assert.equal(dev.service.listReviewQueue().length, 2);
      assert.equal(
        dev.service.listReviewQueue().some((r) => r.puzzleId === devLegacyMove23Line!.id),
        true
      );
      assert.equal(
        dev.service.listReviewQueue().some((r) => r.puzzleId === legacyMove23Duel!.id),
        false
      );
    }

    // Fresh Device 3 restores from CloudKit: historical attempt on retired legacyMove23Duel MUST survive
    // and resolve via getPuzzle() for Replay, while only the active winning puzzles are listed & scheduled!
    await syncGamesV1(devRestore.service, zone, { now: () => "2026-11-26T10:30:00.000Z" });
    assert.equal(devRestore.service.listUserPuzzles({ gameId: draft.id }).length, 2);
    assert.equal(devRestore.service.getImportedGame(draft.id)?.puzzleCount, 2);
    assert.equal(devRestore.store.listAttempts({ puzzleId: legacyMove23Duel!.id }).length, 1);
    assert.equal(devRestore.store.getPuzzle(legacyMove23Duel!.id)?.stockfishBestMove, "d2e2");
    assert.equal(
      devRestore.service.listReviewQueue().some((r) => r.puzzleId === legacyMove23Duel!.id),
      false
    );
    assert.equal(
      devRestore.service.listReviewQueue().some((r) => r.puzzleId === devLegacyMove23Line!.id),
      true
    );
  } finally {
    await devLegacy.cleanup();
    await devFresh.cleanup();
    await devRestore.cleanup();
  }
});

test("GamesV1 preserves offline attempts recorded on Device B when Device A retires the puzzle with zero local attempts", async () => {
  const devA = await HARNESSES[1]!.create();
  const devB = await HARNESSES[1]!.create();
  const devC = await HARNESSES[1]!.create();
  const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

  try {
    const draft = sampleGameDraft("chess_com:offline-attempt-retire");
    const move23BeforeWhiteFen = "3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/2R1R1K1 w - - 0 23";
    const move23DecisionFen = "3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/3RR1K1 b - - 1 23";

    devA.service.upsertImportedGames([draft], "2026-11-26T11:00:00.000Z");
    const [oldDuel] = devA.service.replaceGameUserPuzzles(
      draft.id,
      [
        {
          idSeed: "offline-retire-duel",
          ply: 46,
          moveNumber: 23,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "b",
          puzzleColor: "b",
          initialFen: move23DecisionFen,
          solutionMoves: ["d2d1", "e1d1"],
          prevCp: -74,
          cp: 674,
          winChanceSwing: 0.7,
          arrowDuel: {
            bestMove: "d2e2",
            blunderMove: "d2d1",
            bestEvalWhite: 74,
            blunderEvalWhite: 674,
            punishmentLine: ["e1d1"],
            decisionFen: move23DecisionFen
          },
          themes: ["advantage"],
          lengthTag: "oneMove",
          phaseTag: "endgame",
          caliberScore: 80
        }
      ],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T11:01:00.000Z" }
    );
    await syncGamesV1(devA.service, zone, { now: () => "2026-11-26T11:02:00.000Z" });
    await syncGamesV1(devB.service, zone, { now: () => "2026-11-26T11:03:00.000Z" });

    // Device B records an attempt OFFLINE on oldDuel while Device A has 0 local attempts and retires oldDuel!
    devB.service.recordReviewAttempt(
      {
        puzzleId: oldDuel!.id,
        mode: "arrow_duel",
        ratingKey: "ug_my_game_puzzles:arrow_duel",
        result: "wrong",
        submittedMove: "d2d1",
        expectedMove: "d2e2"
      },
      "2026-11-26T11:05:00.000Z"
    );
    const [newLine] = devA.service.replaceGameUserPuzzles(
      draft.id,
      [
        {
          idSeed: "offline-retire-line",
          ply: 45,
          moveNumber: 23,
          puzzleKind: "line",
          momentKind: "opponent_mistake_missed",
          userColor: "b",
          puzzleColor: "b",
          initialFen: move23BeforeWhiteFen,
          solutionMoves: ["c1d1", "d2e2"],
          prevCp: -600,
          cp: -74,
          winChanceSwing: 0.7,
          themes: ["advantage"],
          lengthTag: "oneMove",
          phaseTag: "endgame",
          caliberScore: 88
        }
      ],
      { opponentName: "1MohitVerma", playedAt: draft.playedAt, timeClass: "blitz", nowIso: "2026-11-26T11:06:00.000Z" }
    );

    // Sync Device A -> cloud -> Device B -> cloud -> fresh Device C!
    await syncGamesV1(devA.service, zone, { now: () => "2026-11-26T11:10:00.000Z" });
    await syncGamesV1(devB.service, zone, { now: () => "2026-11-26T11:11:00.000Z" });
    await syncGamesV1(devC.service, zone, { now: () => "2026-11-26T11:12:00.000Z" });

    assert.equal(devC.service.listUserPuzzles({ gameId: draft.id }).length, 1);
    assert.equal(devC.service.listUserPuzzles({ gameId: draft.id })[0]!.id, newLine!.id);
    assert.equal(devC.service.getImportedGame(draft.id)?.puzzleCount, 1);
    assert.equal(devC.store.listAttempts({ puzzleId: oldDuel!.id }).length, 1);
    assert.equal(devC.store.getPuzzle(oldDuel!.id)?.stockfishBestMove, "d2e2");
  } finally {
    await devA.cleanup();
    await devB.cleanup();
    await devC.cleanup();
  }
});

test("automatic reanalysis retirement restores same ID locally and via GamesV1 when reselected, while explicit user archive stays hidden", async () => {
  for (const harness of HARNESSES) {
    const devA = await harness.create();
    const devB = await harness.create();
    const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);
    try {
      const draft = sampleGameDraft(`chess_com:retire-restore:${harness.label}`);
      const puzzleA: ExtractedGamePuzzle = {
        ...sampleExtractedPuzzle("restore-a"),
        ply: 10,
        moveNumber: 5
      };
      const puzzleB: ExtractedGamePuzzle = {
        idSeed: "restore-b",
        ply: 20,
        moveNumber: 10,
        puzzleKind: "line",
        momentKind: "opponent_mistake_missed",
        userColor: "w",
        puzzleColor: "w",
        initialFen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1",
        solutionMoves: ["g8h8", "d1d8"],
        prevCp: 0,
        cp: 500,
        winChanceSwing: 0.8,
        themes: ["mateIn1"],
        lengthTag: "oneMove",
        phaseTag: "endgame",
        caliberScore: 95
      };

      devA.service.upsertImportedGames([draft], "2026-11-26T12:00:00.000Z");
      const [storedA, storedB] = devA.service.replaceGameUserPuzzles(
        draft.id,
        [puzzleA, puzzleB],
        { opponentName: "bob", playedAt: draft.playedAt, timeClass: "rapid", nowIso: "2026-11-26T12:01:00.000Z" }
      );
      // Record historical attempt on A, and explicitly user-archive B!
      devA.service.recordReviewAttempt(
        {
          puzzleId: storedA!.id,
          mode: "standard",
          ratingKey: "ug_my_game_puzzles:standard",
          result: "correct",
          submittedMove: puzzleA.solutionMoves[1]!,
          expectedMove: puzzleA.solutionMoves[1]!
        },
        "2026-11-26T12:02:00.000Z"
      );
      devA.service.archiveUserPuzzle(storedB!.id, true);
      assert.equal(devA.service.listUserPuzzles({ gameId: draft.id }).length, 1);

      // Step 2: Reanalysis omits A (e.g. dropped below per-game cap) -> A auto-retired, active count 1 -> 0!
      devA.service.replaceGameUserPuzzles(draft.id, [puzzleB], {
        opponentName: "bob",
        playedAt: draft.playedAt,
        timeClass: "rapid",
        nowIso: "2026-11-26T12:05:00.000Z"
      });
      assert.equal(devA.service.listUserPuzzles({ gameId: draft.id }).length, 0);
      assert.equal(devA.service.getUserPuzzle(storedA!.id)?.archiveReason, "retired");
      await syncGamesV1(devA.service, zone, { now: () => "2026-11-26T12:06:00.000Z" });
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-26T12:07:00.000Z" });
      assert.equal(devB.service.listUserPuzzles({ gameId: draft.id }).length, 0);

      // Step 3: Later reanalysis selects A + B again -> A restores SAME ID (active count 0 -> 1),
      // preserves historical attempt, while explicitly user-archived B stays hidden!
      const [restoredA, stillHiddenB] = devA.service.replaceGameUserPuzzles(
        draft.id,
        [puzzleA, puzzleB],
        { opponentName: "bob", playedAt: draft.playedAt, timeClass: "rapid", nowIso: "2026-11-26T12:10:00.000Z" }
      );
      assert.equal(restoredA!.id, storedA!.id);
      assert.equal(restoredA!.archived, false);
      assert.equal(stillHiddenB!.id, storedB!.id);
      assert.equal(stillHiddenB!.archived, true);
      assert.equal(stillHiddenB!.archiveReason, "user");
      assert.equal(devA.service.listUserPuzzles({ gameId: draft.id }).length, 1);
      assert.equal(devA.store.listAttempts({ puzzleId: storedA!.id }).length, 1);

      // Sync restoration to Device B -> Device B restores same A.id and keeps B hidden!
      await syncGamesV1(devA.service, zone, { now: () => "2026-11-26T12:11:00.000Z" });
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-26T12:12:00.000Z" });
      assert.equal(devB.service.listUserPuzzles({ gameId: draft.id }).length, 1);
      assert.equal(devB.service.listUserPuzzles({ gameId: draft.id })[0]!.id, storedA!.id);
      assert.equal(devB.service.getUserPuzzle(storedB!.id)?.archived, true);
      assert.equal(devB.service.getUserPuzzle(storedB!.id)?.archiveReason, "user");
      assert.equal(devB.store.listAttempts({ puzzleId: storedA!.id }).length, 1);
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  }
});

test("GamesV1 outbox pushes only dirty records without full snapshot export and preserves mid-flight revision updates", async () => {
  for (const harness of HARNESSES) {
    const devA = await harness.create();
    const devB = await harness.create();
    try {
      const zone = new FakeGamesV1ZoneTransport();
      const drafts = Array.from({ length: 5 }, (_, idx) =>
        sampleGameDraft(`chess_com:outbox-${idx}`, `2026-11-28T0${idx}:00:00.000Z`)
      );
      devA.service.upsertImportedGames(drafts, "2026-11-28T09:00:00.000Z");

      // Initial sync seeds and pushes all 5 games + preferences.
      const first = await syncGamesV1(devA.service, zone, {
        now: () => "2026-11-28T09:01:00.000Z"
      });
      assert.ok(first.pushedRecordCount >= 6);
      assert.equal(devA.service.gamesV1.getOutboxStats().pendingCount, 0);
      assert.ok(devA.service.gamesV1.readState().outboxSeededAt);

      // Steady-state sync must NEVER call exportGamesV1Snapshot!
      let snapshotExportCalls = 0;
      const originalExport = devA.service.gamesV1.exportGamesV1Snapshot;
      devA.service.gamesV1.exportGamesV1Snapshot = () => {
        snapshotExportCalls += 1;
        return originalExport();
      };

      // Analyze just 1 game -> only 1 record staged & pushed.
      const targetId = drafts[2]!.id;
      devA.service.saveGamePlyEvaluations(targetId, [samplePlyEval(targetId, 1, false)], {
        analysisStatus: "pass1_done",
        analysisCheckpointPly: 1,
        whiteAccuracy: 82,
        blackAccuracy: 78,
        updatedAt: "2026-11-28T09:05:00.000Z"
      });
      assert.equal(devA.service.gamesV1.getOutboxStats().pendingCount, 1);

      // Intercept the in-flight pass1_done push and upgrade the same game locally to `complete`
      // before modifyRecords resolves -> optimistic revision check must keep it in outbox!
      let upgradedMidFlight = false;
      const midFlightTransport: GamesV1ZoneTransport = {
        ensureZone: () => zone.ensureZone(),
        fetchZoneChanges: (token) => zone.fetchZoneChanges(token),
        modifyRecords: async (input) => {
          if (!upgradedMidFlight) {
            upgradedMidFlight = true;
            devA.service.saveGamePlyEvaluations(
              targetId,
              [samplePlyEval(targetId, 1, true), samplePlyEval(targetId, 2, true)],
              {
                analysisStatus: "complete",
                analysisCheckpointPly: 2,
                whiteAccuracy: 86,
                blackAccuracy: 81,
                updatedAt: "2026-11-28T09:06:00.000Z"
              }
            );
          }
          return zone.modifyRecords(input);
        }
      };

      const incremental = await syncGamesV1(devA.service, midFlightTransport, {
        now: () => "2026-11-28T09:06:05.000Z"
      });
      assert.equal(snapshotExportCalls, 0, `${harness.label}: steady-state sync must not export full snapshot`);
      // Both pass1_done and the newer complete revision were pushed before syncGamesV1 drained the outbox!
      assert.equal(incremental.pushedRecordCount, 2);
      assert.equal(devA.service.gamesV1.getOutboxStats().pendingCount, 0);

      // Device B pulls and receives the `complete` game with 2 deep-verified ply evals!
      await syncGamesV1(devB.service, zone, { now: () => "2026-11-28T09:07:00.000Z" });
      assert.equal(devB.service.getImportedGame(targetId)?.analysisStatus, "complete");
      assert.equal(devB.service.listGamePlyEvaluations(targetId).length, 2);
      assert.equal(devB.service.gamesV1.getOutboxStats().pendingCount, 0);
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  }
});

test("GamesV1 byte-budget batching and CKErrorLimitExceeded halve-and-retry push large analyzed games reliably", async () => {
  const devA = await HARNESSES[1]!.create(); // SQLiteStore
  const devB = await HARNESSES[1]!.create();
  try {
    const gameCount = 8;
    const drafts = Array.from({ length: gameCount }, (_, idx) =>
      sampleGameDraft(`chess_com:large-${idx}`, `2026-11-28T10:0${idx}:00.000Z`)
    );
    devA.service.upsertImportedGames(drafts, "2026-11-28T11:00:00.000Z");

    // Populate each game with 40 ply evals (~22 KB JSON each -> 8 games ~176 KB).
    for (const draft of drafts) {
      const evals: StoredGamePlyEval[] = [];
      for (let ply = 1; ply <= 40; ply += 1) {
        evals.push(samplePlyEval(draft.id, ply, ply % 5 === 0));
      }
      devA.service.saveGamePlyEvaluations(draft.id, evals, {
        analysisStatus: "complete",
        analysisCheckpointPly: 40,
        whiteAccuracy: 88,
        blackAccuracy: 84,
        updatedAt: "2026-11-28T11:05:00.000Z"
      });
    }

    // Verify packGamesV1ModifyBatches splits strictly by byte budget.
    const packed = packGamesV1ModifyBatches(
      Array.from({ length: 10 }, (_, idx) => ({ id: idx, estimatedBytes: 30_000 })),
      50,
      70_000
    );
    assert.equal(packed.length, 5);
    assert.ok(packed.every((batch) => batch.length === 2));

    // Simulate CloudKit rejecting any modifyRecords call > 35 KB with CKErrorLimitExceeded,
    // while giving syncGamesV1 a larger maxBatchBytes (200 KB) so halve-and-retry is exercised!
    const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME, { maxModifyBytes: 35_000 });
    const pushRes = await syncGamesV1(devA.service, zone, {
      now: () => "2026-11-28T11:10:00.000Z",
      maxBatchRecords: 50,
      maxBatchBytes: 200_000
    });
    assert.equal(pushRes.pushedRecordCount, gameCount + 1); // 8 analyzed games + preferences
    assert.equal(devA.service.gamesV1.getOutboxStats().pendingCount, 0);
    // Confirm the transport actually saw oversized attempts before splitting down to fit!
    assert.ok(zone.modifyBatches.some((b) => b.saving.length > 1));

    // Confirm a single oversized record still surfaces GamesV1LimitExceededError cleanly.
    const tinyZone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME, { maxModifyBytes: 50 });
    devA.service.saveGamePlyEvaluations(drafts[0]!.id, [samplePlyEval(drafts[0]!.id, 1, true)], {
      analysisStatus: "complete",
      analysisCheckpointPly: 40,
      updatedAt: "2026-11-28T11:11:00.000Z"
    });
    await assert.rejects(
      () => syncGamesV1(devA.service, tinyZone, { now: () => "2026-11-28T11:11:05.000Z" }),
      GamesV1LimitExceededError
    );

    // Device B pulls all 8 fully analyzed games from `zone`!
    await syncGamesV1(devB.service, zone, { now: () => "2026-11-28T11:12:00.000Z" });
    for (const draft of drafts) {
      assert.equal(devB.service.getImportedGame(draft.id)?.analysisStatus, "complete");
      assert.equal(devB.service.listGamePlyEvaluations(draft.id).length, 40);
    }
  } finally {
    await devA.cleanup();
    await devB.cleanup();
  }
});

test("GamesV1 one-time upgrade seed enqueues only unsynced analyzed games from legacy synced_hashes", async () => {
  const devA = await HARNESSES[1]!.create(); // SQLiteStore
  try {
    const zone = new FakeGamesV1ZoneTransport();
    const drafts = Array.from({ length: 4 }, (_, idx) =>
      sampleGameDraft(`chess_com:legacy-${idx}`, `2026-11-28T12:0${idx}:00.000Z`)
    );
    devA.service.upsertImportedGames(drafts, "2026-11-28T12:10:00.000Z");

    // Sync all 4 unanalyzed games first, then simulate an upgraded DB where outbox is empty
    // and outboxSeededAt is cleared, while 2 games were analyzed pre-upgrade!
    await syncGamesV1(devA.service, zone, { now: () => "2026-11-28T12:11:00.000Z" });
    devA.service.saveGamePlyEvaluations(drafts[0]!.id, [samplePlyEval(drafts[0]!.id, 1, true)], {
      analysisStatus: "complete",
      analysisCheckpointPly: 1,
      whiteAccuracy: 91,
      blackAccuracy: 85,
      updatedAt: "2026-11-28T12:12:00.000Z"
    });
    devA.service.saveGamePlyEvaluations(drafts[1]!.id, [samplePlyEval(drafts[1]!.id, 1, true)], {
      analysisStatus: "complete",
      analysisCheckpointPly: 1,
      whiteAccuracy: 84,
      blackAccuracy: 80,
      updatedAt: "2026-11-28T12:12:00.000Z"
    });

    // Clear outbox and reset outboxSeededAt to simulate upgrading from schema v37.
    const pendingBefore = devA.service.gamesV1.listOutbox();
    devA.service.gamesV1.acknowledgeOutbox(pendingBefore, "2026-11-28T12:11:00.000Z");
    devA.service.gamesV1.writeState({ outboxSeededAt: null });

    const batchesBefore = zone.modifyBatches.length;
    const res = await syncGamesV1(devA.service, zone, { now: () => "2026-11-28T12:15:00.000Z" });
    assert.equal(res.pushedRecordCount, 2, "must push only the 2 newly-analyzed games, not the 2 unchanged ones");
    assert.ok(devA.service.gamesV1.readState().outboxSeededAt);
    assert.equal(zone.modifyBatches.length, batchesBefore + 1);
  } finally {
    await devA.cleanup();
  }
});

test("GamesV1 syncs opening_node_evals via sharded buckets with monotonic multi-device merge", async () => {
  for (const harness of HARNESSES) {
    const devA = await harness.create();
    const devB = await harness.create();
    try {
      const zone = new FakeGamesV1ZoneTransport();

      // Find two distinct FEN keys that map to the SAME shard so we test intra-shard union!
      const fen1 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
      const shard1 = openingEvalShardKey(fen1);
      let fenSameShard = "";
      for (let i = 1; i <= 500; i += 1) {
        const candidate = `rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - #${i}`;
        if (openingEvalShardKey(candidate) === shard1) {
          fenSameShard = candidate;
          break;
        }
      }
      assert.ok(fenSameShard.length > 0);

      const fenOverlap = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";

      const evalA1: StoredOpeningNodeEval = {
        fenKey: fen1,
        depth: 13,
        requestedMultiPv: 3,
        lines: [
          {
            move: "c7c5",
            score: { kind: "cp", sideToMoveCentipawns: -25, whiteCentipawns: 25 },
            pv: ["c7c5", "g1f3"]
          }
        ],
        maiaRatingBand: 1500,
        maiaMoveProbabilities: { c7c5: 0.42, e7e5: 0.31 },
        maiaFullLegal: true,
        updatedAt: "2026-11-28T13:00:00.000Z"
      };
      const evalAOverlap: StoredOpeningNodeEval = {
        fenKey: fenOverlap,
        depth: 13,
        requestedMultiPv: 1,
        lines: [{ move: "g1f3", score: { kind: "cp", sideToMoveCentipawns: 30, whiteCentipawns: 30 } }],
        maiaRatingBand: 1500,
        maiaMoveProbabilities: { g1f3: 0.65 },
        maiaFullLegal: true,
        updatedAt: "2026-11-28T13:00:00.000Z"
      };
      devA.service.mergeOpeningNodeEvalPatches([
        {
          fenKey: evalA1.fenKey,
          stockfish: { depth: evalA1.depth, requestedMultiPv: 3, lines: evalA1.lines },
          maia: {
            ratingBand: evalA1.maiaRatingBand!,
            moveProbabilities: evalA1.maiaMoveProbabilities!,
            fullLegal: true
          },
          updatedAt: evalA1.updatedAt
        },
        {
          fenKey: evalAOverlap.fenKey,
          stockfish: { depth: evalAOverlap.depth, requestedMultiPv: 1, lines: evalAOverlap.lines },
          maia: {
            ratingBand: evalAOverlap.maiaRatingBand!,
            moveProbabilities: evalAOverlap.maiaMoveProbabilities!,
            fullLegal: true
          },
          updatedAt: evalAOverlap.updatedAt
        }
      ]);
      await syncGamesV1(devA.service, zone, { now: () => "2026-11-28T13:01:00.000Z" });

      // Device B independently analyzes:
      // 1) a different FEN in the SAME shard (`fenSameShard`)
      // 2) the overlapping FEN at deeper depth 16 with MultiPV=3 WITHOUT Maia probabilities
      const evalBSameShard: StoredOpeningNodeEval = {
        fenKey: fenSameShard,
        depth: 13,
        requestedMultiPv: 1,
        lines: [{ move: "e7e5", score: { kind: "cp", sideToMoveCentipawns: -18, whiteCentipawns: 18 } }],
        updatedAt: "2026-11-28T13:02:00.000Z"
      };
      const evalBOverlapDeeper: StoredOpeningNodeEval = {
        fenKey: fenOverlap,
        depth: 16,
        requestedMultiPv: 3,
        lines: [
          {
            move: "g1f3",
            score: { kind: "cp", sideToMoveCentipawns: 34, whiteCentipawns: 34 },
            pv: ["g1f3", "b8c6"]
          }
        ],
        updatedAt: "2026-11-28T13:02:00.000Z"
      };
      devB.service.saveOpeningNodeEval(evalBSameShard);
      devB.service.saveOpeningNodeEval(evalBOverlapDeeper);

      // B syncs (pulls A, merges intra-shard union + preserves Maia on deeper overlap, pushes merged back)
      const syncB = await syncGamesV1(devB.service, zone, { now: () => "2026-11-28T13:03:00.000Z" });
      assert.ok(syncB.applied.openingNodeEvals >= 1);
      // A pulls merged state from B
      await syncGamesV1(devA.service, zone, { now: () => "2026-11-28T13:04:00.000Z" });

      for (const dev of [devA, devB]) {
        const synced1 = dev.service.getOpeningNodeEval(fen1);
        assert.equal(synced1?.depth, 13);
        assert.equal(synced1?.requestedMultiPv, 3);
        assert.equal(synced1?.maiaFullLegal, true);
        assert.equal(dev.service.getOpeningNodeEval(fenSameShard)?.depth, 13);
        const mergedOverlap = dev.service.getOpeningNodeEval(fenOverlap);
        assert.equal(mergedOverlap?.depth, 16, `${harness.label}: deeper Stockfish depth must win`);
        assert.equal(mergedOverlap?.requestedMultiPv, 3, `${harness.label}: requestedMultiPv must round-trip`);
        assert.equal(mergedOverlap?.maiaFullLegal, true, `${harness.label}: maiaFullLegal must be preserved`);
        assert.deepEqual(
          mergedOverlap?.maiaMoveProbabilities,
          { g1f3: 0.65 },
          `${harness.label}: Maia-2 move probabilities must be preserved when deeper copy lacked them`
        );
      }
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  }
});

test("GamesV1 syncs opening_puzzles and ug_op_* review schedules/attempts while keeping ProgressV2 clean", async () => {
  for (const harness of HARNESSES) {
    const devA = await harness.create();
    const devB = await harness.create();
    try {
      const gamesZone = new FakeGamesV1ZoneTransport();
      const progressZone = new FakeProgressV2Transport();

      const fenKey = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -";
      const openingPuzzleId = openingPuzzleIdFor({
        color: "b",
        fenKey,
        playedUci: "f7f6",
        bestUci: "b8c6",
        puzzleKind: "arrow_duel"
      });
      const openingPuzzle: StoredOpeningPuzzle = {
        id: openingPuzzleId,
        fenKey,
        color: "b",
        ply: 4,
        moveNumber: 2,
        puzzleKind: "arrow_duel",
        initialFen: `${fenKey} 1 2`,
        solutionMoves: ["f7f6", "f3e5", "f6e5"],
        stockfishEval: 180,
        stockfishBestMove: "b8c6",
        stockfishEvalAfterFirstMove: 180,
        punishmentLine: ["f3e5", "f6e5"],
        themes: ["opening", "openingLeak"],
        rating: 1350,
        caliberScore: 88,
        canonicalLine: "1. e4 e5 2. Nf3",
        createdAt: "2026-11-28T14:00:00.000Z",
        updatedAt: "2026-11-28T14:00:00.000Z",
        archived: false
      };

      devA.service.upsertOpeningPuzzle(openingPuzzle);
      devA.service.enrollReview(
        {
          puzzleId: openingPuzzleId,
          mode: "arrow_duel",
          ratingKey: "ug_my_game_puzzles:arrow_duel"
        },
        "2026-11-28T14:01:00.000Z"
      );
      devA.service.recordReviewAttempt(
        {
          puzzleId: openingPuzzleId,
          mode: "arrow_duel",
          ratingKey: "ug_my_game_puzzles:arrow_duel",
          result: "correct",
          submittedMove: "b8c6",
          expectedMove: "b8c6"
        },
        "2026-11-28T14:02:00.000Z"
      );

      await syncPracticeProgressV2(devA.service, progressZone, {
        desiredPhase: "sealed",
        deviceId: "dev-a",
        now: () => "2026-11-28T14:03:00.000Z"
      });
      // ProgressV2 MUST NOT contain any ug_op_* record (1.4.2 backward-compatibility contract!)
      assert.equal(
        progressZone.records.some((r) => r.payload.includes("ug_op_")),
        false,
        `${harness.label}: ProgressV2 must remain free of ug_op_* opening puzzle records`
      );

      await syncGamesV1(devA.service, gamesZone, { now: () => "2026-11-28T14:03:05.000Z" });
      const pullB = await syncGamesV1(devB.service, gamesZone, {
        now: () => "2026-11-28T14:04:00.000Z"
      });

      assert.equal(pullB.applied.openingPuzzles, 1);
      assert.equal(devB.service.getOpeningPuzzle(openingPuzzleId)?.canonicalLine, "1. e4 e5 2. Nf3");
      assert.equal(
        devB.store.listReviewQueue().some((item) => item.puzzleId === openingPuzzleId),
        true
      );
      assert.equal(devB.store.listAttempts({ puzzleId: openingPuzzleId }).length, 1);
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  }
});

test("GamesV1 invokes onRemoteApplied right after Phase-1 pull even if Phase-2 push fails", async () => {
  const devA = await HARNESSES[1]!.create();
  const devB = await HARNESSES[1]!.create();
  const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

  try {
    const gameA = sampleGameDraft("chess_com:live-pull-a");
    devA.service.upsertImportedGames([gameA], "2026-11-29T10:00:00.000Z");
    await syncGamesV1(devA.service, zone, { now: () => "2026-11-29T10:01:00.000Z" });

    // Device B has its own local unpushed game so Phase 2 will attempt a push.
    const gameB = sampleGameDraft("chess_com:live-pull-b");
    devB.service.upsertImportedGames([gameB], "2026-11-29T10:02:00.000Z");

    const events: string[] = [];
    const failingPushTransport: Parameters<typeof syncGamesV1>[1] = {
      ensureZone: () => zone.ensureZone(),
      fetchZoneChanges: (token) => zone.fetchZoneChanges(token),
      modifyRecords: async () => {
        events.push("push-attempted");
        throw new Error("simulated CloudKit network failure during push");
      }
    };

    await assert.rejects(
      () =>
        syncGamesV1(devB.service, failingPushTransport, {
          now: () => "2026-11-29T10:03:00.000Z",
          onRemoteApplied: (applied) => {
            events.push(`remote-applied:${applied.importedGames}`);
            // Imported game from Device A must already be queryable in SQLite for UI counts.
            assert.equal(devB.service.getImportedGamesSummary().totalCount, 2);
          }
        }),
      /simulated CloudKit network failure/
    );

    assert.deepEqual(events, ["remote-applied:1", "push-attempted"]);
  } finally {
    await devA.cleanup();
    await devB.cleanup();
  }
});

test("openingEvalShardKey matches 64-bit FNV-1a mod 64 bit-for-bit and hashCanonicalValue is key-order invariant", () => {
  const referenceBigIntShardKey = (fenKey: string): string => {
    let hash = 0xcbf29ce484222325n;
    for (let i = 0; i < fenKey.length; i += 1) {
      hash ^= BigInt(fenKey.charCodeAt(i));
      hash = BigInt.asUintN(64, hash * 0x100000001b3n);
    }
    return `s${String(Number(hash % 64n)).padStart(2, "0")}`;
  };

  for (let i = 0; i < 500; i += 1) {
    const fenKey = `rnbqkbnr/pppp${i % 8}ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R ${i % 2 === 0 ? "w" : "b"} KQkq - ${i}`;
    assert.equal(openingEvalShardKey(fenKey), referenceBigIntShardKey(fenKey));
  }

  const h1 = hashCanonicalValue({ b: 2, a: 1, nested: { y: "hello", x: [1, 2, undefined], z: undefined } });
  const h2 = hashCanonicalValue({ nested: { x: [1, 2, null], y: "hello" }, a: 1, b: 2 });
  const h3 = hashCanonicalValue({ a: 1, b: 3, nested: { x: [1, 2, null], y: "hello" } });
  assert.equal(h1.length, 32);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test("GamesV1 chunked pull yields incrementally, stays crash-safe when cancelled mid-pull, and resumes cleanly without false restage", async () => {
  const devA = await HARNESSES[1]!.create();
  const devB = await HARNESSES[1]!.create();
  const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

  try {
    const drafts: ImportedGameDraft[] = [];
    for (let i = 0; i < 60; i += 1) {
      drafts.push(sampleGameDraft(`chess_com:chunked-game-${String(i).padStart(3, "0")}`));
    }
    devA.service.upsertImportedGames(drafts, "2026-11-29T10:00:00.000Z");
    for (let i = 0; i < 60; i += 1) {
      const gameId = `chess_com:chunked-game-${String(i).padStart(3, "0")}`;
      devA.service.replaceGameUserPuzzles(
        gameId,
        [sampleExtractedPuzzle(gameId, { ply: 6 + (i % 4) })],
        { nowIso: "2026-11-29T10:01:00.000Z" }
      );
    }

    await syncGamesV1(devA.service, zone, { now: () => "2026-11-29T10:02:00.000Z" });

    // Cancel after 2 remote apply chunks (30 games landed) — serverChangeToken MUST NOT advance!
    const progressiveCounts: number[] = [];
    let yieldCount = 0;
    let keepRunning = true;
    await assert.rejects(
      () =>
        syncGamesV1(devB.service, zone, {
          now: () => "2026-11-29T10:03:00.000Z",
          isCurrent: () => keepRunning,
          yieldToEventLoop: async () => {
            yieldCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 0));
          },
          onRemoteApplied: () => {
            const count = devB.service.getImportedGamesSummary().totalCount;
            progressiveCounts.push(count);
            if (progressiveCounts.length === 2) {
              keepRunning = false;
            }
          }
        }),
      ProgressV2SyncCancelledError
    );

    assert.ok(yieldCount >= 4, `expected repeated yields during decode/apply, got ${yieldCount}`);
    assert.deepEqual(progressiveCounts, [15, 30]);
    assert.equal(devB.service.getImportedGamesSummary().totalCount, 30);
    assert.equal(
      devB.service.gamesV1.readState().serverChangeToken,
      undefined,
      "serverChangeToken must remain uncommitted when chunked pull is interrupted"
    );

    // Resume sync cleanly: finishes all 60 games & 60 puzzles with 0 spurious outbox restage!
    const resumeCounts: number[] = [];
    const resumed = await syncGamesV1(devB.service, zone, {
      now: () => "2026-11-29T10:04:00.000Z",
      onRemoteApplied: () => {
        resumeCounts.push(devB.service.getImportedGamesSummary().totalCount);
      }
    });
    assert.equal(resumed.status, "synced");
    assert.equal(devB.service.getImportedGamesSummary().totalCount, 60);
    assert.equal(devB.service.listUserPuzzles().length, 60);
    assert.ok(resumeCounts.length >= 4, `expected progressive chunk callbacks, got ${resumeCounts.length}`);
    assert.equal(resumeCounts[resumeCounts.length - 1], 60);
    assert.ok(devB.service.gamesV1.readState().serverChangeToken !== undefined);
    // Co-located game+puzzle chunks must keep puzzle_count accurate with zero spurious game restage.
    assert.equal(
      devB.service.listImportedGames().every((g) => g.puzzleCount === 1),
      true
    );
  } finally {
    await devA.cleanup();
    await devB.cleanup();
  }
});

test("1,000-game GamesV1 pull stays time-sliced with bounded per-slice latency on SQLite", async () => {
  const devA = await HARNESSES[1]!.create();
  const devB = await HARNESSES[1]!.create();
  const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);

  try {
    const GAME_COUNT = 1000;
    const drafts: ImportedGameDraft[] = [];
    for (let i = 0; i < GAME_COUNT; i += 1) {
      drafts.push(sampleGameDraft(`chess_com:bench-1k-${String(i).padStart(4, "0")}`));
    }
    devA.service.upsertImportedGames(drafts, "2026-11-29T10:00:00.000Z");

    await syncGamesV1(devA.service, zone, { now: () => "2026-11-29T10:01:00.000Z" });

    // Measure synchronous slice durations between yields while pulling all 1,000 games into fresh SQLite.
    const sliceDurationsMs: number[] = [];
    let sliceStartMs = performance.now();
    let remoteNotifications = 0;

    const pullResult = await syncGamesV1(devB.service, zone, {
      now: () => "2026-11-29T10:02:00.000Z",
      yieldToEventLoop: async () => {
        sliceDurationsMs.push(performance.now() - sliceStartMs);
        await new Promise((resolve) => setTimeout(resolve, 0));
        sliceStartMs = performance.now();
      },
      onRemoteApplied: () => {
        remoteNotifications += 1;
      }
    });
    sliceDurationsMs.push(performance.now() - sliceStartMs);

    const sorted = [...sliceDurationsMs].sort((a, b) => a - b);
    const maxSliceMs = sorted[sorted.length - 1] ?? 0;
    const p95SliceMs = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const totalActiveMs = sliceDurationsMs.reduce((sum, v) => sum + v, 0);

    console.log(
      `[GamesV1 1,000-game pull bench] slices=${sliceDurationsMs.length}, ` +
        `p95=${p95SliceMs.toFixed(1)}ms, max=${maxSliceMs.toFixed(1)}ms, ` +
        `totalActive=${totalActiveMs.toFixed(1)}ms, liveUpdates=${remoteNotifications}`
    );

    assert.equal(pullResult.applied.importedGames, GAME_COUNT);
    assert.equal(devB.service.getImportedGamesSummary().totalCount, GAME_COUNT);
    assert.ok(
      sliceDurationsMs.length >= 100,
      `expected >=100 non-blocking slices across decode/apply/seed, got ${sliceDurationsMs.length}`
    );
    assert.ok(
      remoteNotifications >= 50,
      `expected progressive live UI updates during 1k pull, got ${remoteNotifications}`
    );
    assert.ok(
      p95SliceMs < 150,
      `expected p95 sync slice < 150ms even on slow CI runners, got ${p95SliceMs.toFixed(1)}ms`
    );
  } finally {
    await devA.cleanup();
    await devB.cleanup();
  }
});

test("GamesV1 distinguishes newGames vs analyzedGames vs newUserPuzzles and emits pull/apply/push progress", async () => {
  for (const harness of HARNESSES) {
    const devA = await harness.create();
    const devB = await harness.create();
    const zone = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);
    try {
      // 1) Device A imports 3 unanalyzed games and pushes in multiple small batches (maxBatchRecords: 2).
      devA.service.upsertImportedGames(
        [
          sampleGameDraft("lichess:prog-1"),
          sampleGameDraft("lichess:prog-2"),
          sampleGameDraft("lichess:prog-3")
        ],
        "2026-12-01T10:00:00.000Z"
      );

      const pushEvents: GamesV1SyncProgress[] = [];
      const push1 = await syncGamesV1(devA.service, zone, {
        now: () => "2026-12-01T10:01:00.000Z",
        maxBatchRecords: 2,
        onProgress: (event) => pushEvents.push(event)
      });
      assert.ok(push1.pushedRecordCount >= 3);
      const pushPhases = pushEvents.filter(
        (event): event is Extract<GamesV1SyncProgress, { phase: "pushing" }> =>
          event.phase === "pushing"
      );
      assert.ok(pushPhases.length >= 2, `${harness.label}: expected multi-batch push progress`);
      assert.equal(pushPhases[pushPhases.length - 1]?.remainingRecords, 0);
      assert.ok(
        pushPhases[0]!.remainingRecords >= pushPhases[pushPhases.length - 1]!.remainingRecords,
        `${harness.label}: remaining push count should decrease`
      );

      // 2) Device B pulls the 3 unanalyzed games -> newGames=3, analyzedGames=0, newUserPuzzles=0.
      const pullEvents: GamesV1SyncProgress[] = [];
      const pull1 = await syncGamesV1(devB.service, zone, {
        now: () => "2026-12-01T10:02:00.000Z",
        onProgress: (event) => pullEvents.push(event)
      });
      assert.equal(pull1.applied.newGames, 3, `${harness.label}: 3 brand new games`);
      assert.equal(pull1.applied.analyzedGames, 0, `${harness.label}: 0 analyzed games initially`);
      assert.equal(pull1.applied.newUserPuzzles, 0);
      assert.ok(pullEvents.some((event) => event.phase === "pulling"));
      assert.ok(pullEvents.some((event) => event.phase === "applying" && event.totalItems >= 3));

      // 3) Device A analyzes 2 of those games and extracts 1 puzzle, then pushes.
      for (const gameId of ["lichess:prog-1", "lichess:prog-2"]) {
        devA.service.saveGamePlyEvaluations(gameId, samplePlyEvals(gameId, true), {
          analysisStatus: "complete",
          analysisCheckpointPly: 2,
          whiteAccuracy: 86,
          blackAccuracy: 81,
          updatedAt: "2026-12-01T10:03:00.000Z"
        });
      }
      devA.service.replaceGameUserPuzzles(
        "lichess:prog-1",
        [sampleExtractedPuzzle("prog1:p1", { estimatedRating: 1450, ratingSource: "sf_heuristic_v1" })],
        {
          opponentName: "bob",
          playedAt: "2026-11-25T12:00:00.000Z",
          timeClass: "rapid",
          nowIso: "2026-12-01T10:03:00.000Z"
        }
      );
      await syncGamesV1(devA.service, zone, { now: () => "2026-12-01T10:04:00.000Z" });

      // 4) Device B pulls the analysis updates -> newGames=0, analyzedGames=2, newUserPuzzles=1.
      const pull2 = await syncGamesV1(devB.service, zone, {
        now: () => "2026-12-01T10:05:00.000Z"
      });
      assert.equal(pull2.applied.newGames, 0, `${harness.label}: existing games should not recount as newGames`);
      assert.equal(pull2.applied.analyzedGames, 2, `${harness.label}: 2 games newly completed analysis`);
      assert.equal(pull2.applied.newUserPuzzles, 1, `${harness.label}: 1 new puzzle arrived`);

      // 5) Re-pulling with expired token (already-analyzed locally) should report 0 new/analyzed delta.
      devB.service.gamesV1.writeState({ serverChangeToken: null, serverChangeTokenFingerprint: null });
      const pull3 = await syncGamesV1(devB.service, zone, {
        now: () => "2026-12-01T10:06:00.000Z"
      });
      assert.equal(pull3.applied.importedGames, 3);
      assert.equal(pull3.applied.newGames, 0, `${harness.label}: token rebuild must not double-count newGames`);
      assert.equal(pull3.applied.analyzedGames, 0, `${harness.label}: token rebuild must not double-count analyzedGames`);
      assert.equal(pull3.applied.newUserPuzzles, 0, `${harness.label}: token rebuild must not double-count newUserPuzzles`);
    } finally {
      await devA.cleanup();
      await devB.cleanup();
    }
  }
});

test("mergeStoredOpeningNodeEvals is associative and commutative across mixed Stockfish/Maia triples and never lets empty deeper rows displace usable lines", () => {
  const fenKey = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -";
  const recA: StoredOpeningNodeEval = {
    fenKey,
    depth: 13,
    requestedMultiPv: 3,
    lines: [
      { move: "b8c6", score: { kind: "cp", sideToMoveCentipawns: -20, whiteCentipawns: 20 }, pv: ["b8c6", "f1b5"] }
    ],
    updatedAt: "2026-12-01T10:00:00.000Z"
  };
  const recB: StoredOpeningNodeEval = {
    fenKey,
    depth: 13,
    requestedMultiPv: 3,
    lines: [
      { move: "g8f6", score: { kind: "cp", sideToMoveCentipawns: -20, whiteCentipawns: 20 }, pv: ["g8f6", "f3e5"] }
    ],
    updatedAt: "2026-12-01T11:00:00.000Z"
  };
  const recC: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1500,
    maiaMoveProbabilities: { b8c6: 0.62, g8f6: 0.25 },
    maiaFullLegal: true,
    updatedAt: "2026-12-01T12:00:00.000Z"
  };

  // Associativity & commutativity across all 6 triple merge orders:
  // A(t1, SF LA), B(t2, SF LB), C(t3, Maia-only) MUST yield identical Stockfish lines and Maia probs!
  const orders = [
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(recA, recC), recB),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(recA, recB), recC),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(recB, recC), recA),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(recB, recA), recC),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(recC, recA), recB),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(recC, recB), recA)
  ];
  for (let i = 1; i < orders.length; i += 1) {
    assert.deepEqual(orders[i], orders[0], `merge order ${i} diverged from order 0`);
  }

  // Idempotence and shard replay stability
  const merged = orders[0]!;
  assert.deepEqual(mergeStoredOpeningNodeEvals(merged, merged), merged);
  const shardReplay = mergeOpeningEvalShards([merged], [merged]);
  assert.equal(shardReplay.changedLocal.length, 0, "replaying converged shard must produce 0 local changes");

  // Equal-timestamp commutativity for both Stockfish and Maia lanes
  const eq1: StoredOpeningNodeEval = {
    fenKey,
    depth: 13,
    requestedMultiPv: 3,
    lines: [{ move: "b8c6", score: { kind: "cp", sideToMoveCentipawns: -20, whiteCentipawns: 20 } }],
    maiaRatingBand: 1400,
    maiaMoveProbabilities: { b8c6: 0.7 },
    maiaFullLegal: true,
    updatedAt: "2026-12-01T12:00:00.000Z"
  };
  const eq2: StoredOpeningNodeEval = {
    fenKey,
    depth: 13,
    requestedMultiPv: 3,
    lines: [{ move: "d7d6", score: { kind: "cp", sideToMoveCentipawns: -25, whiteCentipawns: 25 } }],
    maiaRatingBand: 1600,
    maiaMoveProbabilities: { d7d6: 0.5 },
    maiaFullLegal: true,
    updatedAt: "2026-12-01T12:00:00.000Z"
  };
  assert.deepEqual(
    mergeStoredOpeningNodeEvals(eq1, eq2),
    mergeStoredOpeningNodeEvals(eq2, eq1),
    "equal-timestamp merge must be strictly commutative"
  );

  // Two-Maia + later Stockfish-only triple MUST be strictly associative & commutative across all 6 orders
  const maiaA: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1500,
    maiaMoveProbabilities: { b8c6: 0.61, g8f6: 0.29 },
    maiaFullLegal: true,
    updatedAt: "2026-12-01T10:00:00.000Z"
  };
  const maiaB: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1700,
    maiaMoveProbabilities: { b8c6: 0.55, g8f6: 0.35 },
    maiaFullLegal: true,
    updatedAt: "2026-12-01T11:00:00.000Z"
  };
  const sfOnlyC: StoredOpeningNodeEval = {
    fenKey,
    depth: 13,
    requestedMultiPv: 3,
    lines: [{ move: "b8c6", score: { kind: "cp", sideToMoveCentipawns: -20, whiteCentipawns: 20 } }],
    updatedAt: "2026-12-01T12:00:00.000Z"
  };
  const twoMaiaOrders = [
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaA, sfOnlyC), maiaB),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaA, maiaB), sfOnlyC),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaB, sfOnlyC), maiaA),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaB, maiaA), sfOnlyC),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(sfOnlyC, maiaA), maiaB),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(sfOnlyC, maiaB), maiaA)
  ];
  for (let i = 1; i < twoMaiaOrders.length; i += 1) {
    assert.deepEqual(
      twoMaiaOrders[i],
      twoMaiaOrders[0],
      `two-Maia + SF-only merge order ${i} diverged from order 0`
    );
  }
  assert.equal(twoMaiaOrders[0]!.maiaRatingBand, 1700);
  assert.equal(twoMaiaOrders[0]!.lines.length, 1);

  // Pure Maia triple mixing fullLegal & non-fullLegal with later non-fullLegal timestamp MUST be associative
  const maiaFull1500: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1500,
    maiaMoveProbabilities: { b8c6: 0.6, g8f6: 0.3 },
    maiaFullLegal: true,
    updatedAt: "2026-12-01T10:00:00.000Z"
  };
  const maiaPartial1600: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1600,
    maiaMoveProbabilities: { b8c6: 0.58 },
    maiaFullLegal: false,
    updatedAt: "2026-12-01T15:00:00.000Z"
  };
  const maiaFull1700: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1700,
    maiaMoveProbabilities: { b8c6: 0.52, g8f6: 0.38 },
    maiaFullLegal: true,
    updatedAt: "2026-12-01T13:00:00.000Z"
  };
  const pureMaiaOrders = [
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaFull1500, maiaPartial1600), maiaFull1700),
    mergeStoredOpeningNodeEvals(maiaFull1500, mergeStoredOpeningNodeEvals(maiaPartial1600, maiaFull1700)),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaPartial1600, maiaFull1700), maiaFull1500),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaFull1700, maiaFull1500), maiaPartial1600),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaFull1700, maiaPartial1600), maiaFull1500),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(maiaPartial1600, maiaFull1500), maiaFull1700)
  ];
  for (let i = 1; i < pureMaiaOrders.length; i += 1) {
    assert.deepEqual(
      pureMaiaOrders[i],
      pureMaiaOrders[0],
      `pure-Maia mixed fullLegal merge order ${i} diverged from order 0`
    );
  }
  assert.equal(pureMaiaOrders[0]!.maiaRatingBand, 1700);
  assert.equal(pureMaiaOrders[0]!.maiaFullLegal, true);

  // Downward rating-band backfill: newer lower band 1400 MUST defeat older higher band 1700
  // even when older 1700 previously merged with a later Stockfish-only update!
  const oldMaia1700: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1700,
    maiaMoveProbabilities: { b8c6: 0.5, g8f6: 0.4 },
    maiaFullLegal: true,
    maiaUpdatedAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z"
  };
  const newerLowerMaia1400: StoredOpeningNodeEval = {
    fenKey,
    depth: 0,
    lines: [],
    maiaRatingBand: 1400,
    maiaMoveProbabilities: { b8c6: 0.65, g8f6: 0.25 },
    maiaFullLegal: true,
    maiaUpdatedAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z"
  };
  const laterSfOnly: StoredOpeningNodeEval = {
    fenKey,
    depth: 15,
    requestedMultiPv: 3,
    lines: [{ move: "b8c6", score: { kind: "cp", sideToMoveCentipawns: -22, whiteCentipawns: 22 } }],
    updatedAt: "2026-12-06T10:00:00.000Z"
  };
  const downwardOrders = [
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(oldMaia1700, laterSfOnly), newerLowerMaia1400),
    mergeStoredOpeningNodeEvals(oldMaia1700, mergeStoredOpeningNodeEvals(laterSfOnly, newerLowerMaia1400)),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(newerLowerMaia1400, oldMaia1700), laterSfOnly),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(newerLowerMaia1400, laterSfOnly), oldMaia1700),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(laterSfOnly, oldMaia1700), newerLowerMaia1400),
    mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(laterSfOnly, newerLowerMaia1400), oldMaia1700)
  ];
  for (let i = 1; i < downwardOrders.length; i += 1) {
    assert.deepEqual(
      downwardOrders[i],
      downwardOrders[0],
      `downward band-change merge order ${i} diverged from order 0`
    );
  }
  assert.equal(downwardOrders[0]!.maiaRatingBand, 1400, "newer lower band 1400 must beat older 1700");
  assert.equal(downwardOrders[0]!.maiaUpdatedAt, "2026-12-05T10:00:00.000Z");
  assert.equal(downwardOrders[0]!.depth, 15);

  // Randomized algebraic property check (3,000 triples) across legacy/explicit maiaUpdatedAt,
  // mixed fullLegal, SF-only, Maia-only, and equal-timestamp records.
  let seed = 0x9e3779b9;
  const nextInt = (max: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % max;
  };
  const times = [
    "2026-11-01T10:00:00.000Z",
    "2026-11-15T10:00:00.000Z",
    "2026-12-01T10:00:00.000Z",
    "2026-12-05T10:00:00.000Z"
  ];
  const bands = [1200, 1400, 1500, 1700];
  const moves = ["b8c6", "g8f6", "d7d6"];
  const randomRecord = (): StoredOpeningNodeEval => {
    const hasSf = nextInt(3) !== 0;
    const hasMaia = nextInt(3) !== 0;
    const updatedAt = times[nextInt(times.length)]!;
    const maiaAt = times[nextInt(times.length)]!;
    const explicitMaiaTs = hasMaia && nextInt(2) === 1;
    const widthChoice = nextInt(4);
    const move = moves[nextInt(moves.length)]!;
    return {
      fenKey,
      depth: hasSf ? [0, 13, 15][nextInt(3)]! : nextInt(2) === 0 ? 0 : 14,
      ...(widthChoice === 0 ? {} : { requestedMultiPv: widthChoice }),
      lines: hasSf
        ? [
            {
              move,
              score: { kind: "cp", sideToMoveCentipawns: -20, whiteCentipawns: 20 }
            }
          ]
        : [],
      ...(hasMaia
        ? {
            maiaRatingBand: bands[nextInt(bands.length)]!,
            maiaMoveProbabilities: { [move]: 0.5 + nextInt(4) * 0.1 },
            ...(nextInt(2) === 1 ? { maiaFullLegal: true } : {}),
            ...(explicitMaiaTs ? { maiaUpdatedAt: maiaAt <= updatedAt ? maiaAt : updatedAt } : {})
          }
        : {}),
      updatedAt
    };
  };
  for (let i = 0; i < 3000; i += 1) {
    const a = randomRecord();
    const b = randomRecord();
    const c = randomRecord();
    assert.deepEqual(mergeStoredOpeningNodeEvals(a, a), a, `idempotence failed at ${i}`);
    assert.deepEqual(
      mergeStoredOpeningNodeEvals(a, b),
      mergeStoredOpeningNodeEvals(b, a),
      `commutativity failed at ${i}`
    );
    assert.deepEqual(
      mergeStoredOpeningNodeEvals(mergeStoredOpeningNodeEvals(a, b), c),
      mergeStoredOpeningNodeEvals(a, mergeStoredOpeningNodeEvals(b, c)),
      `associativity failed at ${i}`
    );
  }

  // Legacy requestedMultiPv: undefined vs 3 commutativity
  const legacyUndef: StoredOpeningNodeEval = {
    fenKey,
    depth: 13,
    lines: [{ move: "b8c6", score: { kind: "cp", sideToMoveCentipawns: -20, whiteCentipawns: 20 } }],
    updatedAt: "2026-12-01T12:00:00.000Z"
  };
  const explicit3: StoredOpeningNodeEval = {
    ...legacyUndef,
    requestedMultiPv: 3
  };
  assert.deepEqual(
    mergeStoredOpeningNodeEvals(legacyUndef, explicit3),
    mergeStoredOpeningNodeEvals(explicit3, legacyUndef),
    "legacy undefined vs explicit requestedMultiPv=3 must be commutative"
  );

  // Deeper empty record must NEVER displace usable Stockfish lines
  const deeperEmpty: StoredOpeningNodeEval = {
    fenKey,
    depth: 20,
    lines: [],
    updatedAt: "2026-12-01T15:00:00.000Z"
  };
  const usable: StoredOpeningNodeEval = {
    fenKey,
    depth: 13,
    requestedMultiPv: 3,
    lines: [{ move: "b8c6", score: { kind: "cp", sideToMoveCentipawns: -20, whiteCentipawns: 20 } }],
    updatedAt: "2026-12-01T10:00:00.000Z"
  };
  for (const res of [
    mergeStoredOpeningNodeEvals(usable, deeperEmpty),
    mergeStoredOpeningNodeEvals(deeperEmpty, usable)
  ]) {
    assert.equal(res.lines.length, 1);
    assert.equal(res.depth, 13);
    assert.equal(res.requestedMultiPv, 3);
  }
});

test("PackBackedPracticeStore invalidates PracticeService opening caches on remote GamesV1 apply before any UI callback so local Maia patch preserves remote MultiPV=3 lines", async () => {
  const dirA = await mkdtemp(join(tmpdir(), "chessticize-pack-sync-a-"));
  const dirB = await mkdtemp(join(tmpdir(), "chessticize-pack-sync-b-"));
  try {
    const sqliteA = new SQLiteStore(join(dirA, "a.sqlite"));
    sqliteA.migrate();
    const sqliteB = new SQLiteStore(join(dirB, "b.sqlite"));
    sqliteB.migrate();
    const packStoreA = new PackBackedPracticeStore(sqliteA, new MemoryStore());
    const packStoreB = new PackBackedPracticeStore(sqliteB, new MemoryStore());
    const serviceA = new PracticeService(packStoreA);
    const serviceB = new PracticeService(packStoreB);
    serviceA.saveSettings({ ...serviceA.getSettings(), sync: { iCloudEnabled: true } });
    serviceB.saveSettings({ ...serviceB.getSettings(), sync: { iCloudEnabled: true } });

    const zone = new FakeGamesV1ZoneTransport();
    const fenKey = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";

    // Device A starts with a local depth-13 MultiPV=1 eval and warms all PracticeService RAM caches
    serviceA.saveOpeningNodeEval({
      fenKey,
      depth: 13,
      requestedMultiPv: 1,
      lines: [{ move: "g1f3", score: { kind: "cp", sideToMoveCentipawns: 25, whiteCentipawns: 25 } }],
      updatedAt: "2026-12-01T10:00:00.000Z"
    });
    serviceA.upsertImportedGames([sampleGameDraft("chess_com:sync-cache-a1")], "2026-12-01T10:00:00.000Z");
    const preSyncSnap = serviceA.getOpeningRepertoireSnapshot();
    assert.equal(preSyncSnap.totalMatchingGames, 1);
    assert.equal(serviceA.getOpeningNodeEvalsMap().get(fenKey)?.requestedMultiPv, 1);

    // Device B pushes a richer depth-15 MultiPV=3 eval and a new game
    serviceB.saveOpeningNodeEval({
      fenKey,
      depth: 15,
      requestedMultiPv: 3,
      lines: [
        { move: "g1f3", score: { kind: "cp", sideToMoveCentipawns: 30, whiteCentipawns: 30 }, pv: ["g1f3", "b8c6"] },
        { move: "f1c4", score: { kind: "cp", sideToMoveCentipawns: 20, whiteCentipawns: 20 }, pv: ["f1c4", "g8f6"] },
        { move: "b1c3", score: { kind: "cp", sideToMoveCentipawns: 15, whiteCentipawns: 15 }, pv: ["b1c3", "g8f6"] }
      ],
      updatedAt: "2026-12-01T10:05:00.000Z"
    });
    serviceB.upsertImportedGames([sampleGameDraft("chess_com:sync-cache-b2")], "2026-12-01T10:05:00.000Z");
    await syncGamesV1(serviceB, zone, { now: () => "2026-12-01T10:06:00.000Z" });

    // Device A pulls from iCloud WITHOUT calling any UI callback (simulating 350ms throttle window / !isCurrent drop)
    await syncGamesV1(serviceA, zone, { now: () => "2026-12-01T10:07:00.000Z" });

    // Even before any UI callback, PracticeService MUST immediately see the synced depth-15 MultiPV=3 eval & 2nd game!
    assert.equal(serviceA.getOpeningNodeEval(fenKey)?.depth, 15);
    assert.equal(serviceA.getOpeningNodeEval(fenKey)?.requestedMultiPv, 3);
    assert.equal(serviceA.getOpeningNodeEval(fenKey)?.lines.length, 3);
    assert.equal(serviceA.peekInMemoryOpeningRepertoireSnapshot(), null, "stale RAM snapshot must be invalidated");
    assert.equal(serviceA.getOpeningRepertoireSnapshot().totalMatchingGames, 2);

    // Now commit a local Maia-only patch immediately after sync: MUST preserve remote depth-15 MultiPV=3 lines!
    serviceA.mergeOpeningNodeEvalPatches([
      {
        fenKey,
        maia: {
          ratingBand: 1500,
          moveProbabilities: { g1f3: 0.72, f1c4: 0.18 },
          fullLegal: true
        },
        updatedAt: "2026-12-01T10:08:00.000Z"
      }
    ]);
    const freshRead = sqliteA.getOpeningNodeEval(fenKey);
    assert.equal(freshRead?.depth, 15, "remote depth-15 must survive local Maia patch");
    assert.equal(freshRead?.requestedMultiPv, 3, "remote MultiPV=3 must survive local Maia patch");
    assert.equal(freshRead?.lines.length, 3, "remote 3 lines must survive local Maia patch");
    assert.deepEqual(freshRead?.maiaMoveProbabilities, { g1f3: 0.72, f1c4: 0.18 });

    // Remote metadata-only cohort change (marking black opponent as AI bot) MUST invalidate
    // Device A's warm default repertoire snapshot (which excludes bot games by default).
    const warmBeforeBotUpdate = serviceA.getOpeningRepertoireSnapshot();
    assert.equal(warmBeforeBotUpdate.totalMatchingGames, 2);
    const updatedBotDraft = {
      ...sampleGameDraft("chess_com:sync-cache-b2"),
      black: { ...sampleGameDraft("chess_com:sync-cache-b2").black, isAi: true }
    };
    serviceB.upsertImportedGames([updatedBotDraft], "2026-12-01T10:09:00.000Z");
    await syncGamesV1(serviceB, zone, { now: () => "2026-12-01T10:10:00.000Z" });
    await syncGamesV1(serviceA, zone, { now: () => "2026-12-01T10:11:00.000Z" });
    assert.equal(
      serviceA.peekInMemoryOpeningRepertoireSnapshot(),
      null,
      "remote isAi metadata change must invalidate warm opening snapshot"
    );
    assert.equal(
      serviceA.getOpeningRepertoireSnapshot().totalMatchingGames,
      1,
      "bot-flagged game must be excluded from default excludeBotGames cohort after sync"
    );
  } finally {
    await rm(dirA, { recursive: true, force: true });
    await rm(dirB, { recursive: true, force: true });
  }
});

test("MemoryStore invalidates PracticeService opening caches on remote isAi cohort metadata update", async () => {
  const storeA = new MemoryStore();
  const storeB = new MemoryStore();
  const serviceA = new PracticeService(storeA);
  const serviceB = new PracticeService(storeB);
  serviceA.saveSettings({ ...serviceA.getSettings(), sync: { iCloudEnabled: true } });
  serviceB.saveSettings({ ...serviceB.getSettings(), sync: { iCloudEnabled: true } });
  const zone = new FakeGamesV1ZoneTransport();

  const game = sampleGameDraft("chess_com:mem-bot-flag");
  serviceB.upsertImportedGames([game], "2026-12-01T10:00:00.000Z");
  await syncGamesV1(serviceB, zone, { now: () => "2026-12-01T10:01:00.000Z" });
  await syncGamesV1(serviceA, zone, { now: () => "2026-12-01T10:02:00.000Z" });
  assert.equal(serviceA.getOpeningRepertoireSnapshot().totalMatchingGames, 1);

  serviceB.upsertImportedGames(
    [{ ...game, black: { ...game.black, isAi: true } }],
    "2026-12-01T10:03:00.000Z"
  );
  await syncGamesV1(serviceB, zone, { now: () => "2026-12-01T10:04:00.000Z" });
  await syncGamesV1(serviceA, zone, { now: () => "2026-12-01T10:05:00.000Z" });
  assert.equal(serviceA.peekInMemoryOpeningRepertoireSnapshot(), null);
  assert.equal(serviceA.getOpeningRepertoireSnapshot().totalMatchingGames, 0);
});
