/**
 * Pure-TypeScript domain contracts for practical opening repertoire analysis,
 * 2x2 blind-spot classification, longitudinal habit recovery, negative-transfer
 * detection, and targeted reinforcement generation (Issue #807).
 */

import type { AnalysisScore } from "../engine-analysis.ts";

export type RepertoireColor = "w" | "b";
export type RepertoireGameOutcome = "win" | "draw" | "loss";

export interface RepertoireMoveInput {
  san: string;
  uci: string;
  fenBefore: string;
  fenAfter: string;
}

export interface RepertoireGameInput {
  id: string;
  userColor: RepertoireColor;
  outcome: RepertoireGameOutcome;
  playedAtMs: number;
  timeClass?: string;
  userRating?: number;
  eco?: string;
  openingName?: string;
  moves: readonly RepertoireMoveInput[];
}

export interface RepertoireEngineLine {
  /** UCI move (e.g., "e2e4", "e7e8q"). */
  move: string;
  score: AnalysisScore;
  /** Principal variation in UCI notation, starting with `move`. */
  pv?: readonly string[];
}

export interface RepertoireNodeEvalInput {
  fenKey: string;
  lines: readonly RepertoireEngineLine[];
}

export interface RepertoireNodeMaiaInput {
  fenKey: string;
  ratingBand?: number;
  /** Map of UCI move -> probability in [0, 1]. */
  moveProbabilities: Readonly<Record<string, number>>;
}

export interface RepertoireTreeOptions {
  /** Maximum ply depth included in the opening DAG (default: 26, i.e., 13 full moves). */
  maxPly?: number;
  /** Exponential recency half-life in days (default: 120). */
  recencyHalfLifeDays?: number;
  /** Window in days treated as "recent" for repertoire-drift & habit-recovery detection (default: 180). */
  recentWindowDays?: number;
  /** Anchor timestamp (ms). Defaults to the newest game's `playedAtMs`. */
  referenceTimestampMs?: number;
  /** Maximum sample game IDs retained per move edge for UI links (default: 5). */
  maxSampleGameIds?: number;
}

export interface OpeningTreeMoveEdge {
  san: string;
  uci: string;
  toFenKey: string;
  toFullFen: string;
  count: number;
  recentCount: number;
  olderCount: number;
  /** Number of times this edge was played in the node's 5 most recent chronological visits. */
  last5Count: number;
  /** Number of times this edge was played in the node's 10 most recent chronological visits. */
  last10Count: number;
  /** Consecutive most-recent visits to the parent node where a different move was played. */
  consecutiveCleanVisits: number;
  weightedCount: number;
  wins: number;
  draws: number;
  losses: number;
  recentWins: number;
  recentDraws: number;
  recentLosses: number;
  weightedScoreSum: number;
  scorePct: number;
  recentScorePct?: number;
  weightedScorePct: number;
  /** Most recent sample game IDs for UI display (capped by `maxSampleGameIds`). */
  sampleGameIds: readonly string[];
  /** Distinct game IDs that played this edge (used for exact DAG overlap checks). */
  gameIds: readonly string[];
  /** Exact count of immediate opponent replies played directly after this edge (immune to same-game position revisits). */
  immediateReplyCounts?: Readonly<Record<string, number>>;
}

export interface OpeningTreeNode {
  fenKey: string;
  fullFen: string;
  turn: RepertoireColor;
  isUserTurn: boolean;
  visits: number;
  recentVisits: number;
  olderVisits: number;
  weightedVisits: number;
  wins: number;
  draws: number;
  losses: number;
  recentWins: number;
  recentDraws: number;
  recentLosses: number;
  scorePct: number;
  recentScorePct?: number;
  weightedScorePct: number;
  minPly: number;
  avgPly: number;
  canonicalLine: string;
  lastOpponentMoveSan?: string;
  lastOpponentMoveUci?: string;
  topOpeningName?: string;
  /** Shannon entropy (bits) of moves played from this node. */
  responseEntropy: number;
  /** Share in [0, 1] of the most frequent move played from this node. */
  topMoveShare: number;
  /** Sorted descending by count. */
  moves: readonly OpeningTreeMoveEdge[];
  /** Distinct game IDs that visited this node (used for exact ancestor/descendant overlap checks). */
  gameIds: readonly string[];
  /** Most recent losing game IDs at this node (newest-first) for representative Blind Spot samples. */
  lossSampleGameIds?: readonly string[];
  /** Most recent winning game IDs at this node (newest-first) for contrasting Blind Spot samples. */
  winSampleGameIds?: readonly string[];
}

