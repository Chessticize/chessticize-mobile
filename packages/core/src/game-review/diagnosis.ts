/**
 * Pure-TypeScript in-game weakness diagnosis aggregating analyzed games,
 * extracted personal puzzles, and optional ply evaluations into compact,
 * statistically calibrated insights without cluttering small samples.
 *
 * Blindspot significance uses a noise-filtered, recency-weighted Empirical
 * Bayes Beta-Binomial excess test against rating-band motif baselines (#775).
 * Clock timing buckets and weakness concepts align with
 * Chessticize/chessticize-server#629.
 */

import {
  computeFilterRatingForDifficulty,
  DEFAULT_MAX_REVIEW_ABOVE_USER_RATING
} from "../game-puzzles/difficulty.ts";
import type { GamePuzzleMomentKind, OwnMomentKind } from "../game-puzzles/types.ts";
import { SERVER_CURATED_THEMES, curatedPuzzleThemes } from "../theme-catalog.ts";
import type { UserGamePuzzleRatingSource } from "../types.ts";
import { betaUpperTailProbability } from "./beta-math.ts";
import type { MoveClassification } from "./evaluator.ts";
import {
  classifyClockBucket,
  type ClockBucket,
  type GameTimeClass
} from "./pgn-parser.ts";
import {
  EXTRACTOR_THEME_BASELINES,
  baselineThemePrevalence,
  ratingBandForUserRating,
  type BlindspotBaselineBand,
  type CuratedThemeBaselineTable
} from "./theme-baselines.ts";

export const MIN_GAMES_FOR_DIAGNOSIS = 3;
export const MAX_DIAGNOSIS_BLINDSPOTS = 5;

/** Prior strength (kappa) for Beta(kappa * p0, kappa * (1 - p0)) excess test. */
export const BLINDSPOT_PRIOR_STRENGTH = 15;
/** Exponential recency half-life in analyzed games (lambda = 0.5^(1/20) ~= 0.9659). */
export const BLINDSPOT_RECENCY_HALF_LIFE_GAMES = 20;
/** Practical lift threshold: theta_thresh = min(0.95, max(1.40 * p0, p0 + 0.02)). */
export const BLINDSPOT_LIFT_MULTIPLIER = 1.4;
export const BLINDSPOT_LIFT_MIN_ABSOLUTE = 0.02;
export const BLINDSPOT_LIFT_MAX_THRESHOLD = 0.95;

/** BB-Med promotion gates (established / eligible for Training Focus). */
export const BLINDSPOT_PROMOTE_MIN_EFFECTIVE_COUNT = 4;
export const BLINDSPOT_PROMOTE_MIN_EFFECTIVE_GAMES = 3;
export const BLINDSPOT_PROMOTE_MIN_CONFIDENCE = 0.9;
export const BLINDSPOT_PROMOTE_MIN_EXCESS_PER_100 = 2.0;

/** Hysteresis exit thresholds (auto-clear once player improves). */
export const BLINDSPOT_HYSTERESIS_EXIT_CONFIDENCE = 0.65;
export const BLINDSPOT_HYSTERESIS_EXIT_EXCESS_PER_100 = 1.0;

/** Maximum puzzle rating above player rating included in motif blindspot evidence. */
export const BLINDSPOT_MAX_STRETCH_ABOVE_USER_RATING = DEFAULT_MAX_REVIEW_ABOVE_USER_RATING;

export const DIAGNOSIS_TIME_CLASSES = [
  "bullet",
  "blitz",
  "rapid",
  "classical",
  "daily"
] as const;

export type DiagnosisTimeClass = (typeof DIAGNOSIS_TIME_CLASSES)[number];

export type DiagnosisGameAnalysisStatus = "none" | "partial" | "pass1_done" | "complete";

export interface DiagnosisAnalyzedGameInput {
  id: string;
  timeClass?: GameTimeClass | string;
  userColor: "w" | "b";
  whiteAccuracy?: number;
  blackAccuracy?: number;
  analysisStatus: DiagnosisGameAnalysisStatus;
  /** Optional game timestamp (ISO string or epoch ms) for newest-first recency decay. */
  playedAt?: string | number;
}

export interface DiagnosisUserPuzzleInput {
  gameId: string;
  gamePly?: number;
  momentKind: GamePuzzleMomentKind;
  puzzleKind: "line" | "arrow_duel";
  themes: readonly string[];
  timeClass?: GameTimeClass | string;
  clockRemainingSec?: number;
  timeSpentSec?: number;
  caliberScore?: number;
  /** Optional puzzle difficulty rating for filtering stretch (> userRating + 300) noise. */
  rating?: number;
  estimatedRating?: number;
  ratingSource?: UserGamePuzzleRatingSource;
  archived?: boolean;
}

export interface DiagnosisPlyEvalInput {
  gameId: string;
  ply: number;
  color: "w" | "b";
  classification: MoveClassification;
  clockBucket?: ClockBucket;
  clockRemainingSec?: number;
  timeSpentSec?: number;
}

/**
 * Lightweight per-game SQL-aggregated count of the user's own error plies
 * (`mistake` / `blunder` / `missed_win`) by clock bucket. Lets callers feed
 * unbiased all-ply clock timing into diagnosis without hydrating every ply row.
 */
