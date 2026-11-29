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
  PracticeService,
  SQLiteStore,
  type StoredOpeningNodeEval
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
});
