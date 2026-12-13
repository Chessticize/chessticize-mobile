import assert from "node:assert/strict";
import test from "node:test";
import {
  ARROW_DUEL_DEFENSIVE_VERIFY_MIN_REFUTE_RATING,
  ARROW_DUEL_ELO_GRID,
  DEFAULT_MAX_REVIEW_ABOVE_USER_RATING,
  DIFFICULTY_MAX_RATING,
  DIFFICULTY_MIN_RATING,
  SF_HEURISTIC_V2_MAX_REVIEW_ABOVE_USER_RATING,
  computeFilterRatingForDifficulty,
  estimateGamePuzzleDifficulty,
  evaluateTreeEnsemble,
  extractDifficultyStructuralFeatures,
  getDefaultDifficultyModels,
  isWithinReviewDifficultyBand,
  maxReviewDifficultyMarginForSource,
  solvePromptedArrowDuelRating,
  type HumanPolicyModel,
  type PuzzleExtractionEngine,
  type PuzzleExtractionEngineRequest
} from "../src/index.ts";

test("solvePromptedArrowDuelRating preserves Lichess scale when intuition is neutral (q=0.5)", () => {
  const qs = ARROW_DUEL_ELO_GRID.map(() => 0.5);
  for (const rating of [800, 1200, 1500, 1850, 2100, 2600]) {
    const ad = solvePromptedArrowDuelRating(rating, ARROW_DUEL_ELO_GRID, qs);
    assert.equal(ad, rating);
  }
});

test("solvePromptedArrowDuelRating drops obvious good moves to minRating and raises deceptive traps", () => {
  const highQs = ARROW_DUEL_ELO_GRID.map(() => 0.9);
  const trivial = solvePromptedArrowDuelRating(2150, ARROW_DUEL_ELO_GRID, highQs);
  assert.equal(trivial, DIFFICULTY_MIN_RATING);

  const zeroQs = ARROW_DUEL_ELO_GRID.map(() => 0.0);
  const trap = solvePromptedArrowDuelRating(1500, ARROW_DUEL_ELO_GRID, zeroQs);
  assert.ok(Math.abs(trap - 1691) <= 2, `Expected ~1691, got ${trap}`);
});

test("default pretrained v2 difficulty models are registered and evaluate cleanly across 400-3200", async () => {
  const { sfHeuristicModel, maia2SfModel } = getDefaultDifficultyModels();
  assert.ok(sfHeuristicModel && sfHeuristicModel.schemaVersion === 2);
  assert.ok((sfHeuristicModel.pointModel?.trees.length ?? 0) >= 100);
  assert.ok((sfHeuristicModel.isotonicCalibration?.length ?? 0) >= 10);
  assert.ok(maia2SfModel && maia2SfModel.schemaVersion === 2);
  assert.ok((maia2SfModel.pointModel?.trees.length ?? 0) >= 100);
  assert.ok((maia2SfModel.isotonicCalibration?.length ?? 0) >= 10);

  // Mate in 1 position should evaluate much easier than a deep quiet tactic
  const mate1Feats = extractDifficultyStructuralFeatures(
    "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
    ["g2g4", "d8h4"]
  );
  assert.equal(mate1Feats.std_m1_is_mate1, 1);
  assert.equal(mate1Feats.std_m1_is_check, 1);

  const easyEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      return [
        { multipv: 1, depth: req.depth ?? 20, move: "d8h4", pv: ["d8h4"], score: { kind: "mate", whiteMate: -1, sideToMoveMate: 1 } },
        { multipv: 2, depth: req.depth ?? 20, move: "b8c6", pv: ["b8c6"], score: { kind: "cp", whiteCentipawns: 0, sideToMoveCentipawns: 0 } }
      ];
    }
  };
  const easyEst = await estimateGamePuzzleDifficulty(
    {
      puzzleKind: "line",
      initialFen: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
      solutionMoves: ["g2g4", "d8h4"]
    },
    easyEngine
  );
  assert.ok(easyEst.rating <= 1100, `Expected easy mate-in-1 rating <= 1100, got ${easyEst.rating}`);

  // Deep quiet tactic only discovered at 128k nodes should evaluate much harder (2000+)
  const hardEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      const found = (req.nodes ?? 0) >= 128000;
      const bestMove = found ? "e8g8" : "d8e7";
      const bestCp = found ? -220 : 10;
      return [
        { multipv: 1, depth: req.depth ?? 16, move: bestMove, pv: [bestMove], score: { kind: "cp", whiteCentipawns: bestCp, sideToMoveCentipawns: -bestCp } },
        { multipv: 2, depth: req.depth ?? 16, move: "a7a6", pv: ["a7a6"], score: { kind: "cp", whiteCentipawns: 30, sideToMoveCentipawns: -30 } }
      ];
    }
  };
  const hardEst = await estimateGamePuzzleDifficulty(
    {
      puzzleKind: "line",
      initialFen: "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 w kq - 5 5",
      solutionMoves: ["d2d3", "e8g8", "c1g5", "h7h6", "g5h4", "d7d6"]
    },
    hardEngine
  );
  assert.ok(
    hardEst.rating >= easyEst.rating + 900,
    `Expected deep quiet tactic (${hardEst.rating}) to rate well above mate-in-1 (${easyEst.rating})`
  );
});