export interface DiagnosisGameClockAggregateInput {
  gameId: string;
  counts: Record<ClockBucket, number>;
}

export interface InGameWeaknessDiagnosisInput {
  games: readonly DiagnosisAnalyzedGameInput[];
  puzzles: readonly DiagnosisUserPuzzleInput[];
  plyEvaluations?: readonly DiagnosisPlyEvalInput[];
  clockTimingAggregates?: readonly DiagnosisGameClockAggregateInput[];
  minGames?: number;
  /** Effective Lichess-aligned player rating for baseline band lookup & stretch pre-filtering. */
  userRating?: number;
  /** Override stretch ceiling above `userRating` (defaults to 300 Elo). */
  maxStretchAboveUserRating?: number;
  /** Override recency half-life in analyzed games (defaults to 20). */
  recencyHalfLifeGames?: number;
  /** Previously promoted blindspot themes, enabling hysteresis auto-clear on improvement. */
  previousSignificantThemes?: readonly string[];
  /** Optional custom baseline prevalence table (defaults to calibrated extractor baselines). */
  baselineTable?: CuratedThemeBaselineTable;
}

export interface TimeClassDiagnosisSummary {
  timeClass: DiagnosisTimeClass;
  gameCount: number;
  averageAccuracy?: number;
  ownMistakeCount: number;
  missedOpportunityCount: number;
  ownMistakesPerGame: number;
  missedOpportunitiesPerGame: number;
}

export interface ClockTimingBucketStat {
  bucket: ClockBucket;
  count: number;
  share: number;
  knownShare: number;
}

export interface ClockTimingBreakdown {
  totalOwnMistakes: number;
  knownClockOwnMistakes: number;
  counts: Record<ClockBucket, number>;
  shares: Record<ClockBucket, number>;
  knownShares: Record<Exclude<ClockBucket, "unknown">, number>;
  buckets: ClockTimingBucketStat[];
  source: "ply_evaluations" | "puzzles" | "mixed" | "none";
}

export type BlindspotConfidence = "emerging" | "established";

export interface InGameBlindspot {
  theme: string;
  totalCount: number;
  ownMistakeCount: number;
  missedOpportunityCount: number;
  gameCount: number;
  /** Recency-weighted effective motif occurrence count (k_eff). */
  effectiveCount: number;
  /** Recency-weighted unique game count containing this motif (g_eff). */
  effectiveGameCount: number;
  rawRate: number;
  /** Posterior Beta mean alpha / (alpha + beta). */
  smoothedRate: number;
  /** Rating-band baseline prevalence p0(theme | band). */
  baselineRate: number;
  /** Posterior excess confidence P(theta > theta_thresh | data). */
  posteriorExcessConfidence: number;
  /** Practical impact: (smoothedRate - p0) * 100 extra mistakes per 100 puzzles. */
  expectedExcessPer100: number;
  /** True when the motif passes the calibrated Beta-Binomial excess gate (or hysteresis hold). */
  statisticallySignificant: boolean;
  priorityScore: number;
  confidence: BlindspotConfidence;
  averageCaliberScore?: number;
}

export interface OwnMistakeSplit {
  own_mistake_punished: number;
  own_mistake_escaped: number;
  own_blunder_punished: number;
  own_blunder_escaped: number;
  totalOwnMistakes: number;
  totalPunished: number;
  totalEscaped: number;
  /** Fraction in [0, 1] of own mistakes/blunders that the opponent failed to punish. */
  escapedRatio: number;
  /** Percentage in [0, 100] (rounded to 1 decimal) of own mistakes/blunders that escaped punishment. */
  escapedPercent: number;
}

export type DiagnosisHeadlineKind =
  | "time_trouble"
  | "impulsive"
  | "tactical_blindspot"
  | "escaped_blunders"
  | "balanced"
  | "insufficient_data";

export interface DiagnosisHeadlineStats {
  analyzedGameCount: number;
  minGamesRequired: number;
  gamesRemaining: number;
  overallAccuracy?: number;
  dominantClockBucket?: Exclude<ClockBucket, "unknown">;
  dominantClockCount?: number;
  dominantClockKnownTotal?: number;
  dominantClockShare?: number;
  primaryBlindspotTheme?: string;
  primaryBlindspotCount?: number;
  primaryBlindspotGames?: number;
  primaryBlindspotConfidence?: BlindspotConfidence;
  escapedCount?: number;
  totalOwnMistakes?: number;
  escapedRatio?: number;
  escapedPercent?: number;
}

export interface InGameWeaknessDiagnosis {
  sufficientData: boolean;
  minGamesRequired: number;
  analyzedGameCount: number;
  totalPuzzlesAnalyzed: number;
  /** Number of noise-filtered puzzles eligible for motif blindspot testing. */
  diagnosticPuzzleCount: number;
  /** Recency-weighted effective sample size N_eff for motif blindspot testing. */
  effectiveDiagnosticPuzzles: number;
  /** Rating band used for baseline motif prevalence lookup. */
  ratingBand: BlindspotBaselineBand;
  overallAccuracy?: number;
  timeClassSummaries: TimeClassDiagnosisSummary[];
  clockTimingBreakdown: ClockTimingBreakdown;
  topBlindspots: InGameBlindspot[];
  /** Subset of `topBlindspots` that pass the calibrated significance gate. */
  significantBlindspots: InGameBlindspot[];
  ownMistakeSplit: OwnMistakeSplit;
  headlineKind: DiagnosisHeadlineKind;
  headlineStats: DiagnosisHeadlineStats;
}

