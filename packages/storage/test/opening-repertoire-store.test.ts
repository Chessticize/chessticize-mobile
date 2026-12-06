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

test("Opening Puzzles use ordinary opening-phase game puzzles, prune legacy synthetic ug_op_* rows, and dedupe by decision_fen_key", async () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  // Seed 12 White games with an Active Leak at move 5 (premature g4 without ...Nf6)
  // AND 10 White games with a healthy opening.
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

  // Without ordinary game-extracted puzzles, syncOpeningPuzzlesFromSnapshot MUST NOT synthesize ug_op_* rows!
  const emptySync = service.syncOpeningPuzzlesFromSnapshot(snap, "2026-11-28T12:00:00.000Z");
  assert.equal(emptySync.upserted, 0, "must never synthesize separate ug_op_* opening puzzles");
  assert.equal(emptySync.white.puzzleIds.length, 0);
  assert.equal(emptySync.black.puzzleIds.length, 0);
  assert.equal(service.listOpeningPuzzles({ includeArchived: false }).length, 0);
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: leakFenKey, playedUci: "g2g4" }),
    undefined
  );

  // Extract two ordinary opening-phase game puzzles from two different games at the same decision FEN,
  // PLUS one middlegame puzzle (ply 30) that MUST NOT be categorized into Opening Puzzles!
  const beforeE6Chess = new Chess();
  for (const san of ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3"]) {
    beforeE6Chess.move(san);
  }
  const beforeE6Fen = beforeE6Chess.fen();

  const [gamePuzzle1, middlegamePuzzle] = service.replaceGameUserPuzzles(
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
          blunderEvalWhite: -240,
          punishmentLine: ["f5g6"],
          decisionFen: leakFenFull
        },
        prevCp: 65,
        cp: -240,
        winChanceSwing: 36,
        themes: ["hangingPiece"],
        lengthTag: "oneMove",
        phaseTag: "opening",
        caliberScore: 80
      },
      {
        idSeed: "g0-midgame",
        ply: 30,
        moveNumber: 15,
        puzzleKind: "arrow_duel",
        momentKind: "own_blunder_punished",
        userColor: "w",
        puzzleColor: "w",
        initialFen: "r2q1rk1/pp2ppbp/2np1np1/8/3PP3/2N2N2/PP2BPPP/R1BQ1RK1 w - - 0 15",
        solutionMoves: ["d4d5", "c6e5"],
        arrowDuel: {
          bestMove: "c1e3",
          blunderMove: "d4d5",
          bestEvalWhite: 50,
          blunderEvalWhite: -220,
          punishmentLine: ["c6e5"],
          decisionFen: "r2q1rk1/pp2ppbp/2np1np1/8/3PP3/2N2N2/PP2BPPP/R1BQ1RK1 w - - 0 15"
        },
        prevCp: 50,
        cp: -220,
        winChanceSwing: 35,
        themes: ["fork"],
        lengthTag: "oneMove",
        phaseTag: "middlegame",
        caliberScore: 92
      }
    ],
    { opponentName: "Rival", timeClass: "blitz", playedAt: "2026-11-20T12:00:00.000Z" }
  );
  const [gamePuzzle2] = service.replaceGameUserPuzzles(
    "leak-g-1",
    [
      {
        idSeed: "g1-line",
        ply: 8,
        moveNumber: 4,
        puzzleKind: "line",
        momentKind: "opponent_mistake_missed",
        userColor: "w",
        puzzleColor: "w",
        initialFen: beforeE6Fen,
        solutionMoves: ["e7e6", "e2e4"],
        prevCp: 0,
        cp: 320,
        winChanceSwing: 42,
        themes: ["fork"],
        lengthTag: "oneMove",
        phaseTag: "opening",
        caliberScore: 95
      }
    ],
    { opponentName: "Rival2", timeClass: "blitz", playedAt: "2026-11-21T12:00:00.000Z" }
  );

  // Both opening-phase game puzzles share the exact same canonical decision_fen_key
  assert.equal(puzzleDecisionPositionKey(gamePuzzle1!), puzzleDecisionPositionKey(gamePuzzle2!));

  // Opening Puzzles summary pulls ONLY opening-phase ordinary game puzzles, excludes middlegame,
  // and deduplicates by decision_fen_key (keeping higher caliberScore gamePuzzle2)!
  const synced = service.syncOpeningPuzzlesFromSnapshot(snap, "2026-11-28T12:05:00.000Z");
  assert.equal(synced.upserted, 0);
  assert.deepEqual(synced.white.puzzleIds, [gamePuzzle2!.id]);
  assert.equal(synced.white.lineCount, 1);
  assert.equal(synced.white.arrowDuelCount, 0);
  assert.equal(synced.black.puzzleIds.length, 0);
  assert.ok(!synced.white.puzzleIds.includes(middlegamePuzzle!.id), "middlegame puzzle must not be in Opening Puzzles");

  // Node lookup prefers the Arrow Duel matching `playedUci` when inspecting the 5.g4 Active Leak node!
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: leakFenKey, playedUci: "g2g4" })?.id,
    gamePuzzle1!.id
  );
  // Without `playedUci`, node lookup returns the highest-caliber game puzzle at that position
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: leakFenKey })?.id,
    gamePuzzle2!.id
  );

  // Single-game query (`gameId`) still resolves its exact puzzle!
  assert.equal(service.listDeduplicatedPracticePuzzles({ gameId: "leak-g-0" }).length, 2);

  // Direct unit check on dedupePuzzlesByDecisionPosition across two un-enrolled game puzzles
  const gameOnlyDeduped = dedupePuzzlesByDecisionPosition({
    userPuzzles: [gamePuzzle1!, gamePuzzle2!],
    openingPuzzles: []
  });
  assert.equal(gameOnlyDeduped.length, 1);
  assert.equal(gameOnlyDeduped[0]?.id, gamePuzzle2!.id, "higher caliberScore wins between duplicate game puzzles");

  // Legacy synthetic ug_op_* cleanup:
  // - Un-enrolled legacy synthetic puzzle is hidden from listDeduplicatedPracticePuzzles AND auto-archived on sync
  // - Explicitly Review-enrolled legacy synthetic puzzle is preserved so existing SRS state is never broken
  const legacyUnenrolledId = openingPuzzleIdFor({
    color: "w",
    fenKey: afterG4FenKey,
    bestUci: "e2e4",
    puzzleKind: "line"
  });
  const legacyEnrolledId = openingPuzzleIdFor({
    color: "w",
    fenKey: leakFenKey,
    playedUci: "g2g4",
    bestUci: "e2e4",
    puzzleKind: "arrow_duel"
  });
  service.upsertOpeningPuzzle({
    id: legacyUnenrolledId,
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
  service.upsertOpeningPuzzle({
    id: legacyEnrolledId,
    fenKey: leakFenKey,
    color: "w",
    ply: 9,
    moveNumber: 5,
    puzzleKind: "arrow_duel",
    initialFen: leakFenFull,
    solutionMoves: ["g2g4", "f5g6"],
    stockfishBestMove: "e2e4",
    stockfishEval: 65,
    stockfishEvalAfterFirstMove: -240,
    themes: ["opening"],
    rating: 1450,
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
    archived: false
  });
  service.enrollReview(
    userPuzzleReviewContextFor({ id: legacyEnrolledId, puzzleKind: "arrow_duel" })
  );

  // Even BEFORE sync archives it, un-enrolled legacy synthetic ug_op_* must NOT appear in Games > Puzzles
  const preSyncList = service.listDeduplicatedPracticePuzzles();
  assert.ok(!preSyncList.some((p) => p.id === legacyUnenrolledId));
  assert.ok(preSyncList.some((p) => p.id === legacyEnrolledId), "enrolled legacy review card stays accessible");

  // Sync prunes the un-enrolled legacy synthetic row while preserving the enrolled one
  const pruneSync = service.syncOpeningPuzzlesFromSnapshot(snap, "2026-11-28T14:00:00.000Z");
  assert.equal(pruneSync.pruned, 1, "un-enrolled legacy synthetic opening puzzle should be archived");
  assert.equal(service.getOpeningPuzzle(legacyUnenrolledId)?.archived, true);
  assert.equal(service.getOpeningPuzzle(legacyEnrolledId)?.archived, false);
});

