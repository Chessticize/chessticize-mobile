import assert from "node:assert/strict";
import test from "node:test";
import { Chess } from "chess.js";
import type { AnalysisScore, EngineAnalysisLine } from "../src/engine-analysis.ts";
import {
  ALREADY_WINNING_CP,
  ARROW_DUEL_MIN_BEST_CP,
  checkIfUserFoundLine,
  cpScore,
  extractGamePuzzles,
  fenPositionKey,
  isAutoReviewCaliberEligible,
  isValidAttack,
  mateScore,
  trimPunishmentLineToTacticalPayoff,
  verifyArrowDuelPair,
  winChances,
  type ExtractedGamePuzzle,
  type GamePlyEvalInput,
  type PuzzleExtractionEngine,
  type PuzzleExtractionEngineRequest
} from "../src/game-puzzles/index.ts";

function whiteCp(whiteCentipawns: number, fen: string): AnalysisScore {
  const turn = fen.split(/\s+/)[1] === "b" ? "b" : "w";
  return {
    kind: "cp",
    whiteCentipawns,
    sideToMoveCentipawns: turn === "w" ? whiteCentipawns : -whiteCentipawns
  };
}

function whiteMate(whiteMateValue: number, fen: string): AnalysisScore {
  const turn = fen.split(/\s+/)[1] === "b" ? "b" : "w";
  return {
    kind: "mate",
    whiteMate: whiteMateValue,
    sideToMoveMate: turn === "w" ? whiteMateValue : -whiteMateValue
  };
}

function line(
  fen: string,
  move: string,
  score: AnalysisScore,
  options: { multipv?: number; depth?: number; pv?: string[] } = {}
): EngineAnalysisLine {
  return {
    move,
    pv: options.pv ?? [move],
    multipv: options.multipv ?? 1,
    depth: options.depth ?? 18,
    score
  };
}

function buildPliesFromStart(
  startFen: string,
  moves: Array<{
    uci: string;
    evalAfter?: AnalysisScore;
    clockRemainingSec?: number;
    comment?: string;
  }>,
  startingPly = 1
): GamePlyEvalInput[] {
  const board = new Chess(startFen);
  const plies: GamePlyEvalInput[] = [];
  for (let i = 0; i < moves.length; i += 1) {
    const spec = moves[i]!;
    const fenBefore = board.fen();
    const played = board.move({
      from: spec.uci.slice(0, 2),
      to: spec.uci.slice(2, 4),
      ...(spec.uci.length === 5 ? { promotion: spec.uci.slice(4, 5) } : {})
    });
    assert.ok(played, `Expected legal move ${spec.uci} on ${fenBefore}`);
    const fenAfter = board.fen();
    plies.push({
      ply: startingPly + i,
      uci: spec.uci,
      san: played.san,
      fenBefore,
      fenAfter,
      ...(spec.evalAfter !== undefined ? { evalAfter: spec.evalAfter } : {}),
      ...(spec.clockRemainingSec !== undefined ? { clockRemainingSec: spec.clockRemainingSec } : {}),
      ...(spec.comment !== undefined ? { comment: spec.comment } : {})
    });
  }
  return plies;
}

function createScriptedEngine(
  handler: (req: PuzzleExtractionEngineRequest) => EngineAnalysisLine[]
): PuzzleExtractionEngine {
  return {
    async analyze(req: PuzzleExtractionEngineRequest): Promise<EngineAnalysisLine[]> {
      return handler(req);
    }
  };
}

test("winChances uses the lila#11148 sigmoid curve and isValidAttack enforces uniqueness", () => {
  assert.equal(winChances(cpScore(0)), 0);
  assert.ok(Math.abs(winChances(cpScore(300)) - (2 / (1 + Math.exp(-0.00368208 * 300)) - 1)) < 1e-12);
  assert.equal(winChances(mateScore(1)), 1);
  assert.equal(winChances(mateScore(-2)), -1);

  assert.equal(isValidAttack({ move: "e2e4", score: cpScore(100) }, undefined), true);
  assert.equal(isValidAttack({ move: "d1h5", score: mateScore(1) }, { move: "d1f3", score: mateScore(2) }), true);
  assert.equal(isValidAttack({ move: "e4e5", score: cpScore(450) }, { move: "a2a3", score: cpScore(20) }), true);
  // Two winning moves -> not a unique attack (falls through to Arrow Duel / blunder branch)
  assert.equal(isValidAttack({ move: "e4e5", score: cpScore(450) }, { move: "d4d5", score: cpScore(400) }), false);
});

test("verifyArrowDuelPair enforces FEN/turn/caliber gates and captures punishmentLine", async () => {
  // White to move; e2e4 is best (+20), f2f3 is blunder (-420) with refutation d8h4+ g2g3 h4e4
  const startFen = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
  const engine = createScriptedEngine((req) => {
    if (req.searchMoves?.[0] === "f2f3") {
      return [
        line(req.fen, "f2f3", whiteCp(-420, req.fen), {
          pv: ["f2f3", "d8h4", "g2g3", "h4e7"]
        })
      ];
    }
    if (req.searchMoves?.[0] === "g1f3") {
      return [line(req.fen, "g1f3", whiteCp(20, req.fen), { pv: ["g1f3", "b8c6"] })];
    }
    if (req.searchMoves?.[0] === "a2a3") {
      return [line(req.fen, "a2a3", whiteCp(-100, req.fen), { pv: ["a2a3", "g8f6"] })];
    }
    return [line(req.fen, "g1f3", whiteCp(20, req.fen), { pv: ["g1f3", "b8c6"] })];
  });

  // Valid Arrow Duel pair captures White-POV evals & legal punishmentLine
  const valid = await verifyArrowDuelPair({
    engine,
    decisionFen: startFen,
    blunderMove: "f2f3",
    expectedUserColor: "w"
  });
  assert.ok(valid);
  assert.equal(valid.bestMove, "g1f3");
  assert.equal(valid.blunderMove, "f2f3");
  assert.equal(valid.bestEvalWhite, 20);
  assert.equal(valid.blunderEvalWhite, -420);
  assert.equal(valid.decisionFen, startFen);
  assert.deepEqual(valid.punishmentLine, ["d8h4", "g2g3", "h4e7"]);

  // Wrong turn rejected
  assert.equal(
    await verifyArrowDuelPair({ engine, decisionFen: startFen, blunderMove: "f2f3", expectedUserColor: "b" }),
    null
  );

  // Same move rejected
  assert.equal(
    await verifyArrowDuelPair({ engine, decisionFen: startFen, blunderMove: "g1f3", expectedUserColor: "w" }),
    null
  );

  // Small swing (< 200 cp / < 0.35 win chance) rejected
  assert.equal(
    await verifyArrowDuelPair({ engine, decisionFen: startFen, blunderMove: "a2a3", expectedUserColor: "w" }),
    null
  );

  // Illegal move rejected
  assert.equal(
    await verifyArrowDuelPair({ engine, decisionFen: startFen, blunderMove: "e1e5", expectedUserColor: "w" }),
    null
  );

  // Already-lost best move (< -75 cp for mover) rejected
  const lostEngine = createScriptedEngine((req) => {
    if (req.searchMoves?.[0] === "f2f3") {
      return [line(req.fen, "f2f3", whiteCp(-800, req.fen), { pv: ["f2f3", "d8h4"] })];
    }
    return [line(req.fen, "g1f3", whiteCp(ARROW_DUEL_MIN_BEST_CP - 25, req.fen), { pv: ["g1f3"] })];
  });
  assert.equal(
    await verifyArrowDuelPair({ engine: lostEngine, decisionFen: startFen, blunderMove: "f2f3", expectedUserColor: "w" }),
    null
  );

  // Black-to-move POV check: bestEvalWhite and blunderEvalWhite remain White-POV
  const blackFen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  const blackEngine = createScriptedEngine((req) => {
    if (req.searchMoves?.[0] === "f7f5") {
      return [line(req.fen, "f7f5", whiteCp(380, req.fen), { pv: ["f7f5", "e4f5", "g8f6"] })];
    }
    return [line(req.fen, "e7e5", whiteCp(20, req.fen), { pv: ["e7e5", "g1f3"] })];
  });
  const blackPair = await verifyArrowDuelPair({
    engine: blackEngine,
    decisionFen: blackFen,
    blunderMove: "f7f5",
    expectedUserColor: "b"
  });
  assert.ok(blackPair);
  assert.equal(blackPair.bestEvalWhite, 20);
  assert.equal(blackPair.blunderEvalWhite, 380);
  assert.deepEqual(blackPair.punishmentLine, ["e4f5", "g8f6"]);

  // Single-ply searchMoves PV triggers fallback query on fenAfterBlunder to capture opponent reply.
  const singlePlyPvEngine = createScriptedEngine((req) => {
    if (req.searchMoves?.[0] === "f2f3") {
      return [line(req.fen, "f2f3", whiteCp(-420, req.fen), { pv: ["f2f3"] })];
    }
    if (req.fen === startFen) {
      return [line(req.fen, "g1f3", whiteCp(20, req.fen), { pv: ["g1f3"] })];
    }
    return [line(req.fen, "d8h4", whiteCp(-420, req.fen), { pv: ["d8h4", "g2g3"] })];
  });
  const recovered = await verifyArrowDuelPair({
    engine: singlePlyPvEngine,
    decisionFen: startFen,
    blunderMove: "f2f3",
    expectedUserColor: "w"
  });
  assert.ok(recovered);
  assert.deepEqual(recovered.punishmentLine, ["d8h4", "g2g3"]);
});