const OWN_MOMENT_KINDS = new Set<GamePuzzleMomentKind>([
  "own_mistake_punished",
  "own_mistake_escaped",
  "own_blunder_punished",
  "own_blunder_escaped"
]);

const OPPONENT_MISSED_MOMENT_KINDS = new Set<GamePuzzleMomentKind>([
  "opponent_mistake_missed",
  "opponent_blunder_missed"
]);

const OWN_PLY_ERROR_CLASSIFICATIONS = new Set<MoveClassification>([
  "mistake",
  "blunder",
  "missed_win"
]);

const CLOCK_BUCKETS: readonly ClockBucket[] = [
  "time_trouble",
  "impulsive",
  "deliberate",
  "unknown"
];

const CURATED_THEME_ORDER = new Map<string, number>(
  SERVER_CURATED_THEMES.map((theme, index) => [theme, index])
);

const CALIBER_PRIOR_WEIGHT = 3;
const CALIBER_PRIOR_MEAN = 75;

const CLOCK_HEADLINE_MIN_KNOWN = 3;
const CLOCK_HEADLINE_MIN_SHARE = 0.4;
const ESCAPED_HEADLINE_MIN_OWN = 3;
const ESCAPED_HEADLINE_MIN_RATIO = 0.5;

/**
 * Compute a structured, local-only weakness diagnosis from analyzed games,
 * extracted user puzzles, and optional ply evaluations.
 */
export function diagnoseInGameWeaknesses(
  input: InGameWeaknessDiagnosisInput
): InGameWeaknessDiagnosis {
  const minGamesRequired =
    input.minGames !== undefined && Number.isInteger(input.minGames) && input.minGames >= 1
      ? input.minGames
      : MIN_GAMES_FOR_DIAGNOSIS;

  const analyzedGames: DiagnosisAnalyzedGameInput[] = [];
  const analyzedGameById = new Map<string, DiagnosisAnalyzedGameInput>();
  for (const game of input.games) {
    if (game.analysisStatus !== "pass1_done" && game.analysisStatus !== "complete") {
      continue;
    }
    if (analyzedGameById.has(game.id)) {
      continue;
    }
    analyzedGames.push(game);
    analyzedGameById.set(game.id, game);
  }

  const analyzedGameCount = analyzedGames.length;
  const sufficientData = analyzedGameCount >= minGamesRequired;

  const eligiblePuzzles = input.puzzles.filter((puzzle) => {
    if (puzzle.archived) {
      return false;
    }
    if (!analyzedGameById.has(puzzle.gameId)) {
      return false;
    }
    return (
      OWN_MOMENT_KINDS.has(puzzle.momentKind) ||
      OPPONENT_MISSED_MOMENT_KINDS.has(puzzle.momentKind)
    );
  });

  const maxStretchAbove =
    input.maxStretchAboveUserRating !== undefined &&
    Number.isFinite(input.maxStretchAboveUserRating) &&
    input.maxStretchAboveUserRating >= 0
      ? input.maxStretchAboveUserRating
      : BLINDSPOT_MAX_STRETCH_ABOVE_USER_RATING;

  const recencyHalfLifeGames =
    input.recencyHalfLifeGames !== undefined &&
    Number.isFinite(input.recencyHalfLifeGames) &&
    input.recencyHalfLifeGames > 0
      ? input.recencyHalfLifeGames
      : BLINDSPOT_RECENCY_HALF_LIFE_GAMES;

  const diagnosticPuzzles = filterDiagnosticBlindspotPuzzles({
    puzzles: eligiblePuzzles,
    analyzedGameById,
    ...(input.userRating !== undefined ? { userRating: input.userRating } : {}),
    maxStretchAboveUserRating: maxStretchAbove
  });

  const gameWeights = computeRecencyGameWeights(analyzedGames, recencyHalfLifeGames);
  const effectiveDiagnosticPuzzles = roundTo(
    diagnosticPuzzles.reduce((sum, puzzle) => sum + (gameWeights.get(puzzle.gameId) ?? 1), 0),
    3
  );
  const ratingBand = ratingBandForUserRating(input.userRating);

  const overallAccuracy = computeOverallAccuracy(analyzedGames);
  const timeClassSummaries = computeTimeClassSummaries(
    analyzedGames,
    eligiblePuzzles,
    analyzedGameById
  );
  const clockTimingBreakdown = computeClockTimingBreakdown(
    analyzedGameById,
    eligiblePuzzles,
    input.plyEvaluations,
    input.clockTimingAggregates
  );
  const ownMistakeSplit = computeOwnMistakeSplit(eligiblePuzzles);
  const topBlindspots = sufficientData
    ? computeTopBlindspots({
        puzzles: diagnosticPuzzles,
        gameWeights,
        ...(input.userRating !== undefined ? { userRating: input.userRating } : {}),
        ...(input.previousSignificantThemes !== undefined
          ? { previousSignificantThemes: input.previousSignificantThemes }
          : {}),
        ...(input.baselineTable !== undefined ? { baselineTable: input.baselineTable } : {})
      })
    : [];
  const significantBlindspots = topBlindspots.filter((spot) => spot.statisticallySignificant);

  const { headlineKind, headlineStats } = selectHeadline({
    sufficientData,
    analyzedGameCount,
    minGamesRequired,
    ...(overallAccuracy !== undefined ? { overallAccuracy } : {}),
    clockTimingBreakdown,
    topBlindspots,
    ownMistakeSplit
  });

  return {
    sufficientData,
    minGamesRequired,
    analyzedGameCount,
    totalPuzzlesAnalyzed: eligiblePuzzles.length,
    diagnosticPuzzleCount: diagnosticPuzzles.length,
    effectiveDiagnosticPuzzles,
    ratingBand,
    ...(overallAccuracy !== undefined ? { overallAccuracy } : {}),
    timeClassSummaries,
    clockTimingBreakdown,
    topBlindspots,
    significantBlindspots,
    ownMistakeSplit,
    headlineKind,
    headlineStats
  };
}