test("estimateGamePuzzleDifficulty pins cold-hash newGame + Threads=1 and upgrades from sf_heuristic_v2 to maia2_sf_v2", async () => {
  const requests: PuzzleExtractionEngineRequest[] = [];
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      requests.push(req);
      if (req.multiPv === 2) {
        return [
          { multipv: 1, depth: req.depth ?? 12, move: "d8h4", pv: ["d8h4"], score: { kind: "mate", whiteMate: -1, sideToMoveMate: 1 } },
          { multipv: 2, depth: req.depth ?? 12, move: "b8c6", pv: ["b8c6"], score: { kind: "cp", whiteCentipawns: 0, sideToMoveCentipawns: 0 } }
        ];
      }
      return [
        { multipv: 1, depth: req.depth ?? 4, move: "d8h4", pv: ["d8h4"], score: { kind: "mate", whiteMate: -1, sideToMoveMate: 1 } }
      ];
    }
  };

  const adPuzzle = {
    puzzleKind: "arrow_duel" as const,
    initialFen: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
    solutionMoves: ["g2g4", "d8h4"],
    arrowDuel: {
      bestMove: "e2e4",
      blunderMove: "g2g4",
      bestEvalWhite: 0,
      blunderEvalWhite: -10000,
      punishmentLine: ["d8h4"],
      decisionFen: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2"
    }
  };

  const fallback = await estimateGamePuzzleDifficulty(adPuzzle, stubEngine);
  assert.equal(fallback.ratingSource, "sf_heuristic_v2");
  assert.ok(fallback.rating >= DIFFICULTY_MIN_RATING && fallback.rating <= DIFFICULTY_MAX_RATING);
  assert.equal(fallback.arrowDuelRating, fallback.rating);
  assert.equal(requests[0]?.newGame, true, "First Stockfish probe must clear hash via newGame: true");
  assert.ok(
    requests.every((r) => r.threads === 1),
    "Every difficulty probe must request Threads=1 for deterministic parity"
  );
  assert.ok(
    requests.slice(1).every((r) => r.newGame !== true),
    "Subsequent probes for the same puzzle should reuse its cold-started hash"
  );

  const fakePolicy: HumanPolicyModel = {
    async scoreMoves(reqs) {
      return reqs.map((req) => {
        const byElo: Record<number, { probs: Record<string, number>; top1Prob: number; top2Prob: number; entropy: number }> = {};
        for (const elo of req.elos) {
          const probs: Record<string, number> = {};
          for (const m of req.moves) {
            probs[m] = 0.92;
          }
          byElo[elo] = { probs, top1Prob: 0.92, top2Prob: 0.04, entropy: 0.3 };
        }
        return { byElo };
      });
    }
  };

  const withPolicy = await estimateGamePuzzleDifficulty(adPuzzle, stubEngine, {
    humanPolicy: fakePolicy
  });
  assert.equal(withPolicy.ratingSource, "maia2_sf_v2");
  assert.equal(withPolicy.arrowDuelRating, withPolicy.rating);
  assert.ok(withPolicy.rating <= 1000, `Expected easy mate-in-1 refutation <= 1000, got ${withPolicy.rating}`);
});