test("all 8 moment kinds route properly (own_*_escaped included, opponent_*_caught only in highlights)", async () => {
  // Position where Black hangs a rook on e5 to White's knight/queen, or White blunders on parentFen.
  // Start: 1. e4 e5 2. Nf3 Nc6 — let's use a clean open position with plenty of legal moves.
  const baseFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";

  // Helper to run a 2-ply snippet: [mistakePly, responsePly]
  async function runScenario(params: {
    userColor: "w" | "b";
    mistakeMove: string;
    responseMove: string;
    multiSolution: boolean;
    foundInGame: boolean;
  }) {
    const startBoard = new Chess(baseFen);
    // If mistake is by Black, advance 1 quiet White move first (d2d3)
    const preMoves: Array<{ uci: string; evalAfter: AnalysisScore }> = [];
    if (params.userColor === "w" && params.mistakeMove === "f6g4") {
      // Opponent (Black) blunders
      startBoard.move("d3");
    }
    const fenBeforeMistake = startBoard.fen();
    const moverColor = startBoard.turn();
    const winnerColor = moverColor === "w" ? "b" : "w";

    // Eval after mistake strongly favors `winnerColor`
    const winnerSwingWhiteCp = winnerColor === "w" ? 450 : -450;
    const responseWhiteCp = params.foundInGame ? winnerSwingWhiteCp : 0;

    const plies = buildPliesFromStart(
      fenBeforeMistake,
      [
        { uci: params.mistakeMove, evalAfter: whiteCp(winnerSwingWhiteCp, fenBeforeMistake) },
        { uci: params.responseMove, evalAfter: whiteCp(responseWhiteCp, fenBeforeMistake) }
      ],
      7
    );
    // Fix exact sideToMove perspective on evalAfter using actual fenAfter
    plies[0]!.evalAfter = whiteCp(winnerSwingWhiteCp, plies[0]!.fenAfter);
    plies[1]!.evalAfter = whiteCp(responseWhiteCp, plies[1]!.fenAfter);

    const nodeFen = plies[0]!.fenAfter;
    const parentFen = plies[0]!.fenBefore;

    // Pick legal moves on parentFen & nodeFen for the scripted engine
    const parentLegals = new Chess(parentFen).moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
    const bestParentMove = parentLegals.find((m) => m !== params.mistakeMove)!;

    const nodeLegals = new Chess(nodeFen).moves({ verbose: true }).map((m) => `${m.from}${m.to}${m.promotion ?? ""}`);
    const bestNodeMove = params.foundInGame
      ? params.responseMove
      : nodeLegals.find((m) => m !== params.responseMove)!;
    const secondNodeMove = nodeLegals.find((m) => m !== bestNodeMove && m !== params.responseMove)!;

    // Legal reply after bestNodeMove so unique line cooks cleanly to 1 winning move (depth 1 -> opponent has no unique continuation)
    const afterBestNodeFen = new Chess(nodeFen);
    afterBestNodeFen.move({ from: bestNodeMove.slice(0, 2), to: bestNodeMove.slice(2, 4) });
    const oppReplyAfterBest = afterBestNodeFen.moves({ verbose: true })[0]!;
    const oppReplyUci = `${oppReplyAfterBest.from}${oppReplyAfterBest.to}`;
    const afterOppReplyFen = new Chess(afterBestNodeFen.fen());
    afterOppReplyFen.move(oppReplyAfterBest);
    const quietFollowUps = afterOppReplyFen.moves({ verbose: true }).slice(0, 2).map((m) => `${m.from}${m.to}`);

    // Legal punishment line after user's missed move on nodeFen (for opponent_blunder_missed)
    const afterUserMissedBoard = new Chess(nodeFen);
    afterUserMissedBoard.move({ from: params.responseMove.slice(0, 2), to: params.responseMove.slice(2, 4) });
    const punishAfterMissed = afterUserMissedBoard.moves({ verbose: true })[0]!;
    const punishAfterMissedUci = `${punishAfterMissed.from}${punishAfterMissed.to}`;

    const engine = createScriptedEngine((req) => {
      const key = fenPositionKey(req.fen);

      // Parent board (Arrow Duel for own_*)
      if (key === fenPositionKey(parentFen)) {
        if (req.searchMoves?.[0] === params.mistakeMove) {
          return [
            line(req.fen, params.mistakeMove, whiteCp(winnerSwingWhiteCp, req.fen), {
              pv: [params.mistakeMove, bestNodeMove, oppReplyUci]
            })
          ];
        }
        return [line(req.fen, bestParentMove, whiteCp(0, req.fen), { pv: [bestParentMove] })];
      }

      // Node board (after mistake)
      if (key === fenPositionKey(nodeFen)) {
        if (req.searchMoves?.[0] === params.responseMove) {
          return [
            line(req.fen, params.responseMove, whiteCp(0, req.fen), {
              pv: [params.responseMove, punishAfterMissedUci]
            })
          ];
        }
        if (params.multiSolution) {
          return [
            line(req.fen, bestNodeMove, whiteCp(winnerSwingWhiteCp, req.fen), {
              multipv: 1,
              pv: [bestNodeMove, oppReplyUci, quietFollowUps[0]!]
            }),
            line(req.fen, secondNodeMove, whiteCp(winnerColor === "w" ? 430 : -430, req.fen), {
              multipv: 2,
              pv: [secondNodeMove]
            })
          ];
        }
        return [
          line(req.fen, bestNodeMove, whiteCp(winnerSwingWhiteCp, req.fen), {
            multipv: 1,
            pv: [bestNodeMove, oppReplyUci]
          }),
          line(req.fen, secondNodeMove, whiteCp(0, req.fen), {
            multipv: 2,
            pv: [secondNodeMove]
          })
        ];
      }

      // Position after bestNodeMove (defender's reply)
      if (key === fenPositionKey(afterBestNodeFen.fen())) {
        return [line(req.fen, oppReplyUci, whiteCp(winnerSwingWhiteCp, req.fen), { pv: [oppReplyUci] })];
      }

      // After defender's reply: two equal winning follow-ups -> cookAdvantage terminates cleanly at length 1!
      if (key === fenPositionKey(afterOppReplyFen.fen())) {
        return [
          line(req.fen, quietFollowUps[0]!, whiteCp(winnerSwingWhiteCp, req.fen), { multipv: 1 }),
          line(req.fen, quietFollowUps[1]!, whiteCp(winnerSwingWhiteCp, req.fen), { multipv: 2 })
        ];
      }

      // Check-found-line evaluation of user's alternative move when missed
      if (key === fenPositionKey(plies[1]!.fenAfter)) {
        return [line(req.fen, "a1a1", whiteCp(responseWhiteCp, req.fen))];
      }

      return [line(req.fen, "a1a1", whiteCp(0, req.fen))];
    });

    return extractGamePuzzles(
      {
        gameId: "g-8cases",
        userColor: params.userColor,
        plies,
        initialEval: whiteCp(0, fenBeforeMistake)
      },
      engine
    );
  }

  // 1. own_mistake_punished -> emitted as arrow_duel on parentFen with punishmentLine
  const r1 = await runScenario({ userColor: "w", mistakeMove: "f3g5", responseMove: "d7d5", multiSolution: false, foundInGame: true });
  assert.equal(r1.puzzles.length, 1);
  assert.equal(r1.puzzles[0]!.momentKind, "own_mistake_punished");
  assert.equal(r1.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(r1.puzzles[0]!.initialFen, baseFen);
  assert.ok(r1.puzzles[0]!.arrowDuel && r1.puzzles[0]!.arrowDuel.punishmentLine.length >= 1);
  assert.equal(r1.highlights.length, 0);

  // 2. own_mistake_escaped -> STILL emitted as puzzle!
  const r2 = await runScenario({ userColor: "w", mistakeMove: "f3g5", responseMove: "h7h6", multiSolution: false, foundInGame: false });
  const r2Own = r2.puzzles.find((p) => p.momentKind === "own_mistake_escaped");
  assert.ok(r2Own, "own_mistake_escaped must be emitted as a puzzle");
  assert.equal(r2Own.puzzleKind, "arrow_duel");
  assert.equal(r2Own.initialFen, baseFen);

  // 3. own_blunder_punished -> emitted as arrow_duel on parentFen
  const r3 = await runScenario({ userColor: "w", mistakeMove: "f3g5", responseMove: "d7d5", multiSolution: true, foundInGame: true });
  assert.equal(r3.puzzles.length, 1);
  assert.equal(r3.puzzles[0]!.momentKind, "own_blunder_punished");
  assert.equal(r3.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(r3.puzzles[0]!.initialFen, baseFen);

  // 4. own_blunder_escaped -> STILL emitted as arrow_duel on parentFen!
  const r4 = await runScenario({ userColor: "w", mistakeMove: "f3g5", responseMove: "h7h6", multiSolution: true, foundInGame: false });
  const r4Own = r4.puzzles.find((p) => p.momentKind === "own_blunder_escaped");
  assert.ok(r4Own, "own_blunder_escaped must be emitted as a puzzle");
  assert.equal(r4Own.puzzleKind, "arrow_duel");
  assert.equal(r4Own.initialFen, baseFen);

  // 5. opponent_mistake_missed -> emitted as `line` puzzle
  const r5 = await runScenario({ userColor: "w", mistakeMove: "f6g4", responseMove: "h2h3", multiSolution: false, foundInGame: false });
  const r5Opp = r5.puzzles.find((p) => p.momentKind === "opponent_mistake_missed");
  assert.ok(r5Opp, "opponent_mistake_missed must be emitted as a line puzzle");
  assert.equal(r5Opp.puzzleKind, "line");
  assert.equal(r5Opp.solutionMoves[0], "f6g4");
  assert.equal(r5.highlights.length, 0);

  // 6. opponent_blunder_missed -> routed to `arrow_duel` on nodeFen!
  const r6 = await runScenario({ userColor: "w", mistakeMove: "f6g4", responseMove: "h2h3", multiSolution: true, foundInGame: false });
  const r6Opp = r6.puzzles.find((p) => p.momentKind === "opponent_blunder_missed");
  assert.ok(r6Opp, "opponent_blunder_missed must be routed to arrow_duel on nodeFen");
  assert.equal(r6Opp.puzzleKind, "arrow_duel");
  assert.equal(r6Opp.puzzleColor, "w");
  assert.equal(r6Opp.arrowDuel?.blunderMove, "h2h3");
  assert.equal(r6Opp.initialFen, r6Opp.arrowDuel?.decisionFen);
  assert.ok(r6Opp.arrowDuel!.punishmentLine.length >= 1);

  // 7. opponent_mistake_caught -> NEVER emitted in puzzles, ONLY in highlights!
  const r7 = await runScenario({ userColor: "w", mistakeMove: "f6g4", responseMove: "c4f7", multiSolution: false, foundInGame: true });
  assert.equal(r7.puzzles.length, 0);
  assert.equal(r7.highlights.length, 1);
  assert.equal(r7.highlights[0]!.momentKind, "opponent_mistake_caught");
  assert.equal(r7.highlights[0]!.uci, "c4f7");
  assert.equal(r7.highlights[0]!.san, "Bxf7+");
  assert.ok(r7.highlights[0]!.winChanceGain > 0.4);

  // 8. opponent_blunder_caught -> NEVER emitted in puzzles, ONLY in highlights!
  const r8 = await runScenario({ userColor: "w", mistakeMove: "f6g4", responseMove: "c4f7", multiSolution: true, foundInGame: true });
  assert.equal(r8.puzzles.length, 0);
  assert.equal(r8.highlights.length, 1);
  assert.equal(r8.highlights[0]!.momentKind, "opponent_blunder_caught");
  assert.equal(r8.highlights[0]!.uci, "c4f7");
});

test("own_mistake_* falls back to line puzzle when Arrow Duel fails caliber on a clean unique tactical line", async () => {
  const startFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
  const plies = buildPliesFromStart(startFen, [
    { uci: "f3g5" },
    { uci: "d7d5" }
  ]);
  plies[0]!.evalAfter = whiteCp(-450, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(-450, plies[1]!.fenAfter);

  const afterBest = new Chess(plies[0]!.fenAfter);
  afterBest.move({ from: "d7", to: "d5" });
  const afterReply = new Chess(afterBest.fen());
  afterReply.move({ from: "e4", to: "d5" });

  // Engine makes Arrow Duel fail on parentFen (best move on parentFen is already -200 cp < -150)
  // while nodeFen still has a clean unique tactical punishment line.
  const engine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(plies[0]!.fenBefore)) {
      if (req.searchMoves?.[0] === "f3g5") {
        return [line(req.fen, "f3g5", whiteCp(-450, req.fen), { pv: ["f3g5", "d7d5"] })];
      }
      return [line(req.fen, "d2d3", whiteCp(-200, req.fen), { pv: ["d2d3"] })];
    }
    if (key === fenPositionKey(plies[0]!.fenAfter)) {
      return [
        line(req.fen, "d7d5", whiteCp(-450, req.fen), { multipv: 1, pv: ["d7d5", "e4d5"] }),
        line(req.fen, "h7h6", whiteCp(0, req.fen), { multipv: 2, pv: ["h7h6"] })
      ];
    }
    if (key === fenPositionKey(afterBest.fen())) {
      return [line(req.fen, "e4d5", whiteCp(-450, req.fen), { multipv: 1 })];
    }
    if (key === fenPositionKey(afterReply.fen())) {
      return [
        line(req.fen, "f6d5", whiteCp(-450, req.fen), { multipv: 1 }),
        line(req.fen, "c6a5", whiteCp(-440, req.fen), { multipv: 2 })
      ];
    }
    return [line(req.fen, "a1a1", whiteCp(-450, req.fen))];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "fallback-line",
      userColor: "w",
      plies,
      initialEval: whiteCp(0, startFen)
    },
    engine
  );
  assert.equal(result.puzzles.length, 1);
  assert.equal(result.puzzles[0]!.momentKind, "own_mistake_punished");
  assert.equal(result.puzzles[0]!.puzzleKind, "line");
  assert.equal(result.puzzles[0]!.arrowDuel, undefined);
});

test("garbage-time positions (+6 -> +4 and -6 -> -9) are rejected, while forced Mate in 1..5 is allowed", async () => {
  const fen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";

  let engineCalls = 0;
  const countingEngine = createScriptedEngine(() => {
    engineCalls += 1;
    return [];
  });

  // Case 1: White is already winning +6.0 (+600 cp) and plays a move dropping to +4.0 (+400 cp).
  // From Black's POV after White's move: prevScore = -600, currentScore = -400 (< -75 -> rejected!).
  // Case 2: Black is already losing -6.0 and blunders to -9.0 -> White's prevScore = +600 (> +300) and non-mate (+900) -> rejected!
  const plies = buildPliesFromStart(fen, [{ uci: "d2d3" }, { uci: "h7h6" }]);
  plies[0]!.evalAfter = whiteCp(400, plies[0]!.fenAfter); // +6.0 -> +4.0
  plies[1]!.evalAfter = whiteCp(900, plies[1]!.fenAfter); // Black -4.0 -> -9.0 (White +4.0 -> +9.0, prevScore = +400 > ALREADY_WINNING_CP)

  const res1 = await extractGamePuzzles(
    {
      userColor: "w",
      plies,
      initialEval: whiteCp(600, fen)
    },
    countingEngine
  );
  assert.equal(res1.puzzles.length, 0);
  assert.equal(engineCalls, 0, "Garbage-time plies should be gated before Pass-2 deep analysis");

  // Case 3: Losing position -6.0 -> -9.0 from White's perspective (White plays move, Black goes +600 -> +900)
  const lostPlies = buildPliesFromStart(fen, [{ uci: "a2a3" }]);
  lostPlies[0]!.evalAfter = whiteCp(-900, lostPlies[0]!.fenAfter);
  const res2 = await extractGamePuzzles(
    {
      userColor: "w",
      plies: lostPlies,
      initialEval: whiteCp(-600, fen)
    },
    countingEngine
  );
  assert.equal(res2.puzzles.length, 0);
  assert.equal(engineCalls, 0);

  // Case 4: Already-winning (+500) missed mate where user's reply STAYS winning (+500)
  // is rejected as a pile-on (#871 1.1), while throwing away the win (+50) IS extracted!
  const mateSetupFen = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1";
  const stillWinningMatePlies = buildPliesFromStart(mateSetupFen, [
    { uci: "g8h8" },
    { uci: "h2h3" }
  ]);
  stillWinningMatePlies[0]!.evalAfter = whiteMate(1, stillWinningMatePlies[0]!.fenAfter);
  stillWinningMatePlies[1]!.evalAfter = whiteCp(500, stillWinningMatePlies[1]!.fenAfter);

  const mateEngine = createScriptedEngine((req) => {
    if (fenPositionKey(req.fen) === fenPositionKey(stillWinningMatePlies[0]!.fenAfter)) {
      return [
        line(req.fen, "d1d8", whiteMate(1, req.fen), { multipv: 1 }),
        line(req.fen, "h2h3", whiteCp(500, req.fen), { multipv: 2 })
      ];
    }
    return [line(req.fen, "a7a6", whiteCp(500, req.fen))];
  });

  const resPileOn = await extractGamePuzzles(
    {
      userColor: "w",
      plies: stillWinningMatePlies,
      initialEval: whiteCp(ALREADY_WINNING_CP + 200, mateSetupFen)
    },
    mateEngine
  );
  assert.equal(resPileOn.puzzles.length, 0, "Already-winning missed mate that stays winning (+500) must not emit a pile-on puzzle");

  const thrownMatePlies = buildPliesFromStart(mateSetupFen, [
    { uci: "g8h8" },
    { uci: "h2h3" }
  ]);
  thrownMatePlies[0]!.evalAfter = whiteMate(1, thrownMatePlies[0]!.fenAfter);
  thrownMatePlies[1]!.evalAfter = whiteCp(50, thrownMatePlies[1]!.fenAfter);

  const resMate = await extractGamePuzzles(
    {
      userColor: "w",
      plies: thrownMatePlies,
      initialEval: whiteCp(ALREADY_WINNING_CP + 200, mateSetupFen)
    },
    mateEngine
  );
  assert.equal(resMate.puzzles.length, 1);
  assert.equal(resMate.puzzles[0]!.momentKind, "opponent_mistake_missed");
  assert.equal(resMate.puzzles[0]!.puzzleKind, "line");
  assert.ok(resMate.puzzles[0]!.themes.includes("mateIn1"));
  assert.ok(resMate.puzzles[0]!.themes.includes("backRankMate"));
});

