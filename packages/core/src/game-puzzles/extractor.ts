/*
 * Adapted from Chessticize/chessticize-worker, lychee-org/retagger, and lichess-org/puzzler.
 * Original work Copyright 2020 lichess.org
 * Forked work Copyright 2023 lychee-org
 * Modified work Copyright 2024-2026 chessticize.com
 * Licensed under the MIT License.
 */

import { Chess, type Color } from "chess.js";
import type { EngineAnalysisLine } from "../engine-analysis.ts";
import {
  classifyClockBucket,
  normalizeTimeClass,
  type GameTimeClass
} from "../game-review/pgn-parser.ts";
import {
  DEFAULT_MAX_REVIEW_ABOVE_USER_RATING,
  computeFilterRatingForDifficulty,
  estimateGamePuzzleDifficulty
} from "./difficulty.ts";
import {
  ARROW_DUEL_MATE_SCORE,
  ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES,
  ARROW_DUEL_MIN_BEST_CP,
  ARROW_DUEL_MIN_CP_SWING,
  ARROW_DUEL_MIN_WIN_CHANCE_SWING,
  trimPunishmentLineToTacticalPayoff,
  verifyArrowDuelPair
} from "./arrow-duel.ts";
import {
  compareRelativeScores,
  cpScore,
  fenAfterUci,
  fenFullmoveNumber,
  fenPositionKey,
  fenSideToMove,
  isForcedMateWithin,
  isIrreversibleMove,
  mateScore,
  negateRelativeScore,
  normalizeUci,
  parseClockSecondsFromComment,
  parseTimeControl,
  relativeScoreToCp,
  sanForUci,
  scoreForPov,
  tryPlayUci,
  winChances,
  type RelativeScore
} from "./score.ts";
import {
  checkZugzwang,
  isCuratedTheme,
  tagPuzzle,
  tagPuzzleWithPvEnrichment
} from "./tagger.ts";
import type {
  ExtractedArrowDuelMeta,
  ExtractedGamePuzzle,
  ExtractGamePuzzlesInput,
  ExtractGamePuzzlesOptions,
  ExtractGamePuzzlesResult,
  GameHighlightMoment,
  GamePlyEvalInput,
  GamePuzzleMomentKind,
  PuzzleExtractionEngine,
  SearchLimitConfig
} from "./types.ts";

export {
  ARROW_DUEL_MATE_SCORE,
  ARROW_DUEL_MIN_BEST_CP,
  ARROW_DUEL_MIN_CP_SWING,
  ARROW_DUEL_MIN_WIN_CHANCE_SWING,
  verifyArrowDuelPair
};

export const MIN_OPPORTUNITY_SCORE_CP = -75;
export const ALREADY_WINNING_CP = 300;
export const MAX_MATE_SOON = 5;
export const WIN_CHANCE_SWING_THRESHOLD = 0.4;
export const CHECK_FOUND_LINE_DEPTH = 12;
export const CHECK_FOUND_LINE_NODES = 60_000;
export const CHECK_FOUND_LINE_MAX_WIN_CHANCE_DROP = 0.12;
export const CHECK_FOUND_LINE_THRESHOLD_CP = 100;
export const DEFAULT_MAX_PUZZLES_PER_GAME = 3;
export const SEVERE_TIME_TROUBLE_SEC = 15;

export const DEFAULT_DEEP_LIMIT: SearchLimitConfig = {
  depth: 18,
  nodes: 500_000
};

export const DEFAULT_MATE_DEFENSE_LIMIT: SearchLimitConfig = {
  depth: 15,
  nodes: 500_000
};

const MAX_COOK_ADVANTAGE_PLIES = 12;
const AUTO_REVIEW_REGULAR_MAX_PLIES = 6;
const MIN_PLY_SPACING_BETWEEN_PUZZLES = 4;
const THROWN_WIN_OPPONENT_MIN_CP = -150;
const MIN_FALLBACK_LINE_WIN_CHANCE_SWING = 0.25;

const OWN_MOMENT_KINDS = new Set<GamePuzzleMomentKind>([
  "own_mistake_punished",
  "own_mistake_escaped",
  "own_blunder_punished",
  "own_blunder_escaped"
]);

const NON_SPECIFIC_AUTO_REVIEW_TAGS = new Set<string>([
  "advantage",
  "crushing",
  "equality",
  "short",
  "long",
  "verylong",
  "onemove",
  "one_move",
  "mate",
  "quietmove",
  "quiet_move",
  "opening",
  "middlegame",
  "endgame"
]);

const HARD_DISQUALIFYING_AUTO_REVIEW_TAGS = new Set<string>([
  "matein4",
  "matein5",
  "mate_in_4",
  "mate_in_5",
  "verylong",
  "very_long"
]);

export interface EngineMoveCandidate {
  move: string;
  score: RelativeScore;
  pv: string[];
  rawLine?: EngineAnalysisLine;
}

export interface NextMovesPair {
  best: EngineMoveCandidate;
  second?: EngineMoveCandidate;
  third?: EngineMoveCandidate;
}

/**
 * Require a single clear winning move for regular (`line`) puzzles.
 * Multi-solution positions return `false` and fall through to the blunder / Arrow Duel branch.
 */
export function isValidAttack(
  best: Pick<EngineMoveCandidate, "move" | "score">,
  second?: Pick<EngineMoveCandidate, "move" | "score"> | null
): boolean {
  if (!second) {
    return true;
  }
  if (best.score.kind === "mate" && best.score.mate === 1) {
    return true;
  }
  return winChances(best.score) > winChances(second.score) + WIN_CHANCE_SWING_THRESHOLD;
}

export function maintainsAdvantage(
  actualScore: RelativeScore,
  targetScore: RelativeScore,
  thresholdCp = CHECK_FOUND_LINE_THRESHOLD_CP,
  maxWinChanceDrop = CHECK_FOUND_LINE_MAX_WIN_CHANCE_DROP
): boolean {
  if (winChances(targetScore) - winChances(actualScore) <= maxWinChanceDrop) {
    return true;
  }
  if (actualScore.kind === "cp" && targetScore.kind === "cp") {
    return actualScore.cp >= targetScore.cp - thresholdCp;
  }
  return false;
}

export function didWinnerWinByGameResult(winner: Color, gameResult?: string): boolean {
  const trimmed = gameResult?.trim();
  return (winner === "w" && trimmed === "1-0") || (winner === "b" && trimmed === "0-1");
}

/**
 * Checks whether the winning side followed the winning line in the real game,
 * tolerating equivalent winning deviations (<= 0.12 win-chance drop or <= 100 cp at depth 12)
 * and handling opponent resignation immediately after a winning move.
 */
