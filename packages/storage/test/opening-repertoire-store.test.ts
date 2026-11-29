import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  applyMaiaGameMove,
  createMaiaGameState,
  createRepertoireCpScore,
  DEFAULT_MAIA_SETUP_PREFERENCES,
  normalizeRepertoireFenKey,
  type ImportedGameDraft
} from "../../core/src/index.ts";
import {
  MemoryStore,
  openingPuzzleIdFor,
  PracticeService,
  SQLiteStore,
  userPuzzleReviewContextFor,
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
      solutionMoves: ["c7c5", "e7e5"],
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