test("depth-10 hallucination guard rejects false positives in both advantage and 1-move blunder branches", async () => {
  const startFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 4 4";
  const plies = buildPliesFromStart(startFen, [{ uci: "f6g4" }, { uci: "h2h3" }]);
  // Pass-1 (depth 10) hallucinates +500 cp for White
  plies[0]!.evalAfter = whiteCp(500, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(30, plies[1]!.fenAfter);

  // Branch A: Multi-solution blunder branch where Pass-2 deep eval drops to +30 cp
  const blunderHallucinationEngine = createScriptedEngine((req) => {
    if (fenPositionKey(req.fen) === fenPositionKey(plies[0]!.fenAfter)) {
      return [
        line(req.fen, "c4f7", whiteCp(30, req.fen), { multipv: 1 }),
        line(req.fen, "e1g1", whiteCp(25, req.fen), { multipv: 2 })
      ];
    }
    return [line(req.fen, "d7d6", whiteCp(30, req.fen))];
  });
  const resBlunder = await extractGamePuzzles(
    { userColor: "w", plies, initialEval: whiteCp(0, startFen) },
    blunderHallucinationEngine
  );
  assert.equal(resBlunder.puzzles.length, 0);

  // Branch B: Unique advantage branch where Pass-2 deep eval finds unique move only +40 cp (second is -200 cp)
  // winChances(+40) - winChances(0) = 0.07 <= 0.4 -> hallucination discarded!
  const afterUnique = new Chess(plies[0]!.fenAfter);
  afterUnique.move({ from: "e1", to: "g1" });
  const afterReply = new Chess(afterUnique.fen());
  afterReply.move({ from: "d7", to: "d6" });

  const advantageHallucinationEngine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(plies[0]!.fenAfter)) {
      if (req.searchMoves?.[0] === "h2h3") {
        return [line(req.fen, "h2h3", whiteCp(30, req.fen), { multipv: 1, pv: ["h2h3"] })];
      }
      return [
        line(req.fen, "e1g1", whiteCp(40, req.fen), { multipv: 1 }),
        line(req.fen, "d2d3", whiteCp(-300, req.fen), { multipv: 2 })
      ];
    }
    if (key === fenPositionKey(afterUnique.fen())) {
      return [line(req.fen, "d7d6", whiteCp(40, req.fen), { multipv: 1 })];
    }
    if (key === fenPositionKey(afterReply.fen())) {
      return [
        line(req.fen, "h2h3", whiteCp(40, req.fen), { multipv: 1 }),
        line(req.fen, "c2c3", whiteCp(35, req.fen), { multipv: 2 })
      ];
    }
    return [line(req.fen, "a7a6", whiteCp(40, req.fen))];
  });
  const resAdv = await extractGamePuzzles(
    { userColor: "w", plies, initialEval: whiteCp(0, startFen) },
    advantageHallucinationEngine
  );
  assert.equal(resAdv.puzzles.length, 0);
});

test("checkIfUserFoundLine handles opponent resignation immediately after winning move", async () => {
  const startFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 4 4";
  // Black blunders f6g4, White plays winning move c4f7+, Black resigns immediately (no ply 2!)
  const plies = buildPliesFromStart(startFen, [
    { uci: "f6g4" },
    { uci: "c4f7" }
  ]);
  plies[0]!.evalAfter = whiteCp(450, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(440, plies[1]!.fenAfter);

  const engine = createScriptedEngine((req) => [
    line(req.fen, "e8f7", whiteCp(450, req.fen))
  ]);

  // 3-ply solution: [c4f7, e8f7, f3g5], game ended after index 0 (opponent resigned on index 1) -> FOUND!
  const foundOnResign = await checkIfUserFoundLine({
    engine,
    plies,
    startPlyIndex: 0,
    solutionMoves: ["c4f7", "e8f7", "f3g5"],
    winner: "w"
  });
  assert.equal(foundOnResign, true);

  // If game ended BEFORE White even played move 0 -> NOT found!
  const notFoundNoMove = await checkIfUserFoundLine({
    engine,
    plies: plies.slice(0, 1),
    startPlyIndex: 0,
    solutionMoves: ["c4f7", "e8f7", "f3g5"],
    winner: "w"
  });
  assert.equal(notFoundNoMove, false);

  // If White deviated to an equivalent winning move (within 0.12 win-chance drop / 100 cp) -> FOUND!
  const altPlies = buildPliesFromStart(startFen, [
    { uci: "f6g4" },
    { uci: "d2d4" }
  ]);
  altPlies[1]!.evalAfter = whiteCp(400, altPlies[1]!.fenAfter);
  const altEngine = createScriptedEngine((req) => [
    line(req.fen, "e5d4", whiteCp(420, req.fen))
  ]);
  const foundAlt = await checkIfUserFoundLine({
    engine: altEngine,
    plies: altPlies,
    startPlyIndex: 0,
    solutionMoves: ["c4f7"],
    winner: "w"
  });
  assert.equal(foundAlt, true);
});

test("per-game cap, time-trouble deprioritization, clock parsing, and auto-review caliber gate", async () => {
  // Build 4 distinct own-blunder moments spaced >= 4 plies apart: 1 in severe time trouble (<=10s), 3 deliberate (>60s)
  const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const moves = [
    { uci: "e2e4", clockRemainingSec: 295 }, // ply 1 (W)
    { uci: "e7e5", clockRemainingSec: 294 }, // ply 2 (B)
    { uci: "g1f3", clockRemainingSec: 280 }, // ply 3 (W - blunder #1, deliberate)
    { uci: "b8c6", clockRemainingSec: 278 }, // ply 4 (B)
    { uci: "f1c4", clockRemainingSec: 270 }, // ply 5 (W - quiet)
    { uci: "g8f6", clockRemainingSec: 268 }, // ply 6 (B)
    { uci: "d2d3", clockRemainingSec: 260 }, // ply 7 (W - blunder #2, deliberate)
    { uci: "f8c5", clockRemainingSec: 255 }, // ply 8 (B)
    { uci: "c2c3", clockRemainingSec: 250 }, // ply 9 (W - quiet)
    { uci: "d7d6", clockRemainingSec: 245 }, // ply 10 (B)
    { uci: "b1d2", clockRemainingSec: 240 }, // ply 11 (W - blunder #3, deliberate)
    { uci: "a7a6", clockRemainingSec: 235 }, // ply 12 (B)
    { uci: "h2h3", clockRemainingSec: 232 }, // ply 13 (W - quiet)
    { uci: "h7h6", clockRemainingSec: 230 }, // ply 14 (B)
    { uci: "a2a3", comment: "{ [%clk 0:00:07.5] }" }, // ply 15 (W - blunder #4, severe time trouble!)
    { uci: "b7b6", clockRemainingSec: 225 } // ply 16 (B)
  ];
  const plies = buildPliesFromStart(startFen, moves);

  // Set Pass-1 evals: equal before each White blunder, -500 after each White blunder, back to 0 after Black's reply
  const blunderIndices = new Set([2, 6, 10, 14]);
  for (let i = 0; i < plies.length; i += 1) {
    const scoreCp = blunderIndices.has(i) ? -500 : 0;
    plies[i]!.evalAfter = whiteCp(scoreCp, plies[i]!.fenAfter);
  }

  const blunderBeforeKeys = new Map<string, { blunderMove: string; bestMove: string; punishMove: string }>();
  const blunderAfterKeys = new Map<string, { moves: [string, string] }>();

  for (const idx of blunderIndices) {
    const p = plies[idx]!;
    const parentLegals = new Chess(p.fenBefore).moves({ verbose: true }).map((m) => `${m.from}${m.to}`);
    const bestMove = parentLegals.find((m) => m !== p.uci)!;
    const afterLegals = new Chess(p.fenAfter).moves({ verbose: true }).map((m) => `${m.from}${m.to}`);
    blunderBeforeKeys.set(fenPositionKey(p.fenBefore), {
      blunderMove: p.uci,
      bestMove,
      punishMove: afterLegals[0]!
    });
    blunderAfterKeys.set(fenPositionKey(p.fenAfter), {
      moves: [afterLegals[0]!, afterLegals[1]!]
    });
  }

  const engine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    const parentInfo = blunderBeforeKeys.get(key);
    if (parentInfo) {
      if (req.searchMoves?.[0] === parentInfo.blunderMove) {
        return [
          line(req.fen, parentInfo.blunderMove, whiteCp(-500, req.fen), {
            pv: [parentInfo.blunderMove, parentInfo.punishMove]
          })
        ];
      }
      return [line(req.fen, parentInfo.bestMove, whiteCp(0, req.fen), { pv: [parentInfo.bestMove] })];
    }
    const afterInfo = blunderAfterKeys.get(key);
    if (afterInfo) {
      return [
        line(req.fen, afterInfo.moves[0], whiteCp(-500, req.fen), { multipv: 1 }),
        line(req.fen, afterInfo.moves[1], whiteCp(-490, req.fen), { multipv: 2 })
      ];
    }
    return [line(req.fen, "a1a1", whiteCp(0, req.fen))];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "cap-game",
      userColor: "w",
      plies,
      timeControl: "300+0",
      initialEval: whiteCp(0, startFen)
    },
    engine
  );

  // All 4 extracted as candidates, default cap returns top 3!
  assert.equal(result.allCandidatePuzzles.length, 4);
  assert.equal(result.puzzles.length, 3);
  // Time-trouble blunder (ply 15, clockRemainingSec = 7.5) is deprioritized below the 3 deliberate blunders!
  assert.ok(result.puzzles.every((p) => p.ply !== 15));
  const timeTroublePuzzle = result.allCandidatePuzzles.find((p) => p.ply === 15)!;
  assert.equal(timeTroublePuzzle.clockRemainingSec, 7.5);
  assert.equal(timeTroublePuzzle.timeSpentSec, 224.5);
  assert.equal(isAutoReviewCaliberEligible(timeTroublePuzzle), false);
  assert.equal(isAutoReviewCaliberEligible(result.puzzles[0]!), true);
});

test("isAutoReviewCaliberEligible enforces chessticize-server#629 rules", () => {
  const baseLine: ExtractedGamePuzzle = {
    idSeed: "seed",
    ply: 10,
    moveNumber: 5,
    puzzleKind: "line",
    momentKind: "opponent_mistake_missed",
    userColor: "w",
    puzzleColor: "w",
    initialFen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 b - - 0 1",
    solutionMoves: ["g8h8", "d1d8", "h8h7", "d8d7"],
    prevCp: 0,
    cp: 500,
    winChanceSwing: 0.85,
    themes: ["advantage", "fork"],
    lengthTag: "short",
    phaseTag: "endgame",
    clockRemainingSec: 120,
    caliberScore: 120
  };

  assert.equal(isAutoReviewCaliberEligible(baseLine), true);
  // Multi-move line with only generic tags -> false
  assert.equal(isAutoReviewCaliberEligible({ ...baseLine, themes: ["advantage", "quietMove"] }), false);
  // 1-move line (2 plies) with generic tag -> allowed
  assert.equal(
    isAutoReviewCaliberEligible({ ...baseLine, solutionMoves: ["g8h8", "d1d8"], lengthTag: "oneMove", themes: ["advantage"] }),
    true
  );
  // Excluded mateIn4 / mateIn5 / veryLong / > 6 plies / cp < -75 / severe time trouble
  assert.equal(isAutoReviewCaliberEligible({ ...baseLine, themes: ["mate", "mateIn4"] }), false);
  assert.equal(isAutoReviewCaliberEligible({ ...baseLine, themes: ["mate", "mateIn5"] }), false);
  assert.equal(isAutoReviewCaliberEligible({ ...baseLine, lengthTag: "veryLong" }), false);
  assert.equal(isAutoReviewCaliberEligible({ ...baseLine, solutionMoves: ["a", "b", "c", "d", "e", "f", "g", "h"] }), false);
  assert.equal(isAutoReviewCaliberEligible({ ...baseLine, cp: -100 }), false);
  assert.equal(isAutoReviewCaliberEligible({ ...baseLine, clockRemainingSec: 8 }), false);
});