export async function checkIfUserFoundLine(params: {
  engine: PuzzleExtractionEngine;
  plies: readonly GamePlyEvalInput[];
  startPlyIndex: number;
  solutionMoves: readonly string[];
  winner: Color;
  gameResult?: string;
  depth?: number;
  thresholdCp?: number;
  maxWinChanceDrop?: number;
  signal?: AbortSignal;
}): Promise<boolean> {
  const {
    engine,
    plies,
    startPlyIndex,
    solutionMoves,
    winner,
    gameResult,
    signal
  } = params;
  const depth = params.depth ?? CHECK_FOUND_LINE_DEPTH;
  const thresholdCp = params.thresholdCp ?? CHECK_FOUND_LINE_THRESHOLD_CP;
  const maxWinChanceDrop = params.maxWinChanceDrop ?? CHECK_FOUND_LINE_MAX_WIN_CHANCE_DROP;

  const startPly = plies[startPlyIndex];
  if (!startPly || solutionMoves.length === 0) {
    return false;
  }
  if (signal?.aborted) {
    const abortError = new Error("Aborted");
    abortError.name = "AbortError";
    throw abortError;
  }

  // Lazily evaluate the target board at the end of the engine's solution line only when a
  // deviation or non-exact tail actually needs a score comparison. Exact matches, immediate
  // resignations, and checkmate endings return without paying a 60k-node Stockfish search.
  let puzzleFinalScoreResolved = false;
  let cachedPuzzleFinalScore: RelativeScore | null = null;
  const resolvePuzzleFinalScore = async (): Promise<RelativeScore | null> => {
    if (puzzleFinalScoreResolved) {
      return cachedPuzzleFinalScore;
    }
    puzzleFinalScoreResolved = true;
    const targetBoard = new Chess(startPly.fenAfter);
    for (const move of solutionMoves) {
      if (!tryPlayUci(targetBoard, move)) {
        break;
      }
    }
    cachedPuzzleFinalScore = await evaluatePositionForPov(
      engine,
      targetBoard,
      winner,
      depth,
      signal
    );
    return cachedPuzzleFinalScore;
  };

  const preservesExpectedOutcome = async (score: RelativeScore): Promise<boolean> => {
    const puzzleFinalScore = await resolvePuzzleFinalScore();
    if (!puzzleFinalScore) {
      return false;
    }
    const isShortForcedMate =
      puzzleFinalScore.kind === "mate" &&
      puzzleFinalScore.mate >= 0 &&
      solutionMoves.length <= 3;
    if (isShortForcedMate) {
      return score.kind === "mate" && score.mate >= 0;
    }
    return maintainsAdvantage(score, puzzleFinalScore, thresholdCp, maxWinChanceDrop);
  };

  let exactMatch = true;
  let lastReachedPly: GamePlyEvalInput | undefined;

  for (let index = 0; index < solutionMoves.length; index += 1) {
    const actualPly = plies[startPlyIndex + 1 + index];
    if (!actualPly) {
      // If the game ended immediately after the blunder (index === 0):
      // when the punisher won the game (e.g. user resigned immediately after blundering),
      // do not mislabel as `escaped` — treat as punished/decided.
      if (index === 0) {
        return didWinnerWinByGameResult(winner, gameResult);
      }
      // If the user matched every move played up to game end and won (opponent flagged/resigned),
      // count the line as found rather than falsely marking it missed.
      if (exactMatch && didWinnerWinByGameResult(winner, gameResult)) {
        return true;
      }
      if (index % 2 === 0 && !didWinnerWinByGameResult(winner, gameResult)) {
        return false;
      }
      exactMatch = false;
      break;
    }

    const actualMove = normalizeUci(actualPly.uci);
    const puzzleMove = normalizeUci(solutionMoves[index]!);
    if (actualMove !== puzzleMove) {
      exactMatch = false;
    }

    // Only penalize deviations by the winning side (even indices).
    if (index % 2 === 0 && actualMove !== puzzleMove) {
      const altBoard = new Chess(actualPly.fenAfter);
      const altScore = await evaluatePositionForPov(
        engine,
        altBoard,
        winner,
        depth,
        signal,
        actualPly.evalAfter
      );
      if (!altScore || !(await preservesExpectedOutcome(altScore))) {
        return false;
      }
    }

    lastReachedPly = actualPly;
  }

  if (exactMatch) {
    return true;
  }

  const reachedFen = lastReachedPly?.fenAfter ?? startPly.fenAfter;
  const finalBoard = new Chess(reachedFen);
  if (finalBoard.isCheckmate() && finalBoard.turn() !== winner) {
    return true;
  }

  const finalScore = await evaluatePositionForPov(
    engine,
    finalBoard,
    winner,
    depth,
    signal,
    lastReachedPly?.evalAfter
  );

  if (!finalScore) {
    return false;
  }

  return preservesExpectedOutcome(finalScore);
}

/**
 * Pure auto-review caliber gate aligned with `chessticize-server#629`.
 */
export function isAutoReviewCaliberEligible(puzzle: ExtractedGamePuzzle): boolean {
  if (
    puzzle.momentKind === "opponent_mistake_caught" ||
    puzzle.momentKind === "opponent_blunder_caught"
  ) {
    return false;
  }

  if (puzzle.clockRemainingSec !== undefined && puzzle.clockRemainingSec <= SEVERE_TIME_TROUBLE_SEC) {
    return false;
  }

  if (puzzle.cp < MIN_OPPORTUNITY_SCORE_CP) {
    return false;
  }

  if (puzzle.puzzleKind === "arrow_duel") {
    return (
      puzzle.arrowDuel !== undefined &&
      puzzle.arrowDuel.decisionFen.length > 0 &&
      normalizeUci(puzzle.arrowDuel.bestMove) !== normalizeUci(puzzle.arrowDuel.blunderMove)
    );
  }

  if (
    puzzle.solutionMoves.length < 2 ||
    puzzle.solutionMoves.length > AUTO_REVIEW_REGULAR_MAX_PLIES
  ) {
    return false;
  }

  if (puzzle.lengthTag === "veryLong") {
    return false;
  }

  let hasSpecificMotif = false;
  for (const rawTag of puzzle.themes) {
    const normalized = rawTag.trim().toLowerCase();
    if (!normalized) continue;
    if (HARD_DISQUALIFYING_AUTO_REVIEW_TAGS.has(normalized)) {
      return false;
    }
    if (!NON_SPECIFIC_AUTO_REVIEW_TAGS.has(normalized)) {
      hasSpecificMotif = true;
    }
  }

  if (puzzle.solutionMoves.length > 2 && !hasSpecificMotif) {
    return false;
  }

  return true;
}

/**
 * Computes an instructional caliber ranking score favoring outcome-changing Win% swings,
 * clean tactical motifs, and non-time-trouble decisions.
 */
export function computeCaliberScore(
  puzzle: Omit<ExtractedGamePuzzle, "caliberScore">,
  timeClass: GameTimeClass = "unknown"
): number {
  let score = Math.max(0, puzzle.winChanceSwing) * 100;

  const curatedCount = puzzle.themes.filter(isCuratedTheme).length;
  if (curatedCount > 0) {
    score += 20 + Math.min(curatedCount - 1, 2) * 5;
  }

  if (
    puzzle.themes.includes("mateIn1") ||
    puzzle.themes.includes("mateIn2") ||
    puzzle.themes.includes("mateIn3")
  ) {
    score += 15;
  } else if (puzzle.themes.includes("mateIn4") || puzzle.themes.includes("mateIn5")) {
    score -= 10;
  }

  if (puzzle.puzzleKind === "arrow_duel") {
    score += puzzle.arrowDuel && puzzle.arrowDuel.punishmentLine.length > 0 ? 10 : 5;
  } else if (puzzle.lengthTag === "veryLong") {
    score -= 15;
  } else {
    score += 5;
  }

  const clockBucket = classifyClockBucket({
    ...(puzzle.clockRemainingSec !== undefined ? { clockRemainingSec: puzzle.clockRemainingSec } : {}),
    ...(puzzle.timeSpentSec !== undefined ? { timeSpentSec: puzzle.timeSpentSec } : {}),
    timeClass
  });
  if (clockBucket === "time_trouble") {
    score -= 50;
  } else if (clockBucket === "impulsive") {
    score -= 40;
  } else if (puzzle.clockRemainingSec !== undefined && puzzle.clockRemainingSec > 30) {
    score += 5;
  }

  if (isAutoReviewCaliberEligible({ ...puzzle, caliberScore: 0 })) {
    score += 15;
  }

  return Math.round(score * 100) / 100;
}

