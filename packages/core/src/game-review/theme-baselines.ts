/**
 * Empirical per-rating-band baseline motif prevalence p0(theme | band) across
 * all 24 curated tactical themes (`SERVER_CURATED_THEMES`).
 *
 * Used by the Empirical Bayes Beta-Binomial excess test in `diagnosis.ts` so
 * naturally frequent motifs (e.g. `fork`, `hangingPiece`) do not trigger false
 * positive blindspot warnings, while genuine player-specific excess over peers
 * at the same rating band is detected accurately.
 */

import { SERVER_CURATED_THEMES } from "../theme-catalog.ts";

export const BLINDSPOT_RATING_BANDS = [
  "lt1000",
  "1000_1399",
  "1400_1799",
  "1800_plus"
] as const;

export type BlindspotRatingBand = (typeof BLINDSPOT_RATING_BANDS)[number];
export type BlindspotBaselineBand = BlindspotRatingBand | "all";

export type CuratedThemeBaselineTable = Readonly<
  Record<BlindspotBaselineBand, Readonly<Record<string, number>>>
>;

/**
 * Empirical prevalence measured from Core Pack v6 (1,400,000 Lichess puzzles)
 * across all 4 rating bands and overall (`all`).
 */
export const CORE_PACK_V6_THEME_BASELINES: CuratedThemeBaselineTable = {
  all: {
    fork: 0.1655,
    mateIn2: 0.1042,
    mateIn1: 0.0741,
    sacrifice: 0.0736,
    pin: 0.0648,
    advancedPawn: 0.063,
    discoveredAttack: 0.0626,
    deflection: 0.0481,
    attraction: 0.04,
    hangingPiece: 0.0371,
    mateIn3: 0.0325,
    pawnEndgame: 0.0318,
    skewer: 0.0291,
    promotion: 0.0243,
    backRankMate: 0.02,
    trappedPiece: 0.0147,
    intermezzo: 0.0137,
    capturingDefender: 0.009,
    zugzwang: 0.0084,
    mateIn4: 0.0048,
    doubleCheck: 0.0047,
    interference: 0.0043,
    xRayAttack: 0.0039,
    smotheredMate: 0.0017
  },
  lt1000: {
    fork: 0.2326,
    mateIn2: 0.2001,
    mateIn1: 0.2302,
    sacrifice: 0.0348,
    pin: 0.0212,
    advancedPawn: 0.0433,
    discoveredAttack: 0.0496,
    deflection: 0.0213,
    attraction: 0.0046,
    hangingPiece: 0.0404,
    mateIn3: 0.0322,
    pawnEndgame: 0.0211,
    skewer: 0.0429,
    promotion: 0.0227,
    backRankMate: 0.0591,
    trappedPiece: 0.0011,
    intermezzo: 0.0014,
    capturingDefender: 0.0013,
    zugzwang: 0.0032,
    mateIn4: 0.0006,
    doubleCheck: 0.002,
    interference: 0.0008,
    xRayAttack: 0.0026,
    smotheredMate: 0.0028
  },
  "1000_1399": {
    fork: 0.1836,
    mateIn2: 0.1371,
    mateIn1: 0.0706,
    sacrifice: 0.057,
    pin: 0.0694,
    advancedPawn: 0.0591,
    discoveredAttack: 0.0766,
    deflection: 0.0593,
    attraction: 0.0347,
    hangingPiece: 0.0349,
    mateIn3: 0.042,
    pawnEndgame: 0.0258,
    skewer: 0.033,
    promotion: 0.0248,
    backRankMate: 0.0215,
    trappedPiece: 0.0103,
    intermezzo: 0.0119,
    capturingDefender: 0.0097,
    zugzwang: 0.0061,
    mateIn4: 0.0036,
    doubleCheck: 0.0044,
    interference: 0.0038,
    xRayAttack: 0.0046,
    smotheredMate: 0.0027
  },
  "1400_1799": {
    fork: 0.1442,
    mateIn2: 0.0688,
    mateIn1: 0.0239,
    sacrifice: 0.0898,
    pin: 0.0788,
    advancedPawn: 0.0668,
    discoveredAttack: 0.0639,
    deflection: 0.0538,
    attraction: 0.0574,
    hangingPiece: 0.0374,
    mateIn3: 0.0319,
    pawnEndgame: 0.0297,
    skewer: 0.0244,
    promotion: 0.0238,
    backRankMate: 0.0058,
    trappedPiece: 0.0247,
    intermezzo: 0.0204,
    capturingDefender: 0.0135,
    zugzwang: 0.0073,
    mateIn4: 0.0065,
    doubleCheck: 0.0049,
    interference: 0.0057,
    xRayAttack: 0.0048,
    smotheredMate: 0.0012
  },
  "1800_plus": {
    fork: 0.1145,
    mateIn2: 0.029,
    mateIn1: 0.0032,
    sacrifice: 0.1055,
    pin: 0.0809,
    advancedPawn: 0.0789,
    discoveredAttack: 0.0575,
    deflection: 0.0521,
    attraction: 0.056,
    hangingPiece: 0.0366,
    mateIn3: 0.0234,
    pawnEndgame: 0.0488,
    skewer: 0.0187,
    promotion: 0.0256,
    backRankMate: 0.0016,
    trappedPiece: 0.02,
    intermezzo: 0.0187,
    capturingDefender: 0.0099,
    zugzwang: 0.0161,
    mateIn4: 0.0078,
    doubleCheck: 0.0069,
    interference: 0.006,
    xRayAttack: 0.0033,
    smotheredMate: 0.0002
  }
};