test("estimateGamePuzzleDifficulty rates missed-win Arrow Duels on bestMove from decisionFen", async () => {
  const decisionFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
  const probedFens: string[] = [];
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      probedFens.push(req.fen);
      return [
        { multipv: 1, depth: req.depth ?? 10, move: "f3g5", pv: ["f3g5"], score: { kind: "cp", whiteCentipawns: 450, sideToMoveCentipawns: 450 } },
        { multipv: 2, depth: req.depth ?? 10, move: "d2d3", pv: ["d2d3"], score: { kind: "cp", whiteCentipawns: 20, sideToMoveCentipawns: 20 } }
      ];
    }
  };

  // Missed-win duel: bestMove is +450, blunderMove is still +60 (pure missed win -> only probes decisionFen)
  const missedWin = {
    puzzleKind: "arrow_duel" as const,
    initialFen: decisionFen,
    solutionMoves: ["d2d3", "f8c5"],
    arrowDuel: {
      bestMove: "f3g5",
      blunderMove: "d2d3",
      bestEvalWhite: 450,
      blunderEvalWhite: 60,
      punishmentLine: ["f8c5"],
      decisionFen
    }
  };

  await estimateGamePuzzleDifficulty(missedWin, stubEngine);
  assert.equal(
    probedFens[0],
    decisionFen,
    "Pure missed-win Arrow Duel must probe decisionFen (rating bestMove) rather than post-blunder FEN"
  );
  assert.ok(
    probedFens.every((fen) => fen === decisionFen || fen !== "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R b KQkq - 0 4"),
    "Pure missed-win Arrow Duel (blunder >= +50) should not waste probes on refutation"
  );
});

test("estimateGamePuzzleDifficulty takes min(R_refute, R_verify) on overlapping thrown-win Arrow Duels", async () => {
  // Real mattikus m36 pattern: Black has -564 (Rf8) vs +33 (Rxb1 allowing obvious Rxd8+ Bf8 Rxf8+).
  // Refutation Rxd8+ is easy (~1000) while quiet prophylaxis Rf8 looks subtle (~2400); min() keeps it easy!
  const decisionFen = "3r3k/p5bp/6p1/5n2/4R1K1/5P2/3R3P/1Nr5 b - - 0 36";
  const probedFens = new Set<string>();
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      probedFens.add(req.fen);
      if (req.fen === decisionFen) {
        // Subtle bestMove Rf8 only discovered at 128k nodes
        const found = (req.nodes ?? 0) >= 128000;
        const m = found ? "d8f8" : "h7h5";
        return [
          { multipv: 1, depth: req.depth ?? 16, move: m, pv: [m], score: { kind: "cp", whiteCentipawns: -564, sideToMoveCentipawns: 564 } },
          { multipv: 2, depth: req.depth ?? 16, move: "g7f6", pv: ["g7f6"], score: { kind: "cp", whiteCentipawns: -500, sideToMoveCentipawns: 500 } }
        ];
      }
      // Obvious back-rank refutation Rxd8+ found at depth 1!
      return [
        { multipv: 1, depth: req.depth ?? 18, move: "d2d8", pv: ["d2d8", "g7f8", "d8f8"], score: { kind: "cp", whiteCentipawns: 500, sideToMoveCentipawns: 500 } },
        { multipv: 2, depth: req.depth ?? 18, move: "b1a3", pv: ["b1a3"], score: { kind: "cp", whiteCentipawns: -200, sideToMoveCentipawns: -200 } }
      ];
    }
  };

  const dualDuel = {
    puzzleKind: "arrow_duel" as const,
    initialFen: decisionFen,
    solutionMoves: ["c1b1", "d2d8", "g7f8", "d8f8"],
    arrowDuel: {
      bestMove: "d8f8",
      blunderMove: "c1b1",
      bestEvalWhite: -564,
      blunderEvalWhite: 33,
      punishmentLine: ["d2d8", "g7f8", "d8f8"],
      decisionFen
    }
  };

  const dualEst = await estimateGamePuzzleDifficulty(dualDuel, stubEngine);
  const verifyOnlyEst = await estimateGamePuzzleDifficulty(
    { puzzleKind: "line", initialFen: decisionFen, solutionMoves: ["", "d8f8"] },
    stubEngine
  );
  assert.ok(probedFens.has(decisionFen), "Expected verify route on decisionFen");
  assert.ok(probedFens.size >= 2, "Expected both refute and verify routes to be probed");
  assert.ok(
    dualEst.rating < verifyOnlyEst.rating - 400,
    `Expected min(R_refute, R_verify) (${dualEst.rating}) to beat subtle verify-only (${verifyOnlyEst.rating}) by >400 Elo`
  );
});