test("mergeOpeningNodeEvalPatches rejects empty SF overwrites, fixes depth on empty->usable replace, skips true no-ops, and avoids reloading full table on local writes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-patch-hardening-"));
  try {
    const store = new SQLiteStore(join(dir, "test.sqlite"));
    store.migrate();
    const service = new PracticeService(store);
    const fenA = fenKeyAfter(["e4"]);
    const fenB = fenKeyAfter(["e4", "e5"]);

    let listEvalCalls = 0;
    const origListEvals = store.listOpeningNodeEvals.bind(store);
    store.listOpeningNodeEvals = ((fenKeys?: readonly string[]) => {
      if (!fenKeys) listEvalCalls += 1;
      return origListEvals(fenKeys);
    }) as typeof store.listOpeningNodeEvals;

    // Warm map once
    service.getOpeningNodeEvalsMap();
    assert.equal(listEvalCalls, 1);

    // 1. Seed usable depth-13 lines on fenA, then apply an empty depth-16 patch -> MUST reject entire SF lane!
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey: fenA,
        stockfish: {
          depth: 13,
          requestedMultiPv: 2,
          lines: [
            { move: "c7c5", score: createRepertoireCpScore(20, "b") },
            { move: "e7e5", score: createRepertoireCpScore(25, "b") }
          ]
        },
        updatedAt: "2026-12-01T10:00:00.000Z"
      }
    ]);
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey: fenA,
        stockfish: { depth: 16, requestedMultiPv: 3, lines: [] },
        updatedAt: "2026-12-01T10:05:00.000Z"
      }
    ]);
    const afterEmpty = store.getOpeningNodeEval(fenA);
    assert.equal(afterEmpty?.depth, 13, "empty SF patch must not bump depth");
    assert.equal(afterEmpty?.requestedMultiPv, 2, "empty SF patch must not change width");
    assert.equal(afterEmpty?.lines.length, 2, "empty SF patch must not wipe existing lines");
    assert.equal(afterEmpty?.updatedAt, "2026-12-01T10:00:00.000Z", "no-op empty patch must not bump updatedAt");

    // 2. Empty depth-20 record replaced by usable depth-13 lines -> depth MUST be 13, not 20!
    service.saveOpeningNodeEval({
      fenKey: fenB,
      depth: 20,
      lines: [],
      updatedAt: "2026-12-01T10:00:00.000Z"
    });
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey: fenB,
        stockfish: {
          depth: 13,
          requestedMultiPv: 1,
          lines: [{ move: "g1f3", score: createRepertoireCpScore(30, "w") }]
        },
        updatedAt: "2026-12-01T10:06:00.000Z"
      }
    ]);
    const afterReplace = store.getOpeningNodeEval(fenB);
    assert.equal(afterReplace?.depth, 13, "usable depth-13 lines replacing empty depth-20 must record depth 13");
    assert.equal(afterReplace?.lines.length, 1);

    // 3. True no-op patch (same depth/width/lines) must NOT write to SQLite or stage outbox!
    store.gamesV1.acknowledgeOutbox(store.gamesV1.listOutbox(), "2026-12-01T10:07:00.000Z");
    let upsertCalls = 0;
    const origUpsert = store.upsertOpeningNodeEvals.bind(store);
    store.upsertOpeningNodeEvals = ((records: readonly StoredOpeningNodeEval[]) => {
      upsertCalls += 1;
      return origUpsert(records);
    }) as typeof store.upsertOpeningNodeEvals;

    service.mergeOpeningNodeEvalPatches([
      {
        fenKey: fenB,
        stockfish: {
          depth: 13,
          requestedMultiPv: 1,
          lines: [{ move: "g1f3", score: createRepertoireCpScore(30, "w") }]
        },
        updatedAt: "2026-12-01T11:00:00.000Z"
      }
    ]);
    assert.equal(upsertCalls, 0, "true no-op patch must not write to SQLite");
    assert.equal(store.getOpeningNodeEval(fenB)?.updatedAt, "2026-12-01T10:06:00.000Z");
    assert.equal(store.gamesV1.getOutboxStats().pendingCount, 0, "no-op patch must not stage outbox");

    // 4. Multiple local writes must NOT trigger full table reload of opening_node_evals
    service.getOpeningNodeEvalsMap();
    assert.equal(listEvalCalls, 1, "local writes must keep openingNodeEvalsCache warm without full reloads");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("evalCoverage, coveredAllCandidates, and listUncoveredDeepOpeningTargets agree on needsMultiPv2 upgrades, forced single-move nodes, and Maia ±100 tolerance", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  // Build baseline wins + an underperforming user-turn node (Englund Gambit 1. d4 e5 2. dxe5 d6)
  const games: ImportedGameDraft[] = [];
  for (let i = 0; i < 14; i += 1) {
    games.push(
      makeImportedGame(
        `base-${i}`,
        "w",
        i < 11 ? "w" : "b",
        "1. d4 d5 2. c4 e6 3. Nc3 Nf6",
        `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T12:00:00.000Z`
      )
    );
  }
  for (let i = 0; i < 5; i += 1) {
    games.push(
      makeImportedGame(
        `englund-${i}`,
        "w",
        "b",
        i < 3 ? "1. d4 e5 2. dxe5 d6 3. exd6 Bxd6" : "1. d4 e5 2. dxe5 d6 3. Nc3 dxe5",
        `2026-11-${String(20 + i).padStart(2, "0")}T12:00:00.000Z`
      )
    );
  }
  service.upsertImportedGames(games, "2026-11-26T12:00:00.000Z");

  const englundFen = fenKeyAfter(["d4", "e5", "dxe5", "d6"]);
  const afterExd6 = fenKeyAfter(["d4", "e5", "dxe5", "d6", "exd6"]);
  const afterD4 = fenKeyAfter(["d4"]);
  const afterD4D5 = fenKeyAfter(["d4", "d5"]);
  const afterD4D5C4 = fenKeyAfter(["d4", "d5", "c4"]);
  const afterD4D5C4E6 = fenKeyAfter(["d4", "d5", "c4", "e6"]);
  const afterD4D5C4E6Nc3 = fenKeyAfter(["d4", "d5", "c4", "e6", "Nc3"]);

  // Cache every candidate at depth 13, MultiPV=1 — including englundFen (which now has needsMultiPv2=true!)
  for (const [fenKey, move, cp] of [
    [englundFen, "g1f3", 280],
    [afterExd6, "f8d6", 20],
    [afterD4, "d7d5", 20],
    [afterD4D5, "c2c4", 30],
    [afterD4D5C4, "e7e6", 25],
    [afterD4D5C4E6, "b1c3", 30],
    [afterD4D5C4E6Nc3, "g8f6", 25],
    [fenKeyAfter(["d4", "e5"]), "d4e5", 160],
    [fenKeyAfter(["d4", "e5", "dxe5"]), "d7d6", 150],
    [fenKeyAfter(["d4", "e5", "dxe5", "d6", "Nc3"]), "d6e5", 10]
  ] as const) {
    service.saveOpeningNodeEval({
      fenKey,
      depth: 13,
      requestedMultiPv: 1,
      lines: [{ move, score: createRepertoireCpScore(cp, "w") }],
      // Cache Maia at band 1400 (user rating is 1450 -> targetBand 1500, within ±100!)
      maiaRatingBand: 1400,
      maiaMoveProbabilities: { [move]: 0.7 },
      maiaFullLegal: true,
      updatedAt: "2026-11-26T12:00:00.000Z"
    });
  }

  const snap = service.getOpeningRepertoireSnapshot();
  // 1. englundFen has needsMultiPv2=true and cached requestedMultiPv=1 -> MUST be in pendingTargets & uncovered deep list!
  assert.ok(
    snap.evalCoverage.white.pendingTargets.some((t) => t.fenKey === englundFen),
    "depth-13 MultiPV=1 node with needsMultiPv2=true must remain in pendingTargets"
  );
  const deepUncovered = service.listUncoveredDeepOpeningTargets(snap.trees.white, 13, 300);
  assert.ok(
    deepUncovered.some((t) => t.fenKey === englundFen),
    "listUncoveredDeepOpeningTargets must include depth-13 MultiPV=1 node needing MultiPV=2"
  );
  assert.ok(
    (snap.evalCoverage.white.coveredAllCandidates ?? 0) < (snap.evalCoverage.white.totalCandidates ?? 0),
    "coveredAllCandidates must stay strictly less than totalCandidates while deep targets need MultiPV upgrades"
  );

  // 2. Maia cached at band 1400 for 1450-rated user (targetBand 1500, diff = 100 <= 100) -> NO missingMaiaTargets churn!
  assert.equal(
    snap.evalCoverage.white.missingMaiaTargets.length,
    0,
    "Maia band within ±100 of targetBand must not trigger backfill churn"
  );

  // 3. Upgrade englundFen to requestedMultiPv=2 (even with 1 returned line, simulating forced single legal move!)
  service.saveOpeningNodeEval({
    fenKey: englundFen,
    depth: 13,
    requestedMultiPv: 2,
    lines: [{ move: "g1f3", score: createRepertoireCpScore(280, "w") }],
    updatedAt: "2026-11-26T12:05:00.000Z"
  });
  const snapAfter = service.getOpeningRepertoireSnapshot();
  assert.ok(
    !snapAfter.evalCoverage.white.pendingTargets.some((t) => t.fenKey === englundFen),
    "requestedMultiPv=2 (even with 1 legal line) must satisfy needsMultiPv2 readiness"
  );

  // 4. Stale persisted pre-v7 snapshot cache (prior cache version) must be invalidated by v7 fingerprint
  const currentFingerprint = store.getOpeningRepertoireFingerprint();
  assert.ok(currentFingerprint.startsWith("v7|"), `expected v7 cache fingerprint, got ${currentFingerprint}`);
});

