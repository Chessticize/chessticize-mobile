/*
 * Offline puzzle difficulty estimator v2 (Standard `line` & Arrow Duel).
 * Pure TypeScript domain module: zero React Native or native runtime dependencies.
 * Trained directly against vendored Stockfish 18 (Threads=1, Hash=32, cold hash)
 * and bundled Maia-2 INT8 across Lichess puzzles rated 400–3100+.
 */

import { Chess } from "chess.js";
import type { AnalysisScore, EngineAnalysisLine } from "../engine-analysis.ts";
import type { UserGamePuzzleRatingSource } from "../types.ts";
import {
  normalizeUci,
  parseUciMove,
  relativeScoreToCp,
  scoreForPov,
  tryPlayUci
} from "./score.ts";
import type {
  ExtractedGamePuzzle,
  PuzzleExtractionEngine
} from "./types.ts";
import {
  DEFAULT_MAIA2_SF_V2_MODEL,
  DEFAULT_SF_HEURISTIC_V2_MODEL
} from "./difficulty-models.ts";

export const DIFFICULTY_MIN_RATING = 400;
export const DIFFICULTY_MAX_RATING = 3200;
export const DEFAULT_MAX_REVIEW_ABOVE_USER_RATING = 300;
export const SF_HEURISTIC_V2_MAX_REVIEW_ABOVE_USER_RATING = 400;
/**
 * Minimum `R_refute` threshold at which pure defensive-blunder Arrow Duels also
 * evaluate `R_verify` and take `min(R_refute, R_verify)` (Issue #876).
 *
 * Across 282 real games (190 Arrow Duels, 100 defensive blunders), 0/45 (`maia2_sf_v2`)
 * and 0/35 (`sf_heuristic_v2`) defensive blunders with `R_refute < 1600` had
 * `R_verify < R_refute`, whereas 15/55 (`maia2_sf_v2`) and 10/65 (`sf_heuristic_v2`)
 * at or above 1600 had `R_verify < R_refute` because a subtle multi-move opponent
 * punishment masked an obvious natural `bestMove`.
 */
export const ARROW_DUEL_DEFENSIVE_VERIFY_MIN_REFUTE_RATING = 1600;
export const MAIA2_MOBILE_ELOS: readonly number[] = [1000, 1200, 1400, 1600, 1800, 2000];
export const MAIA2_V2_CENTROIDS: readonly number[] = [1000, 1250, 1450, 1650, 1850, 2100];
export const ARROW_DUEL_ELO_GRID: readonly number[] = [1000, 1200, 1400, 1600, 1800, 2000];
export const DIFFICULTY_SF_DEPTHS: readonly number[] = [1, 2, 4];
export const DIFFICULTY_SF_NODE_RUNGS: readonly number[] = [2000, 8000, 32000, 128000];
const DIFFICULTY_SF_FOLLOWUP_NODES = 12000;
const DIFFICULTY_SF_OPP_EXTEND_NODES = 4000;
const DIFFICULTY_SF_THREADS = 1;

const GLICKO_SCALE = 400 / Math.log(10); // 173.71779276130073
const CLAMP_CP_LIMIT = 1500;
const EPS = 1e-6;

const PIECE_VALUES: Readonly<Record<string, number>> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0
};

export interface HumanPolicyMoveRequest {
  fen: string;
  moves: readonly string[];
  elos: readonly number[];
  /**
   * When true, `probs` includes the full legal-move probability distribution instead of
   * filtering down to `moves`. Used by Openings so Maia-2 runs independently of Stockfish
   * and preserves exact multi-move punishment probability sums.
   */
  includeAllLegalMoves?: boolean;
}

export interface HumanPolicyEloStats {
  /** Probability of each requested UCI move under the legal move distribution. */
  probs: Readonly<Record<string, number>>;
  /** 1-indexed rank of each requested UCI move among all legal moves (1 = top human choice). */
  ranks?: Readonly<Record<string, number>>;
  /** Probability of the single most likely legal human move in this position. */
  top1Prob?: number;
  /** Probability of the second most likely legal human move in this position. */
  top2Prob?: number;
  /** Shannon entropy (nats) of the legal human move distribution. */
  entropy?: number;
}

export interface HumanPolicyMoveResult {
  byElo: Readonly<Record<number, HumanPolicyEloStats>>;
}

/**
 * Injectable human-move policy interface (e.g., on-device Maia-2 INT8 CoreML/ONNX or test fake).
 */
export interface HumanPolicyModel {
  scoreMoves(
    requests: readonly HumanPolicyMoveRequest[]
  ): Promise<readonly HumanPolicyMoveResult[]>;
}

export interface ExportedDecisionTree {
  /** Feature index per node (-2 for leaf). */
  f: readonly number[];
  /** Split threshold per node. */
  t: readonly number[];
  /** Left child index (-1 for leaf). */
  l: readonly number[];
  /** Right child index (-1 for leaf). */
  r: readonly number[];
  /** Leaf value per node. */
  v: readonly number[];
}

export interface ExportedTreePointModel {
  learningRate: number;
  initValue: number;
  trees: readonly ExportedDecisionTree[];
}

export interface ExportedTreeEnsemble {
  schemaVersion: number;
  modelId: string;
  createdAt?: string;
  featureNames: readonly string[];
  minRating: number;
  maxRating: number;
  /** Schema v1 top-level tree ensemble fields (supported for legacy/test models). */
  learningRate?: number;
  initValue?: number;
  linearCalibration?: {
    slope: number;
    intercept: number;
  };
  trees?: readonly ExportedDecisionTree[];
  /** Schema v2 nested point model + piecewise isotonic calibration knots `[raw, calibrated]`. */
  pointModel?: ExportedTreePointModel;
  isotonicCalibration?: readonly (readonly [number, number])[];
  /**
   * Conservative piecewise-linear filter calibration knots `[displayedPred, filterRating]`
   * calibrated on natural-distribution holdouts so `Math.round(filterRating) > ceiling`
   * keeps false-drop of truly learnable puzzles (`trueRating <= ceiling`) <= 4%.
   * Displayed rating always remains the unbiased `pred`.
   */
  filterCalibration?: readonly (readonly [number, number])[];
  metrics?: Readonly<Record<string, number>>;
}

export interface PuzzleDifficultyEstimate {
  /** Effective rating for this puzzle's kind (Lichess-aligned 400–3200). */
  rating: number;
  /** Underlying Standard tactic rating estimate (Lichess-aligned 400–3200). */
  standardRating: number;
  /** Dedicated Arrow Duel rating when `puzzleKind === "arrow_duel"`. */
  arrowDuelRating?: number;
  ratingSource: UserGamePuzzleRatingSource;
}

export interface EstimatePuzzleDifficultyOptions {
  humanPolicy?: HumanPolicyModel;
  sfHeuristicModel?: ExportedTreeEnsemble;
  maia2SfModel?: ExportedTreeEnsemble;
  arrowDuelCheckRate?: number;
  signal?: AbortSignal;
}

let defaultSfHeuristicModel: ExportedTreeEnsemble | undefined = DEFAULT_SF_HEURISTIC_V2_MODEL;
let defaultMaia2SfModel: ExportedTreeEnsemble | undefined = DEFAULT_MAIA2_SF_V2_MODEL;