/**
 * Extracts, verifies, tags, ranks, and caps tactical puzzles and celebration highlights
 * from a game's Pass-1 ply evaluations using a Pass-2 UCI engine adapter.
 */
export async function extractGamePuzzles(
  input: ExtractGamePuzzlesInput,
  engine: PuzzleExtractionEngine,
  options: ExtractGamePuzzlesOptions = {}
): Promise<ExtractGamePuzzlesResult> {
  const maxPuzzlesPerGame = options.maxPuzzlesPerGame ?? DEFAULT_MAX_PUZZLES_PER_GAME;
  const deepLimit = options.deepLimit ?? DEFAULT_DEEP_LIMIT;
  const mateDefenseLimit = options.mateDefenseLimit ?? DEFAULT_MATE_DEFENSE_LIMIT;
  const foundLineDepth = options.foundLineDepth ?? CHECK_FOUND_LINE_DEPTH;
  const signal = options.signal;

  const firstWinner: Color = input.plies[0] ? fenSideToMove(input.plies[0].fenAfter) : "b";
  let prevScore: RelativeScore = input.initialEval
    ? scoreForPov(input.initialEval, firstWinner)
    : cpScore(firstWinner === "w" ? 20 : -20);
  const seenPositions = new Set<string>();
  const claimedUserDecisionPlyIndices = new Set<number>();
  const allCandidatePuzzles: ExtractedGamePuzzle[] = [];
  const highlights: GameHighlightMoment[] = [];

  for (let i = 0; i < input.plies.length; i += 1) {
    if (signal?.aborted) {
      break;
    }

    const plyInput = input.plies[i]!;
    if (!plyInput.evalAfter) {
      // Stop on missing eval unless game is already over (matches generator.py).
      break;
    }

    if (isIrreversibleMove(plyInput.fenBefore, plyInput.uci)) {
      seenPositions.clear();
    }

    const afterKey = fenPositionKey(plyInput.fenAfter);
    const winner = fenSideToMove(plyInput.fenAfter);
    const currentScore = scoreForPov(plyInput.evalAfter, winner);

    if (seenPositions.has(afterKey)) {
      prevScore = negateRelativeScore(currentScore);
      continue;
    }
    seenPositions.add(afterKey);

    if (claimedUserDecisionPlyIndices.has(i)) {
      prevScore = negateRelativeScore(currentScore);
      continue;
    }

    const outcome = await analyzePosition({
      input,
      plyIndex: i,
      prevScore,
      currentScore,
      seenPositions,
      engine,
      deepLimit,
      mateDefenseLimit,
      foundLineDepth,
      checkZugzwangEnabled: Boolean(options.checkZugzwang),
      ...(signal !== undefined ? { signal } : {})
    });

    if (outcome?.kind === "puzzle") {
      allCandidatePuzzles.push(outcome.puzzle);
      if (
        outcome.puzzle.momentKind === "opponent_mistake_missed" ||
        outcome.puzzle.momentKind === "opponent_blunder_missed"
      ) {
        claimedUserDecisionPlyIndices.add(i + 1);
      }
    } else if (outcome?.kind === "highlight") {
      highlights.push(outcome.highlight);
    }

    prevScore = negateRelativeScore(currentScore);
  }

  // Deduplicate by playable decision `(solverColor, decisionPositionKey)` so the same
  // decision never produces both a Standard (`line`) puzzle and an Arrow Duel.
  const dedupedByKey = new Map<string, ExtractedGamePuzzle>();
  for (const puzzle of allCandidatePuzzles) {
    const key = decisionKeyForExtractedPuzzle(puzzle);
    const existing = dedupedByKey.get(key);
    if (!existing || prefersCandidatePuzzle(puzzle, existing)) {
      dedupedByKey.set(key, puzzle);
    }
  }

  let candidates = [...dedupedByKey.values()];

  const rankingCaliberByCandidate = new Map<ExtractedGamePuzzle, number>();
  if (options.estimateDifficulty && candidates.length > 0) {
    const maxAbove = options.maxReviewAboveUserRating ?? DEFAULT_MAX_REVIEW_ABOVE_USER_RATING;
    // Pre-sort by intrinsic caliberScore and cap expensive difficulty probes (~170k-400k nodes
    // per candidate) to realistic top contenders when a chaotic game emits many candidates.
    const difficultyEvalCap =
      maxPuzzlesPerGame > 0 ? Math.max(maxPuzzlesPerGame * 2, 6) : candidates.length;
    const preSorted =
      candidates.length > difficultyEvalCap
        ? [...candidates].sort((a, b) => {
            if (b.caliberScore !== a.caliberScore) {
              return b.caliberScore - a.caliberScore;
            }
            if (b.winChanceSwing !== a.winChanceSwing) {
              return b.winChanceSwing - a.winChanceSwing;
            }
            return a.ply - b.ply;
          })
        : candidates;
    const toRate = preSorted.slice(0, difficultyEvalCap);
    const unratedTail = preSorted.slice(difficultyEvalCap);
    const ratedCandidates: ExtractedGamePuzzle[] = [];
    for (const candidate of toRate) {
      if (signal?.aborted) {
        break;
      }
      const estimate = await estimateGamePuzzleDifficulty(candidate, engine, {
        ...(options.humanPolicy !== undefined ? { humanPolicy: options.humanPolicy } : {}),
        ...(signal !== undefined ? { signal } : {})
      });
      // Softly adjust ranking score ONLY for per-game slot competition, while
      // preserving intrinsic `caliberScore` so live cross-mode benchmark ratings
      // (and future rating growth) govern recommendation eligibility cleanly.
      let rankingCaliber = candidate.caliberScore;
      if (options.userRating !== undefined && Number.isFinite(options.userRating)) {
        const effectiveFilterRating = computeFilterRatingForDifficulty(
          estimate.rating,
          estimate.ratingSource
        );
        const overBy = effectiveFilterRating - (options.userRating + maxAbove);
        if (overBy > 0) {
          rankingCaliber = Math.round((rankingCaliber - Math.min(60, 20 + overBy * 0.1)) * 100) / 100;
        } else if (estimate.rating >= options.userRating - 400 && estimate.rating <= options.userRating + 250) {
          rankingCaliber = Math.round((rankingCaliber + 8) * 100) / 100;
        }
      }
      const ratedCandidate: ExtractedGamePuzzle = {
        ...candidate,
        estimatedRating: estimate.rating,
        ratingSource: estimate.ratingSource
      };
      rankingCaliberByCandidate.set(ratedCandidate, rankingCaliber);
      ratedCandidates.push(ratedCandidate);
    }
    candidates = [...ratedCandidates, ...unratedTail];
  }

  const ranked = candidates.sort((a, b) => {
    const aRank = rankingCaliberByCandidate.get(a) ?? a.caliberScore;
    const bRank = rankingCaliberByCandidate.get(b) ?? b.caliberScore;
    if (bRank !== aRank) {
      return bRank - aRank;
    }
    if (b.caliberScore !== a.caliberScore) {
      return b.caliberScore - a.caliberScore;
    }
    if (b.winChanceSwing !== a.winChanceSwing) {
      return b.winChanceSwing - a.winChanceSwing;
    }
    return a.ply - b.ply;
  });

  const decisionPlyForSpacing = (puzzle: Pick<ExtractedGamePuzzle, "ply" | "puzzleKind">): number =>
    puzzle.puzzleKind === "line" ? puzzle.ply + 1 : puzzle.ply;

  // Avoid spending multiple per-game slots on the same chaotic 4-ply sequence
  // (e.g. moves 50, 52, 53 of one endgame); keep the highest-caliber puzzle per cluster.
  const selected: ExtractedGamePuzzle[] = [];
  if (maxPuzzlesPerGame > 0) {
    for (const candidate of ranked) {
      if (selected.length >= maxPuzzlesPerGame) {
        break;
      }
      const candidateDecisionPly = decisionPlyForSpacing(candidate);
      if (
        selected.some(
          (existing) =>
            Math.abs(decisionPlyForSpacing(existing) - candidateDecisionPly) <
            MIN_PLY_SPACING_BETWEEN_PUZZLES
        )
      ) {
        continue;
      }
      selected.push(candidate);
    }
  }
  const puzzles = selected;

  return {
    puzzles,
    highlights,
    allCandidatePuzzles: ranked
  };
}