test("findGamePuzzleForOpeningNode caches user puzzles by decision key and refreshes immediately on mutation", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const chess = new Chess();
  for (const san of ["d4", "c6", "Nc3", "d5", "Bf4", "Bf5", "f3", "e6"]) {
    chess.move(san);
  }
  const decisionFen = chess.fen();
  const decisionFenKey = normalizeRepertoireFenKey(decisionFen);
  service.upsertImportedGames(
    [
      makeImportedGame("idx-g1", "w", "b", "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6"),
      makeImportedGame("idx-g2", "w", "b", "1. d4 c6 2. Nc3 d5 3. Bf4 Bf5 4. f3 e6 5. g4 Bg6")
    ],
    "2026-11-28T12:00:00.000Z"
  );
  const [p1] = service.replaceGameUserPuzzles(
    "idx-g1",
    [
      {
        idSeed: "idx-p1",
        ply: 9,
        moveNumber: 5,
        puzzleKind: "arrow_duel",
        momentKind: "own_blunder_punished",
        userColor: "w",
        puzzleColor: "w",
        initialFen: decisionFen,
        solutionMoves: ["g2g4", "f5g6"],
        arrowDuel: {
          bestMove: "e2e4",
          blunderMove: "g2g4",
          bestEvalWhite: 60,
          blunderEvalWhite: -220,
          punishmentLine: ["f5g6"],
          decisionFen
        },
        prevCp: 60,
        cp: -220,
        winChanceSwing: 36,
        themes: ["hangingPiece"],
        lengthTag: "oneMove",
        phaseTag: "opening",
        caliberScore: 80
      }
    ],
    { playedAt: "2026-11-28T12:00:00.000Z", timeClass: "blitz" }
  );
  const [p2] = service.replaceGameUserPuzzles(
    "idx-g2",
    [
      {
        idSeed: "idx-p2",
        ply: 9,
        moveNumber: 5,
        puzzleKind: "arrow_duel",
        momentKind: "own_blunder_punished",
        userColor: "w",
        puzzleColor: "w",
        initialFen: decisionFen,
        solutionMoves: ["g2g4", "f5g6"],
        arrowDuel: {
          bestMove: "e2e4",
          blunderMove: "g2g4",
          bestEvalWhite: 60,
          blunderEvalWhite: -220,
          punishmentLine: ["f5g6"],
          decisionFen
        },
        prevCp: 60,
        cp: -220,
        winChanceSwing: 36,
        themes: ["hangingPiece"],
        lengthTag: "oneMove",
        phaseTag: "opening",
        caliberScore: 70
      }
    ],
    { playedAt: "2026-11-28T11:00:00.000Z", timeClass: "blitz" }
  );

  let listPuzzleCalls = 0;
  const origList = store.listUserPuzzles.bind(store);
  store.listUserPuzzles = ((filter) => {
    listPuzzleCalls += 1;
    return origList(filter);
  }) as typeof store.listUserPuzzles;

  // Repeated lookups should scan store.listUserPuzzles only ONCE!
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: decisionFenKey, playedUci: "g2g4" })?.id,
    p1!.id
  );
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: decisionFenKey, playedUci: "g2g4" })?.id,
    p1!.id
  );
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: decisionFenKey, playedUci: "g2g4" })?.id,
    p1!.id
  );
  assert.equal(listPuzzleCalls, 1, "repeated findGamePuzzleForOpeningNode calls must reuse decision-key index");

  // Enrolling p2 flips the winner WITHOUT changing user_puzzles rows -> must reflect immediately!
  service.enrollReview(userPuzzleReviewContextFor(p2!));
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: decisionFenKey, playedUci: "g2g4" })?.id,
    p2!.id,
    "enrolling p2 must immediately elevate p2 as winner"
  );

  // Archiving p2 must invalidate index and fall back to p1!
  service.archiveUserPuzzle(p2!.id, true);
  assert.equal(
    service.findGamePuzzleForOpeningNode({ color: "w", fenKey: decisionFenKey, playedUci: "g2g4" })?.id,
    p1!.id,
    "archiving winner must immediately fall back to p1"
  );
});

