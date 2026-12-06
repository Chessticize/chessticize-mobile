/**
 * Practical 2x2 opening repertoire classifier, longitudinal habit recovery,
 * statistically calibrated blind-spot/strength detection, exact-overlap DAG
 * root-cause folding, cross-FEN habit clustering, engine-verified negative-transfer
 * sibling detection, and reinforcement action generation (Issue #807).
 *
 * Pure TypeScript — zero React/UI or cloud/LLM dependencies.
 */

import { Chess } from "chess.js";
import type { AnalysisScore } from "../engine-analysis.ts";
import { scoreToCentipawns, winPercent, type ScorePov } from "../game-review/win-chances.ts";
import {
  buildOpeningRepertoireTree,
  detectRepertoireDrift,
  selectRepertoireEvalTargetsWithMeta,
  summarizeRepertoireMainLines
} from "./tree.ts";
import type {
  BlindSpotKind,
  ColorRepertoireAnalysis,
  ExpectedOpponentReply,
  NegativeTransferBoardDiff,
  NegativeTransferSibling,
  OpeningRepertoireAnalysisResult,
  OpeningRepertoireTree,
  OpeningTreeMoveEdge,
  OpeningTreeNode,
  OpeningTriageDecision,
  OpeningTriageStatus,
  OpeningWeaponKind,
  ReinforcementAction,
  RepertoireAnalysisOptions,
  RepertoireColor,
  RepertoireEngineLine,
  RepertoireFinding,
  RepertoireGameInput,
  RepertoireHabitCluster,
  RepertoireNodeEvalInput,
  RepertoireNodeMaiaInput
} from "./types.ts";

export const DEFAULT_MIN_GAMES_FOR_ANALYSIS = 5;
export const DEFAULT_SCORE_PRIOR_STRENGTH = 5;
export const DEFAULT_MIN_MISTAKE_WIN_LOSS = 6.0;
export const DEFAULT_MAX_FINDINGS_PER_QUADRANT = 15;
export const DEFAULT_MAX_REINFORCEMENT_ACTIONS = 8;
export const DEFAULT_ACTIVE_PUNISH_THRESHOLD = 0.35;
export const DEFAULT_WORKING_TRAP_MAX_PUNISH_PROB = 0.25;
export const DEFAULT_MAX_EVAL_TARGETS_PER_COLOR = 200;
export const OPENING_MULTIPV_UPGRADE_WIN_LOSS_GUARD = 3.5;
export const OPENING_MULTIPV_UPGRADE_CP_LOSS_GUARD = 70;
export const OPENING_MULTIPV_UPGRADE_CP_WIN_LOSS_FLOOR = 2.5;

const MAIA_PUNISH_PRIOR_GAMES = 4;
const UNINFORMATIVE_PUNISH_PRIOR_GAMES = 1.5;
const UNINFORMATIVE_PUNISH_PRIOR_RATE = 0.5;
const MAX_NEGATIVE_TRANSFER_SQUARE_DISTANCE = 4;
const SIGNIFICANCE_Z_THRESHOLD = 1.65; // one-sided p < 0.05

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function povForColor(color: RepertoireColor): ScorePov {
  return color === "w" ? "white" : "black";
}

function bestEngineLine(evalInput?: RepertoireNodeEvalInput): RepertoireEngineLine | undefined {
  return evalInput?.lines[0];
}

function userWinPercent(evalInput: RepertoireNodeEvalInput | undefined, color: RepertoireColor): number | undefined {
  const best = bestEngineLine(evalInput);
  if (!best) return undefined;
  return winPercent(best.score, povForColor(color));
}

function userCentipawns(evalInput: RepertoireNodeEvalInput | undefined, color: RepertoireColor): number | undefined {
  const best = bestEngineLine(evalInput);
  if (!best) return undefined;
  return scoreToCentipawns(best.score, povForColor(color), 1500);
}

/**
 * Decide whether an opponent-turn child evaluated at MultiPV=1 sits within the mistake
 * guard band of any known user-turn parent and therefore requires a MultiPV=3 upgrade so
 * `estimatePunishment` has exact alternative refutation lines.
 */
export function shouldUpgradeOpeningChildMultiPv(
  parentEvals: readonly RepertoireNodeEvalInput[],
  childEval: RepertoireNodeEvalInput | undefined,
  color: RepertoireColor
): boolean {
  if (!childEval || childEval.lines.length === 0) {
    return false;
  }
  const afterWinPct = userWinPercent(childEval, color);
  const afterCp = userCentipawns(childEval, color);
  if (afterWinPct === undefined || afterCp === undefined) {
    return false;
  }
  for (const parentEval of parentEvals) {
    const beforeWinPct = userWinPercent(parentEval, color);
    const beforeCp = userCentipawns(parentEval, color);
    if (beforeWinPct === undefined || beforeCp === undefined) continue;
    if (beforeWinPct < 10 || beforeWinPct > 99) continue;
    const winLoss = round1(beforeWinPct - afterWinPct);
    const cpLoss = Math.round(beforeCp - afterCp);
    if (
      winLoss >= OPENING_MULTIPV_UPGRADE_WIN_LOSS_GUARD ||
      (cpLoss >= OPENING_MULTIPV_UPGRADE_CP_LOSS_GUARD &&
        winLoss >= OPENING_MULTIPV_UPGRADE_CP_WIN_LOSS_FLOOR)
    ) {
      return true;
    }
  }
  return false;
}

const TACTICAL_BLIND_SPOT_MIN_WIN_GAP = 10.0;
const TACTICAL_BLIND_SPOT_MIN_CP_GAP = 110;
const TACTICAL_BLIND_SPOT_SECOND_MAX_CP = 300;
const ALREADY_PLAYS_SOUND_MOVE_SHARE = 0.7;

export function openingTriageDecisionKey(
  color: RepertoireColor,
  fenKey: string,
  moveUci = ""
): string {
  return `${color}|${fenKey}|${moveUci}`;
}

/**
 * Determine whether a Practical Blind Spot has a sharp critical best move (`"tactical"`)
 * or multiple sound alternatives / already-sound opening play where win rate drops later
 * (`"positional"`), and report whether the player already plays sound opening moves >= 70%
 * of the time at this node.
 */
function classifyBlindSpotKind(params: {
  beforeEval: RepertoireNodeEvalInput;
  beforeWinPct: number;
  bestUci?: string;
  color: RepertoireColor;
  evalByFen: ReadonlyMap<string, RepertoireNodeEvalInput>;
  minMistakeWinLoss: number;
  node: OpeningTreeNode;
  winningPositionCollapse: boolean;
}): { blindSpotKind: BlindSpotKind; alreadyPlaysBestMove: boolean } {
  const {
    beforeEval,
    beforeWinPct,
    bestUci,
    color,
    evalByFen,
    minMistakeWinLoss,
    node,
    winningPositionCollapse
  } = params;
  const pov = povForColor(color);
  const lineWinByUci = new Map<string, number>();
  for (const line of beforeEval.lines) {
    lineWinByUci.set(line.move, winPercent(line.score, pov));
  }
  let soundVisits = 0;
  for (const edge of node.moves) {
    if (bestUci && edge.uci === bestUci) {
      soundVisits += edge.count;
      continue;
    }
    const lineWin = lineWinByUci.get(edge.uci);
    if (lineWin !== undefined && beforeWinPct - lineWin < minMistakeWinLoss) {
      soundVisits += edge.count;
      continue;
    }
    const afterWin = userWinPercent(evalByFen.get(edge.toFenKey), color);
    if (afterWin !== undefined && beforeWinPct - afterWin < minMistakeWinLoss) {
      soundVisits += edge.count;
    }
  }
  const totalEdgeMoves = node.moves.reduce((sum, m) => sum + m.count, 0);
  const soundMoveShare = totalEdgeMoves > 0 ? soundVisits / totalEdgeMoves : 0;
  const alreadyPlaysBestMove = soundMoveShare >= ALREADY_PLAYS_SOUND_MOVE_SHARE;
  if (alreadyPlaysBestMove) {
    return { blindSpotKind: "positional", alreadyPlaysBestMove: true };
  }

  if (beforeEval.lines.length >= 2) {
    const first = beforeEval.lines[0]!;
    const second = beforeEval.lines[1]!;
    const firstWin = winPercent(first.score, pov);
    const secondWin = winPercent(second.score, pov);
    const firstCp = scoreToCentipawns(first.score, pov, 1500);
    const secondCp = scoreToCentipawns(second.score, pov, 1500);
    const hasUniqueTacticalMove =
      secondCp < TACTICAL_BLIND_SPOT_SECOND_MAX_CP &&
      (firstWin - secondWin >= TACTICAL_BLIND_SPOT_MIN_WIN_GAP ||
        firstCp - secondCp >= TACTICAL_BLIND_SPOT_MIN_CP_GAP);
    return {
      blindSpotKind: hasUniqueTacticalMove ? "tactical" : "positional",
      alreadyPlaysBestMove: false
    };
  }

  // Fallback when cached node only has MultiPV=1: check if collapsing from a winning
  // position or if an evaluated non-best move played by the user drops >= 10 win%.
  if (winningPositionCollapse) {
    return { blindSpotKind: "tactical", alreadyPlaysBestMove: false };
  }
  for (const edge of node.moves) {
    if (bestUci && edge.uci === bestUci) continue;
    const afterWin = userWinPercent(evalByFen.get(edge.toFenKey), color);
    if (afterWin !== undefined && beforeWinPct - afterWin >= TACTICAL_BLIND_SPOT_MIN_WIN_GAP) {
      return { blindSpotKind: "tactical", alreadyPlaysBestMove: false };
    }
  }
  return { blindSpotKind: "positional", alreadyPlaysBestMove: false };
}

/**
 * Partition Practical Blind Spots into Tactical (sharp critical move — shown first)
 * and Positional (multi-option middlegame feel — shown second).
 */
export function partitionBlindSpots(findings: readonly RepertoireFinding[]): {
  tactical: RepertoireFinding[];
  positional: RepertoireFinding[];
} {
  const tactical: RepertoireFinding[] = [];
  const positional: RepertoireFinding[] = [];
  for (const finding of findings) {
    if (finding.blindSpotKind === "tactical") {
      tactical.push(finding);
    } else {
      positional.push(finding);
    }
  }
  return { tactical, positional };
}

/**
 * One-sided normal-approximation z-score for chess score (win=1, draw=0.5, loss=0)
 * against the player's own color baseline. Uses Bernoulli upper-bound variance
 * `max(0.08, b * (1 - b)) / n` so draws make the test slightly conservative.
 */