function parseTimestampMs(value: string | number | undefined): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * Assigns exponential recency weights w_r = 0.5^(r / halfLife) over analyzed games
 * ordered newest-first. When `playedAt` timestamps are present on analyzed games,
 * they determine the newest-first ordering; otherwise the caller's newest-first
 * array order is preserved.
 */
function computeRecencyGameWeights(
  analyzedGames: readonly DiagnosisAnalyzedGameInput[],
  halfLifeGames: number
): Map<string, number> {
  const indexed = analyzedGames.map((game, index) => ({
    id: game.id,
    index,
    timestampMs: parseTimestampMs(game.playedAt)
  }));

  const hasAnyTimestamp = indexed.some((entry) => entry.timestampMs !== undefined);
  if (hasAnyTimestamp) {
    indexed.sort((left, right) => {
      if (left.timestampMs !== undefined && right.timestampMs !== undefined) {
        if (right.timestampMs !== left.timestampMs) {
          return right.timestampMs - left.timestampMs;
        }
        return left.index - right.index;
      }
      if (left.timestampMs !== undefined) {
        return -1;
      }
      if (right.timestampMs !== undefined) {
        return 1;
      }
      return left.index - right.index;
    });
  }

  const weights = new Map<string, number>();
  for (let rank = 0; rank < indexed.length; rank += 1) {
    const entry = indexed[rank]!;
    weights.set(entry.id, 0.5 ** (rank / halfLifeGames));
  }
  return weights;
}

/**
 * Noise pre-filter for motif blindspot analysis:
 * excludes time-trouble, impulsive, and stretch (> userRating + 300) mistakes
 * while keeping raw counts intact for clock and summary breakdowns.
 */
function filterDiagnosticBlindspotPuzzles(params: {
  puzzles: readonly DiagnosisUserPuzzleInput[];
  analyzedGameById: ReadonlyMap<string, DiagnosisAnalyzedGameInput>;
  userRating?: number;
  maxStretchAboveUserRating: number;
}): DiagnosisUserPuzzleInput[] {
  const { puzzles, analyzedGameById, userRating, maxStretchAboveUserRating } = params;
  const hasUserRating = userRating !== undefined && Number.isFinite(userRating) && userRating > 0;
  const stretchCeiling = hasUserRating ? userRating + maxStretchAboveUserRating : undefined;

  return puzzles.filter((puzzle) => {
    const game = analyzedGameById.get(puzzle.gameId);
    const timeClass =
      normalizeDiagnosisTimeClass(puzzle.timeClass ?? game?.timeClass) ?? "unknown";
    const clockBucket = classifyClockBucket({
      ...(puzzle.clockRemainingSec !== undefined
        ? { clockRemainingSec: puzzle.clockRemainingSec }
        : {}),
      ...(puzzle.timeSpentSec !== undefined ? { timeSpentSec: puzzle.timeSpentSec } : {}),
      timeClass
    });
    if (clockBucket === "time_trouble" || clockBucket === "impulsive") {
      return false;
    }

    if (stretchCeiling !== undefined && puzzle.ratingSource !== "game_anchor") {
      const effectiveRating = puzzle.estimatedRating ?? puzzle.rating;
      if (effectiveRating !== undefined && Number.isFinite(effectiveRating)) {
        const filterRating = computeFilterRatingForDifficulty(
          effectiveRating,
          puzzle.ratingSource
        );
        if (filterRating > stretchCeiling) {
          return false;
        }
      }
    }

    return true;
  });
}

function normalizeDiagnosisTimeClass(value?: string): DiagnosisTimeClass | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  return (DIAGNOSIS_TIME_CLASSES as readonly string[]).includes(normalized)
    ? (normalized as DiagnosisTimeClass)
    : undefined;
}

function gameUserAccuracy(game: DiagnosisAnalyzedGameInput): number | undefined {
  const accuracy = game.userColor === "w" ? game.whiteAccuracy : game.blackAccuracy;
  if (accuracy === undefined || !Number.isFinite(accuracy)) {
    return undefined;
  }
  return Math.max(0, Math.min(100, accuracy));
}

function computeOverallAccuracy(
  games: readonly DiagnosisAnalyzedGameInput[]
): number | undefined {
  let sum = 0;
  let count = 0;
  for (const game of games) {
    const accuracy = gameUserAccuracy(game);
    if (accuracy !== undefined) {
      sum += accuracy;
      count += 1;
    }
  }
  return count > 0 ? roundTo(sum / count, 1) : undefined;
}