test("terminal opponent blunder with immediate opponent resignation does not fabricate opponent_missed puzzle", async () => {
  // Position where Black hangs a knight on d5 (11... Nd5?? -> 12. Rxd5) and immediately resigns (1-0).
  const startFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 4 4";
  const terminalPlies = buildPliesFromStart(startFen, [{ uci: "f6g4" }]);
  terminalPlies[0]!.evalAfter = whiteCp(500, terminalPlies[0]!.fenAfter);

  const afterReply = new Chess(terminalPlies[0]!.fenAfter);
  afterReply.move({ from: "c4", to: "f7" });
  const afterKing = new Chess(afterReply.fen());
  afterKing.move({ from: "e8", to: "f7" });

  const engine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(terminalPlies[0]!.fenAfter)) {
      return [
        line(req.fen, "c4f7", whiteCp(500, req.fen), { multipv: 1, pv: ["c4f7", "e8f7", "f3g5"] }),
        line(req.fen, "e1g1", whiteCp(50, req.fen), { multipv: 2 })
      ];
    }
    if (key === fenPositionKey(afterReply.fen())) {
      return [line(req.fen, "e8f7", whiteCp(500, req.fen), { multipv: 1 })];
    }
    if (key === fenPositionKey(afterKing.fen())) {
      return [
        line(req.fen, "f3g5", whiteCp(500, req.fen), { multipv: 1 }),
        line(req.fen, "d2d3", whiteCp(480, req.fen), { multipv: 2 })
      ];
    }
    return [line(req.fen, "a7a6", whiteCp(500, req.fen))];
  });

  // White user won (Black resigned right after blundering) -> skip! Neither puzzle nor highlight.
  const whenOpponentResigned = await extractGamePuzzles(
    {
      gameId: "resign-terminal",
      userColor: "w",
      gameResult: "1-0",
      plies: terminalPlies,
      initialEval: whiteCp(0, startFen)
    },
    engine
  );
  assert.equal(whenOpponentResigned.puzzles.length, 0);
  assert.equal(whenOpponentResigned.highlights.length, 0);

  // Even if the user lost on time or resigned without ever playing a reply on the terminal board,
  // we have no observed user decision to fabricate an opponent_mistake_missed puzzle (e.g. flag on time).
  const whenUserFlaggedWithoutReply = await extractGamePuzzles(
    {
      gameId: "user-flag-terminal",
      userColor: "w",
      gameResult: "0-1",
      plies: terminalPlies,
      initialEval: whiteCp(0, startFen)
    },
    engine
  );
  assert.equal(whenUserFlaggedWithoutReply.puzzles.length, 0);

  // Multi-move line where White played move 0, Black replied move 1, then Black resigned (1-0) before White's move 2 -> found!
  const multiPlies = buildPliesFromStart(startFen, [
    { uci: "f6g4" },
    { uci: "c4f7" },
    { uci: "e8f7" }
  ]);
  multiPlies[0]!.evalAfter = whiteCp(500, multiPlies[0]!.fenAfter);
  multiPlies[1]!.evalAfter = whiteCp(500, multiPlies[1]!.fenAfter);
  multiPlies[2]!.evalAfter = whiteCp(500, multiPlies[2]!.fenAfter);

  const foundWhenOpponentResignedBeforeMove2 = await checkIfUserFoundLine({
    engine,
    plies: multiPlies,
    startPlyIndex: 0,
    solutionMoves: ["c4f7", "e8f7", "f3g5"],
    winner: "w",
    gameResult: "1-0"
  });
  assert.equal(foundWhenOpponentResignedBeforeMove2, true);

  const missedWhenUserResignedBeforeMove2 = await checkIfUserFoundLine({
    engine,
    plies: multiPlies,
    startPlyIndex: 0,
    solutionMoves: ["c4f7", "e8f7", "f3g5"],
    winner: "w",
    gameResult: "0-1"
  });
  assert.equal(missedWhenUserResignedBeforeMove2, false);
});