function computeScoreZScore(
  wins: number,
  draws: number,
  count: number,
  baselineScorePct: number
): number {
  if (count <= 0) return 0;
  const p = (wins + 0.5 * draws) / count;
  const b = Math.max(0.05, Math.min(0.95, baselineScorePct / 100));
  const variance = Math.max(0.08, b * (1 - b));
  const se = Math.sqrt(variance / count);
  return round2((p - b) / se);
}

function uciToSanSafe(fullFen: string, uci: string | undefined): string | undefined {
  if (!uci || uci.length < 4) return undefined;
  try {
    const chess = new Chess(fullFen);
    const mv = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      ...(uci[4] ? { promotion: uci[4] } : {})
    });
    return mv ? mv.san : undefined;
  } catch {
    return undefined;
  }
}

function pvToSanSafe(fullFen: string, pv: readonly string[] | undefined, maxMoves = 5): string | undefined {
  if (!pv || pv.length === 0) return undefined;
  try {
    const chess = new Chess(fullFen);
    const out: string[] = [];
    for (const uci of pv.slice(0, maxMoves)) {
      if (uci.length < 4) break;
      const mv = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        ...(uci[4] ? { promotion: uci[4] } : {})
      });
      if (!mv) break;
      out.push(mv.san);
    }
    return out.length > 0 ? out.join(" ") : undefined;
  } catch {
    return undefined;
  }
}

function pieceAtSquare(fullFen: string, square: string): string | undefined {
  try {
    const chess = new Chess(fullFen);
    const piece = chess.get(square as Parameters<Chess["get"]>[0]);
    if (!piece) return undefined;
    return piece.type.toUpperCase();
  } catch {
    return undefined;
  }
}

function parseBoardPieceMap(fen: string): Map<string, string> {
  const placement = fen.split(" ")[0] ?? "";
  const ranks = placement.split("/");
  const map = new Map<string, string>();
  const files = "abcdefgh";
  for (let r = 0; r < ranks.length && r < 8; r++) {
    let fileIdx = 0;
    const rankNum = 8 - r;
    for (const ch of ranks[r] ?? "") {
      if (ch >= "1" && ch <= "8") {
        fileIdx += Number(ch);
      } else {
        const color = ch === ch.toUpperCase() ? "w" : "b";
        const piece = ch.toUpperCase();
        const sq = `${files[fileIdx]}${rankNum}`;
        map.set(sq, `${color}${piece}`);
        fileIdx++;
      }
    }
  }
  return map;
}

function computeBoardDiff(
  failingFen: string,
  siblingFen: string
): NegativeTransferBoardDiff {
  const failMap = parseBoardPieceMap(failingFen);
  const sibMap = parseBoardPieceMap(siblingFen);
  const allSquares = new Set<string>([...failMap.keys(), ...sibMap.keys()]);
  const addedPieces: string[] = [];
  const removedPieces: string[] = [];
  let squareDistance = 0;

  for (const sq of allSquares) {
    const f = failMap.get(sq);
    const s = sibMap.get(sq);
    if (f !== s) {
      squareDistance++;
      if (f) addedPieces.push(`${f}${sq}`);
      if (s) removedPieces.push(`${s}${sq}`);
    }
  }
  addedPieces.sort();
  removedPieces.sort();
  return { addedPieces, removedPieces, squareDistance };
}

function smoothedScorePercent(
  wins: number,
  draws: number,
  count: number,
  baselineScorePct: number,
  priorStrength: number
): number {
  const priorRate = baselineScorePct / 100;
  return round1((100 * (wins + 0.5 * draws + priorStrength * priorRate)) / (count + priorStrength));
}

function gameOverlapRatio(
  ancestorGames: readonly string[],
  descendantGames: readonly string[]
): number {
  if (descendantGames.length === 0 || ancestorGames.length === 0) return 0;
  const ancSet = new Set(ancestorGames);
  let shared = 0;
  for (const id of descendantGames) {
    if (ancSet.has(id)) shared++;
  }
  return shared / descendantGames.length;
}

/**
 * Identify user-turn positions the player no longer reaches at all in the recent window.
 * Distinct from "habit recovered" (where the player STILL reaches `fenKey` recently
 * and now chooses a better move).
 */
function computeAbandonedNodeKeys(tree: OpeningRepertoireTree): Set<string> {
  const abandoned = new Set<string>();
  if (tree.recentGames < 15) return abandoned;

  // Map child -> parent nodes so a rare opponent gambit (recentVisits === 0) branching off a
  // position the player STILL reaches recently (e.g. Caro-Kann 5. Ng5 h6 -> 6. Nxf7 Alien Gambit)
  // is NOT falsely treated as an opening the user abandoned.
  const parentsByChild = new Map<string, OpeningTreeNode[]>();
  for (const node of Object.values(tree.nodes)) {
    for (const edge of node.moves) {
      let list = parentsByChild.get(edge.toFenKey);
      if (!list) {
        list = [];
        parentsByChild.set(edge.toFenKey, list);
      }
      list.push(node);
    }
  }

  const minOlderVisits = tree.recentGames >= 25 ? 3 : 4;
  for (const node of Object.values(tree.nodes)) {
    if (!node.isUserTurn) continue;
    if (node.recentVisits === 0 && node.olderVisits >= minOlderVisits) {
      const parents = parentsByChild.get(node.fenKey) ?? [];
      const parentStillReachedRecently = parents.some((p) => p.minPly >= 1 && p.recentVisits >= 1);
      if (!parentStillReachedRecently) {
        abandoned.add(node.fenKey);
      }
    }
  }

  return abandoned;
}

/**
 * Determine whether a player has cured a historical mistake at a position they still reach.
 * Scales the required consecutive clean streak to the historical mistake share `p` so that
 * `(1 - p)^k <= 0.04` (prevents low-share mistakes from oscillating into "Resolved" by chance),
 * while still retiring cured habits inside the 180-day window as well as across windows.
 */
function isHabitResolved(
  node: OpeningTreeNode,
  edge: OpeningTreeMoveEdge,
  evalByFen: ReadonlyMap<string, RepertoireNodeEvalInput>,
  beforeEval: RepertoireNodeEvalInput,
  bestUci: string | undefined,
  beforeWinPct: number,
  beforeCp: number,
  minMistakeWinLoss: number,
  color: RepertoireColor
): { resolved: boolean; swappedToBlunder: boolean } {
  const historicalShare = Math.max(
    0.1,
    Math.min(
      0.95,
      node.olderVisits >= 3 ? edge.olderCount / node.olderVisits : edge.count / Math.max(1, node.visits)
    )
  );
  // Under unchanged mistake rate `p`, P(k consecutive clean visits) = (1 - p)^k <= 0.04.
  const requiredStreak = Math.min(
    18,
    Math.max(5, Math.ceil(Math.log(0.04) / Math.log(1 - historicalShare)))
  );

  let stoppedPlayingMistake = false;
  // 1. Chronological recovery streak at this exact FEN (works inside the 180-day window too!)
  if (edge.consecutiveCleanVisits >= requiredStreak) {
    stoppedPlayingMistake = true;
  } else if (
    // Or near-complete streak with <= 1 slip in the last 10 visits for a frequent habit (>= 40%)
    historicalShare >= 0.4 &&
    node.visits >= 8 &&
    edge.consecutiveCleanVisits >= Math.max(4, requiredStreak - 1) &&
    edge.last10Count <= 1
  ) {
    stoppedPlayingMistake = true;
  } else if (node.recentVisits >= Math.max(4, Math.min(requiredStreak, 8)) && edge.recentCount === 0) {
    // 2. Cross-window disappearance: >= requiredStreak (min 4) recent visits with 0 recent plays
    stoppedPlayingMistake = true;
  } else if (node.recentVisits >= 7 && edge.recentCount <= 1) {
    // 3. Sharp cross-window drop: <= 1 slip in >= 7 recent visits (<= 15%) from >= 35% historically
    const recentShare = edge.recentCount / node.recentVisits;
    if (recentShare <= 0.15 && historicalShare >= 0.35) {
      stoppedPlayingMistake = true;
    }
  }

  if (!stoppedPlayingMistake) {
    return { resolved: false, swappedToBlunder: false };
  }

  // Verify the dominant recent replacement move(s) aren't themselves an evaluated blunder.
  // Use last10Count (works inside the 180-day window too), falling back to recentCount.
  const otherEdges = node.moves.filter((m) => m.uci !== edge.uci);
  const totalLast10 = otherEdges.reduce((sum, m) => sum + m.last10Count, 0);
  const useLast10 = totalLast10 > 0;
  const counts = otherEdges.map((m) => ({
    edge: m,
    count: useLast10 ? m.last10Count : m.recentCount
  }));
  const totalRepl = counts.reduce((sum, item) => sum + item.count, 0);
  const maxRepl = counts.reduce((max, item) => Math.max(max, item.count), 0);
  const pov = povForColor(color);
  const parentLineByUci = new Map(beforeEval.lines.map((line) => [line.move, line]));
  if (totalRepl > 0 && maxRepl > 0) {
    for (const { edge: repl, count } of counts) {
      if (count <= 0) continue;
      const isDominant = count >= totalRepl * 0.5 || count === maxRepl;
      if (!isDominant) continue;
      // Never penalize a player who switched to the engine's #1 best move despite child-eval jitter.
      if (bestUci && repl.uci === bestUci) continue;
      const replAfterEval = evalByFen.get(repl.toFenKey);
      let replAfterWin = userWinPercent(replAfterEval, color);
      let replAfterCp = userCentipawns(replAfterEval, color);
      if (replAfterWin === undefined || replAfterCp === undefined) {
        const parentLine = parentLineByUci.get(repl.uci);
        if (parentLine) {
          replAfterWin = winPercent(parentLine.score, pov);
          replAfterCp = scoreToCentipawns(parentLine.score, pov, 1500);
        }
      }
      if (replAfterWin === undefined || replAfterCp === undefined) continue;
      const replWinLoss = round1(beforeWinPct - replAfterWin);
      const replCpLoss = Math.round(beforeCp - replAfterCp);
      if (replWinLoss >= minMistakeWinLoss || (replCpLoss >= 95 && replWinLoss >= 4.5)) {
        return { resolved: false, swappedToBlunder: true };
      }
    }
  }

  return { resolved: true, swappedToBlunder: false };
}

