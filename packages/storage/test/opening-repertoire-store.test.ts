import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  applyMaiaGameMove,
  beginArrowDuelPuzzle,
  beginLinePuzzle,
  createMaiaGameState,
  createRepertoireCpScore,
  currentExpectedMove,
  DEFAULT_MAIA_SETUP_PREFERENCES,
  normalizeRepertoireFenKey,
  submitArrowDuelChoice,
  submitLineMove,
  type ImportedGameDraft
} from "../../core/src/index.ts";
import {
  buildContrastiveSiblingDuelFromFinding,
  buildOpeningPuzzleFromFinding,
  dedupePuzzlesByDecisionPosition,
  extractCompanionOpeningPuzzleIds,
  isOpeningPuzzleId,
  meetsOpeningPuzzleQualityBar,
  MemoryStore,
  openingPuzzleIdFor,
  PracticeService,
  puzzleDecisionPositionKey,
  removableCompanionOpeningPuzzleIds,
  SQLiteStore,
  userPuzzleReviewContextFor,
  withCompanionOpeningPuzzleIds,
  type StoredOpeningNodeEval,
  type StoredOpeningPuzzle
} from "../src/index.ts";
import { Chess } from "chess.js";

function makeImportedGame(
  id: string,
  userColor: "w" | "b",
  winner: "w" | "b" | "none",
  movesStr: string,
  playedAt = "2026-11-20T12:00:00.000Z"
): ImportedGameDraft {
  const result = winner === "w" ? "1-0" : winner === "b" ? "0-1" : "1/2-1/2";
  return {
    id,
    platform: "lichess",
    username: "tester",
    userColor,
    playedAt,
    timeControl: "300+0",
    timeClass: "blitz",
    rated: true,
    white: { username: userColor === "w" ? "tester" : "opp", rating: 1450, isAi: false },
    black: { username: userColor === "b" ? "tester" : "opp", rating: 1450, isAi: false },
    winner,
    termination: "resign",
    pgn: `[Event "Blitz"]\n[Result "${result}"]\n\n${movesStr} ${result}\n`
  };
}

function fenKeyAfter(sans: readonly string[]): string {
  const c = new Chess();
  for (const s of sans) c.move(s);
  return normalizeRepertoireFenKey(c.fen());
}

test("SQLiteStore persists, queries, updates, and clears opening_node_evals across reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-openings-store-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store1 = new SQLiteStore(dbPath);
    store1.migrate();

    const fenKey = fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]);
    const record: StoredOpeningNodeEval = {
      fenKey,
      depth: 14,
      lines: [
        { move: "e2e4", score: createRepertoireCpScore(53, "w"), pv: ["e2e4", "f5g6"] }
      ],
      maiaRatingBand: 1400,
      maiaMoveProbabilities: { e2e4: 0.35, g2g4: 0.45 },
      updatedAt: "2026-11-28T10:00:00.000Z"
    };
    store1.upsertOpeningNodeEval(record);
    assert.deepEqual(store1.getOpeningNodeEval(fenKey), record);
    store1.close();

    // Reopen and verify persistence
    const store2 = new SQLiteStore(dbPath);
    store2.migrate();
    assert.deepEqual(store2.getOpeningNodeEval(fenKey), record);
    assert.equal(store2.listOpeningNodeEvals([fenKey]).length, 1);
    assert.equal(store2.listOpeningNodeEvals(["nonexistent"]).length, 0);
    store2.deleteOpeningNodeEvals();
    assert.equal(store2.listOpeningNodeEvals().length, 0);
    store2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("PracticeService opening repertoire snapshot excludes [SetUp 1] sparring games and preserves active rated Maia game", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  // Seed a paused rated Maia game in the active slot
  const ratedGame = createMaiaGameState({
    id: "rated-active-1",
    preferences: { ...DEFAULT_MAIA_SETUP_PREFERENCES, rated: true, colorPreference: "w" },
    userRating: 1400,
    nowMs: 1_700_000_000_000,
    nowIso: "2026-11-28T09:00:00.000Z"
  });
  service.saveActiveMaiaGame(ratedGame);

  // Run and complete an ephemeral FEN-seeded opening sparring game
  const alienFen = "rnbqkb1r/pp2pppp/2p2n2/6N1/3P4/8/PPP2PPP/R1BQKBNR b KQkq - 2 5";
  let spar = createMaiaGameState({
    id: "spar-1",
    preferences: { ...DEFAULT_MAIA_SETUP_PREFERENCES, rated: true, colorPreference: "b" },
    userRating: 1400,
    initialFen: alienFen,
    nowMs: 1_700_000_100_000,
    nowIso: "2026-11-28T09:05:00.000Z"
  });
  spar = applyMaiaGameMove(spar, "c6c5", { nowMs: 1_700_000_105_000 }).state;
  spar = { ...spar, status: "finished", winner: "b", endReason: "resign" };

  const completed = service.completeMaiaGame(spar, "tester", "2026-11-28T09:10:00.000Z");
  assert.ok(completed.savedGameId, "sparring game is still saved for Game Review");
  assert.equal(
    service.getActiveMaiaGame()?.id,
    "rated-active-1",
    "ephemeral opening sparring must NOT clear or overwrite active rated Maia game"
  );

  // Import normal games and verify sparring game ([SetUp "1"]) is excluded from repertoire tree
  const normalGames: ImportedGameDraft[] = [];
  for (let i = 0; i < 6; i++) {
    normalGames.push(
      makeImportedGame(
        `g-w-${i}`,
        "w",
        i < 4 ? "w" : "b",
        "1. d4 d5 2. Nc3 Nf6 3. Bf4 e6 4. e3 c5 5. dxc5 Bxc5"
      )
    );
  }
  service.upsertImportedGames(normalGames, "2026-11-28T10:00:00.000Z");

  // Cache Stockfish evals for the dxc5 leak
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "e6", "e3", "c5"]),
    depth: 14,
    lines: [{ move: "c3b5", score: createRepertoireCpScore(50, "w"), pv: ["c3b5", "b8a6"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "e6", "e3", "c5", "dxc5"]),
    depth: 14,
    lines: [{ move: "f8c5", score: createRepertoireCpScore(-30, "b"), pv: ["f8c5", "g1f3"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });

  const snapshot = service.getOpeningRepertoireSnapshot();
  assert.equal(snapshot.analysis.totalGames, 6, "sparring game must be excluded from repertoire stats");
  assert.equal(snapshot.analysis.black.totalGames, 0);
  assert.equal(snapshot.cachedEvalCount, 2);
  assert.ok(
    snapshot.analysis.white.activeLeaks.some((l) => l.playedSan === "dxc5" && l.bestSan === "Nb5")
  );
  // Per-color evalCoverage must accurately reflect covered vs pending targets per color
  assert.ok(snapshot.evalCoverage.white.covered >= 2);
  assert.equal(snapshot.evalCoverage.black.total, 0);
});

