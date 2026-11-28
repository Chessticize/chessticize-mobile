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
  MemoryStore,
  mergeStoredUserPuzzles,
  PracticeService,
  ProgressV2ChangeTokenExpiredError,
  SQLiteStore,
  syncGamesV1,
  syncPracticeProgressV2,
  type GamesV1ZoneTransport,
  type PracticeStore,
  type StoredGamePlyEval,
  type StoredUserPuzzle
} from "../src/index.ts";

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
