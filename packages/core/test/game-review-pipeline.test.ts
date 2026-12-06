import assert from "node:assert/strict";
import test from "node:test";
import {
  UciEngineArbiter,
  applyPass2ReviewUpdates,
  importPgnBatch,
  runFullGameReviewPipeline,
  type ExtractGamePuzzlesResult,
  type GameReviewReport,
  type UciEngineTransport
} from "../src/index.ts";

class ScriptedUciTransport implements UciEngineTransport {
  private listeners = new Set<(line: string) => void>();
  private currentFen = "";
  private readonly responder: (fen: string, goCommand: string) => string[];

  constructor(responder: (fen: string, goCommand: string) => string[]) {
    this.responder = responder;
  }

  async start(): Promise<void> {}

  send(command: string): void {
    const trimmed = command.trim();
    if (trimmed === "uci") {
      queueMicrotask(() => this.emit("uciok"));
      return;
    }
    if (trimmed === "isready") {
      queueMicrotask(() => this.emit("readyok"));
      return;
    }
    if (trimmed.startsWith("position fen ")) {
      this.currentFen = trimmed.slice("position fen ".length);
      return;
    }
    if (trimmed.startsWith("go ")) {
      const fen = this.currentFen;
      queueMicrotask(() => {
        const lines = this.responder(fen, trimmed);
        for (const line of lines) {
          this.emit(line);
        }
      });
    }
  }