test("estimateGamePuzzleDifficulty still rates R_refute on big-advantage tactical blunders that stay >= +50 (Magus_Insanus m26)", async () => {
  // Real Magus_Insanus m26: Black is +867 and walks into 27.Rb8+ Kd7 28.Rxg8 (-784 cp, loses a full Rook),
  // yet still remains +83 (>= +50). Because punishmentLine wins a clean Rook (+5), R_refute MUST run so
  // the obvious 1-move skewer is not masked by rating the quiet king move 26...Kc8 as a ~2100 puzzle.
  const decisionFen = "3k2r1/pR6/2p1p3/2b1n2p/3pP3/3P4/PPP4P/7K b - - 2 26";
  const probedFens = new Set<string>();
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      probedFens.add(req.fen);
      if (req.fen === decisionFen) {
        // Many Black moves win, so 26...Kc8 looks subtle with a tiny MultiPV gap
        const found = (req.nodes ?? 0) >= 128000;
        const m = found ? "d8c8" : "g8g7";
        return [
          { multipv: 1, depth: req.depth ?? 16, move: m, pv: [m], score: { kind: "cp", whiteCentipawns: -867, sideToMoveCentipawns: 867 } },
          { multipv: 2, depth: req.depth ?? 16, move: "g8f8", pv: ["g8f8"], score: { kind: "cp", whiteCentipawns: -820, sideToMoveCentipawns: 820 } }
        ];
      }
      // Post-26...Nf3: obvious 1-move skewer 27.Rb8+ found immediately at depth 1 with huge gap
      return [
        { multipv: 1, depth: req.depth ?? 16, move: "b7b8", pv: ["b7b8", "d8d7", "b8g8"], score: { kind: "cp", whiteCentipawns: -83, sideToMoveCentipawns: -83 } },
        { multipv: 2, depth: req.depth ?? 16, move: "h2h3", pv: ["h2h3"], score: { kind: "cp", whiteCentipawns: -1500, sideToMoveCentipawns: -1500 } }
      ];
    }
  };

  const skewerDuel = {
    puzzleKind: "arrow_duel" as const,
    initialFen: decisionFen,
    solutionMoves: ["e5f3", "b7b8", "d8d7", "b8g8"],
    arrowDuel: {
      bestMove: "d8c8",
      blunderMove: "e5f3",
      bestEvalWhite: -867,
      blunderEvalWhite: -83,
      punishmentLine: ["b7b8", "d8d7", "b8g8"],
      decisionFen
    }
  };

  const duelEst = await estimateGamePuzzleDifficulty(skewerDuel, stubEngine);
  const verifyOnlyEst = await estimateGamePuzzleDifficulty(
    { puzzleKind: "line", initialFen: decisionFen, solutionMoves: ["", "d8c8"] },
    stubEngine
  );
  assert.ok(probedFens.has(decisionFen), "Expected verify route on decisionFen");
  assert.ok(probedFens.size >= 2, "Expected R_refute post-blunder FEN to be probed despite blunderEvalMover=+83 >= +50");
  assert.ok(
    duelEst.rating < verifyOnlyEst.rating - 400,
    `Expected R_refute skewer rating (${duelEst.rating}) to be much lower than verify-only quiet king move (${verifyOnlyEst.rating})`
  );
});

test("estimateGamePuzzleDifficulty does not probe R_refute when blunder >= +50 is only an equal-material trade", async () => {
  // White has +500 with a tactic, instead trades knights (Nxc6 bxc6 -> 0 net material gain for Black) leaving +80.
  const decisionFen = "r1bqkb1r/pppp1ppp/2n2n2/4N3/2B1P3/8/PPPP1PPP/RNBQK2R w KQkq - 0 5";
  const probedFens = new Set<string>();
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      probedFens.add(req.fen);
      return [
        { multipv: 1, depth: req.depth ?? 12, move: "c4f7", pv: ["c4f7"], score: { kind: "cp", whiteCentipawns: 500, sideToMoveCentipawns: 500 } },
        { multipv: 2, depth: req.depth ?? 12, move: "e5c6", pv: ["e5c6"], score: { kind: "cp", whiteCentipawns: 80, sideToMoveCentipawns: 80 } }
      ];
    }
  };

  await estimateGamePuzzleDifficulty(
    {
      puzzleKind: "arrow_duel",
      initialFen: decisionFen,
      solutionMoves: ["e5c6", "d7c6"],
      arrowDuel: {
        bestMove: "c4f7",
        blunderMove: "e5c6",
        bestEvalWhite: 500,
        blunderEvalWhite: 80,
        punishmentLine: ["d7c6"],
        decisionFen
      }
    },
    stubEngine
  );

  assert.ok(probedFens.has(decisionFen), "Expected decisionFen to be probed");
  assert.ok(
    ![...probedFens].some((fen) => fen.includes("2N2n2")),
    "Equal-material recapture (0 net material gain) with blunder >= +50 must not probe R_refute"
  );
});