export function registerDefaultDifficultyModels(models: {
  sfHeuristicModel?: ExportedTreeEnsemble;
  maia2SfModel?: ExportedTreeEnsemble;
}): void {
  if (models.sfHeuristicModel !== undefined) {
    defaultSfHeuristicModel = models.sfHeuristicModel;
  }
  if (models.maia2SfModel !== undefined) {
    defaultMaia2SfModel = models.maia2SfModel;
  }
}

export function getDefaultDifficultyModels(): {
  sfHeuristicModel?: ExportedTreeEnsemble;
  maia2SfModel?: ExportedTreeEnsemble;
} {
  return {
    ...(defaultSfHeuristicModel === undefined ? {} : { sfHeuristicModel: defaultSfHeuristicModel }),
    ...(defaultMaia2SfModel === undefined ? {} : { maia2SfModel: defaultMaia2SfModel })
  };
}

function interpolatePiecewise(
  x: number,
  knots: readonly (readonly [number, number])[]
): number {
  if (knots.length === 0) {
    return x;
  }
  if (x <= knots[0]![0]) {
    return knots[0]![1];
  }
  const last = knots.length - 1;
  if (x >= knots[last]![0]) {
    return knots[last]![1];
  }
  for (let i = 0; i < last; i += 1) {
    const [x0, y0] = knots[i]!;
    const [x1, y1] = knots[i + 1]!;
    if (x >= x0 && x <= x1) {
      const t = (x - x0) / Math.max(1e-9, x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return knots[last]![1];
}

/**
 * Pure TypeScript evaluator for exported decision-tree ensembles (v1 linear or v2 isotonic).
 * Zero external runtime dependencies.
 */
export function evaluateTreeEnsemble(
  model: ExportedTreeEnsemble,
  features: Readonly<Record<string, number>>
): number {
  const vec = model.featureNames.map((name) => {
    const val = features[name];
    return typeof val === "number" && Number.isFinite(val) ? val : 0;
  });

  const point = model.pointModel;
  const trees = point?.trees ?? model.trees ?? [];
  const lr = point?.learningRate ?? model.learningRate ?? 0.1;
  let acc = point?.initValue ?? model.initValue ?? 1500;

  for (const tree of trees) {
    let node = 0;
    while (tree.l[node] !== -1) {
      const featIdx = tree.f[node]!;
      const threshold = tree.t[node]!;
      node = (vec[featIdx] ?? 0) <= threshold ? tree.l[node]! : tree.r[node]!;
    }
    acc += lr * (tree.v[node] ?? 0);
  }

  let calibrated: number;
  if (model.isotonicCalibration && model.isotonicCalibration.length > 0) {
    calibrated = interpolatePiecewise(acc, model.isotonicCalibration);
  } else if (model.linearCalibration) {
    calibrated = acc * model.linearCalibration.slope + model.linearCalibration.intercept;
  } else {
    calibrated = acc;
  }

  return clampRating(calibrated, model.minRating, model.maxRating);
}

/**
 * First-principles prompted-comparison Arrow Duel rating solver (retained for
 * Core Pack / offline prompted-comparison callers and tests).
 *
 *   p_refute(E) = checkRate * sigmoid((E - standardRating) / 173.7178)
 *   P_AD(E)     = p_refute(E) + (1 - p_refute(E)) * q_human(E)
 *
 * Solved at `P_AD(E*) = targetProb` (default 0.75).
 *
 * Note (Issue #876 calibration audit): NOT used directly for personal-game
 * `estimateGamePuzzleDifficulty` because clamping `q_human(1000)` flat down to
 * 400 collapses ~47% of real personal-game Arrow Duels to the 400 Elo floor,
 * breaks `maia2_sf_v2` vs `sf_heuristic_v2` scale parity (~694 Elo mean shift),
 * and misaligns with v2 `filterCalibration` knots.
 */
export function solvePromptedArrowDuelRating(
  standardRating: number,
  elos: readonly number[],
  qs: readonly number[],
  options: {
    targetProb?: number;
    checkRate?: number;
    minRating?: number;
    maxRating?: number;
  } = {}
): number {
  const targetProb = options.targetProb ?? 0.75;
  const checkRate = options.checkRate ?? 1.0;
  const minRating = options.minRating ?? DIFFICULTY_MIN_RATING;
  const maxRating = options.maxRating ?? DIFFICULTY_MAX_RATING;

  if (elos.length === 0 || elos.length !== qs.length) {
    return clampRating(standardRating, minRating, maxRating);
  }

  const step = 5;
  let prevE = minRating;
  let prevP = evalPromptedArrowDuelProb(prevE, standardRating, elos, qs, checkRate);
  if (prevP >= targetProb) {
    return minRating;
  }

  for (let e = minRating + step; e <= maxRating; e += step) {
    const p = evalPromptedArrowDuelProb(e, standardRating, elos, qs, checkRate);
    if (p >= targetProb) {
      const frac = (targetProb - prevP) / Math.max(1e-9, p - prevP);
      return clampRating(prevE + frac * step, minRating, maxRating);
    }
    prevE = e;
    prevP = p;
  }

  return maxRating;
}

/**
 * Maps a puzzle's unbiased displayed rating (`pred`) to its conservative
 * integer `filterRating` for queue/review ceiling decisions (`<= benchmark + 300`).
 *
 * Uses bare piecewise-linear knot interpolation (no `Math.max` clamp) so
 * truly learnable puzzles near the player's ceiling are not falsely dropped by
 * regression variance. Display ratings remain unbiased `pred`.
 */
export function computeFilterRatingForDifficulty(
  displayedRating: number,
  ratingSource?: UserGamePuzzleRatingSource,
  models?: {
    sfHeuristicModel?: ExportedTreeEnsemble;
    maia2SfModel?: ExportedTreeEnsemble;
  }
): number {
  if (!Number.isFinite(displayedRating)) {
    return displayedRating;
  }
  const model =
    ratingSource === "maia2_sf_v2"
      ? (models?.maia2SfModel ?? defaultMaia2SfModel)
      : ratingSource === "sf_heuristic_v2"
        ? (models?.sfHeuristicModel ?? defaultSfHeuristicModel)
        : undefined;
  const knots = model?.filterCalibration;
  if (!knots || knots.length === 0) {
    return Math.round(displayedRating);
  }
  const minR = model?.minRating ?? DIFFICULTY_MIN_RATING;
  const maxR = model?.maxRating ?? DIFFICULTY_MAX_RATING;
  const mapped = interpolatePiecewise(displayedRating, knots);
  return Math.round(clampRating(mapped, minR, maxR));
}

/**
 * Returns the review band upper margin above a player's benchmark rating for a given
 * rating source. When v2 `filterCalibration` knots are present (default), both
 * `maia2_sf_v2` and `sf_heuristic_v2` use the uniform +300 margin against their
 * respective calibrated `filterRating`. An uncalibrated custom `sf_heuristic_v2`
 * model without `filterCalibration` falls back to the wider provisional +400 margin.
 */
export function maxReviewDifficultyMarginForSource(
  ratingSource?: UserGamePuzzleRatingSource
): number {
  if (
    ratingSource === "sf_heuristic_v2" &&
    !(defaultSfHeuristicModel?.filterCalibration && defaultSfHeuristicModel.filterCalibration.length > 0)
  ) {
    return SF_HEURISTIC_V2_MAX_REVIEW_ABOVE_USER_RATING;
  }
  return DEFAULT_MAX_REVIEW_ABOVE_USER_RATING;
}

/**
 * Checks whether a puzzle's estimated difficulty falls within a player's review target
 * ceiling (default: `userRating + 300`).
 *
 * For v2 rated puzzles (`maia2_sf_v2`, `sf_heuristic_v2`), compares the calibrated
 * conservative `filterRating` against `userRating + margin` so learnable puzzles are
 * kept while keeping displayed ratings unbiased. Equality (`filterRating === ceiling`)
 * keeps the puzzle.
 */
export function isWithinReviewDifficultyBand(
  puzzleRating: number,
  userRating: number | undefined,
  maxAboveUserRating?: number,
  ratingSource?: UserGamePuzzleRatingSource
): boolean {
  if (userRating === undefined || !Number.isFinite(userRating)) {
    return true;
  }
  if (!Number.isFinite(puzzleRating)) {
    return true;
  }
  const margin = maxAboveUserRating ?? maxReviewDifficultyMarginForSource(ratingSource);
  const effectiveForFilter = computeFilterRatingForDifficulty(puzzleRating, ratingSource);
  return effectiveForFilter <= userRating + margin;
}

const CHESS_COM_BLITZ_TO_LICHESS_ANCHORS: readonly (readonly [number, number])[] = [
  [400, 750],
  [800, 1150],
  [1000, 1350],
  [1200, 1550],
  [1400, 1720],
  [1600, 1870],
  [1800, 2020],
  [2000, 2150],
  [2200, 2250],
  [2400, 2400]
];

const CHESS_COM_RAPID_TO_LICHESS_ANCHORS: readonly (readonly [number, number])[] = [
  [400, 700],
  [800, 1100],
  [1000, 1300],
  [1200, 1480],
  [1450, 1700],
  [1600, 1820],
  [1800, 1970],
  [2000, 2120],
  [2200, 2230],
  [2400, 2400]
];

const LICHESS_FAST_TO_PUZZLE_ANCHORS: readonly (readonly [number, number])[] = [
  [600, 675],
  [1800, 1875],
  [2200, 2200],
  [2400, 2400]
];

function interpolateRatingAnchors(
  rating: number,
  anchors: readonly (readonly [number, number])[]
): number {
  const first = anchors[0]!;
  if (rating <= first[0]) {
    return Math.round(first[1] + (rating - first[0]));
  }
  for (let i = 1; i < anchors.length; i += 1) {
    const prev = anchors[i - 1]!;
    const next = anchors[i]!;
    if (rating <= next[0]) {
      const t = (rating - prev[0]) / (next[0] - prev[0]);
      return Math.round(prev[1] + t * (next[1] - prev[1]));
    }
  }
  const last = anchors[anchors.length - 1]!;
  return Math.round(last[1] + (rating - last[0]));
}

/**
 * Normalizes a game's platform & time-control rating onto the Lichess / Maia puzzle Elo scale
 * so the `+300` review difficulty filter is calibrated across Chess.com and Lichess.
 */
export function normalizeGameRatingToPuzzleScale(
  rawRating: number,
  platform: string | undefined,
  timeClass?: string
): number {
  if (!Number.isFinite(rawRating)) {
    return 1500;
  }
  const rounded = Math.round(rawRating);
  const normalizedPlatform = platform?.trim().toLowerCase();
  const normalizedTimeClass = timeClass?.trim().toLowerCase();

  if (normalizedPlatform === "chess_com" || normalizedPlatform === "chess.com") {
    if (normalizedTimeClass === "rapid" || normalizedTimeClass === "daily") {
      return interpolateRatingAnchors(rounded, CHESS_COM_RAPID_TO_LICHESS_ANCHORS);
    }
    return interpolateRatingAnchors(rounded, CHESS_COM_BLITZ_TO_LICHESS_ANCHORS);
  }

  if (
    normalizedPlatform === "lichess" &&
    (normalizedTimeClass === "blitz" || normalizedTimeClass === "bullet")
  ) {
    return interpolateRatingAnchors(rounded, LICHESS_FAST_TO_PUZZLE_ANCHORS);
  }

  return rounded;
}

function cpToWinProb(cp: number): number {
  return 1 / (1 + Math.exp(-0.00368208 * cp));
}

function scoreToCpAndMate(
  score: AnalysisScore | undefined,
  pov: "w" | "b"
): { cp: number; mateDist: number } {
  if (!score) {
    return { cp: 0, mateDist: 0 };
  }
  if (score.kind === "mate") {
    const m = pov === "w" ? score.whiteMate : -score.whiteMate;
    return {
      cp: m > 0 ? CLAMP_CP_LIMIT : -CLAMP_CP_LIMIT,
      mateDist: m === 0 ? 0 : Math.sign(m) * Math.min(20, Math.abs(m))
    };
  }
  const raw = pov === "w" ? score.whiteCentipawns : -score.whiteCentipawns;
  return { cp: Math.max(-CLAMP_CP_LIMIT, Math.min(CLAMP_CP_LIMIT, raw)), mateDist: 0 };
}

function boardMaterial(
  chess: Chess,
  color: "w" | "b"
): { own: number; opp: number; diff: number; pieces: number; queens: number } {
  let own = 0;
  let opp = 0;
  let pieces = 0;
  let queens = 0;
  for (const row of chess.board()) {
    for (const sq of row) {
      if (!sq) continue;
      pieces += 1;
      if (sq.type === "q") queens += 1;
      const v = PIECE_VALUES[sq.type] ?? 0;
      if (sq.color === color) own += v;
      else opp += v;
    }
  }
  return { own, opp, diff: own - opp, pieces, queens };
}

function fitSkillCurve(
  xs: readonly number[],
  ys: readonly number[]
): { slope: number; intercept: number; elo50: number } {
  const n = xs.length;
  let sx = 0;
  let sy = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i += 1) {
    sx += xs[i]!;
    sy += ys[i]!;
    sxx += xs[i]! * xs[i]!;
    sxy += xs[i]! * ys[i]!;
  }
  const denom = n * sxx - sx * sx;
  const slope = denom > 1e-9 ? (n * sxy - sx * sy) / denom : 0;
  const intercept = (sy - slope * sx) / n;
  let elo50 = 1500;
  if (Math.abs(slope) > 1e-5) {
    elo50 = -intercept / slope;
  } else {
    elo50 = sy / n >= 0 ? 600 : 2800;
  }
  elo50 = Math.max(400, Math.min(3400, elo50));
  return { slope: slope * 1000, intercept, elo50 };
}

/**
 * Extracts the 19 trim-invariant structural features from the solver position (after `solutionMoves[0]`).
 * When `solutionMoves[0]` is empty (`""`), `initialFen` itself is treated as the solver position.
 */
export function extractDifficultyStructuralFeatures(
  initialFen: string,
  solutionMoves: readonly string[]
): Record<string, number> {
  const b1 = new Chess(initialFen);
  if (solutionMoves[0]) {
    tryPlayUci(b1, solutionMoves[0]);
  }
  const solverFen = b1.fen();
  const solverColor = b1.turn();
  const firstSol = solutionMoves[1] ? normalizeUci(solutionMoves[1]) : "";

  const mat1 = boardMaterial(b1, solverColor);
  const legalVerbose = b1.moves({ verbose: true });
  let nLegalChecks = 0;
  let nLegalCaptures = 0;
  for (const m of legalVerbose) {
    if (m.captured) nLegalCaptures += 1;
    if (m.san.includes("+") || m.san.includes("#")) nLegalChecks += 1;
  }

  let isCap = 0;
  let isChk = 0;
  let isMate1 = 0;
  let isQuiet = 0;
  let isPromo = 0;
  let isUnderpromo = 0;
  let pieceVal = 0;
  let capVal = 0;
  let isSac = 0;
  let isRetreat = 0;
  let moveDist = 0;

  if (firstSol.length >= 4) {
    const parsed = parseUciMove(firstSol);
    if (parsed) {
      const movedPiece = b1.get(parsed.from as Parameters<Chess["get"]>[0]);
      const targetPiece = b1.get(parsed.to as Parameters<Chess["get"]>[0]);
      const bAfter = new Chess(solverFen);
      const played = tryPlayUci(bAfter, firstSol);
      if (played) {
        const cap = played.isCapture();
        const chk = bAfter.inCheck();
        const mate1 = bAfter.isCheckmate();
        const mvV = movedPiece ? (PIECE_VALUES[movedPiece.type] ?? 0) : 0;
        const cpV = targetPiece
          ? (PIECE_VALUES[targetPiece.type] ?? 0)
          : played.isEnPassant()
            ? 1
            : 0;
        const attacked = bAfter.isAttacked(
          parsed.to as Parameters<Chess["isAttacked"]>[0],
          bAfter.turn()
        );
        isCap = cap ? 1 : 0;
        isChk = chk ? 1 : 0;
        isMate1 = mate1 ? 1 : 0;
        isQuiet = !cap && !chk ? 1 : 0;
        isPromo = firstSol.length > 4 ? 1 : 0;
        isUnderpromo = firstSol.length > 4 && firstSol[4] !== "q" ? 1 : 0;
        pieceVal = mvV;
        capVal = cpV;
        isSac = mvV > cpV && attacked ? 1 : 0;
        const r1 = parsed.from.charCodeAt(1) - 48;
        const r2 = parsed.to.charCodeAt(1) - 48;
        const f1 = parsed.from.charCodeAt(0) - 96;
        const f2 = parsed.to.charCodeAt(0) - 96;
        moveDist = Math.max(Math.abs(r2 - r1), Math.abs(f2 - f1));
        isRetreat = (solverColor === "w" ? r2 < r1 : r2 > r1) ? 1 : 0;
      }
    }
  }

  return {
    n_pieces: mat1.pieces,
    n_legal_moves_solver: legalVerbose.length,
    queens_on_board: mat1.queens,
    is_endgame: mat1.pieces <= 12 ? 1 : 0,
    solver_in_check: b1.inCheck() ? 1 : 0,
    material_balance_solver: mat1.diff,
    n_legal_checks: nLegalChecks,
    n_legal_captures: nLegalCaptures,
    std_m1_is_capture: isCap,
    std_m1_is_check: isChk,
    std_m1_is_mate1: isMate1,
    std_m1_is_quiet: isQuiet,
    std_m1_is_promo: isPromo,
    std_m1_is_underpromo: isUnderpromo,
    std_m1_piece_val: pieceVal,
    std_m1_cap_val: capVal,
    std_m1_is_sac: isSac,
    std_m1_is_retreat: isRetreat,
    std_m1_move_dist: moveDist
  };
}

interface StockfishV2ProbeResult {
  features: Record<string, number>;
  solverFens: string[];
  solverMoves: string[];
}

async function runStockfishV2Probes(
  initialFen: string,
  solutionMoves: readonly string[],
  engine: PuzzleExtractionEngine,
  options: { signal?: AbortSignal } = {}
): Promise<StockfishV2ProbeResult> {
  const b1 = new Chess(initialFen);
  if (solutionMoves[0]) {
    tryPlayUci(b1, solutionMoves[0]);
  }
  const solverFen = b1.fen();
  const solverColor = b1.turn();
  const firstSol = solutionMoves[1] ? normalizeUci(solutionMoves[1]) : "";
  const mat1 = boardMaterial(b1, solverColor);

  const feats: Record<string, number> = {};
  const allRungs: Array<{ m1: string; hit: number; cp: number; wp: number; mateDist: number }> = [];
  let shallowDecoyMove = "";

  // 1) Cold-hash shallow depth probes (depth = 1, 2, 4; Threads=1; newGame on first probe)
  for (let di = 0; di < DIFFICULTY_SF_DEPTHS.length; di += 1) {
    const depth = DIFFICULTY_SF_DEPTHS[di]!;
    const lines = await engine.analyze({
      fen: solverFen,
      depth,
      multiPv: depth === 4 ? 2 : 1,
      threads: DIFFICULTY_SF_THREADS,
      ...(di === 0 ? { newGame: true } : {}),
      priority: "batch",
      ...(options.signal === undefined ? {} : { signal: options.signal })
    });
    const sorted = [...lines].sort((a, b) => a.multipv - b.multipv);
    const l1 = sorted[0];
    const l2 = sorted[1];
    const m1 = l1?.move ? normalizeUci(l1.move) : "";
    const s1 = scoreToCpAndMate(l1?.score, solverColor);
    const wp1 = cpToWinProb(s1.cp);
    const hit = firstSol && m1 === firstSol ? 1 : 0;
    if (di === 0 && m1 && m1 !== firstSol) {
      shallowDecoyMove = m1;
    }

    feats[`sf_hit_d${depth}`] = hit;
    feats[`sf_cp_d${depth}`] = s1.cp;
    feats[`sf_wp_d${depth}`] = wp1;
    if (depth === 4) {
      const s2 = l2 ? scoreToCpAndMate(l2.score, solverColor) : { cp: -CLAMP_CP_LIMIT, mateDist: 0 };
      feats.sf_gap_cp_d4 = s1.cp - s2.cp;
      feats.sf_gap_wp_d4 = wp1 - (l2 ? cpToWinProb(s2.cp) : 0);
    }
    allRungs.push({ m1, hit, cp: s1.cp, wp: wp1, mateDist: s1.mateDist });
  }

  // 2) Deep node ladder (nodes = 2k, 8k, 32k, 128k; MultiPV=2; Threads=1)
  let lastPvMoves: string[] = [];
  let finalGapWp = 1;
  let finalGapCp = CLAMP_CP_LIMIT;

  for (let ri = 0; ri < DIFFICULTY_SF_NODE_RUNGS.length; ri += 1) {
    const nodes = DIFFICULTY_SF_NODE_RUNGS[ri]!;
    const lines = await engine.analyze({
      fen: solverFen,
      nodes,
      multiPv: 2,
      threads: DIFFICULTY_SF_THREADS,
      priority: "batch",
      ...(options.signal === undefined ? {} : { signal: options.signal })
    });
    const sorted = [...lines].sort((a, b) => a.multipv - b.multipv);
    const l1 = sorted[0];
    const l2 = sorted[1];
    const m1 = l1?.move ? normalizeUci(l1.move) : "";
    const s1 = scoreToCpAndMate(l1?.score, solverColor);
    const s2 = l2 ? scoreToCpAndMate(l2.score, solverColor) : { cp: -CLAMP_CP_LIMIT, mateDist: 0 };
    const wp1 = cpToWinProb(s1.cp);
    const wp2 = l2 ? cpToWinProb(s2.cp) : 0;
    const hit = firstSol && m1 === firstSol ? 1 : 0;
    const acceptHit =
      hit || (firstSol && l2?.move && normalizeUci(l2.move) === firstSol && s1.cp - s2.cp <= 25)
        ? 1
        : 0;
    if (l1?.pv && l1.pv.length > 0) {
      lastPvMoves = l1.pv.map((m) => normalizeUci(m));
    }

    const k = `${nodes / 1000}k`;
    feats[`sf_hit_${k}`] = hit;
    feats[`sf_accept_${k}`] = acceptHit;
    feats[`sf_cp_${k}`] = s1.cp;
    feats[`sf_wp_${k}`] = wp1;
    feats[`sf_gap_cp_${k}`] = s1.cp - s2.cp;
    feats[`sf_gap_wp_${k}`] = wp1 - wp2;
    feats[`sf_depth_${k}`] = l1?.depth ?? 0;

    if (ri === DIFFICULTY_SF_NODE_RUNGS.length - 1) {
      finalGapWp = wp1 - wp2;
      finalGapCp = s1.cp - s2.cp;
    }
    allRungs.push({ m1, hit, cp: s1.cp, wp: wp1, mateDist: s1.mateDist });
  }

  let firstHit = allRungs.length;
  for (let i = 0; i < allRungs.length; i += 1) {
    if (allRungs[i]!.hit) {
      firstHit = i;
      break;
    }
  }
  let stableHit = allRungs.length;
  if (allRungs[allRungs.length - 1]?.hit) {
    stableHit = allRungs.length - 1;
    while (stableHit > 0 && allRungs[stableHit - 1]!.hit) {
      stableHit -= 1;
    }
  }
  let flips = 0;
  for (let i = 1; i < allRungs.length; i += 1) {
    if (allRungs[i]!.m1 && allRungs[i - 1]!.m1 && allRungs[i]!.m1 !== allRungs[i - 1]!.m1) {
      flips += 1;
    }
  }
  const fin = allRungs[allRungs.length - 1]!;
  feats.sf_first_hit_rung = firstHit;
  feats.sf_stable_hit_rung = stableHit;
  feats.sf_flips = flips;
  feats.sf_final_miss = fin.hit ? 0 : 1;
  feats.sf_cp_jump_128k_d1 = fin.cp - allRungs[0]!.cp;
  feats.sf_cp_jump_128k_d2 = fin.cp - allRungs[1]!.cp;
  feats.sf_cp_jump_128k_d4 = fin.cp - allRungs[2]!.cp;
  feats.sf_wp_jump_128k_d1 = fin.wp - allRungs[0]!.wp;
  feats.sf_wp_jump_128k_d4 = fin.wp - allRungs[2]!.wp;
  feats.sf_wp_jump_128k_2k = fin.wp - allRungs[3]!.wp;
  feats.sf_wp_jump_128k_8k = fin.wp - allRungs[4]!.wp;
  feats.sf_mate_dist = Math.abs(fin.mateDist);
  feats.sf_is_defensive = fin.cp <= 150 ? 1 : 0;
  feats.sf_has_shallow_decoy = shallowDecoyMove ? 1 : 0;

  // 3) Follow-up probes (moves 2..4, 12k nodes MultiPV=2, auto-extending trimmed lines along SF PV)
  const solverFens: string[] = [];
  const solverMoves: string[] = [];
  const seqBoard = new Chess(solverFen);
  let fuOnlyMoves = 0;
  let fuQuietOnlyMoves = 0;
  let fuMinGapWp = finalGapWp;
  let fuMinGapCp = finalGapCp;

  const firstPlay = firstSol || lastPvMoves[0] || "";
  let firstIsQuiet = 0;
  if (firstPlay) {
    const tmpFirst = new Chess(solverFen);
    const mFirst = tryPlayUci(tmpFirst, firstPlay);
    if (mFirst && !mFirst.isCapture() && !tmpFirst.inCheck()) {
      firstIsQuiet = 1;
    }
  }
  let fuTotalQuiet = firstIsQuiet;

  if (firstPlay) {
    solverFens.push(solverFen);
    solverMoves.push(firstPlay);
    if (tryPlayUci(seqBoard, firstPlay) && !seqBoard.isGameOver()) {
      const hasGivenFollowups = solutionMoves.length >= 4;
      for (let step = 0; step < 3; step += 1) {
        if (seqBoard.isGameOver()) {
          break;
        }
        const oppGiven = hasGivenFollowups && solutionMoves[2 + step * 2]
          ? normalizeUci(solutionMoves[2 + step * 2]!)
          : undefined;
        const solGiven = hasGivenFollowups && solutionMoves[3 + step * 2]
          ? normalizeUci(solutionMoves[3 + step * 2]!)
          : undefined;

        if (hasGivenFollowups) {
          if (!oppGiven || !solGiven) break;
          if (!tryPlayUci(seqBoard, oppGiven) || seqBoard.isGameOver()) break;
          const nextFen = seqBoard.fen();
          const fuLines = await engine.analyze({
            fen: nextFen,
            nodes: DIFFICULTY_SF_FOLLOWUP_NODES,
            multiPv: 2,
            threads: DIFFICULTY_SF_THREADS,
            priority: "batch",
            ...(options.signal === undefined ? {} : { signal: options.signal })
          });
          const fuSorted = [...fuLines].sort((a, b) => a.multipv - b.multipv);
          const fl1 = fuSorted[0];
          const fl2 = fuSorted[1];
          const fs1 = scoreToCpAndMate(fl1?.score, solverColor);
          const fs2 = fl2 ? scoreToCpAndMate(fl2.score, solverColor) : { cp: -CLAMP_CP_LIMIT, mateDist: 0 };
          const gapWp = cpToWinProb(fs1.cp) - (fl2 ? cpToWinProb(fs2.cp) : 0);
          const gapCp = fs1.cp - fs2.cp;
          if (gapWp < fuMinGapWp) fuMinGapWp = gapWp;
          if (gapCp < fuMinGapCp) fuMinGapCp = gapCp;

          const tmp = new Chess(nextFen);
          const mObj = tryPlayUci(tmp, solGiven);
          const nextQuiet = mObj && !mObj.isCapture() && !tmp.inCheck() ? 1 : 0;
          if (gapWp >= 0.08 || gapCp >= 100 || (fs1.mateDist > 0 && fs2.mateDist <= 0)) {
            fuOnlyMoves += 1;
            if (nextQuiet) fuQuietOnlyMoves += 1;
          }
          if (nextQuiet) fuTotalQuiet += 1;
          solverFens.push(nextFen);
          solverMoves.push(solGiven);
          if (!tryPlayUci(seqBoard, solGiven)) break;
        } else {
          // Trimmed line (e.g. 1-ply Arrow Duel): auto-extend along SF PV while forcing
          let oppMove = lastPvMoves[step * 2 + 1];
          let oppPlayed = oppMove ? tryPlayUci(seqBoard, oppMove) : null;
          if (!oppPlayed) {
            const oppLines = await engine.analyze({
              fen: seqBoard.fen(),
              nodes: DIFFICULTY_SF_OPP_EXTEND_NODES,
              multiPv: 1,
              threads: DIFFICULTY_SF_THREADS,
              priority: "batch",
              ...(options.signal === undefined ? {} : { signal: options.signal })
            });
            oppMove = oppLines[0]?.move ? normalizeUci(oppLines[0].move) : "";
            oppPlayed = oppMove ? tryPlayUci(seqBoard, oppMove) : null;
          }
          if (!oppPlayed || seqBoard.isGameOver()) break;

          const nextFen = seqBoard.fen();
          const fuLines = await engine.analyze({
            fen: nextFen,
            nodes: DIFFICULTY_SF_FOLLOWUP_NODES,
            multiPv: 2,
            threads: DIFFICULTY_SF_THREADS,
            priority: "batch",
            ...(options.signal === undefined ? {} : { signal: options.signal })
          });
          const fuSorted = [...fuLines].sort((a, b) => a.multipv - b.multipv);
          const fl1 = fuSorted[0];
          const fl2 = fuSorted[1];
          if (!fl1?.move) break;
          const fs1 = scoreToCpAndMate(fl1.score, solverColor);
          const fs2 = fl2 ? scoreToCpAndMate(fl2.score, solverColor) : { cp: -CLAMP_CP_LIMIT, mateDist: 0 };
          const gapWp = cpToWinProb(fs1.cp) - (fl2 ? cpToWinProb(fs2.cp) : 0);
          const gapCp = fs1.cp - fs2.cp;
          const bothCrushing = fs1.mateDist === 0 && fs2.cp >= 600 && gapCp < 200;
          const isOnly = !bothCrushing && (gapWp >= 0.08 || gapCp >= 100 || (fs1.mateDist > 0 && fs2.mateDist <= 0));
          if (!isOnly) break;

          const nextMove = normalizeUci(fl1.move);
          const tmp = new Chess(nextFen);
          const mObj = tryPlayUci(tmp, nextMove);
          const nextQuiet = mObj && !mObj.isCapture() && !tmp.inCheck() ? 1 : 0;
          fuOnlyMoves += 1;
          if (nextQuiet) fuQuietOnlyMoves += 1;
          if (gapWp < fuMinGapWp) fuMinGapWp = gapWp;
          if (gapCp < fuMinGapCp) fuMinGapCp = gapCp;
          if (nextQuiet) fuTotalQuiet += 1;
          solverFens.push(nextFen);
          solverMoves.push(nextMove);
          if (fl1.pv && fl1.pv.length >= 2) {
            lastPvMoves[step * 2 + 2] = normalizeUci(fl1.pv[0]!);
            lastPvMoves[step * 2 + 3] = normalizeUci(fl1.pv[1]!);
          }
          if (!tryPlayUci(seqBoard, nextMove)) break;
        }
      }
    }
  }

  const matEnd = boardMaterial(seqBoard, solverColor);
  feats.sf_fu_n_steps = solverMoves.length;
  feats.sf_fu_n_only_moves = fuOnlyMoves;
  feats.sf_fu_n_quiet_only = fuQuietOnlyMoves;
  feats.sf_fu_min_gap_wp = fuMinGapWp;
  feats.sf_fu_min_gap_cp = fuMinGapCp;
  feats.sf_fu_total_quiet = fuTotalQuiet;
  feats.settled_material_delta = matEnd.diff - mat1.diff;

  return { features: feats, solverFens, solverMoves };
}

/**
 * Runs cold-hash Stockfish 18 v2 probes (shallow depths 1/2/4 + node ladder 2k..128k + follow-ups)
 * with `Threads=1` for deterministic parity with the offline training pipeline.
 */
export async function extractDifficultyStockfishFeatures(
  initialFen: string,
  solutionMoves: readonly string[],
  engine: PuzzleExtractionEngine,
  options: { signal?: AbortSignal } = {}
): Promise<Record<string, number>> {
  const result = await runStockfishV2Probes(initialFen, solutionMoves, engine, options);
  return result.features;
}

async function scoreSolverSequenceWithMaia2(
  solverFens: readonly string[],
  solverMoves: readonly string[],
  humanPolicy: HumanPolicyModel
): Promise<Record<string, number>> {
  if (solverFens.length === 0) {
    return {};
  }

  const requests: HumanPolicyMoveRequest[] = solverFens.map((fen, idx) => ({
    fen,
    moves: [solverMoves[idx]!],
    elos: MAIA2_MOBILE_ELOS
  }));
  const results = await humanPolicy.scoreMoves(requests);

  const feats: Record<string, number> = {};
  const m1Logits: number[] = [];
  const lineLogits: number[] = [];
  const p1ByIdx: number[] = [];
  const lineLogPByIdx: number[] = [];

  for (let ei = 0; ei < MAIA2_MOBILE_ELOS.length; ei += 1) {
    const elo = MAIA2_MOBILE_ELOS[ei]!;
    const ps: number[] = [];
    const rs: number[] = [];
    const t1s: number[] = [];
    const t2s: number[] = [];
    const ents: number[] = [];

    for (let j = 0; j < results.length; j += 1) {
      const st = results[j]?.byElo[elo];
      const mv = solverMoves[j]!;
      const p = st?.probs[mv] ?? 0.5;
      const r = st?.ranks?.[mv] ?? 1;
      const t1 = st?.top1Prob ?? Math.max(p, 0.5);
      const t2 = st?.top2Prob ?? 0;
      const ent = st?.entropy ?? 1.0;
      ps.push(p);
      rs.push(r);
      t1s.push(t1);
      t2s.push(t2);
      ents.push(ent);
    }

    if (ps.length === 0) {
      ps.push(0.5);
      rs.push(1);
      t1s.push(0.5);
      t2s.push(0);
      ents.push(1.0);
    }

    let lineLogP = 0;
    let minP = ps[0]!;
    let maxR = rs[0]!;
    let bottleneckIdx = 0;
    let sumRank = 0;
    for (let j = 0; j < ps.length; j += 1) {
      lineLogP += Math.log(ps[j]! + EPS);
      sumRank += rs[j]!;
      if (ps[j]! < minP) {
        minP = ps[j]!;
        bottleneckIdx = j;
      }
      if (rs[j]! > maxR) {
        maxR = rs[j]!;
      }
    }

    const p0 = ps[0]!;
    const pLine = Math.exp(lineLogP);
    const logit0 = Math.log((p0 + EPS) / (1 - p0 + EPS));
    const logitLine = Math.log((pLine + EPS) / (1 - pLine + EPS));

    feats[`m2_m1_p_${elo}`] = p0;
    feats[`m2_m1_logit_${elo}`] = logit0;
    feats[`m2_m1_rank_${elo}`] = rs[0]!;
    feats[`m2_m1_logratio_${elo}`] = Math.log((p0 + EPS) / (t1s[0]! + EPS));
    feats[`m2_m1_ent_${elo}`] = ents[0]!;
    feats[`m2_m1_top1_${elo}`] = t1s[0]!;
    feats[`m2_m1_top1_gap_${elo}`] = t1s[0]! - t2s[0]!;
    feats[`m2_line_logp_${elo}`] = lineLogP;
    feats[`m2_line_minp_${elo}`] = minP;
    feats[`m2_line_maxrank_${elo}`] = maxR;
    feats[`m2_line_meanrank_${elo}`] = sumRank / ps.length;
    if (elo === 2000) {
      feats.m2_line_bottleneck_idx_2000 = bottleneckIdx;
    }

    m1Logits.push(logit0);
    lineLogits.push(logitLine);
    p1ByIdx.push(p0);
    lineLogPByIdx.push(lineLogP);
  }

  const m1Curve = fitSkillCurve(MAIA2_V2_CENTROIDS, m1Logits);
  const lineCurve = fitSkillCurve(MAIA2_V2_CENTROIDS, lineLogits);
  feats.m2_m1_slope = m1Curve.slope;
  feats.m2_m1_intercept = m1Curve.intercept;
  feats.m2_m1_elo50 = m1Curve.elo50;
  feats.m2_line_slope = lineCurve.slope;
  feats.m2_line_intercept = lineCurve.intercept;
  feats.m2_line_elo50 = lineCurve.elo50;
  feats.m2_m1_lift_2000_1200 = (p1ByIdx[5] ?? 0) - (p1ByIdx[1] ?? 0);
  feats.m2_line_logp_lift_2000_1200 = (lineLogPByIdx[5] ?? 0) - (lineLogPByIdx[1] ?? 0);
  feats.m2_m1_rank_drop_2000_1200 = (feats.m2_m1_rank_1200 ?? 1) - (feats.m2_m1_rank_2000 ?? 1);

  return feats;
}

/**
 * Extracts 6-bucket Maia-2 v2 human-policy features across the puzzle's solver moves.
 */
export async function extractDifficultyMaia2Features(
  initialFen: string,
  solutionMoves: readonly string[],
  humanPolicy: HumanPolicyModel
): Promise<Record<string, number>> {
  const b = new Chess(initialFen);
  if (solutionMoves[0]) {
    tryPlayUci(b, solutionMoves[0]);
  }
  const solverFens: string[] = [];
  const solverMoves: string[] = [];
  for (let k = 1; k < Math.min(solutionMoves.length, 9); k += 2) {
    const move = normalizeUci(solutionMoves[k]!);
    if (!move) break;
    solverFens.push(b.fen());
    solverMoves.push(move);
    if (!tryPlayUci(b, move)) break;
    if (k + 1 < solutionMoves.length) {
      if (!tryPlayUci(b, solutionMoves[k + 1]!)) break;
    }
  }
  return scoreSolverSequenceWithMaia2(solverFens, solverMoves, humanPolicy);
}

/**
 * Single-source v2 feature extractor combining structural, cold-hash SF18, and optional Maia-2 features.
 */
export async function extractDifficultyV2Features(
  initialFen: string,
  solutionMoves: readonly string[],
  engine: PuzzleExtractionEngine,
  options: { humanPolicy?: HumanPolicyModel; signal?: AbortSignal } = {}
): Promise<Record<string, number>> {
  const structFeats = extractDifficultyStructuralFeatures(initialFen, solutionMoves);
  const sfProbe = await runStockfishV2Probes(initialFen, solutionMoves, engine, {
    ...(options.signal === undefined ? {} : { signal: options.signal })
  });
  let maiaFeats: Record<string, number> = {};
  if (options.humanPolicy && sfProbe.solverFens.length > 0) {
    maiaFeats = await scoreSolverSequenceWithMaia2(
      sfProbe.solverFens,
      sfProbe.solverMoves,
      options.humanPolicy
    );
  }
  return {
    ...structFeats,
    ...sfProbe.features,
    ...maiaFeats
  };
}

function ratingSourceForModel(
  model: ExportedTreeEnsemble | undefined,
  tier: "maia2_sf" | "sf_heuristic"
): UserGamePuzzleRatingSource {
  const isV2 = (model?.schemaVersion ?? 2) >= 2;
  if (tier === "maia2_sf") {
    return isV2 ? "maia2_sf_v2" : "maia2_sf_v1";
  }
  return isV2 ? "sf_heuristic_v2" : "sf_heuristic_v1";
}

/**
 * Checks whether an Arrow Duel `punishmentLine` represents a concrete tactical
 * refutation (net material gain >= 2 pawns for the punisher relative to the
 * pre-blunder decision position, or checkmate) rather than a quiet defensive
 * holding move or an equal-material recapture in a pure missed-win position.
 */
function punishmentWinsMaterialOrMate(
  decisionFen: string,
  blunderMove: string,
  punishmentLine: readonly string[]
): boolean {
  if (!blunderMove || punishmentLine.length === 0) {
    return false;
  }
  let board: Chess;
  try {
    board = new Chess(decisionFen);
  } catch {
    return false;
  }
  const punisher: "w" | "b" = board.turn() === "w" ? "b" : "w";
  const matBefore = boardMaterial(board, punisher).diff;
  if (!tryPlayUci(board, blunderMove)) {
    return false;
  }
  let playedAnyPunishment = false;
  for (const uci of punishmentLine) {
    if (!tryPlayUci(board, uci)) {
      break;
    }
    playedAnyPunishment = true;
  }
  if (!playedAnyPunishment) {
    return false;
  }
  if (board.isCheckmate()) {
    return true;
  }
  const matAfter = boardMaterial(board, punisher).diff;
  return matAfter - matBefore >= 2;
}

/**
 * Estimates offline difficulty rating for an extracted personal-game puzzle (`line` or `arrow_duel`).
 *
 * Uses `maia2_sf_v2` (400–3200) when `humanPolicy` is provided; gracefully falls back to `sf_heuristic_v2`.
 * For Arrow Duels, a solver succeeds by EITHER spotting why `blunderMove` gets refuted (`R_refute`)
 * OR spotting why `bestMove` is clearly best (`R_verify`):
 * - Pure defensive blunders (`blunderEvalMover <= -150 && bestEvalMover < 150`): rate `R_refute` first;
 *   keep single-pass when `R_refute < ARROW_DUEL_DEFENSIVE_VERIFY_MIN_REFUTE_RATING` (1600), and check
 *   `R_verify` (taking `min(R_refute, R_verify)`) when `R_refute >= 1600` so a subtle computer refutation
 *   does not mask an obvious natural best move (Issue #876).
 * - Pure missed wins (`blunderEvalMover >= 50` without a concrete tactical material/mate punishment):
 *   rate `R_verify` only.
 * - Overlapping thrown-win / dual-reason duels (`-150 < blunderEvalMover < 50`, losing blunder when
 *   `bestEvalMover >= 150`, OR a large-advantage tactical blunder that drops >= 200 cp and hands
 *   the opponent >= 2 pawns of net material or mate even if `blunderEvalMover >= 50`): rate both
 *   applicable routes and take `min(R_refute, R_verify)` so an obvious tactical refutation (e.g. a
 *   1-move rook skewer while up two pieces) is never masked by a subtle quiet best move.
 */
export async function estimateGamePuzzleDifficulty(
  puzzle: Pick<ExtractedGamePuzzle, "puzzleKind" | "initialFen" | "solutionMoves" | "arrowDuel">,
  engine: PuzzleExtractionEngine,
  options: EstimatePuzzleDifficultyOptions = {}
): Promise<PuzzleDifficultyEstimate> {
  const sfModel = options.sfHeuristicModel ?? defaultSfHeuristicModel;
  const maiaModel = options.maia2SfModel ?? defaultMaia2SfModel;

  const rateTacticLine = async (
    fen: string,
    moves: readonly string[]
  ): Promise<{ rating: number; ratingSource: UserGamePuzzleRatingSource }> => {
    const structFeats = extractDifficultyStructuralFeatures(fen, moves);
    const sfProbe = await runStockfishV2Probes(fen, moves, engine, {
      ...(options.signal === undefined ? {} : { signal: options.signal })
    });

    if (options.humanPolicy && maiaModel) {
      try {
        const maiaFeats = await scoreSolverSequenceWithMaia2(
          sfProbe.solverFens,
          sfProbe.solverMoves,
          options.humanPolicy
        );
        return {
          rating: evaluateTreeEnsemble(maiaModel, {
            ...structFeats,
            ...sfProbe.features,
            ...maiaFeats
          }),
          ratingSource: ratingSourceForModel(maiaModel, "maia2_sf")
        };
      } catch {
        return {
          rating: sfModel
            ? evaluateTreeEnsemble(sfModel, { ...structFeats, ...sfProbe.features })
            : fallbackLinearHeuristic(structFeats, sfProbe.features),
          ratingSource: ratingSourceForModel(sfModel, "sf_heuristic")
        };
      }
    }
    if (sfModel) {
      return {
        rating: evaluateTreeEnsemble(sfModel, {
          ...structFeats,
          ...sfProbe.features
        }),
        ratingSource: ratingSourceForModel(sfModel, "sf_heuristic")
      };
    }
    return {
      rating: fallbackLinearHeuristic(structFeats, sfProbe.features),
      ratingSource: "sf_heuristic_v2"
    };
  };

  if (puzzle.puzzleKind === "arrow_duel" && puzzle.arrowDuel) {
    const decisionFen = puzzle.arrowDuel.decisionFen || puzzle.initialFen;
    const mover = decisionFen.split(/\s+/)[1] === "b" ? "b" : "w";
    const bestEvalMover =
      mover === "w" ? puzzle.arrowDuel.bestEvalWhite : -puzzle.arrowDuel.bestEvalWhite;
    const blunderEvalMover =
      mover === "w" ? puzzle.arrowDuel.blunderEvalWhite : -puzzle.arrowDuel.blunderEvalWhite;
    const hasRefutation = puzzle.arrowDuel.punishmentLine.length > 0;
    const isTacticalMaterialRefutation =
      hasRefutation &&
      bestEvalMover - blunderEvalMover >= 200 &&
      punishmentWinsMaterialOrMate(
        decisionFen,
        puzzle.arrowDuel.blunderMove,
        puzzle.arrowDuel.punishmentLine
      );

    const shouldRateRefute =
      hasRefutation && (blunderEvalMover < 50 || isTacticalMaterialRefutation);
    const baseShouldRateVerify = !hasRefutation || blunderEvalMover > -150 || bestEvalMover >= 150;

    const results: Array<{ rating: number; ratingSource: UserGamePuzzleRatingSource }> = [];
    let refuteResult: { rating: number; ratingSource: UserGamePuzzleRatingSource } | undefined;
    if (shouldRateRefute) {
      refuteResult = await rateTacticLine(decisionFen, [
        puzzle.arrowDuel.blunderMove,
        ...puzzle.arrowDuel.punishmentLine
      ]);
      results.push(refuteResult);
    }
    const shouldRateVerify =
      baseShouldRateVerify ||
      (refuteResult !== undefined &&
        refuteResult.rating >= ARROW_DUEL_DEFENSIVE_VERIFY_MIN_REFUTE_RATING);
    if (shouldRateVerify) {
      results.push(await rateTacticLine(decisionFen, ["", puzzle.arrowDuel.bestMove]));
    }
    const chosen = results.reduce((best, cur) => (cur.rating < best.rating ? cur : best));
    return {
      rating: chosen.rating,
      standardRating: chosen.rating,
      arrowDuelRating: chosen.rating,
      ratingSource: chosen.ratingSource
    };
  }

  const lineRes = await rateTacticLine(puzzle.initialFen, puzzle.solutionMoves);
  return {
    rating: lineRes.rating,
    standardRating: lineRes.rating,
    ratingSource: lineRes.ratingSource
  };
}

function clampRating(value: number, minRating: number, maxRating: number): number {
  return Math.max(minRating, Math.min(maxRating, Math.round(value)));
}

function fallbackLinearHeuristic(
  structFeats: Readonly<Record<string, number>>,
  sfFeats: Readonly<Record<string, number>>
): number {
  const firstHit = sfFeats.sf_first_hit_rung ?? 0;
  const steps = sfFeats.sf_fu_n_steps ?? 1;
  const quiet = structFeats.std_m1_is_quiet ?? 0;
  const mate1 = structFeats.std_m1_is_mate1 ?? 0;
  const jump = Math.max(0, sfFeats.sf_cp_jump_128k_d1 ?? 0);
  const raw =
    1050 +
    firstHit * 180 +
    Math.max(0, steps - 1) * 160 +
    quiet * 240 -
    mate1 * 420 +
    Math.min(400, jump * 0.4);
  return clampRating(raw, DIFFICULTY_MIN_RATING, DIFFICULTY_MAX_RATING);
}

function sigmoid(x: number): number {
  if (x >= 0) {
    const z = Math.exp(-x);
    return 1 / (1 + z);
  }
  const z = Math.exp(x);
  return z / (1 + z);
}

function interpPiecewiseClamped(
  elo: number,
  elos: readonly number[],
  qs: readonly number[]
): number {
  if (elo <= elos[0]!) {
    return qs[0]!;
  }
  const last = elos.length - 1;
  if (elo >= elos[last]!) {
    return qs[last]!;
  }
  for (let i = 0; i < last; i += 1) {
    const e0 = elos[i]!;
    const e1 = elos[i + 1]!;
    if (elo >= e0 && elo <= e1) {
      const t = (elo - e0) / Math.max(1e-9, e1 - e0);
      return qs[i]! + t * (qs[i + 1]! - qs[i]!);
    }
  }
  return qs[last]!;
}

function evalPromptedArrowDuelProb(
  elo: number,
  standardRating: number,
  elos: readonly number[],
  qs: readonly number[],
  checkRate: number
): number {
  const pRefute = checkRate * sigmoid((elo - standardRating) / GLICKO_SCALE);
  const q = interpPiecewiseClamped(elo, elos, qs);
  return pRefute + (1 - pRefute) * q;
}