test("re-indexes legacy empty opening_game_moves rows when a game has a legal prefix before an illegal SAN", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const game = makeImportedGame(
    "legacy-empty-san",
    "w",
    "w",
    "1. e4 e5 2. Nf3 Nc6 3. Zx9 Nf6"
  );
  // Seed game directly on store + simulate a pre-fix empty opening_game_moves row
  store.upsertImportedGames([game], "2026-11-20T12:00:00.000Z");
  store.upsertOpeningGameMoves([
    {
      gameId: game.id,
      pgnSignature: "legacy-sig-without-p2",
      userColor: "w",
      playedAtMs: Date.parse(game.playedAt),
      outcome: "win",
      timeClass: "blitz",
      userRating: 1450,
      moves: [],
      updatedAt: "2026-11-20T12:00:00.000Z"
    }
  ]);

  const snap = service.getOpeningRepertoireSnapshot();
  assert.equal(snap.analyzedGames, 1, "legacy empty row with valid prefix must be re-indexed and included");
  const afterNc6 = fenKeyAfter(["e4", "e5", "Nf3", "Nc6"]);
  assert.equal(snap.trees.white.nodes[afterNc6]?.visits, 1);
});

test("findOpeningPlyInGame resolves exact ply on transpositions, repeated positions, ply 0, and unindexed PGN fallback", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  // Game 1 reaches 1. d4 d5 2. Nf3 Nf6 at ply 4
  const g1 = makeImportedGame("tr-1", "w", "w", "1. d4 d5 2. Nf3 Nf6 3. c4 e6");
  // Game 2 transposes into the same position at ply 6 after a knight shuffle 1. d4 d5 2. Nf3 Nf6 3. Ng1 Ng8 4. Nf3 Nf6 5. Bf4 e6
  const g2 = makeImportedGame("tr-2", "w", "b", "1. d4 d5 2. Nf3 Nf6 3. Ng1 Ng8 4. Nf3 Nf6 5. Bf4 e6");
  // Game 3 stored directly without opening_game_moves index (PGN fallback)
  const g3 = makeImportedGame("tr-3", "w", "w", "1. Nf3 Nf6 2. d4 d5 3. c4 e6");
  service.upsertImportedGames([g1, g2], "2026-11-20T12:00:00.000Z");
  store.upsertImportedGames([g3], "2026-11-20T12:00:00.000Z");

  const targetFen = fenKeyAfter(["d4", "d5", "Nf3", "Nf6"]);
  const startFen = fenKeyAfter([]);

  assert.equal(service.findOpeningPlyInGame("tr-1", targetFen), 4);
  // In g2, targetFen appears at ply 4 (played Ng1) AND ply 8 (played Bf4)
  assert.equal(service.findOpeningPlyInGame("tr-2", targetFen), 4);
  assert.equal(service.findOpeningPlyInGame("tr-2", targetFen, "c1f4"), 8);
  assert.equal(service.findOpeningPlyInGame("tr-1", startFen), 0);
  assert.equal(service.findOpeningPlyInGame("tr-3", targetFen, "c2c4"), 4);
});