interface PunishmentEstimate {
  observedPunishRate?: number;
  maiaPunishProb?: number;
  effectivePunishProb?: number;
  knownObservedTotal: number;
  punishedCount: number;
}

function estimatePunishment(
  afterEdge: OpeningTreeMoveEdge,
  afterNode: OpeningTreeNode | undefined,
  afterEval: RepertoireNodeEvalInput,
  afterUserWinPct: number,
  winLoss: number,
  color: RepertoireColor,
  evalByFen: ReadonlyMap<string, RepertoireNodeEvalInput>,
  maiaByFen: ReadonlyMap<string, RepertoireNodeMaiaInput>
): PunishmentEstimate {
  // Proportional tolerance for observed edge replies: a reply counts as punishing if it
  // preserves >= 60% of the incoming move's refutation swing (clamped to [2.0, 3.5] win%).
  const punishTolerance = Math.min(3.5, Math.max(2.0, winLoss * 0.4));
  // Position-only tolerance for Maia punishment estimation so `maiaPunishProb` depends strictly
  // on the resulting position (never on which transposition parent / `winLoss` led here).
  const MAIA_PUNISH_TOLERANCE = 3.0;

  const punishingUcis = new Set<string>();
  const evaluatedNonPunishingUcis = new Set<string>();
  const maiaPunishingUcis = new Set<string>();
  const topRefute = afterEval.lines[0];
  if (topRefute) {
    punishingUcis.add(topRefute.move);
    maiaPunishingUcis.add(topRefute.move);
  }
  for (const line of afterEval.lines) {
    const lineUserWin = winPercent(line.score, povForColor(color));
    if (lineUserWin <= afterUserWinPct + punishTolerance) {
      punishingUcis.add(line.move);
    } else {
      evaluatedNonPunishingUcis.add(line.move);
    }
    if (lineUserWin <= afterUserWinPct + MAIA_PUNISH_TOLERANCE) {
      maiaPunishingUcis.add(line.move);
    }
  }

  // If MultiPV >= 3 and the weakest MultiPV line is already NOT punishing, then every move
  // outside MultiPV is mathematically weaker still and therefore guaranteed non-punishing.
  const lastLine = afterEval.lines[afterEval.lines.length - 1];
  const outsideMultiPvGuaranteedNonPunishing =
    afterEval.lines.length >= 3 &&
    lastLine !== undefined &&
    winPercent(lastLine.score, povForColor(color)) > afterUserWinPct + punishTolerance;

  // Step 1: Position-wide discovery of evaluated punishing vs non-punishing replies so
  // `maiaPunishProb` is strictly invariant to which transposition route reached `afterNode`.
  if (afterNode && afterNode.moves.length > 0) {
    for (const oppEdge of afterNode.moves) {
      const afterOppEval = evalByFen.get(oppEdge.toFenKey);
      const uw = userWinPercent(afterOppEval, color);
      if (uw === undefined) continue;
      if (!punishingUcis.has(oppEdge.uci) && !evaluatedNonPunishingUcis.has(oppEdge.uci)) {
        if (uw <= afterUserWinPct + punishTolerance) {
          punishingUcis.add(oppEdge.uci);
        } else {
          evaluatedNonPunishingUcis.add(oppEdge.uci);
        }
      }
      if (uw <= afterUserWinPct + MAIA_PUNISH_TOLERANCE) {
        maiaPunishingUcis.add(oppEdge.uci);
      }
    }
  }

  // Step 2: Edge-scoped observed reply counting using exact immediate replies after `afterEdge`
  // (immune to both transpositions AND same-game position revisits).
  let knownObservedTotal = 0;
  let punishedCount = 0;
  const countReply = (replyUci: string, count: number): void => {
    if (count <= 0) return;
    if (punishingUcis.has(replyUci)) {
      knownObservedTotal += count;
      punishedCount += count;
    } else if (evaluatedNonPunishingUcis.has(replyUci)) {
      knownObservedTotal += count;
    } else if (outsideMultiPvGuaranteedNonPunishing) {
      knownObservedTotal += count;
    }
    // Otherwise: reply's refutation status is genuinely unknown — do NOT dilute denominator.
  };

  if (afterEdge.immediateReplyCounts) {
    for (const [replyUci, count] of Object.entries(afterEdge.immediateReplyCounts)) {
      countReply(replyUci, count);
    }
  } else if (afterNode && afterNode.moves.length > 0) {
    // Fallback for synthetic unit-test trees that omit `immediateReplyCounts`.
    const edgeGameSet = new Set(afterEdge.gameIds);
    for (const oppEdge of afterNode.moves) {
      let edgeScopedCount = 0;
      for (const gid of oppEdge.gameIds) {
        if (edgeGameSet.has(gid)) {
          edgeScopedCount += 1;
        }
      }
      countReply(oppEdge.uci, edgeScopedCount);
    }
  }

  const observedPunishRate =
    knownObservedTotal > 0 ? round3(punishedCount / knownObservedTotal) : undefined;

  let maiaPunishProb: number | undefined;
  const maiaEntry = maiaByFen.get(afterEdge.toFenKey);
  if (maiaEntry) {
    let probSum = 0;
    for (const uci of maiaPunishingUcis) {
      const p = maiaEntry.moveProbabilities[uci];
      if (typeof p === "number" && p > 0) {
        probSum += p;
      }
    }
    maiaPunishProb = round3(Math.min(1, probSum));
  }

  let effectivePunishProb: number | undefined;
  if (observedPunishRate !== undefined && maiaPunishProb !== undefined) {
    effectivePunishProb = round3(
      (punishedCount + MAIA_PUNISH_PRIOR_GAMES * maiaPunishProb) /
        (knownObservedTotal + MAIA_PUNISH_PRIOR_GAMES)
    );
  } else if (maiaPunishProb !== undefined) {
    effectivePunishProb = maiaPunishProb;
  } else if (observedPunishRate !== undefined) {
    // Mild Bayesian smoothing when Maia2 is absent so small samples don't snap to 0 or 1.
    effectivePunishProb = round3(
      (punishedCount + UNINFORMATIVE_PUNISH_PRIOR_GAMES * UNINFORMATIVE_PUNISH_PRIOR_RATE) /
        (knownObservedTotal + UNINFORMATIVE_PUNISH_PRIOR_GAMES)
    );
  }

  return {
    ...(observedPunishRate !== undefined ? { observedPunishRate } : {}),
    ...(maiaPunishProb !== undefined ? { maiaPunishProb } : {}),
    ...(effectivePunishProb !== undefined ? { effectivePunishProb } : {}),
    knownObservedTotal,
    punishedCount
  };
}

interface NegativeTransferMoveCandidate {
  node: OpeningTreeNode;
  edge: OpeningTreeMoveEdge;
}

function buildNegativeTransferMoveIndex(
  tree: OpeningRepertoireTree
): ReadonlyMap<string, readonly NegativeTransferMoveCandidate[]> {
  const byUci = new Map<string, NegativeTransferMoveCandidate[]>();
  for (const candidate of Object.values(tree.nodes)) {
    if (!candidate.isUserTurn || candidate.visits < 3) continue;
    for (const edge of candidate.moves) {
      if (edge.count < 3) continue;
      let list = byUci.get(edge.uci);
      if (!list) {
        list = [];
        byUci.set(edge.uci, list);
      }
      list.push({ node: candidate, edge });
    }
  }
  return byUci;
}

function findNegativeTransferSibling(
  tree: OpeningRepertoireTree,
  findingNode: OpeningTreeNode,
  playedEdge: OpeningTreeMoveEdge,
  baselineScorePct: number,
  evalByFen: ReadonlyMap<string, RepertoireNodeEvalInput>,
  candidatesByUci: ReadonlyMap<string, readonly NegativeTransferMoveCandidate[]>
): NegativeTransferSibling | undefined {
  const candidates = candidatesByUci.get(playedEdge.uci);
  if (!candidates || candidates.length === 0) {
    return undefined;
  }
  let bestSibling: NegativeTransferSibling | undefined;
  let bestScore = -1;

  for (const { node: candidate, edge: matchingEdge } of candidates) {
    if (candidate.fenKey === findingNode.fenKey) continue;
    if (Math.abs(candidate.minPly - findingNode.minPly) > 4) continue;
    if (matchingEdge.scorePct < playedEdge.scorePct + 12) continue;
    if (matchingEdge.scorePct < baselineScorePct - 2) continue;

    const diff = computeBoardDiff(findingNode.fullFen, candidate.fullFen);
    if (diff.squareDistance === 0 || diff.squareDistance > MAX_NEGATIVE_TRANSFER_SQUARE_DISTANCE) {
      continue;
    }

    // Engine check when cached: reject if the shared move is ALSO objectively bad in the sibling!
    let engineVerified = false;
    let siblingEvalAfterCp: number | undefined;
    const siblingBeforeEval = evalByFen.get(candidate.fenKey);
    const siblingAfterEval = evalByFen.get(matchingEdge.toFenKey);
    if (siblingBeforeEval && siblingAfterEval) {
      const sibBeforeWin = userWinPercent(siblingBeforeEval, tree.color);
      const sibAfterWin = userWinPercent(siblingAfterEval, tree.color);
      const sibAfterCp = userCentipawns(siblingAfterEval, tree.color);
      if (sibBeforeWin !== undefined && sibAfterWin !== undefined && sibAfterCp !== undefined) {
        const sibWinLoss = sibBeforeWin - sibAfterWin;
        // Reject sibling if Stockfish says the move loses meaningful advantage (> 4.5 win%)
        // OR leaves the player materially worse (< -40cp).
        if (sibWinLoss > 4.5 || sibAfterCp < -40) {
          continue;
        }
        engineVerified = true;
        siblingEvalAfterCp = Math.round(sibAfterCp);
      }
    } else {
      // Without engine verification, require stronger empirical evidence
      if (matchingEdge.count < 5 || matchingEdge.scorePct < baselineScorePct + 4) {
        continue;
      }
    }

    const verifiedBonus = engineVerified ? 1.5 : 1.0;
    const rankScore =
      ((matchingEdge.scorePct - playedEdge.scorePct) *
        Math.log2(matchingEdge.count + 1) *
        verifiedBonus) /
      diff.squareDistance;
    if (rankScore > bestScore) {
      bestScore = rankScore;
      bestSibling = {
        fenKey: candidate.fenKey,
        fullFen: candidate.fullFen,
        canonicalLine: candidate.canonicalLine,
        sharedMoveSan: matchingEdge.san,
        sharedMoveUci: matchingEdge.uci,
        siblingVisits: candidate.visits,
        siblingMoveCount: matchingEdge.count,
        siblingScorePct: matchingEdge.scorePct,
        engineVerified,
        ...(siblingEvalAfterCp !== undefined ? { siblingEvalAfterCp } : {}),
        boardDiff: diff
      };
    }
  }

  return bestSibling;
}