test("isWithinReviewDifficultyBand uses calibrated v2 filterRating (<= benchmark + 300), keeps equality, and keeps pred>ceiling when filterRating<=ceiling", () => {
  assert.equal(DEFAULT_MAX_REVIEW_ABOVE_USER_RATING, 300);
  assert.equal(SF_HEURISTIC_V2_MAX_REVIEW_ABOVE_USER_RATING, 400);
  assert.equal(maxReviewDifficultyMarginForSource("maia2_sf_v2"), 300);
  assert.equal(maxReviewDifficultyMarginForSource("sf_heuristic_v2"), 300);
  assert.equal(maxReviewDifficultyMarginForSource("maia2_sf_v1"), 300);

  // Legacy / uncalibrated sources use direct rating <= userRating + 300
  assert.equal(isWithinReviewDifficultyBand(1450, 1400), true);
  assert.equal(isWithinReviewDifficultyBand(1700, 1400), true);
  assert.equal(isWithinReviewDifficultyBand(1701, 1400), false);
  assert.equal(isWithinReviewDifficultyBand(1700, 1400, undefined, "maia2_sf_v1"), true);
  assert.equal(isWithinReviewDifficultyBand(1701, 1400, undefined, "maia2_sf_v1"), false);
  assert.equal(isWithinReviewDifficultyBand(2000, undefined), true);

  // Golden case #1: pred exceeds ceiling (1900 > 1800 for a 1500 user), yet calibrated
  // maia2_sf_v2 filterRating (1448) keeps the learnable puzzle.
  assert.equal(computeFilterRatingForDifficulty(1900, "maia2_sf_v2"), 1448);
  assert.equal(isWithinReviewDifficultyBand(1900, 1500, undefined, "maia2_sf_v2"), true);

  // Golden case #2: exact equality at ceiling keeps the puzzle; +1 drops it.
  // For maia2_sf_v2, knot [2120, 1800] maps pred=2120 -> filterRating=1800 === 1500 + 300.
  assert.equal(computeFilterRatingForDifficulty(2120, "maia2_sf_v2"), 1800);
  assert.equal(isWithinReviewDifficultyBand(2120, 1500, undefined, "maia2_sf_v2"), true);
  assert.ok(computeFilterRatingForDifficulty(2121, "maia2_sf_v2") > 1800);
  assert.equal(isWithinReviewDifficultyBand(2121, 1500, undefined, "maia2_sf_v2"), false);

  // Golden case #3: sf_heuristic_v2 exact equality at ceiling 1800 (knot [2206, 1800])
  assert.equal(computeFilterRatingForDifficulty(2206, "sf_heuristic_v2"), 1800);
  assert.equal(isWithinReviewDifficultyBand(2206, 1500, undefined, "sf_heuristic_v2"), true);
  assert.ok(computeFilterRatingForDifficulty(2207, "sf_heuristic_v2") > 1800);
  assert.equal(isWithinReviewDifficultyBand(2207, 1500, undefined, "sf_heuristic_v2"), false);

  // Monotonicity & conservative bound (filterRating <= pred) across full 400..3200 range
  for (const source of ["maia2_sf_v2", "sf_heuristic_v2"] as const) {
    let prev = 0;
    for (let r = 400; r <= 3200; r += 50) {
      const f = computeFilterRatingForDifficulty(r, source);
      assert.ok(f >= prev, `${source} filterRating must be monotone non-decreasing at ${r}: ${f} < ${prev}`);
      assert.ok(f <= r, `${source} filterRating (${f}) must never exceed display pred (${r})`);
      prev = f;
    }
  }
});