test("SQLiteStore persists opening_puzzles without imported_games FK crash, supports Review enrollment & reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-openings-puzzle-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store1 = new SQLiteStore(dbPath);
    store1.migrate();
    const service1 = new PracticeService(store1);

    // Two FENs that share the exact same first 32 characters (ranks 8-4) must NEVER collide!
    const fenA = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const fenB = "rnbqkbnr/pppppppp/8/8/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 1";
    const idA = openingPuzzleIdFor({
      color: "b",
      fenKey: normalizeRepertoireFenKey(fenA),
      playedUci: "e7e5",
      bestUci: "c7c5",
      puzzleKind: "arrow_duel"
    });
    const idB = openingPuzzleIdFor({
      color: "b",
      fenKey: normalizeRepertoireFenKey(fenB),
      playedUci: "e7e5",
      bestUci: "c7c5",
      puzzleKind: "arrow_duel"
    });
    assert.notEqual(idA, idB, "FENs differing only on ranks 1-3 must produce distinct opening puzzle IDs");

    const draft: StoredOpeningPuzzle = {
      id: idA,
      fenKey: normalizeRepertoireFenKey(fenA),
      color: "b",
      ply: 1,
      moveNumber: 1,
      puzzleKind: "arrow_duel",
      initialFen: fenA,
      // Arrow Duel convention: solutionMoves[0] is the habitual wrong move, stockfishBestMove is the best move
      solutionMoves: ["e7e5", "g1f3", "b8c6", "f1b5"],
      stockfishEval: 25,
      stockfishBestMove: "c7c5",
      stockfishEvalAfterFirstMove: 120,
      punishmentLine: ["g1f3", "b8c6", "f1b5"],
      themes: ["opening"],
      rating: 1450,
      caliberScore: 88,
      canonicalLine: "1. e4",
      createdAt: "2026-11-28T10:00:00.000Z",
      updatedAt: "2026-11-28T10:00:00.000Z",
      archived: false
    };

    // Must succeed in REAL SQLite with ZERO imported_games rows (no FK crash!)
    const saved = service1.upsertOpeningPuzzle(draft);
    assert.equal(saved.id, idA);
    assert.deepEqual(saved.punishmentLine, ["g1f3", "b8c6", "f1b5"]);

    // Must be resolvable via getPuzzle and enrollable in FSRS Review under canonical ratingKey!
    const puzzle = store1.getPuzzle(saved.id);
    assert.ok(puzzle, "opening puzzle must resolve via store.getPuzzle");
    assert.deepEqual(puzzle.userGameMeta?.punishmentLine, ["g1f3", "b8c6", "f1b5"]);

    const reviewCtx = userPuzzleReviewContextFor({ id: saved.id, puzzleKind: "arrow_duel" });
    service1.enrollReview(reviewCtx);
    assert.ok(service1.getReviewQueueState(reviewCtx), "opening puzzle must enroll cleanly in Review");
    store1.close();

    // Reopen SQLite database and verify opening puzzle + review state persist intact
    const store2 = new SQLiteStore(dbPath);
    store2.migrate();
    const service2 = new PracticeService(store2);
    const reloaded = service2.getOpeningPuzzle(saved.id);
    assert.ok(reloaded);
    assert.deepEqual(reloaded.punishmentLine, ["g1f3", "b8c6", "f1b5"]);
    assert.ok(store2.getPuzzle(saved.id));
    assert.ok(service2.getReviewQueueState(reviewCtx));
    assert.equal(service2.listOpeningPuzzlesAsUserPuzzles().length, 1);
    store2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("PracticeService opening snapshot computes independent per-color evalCoverage and filters cohorts cleanly", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  const games: ImportedGameDraft[] = [];
  for (let i = 0; i < 6; i++) {
    games.push({
      ...makeImportedGame(`w-blitz-${i}`, "w", "w", "1. d4 d5 2. Nc3 Nf6 3. Bf4 e6"),
      username: "alice",
      timeClass: "blitz"
    });
    games.push({
      ...makeImportedGame(`b-blitz-${i}`, "b", "b", "1. e4 c6 2. d4 d5 3. e5 Bf5"),
      username: "alice",
      timeClass: "blitz"
    });
    games.push({
      ...makeImportedGame(`w-bullet-${i}`, "w", "b", "1. e4 e5 2. Nf3 Nc6"),
      username: "bob",
      timeClass: "ultraBullet"
    });
  }
  service.upsertImportedGames(games, "2026-11-28T10:00:00.000Z");

  // Cache ALL of White's eval targets — Black MUST still show pending targets!
  const before = service.getOpeningRepertoireSnapshot({ username: "alice", timeClasses: ["blitz"] });
  assert.equal(before.analyzedGames, 12, "cohort filter must exclude bob/ultraBullet games");
  for (const target of before.evalCoverage.white.pendingTargets) {
    service.saveOpeningNodeEval({
      fenKey: target.fenKey,
      depth: 13,
      lines: [{ move: "e2e4", score: createRepertoireCpScore(20, "w") }],
      updatedAt: "2026-11-28T10:05:00.000Z"
    });
  }

  const afterWhiteOnly = service.getOpeningRepertoireSnapshot({ username: "alice", timeClasses: ["blitz"] });
  assert.equal(afterWhiteOnly.evalCoverage.white.pendingTargets.length, 0);
  assert.ok(
    afterWhiteOnly.evalCoverage.black.pendingTargets.length > 0,
    "caching White evals must NEVER hide Black's pending targets!"
  );
});