type PositionOutcome =
  | { kind: "puzzle"; puzzle: ExtractedGamePuzzle }
  | { kind: "highlight"; highlight: GameHighlightMoment }
  | null;

interface RawCandidate {
  momentKind: GamePuzzleMomentKind;
  winningMoves: string[];
  prevCp: number;
  cp: number;
  winChanceSwing: number;
  isMultiSolutionBlunder: boolean;
  taggingMoves?: string[];
  afterBestLine?: EngineAnalysisLine;
  afterBestPv?: string[];
}

async function analyzePosition(params: {
  input: ExtractGamePuzzlesInput;
  plyIndex: number;
  prevScore: RelativeScore;
  currentScore: RelativeScore;
  seenPositions: ReadonlySet<string>;
  engine: PuzzleExtractionEngine;
  deepLimit: SearchLimitConfig;
  mateDefenseLimit: SearchLimitConfig;
  foundLineDepth: number;
  checkZugzwangEnabled: boolean;
  signal?: AbortSignal;
}): Promise<PositionOutcome> {
  const {
    input,
    plyIndex,
    prevScore,
    currentScore,
    seenPositions,
    engine,
    deepLimit,
    mateDefenseLimit,
    foundLineDepth,
    checkZugzwangEnabled,
    signal
  } = params;

  const plyInput = input.plies[plyIndex]!;
  let nodeBoard: Chess;
  try {
    nodeBoard = new Chess(plyInput.fenAfter);
  } catch {
    return null;
  }

  const winner = nodeBoard.turn();
  const legalRepliesCount = nodeBoard.moves().length;

  // If the opponent blundered on the final move of the game and the user never played a reply
  // (resignation, flag, or agreement), we have no observed user decision to classify as a miss.
  if (winner === input.userColor && input.plies[plyIndex + 1] === undefined) {
    return null;
  }

  // For solver-to-move (`opponent_*`) puzzles, require at least 2 legal choices on the decision board.
  if (winner === input.userColor && legalRepliesCount < 2) {
    return null;
  }

  // Own blunder into immediate stalemate from a clearly winning position (0 legal moves for opponent):
  // emit an Arrow Duel comparing the winning move against the stalemate blunder directly.
  if (winner !== input.userColor && nodeBoard.isStalemate()) {
    const userWasWinning = compareRelativeScores(prevScore, cpScore(-ALREADY_WINNING_CP)) <= 0;
    if (!userWasWinning) {
      return null;
    }
    const setupMove = normalizeUci(plyInput.uci);
    const arrowDuel = await verifyArrowDuelPair({
      engine,
      decisionFen: plyInput.fenBefore,
      blunderMove: setupMove,
      expectedUserColor: input.userColor,
      limit: deepLimit,
      ...(signal !== undefined ? { signal } : {})
    });
    if (!arrowDuel) {
      return null;
    }
    const finalArrowDuel: ExtractedArrowDuelMeta = {
      ...arrowDuel,
      punishmentLine: []
    };
    const clockMetrics = extractClockMetrics(
      input.plies,
      plyIndex,
      "own_blunder_punished",
      input.timeControl
    );
    const prevCp = relativeScoreToCp(prevScore, ARROW_DUEL_MATE_SCORE);
    const swing = Math.max(0, winChances(cpScore(0)) - winChances(prevScore));
    const tagResult = tagPuzzle({
      initialFen: plyInput.fenBefore,
      solutionMoves: [setupMove],
      cp: 0,
      ply: plyInput.ply
    });
    const themes = [...tagResult.themes];
    return {
      kind: "puzzle",
      puzzle: buildExtractedPuzzle({
        gameId: input.gameId,
        ply: plyInput.ply,
        moveNumber: fenFullmoveNumber(plyInput.fenBefore),
        puzzleKind: "arrow_duel",
        momentKind: "own_blunder_punished",
        userColor: input.userColor,
        puzzleColor: input.userColor,
        initialFen: finalArrowDuel.decisionFen,
        solutionMoves: [finalArrowDuel.blunderMove],
        prevCp,
        cp: 0,
        winChanceSwing: swing,
        arrowDuel: finalArrowDuel,
        themes,
        lengthTag: "oneMove",
        phaseTag: tagResult.phaseTag,
        clockMetrics
      })
    };
  }

  // Any other game-over position (e.g. checkmate delivered by the user) has no refutation to learn.
  if (legalRepliesCount === 0) {
    return null;
  }

  const prevCp = relativeScoreToCp(prevScore, ARROW_DUEL_MATE_SCORE);
  const isMateOpportunity =
    isForcedMateWithin(currentScore, MAX_MATE_SOON) &&
    !isForcedMateWithin(prevScore, MAX_MATE_SOON);

  // Already-winning guard: skip if prevScore > +300 cp unless a NEW forced Mate in 1..5 appears.
  if (compareRelativeScores(prevScore, cpScore(ALREADY_WINNING_CP)) > 0 && !isMateOpportunity) {
    return null;
  }

  let candidate: RawCandidate | null = null;
  const isThrownWinFromWinningPosition =
    winner !== input.userColor &&
    compareRelativeScores(prevScore, cpScore(-ALREADY_WINNING_CP)) <= 0;
  const matchesStandardAdvantage =
    compareRelativeScores(currentScore, cpScore(MIN_OPPORTUNITY_SCORE_CP)) >= 0 &&
    winChances(currentScore) > winChances(prevScore) + WIN_CHANCE_SWING_THRESHOLD;
  const isThrownWinOwnBlunder =
    !matchesStandardAdvantage &&
    isThrownWinFromWinningPosition &&
    compareRelativeScores(currentScore, cpScore(THROWN_WIN_OPPONENT_MIN_CP)) >= 0 &&
    winChances(currentScore) > winChances(prevScore) + WIN_CHANCE_SWING_THRESHOLD;

  let mateFallbackOwnBlunder = false;
  const rootPairOut: { value: NextMovesPair | null } = { value: null };
  if (isMateOpportunity) {
    const mateSolution = await cookMate({
      engine,
      fen: plyInput.fenAfter,
      winner,
      deepLimit,
      mateDefenseLimit,
      remainingPlies: MAX_MATE_SOON * 2,
      depth: 0,
      rootPairOut,
      ...(signal !== undefined ? { signal } : {})
    });
    if (!mateSolution || mateSolution.length === 0) {
      // When a user's own move allowed a forced mate with multiple winning attacker lines,
      // `cookMate` returns null — fall through to the own-blunder Arrow Duel branch instead
      // of silently dropping the blunder (subject to the normal -150 best-move floor).
      if (winner !== input.userColor && !signal?.aborted) {
        mateFallbackOwnBlunder = true;
      } else {
        return null;
      }
    } else {
      const foundWinningLine = await checkIfUserFoundLine({
        engine,
        plies: input.plies,
        startPlyIndex: plyIndex,
        solutionMoves: mateSolution,
        winner,
        ...(input.gameResult !== undefined ? { gameResult: input.gameResult } : {}),
        depth: foundLineDepth,
        ...(signal !== undefined ? { signal } : {})
      });

      const hasNextPly = input.plies[plyIndex + 1] !== undefined;
      const momentKind: GamePuzzleMomentKind =
        winner === input.userColor
          ? foundWinningLine
            ? "opponent_mistake_caught"
            : "opponent_mistake_missed"
          : foundWinningLine || !hasNextPly
            ? "own_mistake_punished"
            : "own_mistake_escaped";

      const mateCount = Math.max(1, Math.ceil(mateSolution.length / 2));
      candidate = {
        momentKind,
        winningMoves: mateSolution,
        prevCp,
        cp: relativeScoreToCp(mateScore(mateCount), ARROW_DUEL_MATE_SCORE),
        winChanceSwing: Math.max(0, 1 - winChances(prevScore)),
        isMultiSolutionBlunder: false
      };
    }
  }
  if (!candidate && (matchesStandardAdvantage || isThrownWinOwnBlunder || mateFallbackOwnBlunder)) {
    const cooked = isThrownWinOwnBlunder || mateFallbackOwnBlunder
      ? null
      : await cookAdvantage({
          engine,
          fen: plyInput.fenAfter,
          winner,
          deepLimit,
          seenPositions: new Set(seenPositions),
          depth: 0,
          rootPairOut,
          ...(signal !== undefined ? { signal } : {})
        });

    const pruned = cooked ? [...cooked] : [];
    while (pruned.length > 0 && (pruned.length % 2 === 0 || !pruned[pruned.length - 1]?.second)) {
      pruned.pop();
    }

    if (pruned.length === 0) {
      // If `cookAdvantage` returned only forced single-legal-move replies for an opponent_* puzzle,
      // skip (the learner had no real choice). For own_* blunders (e.g. Qxh5+ -> gxh5 or Qg5+ -> f6),
      // fall through to the blunder branch so Arrow Duel can still compare bestMove vs blunderMove.
      if (cooked && cooked.length > 0 && winner === input.userColor) {
        return null;
      }
      // Multi-solution / forced-reply blunder branch: reuse the depth-0 `getNextMoves` result from
      // `cookAdvantage` when available instead of paying a duplicate 250k-node MultiPV=3 search.
      const moves =
        rootPairOut.value ??
        (await getNextMoves(engine, plyInput.fenAfter, winner, deepLimit, signal));
      if (!moves) {
        return null;
      }
      const minDeepScoreCp = isThrownWinFromWinningPosition
        ? THROWN_WIN_OPPONENT_MIN_CP
        : MIN_OPPORTUNITY_SCORE_CP;
      if (
        compareRelativeScores(moves.best.score, cpScore(minDeepScoreCp)) < 0 ||
        winChances(moves.best.score) <= winChances(prevScore) + WIN_CHANCE_SWING_THRESHOLD
      ) {
        return null;
      }

      const foundWinningLine = await checkIfUserFoundLine({
        engine,
        plies: input.plies,
        startPlyIndex: plyIndex,
        solutionMoves: [moves.best.move],
        winner,
        ...(input.gameResult !== undefined ? { gameResult: input.gameResult } : {}),
        depth: foundLineDepth,
        ...(signal !== undefined ? { signal } : {})
      });

      const hasNextPly = input.plies[plyIndex + 1] !== undefined;
      const momentKind: GamePuzzleMomentKind =
        winner === input.userColor
          ? foundWinningLine
            ? "opponent_blunder_caught"
            : "opponent_blunder_missed"
          : foundWinningLine || !hasNextPly
            ? "own_blunder_punished"
            : "own_blunder_escaped";

      const taggingMoves =
        moves.best.pv.length >= 3 ? moves.best.pv.slice(0, 3) : undefined;

      candidate = {
        momentKind,
        winningMoves: [moves.best.move],
        prevCp,
        cp: relativeScoreToCp(moves.best.score, ARROW_DUEL_MATE_SCORE),
        winChanceSwing: Math.max(0, winChances(moves.best.score) - winChances(prevScore)),
        isMultiSolutionBlunder: true,
        ...(taggingMoves !== undefined ? { taggingMoves } : {}),
        ...(moves.best.rawLine !== undefined ? { afterBestLine: moves.best.rawLine } : {}),
        afterBestPv: moves.best.pv
      };
    } else {
      const firstScore = pruned[0]!.best.score;
      const lastScore = pruned[pruned.length - 1]!.best.score;
      // Depth-10 hallucination guard on advantage branch.
      if (
        compareRelativeScores(firstScore, cpScore(MIN_OPPORTUNITY_SCORE_CP)) < 0 ||
        compareRelativeScores(lastScore, cpScore(MIN_OPPORTUNITY_SCORE_CP)) < 0 ||
        winChances(firstScore) <= winChances(prevScore) + WIN_CHANCE_SWING_THRESHOLD
      ) {
        return null;
      }

      const winningMoves = pruned.map((p) => p.best.move);
      const foundWinningLine = await checkIfUserFoundLine({
        engine,
        plies: input.plies,
        startPlyIndex: plyIndex,
        solutionMoves: winningMoves,
        winner,
        ...(input.gameResult !== undefined ? { gameResult: input.gameResult } : {}),
        depth: foundLineDepth,
        ...(signal !== undefined ? { signal } : {})
      });

      const hasNextPly = input.plies[plyIndex + 1] !== undefined;
      const momentKind: GamePuzzleMomentKind =
        winner === input.userColor
          ? foundWinningLine
            ? "opponent_mistake_caught"
            : "opponent_mistake_missed"
          : foundWinningLine || !hasNextPly
            ? "own_mistake_punished"
            : "own_mistake_escaped";

      candidate = {
        momentKind,
        winningMoves,
        prevCp,
        cp: relativeScoreToCp(lastScore, ARROW_DUEL_MATE_SCORE),
        winChanceSwing: Math.max(0, winChances(firstScore) - winChances(prevScore)),
        isMultiSolutionBlunder: false,
        ...(pruned[0]!.best.rawLine !== undefined ? { afterBestLine: pruned[0]!.best.rawLine } : {}),
        afterBestPv: pruned[0]!.best.pv
      };
    }
  }
  if (!candidate) {
    return null;
  }

  // --- 8-Case Routing ---

  // 1) opponent_*_caught -> NEVER emit as puzzle; return celebration highlight.
  if (
    candidate.momentKind === "opponent_mistake_caught" ||
    candidate.momentKind === "opponent_blunder_caught"
  ) {
    const userReply = input.plies[plyIndex + 1];
    const highlightPly = userReply ?? plyInput;
    const highlightUci = normalizeUci(highlightPly.uci);
    return {
      kind: "highlight",
      highlight: {
        ply: highlightPly.ply,
        moveNumber: fenFullmoveNumber(highlightPly.fenBefore),
        momentKind: candidate.momentKind,
        uci: highlightUci,
        san: highlightPly.san ?? sanForUci(highlightPly.fenBefore, highlightUci),
        winChanceGain: Math.round(candidate.winChanceSwing * 10000) / 10000
      }
    };
  }

  const setupMove = normalizeUci(plyInput.uci);
  const rawTacticalMoves = [setupMove, ...candidate.winningMoves];
  const enrichedPvMoves = candidate.taggingMoves
    ? [setupMove, ...candidate.taggingMoves]
    : undefined;

  const tagResult = enrichedPvMoves
    ? tagPuzzleWithPvEnrichment({
        initialFen: plyInput.fenBefore,
        solutionMoves: rawTacticalMoves,
        cp: candidate.cp,
        ply: plyInput.ply,
        pvMoves: enrichedPvMoves
      })
    : tagPuzzle({
        initialFen: plyInput.fenBefore,
        solutionMoves: rawTacticalMoves,
        cp: candidate.cp,
        ply: plyInput.ply
      });

  const themes = [...tagResult.themes];
  if (checkZugzwangEnabled && !candidate.isMultiSolutionBlunder) {
    const isZugzwang = await checkZugzwang({
      engine,
      initialFen: plyInput.fenBefore,
      solutionMoves: rawTacticalMoves,
      limit: deepLimit,
      ...(signal !== undefined ? { signal } : {})
    });
    if (isZugzwang && !themes.includes("zugzwang")) {
      themes.push("zugzwang");
    }
  }

  const clockMetrics = extractClockMetrics(input.plies, plyIndex, candidate.momentKind, input.timeControl);
  const gameTimeClass = normalizeTimeClass(input.timeControl);

  // 2) own_* (punished AND escaped) -> ALWAYS generate puzzle!
  // Prioritize Arrow Duel on parentFen (`fenBefore`), falling back to `line` only when a clean unique tactical line exists.
  if (OWN_MOMENT_KINDS.has(candidate.momentKind)) {
    const arrowDuel = await verifyArrowDuelPair({
      engine,
      decisionFen: plyInput.fenBefore,
      blunderMove: setupMove,
      expectedUserColor: input.userColor,
      limit: deepLimit,
      ...(candidate.afterBestPv !== undefined
        ? { precomputedAfterBlunderPv: candidate.afterBestPv }
        : {}),
      ...(signal !== undefined ? { signal } : {})
    });

    if (arrowDuel) {
      const cookedPunishment = !candidate.isMultiSolutionBlunder
        ? extractLegalMoveSequence(plyInput.fenAfter, candidate.winningMoves)
        : [];
      const rawTrimmedCooked =
        cookedPunishment.length > 0
          ? trimPunishmentLineToTacticalPayoff(
              plyInput.fenAfter,
              cookedPunishment,
              ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES
            )
          : [];
      // If `cookAdvantage` already proved a multi-ply unique forcing sequence whose point is
      // positional or follows an even trade (e.g. Bxe7 Qxe7 Ne5), preserve that unique cooked line
      // up to the tactical cap rather than clipping it back to a bare 1-ply trade.
      const cookedOddCap = Math.min(
        ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES,
        cookedPunishment.length % 2 === 1
          ? cookedPunishment.length
          : Math.max(1, cookedPunishment.length - 1)
      );
      const trimmedCooked =
        cookedPunishment.length > 1 && rawTrimmedCooked.length === 1
          ? cookedPunishment.slice(0, cookedOddCap)
          : rawTrimmedCooked;
      const trimmedPv = trimPunishmentLineToTacticalPayoff(
        plyInput.fenAfter,
        arrowDuel.punishmentLine,
        ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES
      );
      const pvMatchesCookedStart =
        trimmedCooked.length === 0 ||
        (trimmedPv.length > 0 && trimmedPv[0] === trimmedCooked[0]);
      const pvExceedsCapOverCooked =
        trimmedCooked.length >= 3 && trimmedPv.length > ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES;
      const punishmentLine =
        trimmedCooked.length > 0 &&
        (trimmedCooked.length >= trimmedPv.length || !pvMatchesCookedStart || pvExceedsCapOverCooked)
          ? trimmedCooked
          : trimmedPv.length > 0
            ? trimmedPv
            : trimmedCooked;
      const finalArrowDuel: ExtractedArrowDuelMeta = {
        ...arrowDuel,
        punishmentLine
      };

      return {
        kind: "puzzle",
        puzzle: buildExtractedPuzzle({
          gameId: input.gameId,
          ply: plyInput.ply,
          moveNumber: fenFullmoveNumber(plyInput.fenBefore),
          puzzleKind: "arrow_duel",
          momentKind: candidate.momentKind,
          userColor: input.userColor,
          puzzleColor: input.userColor,
          initialFen: finalArrowDuel.decisionFen,
          solutionMoves: [finalArrowDuel.blunderMove, ...finalArrowDuel.punishmentLine],
          prevCp: candidate.prevCp,
          cp: candidate.cp,
          winChanceSwing: candidate.winChanceSwing,
          arrowDuel: finalArrowDuel,
          themes,
          lengthTag: "oneMove",
          phaseTag: tagResult.phaseTag,
          clockMetrics,
          timeClass: gameTimeClass
        })
      };
    }

    // Fallback to `line` only if a clean unique tactical line exists with a real swing
    // (never emit zero-swing garbage-time mates or bare 1-move motif-less same-square recaptures when Arrow Duel failed).
    const hasSpecificFallbackMotif = themes.some(
      (tag) => !NON_SPECIFIC_AUTO_REVIEW_TAGS.has(tag.trim().toLowerCase())
    );
    const isBareSameSquareRecapture =
      rawTacticalMoves.length === 2 &&
      !hasSpecificFallbackMotif &&
      rawTacticalMoves[0]!.length >= 4 &&
      rawTacticalMoves[1]!.length >= 4 &&
      rawTacticalMoves[0]!.slice(2, 4) === rawTacticalMoves[1]!.slice(2, 4);
    if (
      !candidate.isMultiSolutionBlunder &&
      candidate.winChanceSwing >= MIN_FALLBACK_LINE_WIN_CHANCE_SWING &&
      !isBareSameSquareRecapture
    ) {
      return {
        kind: "puzzle",
        puzzle: buildExtractedPuzzle({
          gameId: input.gameId,
          ply: plyInput.ply,
          moveNumber: fenFullmoveNumber(plyInput.fenBefore),
          puzzleKind: "line",
          momentKind: candidate.momentKind,
          userColor: input.userColor,
          puzzleColor: winner,
          initialFen: plyInput.fenBefore,
          solutionMoves: rawTacticalMoves,
          prevCp: candidate.prevCp,
          cp: candidate.cp,
          winChanceSwing: candidate.winChanceSwing,
          themes,
          lengthTag: tagResult.lengthTag,
          phaseTag: tagResult.phaseTag,
          clockMetrics,
          timeClass: gameTimeClass
        })
      };
    }

    return null;
  }

  // 3) opponent_blunder_missed -> Arrow Duel on nodeFen (`fenAfter`) comparing bestMove vs user's actual missed move.
  if (candidate.momentKind === "opponent_blunder_missed") {
    const actualUserPly = input.plies[plyIndex + 1];
    if (!actualUserPly) {
      return null;
    }

    const arrowDuel = await verifyArrowDuelPair({
      engine,
      decisionFen: plyInput.fenAfter,
      blunderMove: actualUserPly.uci,
      expectedUserColor: input.userColor,
      limit: deepLimit,
      ...(candidate.afterBestLine !== undefined
        ? { precomputedBestLine: candidate.afterBestLine }
        : {}),
      ...(signal !== undefined ? { signal } : {})
    });
    if (!arrowDuel) {
      return null;
    }

    const finalArrowDuel: ExtractedArrowDuelMeta = {
      ...arrowDuel,
      punishmentLine: trimPunishmentLineToTacticalPayoff(
        actualUserPly.fenAfter,
        arrowDuel.punishmentLine,
        ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES
      )
    };

    return {
      kind: "puzzle",
      puzzle: buildExtractedPuzzle({
        gameId: input.gameId,
        ply: actualUserPly.ply,
        moveNumber: fenFullmoveNumber(plyInput.fenAfter),
        puzzleKind: "arrow_duel",
        momentKind: candidate.momentKind,
        userColor: input.userColor,
        puzzleColor: input.userColor,
        initialFen: finalArrowDuel.decisionFen,
        solutionMoves: [finalArrowDuel.blunderMove, ...finalArrowDuel.punishmentLine],
        prevCp: candidate.prevCp,
        cp: candidate.cp,
        winChanceSwing: candidate.winChanceSwing,
        arrowDuel: finalArrowDuel,
        themes,
        lengthTag: "oneMove",
        phaseTag: tagResult.phaseTag,
        clockMetrics,
        timeClass: gameTimeClass
      })
    };
  }

  // 4) opponent_mistake_missed -> `line` puzzle with unique multi-move / mate line.
  return {
    kind: "puzzle",
    puzzle: buildExtractedPuzzle({
      gameId: input.gameId,
      ply: plyInput.ply,
      moveNumber: fenFullmoveNumber(plyInput.fenBefore),
      puzzleKind: "line",
      momentKind: candidate.momentKind,
      userColor: input.userColor,
      puzzleColor: winner,
      initialFen: plyInput.fenBefore,
      solutionMoves: rawTacticalMoves,
      prevCp: candidate.prevCp,
      cp: candidate.cp,
      winChanceSwing: candidate.winChanceSwing,
      themes,
      lengthTag: tagResult.lengthTag,
      phaseTag: tagResult.phaseTag,
      clockMetrics,
      timeClass: gameTimeClass
    })
  };
}