export interface OpeningRepertoireTree {
  color: RepertoireColor;
  startFenKey: string;
  totalGames: number;
  recentGames: number;
  olderGames: number;
  baselineScorePct: number;
  weightedBaselineScorePct: number;
  referenceTimestampMs: number;
  nodes: Readonly<Record<string, OpeningTreeNode>>;
}

export interface RepertoireDriftItem {
  fenKey: string;
  canonicalLine: string;
  ply: number;
  olderVisits: number;
  recentVisits: number;
  previousTopMoveSan: string;
  previousTopSharePct: number;
  currentTopMoveSan: string;
  currentTopSharePct: number;
  /** Total variation distance in [0, 1] between older and recent move distributions. */
  shiftMagnitude: number;
  currentScorePct: number;
  previousScorePct: number;
}

export interface RepertoireMainLineSummary {
  fenKey: string;
  canonicalLine: string;
  openingName?: string;
  visits: number;
  wins: number;
  draws: number;
  losses: number;
  sharePct: number;
  recentVisits: number;
  recentSharePct: number;
  scorePct: number;
  isAbandoned: boolean;
}

export interface RepertoireSubtreeSummary {
  activeLeaks: number;
  blindSpots: number;
  workingTraps: number;
  directFinding?: RepertoireFinding;
}

export type RepertoireQuadrant =
  | "active_leak"
  | "working_trap"
  | "practical_blind_spot"
  | "core_strength"
  | "resolved_habit";

/**
 * Splits Practical Blind Spots into:
 * - `"tactical"`: sharp position with a clear critical best move (MultiPV-2 gap or trap refutation).
 * - `"positional"`: multi-option equal opening where practical score drops later from middlegame plans.
 */
export type BlindSpotKind = "tactical" | "positional";

/**
 * Distinguishes Watchlist entries between:
 * - `"working_trap"`: objectively dubious move that opponents rarely punish at the user's band.
 * - `"practical_weapon"`: sustained high-scoring sharp weapon/gambit (or manually kept weapon)
 *   where practical results consistently outperform baseline despite engine disapproval.
 */
export type OpeningWeaponKind = "working_trap" | "practical_weapon";

export type OpeningTriageStatus = "keep_weapon" | "dismissed" | "active";

export interface OpeningTriageDecision {
  color: RepertoireColor;
  fenKey: string;
  /** User move UCI for move-level findings (`active_leak` / `working_trap`), or `""` for node-level findings (`practical_blind_spot`). */
  moveUci: string;
  status: OpeningTriageStatus;
  updatedAt: string;
}

export interface NegativeTransferBoardDiff {
  /** Pieces present in the failing position that are absent in the winning sibling (e.g. "bPc6"). */
  addedPieces: readonly string[];
  /** Pieces present in the winning sibling that are absent in the failing position (e.g. "bNf6"). */
  removedPieces: readonly string[];
  squareDistance: number;
}

export interface NegativeTransferSibling {
  fenKey: string;
  fullFen: string;
  canonicalLine: string;
  sharedMoveSan: string;
  sharedMoveUci: string;
  siblingVisits: number;
  siblingMoveCount: number;
  siblingScorePct: number;
  /** True when Stockfish confirmed the shared move is objectively sound in this sibling position. */
  engineVerified: boolean;
  siblingEvalAfterCp?: number;
  boardDiff: NegativeTransferBoardDiff;
}