test("multi-solution own_blunder Arrow Duel caps punishmentLine to 1 ply instead of dumping raw long PV", async () => {
  // Real game position: Black is down 3 pawns; Qxc2 (~0.0) keeps counterplay,
  // while Qxf3 (+4.0) trades queens into a lost endgame where both gxf3 and Rxf3 win easily.
  const decisionFen = "3r1rk1/p4ppp/1b2p3/4P3/5P2/4PQ2/PPP1q1PP/R1B2RK1 b - - 0 23";
  const plies = buildPliesFromStart(
    decisionFen,
    [
      { uci: "e2f3" },
      { uci: "g2f3" }
    ],
    45
  );
  plies[0]!.evalAfter = whiteCp(398, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(398, plies[1]!.fenAfter);

  const longEndgamePv = [
    "e2f3",
    "g2f3",
    "f7f6",
    "e5f6",
    "f8f6",
    "g1g2",
    "d8c8",
    "c2c3",
    "f6g6",
    "g2h1"
  ];
  const engine = createScriptedEngine((req) => {
    if (req.fen === decisionFen && req.searchMoves?.[0] === "e2f3") {
      return [line(req.fen, "e2f3", whiteCp(398, req.fen), { pv: longEndgamePv })];
    }
    if (req.fen === decisionFen) {
      return [line(req.fen, "e2c2", whiteCp(-19, req.fen), { pv: ["e2c2", "b2b3"] })];
    }
    if (req.fen === plies[0]!.fenAfter) {
      // Both gxf3 and Rxf3 win equally -> multi-solution blunder!
      return [
        line(req.fen, "g2f3", whiteCp(398, req.fen), { multipv: 1, pv: longEndgamePv.slice(1) }),
        line(req.fen, "f1f3", whiteCp(399, req.fen), { multipv: 2, pv: ["f1f3", "f7f6"] })
      ];
    }
    return [line(req.fen, "f7f6", whiteCp(398, req.fen), { pv: ["f7f6"] })];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "maia-qxf3-endgame",
      userColor: "b",
      plies,
      initialEval: whiteCp(-19, decisionFen)
    },
    engine
  );

  assert.equal(result.puzzles.length, 1);
  const puzzle = result.puzzles[0]!;
  assert.equal(puzzle.puzzleKind, "arrow_duel");
  assert.equal(puzzle.momentKind, "own_blunder_punished");
  assert.deepEqual(puzzle.arrowDuel?.punishmentLine, ["g2f3"]);
  assert.deepEqual(puzzle.solutionMoves, ["e2f3", "g2f3"]);
});

test("multi-solution tactical Arrow Duel keeps forcing punishment sequence through the material win", async () => {
  // Real game pattern: Black blunders allowing Nxc6 (attacking Queen + uncovering Bxd6).
  // After 1. Nxc6 bxc6 2. Bxd6 Qxd6 3. Qxd6, White wins a full bishop (5 plies),
  // even if multiple White moves win on move 1.
  const decisionFen = "r2q1rk1/pp3ppp/2nbp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
  const plies = buildPliesFromStart(
    decisionFen,
    [
      { uci: "h7h6" },
      { uci: "d4c6" }
    ],
    25
  );
  plies[0]!.evalAfter = whiteCp(500, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(500, plies[1]!.fenAfter);

  const tacticalPv = ["h7h6", "d4c6", "b7c6", "g3d6", "d8d6", "d2d6", "a8b8"];
  const engine = createScriptedEngine((req) => {
    if (req.fen === decisionFen && req.searchMoves?.[0] === "h7h6") {
      return [line(req.fen, "h7h6", whiteCp(500, req.fen), { pv: tacticalPv })];
    }
    if (req.fen === decisionFen) {
      return [line(req.fen, "c6d4", whiteCp(20, req.fen), { pv: ["c6d4", "e3d4"] })];
    }
    if (req.fen === plies[0]!.fenAfter) {
      // Multi-solution blunder: both Nxc6 and Bxd6 win
      return [
        line(req.fen, "d4c6", whiteCp(500, req.fen), { multipv: 1, pv: tacticalPv.slice(1) }),
        line(req.fen, "g3d6", whiteCp(450, req.fen), { multipv: 2, pv: ["g3d6", "d8d6"] })
      ];
    }
    return [line(req.fen, "b7c6", whiteCp(500, req.fen), { pv: ["b7c6"] })];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "tactical-nxc6-bishop-win",
      userColor: "b",
      plies,
      initialEval: whiteCp(20, decisionFen)
    },
    engine
  );

  assert.equal(result.puzzles.length, 1);
  const puzzle = result.puzzles[0]!;
  assert.equal(puzzle.puzzleKind, "arrow_duel");
  assert.deepEqual(puzzle.arrowDuel?.punishmentLine, ["d4c6", "b7c6", "g3d6", "d8d6", "d2d6"]);
  assert.deepEqual(puzzle.solutionMoves, ["h7h6", "d4c6", "b7c6", "g3d6", "d8d6", "d2d6"]);
});

test("unique-first-reply own_mistake Arrow Duel (13...Nb8-c6) keeps full Nxc6 bxc6 Bxd6 punishment line and handles short PV continuation", async () => {
  // Real game Move 13: 13...Nb8-c6 allows unique Nxc6 (+805 vs +282), after which bxc6 allows
  // BOTH Bxd6 (+797) and Qxd6 (+709), so cookAdvantage stops at 1 ply ["d4c6"].
  // The refutation demonstration must NOT be truncated to 1 ply by cookAdvantage.
  const decisionFen = "rn1q1rk1/pp3ppp/3bp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
  const plies = buildPliesFromStart(
    decisionFen,
    [
      { uci: "b8c6" },
      { uci: "d4c6" }
    ],
    25
  );
  plies[0]!.evalAfter = whiteCp(805, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(800, plies[1]!.fenAfter);

  const afterNc6 = plies[0]!.fenAfter;
  const afterNxc6 = plies[1]!.fenAfter;
  const boardAfterBxc6 = new Chess(afterNxc6);
  boardAfterBxc6.move({ from: "b7", to: "c6" });
  const afterBxc6 = boardAfterBxc6.fen();

  // Also simulate a short 1-ply blunder PV ["b8c6", "d4c6"] so verifyArrowDuelPair exercises
  // its tactical-tension continuation search from afterNxc6.
  const engine = createScriptedEngine((req) => {
    if (req.fen === decisionFen && req.searchMoves?.[0] === "b8c6") {
      return [line(req.fen, "b8c6", whiteCp(805, req.fen), { pv: ["b8c6", "d4c6"] })];
    }
    if (req.fen === decisionFen) {
      return [line(req.fen, "d6g3", whiteCp(10, req.fen), { pv: ["d6g3", "h2g3"] })];
    }
    if (req.fen === afterNc6) {
      return [
        line(req.fen, "d4c6", whiteCp(805, req.fen), { multipv: 1, pv: ["d4c6", "b7c6", "g3d6"] }),
        line(req.fen, "d4e6", whiteCp(282, req.fen), { multipv: 2, pv: ["d4e6", "f7e6"] })
      ];
    }
    if (req.fen === afterNxc6) {
      return [
        line(req.fen, "b7c6", whiteCp(797, req.fen), {
          multipv: 1,
          pv: ["b7c6", "g3d6", "f8e8", "e1c1"]
        })
      ];
    }
    if (req.fen === afterBxc6) {
      return [
        line(req.fen, "g3d6", whiteCp(797, req.fen), { multipv: 1, pv: ["g3d6", "f8e8"] }),
        line(req.fen, "d2d6", whiteCp(709, req.fen), { multipv: 2, pv: ["d2d6", "d8d6"] })
      ];
    }
    return [line(req.fen, "f8e8", whiteCp(790, req.fen), { pv: ["f8e8"] })];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "real-move-13-nc6",
      userColor: "b",
      plies,
      initialEval: whiteCp(10, decisionFen)
    },
    engine
  );

  assert.equal(result.puzzles.length, 1);
  const puzzle = result.puzzles[0]!;
  assert.equal(puzzle.puzzleKind, "arrow_duel");
  assert.equal(puzzle.momentKind, "own_mistake_punished");
  assert.deepEqual(puzzle.arrowDuel?.punishmentLine, ["d4c6", "b7c6", "g3d6"]);
  assert.deepEqual(puzzle.solutionMoves, ["b8c6", "d4c6", "b7c6", "g3d6"]);
});

test("trimPunishmentLineToTacticalPayoff handles quiet intermezzo, pre-blunder baseline, mate, and positional lines", () => {
  // Quiet intermezzo (1...Qc7) before recapturing: Nxc6 Qc7 Bxd6 Qxc6 Bxf8 wins material at ply 5.
  const decisionFen = "rn1q1rk1/pp3ppp/3bp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
  const board = new Chess(decisionFen);
  board.move({ from: "b8", to: "c6" });
  const afterBlunder = board.fen();

  assert.deepEqual(
    trimPunishmentLineToTacticalPayoff(
      afterBlunder,
      ["d4c6", "d8c7", "g3d6", "c7c6", "d6f8", "a8f8", "e1g1"],
      7
    ),
    ["d4c6", "d8c7", "g3d6", "c7c6", "d6f8"]
  );

  // Standard recapture line stops cleanly at ply 3 (Bxd6) without trailing quiet moves or queen trades at ply 8.
  assert.deepEqual(
    trimPunishmentLineToTacticalPayoff(
      afterBlunder,
      ["d4c6", "b7c6", "g3d6", "f8e8", "e1c1", "d8b6", "d2d4", "b6d4"],
      7
    ),
    ["d4c6", "b7c6", "g3d6"]
  );

  // Sacrifice recovery (VladimirPrihodko m6: Bxf7+ Kxf7 Ne5+ Ke8 Qxg4) must not stop mid-sacrifice at ply 1!
  // Black's queen on g4 is undefended; Bxf7+ Kxf7 Ne5+ Ke8 Qxg4 wins the queen cleanly.
  const sacAfterFen = "rn2k1nr/pbp2ppp/3p4/2b1p3/2B1P1q1/3P1N2/PPP2PPP/R1BQK2R w KQkq - 1 7";
  assert.deepEqual(
    trimPunishmentLineToTacticalPayoff(
      sacAfterFen,
      ["c4f7", "e8f7", "f3e5", "f7e8", "d1g4", "g8f6", "g4g7"],
      7
    ),
    ["c4f7", "e8f7", "f3e5", "f7e8", "d1g4"]
  );

  // Capturing blunder (insanidad m26 style: Black just captured on e2, trapped knight is won through Rxe2 Rxe2 Kxe2).
  const capBlunderAfterFen = "4r1k1/5ppp/8/8/8/8/4nPPP/4R1K1 w - - 0 1";
  assert.deepEqual(
    trimPunishmentLineToTacticalPayoff(
      capBlunderAfterFen,
      ["g1f1", "e8e7", "e1e2", "e7e2", "f1e2"],
      7
    ),
    ["g1f1", "e8e7", "e1e2", "e7e2", "f1e2"]
  );

  // Pawn-trickle cap: after winning a clean minor piece (+3) at ply 3, an extra +1 pawn at ply 7 stops at ply 3.
  const pawnTrickleAfterFen = "3q1rk1/pp3ppp/2nbp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R w KQ - 1 14";
  assert.deepEqual(
    trimPunishmentLineToTacticalPayoff(
      pawnTrickleAfterFen,
      ["d4c6", "b7c6", "g3d6", "f8e8", "e1g1", "d8b6", "d6b4"],
      7
    ),
    ["d4c6", "b7c6", "g3d6"]
  );
});

test("verifyArrowDuelPair continues truncated 2-ply engine PVs through tactical resolution", async () => {
  const decisionFen = "rn1q1rk1/pp3ppp/3bp1b1/8/3Np3/P3P1B1/1PPQBPPP/R3K2R b KQ - 0 13";
  const afterNc6 = new Chess(decisionFen);
  afterNc6.move({ from: "b8", to: "c6" });
  const afterBxc6 = new Chess(afterNc6.fen());
  afterBxc6.move({ from: "d4", to: "c6" });
  afterBxc6.move({ from: "b7", to: "c6" });

  let calls = 0;
  const engine = createScriptedEngine((req) => {
    calls += 1;
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(decisionFen)) {
      if (req.searchMoves?.[0] === "b8c6") {
        // Truncated 2-ply punishment tail: [d4c6, b7c6] ends on defender recapture!
        return [
          line(req.fen, "b8c6", whiteCp(500, req.fen), {
            multipv: 1,
            pv: ["b8c6", "d4c6", "b7c6"]
          })
        ];
      }
      return [line(req.fen, "d6g3", whiteCp(10, req.fen), { multipv: 1, pv: ["d6g3"] })];
    }
    if (key === fenPositionKey(afterBxc6.fen())) {
      return [line(req.fen, "g3d6", whiteCp(520, req.fen), { multipv: 1, pv: ["g3d6", "f8e8"] })];
    }
    return [];
  });

  const verified = await verifyArrowDuelPair({
    engine,
    decisionFen,
    blunderMove: "b8c6",
    expectedUserColor: "b"
  });
  assert.ok(verified);
  assert.ok(calls >= 3, "Expected continuation search from post-bxc6 position");
  assert.deepEqual(
    trimPunishmentLineToTacticalPayoff(afterNc6.fen(), verified.punishmentLine),
    ["d4c6", "b7c6", "g3d6"]
  );
});

test("verifyArrowDuelPair rejects still-winning blunders and non-decisive marginal swings while allowing resistance blunders", async () => {
  const decisionFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
  const makePairEngine = (bestCp: number, blunderCp: number) =>
    createScriptedEngine((req) => {
      if (req.searchMoves?.[0] === "a2a3") {
        return [line(req.fen, "a2a3", whiteCp(blunderCp, req.fen), { pv: ["a2a3", "f6e4"] })];
      }
      return [line(req.fen, "e1g1", whiteCp(bestCp, req.fen), { pv: ["e1g1"] })];
    });

  // Still-winning blunder (+715 -> +264): rejected!
  assert.equal(
    await verifyArrowDuelPair({
      engine: makePairEngine(715, 264),
      decisionFen,
      blunderMove: "a2a3",
      expectedUserColor: "w"
    }),
    null
  );

  // Marginal non-decisive swing (+155 -> -77): rejected!
  assert.equal(
    await verifyArrowDuelPair({
      engine: makePairEngine(155, -77),
      decisionFen,
      blunderMove: "a2a3",
      expectedUserColor: "w"
    }),
    null
  );

  // Resistance blunder from slightly worse (-120 -> -520): accepted!
  const resistance = await verifyArrowDuelPair({
    engine: makePairEngine(-120, -520),
    decisionFen,
    blunderMove: "a2a3",
    expectedUserColor: "w"
  });
  assert.ok(resistance);
  assert.equal(resistance.bestMove, "e1g1");
  assert.equal(resistance.blunderMove, "a2a3");
});

test("extractGamePuzzles captures stalemate blunders, single-legal-reply blunders, and rejects garbage-time mate-in-1", async () => {
  // 1. Stalemate blunder from winning position: White plays Qg6?? stalemating Black's king on h8 instead of Qg7#
  const stalemateDecisionFen = "7k/8/5Q1K/8/8/8/8/8 w - - 0 60";
  const stalePlies = buildPliesFromStart(stalemateDecisionFen, [{ uci: "f6g6" }], 119);
  stalePlies[0]!.evalAfter = whiteCp(0, stalePlies[0]!.fenAfter);

  const stalemateEngine = createScriptedEngine((req) => {
    if (req.searchMoves?.[0] === "f6g6") {
      return [line(req.fen, "f6g6", whiteCp(0, req.fen), { pv: ["f6g6"] })];
    }
    return [line(req.fen, "f6g7", whiteMate(1, req.fen), { pv: ["f6g7"] })];
  });

  const staleResult = await extractGamePuzzles(
    {
      gameId: "stalemate-blunder",
      userColor: "w",
      plies: stalePlies,
      initialEval: whiteMate(1, stalemateDecisionFen)
    },
    stalemateEngine
  );
  assert.equal(staleResult.puzzles.length, 1);
  assert.equal(staleResult.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(staleResult.puzzles[0]!.momentKind, "own_blunder_punished");
  assert.equal(staleResult.puzzles[0]!.arrowDuel?.bestMove, "f6g7");
  assert.equal(staleResult.puzzles[0]!.arrowDuel?.blunderMove, "f6g6");
  assert.deepEqual(staleResult.puzzles[0]!.arrowDuel?.punishmentLine, []);
  assert.deepEqual(staleResult.puzzles[0]!.solutionMoves, ["f6g6"]);

  // 2. Garbage-time mate-in-1 (already forced Mate in 2 -> Mate in 1) is rejected!
  const garbageMateFen = "6k1/5ppp/6Q1/8/8/8/5PPP/6K1 b - - 0 74";
  const garbagePlies = buildPliesFromStart(garbageMateFen, [{ uci: "g8h8" }, { uci: "g6g7" }], 148);
  garbagePlies[0]!.evalAfter = whiteMate(1, garbagePlies[0]!.fenAfter);
  garbagePlies[1]!.evalAfter = whiteMate(0, garbagePlies[1]!.fenAfter);

  let garbageEngineCalls = 0;
  const garbageResult = await extractGamePuzzles(
    {
      gameId: "garbage-mate",
      userColor: "b",
      plies: garbagePlies,
      initialEval: whiteMate(2, garbageMateFen)
    },
    createScriptedEngine(() => {
      garbageEngineCalls += 1;
      return [];
    })
  );
  assert.equal(garbageResult.puzzles.length, 0);
  assert.equal(garbageEngineCalls, 0);

  // 3. Own blunder with only 1 legal opponent reply (Bayzoner m29: Qh5+?? -> gxh5) is captured as own_blunder_punished!
  // With White bishop on b3 covering g8, gxh5 is Black's sole legal reply to Qxh5+.
  const forcedReplyFen = "7k/6p1/6p1/7p/8/1B6/5PP1/5K1Q w - - 0 29";
  const forcedPlies = buildPliesFromStart(forcedReplyFen, [{ uci: "h1h5" }, { uci: "g6h5" }], 57);
  forcedPlies[0]!.evalAfter = whiteCp(55, forcedPlies[0]!.fenAfter);
  forcedPlies[1]!.evalAfter = whiteCp(55, forcedPlies[1]!.fenAfter);

  const forcedEngine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(forcedReplyFen)) {
      if (req.searchMoves?.[0] === "h1h5") {
        return [line(req.fen, "h1h5", whiteCp(55, req.fen), { pv: ["h1h5", "g6h5"] })];
      }
      return [line(req.fen, "b3c2", whiteCp(546, req.fen), { pv: ["b3c2"] })];
    }
    if (key === fenPositionKey(forcedPlies[0]!.fenAfter)) {
      return [line(req.fen, "g6h5", whiteCp(55, req.fen), { multipv: 1, pv: ["g6h5"] })];
    }
    return [line(req.fen, "f1g1", whiteCp(55, req.fen))];
  });

  const forcedResult = await extractGamePuzzles(
    {
      gameId: "forced-reply-blunder",
      userColor: "w",
      plies: forcedPlies,
      initialEval: whiteCp(546, forcedReplyFen)
    },
    forcedEngine
  );
  assert.equal(forcedResult.puzzles.length, 1);
  assert.equal(forcedResult.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(forcedResult.puzzles[0]!.momentKind, "own_blunder_punished");
  assert.equal(forcedResult.puzzles[0]!.arrowDuel?.bestMove, "b3c2");
  assert.equal(forcedResult.puzzles[0]!.arrowDuel?.blunderMove, "h1h5");
  assert.deepEqual(forcedResult.puzzles[0]!.arrowDuel?.punishmentLine, ["g6h5"]);
});

test("Move 23 missed unique tactic does not emit a duplicate Arrow Duel on the same decision position", async () => {
  // Real game Move 23 pattern: White plays a mistake (ply i) allowing Black's unique ...Rxe2.
  // Black instead plays ...Rxd1 (ply i+1), which mirrors the swing back to White (both Rxd1 & Bxd1 win).
  // Extraction must emit ONLY ONE puzzle for Black's decision: the Standard (`line`) puzzle.
  const beforeWhiteMoveFen = "3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/2R1R1K1 w - - 0 23";
  const plies = buildPliesFromStart(
    beforeWhiteMoveFen,
    [
      { uci: "c1d1" }, // White's mistake allowing ...Rxe2!
      { uci: "d2d1" }, // Black misses ...Rxe2 and plays ...Rxd1
      { uci: "e1d1" }  // White recaptures Rxd1
    ],
    45
  );
  // Before c1d1: White is winning (+600, so Black is -600).
  // After c1d1: Black jumps to -74 via unique ...Rxe2!
  // After d2d1: White jumps back to +674 via Rxd1 / Bxd1!
  plies[0]!.evalAfter = whiteCp(74, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(674, plies[1]!.fenAfter);
  plies[2]!.evalAfter = whiteCp(670, plies[2]!.fenAfter);

  const decisionFen = plies[0]!.fenAfter; // 3rb1k1/p5p1/2p1p3/5p1p/4p3/P3P1B1/1PPrBPPP/3RR1K1 b - -
  const afterRxd1 = plies[1]!.fenAfter;
  const boardAfterRxe2 = new Chess(decisionFen);
  boardAfterRxe2.move({ from: "d2", to: "e2" });
  const afterRxe2 = boardAfterRxe2.fen();

  const engine = createScriptedEngine((req) => {
    if (req.fen === decisionFen && req.searchMoves?.[0] === "d2d1") {
      return [line(req.fen, "d2d1", whiteCp(674, req.fen), { pv: ["d2d1", "e1d1", "d8d1", "e2d1"] })];
    }
    if (req.fen === decisionFen) {
      return [
        line(req.fen, "d2e2", whiteCp(74, req.fen), { multipv: 1, pv: ["d2e2", "e1e2", "d8d1"] }),
        line(req.fen, "d2d1", whiteCp(621, req.fen), { multipv: 2, pv: ["d2d1", "e1d1"] })
      ];
    }
    if (req.fen === afterRxe2) {
      return [
        line(req.fen, "e1e2", whiteCp(70, req.fen), { multipv: 1, pv: ["e1e2", "d8d1"] })
      ];
    }
    if (req.fen === afterRxd1) {
      // Multi-solution for White: both Rxd1 and Bxd1 win
      return [
        line(req.fen, "e1d1", whiteCp(674, req.fen), { multipv: 1, pv: ["e1d1", "d8d1", "e2d1"] }),
        line(req.fen, "e2d1", whiteCp(635, req.fen), { multipv: 2, pv: ["e2d1"] })
      ];
    }
    return [line(req.fen, "d8d1", whiteCp(70, req.fen), { pv: ["d8d1"] })];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "real-move-23-dedup",
      userColor: "b",
      plies,
      initialEval: whiteCp(600, beforeWhiteMoveFen)
    },
    engine
  );

  assert.equal(result.puzzles.length, 1);
  assert.equal(result.allCandidatePuzzles.length, 1);
  assert.equal(result.puzzles[0]!.puzzleKind, "line");
  assert.equal(result.puzzles[0]!.momentKind, "opponent_mistake_missed");
  assert.deepEqual(result.puzzles[0]!.solutionMoves.slice(0, 2), ["c1d1", "d2e2"]);
});

test("verifyArrowDuelPair runs losing-boundary matched-pair recheck and rejects inverted or still-lost duels", async () => {
  const decisionFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
  let sawRecheck = false;
  const engine = createScriptedEngine((req) => {
    if (req.searchMoves && req.searchMoves.length === 2) {
      sawRecheck = true;
      // Deeper matched-pair recheck reveals the "best" move is actually worse than the blunder (-771 vs -539)
      return [
        line(req.fen, "a2a3", whiteCp(-539, req.fen), { multipv: 1, pv: ["a2a3", "f6e4"] }),
        line(req.fen, "e1g1", whiteCp(-771, req.fen), { multipv: 2, pv: ["e1g1", "f6e4"] })
      ];
    }
    if (req.searchMoves?.[0] === "a2a3") {
      return [line(req.fen, "a2a3", whiteCp(-512, req.fen), { pv: ["a2a3", "f6e4"] })];
    }
    // Shallow pass falsely thought e1g1 was only -127
    return [line(req.fen, "e1g1", whiteCp(-127, req.fen), { pv: ["e1g1"] })];
  });

  const result = await verifyArrowDuelPair({
    engine,
    decisionFen,
    blunderMove: "a2a3",
    expectedUserColor: "w",
    limit: { depth: 16, nodes: 250_000 }
  });
  assert.equal(sawRecheck, true);
  assert.equal(result, null);
});

test("trimPunishmentLineToTacticalPayoff extends to ply 9 when a passed-pawn race promotes after a tempo move", () => {
  // Real djjdejd m38 endgame: a6 c5 bxc5 bxc5 a7 c4 Ke2 Kd4 a8=Q (promotion at ply 9)
  const fenAfter = "8/8/1pp1p3/P3p1p1/1P2kb2/8/8/5K2 w - - 0 39";
  const fullPv = ["a5a6", "c6c5", "b4c5", "b6c5", "a6a7", "c5c4", "f1e2", "e4d4", "a7a8q", "g5g4"];
  assert.deepEqual(trimPunishmentLineToTacticalPayoff(fenAfter, fullPv, 7), [
    "a5a6",
    "c6c5",
    "b4c5",
    "b6c5",
    "a6a7",
    "c5c4",
    "f1e2",
    "e4d4",
    "a7a8q"
  ]);
});

test("extractGamePuzzles falls back to Arrow Duel when own-move cookMate fails (non-unique forced mate)", async () => {
  // White misses a non-unique mate / blunders into a non-unique mate against themselves:
  // after blunder f2f3, Black has two equally forced mates (cookMate returns null -> falls back to Arrow Duel).
  const decisionFen = "rnbqkbnr/pppp1ppp/8/4p3/6P1/8/PPPPPP1P/RNBQKBNR w KQkq - 0 2";
  const plies = buildPliesFromStart(decisionFen, [{ uci: "f2f3" }, { uci: "d8h4" }], 3);
  plies[0]!.evalAfter = whiteMate(-1, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteMate(0, plies[1]!.fenAfter);

  const engine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(decisionFen)) {
      if (req.searchMoves?.[0] === "f2f3") {
        return [line(req.fen, "f2f3", whiteMate(-1, req.fen), { pv: ["f2f3", "d8h4"] })];
      }
      return [line(req.fen, "e2e4", whiteCp(0, req.fen), { pv: ["e2e4"] })];
    }
    // Non-unique mate in 2/1 response so cookMate rejects (returns null)
    return [
      line(req.fen, "d8h4", whiteMate(-2, req.fen), { multipv: 1, pv: ["d8h4"] }),
      line(req.fen, "f8e7", whiteMate(-2, req.fen), { multipv: 2, pv: ["f8e7"] })
    ];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "cookmate-fallback-ad",
      userColor: "w",
      plies,
      initialEval: whiteCp(0, decisionFen)
    },
    engine
  );
  assert.equal(result.puzzles.length, 1);
  assert.equal(result.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(result.puzzles[0]!.lengthTag, "oneMove");
  assert.equal(result.puzzles[0]!.arrowDuel?.bestMove, "e2e4");
  assert.equal(result.puzzles[0]!.arrowDuel?.blunderMove, "f2f3");
});

test("checkIfUserFoundLine handles immediate game-end after blunder and game-ending winning moves", async () => {
  // 1. User plays the winning move at startPlyIndex+1 and opponent resigns immediately -> found!
  const startFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 4 4";
  const plies = buildPliesFromStart(startFen, [{ uci: "f6e4" }, { uci: "c4f7" }], 8);
  const engine = createScriptedEngine((req) => [line(req.fen, "e8f7", whiteCp(500, req.fen))]);

  const foundOnResignation = await checkIfUserFoundLine({
    plies,
    startPlyIndex: 0,
    solutionMoves: ["c4f7", "e8f7", "f3e5"],
    winner: "w",
    gameResult: "1-0",
    engine
  });
  assert.equal(foundOnResignation, true);

  // 2. Game ends immediately after the blunder (no ply at startPlyIndex+1):
  // when the punisher won the game (e.g. blunderer resigned immediately), treat as punished (true);
  // otherwise (draw/unknown/opponent loss) treat as not found (false).
  const onePly = plies.slice(0, 1);
  assert.equal(
    await checkIfUserFoundLine({
      plies: onePly,
      startPlyIndex: 0,
      solutionMoves: ["c4f7", "e8f7", "f3e5"],
      winner: "w",
      gameResult: "1-0",
      engine
    }),
    true
  );
  assert.equal(
    await checkIfUserFoundLine({
      plies: onePly,
      startPlyIndex: 0,
      solutionMoves: ["c4f7", "e8f7", "f3e5"],
      winner: "w",
      gameResult: "0-1",
      engine
    }),
    false
  );
});

test("extractGamePuzzles spaces selected puzzles by user decision ply so adjacent line and arrow_duel decisions do not collide", async () => {
  // Ply 12 (Black blunder -> White line decision at ply 13) vs Ply 15 (White blunder -> White arrow_duel decision at ply 15):
  // decision plies are 13 and 15 (distance 2 < 6) -> only 1 puzzle should be selected!
  const startFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 4 4";
  const plies = buildPliesFromStart(
    startFen,
    [
      { uci: "f6e4" }, // ply 12: Black blunders -> White unique tactic at ply 13 (decision ply = 13)
      { uci: "d2d3" }, // ply 13: White misses tactic
      { uci: "e4f6" }, // ply 14: Black retreats
      { uci: "c4f7" }, // ply 15: White blunders bishop (decision ply = 15, only 2 plies after decision ply 13!)
      { uci: "e8f7" }  // ply 16: Black recaptures
    ],
    12
  );
  plies[0]!.evalAfter = whiteCp(500, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(0, plies[1]!.fenAfter);
  plies[2]!.evalAfter = whiteCp(0, plies[2]!.fenAfter);
  plies[3]!.evalAfter = whiteCp(-500, plies[3]!.fenAfter);
  plies[4]!.evalAfter = whiteCp(-500, plies[4]!.fenAfter);

  const afterBxf7 = new Chess(plies[0]!.fenAfter);
  afterBxf7.move({ from: "c4", to: "f7" });
  const afterKxf7 = new Chess(afterBxf7.fen());
  afterKxf7.move({ from: "e8", to: "f7" });
  const afterNxe5 = new Chess(afterKxf7.fen());
  afterNxe5.move({ from: "f3", to: "e5" });

  const engine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(plies[0]!.fenAfter)) {
      return [
        line(req.fen, "c4f7", whiteCp(520, req.fen), { multipv: 1, pv: ["c4f7", "e8f7", "f3e5"] }),
        line(req.fen, "d2d3", whiteCp(10, req.fen), { multipv: 2, pv: ["d2d3"] })
      ];
    }
    if (key === fenPositionKey(afterBxf7.fen())) {
      return [line(req.fen, "e8f7", whiteCp(520, req.fen), { multipv: 1, pv: ["e8f7", "f3e5"] })];
    }
    if (key === fenPositionKey(afterKxf7.fen())) {
      return [
        line(req.fen, "f3e5", whiteCp(520, req.fen), { multipv: 1, pv: ["f3e5"] }),
        line(req.fen, "d2d3", whiteCp(10, req.fen), { multipv: 2, pv: ["d2d3"] })
      ];
    }
    if (key === fenPositionKey(afterNxe5.fen())) {
      return [line(req.fen, "f7e8", whiteCp(520, req.fen), { multipv: 1, pv: ["f7e8"] })];
    }
    if (key === fenPositionKey(plies[3]!.fenBefore)) {
      if (req.searchMoves?.[0] === "c4f7") {
        return [line(req.fen, "c4f7", whiteCp(-500, req.fen), { pv: ["c4f7", "e8f7"] })];
      }
      return [line(req.fen, "e1g1", whiteCp(20, req.fen), { pv: ["e1g1"] })];
    }
    if (key === fenPositionKey(plies[3]!.fenAfter)) {
      return [
        line(req.fen, "e8f7", whiteCp(-500, req.fen), { multipv: 1, pv: ["e8f7"] }),
        line(req.fen, "e8e7", whiteCp(-490, req.fen), { multipv: 2, pv: ["e8e7"] })
      ];
    }
    return [line(req.fen, "d2d3", whiteCp(0, req.fen), { pv: ["d2d3"] })];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "decision-ply-spacing",
      userColor: "w",
      plies,
      initialEval: whiteCp(0, startFen)
    },
    engine
  );
  assert.ok(result.allCandidatePuzzles.length >= 2, "Expected both candidates before spacing filter");
  assert.equal(result.puzzles.length, 1, "Expected decision-ply spacing to keep only one puzzle");
});