function computeTimeClassSummaries(
  analyzedGames: readonly DiagnosisAnalyzedGameInput[],
  puzzles: readonly DiagnosisUserPuzzleInput[],
  analyzedGameById: ReadonlyMap<string, DiagnosisAnalyzedGameInput>
): TimeClassDiagnosisSummary[] {
  const accByClass = new Map<
    DiagnosisTimeClass,
    {
      gameCount: number;
      accuracySum: number;
      accuracyCount: number;
      ownMistakeCount: number;
      missedOpportunityCount: number;
    }
  >();

  for (const game of analyzedGames) {
    const timeClass = normalizeDiagnosisTimeClass(game.timeClass);
    if (!timeClass) {
      continue;
    }
    let entry = accByClass.get(timeClass);
    if (!entry) {
      entry = {
        gameCount: 0,
        accuracySum: 0,
        accuracyCount: 0,
        ownMistakeCount: 0,
        missedOpportunityCount: 0
      };
      accByClass.set(timeClass, entry);
    }
    entry.gameCount += 1;
    const accuracy = gameUserAccuracy(game);
    if (accuracy !== undefined) {
      entry.accuracySum += accuracy;
      entry.accuracyCount += 1;
    }
  }

  for (const puzzle of puzzles) {
    const game = analyzedGameById.get(puzzle.gameId);
    const timeClass = normalizeDiagnosisTimeClass(puzzle.timeClass ?? game?.timeClass);
    if (!timeClass) {
      continue;
    }
    const entry = accByClass.get(timeClass);
    if (!entry) {
      continue;
    }
    if (OWN_MOMENT_KINDS.has(puzzle.momentKind)) {
      entry.ownMistakeCount += 1;
    } else if (OPPONENT_MISSED_MOMENT_KINDS.has(puzzle.momentKind)) {
      entry.missedOpportunityCount += 1;
    }
  }

  const summaries: TimeClassDiagnosisSummary[] = [];
  for (const timeClass of DIAGNOSIS_TIME_CLASSES) {
    const entry = accByClass.get(timeClass);
    if (!entry || entry.gameCount === 0) {
      continue;
    }
    const averageAccuracy =
      entry.accuracyCount > 0 ? roundTo(entry.accuracySum / entry.accuracyCount, 1) : undefined;
    summaries.push({
      timeClass,
      gameCount: entry.gameCount,
      ...(averageAccuracy !== undefined ? { averageAccuracy } : {}),
      ownMistakeCount: entry.ownMistakeCount,
      missedOpportunityCount: entry.missedOpportunityCount,
      ownMistakesPerGame: roundTo(entry.ownMistakeCount / entry.gameCount, 2),
      missedOpportunitiesPerGame: roundTo(entry.missedOpportunityCount / entry.gameCount, 2)
    });
  }

  return summaries;
}