/**
 * BFS reachability along the opening DAG from a starting fenKey (up to maxHops).
 */
function collectReachableFenKeys(
  tree: OpeningRepertoireTree,
  startFenKey: string,
  maxHops = 10
): Set<string> {
  const visited = new Set<string>();
  const queue: Array<{ key: string; depth: number }> = [{ key: startFenKey, depth: 0 }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.depth >= maxHops) continue;
    const node = tree.nodes[current.key];
    if (!node) continue;
    for (const edge of node.moves) {
      if (!visited.has(edge.toFenKey)) {
        visited.add(edge.toFenKey);
        queue.push({ key: edge.toFenKey, depth: current.depth + 1 });
      }
    }
  }
  return visited;
}

/**
 * Fold downstream symptoms ONLY when exact game-ID overlap confirms >= 70% of the
 * downstream mistake's games came directly from the upstream mistake AND the position
 * was already significantly worse before the downstream move.
 */
function foldRootCauseActiveLeaks(
  tree: OpeningRepertoireTree,
  leaks: RepertoireFinding[]
): RepertoireFinding[] {
  const byPlyAsc = [...leaks].sort(
    (a, b) => a.ply - b.ply || b.priorityScore - a.priorityScore
  );
  const kept: RepertoireFinding[] = [];
  const reachCache = new Map<string, Set<string>>();
  const foldedMap = new Map<string, string[]>();

  for (const candidate of byPlyAsc) {
    const candidateNode = tree.nodes[candidate.fenKey];
    const candidateEdge = candidateNode?.moves.find((m) => m.uci === candidate.playedUci);
    const candidateGames = candidateEdge?.gameIds ?? [];

    let parentOwner: RepertoireFinding | undefined;
    for (const parent of kept) {
      if (parent.ply >= candidate.ply) continue;
      if (parent.isAbandoned !== candidate.isAbandoned) continue;
      const parentNode = tree.nodes[parent.fenKey];
      const parentEdge = parentNode?.moves.find((m) => m.uci === parent.playedUci);
      if (!parentEdge) continue;

      let reachable = reachCache.get(parent.id);
      if (!reachable) {
        reachable = collectReachableFenKeys(tree, parentEdge.toFenKey, 10);
        reachCache.set(parent.id, reachable);
      }
      if (!reachable.has(candidate.fenKey)) continue;

      // Exact game-ID overlap check: >= 70% of candidate's games must flow through parentEdge
      const overlap = gameOverlapRatio(parentEdge.gameIds, candidateGames);
      if (overlap < 0.7) continue;

      // Position must already be materially damaged AND candidate must not be a much larger independent blunder
      const alreadyDegraded =
        candidate.evalBeforeUserCp !== undefined && candidate.evalBeforeUserCp <= -75;
      const notMuchLargerBlunder =
        (candidate.winPercentLoss ?? 0) <= Math.max(12, (parent.winPercentLoss ?? 10) * 1.15);
      if (alreadyDegraded && notMuchLargerBlunder) {
        parentOwner = parent;
        break;
      }
    }

    if (parentOwner) {
      const list = foldedMap.get(parentOwner.id) ?? [];
      list.push(
        candidate.playedSan ? `${candidate.canonicalLine} -> ${candidate.playedSan}` : candidate.canonicalLine
      );
      foldedMap.set(parentOwner.id, list);
    } else {
      kept.push(candidate);
    }
  }

  return kept
    .map((item) => {
      const children = foldedMap.get(item.id) ?? [];
      return {
        ...item,
        foldedChildCount: children.length,
        foldedChildLines: children
      };
    })
    .sort((a, b) => b.priorityScore - a.priorityScore || b.moveCount - a.moveCount);
}

/**
 * Deduplicate node-level findings (Blind Spots or Core Strengths) along ancestor-descendant
 * chains when two flagged nodes share >= 60% of the same games, keeping the highest-priority
 * representative (preferring deeper specific nodes on ties).
 */
function deduplicateLineFindings(
  tree: OpeningRepertoireTree,
  findings: RepertoireFinding[]
): RepertoireFinding[] {
  // Process explicitly dismissed findings first so they are never evicted and can collapse
  // forced-corridor same-game continuations (`shared / maxLen >= 0.6`), while never using
  // the broad-ancestor rule (`>= 0.75`) to hide distinct deeper active children.
  const sorted = [...findings].sort((a, b) => {
    const aDismissed = a.dismissedFromQuadrant !== undefined ? 1 : 0;
    const bDismissed = b.dismissedFromQuadrant !== undefined ? 1 : 0;
    if (aDismissed !== bDismissed) return bDismissed - aDismissed;
    return b.priorityScore - a.priorityScore || b.ply - a.ply || b.visits - a.visits;
  });
  const kept: RepertoireFinding[] = [];
  const reachCache = new Map<string, Set<string>>();

  const getReach = (fenKey: string): Set<string> => {
    let reach = reachCache.get(fenKey);
    if (!reach) {
      reach = collectReachableFenKeys(tree, fenKey, 6);
      reachCache.set(fenKey, reach);
    }
    return reach;
  };

  for (const candidate of sorted) {
    if (candidate.dismissedFromQuadrant !== undefined) {
      kept.push(candidate);
      continue;
    }
    const candGames = tree.nodes[candidate.fenKey]?.gameIds ?? [];
    const candReach = getReach(candidate.fenKey);
    const redundant = kept.some((existing) => {
      const existGames = tree.nodes[existing.fenKey]?.gameIds ?? [];
      const existReach = getReach(existing.fenKey);
      const isExistingAncestor = existReach.has(candidate.fenKey);
      const isCandidateAncestor = candReach.has(existing.fenKey);
      if (!isExistingAncestor && !isCandidateAncestor) return false;
      const maxLen = Math.max(existGames.length, candGames.length);
      if (maxLen === 0) return false;
      const existSet = new Set(existGames);
      let shared = 0;
      for (const id of candGames) {
        if (existSet.has(id)) shared++;
      }
      // Collapse when >= 60% of the LARGER node's games flow through the smaller node
      // (a forced corridor representing the same practical line — applies to both active
      // and dismissed findings so dismissing a forced line does not pop up ply by ply).
      if (shared / maxLen >= 0.6) {
        return true;
      }
      // Broad-ancestor suppression (>= 75% of child games) applies ONLY for active ancestors:
      // dismissing a broad ancestor must still allow distinct deeper child blind spots to surface.
      if (
        existing.dismissedFromQuadrant === undefined &&
        isExistingAncestor &&
        candGames.length > 0 &&
        shared / candGames.length >= 0.75 &&
        candidate.actualScorePct > existing.actualScorePct - 12
      ) {
        return true;
      }
      return false;
    });
    if (!redundant) {
      kept.push(candidate);
    }
  }
  return kept;
}

function buildHabitClusters(
  tree: OpeningRepertoireTree,
  findings: readonly RepertoireFinding[]
): RepertoireHabitCluster[] {
  const byKey = new Map<string, RepertoireFinding[]>();
  for (const f of findings) {
    if (!f.habitClusterKey || f.isAbandoned || f.isResolved) continue;
    if (f.quadrant !== "active_leak" && f.quadrant !== "working_trap") continue;
    const list = byKey.get(f.habitClusterKey) ?? [];
    list.push(f);
    byKey.set(f.habitClusterKey, list);
  }

  const clusters: RepertoireHabitCluster[] = [];
  for (const [clusterKey, members] of byKey.entries()) {
    const distinctFens = new Set(members.map((m) => m.fenKey));
    if (distinctFens.size < 2) continue;

    const totalOccurrences = members.reduce((sum, m) => sum + m.moveCount, 0);
    const weightedScorePct = round1(
      members.reduce((sum, m) => sum + m.actualScorePct * m.moveCount, 0) / totalOccurrences
    );
    const averageWinPercentLoss = round1(
      members.reduce((sum, m) => sum + (m.winPercentLoss ?? 0) * m.moveCount, 0) / totalOccurrences
    );
    const punishMembers = members.filter((m) => m.effectivePunishProb !== undefined);
    const averageEffectivePunishProb =
      punishMembers.length > 0
        ? round3(
            punishMembers.reduce((sum, m) => sum + (m.effectivePunishProb ?? 0) * m.moveCount, 0) /
              punishMembers.reduce((sum, m) => sum + m.moveCount, 0)
          )
        : undefined;

    const activeOccurrences = members
      .filter((m) => m.quadrant === "active_leak")
      .reduce((sum, m) => sum + m.moveCount, 0);
    const quadrant: "active_leak" | "working_trap" =
      activeOccurrences >= totalOccurrences * 0.5 ? "active_leak" : "working_trap";

    const sample = members[0]!;
    const [, movedPiece = "?", movePart = ""] = clusterKey.split(":");
    const [fromSquare = "?", toSquare = "?"] = movePart.split("->");
    const triggerCounts = new Map<string, number>();
    for (const m of members) {
      const trig = tree.nodes[m.fenKey]?.lastOpponentMoveSan;
      if (trig) {
        triggerCounts.set(trig, (triggerCounts.get(trig) ?? 0) + m.moveCount);
      }
    }
    let topTrigger: string | undefined;
    let topTriggerCount = 0;
    for (const [trig, cnt] of triggerCounts.entries()) {
      if (cnt > topTriggerCount) {
        topTrigger = trig;
        topTriggerCount = cnt;
      }
    }

    clusters.push({
      clusterKey,
      color: sample.color,
      quadrant,
      movedPiece,
      fromSquare,
      toSquare,
      ...(topTrigger && topTriggerCount >= totalOccurrences * 0.5
        ? { triggerMoveSan: topTrigger }
        : {}),
      totalOccurrences,
      distinctPositions: distinctFens.size,
      weightedScorePct,
      averageWinPercentLoss,
      ...(averageEffectivePunishProb !== undefined ? { averageEffectivePunishProb } : {}),
      memberFindingIds: members.map((m) => m.id),
      exampleLines: members
        .slice()
        .sort((a, b) => b.moveCount - a.moveCount)
        .slice(0, 4)
        .map((m) => (m.playedSan ? `${m.canonicalLine} -> ${m.playedSan}` : m.canonicalLine))
    });
  }

  return clusters.sort(
    (a, b) =>
      (a.quadrant === "active_leak" ? 0 : 1) - (b.quadrant === "active_leak" ? 0 : 1) ||
      b.totalOccurrences * b.averageWinPercentLoss - a.totalOccurrences * a.averageWinPercentLoss
  );
}