test("verifyArrowDuelPair runs matched-pair deeper recheck for marginal 0.45-only duels and fails closed if recheck drops below threshold", async () => {
  const decisionFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
  let sawRecheck = false;
  const engine = createScriptedEngine((req) => {
    if (req.searchMoves && req.searchMoves.length === 2) {
      sawRecheck = true;
      // Deeper matched-pair search narrows +184/-69 to +171/-22 (193 cp < 200 cp min swing) -> reject!
      return [
        line(req.fen, "e1g1", whiteCp(171, req.fen), { multipv: 1, pv: ["e1g1"] }),
        line(req.fen, "a2a3", whiteCp(-22, req.fen), { multipv: 2, pv: ["a2a3", "f6e4"] })
      ];
    }
    if (req.searchMoves?.[0] === "a2a3") {
      return [line(req.fen, "a2a3", whiteCp(-69, req.fen), { pv: ["a2a3", "f6e4"] })];
    }
    // Shallow pass: +184 vs -69 (gap 253 cp, wcGap ~0.46 -> passes ONLY via 0.45 branch!)
    return [line(req.fen, "e1g1", whiteCp(184, req.fen), { pv: ["e1g1"] })];
  });

  const result = await verifyArrowDuelPair({
    engine,
    decisionFen,
    blunderMove: "a2a3",
    expectedUserColor: "w",
    limit: { depth: 16, nodes: 250_000 }
  });
  assert.equal(sawRecheck, true);
  assert.equal(result, null);
});