function computeClockTimingBreakdown(
  analyzedGameById: ReadonlyMap<string, DiagnosisAnalyzedGameInput>,
  puzzles: readonly DiagnosisUserPuzzleInput[],
  plyEvaluations?: readonly DiagnosisPlyEvalInput[],
  clockTimingAggregates?: readonly DiagnosisGameClockAggregateInput[]
): ClockTimingBreakdown {
  const counts: Record<ClockBucket, number> = {
    time_trouble: 0,
    impulsive: 0,
    deliberate: 0,
    unknown: 0
  };

  const gamesWithPlyEvals = new Set<string>();
  let usedPlyEvals = false;
  let usedPuzzles = false;

  if (plyEvaluations && plyEvaluations.length > 0) {
    for (const ply of plyEvaluations) {
      const game = analyzedGameById.get(ply.gameId);
      if (!game) {
        continue;
      }
      gamesWithPlyEvals.add(game.id);
      if (ply.color !== game.userColor) {
        continue;
      }
      if (!OWN_PLY_ERROR_CLASSIFICATIONS.has(ply.classification)) {
        continue;
      }
      const timeClass = normalizeDiagnosisTimeClass(game.timeClass) ?? "unknown";
      const bucket =
        ply.clockBucket !== undefined
          ? ply.clockBucket
          : classifyClockBucket({
              ...(ply.clockRemainingSec !== undefined
                ? { clockRemainingSec: ply.clockRemainingSec }
                : {}),
              ...(ply.timeSpentSec !== undefined ? { timeSpentSec: ply.timeSpentSec } : {}),
              timeClass
            });
      counts[bucket] += 1;
      usedPlyEvals = true;
    }
  }

  if (clockTimingAggregates && clockTimingAggregates.length > 0) {
    for (const aggregate of clockTimingAggregates) {
      const game = analyzedGameById.get(aggregate.gameId);
      if (!game || gamesWithPlyEvals.has(game.id)) {
        continue;
      }
      gamesWithPlyEvals.add(game.id);
      let addedForGame = 0;
      for (const bucket of CLOCK_BUCKETS) {
        const value = aggregate.counts[bucket];
        if (Number.isFinite(value) && value > 0) {
          counts[bucket] += value;
          addedForGame += value;
        }
      }
      if (addedForGame > 0) {
        usedPlyEvals = true;
      }
    }
  }

  for (const puzzle of puzzles) {
    if (!OWN_MOMENT_KINDS.has(puzzle.momentKind)) {
      continue;
    }
    if (gamesWithPlyEvals.has(puzzle.gameId)) {
      continue;
    }
    const game = analyzedGameById.get(puzzle.gameId);
    const timeClass =
      normalizeDiagnosisTimeClass(puzzle.timeClass ?? game?.timeClass) ?? "unknown";
    const bucket = classifyClockBucket({
      ...(puzzle.clockRemainingSec !== undefined
        ? { clockRemainingSec: puzzle.clockRemainingSec }
        : {}),
      ...(puzzle.timeSpentSec !== undefined ? { timeSpentSec: puzzle.timeSpentSec } : {}),
      timeClass
    });
    counts[bucket] += 1;
    usedPuzzles = true;
  }

  const totalOwnMistakes =
    counts.time_trouble + counts.impulsive + counts.deliberate + counts.unknown;
  const knownClockOwnMistakes = counts.time_trouble + counts.impulsive + counts.deliberate;

  const shares: Record<ClockBucket, number> = {
    time_trouble: ratio(counts.time_trouble, totalOwnMistakes),
    impulsive: ratio(counts.impulsive, totalOwnMistakes),
    deliberate: ratio(counts.deliberate, totalOwnMistakes),
    unknown: ratio(counts.unknown, totalOwnMistakes)
  };

  const knownShares: Record<Exclude<ClockBucket, "unknown">, number> = {
    time_trouble: ratio(counts.time_trouble, knownClockOwnMistakes),
    impulsive: ratio(counts.impulsive, knownClockOwnMistakes),
    deliberate: ratio(counts.deliberate, knownClockOwnMistakes)
  };

  const buckets: ClockTimingBucketStat[] = CLOCK_BUCKETS.map((bucket) => ({
    bucket,
    count: counts[bucket],
    share: shares[bucket],
    knownShare: bucket === "unknown" ? 0 : knownShares[bucket]
  }));

  const source: ClockTimingBreakdown["source"] =
    usedPlyEvals && usedPuzzles
      ? "mixed"
      : usedPlyEvals
        ? "ply_evaluations"
        : usedPuzzles
          ? "puzzles"
          : "none";

  return {
    totalOwnMistakes,
    knownClockOwnMistakes,
    counts,
    shares,
    knownShares,
    buckets,
    source
  };
}

function computeOwnMistakeSplit(
  puzzles: readonly DiagnosisUserPuzzleInput[]
): OwnMistakeSplit {
  const counts: Record<OwnMomentKind, number> = {
    own_mistake_punished: 0,
    own_mistake_escaped: 0,
    own_blunder_punished: 0,
    own_blunder_escaped: 0
  };

  for (const puzzle of puzzles) {
    if (OWN_MOMENT_KINDS.has(puzzle.momentKind)) {
      counts[puzzle.momentKind as OwnMomentKind] += 1;
    }
  }

  const totalPunished = counts.own_mistake_punished + counts.own_blunder_punished;
  const totalEscaped = counts.own_mistake_escaped + counts.own_blunder_escaped;
  const totalOwnMistakes = totalPunished + totalEscaped;
  const escapedRatio = ratio(totalEscaped, totalOwnMistakes);
  const escapedPercent = totalOwnMistakes > 0 ? roundTo((totalEscaped / totalOwnMistakes) * 100, 1) : 0;

  return {
    ...counts,
    totalOwnMistakes,
    totalPunished,
    totalEscaped,
    escapedRatio,
    escapedPercent
  };
}

