/**
 * Transposition-aware opening repertoire DAG builder, recency weighting,
 * repertoire drift detection, and Phase-2 Stockfish/Maia2 target selection.
 */

import { Chess } from "chess.js";
import { parsePgnGame } from "../game-review/pgn-parser.ts";
import type {
  ColorRepertoireAnalysis,
  OpeningRepertoireTree,
  OpeningTreeMoveEdge,
  OpeningTreeNode,
  RepertoireColor,
  RepertoireDriftItem,
  RepertoireEvalTarget,
  RepertoireFinding,
  RepertoireGameInput,
  RepertoireGameOutcome,
  RepertoireMainLineSummary,
  RepertoireMoveInput,
  RepertoireSubtreeSummary,
  RepertoireTreeOptions
} from "./types.ts";

export const DEFAULT_REPERTOIRE_MAX_PLY = 26;
export const DEFAULT_RECENCY_HALF_LIFE_DAYS = 120;
export const DEFAULT_RECENT_WINDOW_DAYS = 180;
export const DEFAULT_MAX_SAMPLE_GAME_IDS = 5;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const STANDARD_START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/**
 * Strip halfmove clock and fullmove number so transpositions merge on
 * board placement, active color, castling availability, and en-passant target.
 */
export function normalizeRepertoireFenKey(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.slice(0, 4).join(" ");
}

export function formatCanonicalMoveLine(sans: readonly string[]): string {
  if (sans.length === 0) {
    return "(start)";
  }
  const parts: string[] = [];
  for (let i = 0; i < sans.length; i++) {
    const san = sans[i];
    if (!san) continue;
    if (i % 2 === 0) {
      parts.push(`${Math.floor(i / 2) + 1}. ${san}`);
    } else {
      parts.push(san);
    }
  }
  return parts.join(" ");
}

export interface RepertoireGameFromPgnParams {
  id: string;
  pgn: string;
  userColor: RepertoireColor;
  outcome: RepertoireGameOutcome;
  playedAtMs: number;
  timeClass?: string;
  userRating?: number;
  eco?: string;
  openingName?: string;
  maxPly?: number;
}

export function repertoireGameFromPgn(
  params: RepertoireGameFromPgnParams
): RepertoireGameInput | undefined {
  const maxPly = params.maxPly ?? DEFAULT_REPERTOIRE_MAX_PLY;
  const parsed = parsePgnGame(params.pgn);
  if (parsed.initialFen || parsed.plies.length === 0) {
    return undefined;
  }
  const moves: RepertoireMoveInput[] = parsed.plies.slice(0, maxPly).map((p) => ({
    san: p.san,
    uci: p.uci,
    fenBefore: p.fenBefore,
    fenAfter: p.fenAfter
  }));
  const eco = params.eco ?? parsed.eco;
  const openingName = params.openingName ?? parsed.opening;
  return {
    id: params.id,
    userColor: params.userColor,
    outcome: params.outcome,
    playedAtMs: params.playedAtMs,
    ...(params.timeClass !== undefined ? { timeClass: params.timeClass } : { timeClass: parsed.timeClass }),
    ...(params.userRating !== undefined ? { userRating: params.userRating } : {}),
    ...(eco ? { eco } : {}),
    ...(openingName ? { openingName } : {}),
    moves
  };
}

export interface RepertoireGameFromSansParams {
  id: string;
  sans: readonly string[];
  userColor: RepertoireColor;
  outcome: RepertoireGameOutcome;
  playedAtMs: number;
  timeClass?: string;
  userRating?: number;
  eco?: string;
  openingName?: string;
  maxPly?: number;
}

/**
 * Convenience helper to construct a `RepertoireGameInput` from a SAN move list.
 */