test("getOpeningRepertoireSnapshotAsync and persistCachedOpeningRepertoireSnapshot never persist stale snapshots after mid-build or external game mutations", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-opening-midbuild-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store = new SQLiteStore(dbPath);
    store.migrate();
    const service = new PracticeService(store);
    const g1 = makeImportedGame("mid-1", "w", "w", "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6");
    const g2 = makeImportedGame("mid-2", "w", "b", "1. d4 d5 2. c4 e6 3. Nc3 Nf6");
    service.upsertImportedGames([g1], "2026-11-20T12:00:00.000Z");

    let injectedDuringBuild = false;
    const midBuildSnap = await service.getOpeningRepertoireSnapshotAsync(
      undefined,
      undefined,
      13,
      undefined,
      (progress) => {
        if (!injectedDuringBuild && progress.stage === "building") {
          injectedDuringBuild = true;
          // Simulate a concurrent game write landing while the async builder is yielding
          service.upsertImportedGames([g2], "2026-11-21T12:00:00.000Z");
        }
      },
      true
    );
    assert.equal(injectedDuringBuild, true);
    assert.equal(midBuildSnap.totalMatchingGames, 1);

    // The stale pre-mutation snapshot MUST NOT have been written to SQLite under the post-mutation fingerprint!
    const cacheRows = (
      store.db.prepare("SELECT COUNT(*) AS c FROM opening_repertoire_cache").get() as { c: number }
    ).c;
    assert.equal(cacheRows, 0, "mid-build game mutation must block stale SQLite snapshot persistence");

    // A fresh service cold launch must observe both games (never poisoned by stale persistent cache)
    const freshService = new PracticeService(store);
    assert.equal(freshService.getOpeningRepertoireSnapshot().totalMatchingGames, 2);

    // Now test explicit persistCachedOpeningRepertoireSnapshot() after an external store mutation:
    const service2 = new PracticeService(store);
    await service2.getOpeningRepertoireSnapshotAsync(undefined, undefined, 13, undefined, undefined, false);
    const g3 = makeImportedGame("mid-3", "w", "w", "1. c4 e5 2. Nc3 Nf6");
    // Mutate underlying store directly (simulating remote GamesV1 apply)
    store.gamesV1.applyGamesV1RemoteBatch(
      {
        linkedAccounts: [],
        importedGames: [
          {
            game: {
              ...g3,
              analysisStatus: "none",
              analysisCheckpointPly: 0,
              puzzleCount: 0,
              createdAt: "2026-11-22T12:00:00.000Z",
              updatedAt: "2026-11-22T12:00:00.000Z"
            },
            plyEvals: []
          }
        ],
        userPuzzles: [],
        openingPuzzles: [],
        openingEvalShards: [],
        ugAttempts: [],
        ugReviewQueue: [],
        ugReviewRemovals: [],
        ugRatings: [],
        maiaRatedGames: [],
        maiaRatingAnchors: [],
        tombstones: []
      },
      {},
      new Map()
    );
    assert.equal(
      service2.persistCachedOpeningRepertoireSnapshot(),
      false,
      "explicit persistence must refuse to persist a cached snapshot invalidated by external store mutation"
    );
    store.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("mergeOpeningNodeEvalPatches skips equal-depth equal-width live re-toggles with jittery scores to prevent write/sync churn", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const fenKey = fenKeyAfter(["e4", "e5"]);
  const first = service.mergeOpeningNodeEvalPatches([
    {
      fenKey,
      stockfish: {
        depth: 15,
        requestedMultiPv: 3,
        lines: [
          { move: "g1f3", score: createRepertoireCpScore(25, "w"), pv: ["g1f3", "b8c6"] },
          { move: "f1c4", score: createRepertoireCpScore(15, "w"), pv: ["f1c4", "g8f6"] },
          { move: "b1c3", score: createRepertoireCpScore(10, "w"), pv: ["b1c3", "g8f6"] }
        ]
      },
      updatedAt: "2026-11-29T10:00:00.000Z"
    }
  ]);
  assert.equal(first.length, 1);

  // Equal depth=15 & equal width=3 with slightly jittery cp score MUST be treated as no-op
  const second = service.mergeOpeningNodeEvalPatches([
    {
      fenKey,
      stockfish: {
        depth: 15,
        requestedMultiPv: 3,
        lines: [
          { move: "g1f3", score: createRepertoireCpScore(26, "w"), pv: ["g1f3", "b8c6"] },
          { move: "f1c4", score: createRepertoireCpScore(14, "w"), pv: ["f1c4", "g8f6"] },
          { move: "b1c3", score: createRepertoireCpScore(11, "w"), pv: ["b1c3", "g8f6"] }
        ]
      },
      updatedAt: "2026-11-29T10:05:00.000Z"
    }
  ]);
  assert.equal(second.length, 0, "equal-depth equal-width rewrite must not churn SQLite/outbox");
  const persistedScore = service.getOpeningNodeEval(fenKey)?.lines[0]?.score;
  assert.equal(persistedScore?.kind === "cp" ? persistedScore.whiteCentipawns : undefined, 25);
});

test("mergeOpeningNodeEvalPatches preserves maiaUpdatedAt across Stockfish-only updates and SQLite reopen", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-maia-ts-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store = new SQLiteStore(dbPath);
    store.migrate();
    const service = new PracticeService(store);
    const fenKey = fenKeyAfter(["e4", "e5"]);

    // Legacy Maia write (no explicit maiaUpdatedAt) at T1
    service.saveOpeningNodeEval({
      fenKey,
      depth: 13,
      requestedMultiPv: 1,
      lines: [{ move: "g1f3", score: createRepertoireCpScore(25, "w") }],
      maiaRatingBand: 1700,
      maiaMoveProbabilities: { g1f3: 0.6, f1c4: 0.4 },
      maiaFullLegal: true,
      updatedAt: "2026-11-01T10:00:00.000Z"
    });

    // Later Stockfish-only width upgrade at T2 MUST preserve Maia timestamp as T1 (not T2!)
    service.mergeOpeningNodeEvalPatches([
      {
        fenKey,
        stockfish: {
          depth: 13,
          requestedMultiPv: 3,
          lines: [
            { move: "g1f3", score: createRepertoireCpScore(25, "w") },
            { move: "f1c4", score: createRepertoireCpScore(15, "w") },
            { move: "b1c3", score: createRepertoireCpScore(10, "w") }
          ]
        },
        updatedAt: "2026-12-06T10:00:00.000Z"
      }
    ]);
    store.close();

    const reopened = new SQLiteStore(dbPath);
    reopened.migrate();
    const loaded = reopened.getOpeningNodeEval(fenKey);
    assert.equal(loaded?.maiaUpdatedAt, "2026-11-01T10:00:00.000Z");
    assert.equal(loaded?.updatedAt, "2026-12-06T10:00:00.000Z");
    assert.equal(loaded?.requestedMultiPv, 3);
    reopened.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("PracticeService evalCoverage.pendingTargets and listUncoveredDeepOpeningTargets keep depth-fresh width-1 children attached when their missing parent is pending", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const games = Array.from({ length: 6 }, (_, i) =>
    makeImportedGame(
      `pending-parent-${i}`,
      "w",
      "b",
      "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6"
    )
  );
  service.upsertImportedGames(games, "2026-11-20T12:00:00.000Z");

  // Parent is 1. e4 e5 (White's turn, ply 2) -> leave MISSING.
  // Child is 1. e4 e5 2. Nf3 (Black's turn, ply 3) -> cached at depth-13 width-1 with fresh Maia!
  const parentFen = fenKeyAfter(["e4", "e5"]);
  const childFen = fenKeyAfter(["e4", "e5", "Nf3"]);
  service.saveOpeningNodeEval({
    fenKey: childFen,
    depth: 13,
    requestedMultiPv: 1,
    lines: [{ move: "b8c6", score: createRepertoireCpScore(-100, "b") }],
    maiaRatingBand: 1400,
    maiaMoveProbabilities: { b8c6: 0.7, g8f6: 0.3 },
    maiaFullLegal: true,
    updatedAt: "2026-11-21T12:00:00.000Z"
  });

  const snap = service.getOpeningRepertoireSnapshot();
  const pendingFens = new Set(snap.evalCoverage.white.pendingTargets.map((t) => t.fenKey));
  assert.ok(pendingFens.has(parentFen), "missing parent must be in pendingTargets");
  assert.ok(
    pendingFens.has(childFen),
    "depth-fresh width-1 child with pending parent must be kept in pendingTargets for MultiPV reassessment"
  );

  const deepTargets = service.listUncoveredDeepOpeningTargets(snap.trees.white, 13, 300);
  const deepFens = new Set(deepTargets.map((t) => t.fenKey));
  assert.ok(deepFens.has(parentFen), "missing parent must be in Deep Scan batch");
  assert.ok(
    deepFens.has(childFen),
    "depth-fresh width-1 child with pending parent must be kept in Deep Scan batch"
  );

  // Strict batchSize boundary: dependent children must NEVER push Deep Scan past its requested cap!
  const capped1 = service.listUncoveredDeepOpeningTargets(snap.trees.white, 13, 1);
  assert.equal(capped1.length, 1, "batchSize=1 must not exceed 1 target even with a dependent child");
  const capped2 = service.listUncoveredDeepOpeningTargets(snap.trees.white, 13, 2);
  assert.equal(capped2.length, 2, "batchSize=2 must stay within requested cap");
});