function buildExpectedOpponentReplies(
  tree: OpeningRepertoireTree,
  fullFen: string,
  recommendedUci: string,
  maiaByFen: ReadonlyMap<string, RepertoireNodeMaiaInput>
): ExpectedOpponentReply[] {
  try {
    const chess = new Chess(fullFen);
    const mv = chess.move({
      from: recommendedUci.slice(0, 2),
      to: recommendedUci.slice(2, 4),
      ...(recommendedUci[4] ? { promotion: recommendedUci[4] } : {})
    });
    if (!mv) return [];
    const nextFen = chess.fen();
    const nextFenKey = nextFen.split(" ").slice(0, 4).join(" ");
    const oppNode = tree.nodes[nextFenKey];
    const maiaEntry = maiaByFen.get(nextFenKey);

    const scores = new Map<
      string,
      { uci: string; san: string; obsProb: number; maiaProb: number; hasObs: boolean; hasMaia: boolean }
    >();

    if (oppNode && oppNode.visits > 0) {
      for (const edge of oppNode.moves.slice(0, 5)) {
        scores.set(edge.uci, {
          uci: edge.uci,
          san: edge.san,
          obsProb: edge.count / oppNode.visits,
          maiaProb: 0,
          hasObs: true,
          hasMaia: false
        });
      }
    }

    if (maiaEntry) {
      const sortedMaia = Object.entries(maiaEntry.moveProbabilities)
        .filter(([, p]) => p > 0.04)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5);
      for (const [uci, prob] of sortedMaia) {
        const existing = scores.get(uci);
        if (existing) {
          existing.maiaProb = prob;
          existing.hasMaia = true;
        } else {
          const san = uciToSanSafe(nextFen, uci);
          if (san) {
            scores.set(uci, {
              uci,
              san,
              obsProb: 0,
              maiaProb: prob,
              hasObs: false,
              hasMaia: true
            });
          }
        }
      }
    }

    const replies: ExpectedOpponentReply[] = [];
    for (const item of scores.values()) {
      let probability: number;
      let source: "maia" | "observed" | "blended";
      if (item.hasMaia && item.hasObs) {
        probability = round3(0.6 * item.maiaProb + 0.4 * item.obsProb);
        source = "blended";
      } else if (item.hasMaia) {
        probability = round3(item.maiaProb);
        source = "maia";
      } else {
        probability = round3(item.obsProb);
        source = "observed";
      }
      replies.push({ uci: item.uci, san: item.san, probability, source });
    }

    return replies.sort((a, b) => b.probability - a.probability).slice(0, 3);
  } catch {
    return [];
  }
}