function decisionFenForPuzzle(
  puzzle: Pick<ExtractedGamePuzzle, "puzzleKind" | "initialFen" | "solutionMoves" | "arrowDuel">
): string {
  if (puzzle.puzzleKind === "arrow_duel") {
    return puzzle.arrowDuel?.decisionFen ?? puzzle.initialFen;
  }
  const setupMove = puzzle.solutionMoves[0];
  if (setupMove) {
    return fenAfterUci(puzzle.initialFen, setupMove) ?? puzzle.initialFen;
  }
  return puzzle.initialFen;
}

function decisionKeyForExtractedPuzzle(
  puzzle: Pick<
    ExtractedGamePuzzle,
    "puzzleKind" | "puzzleColor" | "initialFen" | "solutionMoves" | "arrowDuel"
  >
): string {
  const decisionFen = decisionFenForPuzzle(puzzle);
  return `${puzzle.puzzleColor}|${fenPositionKey(decisionFen)}`;
}

function candidateDecisionPriority(puzzle: Pick<ExtractedGamePuzzle, "puzzleKind" | "momentKind">): number {
  if (puzzle.momentKind === "opponent_mistake_missed" && puzzle.puzzleKind === "line") {
    return 3;
  }
  if (puzzle.momentKind === "opponent_blunder_missed" && puzzle.puzzleKind === "arrow_duel") {
    return 2;
  }
  if (puzzle.puzzleKind === "arrow_duel") {
    return 1;
  }
  return 0;
}