test("checkIfUserFoundLine does not count a non-mate winning move as finding a mate-in-1", async () => {
  // White has Qxf7# (mate in 1) after Black's blunder (a7a6), but plays Qf3 (merely +600 cp) instead!
  const startFen = "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3";
  const plies = buildPliesFromStart(startFen, [{ uci: "a7a6" }, { uci: "h5f3" }], 6);
  const mateBoard = new Chess(plies[0]!.fenAfter);
  mateBoard.move({ from: "h5", to: "f7" });
  const engine = createScriptedEngine((req) => {
    if (fenPositionKey(req.fen) === fenPositionKey(plies[1]!.fenAfter)) {
      return [line(req.fen, "f8g7", whiteCp(600, req.fen))];
    }
    return [line(req.fen, "e8e7", whiteMate(0, req.fen))];
  });

  const found = await checkIfUserFoundLine({
    plies,
    startPlyIndex: 0,
    solutionMoves: ["h5f7"],
    winner: "w",
    gameResult: "1-0",
    engine
  });
  assert.equal(found, false);
});

test("extractGamePuzzles does not label a final-ply own blunder with no opponent reply as escaped", async () => {
  // Real AntonMel13 pattern: user blunders on the final ply of the game and opponent flags immediately (1-0)
  // without playing any reply. The puzzle is kept, and must NOT be labeled *_escaped ("Opponent missed punishment").
  const decisionFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
  const plies = buildPliesFromStart(decisionFen, [{ uci: "c4f7" }], 11);
  plies[0]!.evalAfter = whiteCp(-450, plies[0]!.fenAfter);

  const engine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(decisionFen)) {
      if (req.searchMoves?.[0] === "c4f7") {
        return [line(req.fen, "c4f7", whiteCp(-450, req.fen), { pv: ["c4f7", "e8f7"] })];
      }
      return [line(req.fen, "e1g1", whiteCp(20, req.fen), { pv: ["e1g1"] })];
    }
    if (key === fenPositionKey(plies[0]!.fenAfter)) {
      return [
        line(req.fen, "e8f7", whiteCp(-450, req.fen), { multipv: 1, pv: ["e8f7"] }),
        line(req.fen, "e8e7", whiteCp(-440, req.fen), { multipv: 2, pv: ["e8e7"] })
      ];
    }
    return [line(req.fen, "d2d3", whiteCp(-450, req.fen))];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "final-ply-opponent-flag",
      userColor: "w",
      plies,
      gameResult: "1-0",
      initialEval: whiteCp(20, decisionFen)
    },
    engine
  );
  assert.equal(result.puzzles.length, 1);
  assert.equal(result.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(result.puzzles[0]!.momentKind, "own_blunder_punished");
});

test("extractGamePuzzles preserves intrinsic caliberScore on stretch puzzles instead of permanently penalizing them", async () => {
  const decisionFen = "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4";
  const plies = buildPliesFromStart(decisionFen, [{ uci: "c4f7" }, { uci: "e8f7" }], 11);
  plies[0]!.evalAfter = whiteCp(-450, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(-450, plies[1]!.fenAfter);

  const makeEngine = () =>
    createScriptedEngine((req) => {
      const key = fenPositionKey(req.fen);
      if (key === fenPositionKey(decisionFen)) {
        if (req.searchMoves?.[0] === "c4f7") {
          return [line(req.fen, "c4f7", whiteCp(-450, req.fen), { pv: ["c4f7", "e8f7"] })];
        }
        return [line(req.fen, "e1g1", whiteCp(20, req.fen), { pv: ["e1g1"] })];
      }
      if (key === fenPositionKey(plies[0]!.fenAfter)) {
        return [
          line(req.fen, "e8f7", whiteCp(-450, req.fen), { multipv: 1, pv: ["e8f7"] }),
          line(req.fen, "e8e7", whiteCp(-440, req.fen), { multipv: 2, pv: ["e8e7"] })
        ];
      }
      return [line(req.fen, "d2d3", whiteCp(-450, req.fen))];
    });

  const baseline = await extractGamePuzzles(
    {
      gameId: "intrinsic-caliber-base",
      userColor: "w",
      plies,
      initialEval: whiteCp(20, decisionFen)
    },
    makeEngine(),
    { estimateDifficulty: true }
  );
  const lowRatingRun = await extractGamePuzzles(
    {
      gameId: "intrinsic-caliber-stretch",
      userColor: "w",
      plies,
      initialEval: whiteCp(20, decisionFen)
    },
    makeEngine(),
    { estimateDifficulty: true, userRating: 800 }
  );

  assert.equal(baseline.puzzles.length, 1);
  assert.equal(lowRatingRun.puzzles.length, 1);
  assert.ok(
    (lowRatingRun.puzzles[0]!.estimatedRating ?? 0) > 1100,
    "expected puzzle rating to exceed userRating + 300 so stretch ranking path runs"
  );
  assert.equal(
    lowRatingRun.puzzles[0]!.caliberScore,
    baseline.puzzles[0]!.caliberScore,
    "stretch ranking penalty must not permanently mutate persisted caliberScore"
  );
});

test("checkIfUserFoundLine lazily skips target-board Stockfish search on exact match and immediate resignation, and respects AbortSignal", async () => {
  const board = new Chess();
  board.move("e4");
  const fenAfterBlunder = board.fen();
  board.move("e5");
  const fenAfterExact = board.fen();

  const plies: GamePlyEvalInput[] = [
    {
      ply: 1,
      san: "e4",
      uci: "e2e4",
      fenBefore: new Chess().fen(),
      fenAfter: fenAfterBlunder,
      evalAfter: whiteCp(-300, fenAfterBlunder)
    },
    {
      ply: 2,
      san: "e5",
      uci: "e7e5",
      fenBefore: fenAfterBlunder,
      fenAfter: fenAfterExact,
      evalAfter: whiteCp(-300, fenAfterExact)
    }
  ];

  let engineCalls = 0;
  const countingEngine: PuzzleExtractionEngine = {
    async analyze() {
      engineCalls += 1;
      return [
        {
          multipv: 1,
          depth: 12,
          move: "g1f3",
          score: whiteCp(-300, fenAfterExact),
          pv: ["g1f3"]
        }
      ];
    }
  };

  // Exact match must return true with ZERO engine calls
  const foundExact = await checkIfUserFoundLine({
    engine: countingEngine,
    plies,
    startPlyIndex: 0,
    solutionMoves: ["e7e5"],
    winner: "b"
  });
  assert.equal(foundExact, true);
  assert.equal(engineCalls, 0);

  // Immediate resignation after blunder (no ply 2) must return true with ZERO engine calls
  const foundResign = await checkIfUserFoundLine({
    engine: countingEngine,
    plies: [plies[0]!],
    startPlyIndex: 0,
    solutionMoves: ["e7e5"],
    winner: "b",
    gameResult: "0-1"
  });
  assert.equal(foundResign, true);
  assert.equal(engineCalls, 0);

  // Pre-aborted signal must still reject even on exact match
  const abortController = new AbortController();
  abortController.abort();
  await assert.rejects(
    () =>
      checkIfUserFoundLine({
        engine: countingEngine,
        plies,
        startPlyIndex: 0,
        solutionMoves: ["e7e5"],
        winner: "b",
        signal: abortController.signal
      }),
    (err: unknown) => err instanceof Error && err.name === "AbortError"
  );
  assert.equal(engineCalls, 0);
});

test("extractGamePuzzles uses MultiPV=2 in getNextMoves and reuses cookMate root search on own-blunder mate fallback", async () => {
  // Position where White blunders into a non-unique forced mate for Black:
  // cookMate searches the root once via getNextMoves, rejects due to 2nd winning mate move,
  // and falls through to own_blunder Arrow Duel — must NOT re-search the root!
  const beforeFen = "6k1/5ppp/8/8/8/8/rr3PPP/3R2K1 w - - 0 1";
  const blunderBoard = new Chess(beforeFen);
  blunderBoard.move("Rd2"); // allows Ra1+ and Rb1+ (non-unique mate)
  const afterFen = blunderBoard.fen();

  const rootSearchCalls: Array<{ multiPv?: number; nodes?: number | undefined }> = [];
  const stubEngine: PuzzleExtractionEngine = {
    async analyze(req) {
      if (req.fen === afterFen && req.multiPv && req.multiPv >= 2) {
        rootSearchCalls.push({ multiPv: req.multiPv, nodes: req.nodes });
        return [
          {
            multipv: 1,
            depth: 16,
            move: "a2a1",
            score: { kind: "mate", sideToMoveMate: 2, whiteMate: -2 },
            pv: ["a2a1", "d2d1", "a1d1"]
          },
          {
            multipv: 2,
            depth: 16,
            move: "b2b1",
            score: { kind: "mate", sideToMoveMate: 2, whiteMate: -2 },
            pv: ["b2b1", "d2d1", "b1d1"]
          }
        ];
      }
      return [
        {
          multipv: 1,
          depth: 16,
          move: "d1d8",
          score: whiteCp(20, req.fen),
          pv: ["d1d8"]
        }
      ];
    }
  };

  await extractGamePuzzles(
    {
      gameId: "cookmate-root-reuse",
      userColor: "w",
      plies: [
        {
          ply: 1,
          san: "Rd2",
          uci: "d1d2",
          fenBefore: beforeFen,
          fenAfter: afterFen,
          evalAfter: { kind: "mate", sideToMoveMate: 2, whiteMate: -2 }
        }
      ],
      initialEval: whiteCp(20, beforeFen)
    },
    stubEngine,
    {
      deepLimit: { depth: 16, nodes: 250_000 },
      estimateDifficulty: false
    }
  );

  assert.equal(rootSearchCalls.length, 1, "mate fallback must reuse cookMate root getNextMoves result");
  assert.equal(rootSearchCalls[0]?.multiPv, 2, "getNextMoves must request multiPv: 2");
  assert.equal(rootSearchCalls[0]?.nodes, 150_000, "getNextMoves must apply matched 0.6x node budget");
});

test("#871: isValidAttack guards missing second line by legalMoveCount, user-side multi-route missed mate falls through to Arrow Duel, and 0.32-0.40 playable->losing collapse is extracted", async () => {
  // 1.5: Missing MultiPV line (`!second`) is rejected when legalMoveCount > 1, accepted only when forced (<= 1).
  assert.equal(isValidAttack({ move: "e2e4", score: cpScore(400) }, undefined, 2), false);
  assert.equal(isValidAttack({ move: "e2e4", score: cpScore(400) }, undefined, 1), true);

  // 1.1: User-side multi-route missed mate from equal position (prevScore <= +300) falls through
  // to opponent_blunder_missed Arrow Duel when user plays a move that drops below +200.
  const startFen = "4k3/6pp/8/8/8/8/4Q1PP/3R2K1 b - - 0 1";
  const missedPlies = buildPliesFromStart(startFen, [
    { uci: "e8f8" }, // opponent blunders into multi-route mate (Rd8+ and Qe8+ / Qf3+)
    { uci: "g1h1" }  // user misses mate and drops to 0.0
  ]);
  missedPlies[0]!.evalAfter = whiteMate(2, missedPlies[0]!.fenAfter);
  missedPlies[1]!.evalAfter = whiteCp(20, missedPlies[1]!.fenAfter);

  const missedMateEngine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(missedPlies[0]!.fenAfter)) {
      if (req.searchMoves?.[0] === "g1h1") {
        return [line(req.fen, "g1h1", whiteCp(20, req.fen), { pv: ["g1h1", "f8f7"] })];
      }
      // Two mating moves -> cookMate rejects -> falls through to Arrow Duel!
      return [
        line(req.fen, "d1d8", whiteMate(2, req.fen), { multipv: 1, pv: ["d1d8", "f8f7", "e2e8"] }),
        line(req.fen, "e2e6", whiteMate(2, req.fen), { multipv: 2, pv: ["e2e6", "g7g6", "d1d8"] })
      ];
    }
    return [line(req.fen, "f8f7", whiteCp(20, req.fen), { pv: ["f8f7"] })];
  });

  const missedRes = await extractGamePuzzles(
    {
      gameId: "user-missed-multi-mate",
      userColor: "w",
      plies: missedPlies,
      initialEval: whiteCp(30, startFen)
    },
    missedMateEngine
  );
  assert.equal(missedRes.puzzles.length, 1);
  assert.equal(missedRes.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(missedRes.puzzles[0]!.momentKind, "opponent_blunder_missed");
  assert.equal(missedRes.puzzles[0]!.arrowDuel?.bestMove, "d1d8");
  assert.equal(missedRes.puzzles[0]!.arrowDuel?.blunderMove, "g1h1");

  // 1.2: Playable -> losing collapse in 0.32..0.40 win-chance swing band (0.0 -> -2.2, Δwc = 0.384)
  const midFen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
  const collapsePlies = buildPliesFromStart(midFen, [{ uci: "f3e5" }, { uci: "c6e5" }]);
  collapsePlies[0]!.evalAfter = whiteCp(-220, collapsePlies[0]!.fenAfter);
  collapsePlies[1]!.evalAfter = whiteCp(-220, collapsePlies[1]!.fenAfter);

  const collapseEngine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === fenPositionKey(midFen)) {
      if (req.searchMoves?.[0] === "f3e5") {
        return [line(req.fen, "f3e5", whiteCp(-220, req.fen), { pv: ["f3e5", "c6e5"] })];
      }
      return [
        line(req.fen, "f1b5", whiteCp(10, req.fen), { multipv: 1, pv: ["f1b5", "a7a6"] }),
        line(req.fen, "f3e5", whiteCp(-220, req.fen), { multipv: 2, pv: ["f3e5", "c6e5"] })
      ];
    }
    if (key === fenPositionKey(collapsePlies[0]!.fenAfter)) {
      return [
        line(req.fen, "c6e5", whiteCp(-220, req.fen), { multipv: 1, pv: ["c6e5", "d2d4", "e5g6"] }),
        line(req.fen, "d7d6", whiteCp(-10, req.fen), { multipv: 2, pv: ["d7d6"] })
      ];
    }
    return [line(req.fen, "d2d4", whiteCp(-220, req.fen))];
  });

  const collapseRes = await extractGamePuzzles(
    {
      gameId: "playable-to-losing-038",
      userColor: "w",
      plies: collapsePlies,
      initialEval: whiteCp(10, midFen)
    },
    collapseEngine
  );
  assert.equal(collapseRes.puzzles.length, 1);
  assert.equal(collapseRes.puzzles[0]!.puzzleKind, "arrow_duel");
  assert.equal(collapseRes.puzzles[0]!.arrowDuel?.bestMove, "f1b5");
  assert.equal(collapseRes.puzzles[0]!.arrowDuel?.blunderMove, "f3e5");
});