export function repertoireGameFromSans(
  params: RepertoireGameFromSansParams
): RepertoireGameInput {
  const chess = new Chess();
  const maxPly = params.maxPly ?? DEFAULT_REPERTOIRE_MAX_PLY;
  const moves: RepertoireMoveInput[] = [];
  for (const san of params.sans.slice(0, maxPly)) {
    const fenBefore = chess.fen();
    const mv = chess.move(san);
    if (!mv) {
      break;
    }
    moves.push({
      san: mv.san,
      uci: `${mv.from}${mv.to}${mv.promotion ?? ""}`,
      fenBefore,
      fenAfter: chess.fen()
    });
  }
  return {
    id: params.id,
    userColor: params.userColor,
    outcome: params.outcome,
    playedAtMs: params.playedAtMs,
    ...(params.timeClass !== undefined ? { timeClass: params.timeClass } : {}),
    ...(params.userRating !== undefined ? { userRating: params.userRating } : {}),
    ...(params.eco !== undefined ? { eco: params.eco } : {}),
    ...(params.openingName !== undefined ? { openingName: params.openingName } : {}),
    moves
  };
}

interface MutableMoveEdge {
  san: string;
  uci: string;
  toFenKey: string;
  toFullFen: string;
  count: number;
  recentCount: number;
  olderCount: number;
  weightedCount: number;
  wins: number;
  draws: number;
  losses: number;
  weightedScoreSum: number;
  sampleGameIds: string[];
}

interface MutableTreeNode {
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
  weightedScoreSum: number;
  minPly: number;
  plySum: number;
  lines: Map<string, number>;
  lastOppMoves: Map<string, { san: string; uci: string; count: number }>;
  openings: Map<string, number>;
  moves: Map<string, MutableMoveEdge>;
}

function outcomeNumericScore(outcome: RepertoireGameOutcome): number {
  if (outcome === "win") return 1;
  if (outcome === "draw") return 0.5;
  return 0;
}

function computeRecencyWeight(
  playedAtMs: number,
  referenceTimestampMs: number,
  halfLifeDays: number
): number {
  if (halfLifeDays <= 0) return 1;
  const ageDays = Math.max(0, (referenceTimestampMs - playedAtMs) / MS_PER_DAY);
  return Math.pow(0.5, ageDays / halfLifeDays);
}