function prefersCandidatePuzzle(
  candidate: ExtractedGamePuzzle,
  existing: ExtractedGamePuzzle
): boolean {
  const candidatePriority = candidateDecisionPriority(candidate);
  const existingPriority = candidateDecisionPriority(existing);
  if (candidatePriority !== existingPriority) {
    return candidatePriority > existingPriority;
  }
  if (candidate.caliberScore !== existing.caliberScore) {
    return candidate.caliberScore > existing.caliberScore;
  }
  return candidate.winChanceSwing > existing.winChanceSwing;
}

function buildExtractedPuzzle(params: {
  gameId: string | undefined;
  ply: number;
  moveNumber: number;
  puzzleKind: "line" | "arrow_duel";
  momentKind: GamePuzzleMomentKind;
  userColor: Color;
  puzzleColor: Color;
  initialFen: string;
  solutionMoves: string[];
  prevCp: number;
  cp: number;
  winChanceSwing: number;
  arrowDuel?: ExtractedArrowDuelMeta;
  themes: string[];
  lengthTag: ExtractedGamePuzzle["lengthTag"];
  phaseTag: ExtractedGamePuzzle["phaseTag"];
  clockMetrics: { clockRemainingSec?: number; timeSpentSec?: number };
  timeClass?: GameTimeClass;
}): ExtractedGamePuzzle {
  const decisionFen = decisionFenForPuzzle(params);
  const gradedMovesKey =
    params.puzzleKind === "arrow_duel"
      ? `${params.arrowDuel?.bestMove?.trim().toLowerCase() ?? ""}:${
          (params.arrowDuel?.blunderMove ?? params.solutionMoves[0])?.trim().toLowerCase() ?? ""
        }`
      : `${params.solutionMoves[0]?.trim().toLowerCase() ?? ""}:${
          params.solutionMoves[1]?.trim().toLowerCase() ?? ""
        }`;
  const idSeed = [
    params.gameId ?? "game",
    params.puzzleKind,
    params.puzzleColor,
    fenPositionKey(decisionFen),
    gradedMovesKey
  ].join(":");

  const base: Omit<ExtractedGamePuzzle, "caliberScore"> = {
    idSeed,
    ply: params.ply,
    moveNumber: params.moveNumber,
    puzzleKind: params.puzzleKind,
    momentKind: params.momentKind,
    userColor: params.userColor,
    puzzleColor: params.puzzleColor,
    initialFen: params.initialFen,
    solutionMoves: params.solutionMoves,
    prevCp: params.prevCp,
    cp: params.cp,
    winChanceSwing: Math.round(params.winChanceSwing * 10000) / 10000,
    ...(params.arrowDuel !== undefined ? { arrowDuel: params.arrowDuel } : {}),
    themes: params.themes,
    lengthTag: params.lengthTag,
    phaseTag: params.phaseTag,
    ...(params.clockMetrics.clockRemainingSec !== undefined
      ? { clockRemainingSec: params.clockMetrics.clockRemainingSec }
      : {}),
    ...(params.clockMetrics.timeSpentSec !== undefined
      ? { timeSpentSec: params.clockMetrics.timeSpentSec }
      : {})
  };

  return {
    ...base,
    caliberScore: computeCaliberScore(base, params.timeClass ?? "unknown")
  };
}