test("#871 1.3 + #875 2.5 + #881: delayed-exposure ply-2 lookback, stalemate non-empty tags, and Pass-2 blunder score reuse", async () => {
  // 1.3: Pass-1 depth-10 missed blunder at ply 1 (eval stayed 0.0), then surfaced at ply 3 (0.0 -> -4.5),
  // where deep Pass-2 sees ply 3 was ALREADY lost (-4.0 even for bestMove) -> lookback catches ply 1!
  const fen0 = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
  const plies = buildPliesFromStart(fen0, [
    { uci: "f3e5" }, // ply 1 (index 0): actual blunder, but Pass-1 missed it (0.0)
    { uci: "d8e7" }, // ply 2 (index 1): Pass-1 still says 0.0
    { uci: "d2d3" }, // ply 3 (index 2): Pass-1 finally sees -450 cp
    { uci: "c6e5" }  // ply 4 (index 3)
  ]);
  plies[0]!.evalAfter = whiteCp(0, plies[0]!.fenAfter);
  plies[1]!.evalAfter = whiteCp(0, plies[1]!.fenAfter);
  plies[2]!.evalAfter = whiteCp(-450, plies[2]!.fenAfter);
  plies[3]!.evalAfter = whiteCp(-450, plies[3]!.fenAfter);

  const lookbackEngine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    // Ply 3 decisionFen: ALREADY lost even for bestMove (-400 cp) -> rejects as best_already_losing!
    if (key === fenPositionKey(plies[2]!.fenBefore)) {
      return [line(req.fen, "e5f3", whiteCp(-400, req.fen), { pv: ["e5f3", "e7e4"] })];
    }
    if (key === fenPositionKey(plies[2]!.fenAfter)) {
      return [
        line(req.fen, "c6e5", whiteCp(-450, req.fen), { multipv: 1, pv: ["c6e5"] }),
        line(req.fen, "e7e5", whiteCp(-430, req.fen), { multipv: 2, pv: ["e7e5"] })
      ];
    }
    // Ply 1 (lookback index 0) decisionFen: f1b5 is +20, f3e5 is -320 -> caught by lookback!
    if (key === fenPositionKey(plies[0]!.fenBefore)) {
      if (req.searchMoves?.[0] === "f3e5") {
        return [line(req.fen, "f3e5", whiteCp(-320, req.fen), { pv: ["f3e5", "c6e5", "d2d4"] })];
      }
      return [line(req.fen, "f1b5", whiteCp(20, req.fen), { pv: ["f1b5", "a7a6"] })];
    }
    if (key === fenPositionKey(plies[0]!.fenAfter)) {
      return [line(req.fen, "c6e5", whiteCp(-320, req.fen), { pv: ["c6e5", "d2d4", "e5g6"] })];
    }
    return [line(req.fen, "d2d4", whiteCp(-320, req.fen))];
  });

  const lbRes = await extractGamePuzzles(
    {
      gameId: "delayed-exposure-lookback",
      userColor: "w",
      plies,
      initialEval: whiteCp(20, fen0)
    },
    lookbackEngine
  );
  assert.equal(lbRes.puzzles.length, 1);
  assert.equal(lbRes.puzzles[0]!.ply, 1, "Lookback must attribute the puzzle to ply 1 (the true blunder)");
  assert.equal(lbRes.puzzles[0]!.arrowDuel?.bestMove, "f1b5");
  assert.equal(lbRes.puzzles[0]!.arrowDuel?.blunderMove, "f3e5");

  // #875 2.5: Stalemate Arrow Duel produces non-empty themes (endgame + oneMove)
  const stalemateDecisionFen = "7k/8/5Q1K/8/8/8/8/8 w - - 0 60";
  const stalePlies = buildPliesFromStart(stalemateDecisionFen, [{ uci: "f6g6" }], 119);
  stalePlies[0]!.evalAfter = whiteCp(0, stalePlies[0]!.fenAfter);
  const stalemateEngine = createScriptedEngine((req) => {
    if (req.searchMoves?.[0] === "f6g6") {
      return [line(req.fen, "f6g6", whiteCp(0, req.fen), { pv: ["f6g6"] })];
    }
    return [line(req.fen, "f6g7", whiteMate(1, req.fen), { pv: ["f6g7"] })];
  });
  const staleRes = await extractGamePuzzles(
    {
      gameId: "stalemate-tags",
      userColor: "w",
      plies: stalePlies,
      timeControl: "300+0",
      initialEval: whiteMate(1, stalemateDecisionFen)
    },
    stalemateEngine
  );
  assert.equal(staleRes.puzzles.length, 1);
  assert.ok(staleRes.puzzles[0]!.themes.length > 0, "Stalemate Arrow Duel must have non-empty themes");
  assert.ok(staleRes.puzzles[0]!.themes.includes("endgame"));
});

test("extractGamePuzzles rates selected deferredTail candidates when runnerUp displaces cluster leader (unseen holdout XZG74i6G regression)", async () => {
  // 6-ply legal game where White blunders at plies 1, 3, and 5:
  // - ply 3 has the highest caliberScore -> Cluster 1 leader
  // - ply 1 (|3 - 1| = 2 < 4) is within PRECLUSTER_RUNNERUP_CALIBER_GAP -> Cluster 1 runnerUp
  // - ply 5 (|3 - 5| = 2 < 4) matches Cluster 1 when runnerUp is taken -> pushed to deferredTail (unrated)
  // After difficulty rating (userRating = 1100), ply 3 rates above the stretch threshold while ply 1
  // rates in-band, so ply 1 outranks ply 3, skipping ply 3 and freeing ply 5 (|5 - 1| = 4 >= 4)
  // to be selected into result.puzzles. Every selected puzzle must still be difficulty-rated.
  const b = new Chess();
  const moveDefs: Array<{ san: string; uci: string; evalAfterCp: number }> = [
    { san: "g4", uci: "g2g4", evalAfterCp: -520 },
    { san: "e6", uci: "e7e6", evalAfterCp: 30 },
    { san: "f3", uci: "f2f3", evalAfterCp: -560 },
    { san: "a6", uci: "a7a6", evalAfterCp: 10 },
    { san: "h4", uci: "h2h4", evalAfterCp: -420 },
    { san: "d5", uci: "d7d5", evalAfterCp: -420 }
  ];

  const plies: GamePlyEvalInput[] = [];
  for (let i = 0; i < moveDefs.length; i += 1) {
    const m = moveDefs[i]!;
    const fenBefore = b.fen();
    b.move(m.san);
    const fenAfter = b.fen();
    plies.push({
      ply: i + 1,
      san: m.san,
      uci: m.uci,
      fenBefore,
      fenAfter,
      evalAfter: whiteCp(m.evalAfterCp, fenAfter)
    });
  }

  const keyBefore1 = fenPositionKey(plies[0]!.fenBefore);
  const keyAfter1 = fenPositionKey(plies[0]!.fenAfter);
  const keyBefore3 = fenPositionKey(plies[2]!.fenBefore);
  const keyAfter3 = fenPositionKey(plies[2]!.fenAfter);
  const keyBefore5 = fenPositionKey(plies[4]!.fenBefore);
  const keyAfter5 = fenPositionKey(plies[4]!.fenAfter);

  const engine = createScriptedEngine((req) => {
    const key = fenPositionKey(req.fen);
    if (key === keyBefore1) {
      return [
        line(req.fen, "e2e4", whiteCp(30, req.fen), { multipv: 1, pv: ["e2e4", "e7e5"] }),
        line(req.fen, "d2d4", whiteCp(20, req.fen), { multipv: 2, pv: ["d2d4", "d7d5"] })
      ];
    }
    if (key === keyAfter1) {
      return [
        line(req.fen, "d7d5", whiteCp(-520, req.fen), { multipv: 1, pv: ["d7d5"] }),
        line(req.fen, "a7a6", whiteCp(120, req.fen), { multipv: 2, pv: ["a7a6"] })
      ];
    }
    if (key === keyBefore3) {
      return [
        line(req.fen, "e2e4", whiteCp(40, req.fen), { multipv: 1, pv: ["e2e4", "d7d5"] }),
        line(req.fen, "d2d4", whiteCp(30, req.fen), { multipv: 2, pv: ["d2d4", "d7d5"] })
      ];
    }
    if (key === keyAfter3) {
      const deep = (req.nodes ?? 0) >= 128000 || (req.depth ?? 0) >= 10;
      const best = deep ? "b8c6" : "h7h6";
      const bestCp = deep ? -560 : 20;
      return [
        line(req.fen, best, whiteCp(bestCp, req.fen), { multipv: 1, pv: [best] }),
        line(req.fen, "a7a6", whiteCp(-540, req.fen), { multipv: 2, pv: ["a7a6"] })
      ];
    }
    if (key === keyBefore5) {
      return [
        line(req.fen, "e2e4", whiteCp(20, req.fen), { multipv: 1, pv: ["e2e4", "d7d5"] }),
        line(req.fen, "d2d4", whiteCp(15, req.fen), { multipv: 2, pv: ["d2d4", "d7d5"] })
      ];
    }
    if (key === keyAfter5) {
      return [
        line(req.fen, "d8h4", whiteCp(-420, req.fen), { multipv: 1, pv: ["d8h4", "h1h4"] }),
        line(req.fen, "c7c5", whiteCp(-400, req.fen), { multipv: 2, pv: ["c7c5"] })
      ];
    }
    return [line(req.fen, "a2a3", whiteCp(0, req.fen))];
  });

  const result = await extractGamePuzzles(
    {
      gameId: "deferred-tail-selected-rating",
      userColor: "w",
      plies,
      initialEval: whiteCp(30, plies[0]!.fenBefore)
    },
    engine,
    { estimateDifficulty: true, userRating: 1100, maxPuzzlesPerGame: 4 }
  );

  assert.equal(result.allCandidatePuzzles.length, 3, "Expected all 3 candidate blunders (plies 1, 3, 5)");
  assert.deepEqual(
    result.puzzles.map((p) => p.ply).sort((a, b) => a - b),
    [1, 5],
    `Expected runnerUp ply 1 to displace leader ply 3 and free deferredTail ply 5, got plies=${JSON.stringify(result.puzzles.map((p) => p.ply))}`
  );
  for (const puzzle of result.puzzles) {
    assert.ok(
      typeof puzzle.estimatedRating === "number" && Number.isFinite(puzzle.estimatedRating),
      `Expected every selected puzzle (ply=${puzzle.ply}) to have a finite estimatedRating when estimateDifficulty: true`
    );
    assert.ok(
      puzzle.ratingSource !== undefined,
      `Expected every selected puzzle (ply=${puzzle.ply}) to have a ratingSource when estimateDifficulty: true`
    );
    const matchingCandidate = result.allCandidatePuzzles.find((c) => c.ply === puzzle.ply);
    assert.equal(
      matchingCandidate?.estimatedRating,
      puzzle.estimatedRating,
      `Expected allCandidatePuzzles entry for ply=${puzzle.ply} to stay in sync with puzzles`
    );
    assert.equal(
      matchingCandidate?.ratingSource,
      puzzle.ratingSource,
      `Expected allCandidatePuzzles ratingSource for ply=${puzzle.ply} to stay in sync with puzzles`
    );
  }
  const displacedLeader = result.allCandidatePuzzles.find((c) => c.ply === 3);
  const selectedRunnerUp = result.puzzles.find((p) => p.ply === 1);
  assert.ok(
    displacedLeader?.estimatedRating !== undefined &&
      selectedRunnerUp?.estimatedRating !== undefined &&
      displacedLeader.estimatedRating > selectedRunnerUp.estimatedRating,
    `Expected displaced leader ply 3 (${displacedLeader?.estimatedRating}) to rate harder than runnerUp ply 1 (${selectedRunnerUp?.estimatedRating})`
  );
});