  onLine(listener: (line: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  terminate(): void {
    this.listeners.clear();
  }

  private emit(line: string): void {
    for (const listener of [...this.listeners]) {
      listener(line);
    }
  }
}

test("Wave 1 end-to-end pipeline: importPgnBatch -> UciEngineArbiter -> Pass-1 -> Puzzle Extraction", async () => {
  // Fool's mate variant where White blunders 2. g4?? allowing 2...Qh4#
  const pgn = [
    '[Event "Live Chess"]',
    '[Site "https://www.chess.com/game/live/123456789"]',
    '[White "HeroUser"]',
    '[Black "VillainUser"]',
    '[Result "0-1"]',
    '[TimeControl "300+0"]',
    '[ECO "A00"]',
    "",
    "1. f3 {[%clk 0:04:58]} e5 {[%clk 0:04:57]} 2. g4 {[%clk 0:04:50]} Qh4# {[%clk 0:04:48]} 0-1"
  ].join("\n");

  const imported = importPgnBatch(pgn, { preferredUsernames: ["herouser"] });
  assert.equal(imported.games.length, 1);
  const game = imported.games[0]!;
  assert.equal(game.userColor, "w");
  assert.equal(game.id, "https://www.chess.com/game/live/123456789");

  const transport = new ScriptedUciTransport((fen, goCmd) => {
    // Position before White's 2. g4?? blunder
    if (fen.startsWith("rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w")) {
      if (goCmd.includes("searchmoves g2g4")) {
        return [
          "info depth 18 multipv 1 score mate -1 nodes 10000 pv g2g4 d8h4",
          "bestmove g2g4"
        ];
      }
      return [
        "info depth 18 multipv 1 score cp 10 nodes 12000 pv e2e4 b8c6",
        "info depth 18 multipv 2 score cp -5 nodes 12000 pv d2d4 e5d4",
        "bestmove e2e4"
      ];
    }
    // Position right after 2. g4?? (Black to mate with Qh4#)
    if (fen.startsWith("rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b")) {
      return [
        "info depth 18 multipv 1 score mate 1 nodes 8000 pv d8h4",
        "info depth 18 multipv 2 score cp 100 nodes 8000 pv b8c6",
        "bestmove d8h4"
      ];
    }
    // Starting / ply 1 positions: roughly equal
    return [
      "info depth 12 multipv 1 score cp 0 nodes 5000 pv e2e4 e7e5",
      "bestmove e2e4"
    ];
  });

  const arbiter = new UciEngineArbiter(transport);
  let pass1Seen = false;
  const result = await runFullGameReviewPipeline({
    gameId: game.id,
    pgn: game.pgn,
    userColor: game.userColor,
    engine: arbiter,
    onPass1Complete: (report) => {
      pass1Seen = report.isComplete;
    }
  });
  arbiter.terminate();

  assert.equal(pass1Seen, true);
  assert.equal(result.report.isComplete, true);
  assert.equal(result.report.plies.length, 4);
  assert.equal(result.report.plies[2]?.uci, "g2g4");
  assert.equal(result.report.plies[2]?.classification, "blunder");
  assert.equal(result.puzzles.length, 1);

  const puzzle = result.puzzles[0]!;
  assert.equal(puzzle.puzzleKind, "arrow_duel");
  assert.equal(puzzle.momentKind, "own_mistake_punished");
  assert.equal(puzzle.arrowDuel?.bestMove, "e2e4");
  assert.equal(puzzle.arrowDuel?.blunderMove, "g2g4");
  assert.deepEqual(puzzle.arrowDuel?.punishmentLine, ["d8h4"]);
  assert.ok(puzzle.themes.includes("mateIn1"));
  assert.ok(result.deepVerifiedPlies.includes(3));
  // Default bookMaxPly: 8 classifies equal early ECO moves as book without masking the 2. g4?? blunder
  assert.equal(result.report.plies[0]?.classification, "book");
  assert.equal(result.report.plies[1]?.classification, "book");
});

test("applyPass2ReviewUpdates promotes opponent_mistake_caught to great (!) and aligns Arrow Duel bestMove (#874, #877)", () => {
  const report = {
    parsedGame: { headers: {}, timeClass: "blitz", plies: [] },
    whiteAccuracy: 85,
    blackAccuracy: 70,
    evalGraph: [],
    keyMomentPlies: [2, 3],
    isComplete: true,
    checkpointPly: 4,
    summaryBySide: {
      w: {
        accuracy: 85,
        totalMoves: 2,
        averageWinPercentLoss: 5,
        classifications: { book: 0, best: 1, great: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 1, missed_win: 0 },
        clockBuckets: { time_trouble: 0, impulsive: 0, deliberate: 0, unknown: 2 }
      },
      b: {
        accuracy: 70,
        totalMoves: 2,
        averageWinPercentLoss: 10,
        classifications: { book: 0, best: 1, great: 0, good: 0, inaccuracy: 0, mistake: 1, blunder: 0, missed_win: 0 },
        clockBuckets: { time_trouble: 0, impulsive: 0, deliberate: 0, unknown: 2 }
      }
    },
    plies: [
      {
        ply: 1,
        moveNumber: 1,
        color: "w",
        uci: "g2g4",
        san: "g4",
        fenBefore: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        fenAfter: "rnbqkbnr/pppppppp/8/8/6P1/8/PPPPPP1P/RNBQKBNR b KQkq - 0 1",
        scoreAfter: { kind: "cp", sideToMoveCentipawns: 250, whiteCentipawns: -250 },
        whiteWinPercent: 28,
        moverWinPercentBefore: 50,
        moverWinPercentAfter: 28,
        winPercentLoss: 22,
        bestMove: "d2d4",
        classification: "blunder",
        clockBucket: "unknown",
        isKeyMomentCandidate: true,
        fromPreExistingEval: false
      },
      {
        ply: 2,
        moveNumber: 1,
        color: "b",
        uci: "e7e5",
        san: "e5",
        fenBefore: "rnbqkbnr/pppppppp/8/8/6P1/8/PPPPPP1P/RNBQKBNR b KQkq - 0 1",
        fenAfter: "rnbqkbnr/pppp1ppp/8/4p3/6P1/8/PPPPPP1P/RNBQKBNR w KQkq - 0 2",
        scoreAfter: { kind: "cp", sideToMoveCentipawns: 300, whiteCentipawns: 300 },
        whiteWinPercent: 75,
        moverWinPercentBefore: 72,
        moverWinPercentAfter: 25,
        winPercentLoss: 47,
        bestMove: "d7d5",
        classification: "mistake",
        clockBucket: "unknown",
        isKeyMomentCandidate: true,
        fromPreExistingEval: false
      },
      {
        ply: 3,
        moveNumber: 2,
        color: "w",
        uci: "f2f4",
        san: "f4",
        fenBefore: "rnbqkbnr/pppp1ppp/8/4p3/6P1/8/PPPPPP1P/RNBQKBNR w KQkq - 0 2",
        fenAfter: "rnbqkbnr/pppp1ppp/8/4p3/5PP1/8/PPPPP2P/RNBQKBNR b KQkq - 0 2",
        scoreAfter: { kind: "cp", sideToMoveCentipawns: -300, whiteCentipawns: 300 },
        whiteWinPercent: 75,
        moverWinPercentBefore: 75,
        moverWinPercentAfter: 75,
        winPercentLoss: 0,
        bestMove: "f2f4",
        classification: "best",
        clockBucket: "unknown",
        isKeyMomentCandidate: false,
        fromPreExistingEval: false
      }
    ]
  } as unknown as GameReviewReport;

  const extraction: Pick<ExtractGamePuzzlesResult, "puzzles" | "highlights"> = {
    puzzles: [
      {
        idSeed: "g:1",
        ply: 1,
        moveNumber: 1,
        puzzleKind: "arrow_duel",
        momentKind: "own_blunder_punished",
        userColor: "w",
        puzzleColor: "w",
        initialFen: report.plies[0]!.fenBefore,
        solutionMoves: ["g2g4", "d7d5"],
        prevCp: 20,
        cp: 250,
        winChanceSwing: 0.45,
        arrowDuel: {
          bestMove: "e2e4",
          blunderMove: "g2g4",
          bestEvalWhite: 20,
          blunderEvalWhite: -250,
          punishmentLine: ["d7d5"],
          decisionFen: report.plies[0]!.fenBefore
        },
        themes: ["hangingPiece"],
        lengthTag: "oneMove",
        phaseTag: "opening",
        caliberScore: 80
      }
    ],
    highlights: [
      {
        ply: 3,
        moveNumber: 2,
        momentKind: "opponent_mistake_caught",
        uci: "f2f4",
        san: "f4",
        winChanceGain: 0.5
      }
    ]
  };

  const reconciled = applyPass2ReviewUpdates(report, extraction);
  // Ply 1 Arrow Duel gets deep-verified bestMove ("e2e4" replacing Pass-1 shallow "d2d4")
  assert.equal(reconciled.report.plies[0]?.bestMove, "e2e4");
  assert.equal(reconciled.report.plies[0]?.classification, "blunder");
  // Ply 3 caught tactic is promoted from "best" to "great" (!) and summary count updates
  assert.equal(reconciled.report.plies[2]?.classification, "great");
  assert.equal(reconciled.report.summaryBySide.w.classifications.great, 1);
  assert.equal(reconciled.report.summaryBySide.w.classifications.best, 0);
  assert.equal(reconciled.deepVerifiedPlies.has(1), true);
  assert.equal(reconciled.deepVerifiedPlies.has(3), true);
});