export interface RepertoireFinding {
  id: string;
  quadrant: RepertoireQuadrant;
  /** Present on `practical_blind_spot` findings to separate sharp Tactical vs multi-option Positional blind spots. */
  blindSpotKind?: BlindSpotKind;
  /** Present on `working_trap` findings to separate rarely-punished traps from high-scoring/kept practical weapons. */
  weaponKind?: OpeningWeaponKind;
  /** True when the player explicitly marked this move as "Keep as weapon". */
  keptAsWeapon?: boolean;
  /** Original quadrant before the player dismissed this finding (present on entries in `dismissedFindings`). */
  dismissedFromQuadrant?: RepertoireQuadrant;
  /** True on a Practical Blind Spot when the player already plays sound opening move(s) >= 70% of the time at this node. */
  alreadyPlaysBestMove?: boolean;
  color: RepertoireColor;
  fenKey: string;
  fullFen: string;
  canonicalLine: string;
  ply: number;
  openingName?: string;
  playedSan?: string;
  playedUci?: string;
  bestSan?: string;
  bestUci?: string;
  bestPvSan?: string;
  bestPvUci?: readonly string[];
  refutationSan?: string;
  refutationPvSan?: string;
  refutationPvUci?: readonly string[];
  visits: number;
  moveCount: number;
  recentVisits: number;
  recentMoveCount: number;
  /** Wins/draws/losses of the specific move edge (or node for node-level findings). */
  edgeWins: number;
  edgeDraws: number;
  edgeLosses: number;
  /** Historical vs recent share (%) of this move when reaching `fenKey`. */
  historicalSharePct?: number;
  recentSharePct?: number;
  effectiveWeight: number;
  actualScorePct: number;
  smoothedScorePct: number;
  baselineScorePct: number;
  /** Positive means underperforming relative to the player's own baseline. */
  scoreDeficitPct: number;
  /** One-sided normal-approx z-score vs baseline (negative = underperforming). */
  significanceZ?: number;
  evalBeforeUserCp?: number;
  evalAfterUserCp?: number;
  winPercentLoss?: number;
  observedPunishRate?: number;
  /** Exact count of edge-scoped games where opponent played a known punishing reply. */
  observedPunishedCount?: number;
  /** Exact count of edge-scoped games whose opponent reply has a known punishment classification. */
  observedEvaluatedReplyCount?: number;
  maiaPunishProb?: number;
  effectivePunishProb?: number;
  responseEntropy: number;
  topMoveShare: number;
  isAbandoned: boolean;
  /** True when the player still reaches this position recently and stopped playing this mistake. */
  isResolved: boolean;
  /** True when Stockfish evaluation backed this classification. */
  evalVerified: boolean;
  priorityScore: number;
  foldedChildCount: number;
  foldedChildLines: readonly string[];
  habitClusterKey?: string;
  negativeTransferSibling?: NegativeTransferSibling;
  sampleGameIds: readonly string[];
}

export interface RepertoireHabitCluster {
  clusterKey: string;
  color: RepertoireColor;
  quadrant: "active_leak" | "working_trap";
  movedPiece: string;
  fromSquare: string;
  toSquare: string;
  triggerMoveSan?: string;
  totalOccurrences: number;
  distinctPositions: number;
  weightedScorePct: number;
  averageWinPercentLoss: number;
  averageEffectivePunishProb?: number;
  memberFindingIds: readonly string[];
  exampleLines: readonly string[];
}

export type ReinforcementActionKind =
  | "contrastive_arrow_duel"
  | "short_line_drill"
  | "maia_sparring";

export interface ExpectedOpponentReply {
  uci: string;
  san: string;
  probability: number;
  source: "maia" | "observed" | "blended";
}