/**
 * Phase 0 empirically calibrated local extractor prevalence p0_extractor(theme | band).
 *
 * Measured on 2,000 neutral Lichess Rapid/Blitz games across 851 unique players
 * (500 games per band, <= 12 games/player) run through the local mobile batch
 * Stockfish pipeline (Pass 1 depth 10 / 40k nodes, Pass 2 depth 16 / 250k nodes),
 * evaluated on noise-filtered deliberate at-level puzzles (N_delib: lt1000=102,
 * 1000_1399=185, 1400_1799=268, 1800_plus=233; 788 deliberate / 2,447 actionable),
 * with light Empirical Bayes smoothing (m = 10 pseudo-observations) toward
 * `CORE_PACK_V6_THEME_BASELINES` and a 0.0002 floor for ultra-rare motifs.
 */
export const EXTRACTOR_THEME_BASELINES: CuratedThemeBaselineTable = {
  all: {
    mateIn1: 0.0962,
    mateIn2: 0.0101,
    mateIn3: 0.0042,
    mateIn4: 0.0002,
    backRankMate: 0.004,
    smotheredMate: 0.0002,
    fork: 0.081,
    pin: 0.0397,
    skewer: 0.0079,
    discoveredAttack: 0.0284,
    doubleCheck: 0.0013,
    xRayAttack: 0.0002,
    hangingPiece: 0.2035,
    trappedPiece: 0.0127,
    capturingDefender: 0.0051,
    sacrifice: 0.0072,
    deflection: 0.0144,
    attraction: 0.003,
    intermezzo: 0.0064,
    interference: 0.0013,
    advancedPawn: 0.0133,
    pawnEndgame: 0.0017,
    promotion: 0.0053,
    zugzwang: 0.0002
  },
  lt1000: {
    mateIn1: 0.3331,
    mateIn2: 0.0447,
    mateIn3: 0.0029,
    mateIn4: 0.0002,
    backRankMate: 0.0231,
    smotheredMate: 0.0003,
    fork: 0.1011,
    pin: 0.0198,
    skewer: 0.0395,
    discoveredAttack: 0.0134,
    doubleCheck: 0.0002,
    xRayAttack: 0.0002,
    hangingPiece: 0.2179,
    trappedPiece: 0.0002,
    capturingDefender: 0.0002,
    sacrifice: 0.0031,
    deflection: 0.0108,
    attraction: 0.0004,
    intermezzo: 0.0091,
    interference: 0.0002,
    advancedPawn: 0.0039,
    pawnEndgame: 0.0019,
    promotion: 0.002,
    zugzwang: 0.0003
  },
  "1000_1399": {
    mateIn1: 0.1267,
    mateIn2: 0.0224,
    mateIn3: 0.0073,
    mateIn4: 0.0002,
    backRankMate: 0.0011,
    smotheredMate: 0.0002,
    fork: 0.071,
    pin: 0.0446,
    skewer: 0.0017,
    discoveredAttack: 0.0296,
    doubleCheck: 0.0002,
    xRayAttack: 0.0002,
    hangingPiece: 0.3044,
    trappedPiece: 0.0108,
    capturingDefender: 0.0056,
    sacrifice: 0.0029,
    deflection: 0.0082,
    attraction: 0.0018,
    intermezzo: 0.0006,
    interference: 0.0002,
    advancedPawn: 0.0082,
    pawnEndgame: 0.0013,
    promotion: 0.0064,
    zugzwang: 0.0003
  },
  "1400_1799": {
    mateIn1: 0.026,
    mateIn2: 0.0061,
    mateIn3: 0.0011,
    mateIn4: 0.0002,
    backRankMate: 0.0002,
    smotheredMate: 0.0002,
    fork: 0.0807,
    pin: 0.0676,
    skewer: 0.0045,
    discoveredAttack: 0.0275,
    doubleCheck: 0.0038,
    xRayAttack: 0.0002,
    hangingPiece: 0.192,
    trappedPiece: 0.0153,
    capturingDefender: 0.0041,
    sacrifice: 0.0104,
    deflection: 0.0235,
    attraction: 0.0057,
    intermezzo: 0.0043,
    interference: 0.0002,
    advancedPawn: 0.0168,
    pawnEndgame: 0.0047,
    promotion: 0.0081,
    zugzwang: 0.0003
  },
  "1800_plus": {
    mateIn1: 0.0413,
    mateIn2: 0.0012,
    mateIn3: 0.0092,
    mateIn4: 0.0003,
    backRankMate: 0.0042,
    smotheredMate: 0.0002,
    fork: 0.0911,
    pin: 0.0157,
    skewer: 0.0049,
    discoveredAttack: 0.0394,
    doubleCheck: 0.0003,
    xRayAttack: 0.0002,
    hangingPiece: 0.1085,
    trappedPiece: 0.0173,
    capturingDefender: 0.0086,
    sacrifice: 0.0167,
    deflection: 0.0145,
    attraction: 0.0064,
    intermezzo: 0.0131,
    interference: 0.0044,
    advancedPawn: 0.0238,
    pawnEndgame: 0.002,
    promotion: 0.0052,
    zugzwang: 0.0007
  }
};