test("SQLite opening puzzles built from real findings start and grade cleanly in real Arrow Duel and Line trainers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-openings-trainer-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store = new SQLiteStore(dbPath);
    store.migrate();
    const service = new PracticeService(store);

    const games: ImportedGameDraft[] = [];
    // Baseline healthy games so Englund 2...d6 registers as a significant blind spot
    for (let i = 0; i < 12; i++) {
      games.push(makeImportedGame(`base-${i}`, "w", i < 9 ? "w" : "b", "1. d4 d5 2. Nc3 Nf6 3. Bf4 e6"));
    }
    // Active Leak: 5.g4?! vs ...c6 (loses 7/9)
    for (let i = 0; i < 9; i++) {
      games.push(
        makeImportedGame(
          `leak-${i}`,
          "w",
          i < 2 ? "w" : "b",
          "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6 6. h4"
        )
      );
    }
    // Practical Blind Spot: 1.d4 e5 2.dxe5 d6 (loses 8/9 despite +1.5 eval)
    for (let i = 0; i < 9; i++) {
      games.push(
        makeImportedGame(
          `spot-${i}`,
          "w",
          i === 0 ? "w" : "b",
          i % 2 === 0
            ? "1. d4 e5 2. dxe5 d6 3. exd6 Bxd6"
            : "1. d4 e5 2. dxe5 d6 3. Bf4 Nc6"
        )
      );
    }
    service.upsertImportedGames(games, "2026-11-28T10:00:00.000Z");

    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]),
      depth: 14,
      lines: [{ move: "e2e4", score: createRepertoireCpScore(55, "w"), pv: ["e2e4", "f5g6", "h2h4"] }],
      updatedAt: "2026-11-28T10:01:00.000Z"
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"]),
      depth: 14,
      lines: [{ move: "f5g6", score: createRepertoireCpScore(-60, "b"), pv: ["f5g6", "h2h4", "h7h5"] }],
      updatedAt: "2026-11-28T10:01:00.000Z"
    });
    service.saveOpeningNodeEval({
      fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6"]),
      depth: 14,
      lines: [{ move: "g1f3", score: createRepertoireCpScore(149, "w"), pv: ["g1f3", "b8c6", "e5d6"] }],
      updatedAt: "2026-11-28T10:01:00.000Z"
    });

    const snapshot = service.getOpeningRepertoireSnapshot();
    const leak = snapshot.analysis.white.activeLeaks.find((l) => l.playedSan === "g4");
    const spot = snapshot.analysis.white.practicalBlindSpots.find((s) => s.canonicalLine === "1. d4 e5 2. dxe5 d6");
    assert.ok(leak, "expected real active leak 5.g4");
    assert.ok(spot, "expected real practical blind spot 2...d6");

    // 1. Build, save, retrieve, and GRADE the Arrow Duel in the REAL trainer!
    const duelDraft = buildOpeningPuzzleFromFinding({
      finding: leak,
      tree: snapshot.trees.white,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: "2026-11-28T10:02:00.000Z"
    });
    assert.ok(duelDraft, "expected playable Arrow Duel draft");
    const savedDuel = service.upsertOpeningPuzzle(duelDraft);
    const loadedDuel = store.getPuzzle(savedDuel.id);
    assert.ok(loadedDuel);

    const duelState = beginArrowDuelPuzzle(loadedDuel, "test-seed");
    assert.equal(duelState.correctMove, "e2e4");
    assert.equal(duelState.wrongMove, "g2g4");
    const rightChoice = submitArrowDuelChoice(duelState, "e2e4");
    assert.equal(rightChoice.feedback.result, "correct");
    const wrongChoice = submitArrowDuelChoice(duelState, "g2g4");
    assert.equal(wrongChoice.feedback.result, "wrong");
    assert.deepEqual(loadedDuel.userGameMeta?.punishmentLine, ["f5g6", "h2h4", "h7h5"]);

    // 2. Build, save, retrieve, and GRADE the Standard Line puzzle in the REAL trainer!
    const lineDraft = buildOpeningPuzzleFromFinding({
      finding: spot,
      tree: snapshot.trees.white,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: "2026-11-28T10:02:00.000Z"
    });
    assert.ok(lineDraft, "expected playable Standard Line draft");
    assert.equal(lineDraft.puzzleKind, "line");
    assert.equal(lineDraft.solutionMoves[0], "d7d6");
    assert.equal(lineDraft.solutionMoves[1], "g1f3");
    const savedLine = service.upsertOpeningPuzzle(lineDraft);
    const loadedLine = store.getPuzzle(savedLine.id);
    assert.ok(loadedLine);

    const lineState = beginLinePuzzle(loadedLine);
    assert.equal(lineState.solved, false, "line puzzle must NOT be auto-solved before player moves");
    assert.deepEqual(lineState.autoPlayedMoves, ["d7d6"]);
    assert.equal(currentExpectedMove(lineState), "g1f3");

    const step1 = submitLineMove(lineState, "g1f3");
    assert.equal(step1.feedback.result, "correct");
    // Multi-ply drill: opponent auto-plays b8c6, then user finishes with e5d6!
    if (!step1.state.solved) {
      assert.equal(currentExpectedMove(step1.state), "e5d6");
      const step2 = submitLineMove(step1.state, "e5d6");
      assert.equal(step2.feedback.result, "correct");
      assert.equal(step2.state.solved, true);
    }

    // 3. Verify games_v1 sync exports opening puzzles (`ug_op_*`) and their review enrollments
    const duelReviewCtx = userPuzzleReviewContextFor({ id: savedDuel.id, puzzleKind: "arrow_duel" });
    service.enrollReview(duelReviewCtx);
    const exported = store.gamesV1.exportGamesV1Snapshot();
    assert.ok(
      exported.openingPuzzles.some((p) => p.id === savedDuel.id),
      "games_v1 sync must export opening_puzzles definitions"
    );
    assert.ok(
      exported.ugReviewQueue.some((r) => r.puzzleId === savedDuel.id),
      "games_v1 sync must export ug_op_* review enrollments alongside opening_puzzles"
    );
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SQLiteStore repairs an existing Round-1 v37 database missing opening_puzzles on reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-v37-repair-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store1 = new SQLiteStore(dbPath);
    store1.migrate();
    store1.close();

    // Simulate a database previously opened on Round 1 (b1c14a4): user_version = 37 with
    // opening_node_evals present, but WITHOUT opening_puzzles!
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec("DROP TABLE opening_puzzles; PRAGMA user_version = 37;");
    const version = (rawDb.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
    assert.equal(version, 37);
    rawDb.close();

    // Reopening via SQLiteStore.migrate() must detect missing opening_puzzles and repair cleanly!
    const store2 = new SQLiteStore(dbPath);
    store2.migrate();
    assert.deepEqual(store2.listOpeningPuzzles(), []);
    store2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("SQLiteStore repairs Round-2 enrolled opening puzzles on upgrade while preserving Arrow Duel review enrollment", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-round2-upgrade-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store1 = new SQLiteStore(dbPath);
    store1.migrate();
    const service1 = new PracticeService(store1);

    const duelFen = "rn1qkb1r/pp3ppp/2p1pn2/3p1b2/3P1B2/2N2P2/PPP1P1PP/R2QKBNR w KQkq - 1 5";
    const duelId = openingPuzzleIdFor({
      color: "w",
      fenKey: normalizeRepertoireFenKey(duelFen),
      playedUci: "g2g4",
      bestUci: "e2e4",
      puzzleKind: "arrow_duel"
    });
    const lineFen = "rnbqkbnr/ppp2ppp/3p4/4P3/8/8/PPP1PPPP/RNBQKBNR w KQkq - 0 3";
    const lineId = openingPuzzleIdFor({
      color: "w",
      fenKey: normalizeRepertoireFenKey(lineFen),
      bestUci: "g1f3",
      puzzleKind: "line"
    });

    // Save two valid rows first to seed `puzzles` + `review_queue` enrollments
    service1.upsertOpeningPuzzle({
      id: duelId,
      fenKey: normalizeRepertoireFenKey(duelFen),
      color: "w",
      ply: 8,
      moveNumber: 5,
      puzzleKind: "arrow_duel",
      initialFen: duelFen,
      solutionMoves: ["g2g4"],
      stockfishEval: 55,
      stockfishBestMove: "e2e4",
      stockfishEvalAfterFirstMove: -60,
      themes: ["opening"],
      rating: 1450,
      canonicalLine: "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6",
      createdAt: "2026-11-28T09:00:00.000Z",
      updatedAt: "2026-11-28T09:00:00.000Z",
      archived: false
    });
    service1.upsertOpeningPuzzle({
      id: lineId,
      fenKey: normalizeRepertoireFenKey(lineFen),
      color: "w",
      ply: 4,
      moveNumber: 3,
      puzzleKind: "line",
      initialFen: lineFen,
      solutionMoves: ["d7d6", "g1f3"],
      stockfishEval: 149,
      stockfishBestMove: "g1f3",
      themes: ["opening"],
      rating: 1450,
      canonicalLine: "1. d4 e5 2. dxe5 d6",
      createdAt: "2026-11-28T09:00:00.000Z",
      updatedAt: "2026-11-28T09:00:00.000Z",
      archived: false
    });

    const duelReviewCtx = userPuzzleReviewContextFor({ id: duelId, puzzleKind: "arrow_duel" });
    const lineReviewCtx = userPuzzleReviewContextFor({ id: lineId, puzzleKind: "line" });
    service1.enrollReview(duelReviewCtx, "2026-11-28T09:00:00.000Z");
    service1.enrollReview(lineReviewCtx, "2026-11-28T09:00:00.000Z");
    store1.close();

    // Corrupt rows in-place to match the exact Round-2 (4c219de2) on-disk encoding:
    // - Arrow Duel had reversed `[bestMove, wrongMove]` with `punishment_line_json = NULL`
    // - Standard Line had unplayable 1-move `[bestMove]` with no opponent setup move
    const rawDb = new DatabaseSync(dbPath);
    rawDb
      .prepare("UPDATE opening_puzzles SET solution_moves_json = ?, punishment_line_json = NULL WHERE id = ?")
      .run(JSON.stringify(["e2e4", "g2g4"]), duelId);
    rawDb
      .prepare("UPDATE puzzles SET moves_json = ? WHERE id = ?")
      .run(JSON.stringify(["e2e4", "g2g4"]), duelId);
    rawDb
      .prepare("UPDATE opening_puzzles SET solution_moves_json = ? WHERE id = ?")
      .run(JSON.stringify(["g1f3"]), lineId);
    rawDb
      .prepare("UPDATE puzzles SET moves_json = ? WHERE id = ?")
      .run(JSON.stringify(["g1f3"]), lineId);
    rawDb.close();

    // Upgrade by opening SQLiteStore and calling migrate() — NO re-save from Inspector!
    const store2 = new SQLiteStore(dbPath);
    store2.migrate();
    const service2 = new PracticeService(store2);

    // 1. Repaired Arrow Duel retains its Review enrollment and starts/grades cleanly in the real trainer!
    assert.ok(
      service2.getReviewQueueState(duelReviewCtx),
      "repaired Arrow Duel must preserve its existing Review queue enrollment"
    );
    const loadedDuel = store2.getPuzzle(duelId);
    assert.ok(loadedDuel);
    const duelState = beginArrowDuelPuzzle(loadedDuel, "upgrade-seed");
    assert.equal(duelState.correctMove, "e2e4");
    assert.equal(duelState.wrongMove, "g2g4");
    assert.equal(submitArrowDuelChoice(duelState, "e2e4").feedback.result, "correct");
    assert.equal(submitArrowDuelChoice(duelState, "g2g4").feedback.result, "wrong");

    // 2. Unplayable legacy 1-move line puzzle is archived and cleared from Review queue
    const loadedLineRow = service2.getOpeningPuzzle(lineId);
    assert.equal(loadedLineRow?.archived, true);
    assert.equal(
      service2.getReviewQueueState(lineReviewCtx),
      undefined,
      "unplayable 1-move legacy line puzzle must be cleared from review_queue"
    );
    store2.close();

    // 3. Reopening a third time is a clean idempotent no-op
    const store3 = new SQLiteStore(dbPath);
    store3.migrate();
    const rawVerify = new DatabaseSync(dbPath);
    const puzzleRow = rawVerify
      .prepare("SELECT moves_json FROM puzzles WHERE id = ?")
      .get(duelId) as { moves_json: string };
    assert.deepEqual(JSON.parse(puzzleRow.moves_json), ["g2g4"]);
    rawVerify.close();
    store3.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Contrastive sibling Arrow Duel pair, Maia-ranked Line Drill replies, and targetPlies Maia sparring work end-to-end", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  const games: ImportedGameDraft[] = [];
  // Winning sibling: 5.g4 is objectively sound when Black has Nf6
  for (let i = 0; i < 10; i++) {
    games.push(
      makeImportedGame(
        `sib-${i}`,
        "w",
        i < 8 ? "w" : "b",
        "1. d4 d5 2. Nc3 Nf6 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6"
      )
    );
  }
  // Active Leak: 5.g4?! vs ...c6 where 5.e4! is best
  for (let i = 0; i < 9; i++) {
    games.push(
      makeImportedGame(
        `leak-${i}`,
        "w",
        i < 2 ? "w" : "b",
        "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6 6. h4"
      )
    );
  }
  // Practical Blind Spot: 1.d4 e5 2.dxe5 d6 (high entropy >= 1.5 bits across 3 moves + loses 8/9)
  const spotLines = [
    "1. d4 e5 2. dxe5 d6 3. exd6 Bxd6",
    "1. d4 e5 2. dxe5 d6 3. Bf4 Nc6",
    "1. d4 e5 2. dxe5 d6 3. Nc3 Nc6"
  ];
  for (let i = 0; i < 9; i++) {
    games.push(
      makeImportedGame(
        `spot-${i}`,
        "w",
        i === 0 ? "w" : "b",
        spotLines[i % spotLines.length]!
      )
    );
  }
  service.upsertImportedGames(games, "2026-11-28T10:00:00.000Z");

  // Sibling eval (g2g4 best +55cp, e2e4 genuinely worse -60cp -> >10 win% drop)
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6"]),
    depth: 14,
    lines: [
      { move: "g2g4", score: createRepertoireCpScore(55, "w"), pv: ["g2g4", "f5g6"] },
      { move: "e2e4", score: createRepertoireCpScore(-60, "w"), pv: ["e2e4", "d5e4"] }
    ],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "g4"]),
    depth: 14,
    lines: [{ move: "f5g6", score: createRepertoireCpScore(50, "b"), pv: ["f5g6", "h2h4"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  // Leak eval (e2e4 best, g2g4 mistake)
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]),
    depth: 14,
    lines: [{ move: "e2e4", score: createRepertoireCpScore(55, "w"), pv: ["e2e4", "f5g6"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6", "g4"]),
    depth: 14,
    lines: [{ move: "f5g6", score: createRepertoireCpScore(-60, "b"), pv: ["f5g6", "h2h4"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  // Blind spot eval: Stockfish PV expects b8c6, but Maia-2 predicts d6e5 (68%!) with cached follow-up d1d8!
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6"]),
    depth: 14,
    lines: [{ move: "g1f3", score: createRepertoireCpScore(149, "w"), pv: ["g1f3", "b8c6", "e5d6"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6", "Nf3"]),
    depth: 14,
    lines: [{ move: "b8c6", score: createRepertoireCpScore(140, "b"), pv: ["b8c6", "e5d6"] }],
    maiaRatingBand: 1400,
    maiaMoveProbabilities: { d6e5: 0.68, b8c6: 0.22 },
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "e5", "dxe5", "d6", "Nf3", "dxe5"]),
    depth: 14,
    lines: [{ move: "d1d8", score: createRepertoireCpScore(165, "w"), pv: ["d1d8", "e8d8"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });

  const snapshot = service.getOpeningRepertoireSnapshot();
  const evalByFen = new Map(service.listOpeningNodeEvals().map((r) => [r.fenKey, r]));

  // 1. Contrastive sibling Arrow Duel pair
  const leak = snapshot.analysis.white.activeLeaks.find((l) => l.playedSan === "g4");
  assert.ok(leak?.negativeTransferSibling?.engineVerified, "expected verified sibling");
  const primaryDuel = buildOpeningPuzzleFromFinding({
    finding: leak!,
    tree: snapshot.trees.white,
    evalByFen,
    estimatedRating: snapshot.estimatedUserRating,
    nowIso: "2026-11-28T10:02:00.000Z"
  });
  const siblingDuel = buildContrastiveSiblingDuelFromFinding({
    finding: leak!,
    tree: snapshot.trees.white,
    evalByFen,
    estimatedRating: snapshot.estimatedUserRating,
    nowIso: "2026-11-28T10:02:00.000Z"
  });
  assert.ok(primaryDuel && siblingDuel, "expected both primary and contrastive sibling duels");
  service.upsertOpeningPuzzle(primaryDuel);
  service.upsertOpeningPuzzle(siblingDuel);

  const primaryState = beginArrowDuelPuzzle(store.getPuzzle(primaryDuel.id)!, "pair-1");
  const siblingState = beginArrowDuelPuzzle(store.getPuzzle(siblingDuel.id)!, "pair-2");
  // Exact mirror: e2e4 wins on leak FEN, g2g4 wins on sibling FEN!
  assert.equal(primaryState.correctMove, "e2e4");
  assert.equal(primaryState.wrongMove, "g2g4");
  assert.equal(siblingState.correctMove, "g2g4");
  assert.equal(siblingState.wrongMove, "e2e4");
  assert.equal(submitArrowDuelChoice(siblingState, "g2g4").feedback.result, "correct");
  assert.equal(submitArrowDuelChoice(siblingState, "e2e4").feedback.result, "wrong");
  assert.equal(siblingDuel.stockfishEval, 55);
  assert.equal(siblingDuel.stockfishEvalAfterFirstMove, -60);

  // Guardrails: tied (+55 vs +55), small 7cp gap (+55 vs +48), unscored distractor, and missing eval MUST return null!
  const sibKey = fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6"]);
  const tiedMap = new Map(evalByFen);
  tiedMap.set(sibKey, {
    ...evalByFen.get(sibKey)!,
    lines: [
      { move: "g2g4", score: createRepertoireCpScore(55, "w"), pv: ["g2g4", "f5g6"] },
      { move: "e2e4", score: createRepertoireCpScore(55, "w"), pv: ["e2e4", "d5e4"] }
    ]
  });
  assert.equal(
    buildContrastiveSiblingDuelFromFinding({
      finding: leak!,
      tree: snapshot.trees.white,
      evalByFen: tiedMap,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: "2026-11-28T10:02:00.000Z"
    }),
    null,
    "tied sibling candidate (+55 vs +55) must NOT be graded as wrong"
  );

  const narrowGapMap = new Map(evalByFen);
  narrowGapMap.set(sibKey, {
    ...evalByFen.get(sibKey)!,
    lines: [
      { move: "g2g4", score: createRepertoireCpScore(55, "w"), pv: ["g2g4", "f5g6"] },
      { move: "e2e4", score: createRepertoireCpScore(48, "w"), pv: ["e2e4", "d5e4"] }
    ]
  });
  assert.equal(
    buildContrastiveSiblingDuelFromFinding({
      finding: leak!,
      tree: snapshot.trees.white,
      evalByFen: narrowGapMap,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: "2026-11-28T10:02:00.000Z"
    }),
    null,
    "7cp sibling gap (+55 vs +48) must NOT be graded as wrong"
  );

  const unscoredMap = new Map(evalByFen);
  unscoredMap.set(sibKey, {
    ...evalByFen.get(sibKey)!,
    lines: [{ move: "g2g4", score: createRepertoireCpScore(55, "w"), pv: ["g2g4", "f5g6"] }]
  });
  assert.equal(
    buildContrastiveSiblingDuelFromFinding({
      finding: leak!,
      tree: snapshot.trees.white,
      evalByFen: unscoredMap,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: "2026-11-28T10:02:00.000Z"
    }),
    null,
    "unscored distractor must NOT be graded as wrong"
  );

  // Guardrail: sibling top engine move & disagreeing parent-MultiPV vs child eval MUST be rejected!
  const afterE4Key = fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "Bf5", "f3", "e6", "e4"]);
  const topMoveConflictMap = new Map(evalByFen);
  topMoveConflictMap.set(sibKey, {
    ...evalByFen.get(sibKey)!,
    lines: [
      { move: "e2e4", score: createRepertoireCpScore(60, "w"), pv: ["e2e4", "d5e4"] },
      { move: "g2g4", score: createRepertoireCpScore(55, "w"), pv: ["g2g4", "f5g6"] }
    ]
  });
  topMoveConflictMap.set(afterE4Key, {
    fenKey: afterE4Key,
    depth: 12,
    lines: [{ move: "d5e4", score: createRepertoireCpScore(-80, "b"), pv: ["d5e4"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  assert.equal(
    buildContrastiveSiblingDuelFromFinding({
      finding: leak!,
      tree: snapshot.trees.white,
      evalByFen: topMoveConflictMap,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: "2026-11-28T10:02:00.000Z"
    }),
    null,
    "sibling board top engine move must NEVER be graded as wrong even if a stale child eval disagrees"
  );

  const disagreeingEvalMap = new Map(evalByFen);
  disagreeingEvalMap.set(sibKey, {
    ...evalByFen.get(sibKey)!,
    lines: [
      { move: "g2g4", score: createRepertoireCpScore(55, "w"), pv: ["g2g4", "f5g6"] },
      { move: "e2e4", score: createRepertoireCpScore(40, "w"), pv: ["e2e4", "d5e4"] }
    ]
  });
  disagreeingEvalMap.set(afterE4Key, {
    fenKey: afterE4Key,
    depth: 12,
    lines: [{ move: "d5e4", score: createRepertoireCpScore(-80, "b"), pv: ["d5e4"] }],
    updatedAt: "2026-11-28T10:01:00.000Z"
  });
  assert.equal(
    buildContrastiveSiblingDuelFromFinding({
      finding: leak!,
      tree: snapshot.trees.white,
      evalByFen: disagreeingEvalMap,
      estimatedRating: snapshot.estimatedUserRating,
      nowIso: "2026-11-28T10:02:00.000Z"
    }),
    null,
    "candidate where parent MultiPV and child eval disagree on the gap must NOT be graded as wrong"
  );

  // Durable companion puzzle ID association is preserved in opening_puzzles, stripped from visible puzzle themes,
  // and reference-counted so removing one primary leak never unenrolls a companion still owned by another enrolled leak!
  const primaryWithCompanion = service.upsertOpeningPuzzle({
    ...primaryDuel,
    themes: withCompanionOpeningPuzzleIds(primaryDuel.themes, [siblingDuel.id])
  });
  const secondPrimary = service.upsertOpeningPuzzle({
    ...primaryDuel,
    id: `${primaryDuel.id}_other`,
    themes: withCompanionOpeningPuzzleIds(["opening"], [siblingDuel.id])
  });
  assert.deepEqual(extractCompanionOpeningPuzzleIds(primaryWithCompanion.themes), [siblingDuel.id]);
  const visiblePrimaryPuzzle = store.getPuzzle(primaryWithCompanion.id)!;
  assert.ok(
    !visiblePrimaryPuzzle.themes.some((t) => t.startsWith("opening_companion:")),
    "internal companion ID tag must not leak into user-visible puzzle themes"
  );

  const enrolledSet = new Set<string>([primaryWithCompanion.id, secondPrimary.id, siblingDuel.id]);
  assert.deepEqual(
    removableCompanionOpeningPuzzleIds({
      removedPrimaryId: primaryWithCompanion.id,
      allOpeningPuzzles: service.listOpeningPuzzles(),
      isEnrolled: (id) => enrolledSet.has(id)
    }),
    [],
    "removing primary A must preserve shared companion while primary B is still enrolled"
  );
  enrolledSet.delete(primaryWithCompanion.id);
  assert.deepEqual(
    removableCompanionOpeningPuzzleIds({
      removedPrimaryId: secondPrimary.id,
      allOpeningPuzzles: service.listOpeningPuzzles(),
      isEnrolled: (id) => enrolledSet.has(id)
    }),
    [siblingDuel.id],
    "removing the last enrolled primary referencing the companion must unenroll it cleanly"
  );

  // 2. Maia-ranked opponent reply drives Short-Line Drill continuation
  const spot = snapshot.analysis.white.practicalBlindSpots.find(
    (s) => s.canonicalLine === "1. d4 e5 2. dxe5 d6"
  );
  assert.ok(spot, "expected practical blind spot");
  const drillAction = snapshot.analysis.white.reinforcementActions.find(
    (a) => a.kind === "short_line_drill" && a.sourceFindingId === spot!.id
  );
  assert.ok(drillAction?.expectedOpponentReplies?.length, "expected Maia-ranked replies");
  const lineDraft = buildOpeningPuzzleFromFinding({
    finding: spot!,
    tree: snapshot.trees.white,
    expectedOpponentReplies: drillAction!.expectedOpponentReplies,
    evalByFen,
    estimatedRating: snapshot.estimatedUserRating,
    nowIso: "2026-11-28T10:02:00.000Z"
  });
  assert.ok(lineDraft);
  assert.deepEqual(lineDraft.solutionMoves, ["d7d6", "g1f3", "d6e5", "d1d8"]);
  service.upsertOpeningPuzzle(lineDraft);
  const lineState = beginLinePuzzle(store.getPuzzle(lineDraft.id)!);
  const s1 = submitLineMove(lineState, "g1f3");
  assert.equal(s1.feedback.result, "correct");
  assert.equal(currentExpectedMove(s1.state), "d1d8");
  const s2 = submitLineMove(s1.state, "d1d8");
  assert.equal(s2.state.solved, true);

  // 3. targetPlies-bounded Maia opening sparring finishes cleanly at the target ply count
  let spar = createMaiaGameState({
    id: "bounded-spar-1",
    preferences: { ...DEFAULT_MAIA_SETUP_PREFERENCES, rated: true, colorPreference: "w" },
    userRating: 1400,
    initialFen: spot!.fullFen,
    targetPlies: 4,
    nowMs: 1_700_000_000_000,
    nowIso: "2026-11-28T10:05:00.000Z"
  });
  assert.equal(spar.rated, false);
  assert.equal(spar.targetPlies, 4);
  for (const uci of ["g1f3", "b8c6", "e5d6", "f8d6"]) {
    spar = applyMaiaGameMove(spar, uci, { nowMs: 1_700_000_005_000 }).state;
  }
  assert.equal(spar.status, "finished");
  assert.equal(spar.endReason, "spar_target_reached");
  assert.equal(spar.winner, "none");
});

test("PracticeService caches opening repertoire trees and snapshots across unrelated ply-eval saves and supports async chunked build", async () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const games: ImportedGameDraft[] = [];
  for (let i = 0; i < 12; i++) {
    games.push(
      makeImportedGame(
        `perf-${i}`,
        "w",
        i < 8 ? "w" : "b",
        "1. d4 d5 2. Nc3 Nf6 3. Bf4 e6 4. e3 c5"
      )
    );
  }
  service.upsertImportedGames(games, "2026-11-28T10:00:00.000Z");
  // Simulate pre-indexed games not yet populated (e.g. upgrading from an earlier install or after Rebuild)
  store.deleteOpeningGameMoves();

  let listImportedCalls = 0;
  const origListImported = store.listImportedGames.bind(store);
  store.listImportedGames = (filter) => {
    listImportedCalls += 1;
    return origListImported(filter);
  };

  // Cold async build produces identical result, reports monotonic progress, and warms cache
  const progressEvents: Array<{ completed: number; total: number; stage: string }> = [];
  const snap1 = await service.getOpeningRepertoireSnapshotAsync(
    undefined,
    undefined,
    13,
    undefined,
    (progress) => progressEvents.push(progress)
  );
  assert.equal(snap1.analyzedGames, 12);
  assert.ok(progressEvents.length >= 2, "cold async build must emit parsing and building progress");
  assert.equal(progressEvents[0]?.stage, "parsing");
  assert.equal(progressEvents[0]?.total, 12);
  assert.equal(progressEvents[progressEvents.length - 1]?.stage, "building");
  assert.equal(progressEvents[progressEvents.length - 1]?.completed, 12);
  const callsAfterCold = listImportedCalls;
  assert.ok(callsAfterCold >= 1);

  // Batch Analysis checkpoint writes game ply evaluations — MUST NOT invalidate cached snapshot or re-query listImportedGames!
  store.saveGamePlyEvaluations("perf-0", [], { analysisStatus: "partial", analysisCheckpointPly: 12 });
  const peeked = service.peekCachedOpeningRepertoireSnapshot();
  assert.equal(peeked, snap1, "peek must return exact cached snapshot across ply evaluation saves");
  const snap2 = service.getOpeningRepertoireSnapshot();
  assert.equal(snap2, snap1, "getOpeningRepertoireSnapshot must return cached snapshot in O(1)");
  assert.equal(listImportedCalls, callsAfterCold, "must NOT re-query listImportedGames during batch analysis");

  // Saving an opening node eval updates analysis & evalCoverage WITHOUT re-querying listImportedGames (reuses cached trees!)
  service.saveOpeningNodeEval({
    fenKey: fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4", "e6", "e3", "c5"]),
    depth: 14,
    lines: [{ move: "g1f3", score: createRepertoireCpScore(25, "w"), pv: ["g1f3"] }],
    updatedAt: "2026-11-28T10:05:00.000Z"
  });
  const snap3 = service.getOpeningRepertoireSnapshot();
  assert.notEqual(snap3, snap1);
  assert.equal(snap3.trees.white, snap1.trees.white, "opening eval update must reuse already-built White tree");
  assert.equal(snap3.trees.black, snap1.trees.black, "opening eval update must reuse already-built Black tree");
  assert.equal(listImportedCalls, callsAfterCold, "opening eval update must NOT re-query listImportedGames");

  // Importing a new game invalidates the tree cache and includes the new game
  service.upsertImportedGames(
    [makeImportedGame("perf-new", "w", "w", "1. e4 e5 2. Nf3 Nc6")],
    "2026-11-28T10:10:00.000Z"
  );
  const snap4 = service.getOpeningRepertoireSnapshot();
  assert.equal(snap4.analyzedGames, 13);
  assert.ok(listImportedCalls > callsAfterCold);
});

test("SQLiteStore persists incremental opening_game_moves + opening_repertoire_cache across cold restarts, imports, deletes, batch evals, and manual rebuild", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-opening-cache-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    // 1. First session: import 6 games, save one node eval & one opening puzzle, build snapshot
    const store1 = new SQLiteStore(dbPath);
    store1.migrate();
    const service1 = new PracticeService(store1);
    const games = [
      makeImportedGame("cache-w1", "w", "w", "1. d4 d5 2. Nc3 Nf6 3. Bf4 e6"),
      makeImportedGame("cache-w2", "w", "b", "1. d4 d5 2. Nc3 Nf6 3. Bf4 c5"),
      makeImportedGame("cache-w3", "w", "w", "1. d4 Nf6 2. Nc3 d5 3. Bf4 Bf5"),
      makeImportedGame("cache-b1", "b", "b", "1. e4 c6 2. d4 d5 3. Nc3 dxe4"),
      makeImportedGame("cache-b2", "b", "w", "1. e4 c6 2. d4 d5 3. e5 Bf5"),
      makeImportedGame(
        "cache-setup-excluded",
        "w",
        "w",
        '[Event "Spar"]\n[SetUp "1"]\n[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"]\n\n1... e5 2. Nf3 1-0\n'
      )
    ];
    service1.upsertImportedGames(games, "2026-11-28T10:00:00.000Z");

    // Incremental indexing must immediately persist all 6 games (including empty-moves excluded game)
    const indexedMoves1 = store1.listOpeningGameMoves();
    assert.equal(indexedMoves1.length, 6);
    assert.equal(
      indexedMoves1.find((row) => row.gameId === "cache-setup-excluded")?.moves.length,
      0
    );
    assert.equal(
      indexedMoves1.find((row) => row.gameId === "cache-w1")?.moves.length,
      6
    );

    const evalFen = fenKeyAfter(["d4", "d5", "Nc3", "Nf6", "Bf4"]);
    service1.saveOpeningNodeEval({
      fenKey: evalFen,
      depth: 14,
      lines: [{ move: "e2e3", score: createRepertoireCpScore(35, "w"), pv: ["e2e3", "e7e6"] }],
      updatedAt: "2026-11-28T10:01:00.000Z"
    });
    const puzzle = service1.upsertOpeningPuzzle({
      id: "ug_op_cache_keep_1",
      fenKey: evalFen,
      color: "w",
      ply: 5,
      moveNumber: 3,
      puzzleKind: "line",
      initialFen: "rnbqkb1r/ppp1pppp/5n2/3p4/3P1B2/2N5/PPP1PPPP/R2QKBNR b KQkq - 3 3",
      solutionMoves: ["e7e6", "e2e3"],
      themes: ["opening"],
      rating: 1450,
      createdAt: "2026-11-28T10:01:00.000Z",
      updatedAt: "2026-11-28T10:01:00.000Z",
      archived: false
    });

    const snap1 = await service1.getOpeningRepertoireSnapshotAsync();
    assert.equal(snap1.analyzedGames, 5);
    assert.equal(snap1.cachedEvalCount, 1);
    store1.close();

    // 2. Cold restart: peekCachedOpeningRepertoireSnapshot MUST hit SQLite cache with ZERO listImportedGames calls!
    const store2 = new SQLiteStore(dbPath);
    store2.migrate();
    let listImportedCallsOnCold = 0;
    const origListImported = store2.listImportedGames.bind(store2);
    store2.listImportedGames = ((filter?: Parameters<typeof origListImported>[0]) => {
      listImportedCallsOnCold += 1;
      return origListImported(filter);
    }) as typeof store2.listImportedGames;
    const service2 = new PracticeService(store2);

    const coldPeek = service2.peekCachedOpeningRepertoireSnapshot();
    assert.ok(coldPeek !== null, "cold restart must hit persistent opening_repertoire_cache");
    assert.equal(listImportedCallsOnCold, 0, "cold cache hit must not scan imported_games");
    assert.equal(coldPeek.analyzedGames, 5);
    assert.equal(coldPeek.cachedEvalCount, 1);
    assert.equal(coldPeek.trees.white.totalGames, 3);
    assert.equal(coldPeek.trees.black.totalGames, 2);

    // 3. Batch Game Analysis (saveGamePlyEvaluations) MUST NOT invalidate persistent cache!
    const fpBeforeBatch = store2.getOpeningRepertoireFingerprint();
    service2.saveGamePlyEvaluations("cache-w1", [], {
      analysisStatus: "complete",
      analysisCheckpointPly: 6,
      whiteAccuracy: 92,
      blackAccuracy: 84,
      updatedAt: "2026-11-28T12:00:00.000Z"
    });
    assert.equal(
      store2.getOpeningRepertoireFingerprint(),
      fpBeforeBatch,
      "saveGamePlyEvaluations must not change opening fingerprint"
    );
    store2.close();

    // Cold reopen after Batch Game Analysis still hits persistent cache!
    const store3 = new SQLiteStore(dbPath);
    store3.migrate();
    let getGameCalls = 0;
    const origGetGame = store3.getImportedGame.bind(store3);
    store3.getImportedGame = ((id: string) => {
      getGameCalls += 1;
      return origGetGame(id);
    }) as typeof store3.getImportedGame;
    const service3 = new PracticeService(store3);
    assert.ok(service3.peekCachedOpeningRepertoireSnapshot() !== null);

    // 4. Incremental import: adding 1 new game persists ONLY that game into opening_game_moves
    // and rebuilding the snapshot reads ZERO full PGNs via getImportedGame!
    service3.upsertImportedGames(
      [makeImportedGame("cache-w4", "w", "w", "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6")],
      "2026-11-28T13:00:00.000Z"
    );
    assert.equal(service3.peekCachedOpeningRepertoireSnapshot(), null, "import must invalidate snapshot cache");
    assert.equal(store3.listOpeningGameMoves().length, 7);
    const snapAfterImport = await service3.getOpeningRepertoireSnapshotAsync();
    assert.equal(snapAfterImport.analyzedGames, 6);
    assert.equal(getGameCalls, 0, "rebuilding after incremental import must not re-read PGNs from imported_games");

    // 5. Dynamic delete: deleting 1 game removes its opening_game_moves row, busts snapshot cache, rebuilds cleanly
    service3.deleteImportedGame("cache-w4");
    assert.equal(store3.listOpeningGameMoves().length, 6);
    assert.equal(service3.peekCachedOpeningRepertoireSnapshot(), null, "delete must invalidate snapshot cache");
    const snapAfterDelete = await service3.getOpeningRepertoireSnapshotAsync();
    assert.equal(snapAfterDelete.analyzedGames, 5);
    assert.equal(getGameCalls, 0, "rebuilding after delete must reuse remaining opening_game_moves");

    // 6. Manual rebuildOpeningIndex clears derived caches while preserving opening_node_evals & opening_puzzles!
    service3.rebuildOpeningIndex();
    assert.equal(store3.listOpeningGameMoves().length, 0);
    assert.equal(service3.peekCachedOpeningRepertoireSnapshot(), null);
    assert.ok(service3.getOpeningNodeEval(evalFen) !== undefined, "rebuild must preserve opening_node_evals");
    assert.ok(service3.getOpeningPuzzle(puzzle.id) !== undefined, "rebuild must preserve opening_puzzles");

    const snapAfterRebuild = await service3.getOpeningRepertoireSnapshotAsync();
    assert.equal(snapAfterRebuild.analyzedGames, 5);
    assert.equal(store3.listOpeningGameMoves().length, 6, "rebuild repopulates opening_game_moves");
    assert.ok(getGameCalls > 0, "rebuild re-reads source PGNs from imported_games");
    store3.close();

    // 7. Existing v37 dev DB missing opening_game_moves / opening_repertoire_cache / new indexes auto-repairs on migrate()
    const rawDb = new DatabaseSync(dbPath);
    rawDb.exec(`
      DROP TABLE opening_game_moves;
      DROP TABLE opening_repertoire_cache;
      DROP INDEX opening_node_evals_updated_at_idx;
      DROP INDEX imported_games_platform_username_played_idx;
    `);
    rawDb.close();
    const store4 = new SQLiteStore(dbPath);
    store4.migrate();
    const service4 = new PracticeService(store4);
    const repairedSnap = await service4.getOpeningRepertoireSnapshotAsync();
    assert.equal(repairedSnap.analyzedGames, 5);
    assert.equal(store4.listOpeningGameMoves().length, 6);

    // 8. Index-only getImportedGamesSummary + SQL username/timeClasses filters + Deep Scan target discovery
    const summary = service4.getImportedGamesSummary();
    assert.equal(summary.totalCount, 6);
    assert.equal(summary.completeCount, 1);
    assert.equal(summary.unanalyzedCount, 5);
    assert.ok(summary.distinctTimeClasses.includes("blitz"));
    assert.equal(
      service4.listImportedGames({ platform: "lichess", username: "TESTER", timeClasses: ["blitz"], omitPgn: true }).length,
      6
    );
    const deepTargets = service4.listUncoveredDeepOpeningTargets(repairedSnap.trees.white, 13, 300);
    assert.ok(deepTargets.length > 0, "deep scan must return uncovered candidate positions");
    assert.ok(!deepTargets.some((t) => t.fenKey === evalFen), "deep scan must skip already-cached nodes");
    store4.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("PracticeService mergeOpeningNodeEvalPatches merges SF + Maia lanes transactionally and supports deferred snapshot persistence", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-opening-batch-merge-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store = new SQLiteStore(dbPath);
    store.migrate();
    const service = new PracticeService(store);
    const fenKey = fenKeyAfter(["e4", "e5", "Nf3"]);

    // 1. Stockfish lane writes MultiPV=1 first
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey,
        stockfish: {
          depth: 13,
          requestedMultiPv: 1,
          lines: [{ move: "b8c6", score: createRepertoireCpScore(25, "w"), pv: ["b8c6"] }]
        },
        updatedAt: "2026-11-29T10:00:00.000Z"
      }
    ]);

    // 2. Independent Maia lane writes full legal-move distribution without clobbering Stockfish
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey,
        maia: {
          ratingBand: 1400,
          moveProbabilities: { b8c6: 0.62, g8f6: 0.25, d7d6: 0.13 },
          fullLegal: true
        },
        updatedAt: "2026-11-29T10:00:01.000Z"
      }
    ]);

    // 3. Selective MultiPV=3 upgrade preserves Maia distribution
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey,
        stockfish: {
          depth: 13,
          requestedMultiPv: 3,
          lines: [
            { move: "b8c6", score: createRepertoireCpScore(25, "w") },
            { move: "g8f6", score: createRepertoireCpScore(35, "w") },
            { move: "d7d6", score: createRepertoireCpScore(65, "w") }
          ]
        },
        updatedAt: "2026-11-29T10:00:02.000Z"
      }
    ]);

    // Reopen to verify v38 persistence of requested_multipv & maia_full_legal
    store.close();
    const store2 = new SQLiteStore(dbPath);
    store2.migrate();
    const loaded = store2.getOpeningNodeEval(fenKey);
    assert.ok(loaded);
    assert.equal(loaded.requestedMultiPv, 3);
    assert.equal(loaded.lines.length, 3);
    assert.equal(loaded.maiaRatingBand, 1400);
    assert.equal(loaded.maiaFullLegal, true);
    assert.equal(loaded.maiaMoveProbabilities?.b8c6, 0.62);

    // 4. Deferred snapshot persistence skips SQLite write when persistSnapshot = false,
    // then persists on persistCachedOpeningRepertoireSnapshot()
    const service2 = new PracticeService(store2);
    await service2.getOpeningRepertoireSnapshotAsync(undefined, undefined, 13, undefined, undefined, false);
    const cacheRowsBefore = (
      store2.db.prepare("SELECT COUNT(*) AS c FROM opening_repertoire_cache").get() as { c: number }
    ).c;
    assert.equal(cacheRowsBefore, 0, "persistSnapshot=false must skip SQLite snapshot write");

    assert.equal(service2.persistCachedOpeningRepertoireSnapshot(), true);
    const cacheRowsAfter = (
      store2.db.prepare("SELECT COUNT(*) AS c FROM opening_repertoire_cache").get() as { c: number }
    ).c;
    assert.equal(cacheRowsAfter, 1, "explicit persistCachedOpeningRepertoireSnapshot must write snapshot");
    store2.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("syncOpeningPuzzlesFromSnapshot auto-materializes idempotently and cross-source dedupes by decision_fen_key", async () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  // Seed 12 White games with an Active Leak at move 5 (premature g4 without ...Nf6)
  // AND 10 White games with a Practical Blind Spot at move 3.
  const games: ImportedGameDraft[] = [];
  for (let i = 0; i < 12; i += 1) {
    games.push(
      makeImportedGame(
        `leak-g-${i}`,
        "w",
        i < 2 ? "w" : "b",
        "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6 6. h4 h6",
        `2026-11-${String(10 + i).padStart(2, "0")}T12:00:00.000Z`
      )
    );
  }
  for (let i = 0; i < 10; i += 1) {
    games.push(
      makeImportedGame(
        `win-g-${i}`,
        "w",
        i < 9 ? "w" : "b",
        "1. d4 d5 2. Nc3 Nf6 3. Bf4 Bf5 4. e3 e6 5. Nf3 Bd6",
        `2026-11-${String(10 + i).padStart(2, "0")}T12:00:00.000Z`
      )
    );
  }
  service.upsertImportedGames(games, "2026-11-28T12:00:00.000Z");

  // Compute exact FEN before 5.g4 and after 5.g4
  const leakChess = new Chess();
  for (const san of ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]) {
    leakChess.move(san);
  }
  const leakFenFull = leakChess.fen();
  const leakFenKey = normalizeRepertoireFenKey(leakFenFull);
  leakChess.move("g4");
  const afterG4FenKey = normalizeRepertoireFenKey(leakChess.fen());

  service.saveOpeningNodeEval({
    fenKey: leakFenKey,
    depth: 15,
    lines: [
      { move: "e2e4", score: createRepertoireCpScore(65, "w"), pv: ["e2e4", "d5e4"] },
      { move: "g2g4", score: createRepertoireCpScore(-240, "w"), pv: ["g2g4", "f5g6"] }
    ],
    updatedAt: "2026-11-28T12:00:00.000Z"
  });
  service.saveOpeningNodeEval({
    fenKey: afterG4FenKey,
    depth: 15,
    lines: [
      { move: "f5g6", score: createRepertoireCpScore(-240, "b"), pv: ["f5g6", "h2h4"] }
    ],
    updatedAt: "2026-11-28T12:00:00.000Z"
  });

  const snap = service.getOpeningRepertoireSnapshot();
  assert.ok(snap.analysis.white.activeLeaks.length >= 1, "should identify premature 5.g4 leak");

  // First auto-sync upserts opening puzzles; second call is a zero-write idempotent no-op!
  const firstSync = service.syncOpeningPuzzlesFromSnapshot(snap, "2026-11-28T12:00:00.000Z");
  assert.ok(firstSync.upserted >= 1);
  assert.ok(firstSync.white.puzzleIds.length >= 1);
  assert.ok(firstSync.white.arrowDuelCount >= 1);

  const secondSync = service.syncOpeningPuzzlesFromSnapshot(snap, "2026-11-28T12:05:00.000Z");
  assert.equal(secondSync.upserted, 0, "second sync with unchanged snapshot must skip SQLite writes");
  assert.deepEqual(secondSync.white.puzzleIds, firstSync.white.puzzleIds);

  const openingPuzzleId = firstSync.white.puzzleIds[0]!;
  assert.ok(isOpeningPuzzleId(openingPuzzleId));

  // Now extract two game-level `user_puzzles` from two DIFFERENT games at the exact same decision FEN
  // (one Arrow Duel on leakFenFull, and one Line puzzle whose setup move lands on leakFenFull!).
  const beforeE6Chess = new Chess();
  for (const san of ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3"]) {
    beforeE6Chess.move(san);
  }
  const beforeE6Fen = beforeE6Chess.fen();

  const [gamePuzzle1] = service.replaceGameUserPuzzles(
    "leak-g-0",
    [
      {
        idSeed: "g0-duel",
        ply: 9,
        moveNumber: 5,
        puzzleKind: "arrow_duel",
        momentKind: "own_blunder_punished",
        userColor: "w",
        puzzleColor: "w",
        initialFen: leakFenFull,
        solutionMoves: ["g2g4", "f5g6"],
        arrowDuel: {
          bestMove: "e2e4",
          blunderMove: "g2g4",
          bestEvalWhite: 65,
          blunderEvalWhite: -140,
          punishmentLine: ["f5g6"],
          decisionFen: leakFenFull
        },
        prevCp: 65,
        cp: -140,
        winChanceSwing: 28,
        themes: ["opening"],
        lengthTag: "short",
        phaseTag: "opening",
        caliberScore: 80
      }
    ],
    { opponentName: "Rival", timeClass: "blitz", playedAt: "2026-11-20T12:00:00.000Z" }
  );
  const [gamePuzzle2] = service.replaceGameUserPuzzles(
    "leak-g-1",
    [
      {
        idSeed: "g1-line",
        ply: 9,
        moveNumber: 5,
        puzzleKind: "line",
        momentKind: "own_blunder_punished",
        userColor: "w",
        puzzleColor: "w",
        initialFen: beforeE6Fen,
        solutionMoves: ["e7e6", "e2e4"],
        prevCp: 65,
        cp: -140,
        winChanceSwing: 28,
        themes: ["opening"],
        lengthTag: "short",
        phaseTag: "opening",
        caliberScore: 95
      }
    ],
    { opponentName: "Rival2", timeClass: "blitz", playedAt: "2026-11-21T12:00:00.000Z" }
  );

  // All 3 puzzles (opening Arrow Duel, game-0 Arrow Duel, game-1 Line after setup move e7e6)
  // MUST produce the exact same canonical decision_fen_key!
  const openingStored = service.listOpeningPuzzlesAsUserPuzzles().find((p) => p.id === openingPuzzleId)!;
  assert.equal(puzzleDecisionPositionKey(gamePuzzle1!), puzzleDecisionPositionKey(openingStored));
  assert.equal(puzzleDecisionPositionKey(gamePuzzle2!), puzzleDecisionPositionKey(openingStored));

  // Cross-source deduplication collapses all 3 into 1 — and Opening Puzzle wins when none are enrolled!
  const deduped = service.listDeduplicatedPracticePuzzles();
  const matchingKey = deduped.filter(
    (p) => puzzleDecisionPositionKey(p) === puzzleDecisionPositionKey(openingStored)
  );
  assert.equal(matchingKey.length, 1);
  assert.equal(matchingKey[0]?.id, openingPuzzleId, "opening puzzle should win over duplicate game puzzles");

  // Single-game query (`gameId`) and explicit `puzzleIds` still resolve their exact requested targets!
  assert.equal(service.listDeduplicatedPracticePuzzles({ gameId: "leak-g-0" }).length, 1);
  assert.equal(service.listDeduplicatedPracticePuzzles({ puzzleIds: [openingPuzzleId] })[0]?.id, openingPuzzleId);

  // If the user already enrolled gamePuzzle1 in Review, the enrolled puzzle stays visible in Games > Puzzles
  // until the opening puzzle is also enrolled (at which point opening puzzle wins again).
  service.enrollReview(userPuzzleReviewContextFor(gamePuzzle1!));
  assert.ok(service.listEnrolledDecisionPositionKeys().has(puzzleDecisionPositionKey(openingStored)));
  const dedupedWithEnrolledGame = service.listDeduplicatedPracticePuzzles();
  assert.equal(
    dedupedWithEnrolledGame.find(
      (p) => puzzleDecisionPositionKey(p) === puzzleDecisionPositionKey(openingStored)
    )?.id,
    gamePuzzle1!.id
  );
  service.enrollReview(userPuzzleReviewContextFor(openingStored));
  const dedupedWithBothEnrolled = service.listDeduplicatedPracticePuzzles();
  assert.equal(
    dedupedWithBothEnrolled.find(
      (p) => puzzleDecisionPositionKey(p) === puzzleDecisionPositionKey(openingStored)
    )?.id,
    openingPuzzleId
  );

  // Archiving an opening puzzle is respected by subsequent auto-sync (never resurrected)
  service.archiveOpeningPuzzle(openingPuzzleId, true);
  const afterArchiveSync = service.syncOpeningPuzzlesFromSnapshot(snap, "2026-11-28T13:00:00.000Z");
  assert.ok(!afterArchiveSync.white.puzzleIds.includes(openingPuzzleId));

  // Direct unit check on dedupePuzzlesByDecisionPosition across two un-enrolled game puzzles (no opening puzzle)
  const gameOnlyDeduped = dedupePuzzlesByDecisionPosition({
    userPuzzles: [gamePuzzle1!, gamePuzzle2!],
    openingPuzzles: []
  });
  assert.equal(gameOnlyDeduped.length, 1);
  assert.equal(gameOnlyDeduped[0]?.id, gamePuzzle2!.id, "higher caliberScore wins between duplicate game puzzles");

  // Strict puzzle quality bar:
  // 1) A ~1-pawn opening inaccuracy (+55 -> -50) MUST NOT become an Opening Puzzle.
  const minorLeak = {
    ...snap.analysis.white.activeLeaks[0]!,
    evalBeforeUserCp: 55,
    evalAfterUserCp: -50
  };
  assert.equal(
    meetsOpeningPuzzleQualityBar({ finding: minorLeak, evalByFen: service.getOpeningNodeEvalsMap() }),
    false,
    "1-pawn inaccuracy must not pass the puzzle quality bar"
  );

  // 2) A quiet multi-option blind spot (like 1. d4 f5 2. g3 Nf6 where Bg2 +40 & Nf3 +35 are equal)
  //    MUST NOT become an Opening Puzzle, whereas a unique tactical blind spot (+320 vs +20) MUST pass!
  const quietBlindSpotFen = "rnbqkb1r/ppppp1pp/5n2/5p2/3P4/6P1/PPP1PP1P/RNBQKBNR w KQkq -";
  const quietEvalMap = new Map<string, StoredOpeningNodeEval>([
    [
      quietBlindSpotFen,
      {
        fenKey: quietBlindSpotFen,
        depth: 13,
        lines: [
          { move: "f1g2", score: createRepertoireCpScore(40, "w"), pv: ["f1g2", "e7e6"] },
          { move: "g1f3", score: createRepertoireCpScore(35, "w"), pv: ["g1f3", "e7e6"] }
        ],
        updatedAt: "2026-11-28T12:00:00.000Z"
      }
    ]
  ]);
  const quietBlindSpotFinding = {
    ...snap.analysis.white.activeLeaks[0]!,
    quadrant: "practical_blind_spot" as const,
    fenKey: quietBlindSpotFen,
    bestUci: "f1g2"
  };
  assert.equal(
    meetsOpeningPuzzleQualityBar({ finding: quietBlindSpotFinding, evalByFen: quietEvalMap }),
    false,
    "multi-option quiet blind spot (1. d4 f5 2. g3 Nf6) must not become a Find-the-best-move puzzle"
  );

  const uniqueTacticalEvalMap = new Map<string, StoredOpeningNodeEval>([
    [
      quietBlindSpotFen,
      {
        fenKey: quietBlindSpotFen,
        depth: 13,
        lines: [
          { move: "f1g2", score: createRepertoireCpScore(320, "w"), pv: ["f1g2", "e7e6"] },
          { move: "g1f3", score: createRepertoireCpScore(10, "w"), pv: ["g1f3", "e7e6"] }
        ],
        updatedAt: "2026-11-28T12:00:00.000Z"
      }
    ]
  ]);
  assert.equal(
    meetsOpeningPuzzleQualityBar({ finding: quietBlindSpotFinding, evalByFen: uniqueTacticalEvalMap }),
    true,
    "unique tactical blind spot (>= 0.40 win-chance gap over 2nd-best move) passes the puzzle bar"
  );

  // 3) Auto-prune: a legacy sub-bar un-enrolled opening puzzle whose fenKey is in the repertoire tree
  //    gets archived on sync, while a Review-enrolled puzzle is preserved.
  const subBarPuzzleId = openingPuzzleIdFor({
    color: "w",
    fenKey: afterG4FenKey,
    bestUci: "e2e4",
    puzzleKind: "line"
  });
  service.upsertOpeningPuzzle({
    id: subBarPuzzleId,
    fenKey: afterG4FenKey,
    color: "w",
    ply: 9,
    moveNumber: 5,
    puzzleKind: "line",
    initialFen: leakFenFull,
    solutionMoves: ["g2g4", "f5g6"],
    themes: ["opening"],
    rating: 1450,
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
    archived: false
  });
  const pruneSync = service.syncOpeningPuzzlesFromSnapshot(snap, "2026-11-28T14:00:00.000Z");
  assert.ok(pruneSync.pruned >= 1, "legacy sub-bar non-enrolled opening puzzle should be auto-pruned");
  assert.equal(service.getOpeningPuzzle(subBarPuzzleId)?.archived, true);
});