export interface ReinforcementAction {
  id: string;
  kind: ReinforcementActionKind;
  color: RepertoireColor;
  fenKey: string;
  fullFen: string;
  canonicalLine: string;
  openingName?: string;
  priorityScore: number;
  sourceFindingId: string;
  sourceQuadrant: "active_leak" | "practical_blind_spot";
  /** Contrastive Arrow Duel fields. */
  habitualMoveUci?: string;
  habitualMoveSan?: string;
  recommendedMoveUci?: string;
  recommendedMoveSan?: string;
  contrastiveSiblingFen?: string;
  contrastiveSiblingLine?: string;
  /** Short-Line Drill fields. */
  expectedOpponentReplies?: readonly ExpectedOpponentReply[];
  /** Node-Seeded Maia Sparring fields. */
  seedFen?: string;
  targetPlies?: number;
}

export interface RepertoireEvalTarget {
  fenKey: string;
  fullFen: string;
  color: RepertoireColor;
  ply: number;
  visits: number;
  isUserTurn: boolean;
  priority: number;
  /** Observed opponent reply UCIs at opponent-turn nodes so Maia-2 can score them alongside engine top moves. */
  observedReplyUcis?: readonly string[];
  /** Parent user-turn FEN key(s) leading to this child target (for bundle-affine TT locality & selective MultiPV upgrades). */
  parentFenKeys?: readonly string[];
  /** True on underperforming user-turn nodes that need MultiPV>=2 to separate Tactical vs Positional Blind Spots. */
  needsMultiPv2?: boolean;
}

export interface RepertoireAnalysisOptions extends RepertoireTreeOptions {
  /** Minimum games in a color to run diagnosis (default: 5). */
  minGamesForAnalysis?: number;
  /** Empirical-Bayes prior strength (pseudo-games) toward color baseline (default: 5). */
  scorePriorStrength?: number;
  /** Minimum win% loss for a move to be considered an engine mistake (default: 6.0). */
  minMistakeWinPercentLoss?: number;
  /** Maximum findings returned per quadrant per color (default: 10). */
  maxFindingsPerQuadrant?: number;
  /** Maximum reinforcement actions returned per color (default: 8). */
  maxReinforcementActions?: number;
  /** Minimum effective punishment probability to treat a dubious move as active even if score is borderline (default: 0.35). */
  activePunishThreshold?: number;
  /** Maximum effective punishment probability for a winning dubious move to stay a Working Trap (default: 0.25). */
  workingTrapMaxPunishProb?: number;
  /** Maximum Phase 2 evaluation targets returned per color (default: 200). */
  maxEvalTargetsPerColor?: number;
}

export interface ColorRepertoireAnalysis {
  color: RepertoireColor;
  totalGames: number;
  recentGames: number;
  baselineScorePct: number;
  weightedBaselineScorePct: number;
  mainLines: readonly RepertoireMainLineSummary[];
  drift: readonly RepertoireDriftItem[];
  activeLeaks: readonly RepertoireFinding[];
  practicalBlindSpots: readonly RepertoireFinding[];
  workingTraps: readonly RepertoireFinding[];
  coreStrengths: readonly RepertoireFinding[];
  /** Recurring mistakes the player used to make at still-visited positions but has recently corrected. */
  resolvedHabits: readonly RepertoireFinding[];
  /** Findings explicitly dismissed by the player (uncapped so Dismissed (N) never fluctuates). */
  dismissedFindings: readonly RepertoireFinding[];
  habitClusters: readonly RepertoireHabitCluster[];
  reinforcementActions: readonly ReinforcementAction[];
  evalTargets: readonly RepertoireEvalTarget[];
  /** Total unique eligible FEN candidates before capping to `maxEvalTargetsPerColor`. */
  totalEvalCandidates: number;
}

export interface OpeningRepertoireAnalysisResult {
  white: ColorRepertoireAnalysis;
  black: ColorRepertoireAnalysis;
  trees: {
    white: OpeningRepertoireTree;
    black: OpeningRepertoireTree;
  };
  totalGames: number;
  referenceTimestampMs: number;
}