test("estimateGamePuzzleDifficulty checks R_verify on high-R_refute defensive blunders (>= 1600) so obvious best moves are not masked (Issue #876)", async () => {
  assert.equal(ARROW_DUEL_DEFENSIVE_VERIFY_MIN_REFUTE_RATING, 1600);

  // Modeled on beginner-improver-120 game:098 ply=20: Black has +84 with obvious fianchetto 10...Bg7
  // vs -172 with 10...e6. Because blunderEvalMover=-172 <= -150 and bestEvalMover=+84 < 150,
  // it is a pure defensive blunder whose deep refutation rates >2000 while Bg7 is easy.
  const decisionFen = "r2qkb1r/pp2pp1p/2b3p1/2pnP3/8/3P1N2/PPPB2PP/RN1Q1RK1 b kq - 2 10";
  const probedFens = new Set<string>();
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      probedFens.add(req.fen);
      if (req.fen === decisionFen) {
        // Obvious best move f8g7 found immediately at depth 1 with huge gap
        return [
          { multipv: 1, depth: req.depth ?? 16, move: "f8g7", pv: ["f8g7"], score: { kind: "cp", whiteCentipawns: -84, sideToMoveCentipawns: 84 } },
          { multipv: 2, depth: req.depth ?? 16, move: "e7e6", pv: ["e7e6"], score: { kind: "cp", whiteCentipawns: 172, sideToMoveCentipawns: -172 } }
        ];
      }
      // Subtle post-e6 refutation only discovered at 128k nodes -> R_refute >= 2000
      const found = (req.nodes ?? 0) >= 128000;
      const m = found ? "b1c3" : "b2b3";
      return [
        { multipv: 1, depth: req.depth ?? 16, move: m, pv: [m], score: { kind: "cp", whiteCentipawns: 172, sideToMoveCentipawns: 172 } },
        { multipv: 2, depth: req.depth ?? 16, move: "a2a3", pv: ["a2a3"], score: { kind: "cp", whiteCentipawns: 150, sideToMoveCentipawns: 150 } }
      ];
    }
  };

  const fakePolicy: HumanPolicyModel = {
    async scoreMoves(reqs) {
      return reqs.map((req) => {
        const byElo: Record<number, { probs: Record<string, number>; top1Prob: number; top2Prob: number; entropy: number }> = {};
        for (const elo of req.elos) {
          const isDecision = req.fen === decisionFen;
          const probs: Record<string, number> = {};
          for (const m of req.moves) {
            probs[m] = isDecision ? 0.94 : 0.04;
          }
          byElo[elo] = {
            probs,
            top1Prob: isDecision ? 0.94 : 0.35,
            top2Prob: isDecision ? 0.03 : 0.25,
            entropy: isDecision ? 0.25 : 1.9
          };
        }
        return { byElo };
      });
    }
  };

  const defensiveDuel = {
    puzzleKind: "arrow_duel" as const,
    initialFen: decisionFen,
    solutionMoves: ["e7e6", "b1c3", "d5c3", "d2c3"],
    arrowDuel: {
      bestMove: "f8g7",
      blunderMove: "e7e6",
      bestEvalWhite: -84,
      blunderEvalWhite: 172,
      punishmentLine: ["b1c3", "d5c3", "d2c3"],
      decisionFen
    }
  };

  const refuteOnlyEst = await estimateGamePuzzleDifficulty(
    {
      puzzleKind: "line",
      initialFen: decisionFen,
      solutionMoves: ["e7e6", "b1c3", "d5c3", "d2c3"]
    },
    stubEngine,
    { humanPolicy: fakePolicy }
  );
  assert.ok(
    refuteOnlyEst.rating >= ARROW_DUEL_DEFENSIVE_VERIFY_MIN_REFUTE_RATING,
    `Expected subtle R_refute >= 1600, got ${refuteOnlyEst.rating}`
  );

  probedFens.clear();
  const duelEst = await estimateGamePuzzleDifficulty(defensiveDuel, stubEngine, {
    humanPolicy: fakePolicy
  });
  assert.ok(
    probedFens.has(decisionFen),
    "High-R_refute (>= 1600) defensive blunder must probe decisionFen for R_verify"
  );
  assert.ok(probedFens.size >= 2, "Expected both post-blunder R_refute and decisionFen R_verify probes");
  assert.equal(duelEst.arrowDuelRating, duelEst.rating);
  assert.equal(duelEst.standardRating, duelEst.rating);
  assert.ok(
    duelEst.rating < refuteOnlyEst.rating - 300,
    `Expected min(R_refute, R_verify) (${duelEst.rating}) to recover well below subtle R_refute (${refuteOnlyEst.rating})`
  );
  assert.equal(
    isWithinReviewDifficultyBand(duelEst.rating, 1469, undefined, duelEst.ratingSource),
    true,
    `Expected recovered duel (${duelEst.rating}) to fit within 1469 player's +300 review band`
  );
});