async function getNextMoves(
  engine: PuzzleExtractionEngine,
  fen: string,
  winner: Color,
  limit: SearchLimitConfig,
  signal?: AbortSignal
): Promise<NextMovesPair | null> {
  const board = new Chess(fen);
  if (board.isGameOver()) {
    return null;
  }

  // MultiPV=2 reaches the same search depth as MultiPV=3 in ~55-60% of the node budget
  // (no caller reads a 3rd candidate line), so scale the node cap proportionally while
  // keeping `limit.depth` intact and preserving the full `deepLimit` for Arrow Duel checks.
  const cookLimit: SearchLimitConfig =
    limit.nodes !== undefined
      ? { ...limit, nodes: Math.max(40_000, Math.round(limit.nodes * 0.6)) }
      : limit;

  const rawLines = await engine.analyze({
    fen,
    ...cookLimit,
    multiPv: 2,
    priority: "batch",
    ...(signal !== undefined ? { signal } : {})
  });

  const sorted = sortAnalysisLines(rawLines);
  const firstLine = sorted[0];
  if (!firstLine || !firstLine.move) {
    return null;
  }

  const best = toCandidate(firstLine, winner);
  const second = sorted[1]?.move ? toCandidate(sorted[1], winner) : undefined;
  const third = sorted[2]?.move ? toCandidate(sorted[2], winner) : undefined;

  return {
    best,
    ...(second !== undefined ? { second } : {}),
    ...(third !== undefined ? { third } : {})
  };
}