const MIN_BASELINE_RATE = 0.0002;
const MAX_BASELINE_RATE = 0.95;
const FALLBACK_UNKNOWN_THEME_RATE = 1 / Math.max(1, SERVER_CURATED_THEMES.length);

/**
 * Maps an effective Lichess-aligned user rating onto one of the 4 empirical
 * baseline bands, or `"all"` when the player's rating is unavailable.
 */
export function ratingBandForUserRating(userRating?: number): BlindspotBaselineBand {
  if (userRating === undefined || !Number.isFinite(userRating) || userRating <= 0) {
    return "all";
  }
  if (userRating < 1000) {
    return "lt1000";
  }
  if (userRating < 1400) {
    return "1000_1399";
  }
  if (userRating < 1800) {
    return "1400_1799";
  }
  return "1800_plus";
}

/**
 * Returns the calibrated baseline prevalence p0(theme | band) in (0, 1).
 */
export function baselineThemePrevalence(
  theme: string,
  userRating?: number,
  table: CuratedThemeBaselineTable = EXTRACTOR_THEME_BASELINES
): number {
  const band = ratingBandForUserRating(userRating);
  const raw = table[band]?.[theme] ?? table.all[theme] ?? FALLBACK_UNKNOWN_THEME_RATE;
  return Math.max(MIN_BASELINE_RATE, Math.min(MAX_BASELINE_RATE, raw));
}