test("estimateGamePuzzleDifficulty keeps low-R_refute (< 1600) defensive blunders single-pass without probing R_verify (Issue #876)", async () => {
  const decisionFen = "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2";
  const probedFens = new Set<string>();
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      probedFens.add(req.fen);
      return [
        { multipv: 1, depth: req.depth ?? 16, move: "d8h4", pv: ["d8h4"], score: { kind: "mate", whiteMate: -1, sideToMoveMate: 1 } },
        { multipv: 2, depth: req.depth ?? 16, move: "b8c6", pv: ["b8c6"], score: { kind: "cp", whiteCentipawns: 0, sideToMoveCentipawns: 0 } }
      ];
    }
  };

  const est = await estimateGamePuzzleDifficulty(
    {
      puzzleKind: "arrow_duel",
      initialFen: decisionFen,
      solutionMoves: ["g2g4", "d8h4"],
      arrowDuel: {
        bestMove: "e2e4",
        blunderMove: "g2g4",
        bestEvalWhite: 0,
        blunderEvalWhite: -10000,
        punishmentLine: ["d8h4"],
        decisionFen
      }
    },
    stubEngine
  );

  assert.ok(
    est.rating < ARROW_DUEL_DEFENSIVE_VERIFY_MIN_REFUTE_RATING,
    `Expected mate-in-1 defensive blunder < 1600, got ${est.rating}`
  );
  assert.equal(
    probedFens.has(decisionFen),
    false,
    "Low-R_refute (< 1600) defensive blunder must not waste extra probes on decisionFen"
  );
});

test("estimateGamePuzzleDifficulty defensive R_verify gate is inclusive at exactly 1600 and skips 1599 (Issue #876)", async () => {
  const decisionFen = "r2qkb1r/pp2pp1p/2b3p1/2pnP3/8/3P1N2/PPPB2PP/RN1Q1RK1 b kq - 2 10";
  const defensiveDuel = {
    puzzleKind: "arrow_duel" as const,
    initialFen: decisionFen,
    solutionMoves: ["e7e6", "b1c3", "d5c3", "d2c3"],
    arrowDuel: {
      bestMove: "f8g7",
      blunderMove: "e7e6",
      bestEvalWhite: -84,
      blunderEvalWhite: 172,
      punishmentLine: ["b1c3", "d5c3", "d2c3"],
      decisionFen
    }
  };

  // Single-split deterministic model on `std_m1_move_dist`:
  // f8g7 (R_verify) has Chebyshev distance 1 (<= 1.5 -> left -> verifyRating),
  // b1c3 (R_refute) has Chebyshev distance 2 (> 1.5 -> right -> refuteRating).
  const makeRouteModel = (refuteRating: number, verifyRating: number) => ({
    schemaVersion: 2,
    modelId: "test-boundary-v2",
    featureNames: ["std_m1_move_dist"],
    minRating: DIFFICULTY_MIN_RATING,
    maxRating: DIFFICULTY_MAX_RATING,
    pointModel: {
      learningRate: 1,
      initValue: 0,
      trees: [
        {
          f: [0, -2, -2],
          t: [1.5, 0, 0],
          l: [1, -1, -1],
          r: [2, -1, -1],
          v: [0, verifyRating, refuteRating]
        }
      ]
    }
  });

  const probedFens = new Set<string>();
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      probedFens.add(req.fen);
      return [
        { multipv: 1, depth: req.depth ?? 8, move: "f8g7", pv: ["f8g7"], score: { kind: "cp", whiteCentipawns: -84, sideToMoveCentipawns: 84 } },
        { multipv: 2, depth: req.depth ?? 8, move: "e7e6", pv: ["e7e6"], score: { kind: "cp", whiteCentipawns: 172, sideToMoveCentipawns: -172 } }
      ];
    }
  };

  // Exactly 1599 -> single-pass, must NOT probe decisionFen
  probedFens.clear();
  const at1599 = await estimateGamePuzzleDifficulty(defensiveDuel, stubEngine, {
    sfHeuristicModel: makeRouteModel(1599, 1100)
  });
  assert.equal(probedFens.has(decisionFen), false, "R_refute === 1599 must stay single-pass");
  assert.equal(at1599.rating, 1599);
  assert.equal(at1599.ratingSource, "sf_heuristic_v2");

  // Exactly 1600 -> inclusive gate triggers R_verify and returns min(1600, 1100) = 1100 (also covers SF-only high-refute)
  probedFens.clear();
  const at1600 = await estimateGamePuzzleDifficulty(defensiveDuel, stubEngine, {
    sfHeuristicModel: makeRouteModel(1600, 1100)
  });
  assert.equal(probedFens.has(decisionFen), true, "R_refute === 1600 must trigger R_verify");
  assert.equal(at1600.rating, 1100);
  assert.equal(at1600.standardRating, 1100);
  assert.equal(at1600.arrowDuelRating, 1100);
  assert.equal(at1600.ratingSource, "sf_heuristic_v2");
});