function topMapKey(map: ReadonlyMap<string, number>): string | undefined {
  let bestKey: string | undefined;
  let bestCount = -1;
  for (const [key, count] of map.entries()) {
    if (count > bestCount || (count === bestCount && bestKey !== undefined && key < bestKey)) {
      bestKey = key;
      bestCount = count;
    }
  }
  return bestKey;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function buildOpeningRepertoireTree(
  games: readonly RepertoireGameInput[],
  color: RepertoireColor,
  options: RepertoireTreeOptions = {}
): OpeningRepertoireTree {
  const maxPly = options.maxPly ?? DEFAULT_REPERTOIRE_MAX_PLY;
  const halfLifeDays = options.recencyHalfLifeDays ?? DEFAULT_RECENCY_HALF_LIFE_DAYS;
  const recentWindowDays = options.recentWindowDays ?? DEFAULT_RECENT_WINDOW_DAYS;
  const maxSampleGameIds = options.maxSampleGameIds ?? DEFAULT_MAX_SAMPLE_GAME_IDS;

  const colorGames = games.filter((g) => g.userColor === color && g.moves.length > 0);
  const startFenKey = normalizeRepertoireFenKey(STANDARD_START_FEN);

  let referenceTimestampMs = options.referenceTimestampMs ?? 0;
  if (options.referenceTimestampMs === undefined) {
    for (const g of colorGames) {
      if (g.playedAtMs > referenceTimestampMs) {
        referenceTimestampMs = g.playedAtMs;
      }
    }
  }
  const recentCutoffMs = referenceTimestampMs - recentWindowDays * MS_PER_DAY;

  const mutableNodes = new Map<string, MutableTreeNode>();

  function getOrCreateNode(fenKey: string, fullFen: string): MutableTreeNode {
    let existing = mutableNodes.get(fenKey);
    if (!existing) {
      const turn = (fenKey.split(" ")[1] === "b" ? "b" : "w") as RepertoireColor;
      existing = {
        fenKey,
        fullFen,
        turn,
        isUserTurn: turn === color,
        visits: 0,
        recentVisits: 0,
        olderVisits: 0,
        weightedVisits: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        weightedScoreSum: 0,
        minPly: Number.POSITIVE_INFINITY,
        plySum: 0,
        lines: new Map(),
        lastOppMoves: new Map(),
        openings: new Map(),
        moves: new Map()
      };
      mutableNodes.set(fenKey, existing);
    }
    return existing;
  }

  let totalWins = 0;
  let totalDraws = 0;
  let recentGames = 0;
  let olderGames = 0;
  let weightedTotalGames = 0;
  let weightedTotalScore = 0;

  for (const game of colorGames) {
    const score = outcomeNumericScore(game.outcome);
    const weight = computeRecencyWeight(game.playedAtMs, referenceTimestampMs, halfLifeDays);
    const isRecent = game.playedAtMs >= recentCutoffMs;

    if (game.outcome === "win") totalWins++;
    else if (game.outcome === "draw") totalDraws++;
    if (isRecent) recentGames++;
    else olderGames++;
    weightedTotalGames += weight;
    weightedTotalScore += score * weight;

    let currentFullFen = game.moves[0]?.fenBefore || STANDARD_START_FEN;
    let currentKey = normalizeRepertoireFenKey(currentFullFen);
    const sanSeq: string[] = [];
    const plyLimit = Math.min(game.moves.length, maxPly);

    for (let ply = 0; ply <= plyLimit; ply++) {
      const node = getOrCreateNode(currentKey, currentFullFen);
      node.visits++;
      if (isRecent) node.recentVisits++;
      else node.olderVisits++;
      node.weightedVisits += weight;
      if (game.outcome === "win") node.wins++;
      else if (game.outcome === "draw") node.draws++;
      else node.losses++;
      node.weightedScoreSum += score * weight;
      if (ply < node.minPly) node.minPly = ply;
      node.plySum += ply;

      const lineStr = formatCanonicalMoveLine(sanSeq);
      node.lines.set(lineStr, (node.lines.get(lineStr) ?? 0) + 1);
      if (game.openingName) {
        node.openings.set(game.openingName, (node.openings.get(game.openingName) ?? 0) + 1);
      }
      if (ply > 0 && node.isUserTurn) {
        const prevMove = game.moves[ply - 1];
        if (prevMove) {
          const prevEntry = node.lastOppMoves.get(prevMove.uci);
          if (prevEntry) {
            prevEntry.count++;
          } else {
            node.lastOppMoves.set(prevMove.uci, {
              san: prevMove.san,
              uci: prevMove.uci,
              count: 1
            });
          }
        }
      }

      if (ply === plyLimit) break;

      const mv = game.moves[ply];
      if (!mv) break;
      const nextKey = normalizeRepertoireFenKey(mv.fenAfter);
      let edge = node.moves.get(mv.uci);
      if (!edge) {
        edge = {
          san: mv.san,
          uci: mv.uci,
          toFenKey: nextKey,
          toFullFen: mv.fenAfter,
          count: 0,
          recentCount: 0,
          olderCount: 0,
          weightedCount: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          weightedScoreSum: 0,
          sampleGameIds: []
        };
        node.moves.set(mv.uci, edge);
      }
      edge.count++;
      if (isRecent) edge.recentCount++;
      else edge.olderCount++;
      edge.weightedCount += weight;
      if (game.outcome === "win") edge.wins++;
      else if (game.outcome === "draw") edge.draws++;
      else edge.losses++;
      edge.weightedScoreSum += score * weight;
      if (edge.sampleGameIds.length < maxSampleGameIds && !edge.sampleGameIds.includes(game.id)) {
        edge.sampleGameIds.push(game.id);
      }

      sanSeq.push(mv.san);
      currentFullFen = mv.fenAfter;
      currentKey = nextKey;
    }
  }

  const nodes: Record<string, OpeningTreeNode> = {};
  for (const [fenKey, node] of mutableNodes.entries()) {
    const sortedEdges: OpeningTreeMoveEdge[] = [...node.moves.values()]
      .sort((a, b) => b.count - a.count || b.weightedCount - a.weightedCount || a.uci.localeCompare(b.uci))
      .map((edge) => ({
        san: edge.san,
        uci: edge.uci,
        toFenKey: edge.toFenKey,
        toFullFen: edge.toFullFen,
        count: edge.count,
        recentCount: edge.recentCount,
        olderCount: edge.olderCount,
        weightedCount: round3(edge.weightedCount),
        wins: edge.wins,
        draws: edge.draws,
        losses: edge.losses,
        weightedScoreSum: round3(edge.weightedScoreSum),
        scorePct: edge.count > 0 ? round1((100 * (edge.wins + 0.5 * edge.draws)) / edge.count) : 50,
        weightedScorePct:
          edge.weightedCount > 0 ? round1((100 * edge.weightedScoreSum) / edge.weightedCount) : 50,
        sampleGameIds: edge.sampleGameIds
      }));

    let entropy = 0;
    const totalOut = sortedEdges.reduce((sum, e) => sum + e.count, 0);
    if (totalOut > 0) {
      for (const e of sortedEdges) {
        const p = e.count / totalOut;
        if (p > 0) {
          entropy -= p * Math.log2(p);
        }
      }
    }
    const topMoveShare = totalOut > 0 && sortedEdges[0] ? sortedEdges[0].count / totalOut : 0;

    let bestOppMove: { san: string; uci: string; count: number } | undefined;
    for (const entry of node.lastOppMoves.values()) {
      if (!bestOppMove || entry.count > bestOppMove.count) {
        bestOppMove = entry;
      }
    }

    const topOpeningName = topMapKey(node.openings);
    nodes[fenKey] = {
      fenKey,
      fullFen: node.fullFen,
      turn: node.turn,
      isUserTurn: node.isUserTurn,
      visits: node.visits,
      recentVisits: node.recentVisits,
      olderVisits: node.olderVisits,
      weightedVisits: round3(node.weightedVisits),
      wins: node.wins,
      draws: node.draws,
      losses: node.losses,
      scorePct: node.visits > 0 ? round1((100 * (node.wins + 0.5 * node.draws)) / node.visits) : 50,
      weightedScorePct:
        node.weightedVisits > 0 ? round1((100 * node.weightedScoreSum) / node.weightedVisits) : 50,
      minPly: Number.isFinite(node.minPly) ? node.minPly : 0,
      avgPly: node.visits > 0 ? round1(node.plySum / node.visits) : 0,
      canonicalLine: topMapKey(node.lines) ?? "(start)",
      ...(bestOppMove
        ? { lastOpponentMoveSan: bestOppMove.san, lastOpponentMoveUci: bestOppMove.uci }
        : {}),
      ...(topOpeningName ? { topOpeningName } : {}),
      responseEntropy: round3(entropy),
      topMoveShare: round3(topMoveShare),
      moves: sortedEdges
    };
  }

  const totalGames = colorGames.length;
  const baselineScorePct =
    totalGames > 0 ? round1((100 * (totalWins + 0.5 * totalDraws)) / totalGames) : 50;
  const weightedBaselineScorePct =
    weightedTotalGames > 0 ? round1((100 * weightedTotalScore) / weightedTotalGames) : 50;

  return {
    color,
    startFenKey,
    totalGames,
    recentGames,
    olderGames,
    baselineScorePct,
    weightedBaselineScorePct,
    referenceTimestampMs,
    nodes
  };
}

/**
 * Detect material repertoire shifts between older games and the recent window
 * at early user-turn decision nodes (ply <= 8).
 */
export function detectRepertoireDrift(tree: OpeningRepertoireTree): RepertoireDriftItem[] {
  const items: RepertoireDriftItem[] = [];
  for (const node of Object.values(tree.nodes)) {
    if (!node.isUserTurn) continue;
    if (node.minPly > 8) continue;
    if (node.recentVisits < 5 || node.olderVisits < 5) continue;
    if (node.moves.length < 2) continue;

    let tvd = 0;
    let prevTop: OpeningTreeMoveEdge | undefined;
    let currTop: OpeningTreeMoveEdge | undefined;
    for (const m of node.moves) {
      const pOld = m.olderCount / node.olderVisits;
      const pRec = m.recentCount / node.recentVisits;
      tvd += Math.abs(pOld - pRec);
      if (!prevTop || m.olderCount > prevTop.olderCount) prevTop = m;
      if (!currTop || m.recentCount > currTop.recentCount) currTop = m;
    }
    const shiftMagnitude = round3(0.5 * tvd);
    if (!prevTop || !currTop) continue;
    if (prevTop.uci === currTop.uci && shiftMagnitude < 0.45) continue;
    if (shiftMagnitude < 0.35) continue;

    items.push({
      fenKey: node.fenKey,
      canonicalLine: node.canonicalLine,
      ply: node.minPly,
      olderVisits: node.olderVisits,
      recentVisits: node.recentVisits,
      previousTopMoveSan: prevTop.san,
      previousTopSharePct: round1((100 * prevTop.olderCount) / node.olderVisits),
      currentTopMoveSan: currTop.san,
      currentTopSharePct: round1((100 * currTop.recentCount) / node.recentVisits),
      shiftMagnitude,
      currentScorePct: currTop.scorePct,
      previousScorePct: prevTop.scorePct
    });
  }
  return items.sort(
    (a, b) =>
      b.shiftMagnitude * Math.sqrt(b.recentVisits + b.olderVisits) -
      a.shiftMagnitude * Math.sqrt(a.recentVisits + a.olderVisits)
  );
}

/**
 * Summarize the player's primary repertoire lines (ply 2-4 after user's defining response).
 */
export function summarizeRepertoireMainLines(
  tree: OpeningRepertoireTree,
  maxLines = 8
): RepertoireMainLineSummary[] {
  const root = tree.nodes[tree.startFenKey];
  if (!root || tree.totalGames === 0) return [];

  const summaries: RepertoireMainLineSummary[] = [];
  if (tree.color === "w") {
    // Summarize White's 1st move -> major opponent replies -> White's 2nd move
    for (const first of root.moves) {
      if (first.count < Math.max(3, tree.totalGames * 0.03)) continue;
      const oppNode = tree.nodes[first.toFenKey];
      if (!oppNode) continue;
      for (const oppReply of oppNode.moves.slice(0, 6)) {
        if (oppReply.count < Math.max(3, tree.totalGames * 0.02)) continue;
        const userNode = tree.nodes[oppReply.toFenKey];
        const mainSecond = userNode?.moves[0];
        const targetNode = mainSecond ? tree.nodes[mainSecond.toFenKey] : userNode;
        if (!targetNode) continue;
        const recentSharePct =
          tree.recentGames > 0 ? round1((100 * targetNode.recentVisits) / tree.recentGames) : 0;
        const isAbandoned = tree.recentGames >= 15 && targetNode.recentVisits === 0 && targetNode.olderVisits >= 5;
        summaries.push({
          fenKey: targetNode.fenKey,
          canonicalLine: targetNode.canonicalLine,
          ...(targetNode.topOpeningName ? { openingName: targetNode.topOpeningName } : {}),
          visits: targetNode.visits,
          wins: targetNode.wins,
          draws: targetNode.draws,
          losses: targetNode.losses,
          sharePct: round1((100 * targetNode.visits) / tree.totalGames),
          recentVisits: targetNode.recentVisits,
          recentSharePct,
          scorePct: targetNode.scorePct,
          isAbandoned
        });
      }
    }
  } else {
    // Summarize Black's primary responses to each major White 1st move
    for (const whiteFirst of root.moves.slice(0, 5)) {
      if (whiteFirst.count < Math.max(3, tree.totalGames * 0.02)) continue;
      const blackNode = tree.nodes[whiteFirst.toFenKey];
      if (!blackNode) continue;
      for (const blackReply of blackNode.moves.slice(0, 3)) {
        if (blackReply.count < Math.max(3, blackNode.visits * 0.08)) continue;
        const afterNode = tree.nodes[blackReply.toFenKey];
        if (!afterNode) continue;
        const recentSharePct =
          tree.recentGames > 0 ? round1((100 * afterNode.recentVisits) / tree.recentGames) : 0;
        const isAbandoned =
          blackNode.recentVisits >= 8 && blackReply.recentCount === 0 && blackReply.olderCount >= 5;
        summaries.push({
          fenKey: afterNode.fenKey,
          canonicalLine: afterNode.canonicalLine,
          ...(afterNode.topOpeningName ? { openingName: afterNode.topOpeningName } : {}),
          visits: afterNode.visits,
          wins: afterNode.wins,
          draws: afterNode.draws,
          losses: afterNode.losses,
          sharePct: round1((100 * afterNode.visits) / tree.totalGames),
          recentVisits: afterNode.recentVisits,
          recentSharePct,
          scorePct: afterNode.scorePct,
          isAbandoned
        });
      }
    }
  }

  return summaries
    .sort((a, b) => b.visits - a.visits)
    .slice(0, maxLines);
}

/**
 * Select a budgeted, priority-ordered list of unique FENs for Phase-2
 * local Stockfish + Maia2 evaluation (avoids evaluating every ply of every game).
 */
export function selectRepertoireEvalTargets(
  tree: OpeningRepertoireTree,
  maxTargets = 200
): RepertoireEvalTarget[] {
  const candidates = new Map<string, RepertoireEvalTarget>();

  function upsert(target: RepertoireEvalTarget): void {
    const existing = candidates.get(target.fenKey);
    if (!existing || target.priority > existing.priority) {
      candidates.set(target.fenKey, target);
    }
  }

  for (const node of Object.values(tree.nodes)) {
    if (node.visits < 2 || node.minPly < 1 || node.minPly > 24) continue;
    const recencyBoost = 1 + (node.recentVisits > 0 ? 0.5 : 0);
    const turnBoost = node.isUserTurn ? 1.5 : 0.8;
    const priority = round3(node.weightedVisits * recencyBoost * turnBoost);

    upsert({
      fenKey: node.fenKey,
      fullFen: node.fullFen,
      color: tree.color,
      ply: node.minPly,
      visits: node.visits,
      isUserTurn: node.isUserTurn,
      priority
    });

    if (node.isUserTurn) {
      for (const edge of node.moves) {
        if (edge.count >= 2 || node.visits >= 5) {
          upsert({
            fenKey: edge.toFenKey,
            fullFen: edge.toFullFen,
            color: tree.color,
            ply: node.minPly + 1,
            visits: edge.count,
            isUserTurn: false,
            priority: round3(edge.weightedCount * recencyBoost * 1.35)
          });
        }
      }
    }
  }

  return [...candidates.values()]
    .sort((a, b) => b.priority - a.priority || b.visits - a.visits || a.fenKey.localeCompare(b.fenKey))
    .slice(0, maxTargets);
}

export interface RepertoireBreadcrumbStep {
  fenKey: string;
  fullFen: string;
  ply: number;
  label: string;
  moveSan?: string;
  moveUci?: string;
}

/**
 * Reconstruct the breadcrumb path from the starting position to `targetFenKey`
 * using the node's canonical SAN sequence so users jumping directly into a
 * weakness can step backward through their repertoire tree all the way to move 1.
 */
export function buildRepertoireBreadcrumbs(
  tree: OpeningRepertoireTree,
  targetFenKey: string,
  fallbackCanonicalLine?: string
): RepertoireBreadcrumbStep[] {
  const startNode = tree.nodes[tree.startFenKey];
  const startFullFen = startNode?.fullFen ?? STANDARD_START_FEN;
  const steps: RepertoireBreadcrumbStep[] = [
    {
      fenKey: tree.startFenKey,
      fullFen: startFullFen,
      ply: 0,
      label: "Start"
    }
  ];
  if (targetFenKey === tree.startFenKey) {
    return steps;
  }

  const canonicalLine = tree.nodes[targetFenKey]?.canonicalLine ?? fallbackCanonicalLine;
  if (!canonicalLine || canonicalLine === "(start)") {
    const targetNode = tree.nodes[targetFenKey];
    if (targetNode) {
      steps.push({
        fenKey: targetNode.fenKey,
        fullFen: targetNode.fullFen,
        ply: targetNode.minPly,
        label: canonicalLine || "Position"
      });
    }
    return steps;
  }

  const tokens = canonicalLine
    .replace(/\d+\.+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const chess = new Chess();
  for (let i = 0; i < tokens.length; i++) {
    const san = tokens[i];
    if (!san) break;
    try {
      const mv = chess.move(san);
      if (!mv) break;
      const fullFen = chess.fen();
      const fenKey = normalizeRepertoireFenKey(fullFen);
      const ply = i + 1;
      const moveNum = Math.floor(i / 2) + 1;
      const label = i % 2 === 0 ? `${moveNum}. ${mv.san}` : mv.san;
      steps.push({
        fenKey,
        fullFen,
        ply,
        label,
        moveSan: mv.san,
        moveUci: `${mv.from}${mv.to}${mv.promotion ?? ""}`
      });
      if (fenKey === targetFenKey) break;
    } catch {
      break;
    }
  }
  return steps;
}

/**
 * Compute per-node finding summaries across the opening DAG, propagating
 * unique finding IDs upward to ancestors so browsing from move 1 highlights
 * which branches contain Active Leaks, Blind Spots, or Watchlist traps downstream.
 */
export function computeSubtreeFindingSummary(
  tree: OpeningRepertoireTree,
  analysis: Pick<
    ColorRepertoireAnalysis,
    "activeLeaks" | "practicalBlindSpots" | "workingTraps" | "coreStrengths"
  >
): Record<string, RepertoireSubtreeSummary> {
  // Build reverse adjacency map (childFenKey -> Set<parentFenKey>)
  const parentsByChild = new Map<string, Set<string>>();
  for (const node of Object.values(tree.nodes)) {
    for (const edge of node.moves) {
      let set = parentsByChild.get(edge.toFenKey);
      if (!set) {
        set = new Set<string>();
        parentsByChild.set(edge.toFenKey, set);
      }
      set.add(node.fenKey);
    }
  }

  const leakIdsByFen = new Map<string, Set<string>>();
  const blindSpotIdsByFen = new Map<string, Set<string>>();
  const trapIdsByFen = new Map<string, Set<string>>();
  const directFindingByFen = new Map<string, RepertoireFinding>();

  const registerDirect = (finding: RepertoireFinding) => {
    const existing = directFindingByFen.get(finding.fenKey);
    const rank = (q: RepertoireFinding["quadrant"]) =>
      q === "active_leak" ? 4 : q === "practical_blind_spot" ? 3 : q === "working_trap" ? 2 : 1;
    if (
      !existing ||
      rank(finding.quadrant) > rank(existing.quadrant) ||
      (rank(finding.quadrant) === rank(existing.quadrant) && finding.priorityScore > existing.priorityScore)
    ) {
      directFindingByFen.set(finding.fenKey, finding);
    }
  };

  const propagateUp = (startFen: string, id: string, bucket: Map<string, Set<string>>) => {
    const visited = new Set<string>([startFen]);
    const queue = [startFen];
    while (queue.length > 0) {
      const current = queue.shift()!;
      let ids = bucket.get(current);
      if (!ids) {
        ids = new Set<string>();
        bucket.set(current, ids);
      }
      ids.add(id);
      const parents = parentsByChild.get(current);
      if (!parents) continue;
      for (const p of parents) {
        if (!visited.has(p)) {
          visited.add(p);
          queue.push(p);
        }
      }
    }
  };

  for (const f of analysis.activeLeaks) {
    registerDirect(f);
    propagateUp(f.fenKey, f.id, leakIdsByFen);
  }
  for (const f of analysis.practicalBlindSpots) {
    registerDirect(f);
    propagateUp(f.fenKey, f.id, blindSpotIdsByFen);
  }
  for (const f of analysis.workingTraps) {
    registerDirect(f);
    propagateUp(f.fenKey, f.id, trapIdsByFen);
  }
  for (const f of analysis.coreStrengths) {
    registerDirect(f);
  }

  const out: Record<string, RepertoireSubtreeSummary> = {};
  for (const fenKey of Object.keys(tree.nodes)) {
    const activeLeaks = leakIdsByFen.get(fenKey)?.size ?? 0;
    const blindSpots = blindSpotIdsByFen.get(fenKey)?.size ?? 0;
    const workingTraps = trapIdsByFen.get(fenKey)?.size ?? 0;
    const directFinding = directFindingByFen.get(fenKey);
    if (activeLeaks > 0 || blindSpots > 0 || workingTraps > 0 || directFinding) {
      out[fenKey] = {
        activeLeaks,
        blindSpots,
        workingTraps,
        ...(directFinding ? { directFinding } : {})
      };
    }
  }
  return out;
}
