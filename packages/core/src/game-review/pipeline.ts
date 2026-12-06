import type {
  ExtractedGamePuzzle,
  ExtractGamePuzzlesOptions,
  ExtractGamePuzzlesResult,
  GameHighlightMoment,
  GamePlyEvalInput,
  HumanPolicyModel,
  PuzzleExtractionEngine
} from "../game-puzzles/index.ts";
import { extractGamePuzzles } from "../game-puzzles/index.ts";
import {
  DEFAULT_BOOK_MAX_PLY,
  evaluateGamePass1,
  type EvaluateGamePass1Options,
  type GamePlyEvaluation,
  type GameReviewEngine,
  type GameReviewReport,
  type MoveClassification,
  type SideReviewSummary
} from "./evaluator.ts";
import type { ClockBucket, ParsedGame } from "./pgn-parser.ts";

export interface FullGameReviewPipelineInput {
  gameId?: string;
  pgn: string | ParsedGame;
  userColor: "w" | "b";
  engine: GameReviewEngine & PuzzleExtractionEngine;
  timeControl?: string;
  /** Optional on-device human policy model (e.g. Maia-2) for puzzle difficulty estimation. */
  humanPolicy?: HumanPolicyModel;
  /** Optional player rating for difficulty-aware caliber ranking of extracted puzzles. */
  userRating?: number;
  pass1Options?: EvaluateGamePass1Options;
  extractionOptions?: ExtractGamePuzzlesOptions;
  onPass1Complete?: (report: GameReviewReport) => void;
}

export interface FullGameReviewPipelineResult {
  report: GameReviewReport;
  puzzles: ExtractedGamePuzzle[];
  highlights: GameHighlightMoment[];
  allCandidatePuzzles: ExtractedGamePuzzle[];
  /** Plies verified by Pass-2 extraction (puzzles + caught-tactic highlights). */
  deepVerifiedPlies: number[];
}

export interface Pass2ReviewUpdatesResult {
  report: GameReviewReport;
  deepVerifiedPlies: Set<number>;
}

const GREAT_UPGRADE_ELIGIBLE_CLASSIFICATIONS = new Set<MoveClassification>([
  "best",
  "good",
  "great"
]);

function rebuildSideSummary(
  plies: readonly GamePlyEvaluation[],
  color: "w" | "b",
  accuracy: number
): SideReviewSummary {
  const classifications: Record<MoveClassification, number> = {
    book: 0,
    best: 0,
    great: 0,
    good: 0,
    inaccuracy: 0,
    mistake: 0,
    blunder: 0,
    missed_win: 0
  };
  const clockBuckets: Record<ClockBucket, number> = {
    time_trouble: 0,
    impulsive: 0,
    deliberate: 0,
    unknown: 0
  };
  let totalMoves = 0;
  let totalLoss = 0;
  for (const plyEval of plies) {
    if (plyEval.color !== color) {
      continue;
    }
    totalMoves += 1;
    totalLoss += plyEval.winPercentLoss;
    classifications[plyEval.classification] += 1;
    clockBuckets[plyEval.clockBucket] += 1;
  }
  return {
    accuracy,
    totalMoves,
    averageWinPercentLoss: totalMoves > 0 ? totalLoss / totalMoves : 0,
    classifications,
    clockBuckets
  };
}

/**
 * Reconciles Pass-2 deep verification outputs back into the Pass-1 `GameReviewReport`
 * without breaking eval-graph continuity:
 * 1. Marks puzzle plies (and user reply plies for `opponent_mistake_missed` / caught highlights)
 *    as `deepVerified`.
 * 2. Promotes Pass-2 verified unique caught tactics (`opponent_mistake_caught`) to `"great"` (`!`)
 *    at zero extra Pass-1 engine cost.
 * 3. Aligns stored `bestMove` on Pass-2 verified Arrow Duel and missed-opportunity plies with the
 *    deep-verified engine move so MoveVerdictStrip and Puzzle views never disagree.
 */