function generateReinforcementActions(
  tree: OpeningRepertoireTree,
  activeLeaks: readonly RepertoireFinding[],
  practicalBlindSpots: readonly RepertoireFinding[],
  maiaByFen: ReadonlyMap<string, RepertoireNodeMaiaInput>,
  maxActions: number
): ReinforcementAction[] {
  const actions: ReinforcementAction[] = [];
  const seenKeys = new Set<string>();

  for (const leak of activeLeaks) {
    if (leak.isAbandoned || leak.isResolved) continue;
    if (!leak.playedUci || !leak.playedSan || !leak.bestUci || !leak.bestSan) continue;
    const dedupeKey = `duel:${leak.fenKey}:${leak.playedUci}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    actions.push({
      id: `reinf:${leak.color}:duel:${leak.fenKey}:${leak.playedUci}`,
      kind: "contrastive_arrow_duel",
      color: leak.color,
      fenKey: leak.fenKey,
      fullFen: leak.fullFen,
      canonicalLine: leak.canonicalLine,
      ...(leak.openingName ? { openingName: leak.openingName } : {}),
      priorityScore: leak.priorityScore,
      sourceFindingId: leak.id,
      sourceQuadrant: "active_leak",
      habitualMoveUci: leak.playedUci,
      habitualMoveSan: leak.playedSan,
      recommendedMoveUci: leak.bestUci,
      recommendedMoveSan: leak.bestSan,
      ...(leak.negativeTransferSibling?.engineVerified
        ? {
            contrastiveSiblingFen: leak.negativeTransferSibling.fullFen,
            contrastiveSiblingLine: leak.negativeTransferSibling.canonicalLine
          }
        : {})
    });
  }

  for (const spot of practicalBlindSpots) {
    if (spot.isAbandoned || spot.isResolved) continue;
    if (!spot.alreadyPlaysBestMove && spot.responseEntropy >= 1.0 && spot.bestUci && spot.bestSan) {
      const dedupeKey = `drill:${spot.fenKey}`;
      if (!seenKeys.has(dedupeKey)) {
        seenKeys.add(dedupeKey);
        const expectedOpponentReplies = buildExpectedOpponentReplies(
          tree,
          spot.fullFen,
          spot.bestUci,
          maiaByFen
        );
        actions.push({
          id: `reinf:${spot.color}:drill:${spot.fenKey}`,
          kind: "short_line_drill",
          color: spot.color,
          fenKey: spot.fenKey,
          fullFen: spot.fullFen,
          canonicalLine: spot.canonicalLine,
          ...(spot.openingName ? { openingName: spot.openingName } : {}),
          priorityScore: round1(spot.priorityScore * 0.95),
          sourceFindingId: spot.id,
          sourceQuadrant: "practical_blind_spot",
          recommendedMoveUci: spot.bestUci,
          recommendedMoveSan: spot.bestSan,
          expectedOpponentReplies
        });
      }
    }

    if (spot.scoreDeficitPct >= 6.0 && spot.ply >= 2) {
      const sparKey = `spar:${spot.fenKey}`;
      if (!seenKeys.has(sparKey)) {
        seenKeys.add(sparKey);
        actions.push({
          id: `reinf:${spot.color}:spar:${spot.fenKey}`,
          kind: "maia_sparring",
          color: spot.color,
          fenKey: spot.fenKey,
          fullFen: spot.fullFen,
          canonicalLine: spot.canonicalLine,
          ...(spot.openingName ? { openingName: spot.openingName } : {}),
          priorityScore: round1(spot.priorityScore * 0.9),
          sourceFindingId: spot.id,
          sourceQuadrant: "practical_blind_spot",
          seedFen: spot.fullFen,
          targetPlies: 20,
          ...(spot.bestUci ? { recommendedMoveUci: spot.bestUci } : {}),
          ...(spot.bestSan ? { recommendedMoveSan: spot.bestSan } : {})
        });
      }
    }
  }

  return actions
    .sort((a, b) => b.priorityScore - a.priorityScore || a.id.localeCompare(b.id))
    .slice(0, maxActions);
}

export function analyzeColorRepertoire(
  tree: OpeningRepertoireTree,
  evalByFen: ReadonlyMap<string, RepertoireNodeEvalInput>,
  maiaByFen: ReadonlyMap<string, RepertoireNodeMaiaInput>,
  options: RepertoireAnalysisOptions = {},
  triageDecisions?: readonly OpeningTriageDecision[]
): ColorRepertoireAnalysis {
  const minGames = options.minGamesForAnalysis ?? DEFAULT_MIN_GAMES_FOR_ANALYSIS;
  const priorStrength = options.scorePriorStrength ?? DEFAULT_SCORE_PRIOR_STRENGTH;
  const minMistakeWinLoss = options.minMistakeWinPercentLoss ?? DEFAULT_MIN_MISTAKE_WIN_LOSS;
  const maxPerQuadrant = options.maxFindingsPerQuadrant ?? DEFAULT_MAX_FINDINGS_PER_QUADRANT;
  const maxReinforcement = options.maxReinforcementActions ?? DEFAULT_MAX_REINFORCEMENT_ACTIONS;
  const activePunishThreshold = options.activePunishThreshold ?? DEFAULT_ACTIVE_PUNISH_THRESHOLD;
  const workingTrapMaxPunishProb =
    options.workingTrapMaxPunishProb ?? DEFAULT_WORKING_TRAP_MAX_PUNISH_PROB;
  const maxEvalTargets = options.maxEvalTargetsPerColor ?? DEFAULT_MAX_EVAL_TARGETS_PER_COLOR;

  const mainLines = summarizeRepertoireMainLines(tree);
  const drift = detectRepertoireDrift(tree);
  const evalSelection = selectRepertoireEvalTargetsWithMeta(tree, maxEvalTargets);
  const evalTargets = evalSelection.targets;
  const totalEvalCandidates = evalSelection.totalCandidates;

  if (tree.totalGames < minGames) {
    return {
      color: tree.color,
      totalGames: tree.totalGames,
      recentGames: tree.recentGames,
      baselineScorePct: tree.baselineScorePct,
      weightedBaselineScorePct: tree.weightedBaselineScorePct,
      mainLines,
      drift,
      activeLeaks: [],
      practicalBlindSpots: [],
      workingTraps: [],
      coreStrengths: [],
      resolvedHabits: [],
      dismissedFindings: [],
      habitClusters: [],
      reinforcementActions: [],
      evalTargets,
      totalEvalCandidates
    };
  }

  const triageStatusByKey = new Map<string, OpeningTriageStatus>();
  if (triageDecisions && triageDecisions.length > 0) {
    const latestByKey = new Map<string, OpeningTriageDecision>();
    for (const d of triageDecisions) {
      if (d.color !== tree.color) continue;
      const key = openingTriageDecisionKey(d.color, d.fenKey, d.moveUci);
      const prev = latestByKey.get(key);
      if (!prev || d.updatedAt > prev.updatedAt || (d.updatedAt === prev.updatedAt && d.status > prev.status)) {
        latestByKey.set(key, d);
      }
    }
    for (const [key, d] of latestByKey.entries()) {
      if (d.status === "keep_weapon" || d.status === "dismissed") {
        triageStatusByKey.set(key, d.status);
      }
    }
  }

  const abandonedKeys = computeAbandonedNodeKeys(tree);
  const negativeTransferMoveIndex = buildNegativeTransferMoveIndex(tree);
  const baseline = tree.baselineScorePct;

  const rawActiveLeaks: RepertoireFinding[] = [];
  const rawWorkingTraps: RepertoireFinding[] = [];
  const rawResolvedHabits: RepertoireFinding[] = [];
  const rawPracticalBlindSpots: RepertoireFinding[] = [];
  const rawCoreStrengths: RepertoireFinding[] = [];
  const rawDismissedFindings: RepertoireFinding[] = [];
  const suppressedGameIdsByFen = new Map<string, Set<string>>();
  const recordSuppressedEdgeGames = (fenKey: string, gameIds: readonly string[]) => {
    let set = suppressedGameIdsByFen.get(fenKey);
    if (!set) {
      set = new Set<string>();
      suppressedGameIdsByFen.set(fenKey, set);
    }
    for (const gid of gameIds) {
      set.add(gid);
    }
  };

  for (const node of Object.values(tree.nodes)) {
    if (!node.isUserTurn) continue;
    if (node.visits < 2 || node.minPly < 1 || node.minPly > 24) continue;

    const isAbandoned = abandonedKeys.has(node.fenKey);
    const beforeEval = evalByFen.get(node.fenKey);
    const beforeWinPct = userWinPercent(beforeEval, tree.color);
    const beforeCp = userCentipawns(beforeEval, tree.color);
    const bestLine = bestEngineLine(beforeEval);
    const bestUci = bestLine?.move;
    const bestPvUci = bestLine?.pv && bestLine.pv.length > 0 ? [...bestLine.pv] : undefined;
    // Lazily convert UCI -> SAN only for nodes that actually emit a finding (~5-15 nodes)
    // instead of constructing 2x Chess(fen) instances for every evaluated node in the tree.
    let cachedBestSan: string | undefined | null = null;
    let cachedBestPvSan: string | undefined | null = null;
    const resolveBestSan = (): string | undefined => {
      if (cachedBestSan === null) {
        cachedBestSan = uciToSanSafe(node.fullFen, bestUci);
      }
      return cachedBestSan;
    };
    const resolveBestPvSan = (): string | undefined => {
      if (cachedBestPvSan === null) {
        cachedBestPvSan = pvToSanSafe(node.fullFen, bestLine?.pv, 5);
      }
      return cachedBestPvSan;
    };

    // 1. Evaluate recurring user moves for Active Leak vs Working Trap vs Resolved Habit
    // Allow minPly >= 1 so Black's 1st-move mistakes (e.g. 1. d4 e5?!) are covered too.
    if (
      beforeEval &&
      beforeWinPct !== undefined &&
      beforeCp !== undefined &&
      bestUci &&
      node.minPly >= 1 &&
      beforeWinPct >= 12 &&
      beforeWinPct <= 98
    ) {
      for (const edge of node.moves) {
        if (edge.count < 2) continue;
        if (edge.uci === bestUci) continue;

        const afterEval = evalByFen.get(edge.toFenKey);
        if (!afterEval) continue;
        const afterWinPct = userWinPercent(afterEval, tree.color);
        const afterCp = userCentipawns(afterEval, tree.color);
        if (afterWinPct === undefined || afterCp === undefined) continue;

        const winLoss = round1(beforeWinPct - afterWinPct);
        const cpLoss = Math.round(beforeCp - afterCp);
        if (winLoss < minMistakeWinLoss && !(cpLoss >= 95 && winLoss >= 4.5)) {
          continue;
        }

        const afterNode = tree.nodes[edge.toFenKey];
        const punish = estimatePunishment(
          edge,
          afterNode,
          afterEval,
          afterWinPct,
          winLoss,
          tree.color,
          evalByFen,
          maiaByFen
        );

        const effectivePunish = punish.effectivePunishProb;

        // Reliability floor: require count >= 3 unless it is a clear recent blunder (>= 14 win% loss)
        // with POSITIVE evidence that opponents reliably punish it (missing punishment evidence must
        // NOT clear this threshold).
        if (edge.count < 3) {
          const isSeriousRecentBlunder =
            winLoss >= 14.0 &&
            (effectivePunish ?? 0) >= Math.max(0.4, activePunishThreshold) &&
            (tree.recentGames === 0 || edge.recentCount >= 1);
          if (!isSeriousRecentBlunder) continue;
        }

        const smoothed = smoothedScorePercent(
          edge.wins,
          edge.draws,
          edge.count,
          baseline,
          priorStrength
        );
        const scoreDeficitPct = round1(baseline - smoothed);
        const significanceZ = computeScoreZScore(edge.wins, edge.draws, edge.count, baseline);

        const refuteLine = bestEngineLine(afterEval);
        const refutationSan = uciToSanSafe(edge.toFullFen, refuteLine?.move);
        const refutationPvUci =
          refuteLine?.pv && refuteLine.pv.length > 0
            ? [...refuteLine.pv]
            : refuteLine?.move
              ? [refuteLine.move]
              : undefined;
        const refutationPvSan = pvToSanSafe(edge.toFullFen, refuteLine?.pv, 5);

        const movedPiece = pieceAtSquare(node.fullFen, edge.uci.slice(0, 2));
        const habitClusterKey = movedPiece
          ? `${tree.color}:${movedPiece}:${edge.uci.slice(0, 2)}->${edge.uci.slice(2, 4)}`
          : undefined;

        const historicalSharePct =
          node.olderVisits > 0
            ? round1((100 * edge.olderCount) / node.olderVisits)
            : round1((100 * edge.count) / node.visits);
        const recentSharePct =
          node.recentVisits > 0 ? round1((100 * edge.recentCount) / node.recentVisits) : 0;

        // Check longitudinal habit recovery FIRST: if the player still reaches this exact
        // position recently and has stopped playing this mistake, retire it (unless they
        // swapped into another evaluated blunder).
        const habitStatus = isAbandoned
          ? { resolved: false, swappedToBlunder: false }
          : isHabitResolved(
              node,
              edge,
              evalByFen,
              beforeEval,
              bestUci,
              beforeWinPct,
              beforeCp,
              minMistakeWinLoss,
              tree.color
            );
        if (habitStatus.swappedToBlunder) {
          continue;
        }
        const resolved = habitStatus.resolved;

        // Pure exponential recency weight with NO 0.4 floor, plus dormancy penalty when 0 recent plays
        const isDormant = tree.recentGames >= 10 && edge.recentCount === 0;
        const dormancyMultiplier = isAbandoned ? 0.05 : isDormant ? 0.2 : 1.0;
        const effectiveWeight = round3(edge.weightedCount * dormancyMultiplier);

        const bestSan = resolveBestSan();
        const bestPvSan = resolveBestPvSan();
        const baseFindingFields = {
          color: tree.color,
          fenKey: node.fenKey,
          fullFen: node.fullFen,
          canonicalLine: node.canonicalLine,
          ply: node.minPly,
          ...(node.topOpeningName ? { openingName: node.topOpeningName } : {}),
          playedSan: edge.san,
          playedUci: edge.uci,
          ...(bestSan ? { bestSan } : {}),
          bestUci,
          ...(bestPvSan ? { bestPvSan } : {}),
          ...(bestPvUci ? { bestPvUci } : {}),
          ...(refutationSan ? { refutationSan } : {}),
          ...(refutationPvSan ? { refutationPvSan } : {}),
          ...(refutationPvUci ? { refutationPvUci } : {}),
          visits: node.visits,
          moveCount: edge.count,
          recentVisits: node.recentVisits,
          recentMoveCount: edge.recentCount,
          edgeWins: edge.wins,
          edgeDraws: edge.draws,
          edgeLosses: edge.losses,
          historicalSharePct,
          recentSharePct,
          effectiveWeight,
          actualScorePct: edge.scorePct,
          smoothedScorePct: smoothed,
          baselineScorePct: baseline,
          scoreDeficitPct,
          significanceZ,
          evalBeforeUserCp: Math.round(beforeCp),
          evalAfterUserCp: Math.round(afterCp),
          winPercentLoss: winLoss,
          ...(punish.observedPunishRate !== undefined
            ? { observedPunishRate: punish.observedPunishRate }
            : {}),
          ...(punish.knownObservedTotal > 0
            ? {
                observedPunishedCount: punish.punishedCount,
                observedEvaluatedReplyCount: punish.knownObservedTotal
              }
            : {}),
          ...(punish.maiaPunishProb !== undefined ? { maiaPunishProb: punish.maiaPunishProb } : {}),
          ...(effectivePunish !== undefined ? { effectivePunishProb: effectivePunish } : {}),
          responseEntropy: node.responseEntropy,
          topMoveShare: node.topMoveShare,
          isAbandoned,
          isResolved: resolved,
          evalVerified: true,
          foldedChildCount: 0,
          foldedChildLines: [] as readonly string[],
          ...(habitClusterKey ? { habitClusterKey } : {}),
          sampleGameIds: edge.sampleGameIds
        };

        if (resolved) {
          rawResolvedHabits.push({
            ...baseFindingFields,
            id: `${tree.color}:resolved:${node.fenKey}:${edge.uci}`,
            quadrant: "resolved_habit",
            priorityScore: round1(edge.count * winLoss * 0.25)
          });
          continue;
        }

        const edgeTriage = triageStatusByKey.get(
          openingTriageDecisionKey(tree.color, node.fenKey, edge.uci)
        );

        const isWinningPractically = edge.scorePct >= baseline - 2.0;
        const isRarelyPunished =
          effectivePunish !== undefined ? effectivePunish <= workingTrapMaxPunishProb : false;
        const isClearlyPunished =
          effectivePunish !== undefined ? effectivePunish >= activePunishThreshold : false;

        // Every automatic Watchlist rule requires real punishment evidence (`effectivePunish !== undefined`).
        const isNaturalWorkingTrap =
          effectivePunish !== undefined &&
          edge.count >= 5 &&
          isWinningPractically &&
          !isClearlyPunished &&
          (isRarelyPunished || (edge.scorePct >= baseline + 3.0 && effectivePunish <= 0.32));
        // Sustained practical weapon / deliberate gambit: consistently outscores baseline over >= 12 games
        // (one-sided p <= 0.10, z >= 1.28) even when opponents regularly find the first reply.
        const isSustainedPracticalWeapon =
          effectivePunish !== undefined &&
          edge.count >= 12 &&
          edge.scorePct >= baseline + 5.0 &&
          significanceZ >= 1.28;
        // Moderately punished winning line (< 0.60 punish, >= 8 games, meaningfully above baseline).
        const isModeratelyPunishedWeapon =
          effectivePunish !== undefined &&
          edge.count >= 8 &&
          edge.scorePct >= baseline + 3.0 &&
          significanceZ >= 0.75 &&
          effectivePunish < 0.6;

        const isWorkingTrap =
          isNaturalWorkingTrap || isSustainedPracticalWeapon || isModeratelyPunishedWeapon;

        const isHurtingOrPunished =
          edge.scorePct < baseline - 2.0 ||
          isClearlyPunished ||
          (effectivePunish === undefined && scoreDeficitPct > 0);
        const isDormantSideline =
          tree.recentGames >= 25 && edge.recentCount === 0 && edge.weightedCount < 1.5;
        const wouldHaveBeenActiveLeak =
          !isWorkingTrap && isHurtingOrPunished && !isDormantSideline;

        // Explicit player override: Keep as Weapon removes the move from Active Leaks BEFORE
        // root-cause folding so downstream mistakes inside a kept gambit still surface. Only
        // record node leak-coverage when the move would have been an Active Leak so keeping a
        // non-leak never suppresses an unrelated Blind Spot at the same FEN.
        if (edgeTriage === "keep_weapon") {
          if (wouldHaveBeenActiveLeak) {
            recordSuppressedEdgeGames(node.fenKey, edge.gameIds);
          }
          rawWorkingTraps.push({
            ...baseFindingFields,
            id: `${tree.color}:trap:${node.fenKey}:${edge.uci}`,
            quadrant: "working_trap",
            weaponKind: "practical_weapon",
            keptAsWeapon: true,
            priorityScore: round1(effectiveWeight * winLoss * 0.5)
          });
          continue;
        }

        if (isWorkingTrap) {
          const weaponKind: OpeningWeaponKind = isNaturalWorkingTrap
            ? "working_trap"
            : "practical_weapon";
          const priorityScore = round1(effectiveWeight * winLoss * 0.5);
          const trapFinding: RepertoireFinding = {
            ...baseFindingFields,
            id: `${tree.color}:trap:${node.fenKey}:${edge.uci}`,
            quadrant: "working_trap",
            weaponKind,
            priorityScore
          };
          if (edgeTriage === "dismissed") {
            // Do NOT record suppressed leak coverage for a dismissed natural Watchlist trap:
            // live Watchlist traps never suppress a Blind Spot at the same FEN.
            rawDismissedFindings.push({
              ...trapFinding,
              dismissedFromQuadrant: "working_trap"
            });
          } else {
            rawWorkingTraps.push(trapFinding);
          }
        } else {
          // Only flag as an Active Leak if the move is ACTUALLY hurting in results OR reliably
          // punished at this rating band (never nag on low-sample moves winning >= baseline that
          // opponents rarely punish). Also suppress dormant old sidelines with 0 recent plays.
          if (!isHurtingOrPunished || isDormantSideline) {
            continue;
          }
          // Active Leak: hurting in actual games and/or reliably punished at this rating band
          const negativeTransferSibling = findNegativeTransferSibling(
            tree,
            node,
            edge,
            baseline,
            evalByFen,
            negativeTransferMoveIndex
          );
          const deficitBoost = 1 + Math.max(0, scoreDeficitPct) / 10;
          const punishBoost = 0.5 + (effectivePunish ?? 0.5);
          const transferBoost = negativeTransferSibling?.engineVerified ? 1.15 : 1.0;
          const priorityScore = round1(
            effectiveWeight * winLoss * deficitBoost * punishBoost * transferBoost
          );

          recordSuppressedEdgeGames(node.fenKey, edge.gameIds);

          rawActiveLeaks.push({
            ...baseFindingFields,
            id: `${tree.color}:leak:${node.fenKey}:${edge.uci}`,
            quadrant: "active_leak",
            priorityScore,
            ...(negativeTransferSibling ? { negativeTransferSibling } : {})
          });
        }
      }
    }

    // 2. Practical Blind Spots — requires Stockfish verification (no unanalyzed coin-flip noise!),
    //    covering:
    //    (a) recurring blind spots (>= 7 visits up to move 10, eval >= -80cp),
    //    (b) sharp opening-trap collapses (>= 4 visits up to move 11, eval >= -45cp, score <= 25%),
    //    (c) objectively winning gambit/trap refutation collapses (e.g. Alien Gambit at +1.0..+3.0+,
    //        >= 3 visits where actual win rate craters far below Stockfish expected win%).
    const hasRecentActivity = tree.recentGames < 15 || node.recentVisits >= 1;
    if (
      !isAbandoned &&
      beforeEval !== undefined &&
      beforeCp !== undefined &&
      beforeWinPct !== undefined &&
      beforeCp >= -80 &&
      node.visits >= 3 &&
      node.minPly >= 1 &&
      node.minPly <= 22
    ) {
      const leakCoverage = (suppressedGameIdsByFen.get(node.fenKey)?.size ?? 0) / node.visits;
      if (leakCoverage < 0.7) {
        const smoothed = smoothedScorePercent(
          node.wins,
          node.draws,
          node.visits,
          baseline,
          priorStrength
        );
        const scoreDeficitPct = round1(baseline - smoothed);
        const z = computeScoreZScore(node.wins, node.draws, node.visits, baseline);
        const expectedEvalWinPct = Math.min(85, beforeWinPct);
        const evalZ =
          beforeCp >= 100
            ? computeScoreZScore(node.wins, node.draws, node.visits, expectedEvalWinPct)
            : 0;

        const eligibleForStandardBlindSpot =
          hasRecentActivity && node.visits >= 7 && node.minPly <= 20;
        const statisticallySignificantDrop =
          eligibleForStandardBlindSpot &&
          z <= -SIGNIFICANCE_Z_THRESHOLD &&
          scoreDeficitPct >= 6.0 &&
          node.scorePct <= baseline - 12.0;
        const unpreparedCollapse =
          eligibleForStandardBlindSpot &&
          node.responseEntropy >= 1.4 &&
          node.topMoveShare <= 0.5 &&
          z <= -1.4 &&
          node.scorePct <= baseline - 10.0;
        const sharpOpeningTrapCollapse =
          node.visits >= 4 &&
          beforeCp >= -45 &&
          node.scorePct <= Math.min(25.0, baseline - 22.0) &&
          z <= -1.25;
        const winningPositionCollapse =
          node.visits >= 3 &&
          beforeCp >= 100 &&
          node.scorePct <= Math.min(35.0, baseline - 15.0) &&
          beforeWinPct - node.scorePct >= 35.0 &&
          evalZ <= -2.0;

        if (
          statisticallySignificantDrop ||
          unpreparedCollapse ||
          sharpOpeningTrapCollapse ||
          winningPositionCollapse
        ) {
          const effectiveWeight = round3(Math.max(node.weightedVisits, winningPositionCollapse ? node.visits * 0.5 : 0));
          const winningEvalBonus = beforeCp >= 180 ? 1.8 : beforeCp >= 80 ? 1.35 : 1.0;
          const entropyBonus = 1 + Math.max(0, node.responseEntropy - 0.8) * 0.35;
          const effectiveZ = Math.max(
            Math.abs(z),
            winningPositionCollapse ? Math.abs(evalZ) * 0.75 : 0
          );
          const priorityScore = round1(
            effectiveZ *
              Math.max(4, scoreDeficitPct) *
              Math.log2(effectiveWeight + 1) *
              entropyBonus *
              winningEvalBonus
          );
          // Prefer actual losing games (up to 4) plus up to 1 contrasting win so the player
          // inspects representative losses even when recent wins sit at the head of `moves[0]`.
          const sampleGameIds: string[] = [];
          const seenSampleIds = new Set<string>();
          const pushSample = (id: string, limit = 5) => {
            if (sampleGameIds.length >= limit || seenSampleIds.has(id)) return;
            seenSampleIds.add(id);
            sampleGameIds.push(id);
          };
          const lossLimit = (node.winSampleGameIds?.length ?? 0) > 0 ? 4 : 5;
          for (const gid of node.lossSampleGameIds ?? []) {
            pushSample(gid, lossLimit);
          }
          for (const gid of node.winSampleGameIds ?? []) {
            pushSample(gid, Math.min(5, sampleGameIds.length + 1));
            break;
          }
          if (sampleGameIds.length < 5) {
            const edgesByScore = [...node.moves].sort(
              (a, b) => a.scorePct - b.scorePct || b.losses - a.losses || b.count - a.count
            );
            for (const e of edgesByScore) {
              for (const gid of e.sampleGameIds) {
                pushSample(gid, 5);
              }
            }
          }
          const bestSan = resolveBestSan();
          const bestPvSan = resolveBestPvSan();
          const { blindSpotKind, alreadyPlaysBestMove } = classifyBlindSpotKind({
            beforeEval,
            beforeWinPct,
            ...(bestUci ? { bestUci } : {}),
            color: tree.color,
            evalByFen,
            minMistakeWinLoss,
            node,
            winningPositionCollapse
          });

          const blindSpotFinding: RepertoireFinding = {
            id: `${tree.color}:blindspot:${node.fenKey}`,
            quadrant: "practical_blind_spot",
            blindSpotKind,
            ...(alreadyPlaysBestMove ? { alreadyPlaysBestMove: true } : {}),
            color: tree.color,
            fenKey: node.fenKey,
            fullFen: node.fullFen,
            canonicalLine: node.canonicalLine,
            ply: node.minPly,
            ...(node.topOpeningName ? { openingName: node.topOpeningName } : {}),
            ...(bestSan ? { bestSan } : {}),
            ...(bestUci ? { bestUci } : {}),
            ...(bestPvSan ? { bestPvSan } : {}),
            ...(bestPvUci ? { bestPvUci } : {}),
            visits: node.visits,
            moveCount: node.visits,
            recentVisits: node.recentVisits,
            recentMoveCount: node.recentVisits,
            edgeWins: node.wins,
            edgeDraws: node.draws,
            edgeLosses: node.losses,
            effectiveWeight,
            actualScorePct: node.scorePct,
            smoothedScorePct: smoothed,
            baselineScorePct: baseline,
            scoreDeficitPct,
            significanceZ: z,
            evalBeforeUserCp: Math.round(beforeCp),
            responseEntropy: node.responseEntropy,
            topMoveShare: node.topMoveShare,
            isAbandoned: false,
            isResolved: false,
            evalVerified: true,
            priorityScore,
            foldedChildCount: 0,
            foldedChildLines: [],
            sampleGameIds
          };
          const nodeTriage = triageStatusByKey.get(
            openingTriageDecisionKey(tree.color, node.fenKey, "")
          );
          if (nodeTriage === "dismissed") {
            // Keep tagged inside `rawPracticalBlindSpots` through `deduplicateLineFindings` so
            // forced same-game continuations collapse into the dismissed line, while broad
            // ancestors still allow distinct deeper children to surface.
            rawPracticalBlindSpots.push({
              ...blindSpotFinding,
              dismissedFromQuadrant: "practical_blind_spot"
            });
          } else {
            rawPracticalBlindSpots.push(blindSpotFinding);
          }
        }
      }
    }

    // 3. Core Strengths — requires >= 10 visits, consistent choice, recent activity,
    //    and one-sided statistical significance (z >= 1.65) to eliminate coin-flip noise.
    if (
      !isAbandoned &&
      hasRecentActivity &&
      node.visits >= 10 &&
      node.minPly >= 2 &&
      node.minPly <= 10
    ) {
      const smoothed = smoothedScorePercent(
        node.wins,
        node.draws,
        node.visits,
        baseline,
        priorStrength
      );
      const z = computeScoreZScore(node.wins, node.draws, node.visits, baseline);
      if (
        z >= SIGNIFICANCE_Z_THRESHOLD &&
        node.scorePct >= baseline + 8.0 &&
        smoothed >= baseline + 4.0 &&
        node.topMoveShare >= 0.65
      ) {
        const topEdge = node.moves[0];
        const effectiveWeight = round3(node.weightedVisits);
        const excess = round1(smoothed - baseline);
        rawCoreStrengths.push({
          id: `${tree.color}:strength:${node.fenKey}`,
          quadrant: "core_strength",
          color: tree.color,
          fenKey: node.fenKey,
          fullFen: node.fullFen,
          canonicalLine: node.canonicalLine,
          ply: node.minPly,
          ...(node.topOpeningName ? { openingName: node.topOpeningName } : {}),
          ...(topEdge ? { playedSan: topEdge.san, playedUci: topEdge.uci } : {}),
          visits: node.visits,
          moveCount: topEdge?.count ?? node.visits,
          recentVisits: node.recentVisits,
          recentMoveCount: topEdge?.recentCount ?? node.recentVisits,
          edgeWins: node.wins,
          edgeDraws: node.draws,
          edgeLosses: node.losses,
          effectiveWeight,
          actualScorePct: node.scorePct,
          smoothedScorePct: smoothed,
          baselineScorePct: baseline,
          scoreDeficitPct: round1(baseline - smoothed),
          significanceZ: z,
          ...(beforeCp !== undefined ? { evalBeforeUserCp: Math.round(beforeCp) } : {}),
          responseEntropy: node.responseEntropy,
          topMoveShare: node.topMoveShare,
          isAbandoned: false,
          isResolved: false,
          evalVerified: beforeCp !== undefined,
          priorityScore: round1(z * excess * Math.log2(effectiveWeight + 1)),
          foldedChildCount: 0,
          foldedChildLines: [],
          sampleGameIds: topEdge?.sampleGameIds ?? []
        });
      }
    }
  }

  // Fold downstream symptom leaks into their upstream root-cause mistakes (exact game-ID overlap),
  // THEN filter out dismissed root leaks so dismissing a root leak never unfolds its folded children.
  const foldedAllLeaks = foldRootCauseActiveLeaks(
    tree,
    rawActiveLeaks.filter((l) => !l.isAbandoned)
  );
  const foldedActiveLeaks: RepertoireFinding[] = [];
  for (const leak of foldedAllLeaks) {
    const leakTriage = triageStatusByKey.get(
      openingTriageDecisionKey(tree.color, leak.fenKey, leak.playedUci ?? "")
    );
    if (leakTriage === "dismissed") {
      rawDismissedFindings.push({
        ...leak,
        dismissedFromQuadrant: "active_leak"
      });
    } else {
      foldedActiveLeaks.push(leak);
    }
  }

  // Build cross-FEN habit clusters across all non-abandoned, non-resolved, non-dismissed findings
  const habitClusters = buildHabitClusters(tree, [...foldedActiveLeaks, ...rawWorkingTraps]);

  // Deduplicate ancestor-descendant chains in Practical Blind Spots and Core Strengths,
  // then partition dismissed blind spots out to `rawDismissedFindings`.
  const dedupedAllBlindSpots = deduplicateLineFindings(tree, rawPracticalBlindSpots);
  const dedupedBlindSpots: RepertoireFinding[] = [];
  for (const spot of dedupedAllBlindSpots) {
    if (spot.dismissedFromQuadrant !== undefined) {
      rawDismissedFindings.push(spot);
    } else {
      dedupedBlindSpots.push(spot);
    }
  }
  const dedupedStrengths = deduplicateLineFindings(tree, rawCoreStrengths);

  const activeLeaks = foldedActiveLeaks.slice(0, maxPerQuadrant);
  // Always retain every player-explicit `keptAsWeapon` entry independently of the Watchlist cap
  // so a newly kept move can never vanish with no Restore control on a full Watchlist.
  const nonAbandonedTraps = rawWorkingTraps
    .filter((t) => !t.isAbandoned)
    .sort((a, b) => b.moveCount - a.moveCount || b.priorityScore - a.priorityScore);
  const keptWeapons = nonAbandonedTraps.filter((t) => t.keptAsWeapon);
  const autoTraps = nonAbandonedTraps.filter((t) => !t.keptAsWeapon);
  const workingTraps = [
    ...keptWeapons,
    ...autoTraps.slice(0, Math.max(0, maxPerQuadrant - keptWeapons.length))
  ];

  // Fairly balance Tactical vs Positional Blind Spots under `maxPerQuadrant` so a flood of
  // Tactical items never starves Positional spots (reserving >= 1 slot when cap >= 2 and both exist).
  const tacticalSpots = dedupedBlindSpots
    .filter((b) => b.blindSpotKind === "tactical")
    .sort((a, b) => b.priorityScore - a.priorityScore || b.visits - a.visits);
  const positionalSpots = dedupedBlindSpots
    .filter((b) => b.blindSpotKind !== "tactical")
    .sort((a, b) => b.priorityScore - a.priorityScore || b.visits - a.visits);
  const positionalReserve =
    maxPerQuadrant <= 1
      ? 0
      : Math.min(positionalSpots.length, Math.max(1, Math.floor(maxPerQuadrant / 3)));
  const tacticalCap = Math.min(tacticalSpots.length, Math.max(0, maxPerQuadrant - positionalReserve));
  const positionalCap = Math.min(positionalSpots.length, Math.max(0, maxPerQuadrant - tacticalCap));
  const practicalBlindSpots = [
    ...tacticalSpots.slice(0, tacticalCap),
    ...positionalSpots.slice(0, positionalCap)
  ];

  const coreStrengths = dedupedStrengths
    .sort((a, b) => b.priorityScore - a.priorityScore || b.visits - a.visits)
    .slice(0, maxPerQuadrant);
  const resolvedHabits = rawResolvedHabits
    .sort((a, b) => b.moveCount - a.moveCount || b.recentVisits - a.recentVisits)
    .slice(0, maxPerQuadrant);
  // Keep dismissedFindings uncapped so the Hub's Dismissed (N) section stays stable & complete.
  const dismissedFindings = rawDismissedFindings.sort(
    (a, b) => b.priorityScore - a.priorityScore || b.moveCount - a.moveCount
  );

  const reinforcementActions = generateReinforcementActions(
    tree,
    activeLeaks,
    practicalBlindSpots,
    maiaByFen,
    maxReinforcement
  );

  return {
    color: tree.color,
    totalGames: tree.totalGames,
    recentGames: tree.recentGames,
    baselineScorePct: tree.baselineScorePct,
    weightedBaselineScorePct: tree.weightedBaselineScorePct,
    mainLines,
    drift,
    activeLeaks,
    practicalBlindSpots,
    workingTraps,
    coreStrengths,
    resolvedHabits,
    dismissedFindings,
    habitClusters,
    reinforcementActions,
    evalTargets,
    totalEvalCandidates
  };
}

export interface AnalyzeOpeningRepertoireInput {
  games: readonly RepertoireGameInput[];
  nodeEvals?: readonly RepertoireNodeEvalInput[];
  nodeMaiaPolicies?: readonly RepertoireNodeMaiaInput[];
  options?: RepertoireAnalysisOptions;
  /** Optional player Keep/Dismiss decisions (kept outside `options` so toggling never busts tree caches). */
  triageDecisions?: readonly OpeningTriageDecision[];
}

/**
 * End-to-end pure-TS repertoire analysis for both White and Black.
 * Returns both the analysis AND the built trees so callers never build trees twice.
 */
export function analyzeOpeningRepertoire(
  input: AnalyzeOpeningRepertoireInput
): OpeningRepertoireAnalysisResult {
  const options = input.options ?? {};
  let referenceTimestampMs = options.referenceTimestampMs ?? 0;
  if (options.referenceTimestampMs === undefined) {
    for (const g of input.games) {
      if (g.playedAtMs > referenceTimestampMs) {
        referenceTimestampMs = g.playedAtMs;
      }
    }
  }
  const resolvedOptions: RepertoireAnalysisOptions = {
    ...options,
    referenceTimestampMs
  };

  const evalByFen = new Map<string, RepertoireNodeEvalInput>();
  for (const e of input.nodeEvals ?? []) {
    evalByFen.set(e.fenKey, e);
  }
  const maiaByFen = new Map<string, RepertoireNodeMaiaInput>();
  for (const m of input.nodeMaiaPolicies ?? []) {
    maiaByFen.set(m.fenKey, m);
  }

  const whiteTree = buildOpeningRepertoireTree(input.games, "w", resolvedOptions);
  const blackTree = buildOpeningRepertoireTree(input.games, "b", resolvedOptions);

  return {
    white: analyzeColorRepertoire(whiteTree, evalByFen, maiaByFen, resolvedOptions, input.triageDecisions),
    black: analyzeColorRepertoire(blackTree, evalByFen, maiaByFen, resolvedOptions, input.triageDecisions),
    trees: {
      white: whiteTree,
      black: blackTree
    },
    totalGames: input.games.length,
    referenceTimestampMs
  };
}

/**
 * Utility helper to create a White-POV AnalysisScore from centipawns,
 * useful in tests and adapter layers.
 */
export function createRepertoireCpScore(
  whiteCentipawns: number,
  sideToMove: RepertoireColor
): AnalysisScore {
  return {
    kind: "cp",
    whiteCentipawns,
    sideToMoveCentipawns: sideToMove === "w" ? whiteCentipawns : -whiteCentipawns
  };
}