test("estimateGamePuzzleDifficulty preserves winning route ratingSource on mixed-source Arrow Duel fallback (Issue #876)", async () => {
  const decisionFen = "r2qkb1r/pp2pp1p/2b3p1/2pnP3/8/3P1N2/PPPB2PP/RN1Q1RK1 b kq - 2 10";
  const defensiveDuel = {
    puzzleKind: "arrow_duel" as const,
    initialFen: decisionFen,
    solutionMoves: ["e7e6", "b1c3", "d5c3", "d2c3"],
    arrowDuel: {
      bestMove: "f8g7",
      blunderMove: "e7e6",
      bestEvalWhite: -84,
      blunderEvalWhite: 172,
      punishmentLine: ["b1c3", "d5c3", "d2c3"],
      decisionFen
    }
  };

  const makeRouteModel = (refuteRating: number, verifyRating: number) => ({
    schemaVersion: 2,
    modelId: "test-mixed-source-v2",
    featureNames: ["std_m1_move_dist"],
    minRating: DIFFICULTY_MIN_RATING,
    maxRating: DIFFICULTY_MAX_RATING,
    pointModel: {
      learningRate: 1,
      initValue: 0,
      trees: [
        {
          f: [0, -2, -2],
          t: [1.5, 0, 0],
          l: [1, -1, -1],
          r: [2, -1, -1],
          v: [0, verifyRating, refuteRating]
        }
      ]
    }
  });

  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      return [
        { multipv: 1, depth: req.depth ?? 8, move: "f8g7", pv: ["f8g7"], score: { kind: "cp", whiteCentipawns: -84, sideToMoveCentipawns: 84 } },
        { multipv: 2, depth: req.depth ?? 8, move: "e7e6", pv: ["e7e6"], score: { kind: "cp", whiteCentipawns: 172, sideToMoveCentipawns: -172 } }
      ];
    }
  };

  // Human policy succeeds on post-blunder R_refute (maia2_sf_v2 -> 1900) and fails on decisionFen R_verify
  // so R_verify falls back to sf_heuristic_v2 (1350). The winning R_verify route must report sf_heuristic_v2.
  const flakyPolicy: HumanPolicyModel = {
    async scoreMoves(reqs) {
      if (reqs.some((r) => r.fen === decisionFen)) {
        throw new Error("Simulated Maia-2 failure on verify route");
      }
      return reqs.map((req) => ({
        byElo: Object.fromEntries(
          req.elos.map((elo) => [
            elo,
            {
              probs: Object.fromEntries(req.moves.map((m) => [m, 0.2])),
              top1Prob: 0.4,
              top2Prob: 0.2,
              entropy: 1.5
            }
          ])
        )
      }));
    }
  };

  const est = await estimateGamePuzzleDifficulty(defensiveDuel, stubEngine, {
    humanPolicy: flakyPolicy,
    maia2SfModel: makeRouteModel(1900, 1850),
    sfHeuristicModel: makeRouteModel(2100, 1350)
  });

  assert.equal(est.rating, 1350);
  assert.equal(est.ratingSource, "sf_heuristic_v2");
  assert.equal(est.standardRating, 1350);
  assert.equal(est.arrowDuelRating, 1350);
});
