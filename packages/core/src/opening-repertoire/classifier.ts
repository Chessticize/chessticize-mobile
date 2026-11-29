/**
 * Practical 2x2 opening repertoire classifier, DAG root-cause folder,
 * cross-FEN habit clusterer, negative-transfer sibling diff detector,
 * and reinforcement action generator (Issue #807).
 *
 * Pure TypeScript — zero React/UI or cloud/LLM dependencies.
 */

import { Chess } from "chess.js";
import type { AnalysisScore } from "../engine-analysis.ts";
import { scoreToCentipawns, winPercent, type ScorePov } from "../game-review/win-chances.ts";
import {
  buildOpeningRepertoireTree,
  detectRepertoireDrift,
  selectRepertoireEvalTargets,
  summarizeRepertoireMainLines
} from "./tree.ts";
import type {
  ColorRepertoireAnalysis,
  ExpectedOpponentReply,
  NegativeTransferBoardDiff,
  NegativeTransferSibling,
  OpeningRepertoireAnalysisResult,
  OpeningRepertoireTree,
  OpeningTreeMoveEdge,
  OpeningTreeNode,
  ReinforcementAction,
  RepertoireAnalysisOptions,
  RepertoireColor,
  RepertoireDriftItem,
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
export const DEFAULT_MAX_FINDINGS_PER_QUADRANT = 10;
export const DEFAULT_MAX_REINFORCEMENT_ACTIONS = 8;
export const DEFAULT_ACTIVE_PUNISH_THRESHOLD = 0.35;
export const DEFAULT_WORKING_TRAP_MAX_PUNISH_PROB = 0.25;
export const DEFAULT_MAX_EVAL_TARGETS_PER_COLOR = 200;

const PUNISH_WIN_TOLERANCE_PCT = 5.0;
const MAIA_PUNISH_PRIOR_GAMES = 4;
const MAX_NEGATIVE_TRANSFER_SQUARE_DISTANCE = 4;

function round1(value: number): number {
  return Math.round(value * 10) / 10;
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

/**
 * Parse the piece placement section of a FEN into a square -> pieceCode map
 * (e.g., "f6" -> "bN", "c6" -> "bP").
 */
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

function computeAbandonedNodeKeys(
  tree: OpeningRepertoireTree,
  drift: readonly RepertoireDriftItem[]
): Set<string> {
  const abandoned = new Set<string>();
  if (tree.recentGames < 15) return abandoned;

  // Mark drift-abandoned branches explicitly
  for (const item of drift) {
    const node = tree.nodes[item.fenKey];
    if (!node) continue;
    for (const edge of node.moves) {
      if (edge.recentCount === 0 && edge.olderCount >= 5) {
        abandoned.add(edge.toFenKey);
      }
    }
  }

  // Also mark any node with substantial historical visits but zero recent visits
  // when the player has a strong recent sample size.
  for (const node of Object.values(tree.nodes)) {
    if (node.recentVisits === 0 && node.olderVisits >= 4 && tree.recentGames >= 20) {
      abandoned.add(node.fenKey);
    }
  }

  return abandoned;
}

interface PunishmentEstimate {
  observedPunishRate?: number;
  maiaPunishProb?: number;
  effectivePunishProb?: number;
  observedTotal: number;
  punishedCount: number;
}

function estimatePunishment(
  afterEdge: OpeningTreeMoveEdge,
  afterNode: OpeningTreeNode | undefined,
  afterEval: RepertoireNodeEvalInput,
  afterUserWinPct: number,
  color: RepertoireColor,
  evalByFen: ReadonlyMap<string, RepertoireNodeEvalInput>,
  maiaByFen: ReadonlyMap<string, RepertoireNodeMaiaInput>
): PunishmentEstimate {
  const punishingUcis = new Set<string>();
  const topRefute = afterEval.lines[0];
  if (topRefute) {
    punishingUcis.add(topRefute.move);
  }
  // Any MultiPV line that keeps user's win% within tolerance of the best refutation is also a punishment.
  for (const line of afterEval.lines) {
    const lineUserWin = winPercent(line.score, povForColor(color));
    if (lineUserWin <= afterUserWinPct + PUNISH_WIN_TOLERANCE_PCT) {
      punishingUcis.add(line.move);
    }
  }

  let observedTotal = 0;
  let punishedCount = 0;
  if (afterNode && afterNode.moves.length > 0) {
    for (const oppEdge of afterNode.moves) {
      observedTotal += oppEdge.count;
      let isPunishing = punishingUcis.has(oppEdge.uci);
      if (!isPunishing) {
        const afterOppEval = evalByFen.get(oppEdge.toFenKey);
        const uw = userWinPercent(afterOppEval, color);
        if (uw !== undefined && uw <= afterUserWinPct + PUNISH_WIN_TOLERANCE_PCT) {
          isPunishing = true;
          punishingUcis.add(oppEdge.uci);
        }
      }
      if (isPunishing) {
        punishedCount += oppEdge.count;
      }
    }
  }

  const observedPunishRate = observedTotal > 0 ? round3(punishedCount / observedTotal) : undefined;

  let maiaPunishProb: number | undefined;
  const maiaEntry = maiaByFen.get(afterEdge.toFenKey);
  if (maiaEntry) {
    let probSum = 0;
    for (const uci of punishingUcis) {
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
        (observedTotal + MAIA_PUNISH_PRIOR_GAMES)
    );
  } else if (maiaPunishProb !== undefined) {
    effectivePunishProb = maiaPunishProb;
  } else if (observedPunishRate !== undefined) {
    effectivePunishProb = observedPunishRate;
  }

  return {
    ...(observedPunishRate !== undefined ? { observedPunishRate } : {}),
    ...(maiaPunishProb !== undefined ? { maiaPunishProb } : {}),
    ...(effectivePunishProb !== undefined ? { effectivePunishProb } : {}),
    observedTotal,
    punishedCount
  };
}

function findNegativeTransferSibling(
  tree: OpeningRepertoireTree,
  findingNode: OpeningTreeNode,
  playedEdge: OpeningTreeMoveEdge,
  baselineScorePct: number
): NegativeTransferSibling | undefined {
  let bestSibling: NegativeTransferSibling | undefined;
  let bestScore = -1;

  for (const candidate of Object.values(tree.nodes)) {
    if (!candidate.isUserTurn) continue;
    if (candidate.fenKey === findingNode.fenKey) continue;
    if (candidate.visits < 3) continue;
    if (Math.abs(candidate.minPly - findingNode.minPly) > 4) continue;

    const matchingEdge = candidate.moves.find((m) => m.uci === playedEdge.uci);
    if (!matchingEdge || matchingEdge.count < 3) continue;
    // Sibling must genuinely perform much better than the failing position
    if (matchingEdge.scorePct < playedEdge.scorePct + 12) continue;
    if (matchingEdge.scorePct < baselineScorePct - 2) continue;

    const diff = computeBoardDiff(findingNode.fullFen, candidate.fullFen);
    if (diff.squareDistance === 0 || diff.squareDistance > MAX_NEGATIVE_TRANSFER_SQUARE_DISTANCE) {
      continue;
    }

    const rankScore =
      (matchingEdge.scorePct - playedEdge.scorePct) *
      Math.log2(matchingEdge.count + 1) /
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
 * Fold downstream symptoms whose game traffic flows primarily through an
 * upstream active leak so users see the earliest decision root cause.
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

      // Traffic flows predominantly from parent's mistake AND position is already degraded
      const trafficCovered = candidate.visits <= parent.moveCount * 1.15;
      const alreadyDegraded =
        candidate.evalBeforeUserCp !== undefined && candidate.evalBeforeUserCp <= -25;
      if (trafficCovered && alreadyDegraded) {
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

function buildHabitClusters(
  tree: OpeningRepertoireTree,
  findings: readonly RepertoireFinding[]
): RepertoireHabitCluster[] {
  const byKey = new Map<string, RepertoireFinding[]>();
  for (const f of findings) {
    if (!f.habitClusterKey || f.isAbandoned) continue;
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
    if (leak.isAbandoned) continue;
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
      ...(leak.negativeTransferSibling
        ? {
            contrastiveSiblingFen: leak.negativeTransferSibling.fullFen,
            contrastiveSiblingLine: leak.negativeTransferSibling.canonicalLine
          }
        : {})
    });
  }

  for (const spot of practicalBlindSpots) {
    if (spot.isAbandoned) continue;
    if (spot.responseEntropy >= 1.0 && spot.bestUci && spot.bestSan) {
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
  options: RepertoireAnalysisOptions = {}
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
  const evalTargets = selectRepertoireEvalTargets(tree, maxEvalTargets);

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
      habitClusters: [],
      reinforcementActions: [],
      evalTargets
    };
  }

  const abandonedKeys = computeAbandonedNodeKeys(tree, drift);
  const baseline = tree.baselineScorePct;

  const rawActiveLeaks: RepertoireFinding[] = [];
  const rawWorkingTraps: RepertoireFinding[] = [];
  const rawPracticalBlindSpots: RepertoireFinding[] = [];
  const rawCoreStrengths: RepertoireFinding[] = [];
  const activeLeakCoverageByFen = new Map<string, number>();

  for (const node of Object.values(tree.nodes)) {
    if (!node.isUserTurn) continue;
    if (node.visits < 2 || node.minPly < 1 || node.minPly > 24) continue;

    const isAbandoned = abandonedKeys.has(node.fenKey);
    const beforeEval = evalByFen.get(node.fenKey);
    const beforeWinPct = userWinPercent(beforeEval, tree.color);
    const beforeCp = userCentipawns(beforeEval, tree.color);
    const bestLine = bestEngineLine(beforeEval);
    const bestUci = bestLine?.move;
    const bestSan = uciToSanSafe(node.fullFen, bestUci);
    const bestPvSan = pvToSanSafe(node.fullFen, bestLine?.pv, 5);

    // 1. Evaluate recurring user moves for Active Leak vs Working Trap
    if (
      beforeEval &&
      beforeWinPct !== undefined &&
      beforeCp !== undefined &&
      bestUci &&
      node.minPly >= 2 &&
      beforeWinPct >= 12 &&
      beforeWinPct <= 92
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

        const smoothed = smoothedScorePercent(
          edge.wins,
          edge.draws,
          edge.count,
          baseline,
          priorStrength
        );
        const scoreDeficitPct = round1(baseline - smoothed);

        const afterNode = tree.nodes[edge.toFenKey];
        const punish = estimatePunishment(
          edge,
          afterNode,
          afterEval,
          afterWinPct,
          tree.color,
          evalByFen,
          maiaByFen
        );

        const refuteLine = bestEngineLine(afterEval);
        const refutationSan = uciToSanSafe(edge.toFullFen, refuteLine?.move);
        const refutationPvSan = pvToSanSafe(edge.toFullFen, refuteLine?.pv, 5);

        const movedPiece = pieceAtSquare(node.fullFen, edge.uci.slice(0, 2));
        const habitClusterKey = movedPiece
          ? `${tree.color}:${movedPiece}:${edge.uci.slice(0, 2)}->${edge.uci.slice(2, 4)}`
          : undefined;

        const effectivePunish = punish.effectivePunishProb;
        const isWinningPractically = edge.scorePct >= baseline - 3.0;
        const hasProvenPracticalEdge =
          edge.count >= 6 && edge.scorePct >= baseline + 3.0;
        const isRarelyPunished =
          effectivePunish !== undefined ? effectivePunish <= workingTrapMaxPunishProb : false;
        const isClearlyPunished =
          effectivePunish !== undefined ? effectivePunish >= activePunishThreshold : false;

        // Core 2x2 distinction:
        // Do NOT nag on empirically winning moves that either outperform the player's
        // baseline over a meaningful sample or are rarely punished at the player's rating.
        const isWorkingTrap =
          hasProvenPracticalEdge ||
          (isWinningPractically &&
            (isRarelyPunished || (!isClearlyPunished && scoreDeficitPct <= 0)));

        const recencyFactor = isAbandoned ? 0.15 : 0.4 + 0.6 * (edge.weightedCount / edge.count);
        const effectiveWeight = round3(edge.count * recencyFactor);

        if (isWorkingTrap) {
          const priorityScore = round1(effectiveWeight * winLoss * 0.5);
          rawWorkingTraps.push({
            id: `${tree.color}:trap:${node.fenKey}:${edge.uci}`,
            quadrant: "working_trap",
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
            ...(refutationSan ? { refutationSan } : {}),
            ...(refutationPvSan ? { refutationPvSan } : {}),
            visits: node.visits,
            moveCount: edge.count,
            recentVisits: node.recentVisits,
            recentMoveCount: edge.recentCount,
            effectiveWeight,
            actualScorePct: edge.scorePct,
            smoothedScorePct: smoothed,
            baselineScorePct: baseline,
            scoreDeficitPct,
            evalBeforeUserCp: beforeCp,
            evalAfterUserCp: afterCp,
            winPercentLoss: winLoss,
            ...(punish.observedPunishRate !== undefined
              ? { observedPunishRate: punish.observedPunishRate }
              : {}),
            ...(punish.maiaPunishProb !== undefined ? { maiaPunishProb: punish.maiaPunishProb } : {}),
            ...(effectivePunish !== undefined ? { effectivePunishProb: effectivePunish } : {}),
            responseEntropy: node.responseEntropy,
            topMoveShare: node.topMoveShare,
            isAbandoned,
            priorityScore,
            foldedChildCount: 0,
            foldedChildLines: [],
            ...(habitClusterKey ? { habitClusterKey } : {}),
            sampleGameIds: edge.sampleGameIds
          });
        } else {
          // Active Leak: hurting in actual games and/or reliably punished at this rating band
          const negativeTransferSibling = findNegativeTransferSibling(tree, node, edge, baseline);
          const deficitBoost = 1 + Math.max(0, scoreDeficitPct) / 10;
          const punishBoost = 0.5 + (effectivePunish ?? 0.5);
          const transferBoost = negativeTransferSibling ? 1.15 : 1.0;
          const priorityScore = round1(
            effectiveWeight * winLoss * deficitBoost * punishBoost * transferBoost
          );

          activeLeakCoverageByFen.set(
            node.fenKey,
            (activeLeakCoverageByFen.get(node.fenKey) ?? 0) + edge.count
          );

          rawActiveLeaks.push({
            id: `${tree.color}:leak:${node.fenKey}:${edge.uci}`,
            quadrant: "active_leak",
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
            ...(refutationSan ? { refutationSan } : {}),
            ...(refutationPvSan ? { refutationPvSan } : {}),
            visits: node.visits,
            moveCount: edge.count,
            recentVisits: node.recentVisits,
            recentMoveCount: edge.recentCount,
            effectiveWeight,
            actualScorePct: edge.scorePct,
            smoothedScorePct: smoothed,
            baselineScorePct: baseline,
            scoreDeficitPct,
            evalBeforeUserCp: beforeCp,
            evalAfterUserCp: afterCp,
            winPercentLoss: winLoss,
            ...(punish.observedPunishRate !== undefined
              ? { observedPunishRate: punish.observedPunishRate }
              : {}),
            ...(punish.maiaPunishProb !== undefined ? { maiaPunishProb: punish.maiaPunishProb } : {}),
            ...(effectivePunish !== undefined ? { effectivePunishProb: effectivePunish } : {}),
            responseEntropy: node.responseEntropy,
            topMoveShare: node.topMoveShare,
            isAbandoned,
            priorityScore,
            foldedChildCount: 0,
            foldedChildLines: [],
            ...(habitClusterKey ? { habitClusterKey } : {}),
            ...(negativeTransferSibling ? { negativeTransferSibling } : {}),
            sampleGameIds: edge.sampleGameIds
          });
        }
      }
    }

    // 2. Practical Blind Spots (objectively fine/winning position where player bleeds or improvises)
    if (!isAbandoned && node.visits >= 5 && node.minPly >= 1 && node.minPly <= 16) {
      const leakCoverage = (activeLeakCoverageByFen.get(node.fenKey) ?? 0) / node.visits;
      const objectivelyPlayable = beforeCp === undefined || beforeCp >= -50;
      if (leakCoverage < 0.7 && objectivelyPlayable) {
        const smoothed = smoothedScorePercent(
          node.wins,
          node.draws,
          node.visits,
          baseline,
          priorStrength
        );
        const scoreDeficitPct = round1(baseline - smoothed);
        const severeScoreDrop =
          scoreDeficitPct >= 5.5 && node.scorePct <= baseline - 10.0;
        const unpreparedHighEntropy =
          node.visits >= 6 &&
          node.responseEntropy >= 1.2 &&
          node.topMoveShare <= 0.58 &&
          node.scorePct <= baseline - 3.0;
        const zeroPrepCollapse =
          node.visits >= 5 &&
          node.responseEntropy >= 1.5 &&
          node.scorePct <= 25.0;

        if (severeScoreDrop || unpreparedHighEntropy || zeroPrepCollapse) {
          const recencyFactor = 0.4 + 0.6 * (node.weightedVisits / node.visits);
          const effectiveWeight = round3(node.visits * recencyFactor);
          const winningEvalBonus = beforeCp !== undefined && beforeCp >= 80 ? 1.35 : 1.0;
          const entropyBonus = 1 + Math.max(0, node.responseEntropy - 0.8) * 0.45;
          const priorityScore = round1(
            Math.sqrt(effectiveWeight) *
              Math.max(4, scoreDeficitPct) *
              entropyBonus *
              winningEvalBonus
          );
          const sampleGameIds = node.moves[0]?.sampleGameIds ?? [];

          rawPracticalBlindSpots.push({
            id: `${tree.color}:blindspot:${node.fenKey}`,
            quadrant: "practical_blind_spot",
            color: tree.color,
            fenKey: node.fenKey,
            fullFen: node.fullFen,
            canonicalLine: node.canonicalLine,
            ply: node.minPly,
            ...(node.topOpeningName ? { openingName: node.topOpeningName } : {}),
            ...(bestSan ? { bestSan } : {}),
            ...(bestUci ? { bestUci } : {}),
            ...(bestPvSan ? { bestPvSan } : {}),
            visits: node.visits,
            moveCount: node.visits,
            recentVisits: node.recentVisits,
            recentMoveCount: node.recentVisits,
            effectiveWeight,
            actualScorePct: node.scorePct,
            smoothedScorePct: smoothed,
            baselineScorePct: baseline,
            scoreDeficitPct,
            ...(beforeCp !== undefined ? { evalBeforeUserCp: beforeCp } : {}),
            responseEntropy: node.responseEntropy,
            topMoveShare: node.topMoveShare,
            isAbandoned: false,
            priorityScore,
            foldedChildCount: 0,
            foldedChildLines: [],
            sampleGameIds
          });
        }
      }
    }

    // 3. Core Strengths
    if (!isAbandoned && node.visits >= 8 && node.minPly >= 2 && node.minPly <= 10) {
      const smoothed = smoothedScorePercent(
        node.wins,
        node.draws,
        node.visits,
        baseline,
        priorStrength
      );
      if (node.scorePct >= baseline + 5.0 && smoothed >= baseline + 3.0 && node.topMoveShare >= 0.65) {
        const topEdge = node.moves[0];
        const recencyFactor = 0.4 + 0.6 * (node.weightedVisits / node.visits);
        const effectiveWeight = round3(node.visits * recencyFactor);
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
          effectiveWeight,
          actualScorePct: node.scorePct,
          smoothedScorePct: smoothed,
          baselineScorePct: baseline,
          scoreDeficitPct: round1(baseline - smoothed),
          ...(beforeCp !== undefined ? { evalBeforeUserCp: beforeCp } : {}),
          responseEntropy: node.responseEntropy,
          topMoveShare: node.topMoveShare,
          isAbandoned: false,
          priorityScore: round1(Math.sqrt(effectiveWeight) * excess),
          foldedChildCount: 0,
          foldedChildLines: [],
          sampleGameIds: topEdge?.sampleGameIds ?? []
        });
      }
    }
  }

  // Fold downstream symptom leaks into their upstream root-cause mistakes
  const foldedActiveLeaks = foldRootCauseActiveLeaks(
    tree,
    rawActiveLeaks.filter((l) => !l.isAbandoned)
  );

  // Build cross-FEN habit clusters across all non-abandoned engine-mistake findings
  const habitClusters = buildHabitClusters(tree, [...foldedActiveLeaks, ...rawWorkingTraps]);

  // Fold redundant forced-move chains in Practical Blind Spots:
  // when an upstream node has a single forced move (topMoveShare >= 0.9) and a deeper
  // blind spot already captures >= 55% of its traffic, prefer the more specific decision node.
  const dedupedBlindSpots = rawPracticalBlindSpots.filter((spot) => {
    if (spot.topMoveShare < 0.9) return true;
    const node = tree.nodes[spot.fenKey];
    const forcedEdge = node?.moves[0];
    if (!forcedEdge) return true;
    const reachable = collectReachableFenKeys(tree, forcedEdge.toFenKey, 4);
    const supersededBySpecific = rawPracticalBlindSpots.some(
      (other) =>
        other.id !== spot.id &&
        other.ply > spot.ply &&
        reachable.has(other.fenKey) &&
        other.visits >= spot.visits * 0.55
    );
    return !supersededBySpecific;
  });

  const activeLeaks = foldedActiveLeaks.slice(0, maxPerQuadrant);
  const workingTraps = rawWorkingTraps
    .filter((t) => !t.isAbandoned)
    .sort((a, b) => b.moveCount - a.moveCount || b.priorityScore - a.priorityScore)
    .slice(0, maxPerQuadrant);
  const practicalBlindSpots = dedupedBlindSpots
    .sort((a, b) => b.priorityScore - a.priorityScore || b.visits - a.visits)
    .slice(0, maxPerQuadrant);
  const coreStrengths = rawCoreStrengths
    .sort((a, b) => b.priorityScore - a.priorityScore || b.visits - a.visits)
    .slice(0, maxPerQuadrant);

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
    habitClusters,
    reinforcementActions,
    evalTargets
  };
}

export interface AnalyzeOpeningRepertoireInput {
  games: readonly RepertoireGameInput[];
  nodeEvals?: readonly RepertoireNodeEvalInput[];
  nodeMaiaPolicies?: readonly RepertoireNodeMaiaInput[];
  options?: RepertoireAnalysisOptions;
}

/**
 * End-to-end pure-TS repertoire analysis for both White and Black.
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
    white: analyzeColorRepertoire(whiteTree, evalByFen, maiaByFen, resolvedOptions),
    black: analyzeColorRepertoire(blackTree, evalByFen, maiaByFen, resolvedOptions),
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