function computeTopBlindspots(params: {
  puzzles: readonly DiagnosisUserPuzzleInput[];
  gameWeights: ReadonlyMap<string, number>;
  userRating?: number;
  previousSignificantThemes?: readonly string[];
  baselineTable?: CuratedThemeBaselineTable;
}): InGameBlindspot[] {
  const { puzzles, gameWeights, userRating, previousSignificantThemes, baselineTable } = params;
  const totalDiagnosticPuzzles = puzzles.length;
  if (totalDiagnosticPuzzles === 0) {
    return [];
  }

  const previousSignificantSet = new Set(previousSignificantThemes ?? []);
  const table = baselineTable ?? EXTRACTOR_THEME_BASELINES;

  let effectiveTotalPuzzles = 0;
  const statsByTheme = new Map<
    string,
    {
      ownMistakeCount: number;
      missedOpportunityCount: number;
      effectiveCount: number;
      gameIds: Set<string>;
      caliberSum: number;
      caliberCount: number;
    }
  >();

  for (const puzzle of puzzles) {
    const isOwn = OWN_MOMENT_KINDS.has(puzzle.momentKind);
    const isMissed = OPPONENT_MISSED_MOMENT_KINDS.has(puzzle.momentKind);
    if (!isOwn && !isMissed) {
      continue;
    }

    const weight = gameWeights.get(puzzle.gameId) ?? 1;
    effectiveTotalPuzzles += weight;

    const curated = curatedPuzzleThemes(puzzle.themes);
    for (const theme of curated) {
      let entry = statsByTheme.get(theme);
      if (!entry) {
        entry = {
          ownMistakeCount: 0,
          missedOpportunityCount: 0,
          effectiveCount: 0,
          gameIds: new Set<string>(),
          caliberSum: 0,
          caliberCount: 0
        };
        statsByTheme.set(theme, entry);
      }
      if (isOwn) {
        entry.ownMistakeCount += 1;
      } else {
        entry.missedOpportunityCount += 1;
      }
      entry.effectiveCount += weight;
      entry.gameIds.add(puzzle.gameId);
      if (puzzle.caliberScore !== undefined && Number.isFinite(puzzle.caliberScore)) {
        entry.caliberSum += puzzle.caliberScore;
        entry.caliberCount += 1;
      }
    }
  }

  if (effectiveTotalPuzzles <= 0) {
    return [];
  }

  const blindspots: InGameBlindspot[] = [];
  for (const [theme, entry] of statsByTheme.entries()) {
    const totalCount = entry.ownMistakeCount + entry.missedOpportunityCount;
    if (totalCount <= 0) {
      continue;
    }

    const gameCount = entry.gameIds.size;
    let effectiveGameCount = 0;
    for (const gameId of entry.gameIds) {
      effectiveGameCount += gameWeights.get(gameId) ?? 1;
    }

    const p0 = baselineThemePrevalence(theme, userRating, table);
    const kEff = entry.effectiveCount;
    const nEff = effectiveTotalPuzzles;
    const alpha = BLINDSPOT_PRIOR_STRENGTH * p0 + kEff;
    const beta = BLINDSPOT_PRIOR_STRENGTH * (1 - p0) + Math.max(0, nEff - kEff);
    const thetaThresh = Math.min(
      BLINDSPOT_LIFT_MAX_THRESHOLD,
      Math.max(BLINDSPOT_LIFT_MULTIPLIER * p0, p0 + BLINDSPOT_LIFT_MIN_ABSOLUTE)
    );

    const posteriorMean = alpha / (alpha + beta);
    const posteriorExcessConfidence = betaUpperTailProbability(thetaThresh, alpha, beta);
    const expectedExcessPer100 = (posteriorMean - p0) * 100;

    const passesFreshPromotion =
      kEff >= BLINDSPOT_PROMOTE_MIN_EFFECTIVE_COUNT &&
      effectiveGameCount >= BLINDSPOT_PROMOTE_MIN_EFFECTIVE_GAMES &&
      posteriorExcessConfidence >= BLINDSPOT_PROMOTE_MIN_CONFIDENCE &&
      expectedExcessPer100 >= BLINDSPOT_PROMOTE_MIN_EXCESS_PER_100;

    const passesHysteresisHold =
      previousSignificantSet.has(theme) &&
      posteriorExcessConfidence >= BLINDSPOT_HYSTERESIS_EXIT_CONFIDENCE &&
      expectedExcessPer100 >= BLINDSPOT_HYSTERESIS_EXIT_EXCESS_PER_100;

    const statisticallySignificant = passesFreshPromotion || passesHysteresisHold;
    const confidence: BlindspotConfidence = statisticallySignificant ? "established" : "emerging";

    const rawRate = ratio(totalCount, totalDiagnosticPuzzles);
    const smoothedRate = roundTo(posteriorMean, 4);
    const averageCaliberScore =
      entry.caliberCount > 0 ? roundTo(entry.caliberSum / entry.caliberCount, 1) : undefined;
    const smoothedCaliber =
      (entry.caliberSum + CALIBER_PRIOR_WEIGHT * CALIBER_PRIOR_MEAN) /
      (entry.caliberCount + CALIBER_PRIOR_WEIGHT);
    const severityMultiplier =
      0.7 + 0.3 * Math.max(0.5, Math.min(1.5, smoothedCaliber / 100));
    const positiveExcess = Math.max(0, expectedExcessPer100);
    const priorityScore = roundTo(
      positiveExcess * posteriorExcessConfidence * severityMultiplier,
      2
    );

    blindspots.push({
      theme,
      totalCount,
      ownMistakeCount: entry.ownMistakeCount,
      missedOpportunityCount: entry.missedOpportunityCount,
      gameCount,
      effectiveCount: roundTo(kEff, 3),
      effectiveGameCount: roundTo(effectiveGameCount, 3),
      rawRate,
      smoothedRate,
      baselineRate: roundTo(p0, 5),
      posteriorExcessConfidence: roundTo(posteriorExcessConfidence, 4),
      expectedExcessPer100: roundTo(expectedExcessPer100, 2),
      statisticallySignificant,
      priorityScore,
      confidence,
      ...(averageCaliberScore !== undefined ? { averageCaliberScore } : {})
    });
  }

  blindspots.sort((left, right) => {
    const sigDiff = Number(right.statisticallySignificant) - Number(left.statisticallySignificant);
    if (sigDiff !== 0) {
      return sigDiff;
    }
    // Statistically significant blindspots rank by statistical priority score;
    // observing (non-significant) themes rank by observed frequency first so a
    // single rare motif (e.g. Skewer (1)) never outranks frequent themes like Hanging Piece (8).
    if (!left.statisticallySignificant && !right.statisticallySignificant) {
      if (right.totalCount !== left.totalCount) {
        return right.totalCount - left.totalCount;
      }
      if (right.effectiveCount !== left.effectiveCount) {
        return right.effectiveCount - left.effectiveCount;
      }
    }
    if (right.priorityScore !== left.priorityScore) {
      return right.priorityScore - left.priorityScore;
    }
    if (right.posteriorExcessConfidence !== left.posteriorExcessConfidence) {
      return right.posteriorExcessConfidence - left.posteriorExcessConfidence;
    }
    if (right.expectedExcessPer100 !== left.expectedExcessPer100) {
      return right.expectedExcessPer100 - left.expectedExcessPer100;
    }
    if (right.effectiveCount !== left.effectiveCount) {
      return right.effectiveCount - left.effectiveCount;
    }
    if (right.gameCount !== left.gameCount) {
      return right.gameCount - left.gameCount;
    }
    if (right.ownMistakeCount !== left.ownMistakeCount) {
      return right.ownMistakeCount - left.ownMistakeCount;
    }
    return (
      (CURATED_THEME_ORDER.get(left.theme) ?? Number.MAX_SAFE_INTEGER) -
      (CURATED_THEME_ORDER.get(right.theme) ?? Number.MAX_SAFE_INTEGER)
    );
  });

  return blindspots.slice(0, MAX_DIAGNOSIS_BLINDSPOTS);
}