async function cookMate(params: {
  engine: PuzzleExtractionEngine;
  fen: string;
  winner: Color;
  deepLimit: SearchLimitConfig;
  mateDefenseLimit: SearchLimitConfig;
  remainingPlies: number;
  depth?: number;
  rootPairOut?: { value: NextMovesPair | null };
  signal?: AbortSignal;
}): Promise<string[] | null> {
  const {
    engine,
    fen,
    winner,
    deepLimit,
    mateDefenseLimit,
    remainingPlies,
    depth = 0,
    rootPairOut,
    signal
  } = params;
  const board = new Chess(fen);

  if (board.isCheckmate()) {
    return board.turn() !== winner ? [] : null;
  }
  if (board.isGameOver() || remainingPlies <= 0) {
    return null;
  }

  let move: string | null = null;
  if (board.turn() === winner) {
    const pair = await getNextMoves(engine, fen, winner, deepLimit, signal);
    if (depth === 0 && rootPairOut) {
      rootPairOut.value = pair;
    }
    if (!pair || !isValidAttack(pair.best, pair.second)) {
      return null;
    }
    if (!isForcedMateWithin(pair.best.score, MAX_MATE_SOON)) {
      return null;
    }
    move = pair.best.move;
  } else {
    const defenseLines = await engine.analyze({
      fen,
      ...mateDefenseLimit,
      multiPv: 1,
      priority: "batch",
      ...(signal !== undefined ? { signal } : {})
    });
    const topDefense = sortAnalysisLines(defenseLines)[0];
    move = topDefense?.move ? normalizeUci(topDefense.move) : null;
  }

  if (!move) {
    return null;
  }

  const nextFen = fenAfterUci(fen, move);
  if (!nextFen) {
    return null;
  }

  const followUp = await cookMate({
    engine,
    fen: nextFen,
    winner,
    deepLimit,
    mateDefenseLimit,
    remainingPlies: remainingPlies - 1,
    depth: depth + 1,
    ...(signal !== undefined ? { signal } : {})
  });
  if (followUp === null) {
    return null;
  }

  return [move, ...followUp];
}

async function cookAdvantage(params: {
  engine: PuzzleExtractionEngine;
  fen: string;
  winner: Color;
  deepLimit: SearchLimitConfig;
  seenPositions: Set<string>;
  depth: number;
  rootPairOut?: { value: NextMovesPair | null };
  signal?: AbortSignal;
}): Promise<NextMovesPair[] | null> {
  const { engine, fen, winner, deepLimit, seenPositions, depth, rootPairOut, signal } = params;

  if (depth >= MAX_COOK_ADVANTAGE_PLIES) {
    return [];
  }

  const board = new Chess(fen);
  if (board.isGameOver()) {
    return [];
  }

  const posKey = fenPositionKey(fen);
  // Repetition guard inside the cooked tactical line (matches board.is_repetition(2)).
  if (depth > 0 && seenPositions.has(posKey)) {
    return null;
  }

  const pair = await getNextMoves(engine, fen, winner, deepLimit, signal);
  if (depth === 0 && rootPairOut) {
    rootPairOut.value = pair;
  }
  if (!pair) {
    return [];
  }

  if (board.turn() === winner && !isValidAttack(pair.best, pair.second)) {
    return [];
  }

  const nextFen = fenAfterUci(fen, pair.best.move);
  if (!nextFen) {
    return [];
  }

  const nextSeen = isIrreversibleMove(fen, pair.best.move)
    ? new Set<string>()
    : new Set<string>(seenPositions);
  nextSeen.add(posKey);

  const followUp = await cookAdvantage({
    engine,
    fen: nextFen,
    winner,
    deepLimit,
    seenPositions: nextSeen,
    depth: depth + 1,
    ...(signal !== undefined ? { signal } : {})
  });
  if (followUp === null) {
    return null;
  }

  return [pair, ...followUp];
}

async function evaluatePositionForPov(
  engine: PuzzleExtractionEngine,
  board: Chess,
  pov: Color,
  depth: number,
  signal?: AbortSignal,
  fallbackEval?: GamePlyEvalInput["evalAfter"]
): Promise<RelativeScore | null> {
  if (board.isCheckmate()) {
    return board.turn() !== pov ? mateScore(0) : mateScore(-0);
  }
  if (board.isDraw()) {
    return cpScore(0);
  }

  const lines = await engine.analyze({
    fen: board.fen(),
    depth,
    nodes: CHECK_FOUND_LINE_NODES,
    multiPv: 1,
    priority: "batch",
    ...(signal !== undefined ? { signal } : {})
  });
  const top = sortAnalysisLines(lines)[0];
  if (top) {
    return scoreForPov(top.score, pov);
  }
  if (fallbackEval) {
    return scoreForPov(fallbackEval, pov);
  }
  return null;
}

function resolvePlyClock(ply?: GamePlyEvalInput): number | undefined {
  if (!ply) {
    return undefined;
  }
  if (ply.clockRemainingSec !== undefined && Number.isFinite(ply.clockRemainingSec)) {
    return Math.round(ply.clockRemainingSec * 100) / 100;
  }
  return parseClockSecondsFromComment(ply.comment);
}

function extractClockMetrics(
  plies: readonly GamePlyEvalInput[],
  plyIndex: number,
  momentKind: GamePuzzleMomentKind,
  timeControl?: string
): { clockRemainingSec?: number; timeSpentSec?: number } {
  const isOwn = OWN_MOMENT_KINDS.has(momentKind);
  const decisionPly = isOwn ? plies[plyIndex] : plies[plyIndex + 1];
  const prevUserPly = isOwn ? plies[plyIndex - 2] : plies[plyIndex - 1];

  const rem = resolvePlyClock(decisionPly);
  if (rem === undefined || !decisionPly) {
    return {};
  }

  const { baseSec, incSec } = parseTimeControl(timeControl);
  const prevClock = resolvePlyClock(prevUserPly);

  let spent: number | undefined;
  if (prevClock !== undefined) {
    spent = Math.max(0, Math.round((prevClock + incSec - rem) * 100) / 100);
  } else if (baseSec !== null && decisionPly.ply <= 2) {
    spent = Math.max(0, Math.round((baseSec - rem) * 100) / 100);
  }

  return {
    clockRemainingSec: rem,
    ...(spent !== undefined ? { timeSpentSec: spent } : {})
  };
}

function toCandidate(line: EngineAnalysisLine, winner: Color): EngineMoveCandidate {
  const move = normalizeUci(line.move);
  const pv = line.pv.length > 0 ? line.pv.map(normalizeUci) : [move];
  return {
    move,
    score: scoreForPov(line.score, winner),
    pv,
    rawLine: line
  };
}

function extractLegalMoveSequence(startFen: string, moves: readonly string[]): string[] {
  if (moves.length === 0) {
    return [];
  }
  let board: Chess;
  try {
    board = new Chess(startFen);
  } catch {
    return [];
  }
  const legal: string[] = [];
  for (const rawMove of moves) {
    const move = normalizeUci(rawMove);
    if (move.length < 4 || !tryPlayUci(board, move)) {
      break;
    }
    legal.push(move);
  }
  return legal;
}

function sortAnalysisLines(lines: readonly EngineAnalysisLine[]): EngineAnalysisLine[] {
  return [...lines].sort((a, b) => a.multipv - b.multipv);
}