export function applyPass2ReviewUpdates(
  report: GameReviewReport,
  extraction: Pick<ExtractGamePuzzlesResult, "puzzles" | "highlights">
): Pass2ReviewUpdatesResult {
  const deepVerifiedPlies = new Set<number>();
  const verifiedBestMoveByPly = new Map<number, string>();
  const caughtGreatPlies = new Set<number>();

  for (const puzzle of extraction.puzzles) {
    deepVerifiedPlies.add(puzzle.ply);
    if (puzzle.puzzleKind === "arrow_duel" && puzzle.arrowDuel?.bestMove) {
      verifiedBestMoveByPly.set(puzzle.ply, puzzle.arrowDuel.bestMove.trim().toLowerCase());
    } else if (
      puzzle.puzzleKind === "line" &&
      puzzle.momentKind === "opponent_mistake_missed" &&
      puzzle.solutionMoves[1]
    ) {
      const userReplyPly = puzzle.ply + 1;
      deepVerifiedPlies.add(userReplyPly);
      verifiedBestMoveByPly.set(userReplyPly, puzzle.solutionMoves[1].trim().toLowerCase());
    }
  }

  for (const highlight of extraction.highlights) {
    deepVerifiedPlies.add(highlight.ply);
    if (highlight.momentKind === "opponent_mistake_caught") {
      caughtGreatPlies.add(highlight.ply);
    }
  }

  let anyMutated = false;
  const updatedPlies = report.plies.map((plyEval) => {
    const deepBestMove = verifiedBestMoveByPly.get(plyEval.ply);
    const shouldPromoteGreat =
      caughtGreatPlies.has(plyEval.ply) &&
      plyEval.winPercentLoss <= 5 &&
      GREAT_UPGRADE_ELIGIBLE_CLASSIFICATIONS.has(plyEval.classification);
    const nextClassification: MoveClassification = shouldPromoteGreat
      ? "great"
      : plyEval.classification;
    const nextBestMove = deepBestMove ?? plyEval.bestMove;

    if (nextClassification === plyEval.classification && nextBestMove === plyEval.bestMove) {
      return plyEval;
    }
    anyMutated = true;
    return {
      ...plyEval,
      classification: nextClassification,
      ...(nextBestMove !== undefined ? { bestMove: nextBestMove } : {})
    };
  });

  if (!anyMutated) {
    return { report, deepVerifiedPlies };
  }

  return {
    report: {
      ...report,
      plies: updatedPlies,
      summaryBySide: {
        w: rebuildSideSummary(updatedPlies, "w", report.whiteAccuracy),
        b: rebuildSideSummary(updatedPlies, "b", report.blackAccuracy)
      }
    },
    deepVerifiedPlies
  };
}

export function gameReviewReportToPlyEvalInputs(
  report: GameReviewReport
): GamePlyEvalInput[] {
  return report.plies.map((ply) => ({
    ply: ply.ply,
    uci: ply.uci,
    san: ply.san,
    fenBefore: ply.fenBefore,
    fenAfter: ply.fenAfter,
    evalAfter: ply.scoreAfter,
    ...(ply.clockRemainingSec !== undefined
      ? { clockRemainingSec: ply.clockRemainingSec }
      : {})
  }));
}

export async function runFullGameReviewPipeline(
  input: FullGameReviewPipelineInput
): Promise<FullGameReviewPipelineResult> {
  const pass1Options: EvaluateGamePass1Options = {
    bookMaxPly: DEFAULT_BOOK_MAX_PLY,
    ...input.pass1Options
  };
  const report = await evaluateGamePass1({
    pgn: input.pgn,
    engine: input.engine,
    userColor: input.userColor,
    options: pass1Options
  });

  input.onPass1Complete?.(report);

  if (!report.isComplete || input.pass1Options?.signal?.aborted || input.extractionOptions?.signal?.aborted) {
    return {
      report,
      puzzles: [],
      highlights: [],
      allCandidatePuzzles: [],
      deepVerifiedPlies: []
    };
  }

  const timeControl = input.timeControl ?? report.parsedGame.timeControl;
  const gameResult = report.parsedGame.result;
  const initialEval = report.evalGraph[0]?.score;
  const extractionOptions: ExtractGamePuzzlesOptions = {
    estimateDifficulty: true,
    ...(input.humanPolicy !== undefined ? { humanPolicy: input.humanPolicy } : {}),
    ...(input.userRating !== undefined ? { userRating: input.userRating } : {}),
    ...input.extractionOptions
  };
  const extraction: ExtractGamePuzzlesResult = await extractGamePuzzles(
    {
      ...(input.gameId !== undefined ? { gameId: input.gameId } : {}),
      userColor: input.userColor,
      plies: gameReviewReportToPlyEvalInputs(report),
      ...(initialEval !== undefined ? { initialEval } : {}),
      ...(timeControl !== undefined ? { timeControl } : {}),
      ...(gameResult !== undefined ? { gameResult } : {})
    },
    input.engine,
    extractionOptions
  );

  const reconciled = applyPass2ReviewUpdates(report, extraction);

  return {
    report: reconciled.report,
    puzzles: extraction.puzzles,
    highlights: extraction.highlights,
    allCandidatePuzzles: extraction.allCandidatePuzzles,
    deepVerifiedPlies: [...reconciled.deepVerifiedPlies].sort((a, b) => a - b)
  };
}