function selectHeadline(params: {
  sufficientData: boolean;
  analyzedGameCount: number;
  minGamesRequired: number;
  overallAccuracy?: number;
  clockTimingBreakdown: ClockTimingBreakdown;
  topBlindspots: readonly InGameBlindspot[];
  ownMistakeSplit: OwnMistakeSplit;
}): { headlineKind: DiagnosisHeadlineKind; headlineStats: DiagnosisHeadlineStats } {
  const {
    sufficientData,
    analyzedGameCount,
    minGamesRequired,
    overallAccuracy,
    clockTimingBreakdown,
    topBlindspots,
    ownMistakeSplit
  } = params;

  const baseStats: DiagnosisHeadlineStats = {
    analyzedGameCount,
    minGamesRequired,
    gamesRemaining: Math.max(0, minGamesRequired - analyzedGameCount),
    ...(overallAccuracy !== undefined ? { overallAccuracy } : {})
  };

  if (!sufficientData) {
    return {
      headlineKind: "insufficient_data",
      headlineStats: baseStats
    };
  }

  if (clockTimingBreakdown.knownClockOwnMistakes >= CLOCK_HEADLINE_MIN_KNOWN) {
    const timeTroubleShare = clockTimingBreakdown.knownShares.time_trouble;
    const impulsiveShare = clockTimingBreakdown.knownShares.impulsive;
    if (
      timeTroubleShare >= CLOCK_HEADLINE_MIN_SHARE ||
      impulsiveShare >= CLOCK_HEADLINE_MIN_SHARE
    ) {
      const winner: "time_trouble" | "impulsive" =
        timeTroubleShare >= impulsiveShare ? "time_trouble" : "impulsive";
      return {
        headlineKind: winner,
        headlineStats: {
          ...baseStats,
          dominantClockBucket: winner,
          dominantClockCount: clockTimingBreakdown.counts[winner],
          dominantClockKnownTotal: clockTimingBreakdown.knownClockOwnMistakes,
          dominantClockShare: clockTimingBreakdown.knownShares[winner]
        }
      };
    }
  }

  const primaryBlindspot = topBlindspots[0];
  if (primaryBlindspot && primaryBlindspot.statisticallySignificant) {
    return {
      headlineKind: "tactical_blindspot",
      headlineStats: {
        ...baseStats,
        primaryBlindspotTheme: primaryBlindspot.theme,
        primaryBlindspotCount: primaryBlindspot.totalCount,
        primaryBlindspotGames: primaryBlindspot.gameCount,
        primaryBlindspotConfidence: primaryBlindspot.confidence
      }
    };
  }

  if (
    ownMistakeSplit.totalOwnMistakes >= ESCAPED_HEADLINE_MIN_OWN &&
    ownMistakeSplit.escapedRatio >= ESCAPED_HEADLINE_MIN_RATIO
  ) {
    return {
      headlineKind: "escaped_blunders",
      headlineStats: {
        ...baseStats,
        escapedCount: ownMistakeSplit.totalEscaped,
        totalOwnMistakes: ownMistakeSplit.totalOwnMistakes,
        escapedRatio: ownMistakeSplit.escapedRatio,
        escapedPercent: ownMistakeSplit.escapedPercent
      }
    };
  }

  return {
    headlineKind: "balanced",
    headlineStats: {
      ...baseStats,
      ...(primaryBlindspot
        ? {
            primaryBlindspotTheme: primaryBlindspot.theme,
            primaryBlindspotCount: primaryBlindspot.totalCount,
            primaryBlindspotGames: primaryBlindspot.gameCount,
            primaryBlindspotConfidence: primaryBlindspot.confidence
          }
        : {}),
      ...(ownMistakeSplit.totalOwnMistakes > 0
        ? {
            escapedCount: ownMistakeSplit.totalEscaped,
            totalOwnMistakes: ownMistakeSplit.totalOwnMistakes,
            escapedRatio: ownMistakeSplit.escapedRatio,
            escapedPercent: ownMistakeSplit.escapedPercent
          }
        : {})
    }
  };
}

function ratio(numerator: number, denominator: number): number {
  if (denominator <= 0) {
    return 0;
  }
  return roundTo(numerator / denominator, 4);
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
