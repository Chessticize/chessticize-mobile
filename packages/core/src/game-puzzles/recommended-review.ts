import {
  classifyClockBucket,
  type GameTimeClass
} from "../game-review/pgn-parser.ts";
import type { GamePlatform } from "../game-import/types.ts";
import type { UserGamePuzzleRatingSource } from "../types.ts";
import {
  isWithinReviewDifficultyBand,
  normalizeGameRatingToPuzzleScale
} from "./difficulty.ts";
import type { GamePuzzleMomentKind } from "./types.ts";

export const MIN_RECOMMENDED_CALIBER_SCORE = 60;

export const AUTO_REVIEW_REGULAR_MAX_PLIES = 6;
export const AUTO_REVIEW_LINE_MIN_CP = -75;
export const AUTO_REVIEW_ARROW_DUEL_MIN_CP = -150;

export const NON_SPECIFIC_AUTO_REVIEW_TAGS: ReadonlySet<string> = new Set<string>([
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

export const HARD_DISQUALIFYING_AUTO_REVIEW_TAGS: ReadonlySet<string> = new Set<string>([
  "matein4",
  "matein5",
  "mate_in_4",
  "mate_in_5",
  "verylong",
  "very_long"
]);

export interface ExternalGameRatingSignal {
  rating: number;
  platform: GamePlatform;
  timeClass?: string;
}

export interface InternalRatingSignal {
  rating: number;
  games: number;
}

export interface EffectiveReviewBenchmarkInput {
  gameRating?: ExternalGameRatingSignal;
  recentGameRatings?: readonly ExternalGameRatingSignal[];
  puzzleRatings?: readonly InternalRatingSignal[];
  maiaRatings?: readonly InternalRatingSignal[];
}

/**
 * Computes the player's effective Lichess-aligned reference rating for deciding whether a
 * game-extracted puzzle is within their recommended Review band (`<= benchmark + 300`).
 *
 * All external ratings are first calibrated onto the Lichess / Maia / puzzle Elo scale, then
 * combined via `max(...)` so:
 * - A low early Chessticize puzzle rating never drags down an established Chess.com / Lichess rating.
 * - A Chess.com Blitz rating never penalizes puzzles when the player's Chess.com Rapid (or Lichess)
 *   rating is higher.
 * - As the player's rating improves over time, previously stretch puzzles automatically unlock.
 */
export function computeEffectiveReviewBenchmarkRating(
  input: EffectiveReviewBenchmarkInput
): number | undefined {
  let best: number | undefined;
  const consider = (value: number | undefined): void => {
    if (value === undefined || !Number.isFinite(value)) {
      return;
    }
    if (best === undefined || value > best) {
      best = Math.round(value);
    }
  };

  if (input.gameRating && Number.isFinite(input.gameRating.rating)) {
    consider(
      normalizeGameRatingToPuzzleScale(
        input.gameRating.rating,
        input.gameRating.platform,
        input.gameRating.timeClass
      )
    );
  }
  for (const signal of input.recentGameRatings ?? []) {
    if (Number.isFinite(signal.rating)) {
      consider(
        normalizeGameRatingToPuzzleScale(signal.rating, signal.platform, signal.timeClass)
      );
    }
  }
  for (const signal of input.puzzleRatings ?? []) {
    if (signal.games >= 3 && Number.isFinite(signal.rating)) {
      consider(signal.rating);
    }
  }
  for (const signal of input.maiaRatings ?? []) {
    if (signal.games >= 1 && Number.isFinite(signal.rating)) {
      consider(signal.rating);
    }
  }
  return best;
}

export interface RecommendedGamePuzzleCandidate {
  id: string;
  gameId: string;
  gamePly: number;
  rating: number;
  ratingSource?: UserGamePuzzleRatingSource;
  clockRemainingSec?: number;
  timeSpentSec?: number;
  timeClass?: string;
  caliberScore?: number;
  archived?: boolean;
  /** Optional structural fields shared with `StoredUserPuzzle` and `ExtractedGamePuzzle` for hard pedagogy gating. */
  puzzleKind?: "line" | "arrow_duel";
  momentKind?: GamePuzzleMomentKind;
  themes?: readonly string[];
  lengthTag?: string;
  solutionMoves?: readonly string[];
  cp?: number;
  stockfishBestMove?: string;
  arrowDuel?: {
    decisionFen: string;
    bestMove: string;
    blunderMove: string;
  };
}

/**
 * Shared hard pedagogy & caliber eligibility predicate used by extraction,
 * Games Hub recommendations, and auto-enrollment.
 *
 * Hard-excludes:
 * - Caught highlights (`opponent_*_caught`)
 * - Severe time-trouble / impulsive blunders (using `classifyClockBucket`)
 * - `veryLong` / `mateIn4` / `mateIn5` / >6-ply lines and motif-less multi-move lines
 * - Thrown-win Arrow Duels below `-150 cp` (aligned with `THROWN_WIN_OPPONENT_MIN_CP`)
 *   and `line` puzzles below `-75 cp` (`MIN_OPPORTUNITY_SCORE_CP`).
 */
export function isPuzzlePedagogyEligibleForReview(
  puzzle: Pick<
    RecommendedGamePuzzleCandidate,
    | "puzzleKind"
    | "momentKind"
    | "themes"
    | "lengthTag"
    | "solutionMoves"
    | "cp"
    | "stockfishBestMove"
    | "arrowDuel"
    | "clockRemainingSec"
    | "timeSpentSec"
    | "timeClass"
  >
): boolean {
  if (
    puzzle.momentKind === "opponent_mistake_caught" ||
    puzzle.momentKind === "opponent_blunder_caught"
  ) {
    return false;
  }

  const bucket = classifyClockBucket({
    ...(puzzle.clockRemainingSec !== undefined
      ? { clockRemainingSec: puzzle.clockRemainingSec }
      : {}),
    ...(puzzle.timeSpentSec !== undefined ? { timeSpentSec: puzzle.timeSpentSec } : {}),
    timeClass: normalizeTimeClassForClock(puzzle.timeClass)
  });
  if (bucket === "time_trouble" || bucket === "impulsive") {
    return false;
  }

  if (puzzle.cp !== undefined && Number.isFinite(puzzle.cp)) {
    const minCp =
      puzzle.puzzleKind === "arrow_duel"
        ? AUTO_REVIEW_ARROW_DUEL_MIN_CP
        : AUTO_REVIEW_LINE_MIN_CP;
    if (puzzle.cp < minCp) {
      return false;
    }
  }

  if (puzzle.puzzleKind === "arrow_duel") {
    if (puzzle.arrowDuel) {
      if (
        puzzle.arrowDuel.decisionFen.length === 0 ||
        puzzle.arrowDuel.bestMove.trim().toLowerCase() ===
          puzzle.arrowDuel.blunderMove.trim().toLowerCase()
      ) {
        return false;
      }
    } else if (puzzle.stockfishBestMove && puzzle.solutionMoves?.[0]) {
      if (
        puzzle.stockfishBestMove.trim().toLowerCase() ===
        puzzle.solutionMoves[0].trim().toLowerCase()
      ) {
        return false;
      }
    }
    return true;
  }

  if (puzzle.puzzleKind === "line") {
    if (puzzle.solutionMoves !== undefined) {
      if (
        puzzle.solutionMoves.length < 2 ||
        puzzle.solutionMoves.length > AUTO_REVIEW_REGULAR_MAX_PLIES
      ) {
        return false;
      }
    }
    if (puzzle.lengthTag === "veryLong") {
      return false;
    }
    if (puzzle.themes !== undefined) {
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
      if ((puzzle.solutionMoves?.length ?? 0) > 2 && !hasSpecificMotif) {
        return false;
      }
    }
  }

  return true;
}

export interface RecommendedGamePuzzleEligibilityOptions {
  userRating?: number;
  /**
   * When true (used by auto-enroll), puzzles whose rating is still a coarse
   * `game_anchor` wait until background difficulty rating finishes before
   * being auto-enrolled.
   */
  requireEstimatedRating?: boolean;
  /** Puzzle IDs the user previously removed/retired from Review and should not be re-recommended. */
  excludedPuzzleIds?: ReadonlySet<string>;
}

export interface SelectRecommendedGamePuzzlesOptions {
  getUserRating?: (gameId: string) => number | undefined;
  maxPerGame?: number;
  requireEstimatedRating?: boolean;
  /** Puzzle IDs the user previously removed/retired from Review and should not be re-recommended. */
  excludedPuzzleIds?: ReadonlySet<string>;
}

function normalizeTimeClassForClock(value: string | undefined): GameTimeClass {
  const normalized = value?.trim().toLowerCase();
  if (
    normalized === "bullet" ||
    normalized === "blitz" ||
    normalized === "rapid" ||
    normalized === "classical" ||
    normalized === "daily"
  ) {
    return normalized;
  }
  return "unknown";
}

export function isEligibleForRecommendedGamePuzzleReview(
  puzzle: RecommendedGamePuzzleCandidate,
  options: RecommendedGamePuzzleEligibilityOptions = {}
): boolean {
  if (puzzle.archived || options.excludedPuzzleIds?.has(puzzle.id)) {
    return false;
  }

  if (!isPuzzlePedagogyEligibleForReview(puzzle)) {
    return false;
  }

  if (
    puzzle.caliberScore !== undefined &&
    Number.isFinite(puzzle.caliberScore) &&
    puzzle.caliberScore < MIN_RECOMMENDED_CALIBER_SCORE
  ) {
    return false;
  }

  const hasEstimatedRating =
    puzzle.ratingSource !== undefined && puzzle.ratingSource !== "game_anchor";
  if (options.requireEstimatedRating && !hasEstimatedRating) {
    return false;
  }
  if (
    hasEstimatedRating &&
    !isWithinReviewDifficultyBand(puzzle.rating, options.userRating, undefined, puzzle.ratingSource)
  ) {
    return false;
  }

  return true;
}

/**
 * Selects recommended game-extracted puzzles for Spaced Repetition Review:
 * 1. Excludes time-pressure (<=15s remaining, or <=10s bullet) and impulsive (<=2s spent) blunders.
 * 2. Excludes puzzles above the player's conservative difficulty band (`filterRating <= benchmark + 300`).
 * 3. Keeps all eligible puzzles per game by default (extraction already caps per-game count), or
 *    at most `maxPerGame` highest-caliber puzzles per game when explicitly requested.
 */
export function selectRecommendedGamePuzzleIds(
  puzzles: readonly RecommendedGamePuzzleCandidate[],
  options: SelectRecommendedGamePuzzlesOptions = {}
): Set<string> {
  const maxPerGame = options.maxPerGame;
  if ((maxPerGame !== undefined && maxPerGame <= 0) || puzzles.length === 0) {
    return new Set();
  }

  const byGame = new Map<string, RecommendedGamePuzzleCandidate[]>();
  for (const puzzle of puzzles) {
    const userRating = options.getUserRating?.(puzzle.gameId);
    if (
      !isEligibleForRecommendedGamePuzzleReview(puzzle, {
        ...(userRating !== undefined ? { userRating } : {}),
        ...(options.requireEstimatedRating !== undefined
          ? { requireEstimatedRating: options.requireEstimatedRating }
          : {}),
        ...(options.excludedPuzzleIds !== undefined
          ? { excludedPuzzleIds: options.excludedPuzzleIds }
          : {})
      })
    ) {
      continue;
    }
    let list = byGame.get(puzzle.gameId);
    if (!list) {
      list = [];
      byGame.set(puzzle.gameId, list);
    }
    list.push(puzzle);
  }

  const recommended = new Set<string>();
  for (const list of byGame.values()) {
    list.sort((left, right) => {
      const scoreDiff = (right.caliberScore ?? 0) - (left.caliberScore ?? 0);
      if (scoreDiff !== 0) {
        return scoreDiff;
      }
      if (left.gamePly !== right.gamePly) {
        return left.gamePly - right.gamePly;
      }
      return left.id.localeCompare(right.id);
    });
    const kept = maxPerGame !== undefined ? list.slice(0, maxPerGame) : list;
    for (const puzzle of kept) {
      recommended.add(puzzle.id);
    }
  }
  return recommended;
}