test("Phase 2 triage: non-latest update invalidates persistent cache across restart, preserves warm tree cache, blocks stale mid-build write, and unenrolls linked Review puzzles", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chessticize-phase2-triage-"));
  const dbPath = join(dir, "practice.sqlite");
  try {
    const store = new SQLiteStore(dbPath);
    store.migrate();
    const service = new PracticeService(store);

    // Seed games with a White leak (2. Qh5? after 1. e4 e5) and a strong baseline
    const games: ImportedGameDraft[] = [];
    for (let i = 0; i < 8; i += 1) {
      games.push(
        makeImportedGame(
          `triage-base-${i}`,
          "w",
          i < 5 ? "w" : "b",
          "1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5",
          `2026-11-${String(10 + i).padStart(2, "0")}T10:00:00.000Z`
        )
      );
    }
    for (let i = 0; i < 5; i += 1) {
      games.push(
        makeImportedGame(
          `triage-leak-${i}`,
          "w",
          "b",
          "1. e4 e5 2. Nf3 Nc6 3. Nxe5 Nxe5 4. d4 Ng6",
          `2026-11-${String(20 + i).padStart(2, "0")}T10:00:00.000Z`
        )
      );
    }
    service.upsertImportedGames(games, "2026-11-26T10:00:00.000Z");

    const parentFenKey = fenKeyAfter(["e4", "e5", "Nf3", "Nc6"]);
    const afterNxe5Key = fenKeyAfter(["e4", "e5", "Nf3", "Nc6", "Nxe5"]);
    service.saveOpeningNodeEval({
      fenKey: parentFenKey,
      depth: 15,
      requestedMultiPv: 3,
      lines: [
        { move: "f1c4", score: createRepertoireCpScore(35, "w"), pv: ["f1c4", "f8c5"] },
        { move: "f1b5", score: createRepertoireCpScore(30, "w"), pv: ["f1b5", "a7a6"] }
      ],
      updatedAt: "2026-11-26T10:05:00.000Z"
    });
    service.saveOpeningNodeEval({
      fenKey: afterNxe5Key,
      depth: 15,
      requestedMultiPv: 3,
      lines: [
        { move: "c6e5", score: createRepertoireCpScore(-260, "b"), pv: ["c6e5", "d2d4", "e5g6"] }
      ],
      maiaRatingBand: 1400,
      maiaMoveProbabilities: { c6e5: 0.9, g8f6: 0.05 },
      maiaFullLegal: true,
      updatedAt: "2026-11-26T10:05:00.000Z"
    });

    // Enroll an ordinary opening game puzzle at parentFenKey for Nxe5 (f3e5)
    const chess = new Chess();
    chess.move("e4");
    chess.move("e5");
    chess.move("Nf3");
    chess.move("Nc6");
    const parentFullFen = chess.fen();
    service.replaceGameUserPuzzles(
      "triage-leak-0",
      [
        {
          idSeed: "triage-leak-0-nxe5",
          ply: 4,
          moveNumber: 3,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: parentFullFen,
          solutionMoves: ["f3e5", "c6e5"],
          prevCp: 35,
          cp: -260,
          winChanceSwing: 26,
          themes: ["opening"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 84
        }
      ],
      {
        opponentName: "opp",
        playedAt: "2026-11-20T10:00:00.000Z",
        timeClass: "rapid"
      }
    );
    const linkedPuzzle = service.findGamePuzzleForOpeningNode({
      color: "w",
      fenKey: parentFenKey,
      playedUci: "f3e5"
    });
    assert.ok(linkedPuzzle, "expected ordinary game puzzle for Nxe5");
    const reviewCtx = userPuzzleReviewContextFor(linkedPuzzle);
    service.enrollReview(reviewCtx, "2026-11-26T10:06:00.000Z");
    assert.ok(service.getReviewQueueState(reviewCtx), "expected puzzle enrolled in Review");

    // 1. Initial snapshot has Nxe5 as active_leak
    const initialSnap = service.getOpeningRepertoireSnapshot();
    const initialLeak = initialSnap.analysis.white.activeLeaks.find(
      (f) => f.fenKey === parentFenKey && f.playedUci === "f3e5"
    );
    assert.ok(initialLeak, "expected 3. Nxe5 to be classified as active_leak initially");
    const treeRefBefore = initialSnap.trees.white;

    // 2. Keep as weapon -> moves to Watchlist, unenrolls Review puzzle, preserves warm tree cache!
    const keepRes = service.setOpeningTriageDecision(
      { color: "w", fenKey: parentFenKey, moveUci: "f3e5", status: "keep_weapon" },
      "2026-12-01T10:00:00.000Z"
    );
    assert.equal(keepRes.decision.status, "keep_weapon");
    assert.deepEqual(keepRes.unenrolledPuzzleIds, [linkedPuzzle.id]);
    assert.equal(
      service.getReviewQueueState(reviewCtx),
      undefined,
      "keeping weapon must automatically unenroll linked Review puzzle"
    );
    const afterKeepSnap = service.getOpeningRepertoireSnapshot();
    assert.equal(
      afterKeepSnap.trees.white,
      treeRefBefore,
      "triage mutation must reuse warm repertoireTreeCache without rebuilding trees"
    );
    assert.equal(
      afterKeepSnap.analysis.white.activeLeaks.some((f) => f.playedUci === "f3e5"),
      false
    );
    const keptFinding = afterKeepSnap.analysis.white.workingTraps.find(
      (f) => f.fenKey === parentFenKey && f.playedUci === "f3e5"
    );
    assert.ok(keptFinding?.keptAsWeapon, "kept finding must move to workingTraps with keptAsWeapon=true");
    assert.equal(
      buildOpeningPuzzleFromFinding({
        finding: keptFinding,
        tree: afterKeepSnap.trees.white,
        estimatedRating: 1400,
        nowIso: "2026-12-01T10:00:00.000Z"
      }),
      null,
      "buildOpeningPuzzleFromFinding must refuse keptAsWeapon findings"
    );

    // 3. Monotonic clock-skew safety: calling Restore with an OLDER wall clock still produces a strictly newer updatedAt
    const restoreRes = service.setOpeningTriageDecision(
      { color: "w", fenKey: parentFenKey, moveUci: "f3e5", status: "active" },
      "2026-11-15T00:00:00.000Z"
    );
    assert.ok(
      restoreRes.decision.updatedAt > keepRes.decision.updatedAt,
      "local Restore after clock rollback must still get a strictly newer timestamp"
    );

    // 4. Non-latest triage update must change fingerprint & invalidate persistent cache across restart!
    // Create decision A at T=100 and decision B at T=50, build & persist snapshot, then update B to T=60.
    const dummyFenA = fenKeyAfter(["e4"]);
    service.setOpeningTriageDecision(
      { color: "w", fenKey: dummyFenA, moveUci: "e2e4", status: "dismissed" },
      "2026-12-05T10:00:00.000Z"
    );
    service.setOpeningTriageDecision(
      { color: "w", fenKey: parentFenKey, moveUci: "f3e5", status: "dismissed" },
      "2026-12-03T10:00:00.000Z"
    );
    const beforeNonLatestSnap = service.getOpeningRepertoireSnapshot();
    assert.equal(beforeNonLatestSnap.analysis.white.dismissedFindings?.length, 1);
    const fpBefore = store.getOpeningRepertoireFingerprint();

    // Update non-latest decision B to T=60 (still < A's T=100; count unchanged, max updatedAt unchanged!)
    store.upsertOpeningTriageDecision({
      decisionKey: `w|${parentFenKey}|f3e5`,
      color: "w",
      fenKey: parentFenKey,
      moveUci: "f3e5",
      status: "keep_weapon",
      updatedAt: "2026-12-04T10:00:00.000Z"
    });
    const fpAfter = store.getOpeningRepertoireFingerprint();
    assert.notEqual(
      fpAfter,
      fpBefore,
      "updating a non-latest triage decision must change the canonical triage digest in fingerprint"
    );
    store.close();

    // Reopen fresh SQLiteStore + PracticeService -> must NOT serve stale persistent cache!
    const reopened = new SQLiteStore(dbPath);
    reopened.migrate();
    const reopenedService = new PracticeService(reopened);
    const reopenedSnap = reopenedService.getOpeningRepertoireSnapshot();
    assert.equal(reopenedSnap.analysis.white.dismissedFindings?.length ?? 0, 0);
    assert.ok(
      reopenedSnap.analysis.white.workingTraps.some(
        (f) => f.fenKey === parentFenKey && f.playedUci === "f3e5" && f.keptAsWeapon
      ),
      "reopened store must reflect updated non-latest triage decision"
    );

    // 5. Mid-build async triage invalidation: changing triage AFTER activeTriageRevision is captured
    // (during tree building) must prevent the stale snapshot from being cached in RAM or persisted to SQLite!
    reopened.deleteOpeningRepertoireCache();
    reopenedService.setOpeningTriageDecision(
      { color: "w", fenKey: parentFenKey, moveUci: "f3e5", status: "active" },
      "2026-12-06T10:00:00.000Z"
    );
    const midBuildService = new PracticeService(reopened);
    let mutatedMidBuild = false;
    await midBuildService.getOpeningRepertoireSnapshotAsync(
      undefined,
      undefined,
      13,
      undefined,
      () => {
        if (!mutatedMidBuild) {
          mutatedMidBuild = true;
          midBuildService.setOpeningTriageDecision(
            { color: "w", fenKey: parentFenKey, moveUci: "f3e5", status: "dismissed" },
            "2026-12-06T10:01:00.000Z"
          );
        }
      }
    );
    assert.equal(mutatedMidBuild, true, "expected onProgress hook to fire during async build");
    assert.equal(
      midBuildService.peekInMemoryOpeningRepertoireSnapshot(),
      null,
      "stale async build interrupted by triage change must not populate RAM cache"
    );
    const cacheRowsAfterMidBuild = (
      reopened.db.prepare("SELECT COUNT(*) AS c FROM opening_repertoire_cache").get() as { c: number }
    ).c;
    assert.equal(
      cacheRowsAfterMidBuild,
      0,
      "stale async build interrupted by triage change must not persist to SQLite cache"
    );
    const freshSnap = midBuildService.getOpeningRepertoireSnapshot();
    assert.equal(
      freshSnap.analysis.white.dismissedFindings?.some(
        (f) => f.fenKey === parentFenKey && f.playedUci === "f3e5"
      ),
      true,
      "fresh snapshot after mid-build triage mutation must reflect dismissed status"
    );

    // 6. Astra P1 #2 + P2 #3:
    // (a) Clock rollback / future-dated Review schedule enrollment must NOT throw or roll back Keep/Dismiss!
    // (b) Move-level Keep/Dismiss must NOT unenroll a sibling `line` puzzle OR another move's `arrow_duel` at the same FEN;
    //     node-level Dismiss must NOT unenroll an `arrow_duel` puzzle at the same FEN!
    // Line puzzles store `initialFen` one ply BEFORE the decision position (setup move = `solutionMoves[0]`)
    const beforeNc6Chess = new Chess();
    beforeNc6Chess.move("e4");
    beforeNc6Chess.move("e5");
    beforeNc6Chess.move("Nf3");
    const beforeNc6Fen = beforeNc6Chess.fen();
    reopenedService.replaceGameUserPuzzles(
      "triage-leak-1",
      [
        {
          idSeed: "triage-line-sibling",
          ply: 4,
          moveNumber: 3,
          puzzleKind: "line",
          momentKind: "opponent_blunder_missed",
          userColor: "w",
          puzzleColor: "w",
          initialFen: beforeNc6Fen,
          solutionMoves: ["b8c6", "f1c4", "f8c5"],
          prevCp: 35,
          cp: 280,
          winChanceSwing: 25,
          themes: ["opening"],
          lengthTag: "short",
          phaseTag: "opening",
          caliberScore: 80
        },
        {
          idSeed: "triage-duel-other-move",
          ply: 4,
          moveNumber: 3,
          puzzleKind: "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: parentFullFen,
          solutionMoves: ["f1a6", "b7a6"],
          prevCp: 35,
          cp: -280,
          winChanceSwing: 28,
          themes: ["opening"],
          lengthTag: "oneMove",
          phaseTag: "opening",
          caliberScore: 81
        }
      ],
      { opponentName: "opp", playedAt: "2026-11-21T10:00:00.000Z", timeClass: "rapid" }
    );
    const allPuzzles = reopenedService.listUserPuzzles({ includeArchived: false });
    const nxe5Puzzle = allPuzzles.find(
      (p) => p.puzzleKind === "arrow_duel" && p.solutionMoves[0] === "f3e5"
    )!;
    const lineSiblingPuzzle = allPuzzles.find((p) => p.puzzleKind === "line")!;
    const otherDuelPuzzle = allPuzzles.find(
      (p) => p.puzzleKind === "arrow_duel" && p.solutionMoves[0] === "f1a6"
    )!;
    const nxe5Ctx = userPuzzleReviewContextFor(nxe5Puzzle);
    const lineCtx = userPuzzleReviewContextFor(lineSiblingPuzzle);
    const otherDuelCtx = userPuzzleReviewContextFor(otherDuelPuzzle);
    // Enroll all three with a FUTURE timestamp (simulating another device ahead by 1 day / local clock rollback!)
    const futureEnrollIso = "2026-12-20T12:00:00.000Z";
    reopenedService.enrollReview(nxe5Ctx, futureEnrollIso);
    reopenedService.enrollReview(lineCtx, futureEnrollIso);
    reopenedService.enrollReview(otherDuelCtx, futureEnrollIso);

    // Move-level Keep for f3e5 with an OLDER local clock -> must NOT throw, must unenroll ONLY nxe5Puzzle!
    const keepRollbackRes = reopenedService.setOpeningTriageDecision(
      { color: "w", fenKey: parentFenKey, moveUci: "f3e5", status: "keep_weapon" },
      "2026-12-01T00:00:00.000Z"
    );
    assert.equal(keepRollbackRes.decision.status, "keep_weapon");
    assert.deepEqual(keepRollbackRes.unenrolledPuzzleIds, [nxe5Puzzle.id]);
    assert.equal(reopenedService.getReviewQueueState(nxe5Ctx), undefined);
    assert.ok(
      reopenedService.getReviewQueueState(lineCtx),
      "move-level Keep must NOT unenroll an independently enrolled line puzzle at the same FEN"
    );
    assert.ok(
      reopenedService.getReviewQueueState(otherDuelCtx),
      "move-level Keep must NOT unenroll a sibling move's arrow_duel at the same FEN"
    );

    // Node-level Blind Spot Dismiss (moveUci = "") with an OLDER local clock -> must NOT throw, must unenroll ONLY lineSiblingPuzzle!
    const nodeDismissRes = reopenedService.setOpeningTriageDecision(
      { color: "w", fenKey: parentFenKey, status: "dismissed" },
      "2026-12-01T00:00:00.000Z"
    );
    assert.equal(nodeDismissRes.decision.status, "dismissed");
    assert.deepEqual(nodeDismissRes.unenrolledPuzzleIds, [lineSiblingPuzzle.id]);
    assert.equal(reopenedService.getReviewQueueState(lineCtx), undefined);
    assert.ok(
      reopenedService.getReviewQueueState(otherDuelCtx),
      "node-level Dismiss must NOT unenroll a move-level arrow_duel at the same FEN"
    );

    reopened.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("buildOpeningPuzzleFromFinding returns null for alreadyPlaysBestMove and dismissedFromQuadrant findings", () => {
  const chess = new Chess();
  chess.move("e4");
  const fullFen = chess.fen();
  const fenKey = normalizeRepertoireFenKey(fullFen);
  const baseFinding = {
    id: `blind:b:${fenKey}`,
    color: "b" as const,
    quadrant: "practical_blind_spot" as const,
    blindSpotKind: "positional" as const,
    fenKey,
    fullFen,
    ply: 1,
    canonicalLine: "1. e4",
    bestUci: "c7c5",
    bestSan: "c5",
    visits: 8,
    moveCount: 8,
    recentVisits: 8,
    recentMoveCount: 8,
    edgeWins: 1,
    edgeDraws: 1,
    edgeLosses: 6,
    effectiveWeight: 8,
    actualScorePct: 20,
    smoothedScorePct: 25,
    baselineScorePct: 50,
    scoreDeficitPct: 30,
    responseEntropy: 0.2,
    topMoveShare: 0.9,
    isAbandoned: false,
    isResolved: false,
    evalVerified: true,
    priorityScore: 10,
    foldedChildCount: 0,
    foldedChildLines: [] as readonly string[],
    sampleGameIds: [] as readonly string[]
  };
  const emptyTree = {
    color: "b" as const,
    startFenKey: fenKey,
    totalGames: 8,
    recentGames: 8,
    olderGames: 0,
    baselineScorePct: 50,
    weightedBaselineScorePct: 50,
    referenceTimestampMs: Date.parse("2026-12-01T10:00:00.000Z"),
    nodes: {}
  };
  assert.equal(
    buildOpeningPuzzleFromFinding({
      finding: { ...baseFinding, alreadyPlaysBestMove: true },
      tree: emptyTree,
      estimatedRating: 1400,
      nowIso: "2026-12-01T10:00:00.000Z"
    }),
    null
  );
  assert.equal(
    buildOpeningPuzzleFromFinding({
      finding: {
        ...baseFinding,
        blindSpotKind: "tactical",
        dismissedFromQuadrant: "practical_blind_spot"
      },
      tree: emptyTree,
      estimatedRating: 1400,
      nowIso: "2026-12-01T10:00:00.000Z"
    }),
    null
  );
});
