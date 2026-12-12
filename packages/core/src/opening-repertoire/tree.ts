import { openingAtPosition } from "./book.ts";
/**
 * Transposition-aware opening repertoire DAG builder, recency weighting,
 * repertoire drift detection, and paired Phase-2 Stockfish/Maia2 target selection.
 */

import { Chess } from "chess.js";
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
const STANDARD_START_FEN_KEY = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";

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

const PGN_HEADER_RE = /^\s*\[([A-Za-z0-9_]+)\s+"((?:\\.|[^"\\])*)"\]\s*$/;
const PGN_RESULT_TOKENS = new Set(["1-0", "0-1", "1/2-1/2", "*"]);
const MAX_OPENING_TRANSITION_CACHE = 25_000;
const openingTransitionCache = new Map<
  string,
  { san: string; uci: string; fenAfter: string }
>();

/**
 * Fast ply-capped SAN extractor from PGN movetext.
 * Strips `{...}` comments, `;...` line comments, nested `(...)` variations,
 * `$n` NAGs, and move numbers, stopping as soon as `maxPly` SANs are collected.
 */
function extractOpeningSansFromPgn(
  pgn: string,
  maxPly: number
): {
  headers: Record<string, string>;
  sans: string[];
} {
  const headers: Record<string, string> = {};
  const lines = pgn.split(/\r?\n/);
  let bodyStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (Object.keys(headers).length > 0) {
        bodyStart = i + 1;
        break;
      }
      continue;
    }
    const match = PGN_HEADER_RE.exec(line);
    if (match) {
      const key = match[1];
      const value = match[2]?.replace(/\\"/g, '"').replace(/\\\\/g, "\\") ?? "";
      if (key) headers[key] = value;
      bodyStart = i + 1;
    } else {
      bodyStart = i;
      break;
    }
  }

  const body = lines.slice(bodyStart).join("\n");
  const sans: string[] = [];
  let inBrace = false;
  let inLineComment = false;
  let parenDepth = 0;
  let token = "";

  const flushToken = (): boolean => {
    if (token.length === 0) return false;
    const raw = token;
    token = "";
    if (raw.startsWith("$")) return false;
    if (PGN_RESULT_TOKENS.has(raw)) return true;
    // Strip leading move numbers like "1.", "12...", or "1.e4" / "1...c5"
    let cleaned = raw;
    const moveNumMatch = /^\d+\.+(.*)$/.exec(cleaned);
    if (moveNumMatch) {
      cleaned = moveNumMatch[1] ?? "";
    }
    if (cleaned.length === 0 || cleaned === "...") return false;
    // Strip trailing annotation glyphs like !, ?, !?, ?!
    cleaned = cleaned.replace(/[!?]+$/, "");
    if (cleaned.length === 0) return false;
    sans.push(cleaned);
    return sans.length >= maxPly;
  };

  for (let i = 0; i < body.length; i++) {
    const ch = body[i]!;
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBrace) {
      if (ch === "}") inBrace = false;
      continue;
    }
    if (ch === "{") {
      if (flushToken()) break;
      inBrace = true;
      continue;
    }
    if (ch === ";") {
      if (flushToken()) break;
      inLineComment = true;
      continue;
    }
    if (ch === "(") {
      if (flushToken()) break;
      parenDepth += 1;
      continue;
    }
    if (ch === ")") {
      if (parenDepth > 0) parenDepth -= 1;
      continue;
    }
    if (parenDepth > 0) continue;

    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      if (flushToken()) break;
    } else {
      token += ch;
    }
  }
  if (sans.length < maxPly) {
    flushToken();
  }

  return { headers, sans };
}

function inferTimeClassFromHeader(timeControl: string | undefined): string | undefined {
  if (!timeControl) return undefined;
  const trimmed = timeControl.trim();
  if (trimmed === "-" || trimmed === "?") return undefined;
  if (trimmed.includes("/")) return "daily";
  const parts = trimmed.split("+");
  const base = Number(parts[0]);
  const inc = Number(parts[1] ?? 0);
  if (!Number.isFinite(base)) return undefined;
  const estimatedSec = base + 40 * (Number.isFinite(inc) ? inc : 0);
  if (estimatedSec < 180) return "bullet";
  if (estimatedSec < 480) return "blitz";
  if (estimatedSec < 1500) return "rapid";
  return "classical";
}

/**
 * Parse only the opening prefix (up to `maxPly` plies) of a PGN into a
 * `RepertoireGameInput`. Isolated with try/catch so a single malformed PGN
 * never disrupts repertoire analysis, and excludes `[SetUp "1"]` / custom-FEN games.
 */
export function repertoireGameFromPgn(
  params: RepertoireGameFromPgnParams
): RepertoireGameInput | undefined {
  try {
    const maxPly = params.maxPly ?? DEFAULT_REPERTOIRE_MAX_PLY;
    if (!params.pgn || params.pgn.trim().length === 0) return undefined;

    const parsed = parseOpeningPrefix(params.pgn, maxPly);
    if (!parsed) return undefined;
    const { headers, moves } = parsed;
    const book = lastNamedOpening(moves);
    const eco = book?.eco ?? params.eco ?? headers.ECO;
    const openingName = book?.name ?? params.openingName ?? headers.Opening;
    const timeClass = params.timeClass ?? inferTimeClassFromHeader(headers.TimeControl);
    return {
      id: params.id,
      userColor: params.userColor,
      outcome: params.outcome,
      playedAtMs: params.playedAtMs,
      ...(timeClass !== undefined ? { timeClass } : {}),
      ...(params.userRating !== undefined ? { userRating: params.userRating } : {}),
      ...(eco ? { eco } : {}),
      ...(openingName ? { openingName } : {}),
      moves
    };
  } catch {
    return undefined;
  }
}

function parseOpeningPrefix(pgn: string, maxPly: number) {
  try {
    const { headers, sans } = extractOpeningSansFromPgn(pgn, maxPly);

    // Exclude FEN-seeded / sparring / non-standard-start games from repertoire stats
    if (headers.SetUp === "1") {
      return undefined;
    }
    if (headers.FEN && normalizeRepertoireFenKey(headers.FEN) !== STANDARD_START_FEN_KEY) {
      return undefined;
    }
    if (sans.length === 0) {
      return undefined;
    }

    let chess: Chess | null = null;
    let fenBefore = STANDARD_START_FEN;
    const moves: RepertoireMoveInput[] = [];
    for (const san of sans) {
      const cacheKey = `${fenBefore}|${san}`;
      const cached = openingTransitionCache.get(cacheKey);
      if (cached) {
        moves.push({
          san: cached.san,
          uci: cached.uci,
          fenBefore,
          fenAfter: cached.fenAfter
        });
        fenBefore = cached.fenAfter;
        chess = null;
        continue;
      }
      if (!chess) {
        chess = new Chess(fenBefore);
      }
      let mv: ReturnType<Chess["move"]> | null = null;
      try {
        mv = chess.move(san);
      } catch {
        break;
      }
      if (!mv) break;
      const uci = `${mv.from}${mv.to}${mv.promotion ?? ""}`;
      const fenAfter = chess.fen();
      if (openingTransitionCache.size >= MAX_OPENING_TRANSITION_CACHE) {
        openingTransitionCache.clear();
      }
      openingTransitionCache.set(cacheKey, { san: mv.san, uci, fenAfter });
      moves.push({
        san: mv.san,
        uci,
        fenBefore,
        fenAfter
      });
      fenBefore = fenAfter;
    }
    if (moves.length === 0) {
      return undefined;
    }

    return { headers, moves };
  } catch {
    return undefined;
  }
}

function lastNamedOpening(moves: readonly RepertoireMoveInput[]) {
  for (let i = moves.length - 1; i >= 0; i--) {
    const match = openingAtPosition(moves[i]!.fenAfter);
    if (match) return match;
  }
  return undefined;
}

/** Game-level label uses the last named position reached in the opening prefix. */
export function openingNameFromPgn(pgn: string): string | undefined {
  const game = parseOpeningPrefix(pgn, DEFAULT_REPERTOIRE_MAX_PLY);
  return game && lastNamedOpening(game.moves)?.name;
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
    let mv: ReturnType<Chess["move"]> | null = null;
    try {
      mv = chess.move(san);
    } catch {
      break;
    }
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
  recentWins: number;
  recentDraws: number;
  recentLosses: number;
  weightedScoreSum: number;
  sampleGameIds: string[];
  gameIds: string[];
  immediateReplyCounts: Map<string, number>;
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
  recentWins: number;
  recentDraws: number;
  recentLosses: number;
  weightedScoreSum: number;
  minPly: number;
  plySum: number;
  lines: Map<string, number>;
  lastOppMoves: Map<string, { san: string; uci: string; count: number }>;
  moves: Map<string, MutableMoveEdge>;
  gameIds: string[];
  lossSampleGameIds: string[];
  winSampleGameIds: string[];
  /** Chronological move UCIs played from this node (newest game first). */
  chronologicalMoveUcis: string[];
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

  // Sort newest first so sampleGameIds consistently surfaces the most recent examples.
  const colorGames = games
    .filter((g) => g.userColor === color && g.moves.length > 0)
    .sort((a, b) => b.playedAtMs - a.playedAtMs || a.id.localeCompare(b.id));
  const startFenKey = normalizeRepertoireFenKey(STANDARD_START_FEN);

  let referenceTimestampMs = options.referenceTimestampMs ?? 0;
  if (options.referenceTimestampMs === undefined && colorGames[0]) {
    referenceTimestampMs = colorGames[0].playedAtMs;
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
        recentWins: 0,
        recentDraws: 0,
        recentLosses: 0,
        weightedScoreSum: 0,
        minPly: Number.POSITIVE_INFINITY,
        plySum: 0,
        lines: new Map(),
        lastOppMoves: new Map(),
        moves: new Map(),
        gameIds: [],
        lossSampleGameIds: [],
        winSampleGameIds: [],
        chronologicalMoveUcis: []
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

    // Deduplicate per game so move-repetition shuffles never inflate visit or outcome counts.
    const seenNodesInGame = new Set<string>();
    const seenEdgesInGame = new Set<string>();

    for (let ply = 0; ply <= plyLimit; ply++) {
      const node = getOrCreateNode(currentKey, currentFullFen);
      if (!seenNodesInGame.has(currentKey)) {
        seenNodesInGame.add(currentKey);
        node.visits++;
        node.gameIds.push(game.id);
        if (isRecent) {
          node.recentVisits++;
          if (game.outcome === "win") node.recentWins++;
          else if (game.outcome === "draw") node.recentDraws++;
          else node.recentLosses++;
        } else {
          node.olderVisits++;
        }
        node.weightedVisits += weight;
        if (game.outcome === "win") {
          node.wins++;
          if (node.winSampleGameIds.length < 2) {
            node.winSampleGameIds.push(game.id);
          }
        } else if (game.outcome === "draw") {
          node.draws++;
        } else {
          node.losses++;
          if (node.lossSampleGameIds.length < maxSampleGameIds) {
            node.lossSampleGameIds.push(game.id);
          }
        }
        node.weightedScoreSum += score * weight;
        if (ply < node.minPly) node.minPly = ply;
        node.plySum += ply;

        const lineStr = formatCanonicalMoveLine(sanSeq);
        node.lines.set(lineStr, (node.lines.get(lineStr) ?? 0) + 1);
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
      }

      if (ply === plyLimit) break;

      const mv = game.moves[ply];
      if (!mv) break;
      const nextKey = normalizeRepertoireFenKey(mv.fenAfter);
      const edgeKey = `${currentKey}|${mv.uci}`;
      if (!seenEdgesInGame.has(edgeKey)) {
        seenEdgesInGame.add(edgeKey);
        node.chronologicalMoveUcis.push(mv.uci);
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
            recentWins: 0,
            recentDraws: 0,
            recentLosses: 0,
            weightedScoreSum: 0,
            sampleGameIds: [],
            gameIds: [],
            immediateReplyCounts: new Map()
          };
          node.moves.set(mv.uci, edge);
        }
        edge.count++;
        edge.gameIds.push(game.id);
        const immediateReply = game.moves[ply + 1];
        if (immediateReply) {
          edge.immediateReplyCounts.set(
            immediateReply.uci,
            (edge.immediateReplyCounts.get(immediateReply.uci) ?? 0) + 1
          );
        }
        if (isRecent) {
          edge.recentCount++;
          if (game.outcome === "win") edge.recentWins++;
          else if (game.outcome === "draw") edge.recentDraws++;
          else edge.recentLosses++;
        } else {
          edge.olderCount++;
        }
        edge.weightedCount += weight;
        if (game.outcome === "win") edge.wins++;
        else if (game.outcome === "draw") edge.draws++;
        else edge.losses++;
        edge.weightedScoreSum += score * weight;
        if (edge.sampleGameIds.length < maxSampleGameIds) {
          edge.sampleGameIds.push(game.id);
        }
      }

      sanSeq.push(mv.san);
      currentFullFen = mv.fenAfter;
      currentKey = nextKey;
    }
  }

  const nodes: Record<string, OpeningTreeNode> = {};
  for (const [fenKey, node] of mutableNodes.entries()) {
    const seq = node.chronologicalMoveUcis;
    const sortedEdges: OpeningTreeMoveEdge[] = [...node.moves.values()]
      .sort((a, b) => b.count - a.count || b.weightedCount - a.weightedCount || a.uci.localeCompare(b.uci))
      .map((edge) => {
        let last5Count = 0;
        let last10Count = 0;
        let consecutiveCleanVisits = 0;
        let hitEdge = false;
        for (let i = 0; i < seq.length; i++) {
          const playedUci = seq[i];
          const isMatch = playedUci === edge.uci;
          if (i < 5 && isMatch) last5Count++;
          if (i < 10 && isMatch) last10Count++;
          if (!hitEdge) {
            if (isMatch) {
              hitEdge = true;
            } else {
              consecutiveCleanVisits++;
            }
          }
        }
        return {
          san: edge.san,
          uci: edge.uci,
          toFenKey: edge.toFenKey,
          toFullFen: edge.toFullFen,
          count: edge.count,
          recentCount: edge.recentCount,
          olderCount: edge.olderCount,
          last5Count,
          last10Count,
          consecutiveCleanVisits,
          weightedCount: round3(edge.weightedCount),
          wins: edge.wins,
          draws: edge.draws,
          losses: edge.losses,
          recentWins: edge.recentWins,
          recentDraws: edge.recentDraws,
          recentLosses: edge.recentLosses,
          weightedScoreSum: round3(edge.weightedScoreSum),
          scorePct: edge.count > 0 ? round1((100 * (edge.wins + 0.5 * edge.draws)) / edge.count) : 50,
          ...(edge.recentCount > 0
            ? {
                recentScorePct: round1(
                  (100 * (edge.recentWins + 0.5 * edge.recentDraws)) / edge.recentCount
                )
              }
            : {}),
          weightedScorePct:
            edge.weightedCount > 0 ? round1((100 * edge.weightedScoreSum) / edge.weightedCount) : 50,
          sampleGameIds: edge.sampleGameIds,
          gameIds: edge.gameIds,
          immediateReplyCounts: Object.fromEntries(edge.immediateReplyCounts.entries())
        };
      });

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

    const resolvedMinPly = Number.isFinite(node.minPly) ? node.minPly : 0;
    const topOpeningName = openingAtPosition(fenKey)?.name;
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
      recentWins: node.recentWins,
      recentDraws: node.recentDraws,
      recentLosses: node.recentLosses,
      scorePct: node.visits > 0 ? round1((100 * (node.wins + 0.5 * node.draws)) / node.visits) : 50,
      ...(node.recentVisits > 0
        ? {
            recentScorePct: round1(
              (100 * (node.recentWins + 0.5 * node.recentDraws)) / node.recentVisits
            )
          }
        : {}),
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
      moves: sortedEdges,
      gameIds: node.gameIds,
      ...(node.lossSampleGameIds.length > 0 ? { lossSampleGameIds: node.lossSampleGameIds } : {}),
      ...(node.winSampleGameIds.length > 0 ? { winSampleGameIds: node.winSampleGameIds } : {})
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

const OPENING_SLUG_REPLACEMENTS: readonly (readonly [RegExp, string])[] = [
  [/\bO O O\b/g, "O-O-O"],
  [/\bO O\b/g, "O-O"],
  [/\bCaro Kann\b/gi, "Caro-Kann"],
  [/\bNimzo Indian\b/gi, "Nimzo-Indian"],
  [/\bBogo Indian\b/gi, "Bogo-Indian"],
  [/\bAlekhines\b/gi, "Alekhine's"],
  [/\bPetrovs\b/gi, "Petrov's"],
  [/\bPonzianis\b/gi, "Ponziani's"],
  [/\bRetis\b/gi, "Reti's"],
  [/\bBirds\b/gi, "Bird's"],
  [/\bLarsens\b/gi, "Larsen's"],
  [/\bOwens\b/gi, "Owen's"],
  [/\bQueens\b/g, "Queen's"],
  [/\bKings\b/g, "King's"]
];

/**
 * Normalizes raw Chess.com / Lichess PGN opening names into clean, human-readable titles:
 * - Strips embedded move-number continuations (e.g. `...4.d4 cxd4`, `3.exd5 Nxd5`, `with 1 e4 2.d4`).
 * - Restores apostrophes and hyphens lost in Chess.com ECO URL slugs (`Alekhines`, `Caro Kann`, `O O`).
 */
export function normalizeOpeningName(rawName: string): string {
  let cleaned = rawName.trim();
  if (!cleaned) return "";

  cleaned = cleaned
    .replace(/\s*\.\.\.\s*\d+\..*$/u, "")
    .replace(/\s+\bwith\s+\d+(?:\.|\s+)[KQRBN]?[a-h1-8x+=#-].*$/iu, "")
    .replace(/\s+\d+\.{1,3}\s*(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-?O(?:-?O)?).*$/u, "")
    .replace(/\s*\.\.\.+\s*$/u, "")
    .trim();

  for (const [pattern, replacement] of OPENING_SLUG_REPLACEMENTS) {
    cleaned = cleaned.replace(pattern, replacement);
  }

  cleaned = cleaned
    .replace(/\s{2,}/g, " ")
    .replace(/[\s:,\-–—]+$/u, "")
    .trim();

  return cleaned;
}

/**
 * Extracts the broad opening family from a normalized opening name (e.g.
 * `"Alekhine's Defense Scandinavian Variation"` -> `"Alekhine's Defense"`,
 * `"Sicilian Defense: Najdorf Variation"` -> `"Sicilian Defense"`).
 */
export function openingFamilyName(normalizedName: string): string {
  const beforeColon = normalizedName.split(":")[0]?.trim() || normalizedName;
  const familyMatch = beforeColon.match(
    /^(.+?\b(?:Defense|Defence|Opening|Game|Gambit|System|Attack|Countergambit|Tango))\b/i
  );
  if (familyMatch?.[1]) {
    return familyMatch[1].trim();
  }
  return beforeColon;
}

/**
 * Resolves a depth-appropriate opening display name for a repertoire tree node so:
 * - The starting position (`minPly === 0`) never borrows a single deep game's ECO title.
 * - Single-move roots (`minPly === 1`, e.g. `1. e4`) only show an opening name if >= 80% of games
 *   belong to the same opening family; otherwise they stay unlabeled so the move (`1. e4`) is shown.
 * - Shallow nodes (`minPly === 2..3`, e.g. `1. e4 Nf6`) collapse deep sub-variations to their
 *   opening family (`Alekhine's Defense`) rather than advertising an unplayed 6-ply sub-line.
 */
export function resolveNodeOpeningName(
  openings: ReadonlyMap<string, number>,
  minPly: number
): string | undefined {
  if (minPly <= 0 || openings.size === 0) {
    return undefined;
  }

  const normalizedCounts = new Map<string, number>();
  const familyCounts = new Map<string, number>();
  let totalCount = 0;

  for (const [raw, count] of openings.entries()) {
    const clean = normalizeOpeningName(raw);
    if (!clean) continue;
    normalizedCounts.set(clean, (normalizedCounts.get(clean) ?? 0) + count);
    const family = openingFamilyName(clean);
    if (family) {
      familyCounts.set(family, (familyCounts.get(family) ?? 0) + count);
    }
    totalCount += count;
  }

  if (totalCount === 0) {
    return undefined;
  }

  let topFamily: string | undefined;
  let topFamilyCount = 0;
  for (const [family, count] of familyCounts.entries()) {
    if (count > topFamilyCount) {
      topFamily = family;
      topFamilyCount = count;
    }
  }

  if (minPly === 1) {
    return topFamily && topFamilyCount / totalCount >= 0.8 ? topFamily : undefined;
  }

  if (minPly <= 3) {
    return topFamily && topFamilyCount / totalCount >= 0.55 ? topFamily : undefined;
  }

  let topSpecific: string | undefined;
  let topSpecificCount = 0;
  for (const [name, count] of normalizedCounts.entries()) {
    if (count > topSpecificCount) {
      topSpecific = name;
      topSpecificCount = count;
    }
  }
  if (topSpecific && (normalizedCounts.size === 1 || topSpecificCount / totalCount >= 0.5)) {
    return topSpecific;
  }
  return topFamily ?? topSpecific;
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
    if (prevTop.uci === currTop.uci) continue;
    if (shiftMagnitude < 0.35) continue;

    const currentScorePct =
      currTop.recentCount > 0
        ? round1((100 * (currTop.recentWins + 0.5 * currTop.recentDraws)) / currTop.recentCount)
        : currTop.scorePct;
    const prevOlderWins = Math.max(0, prevTop.wins - prevTop.recentWins);
    const prevOlderDraws = Math.max(0, prevTop.draws - prevTop.recentDraws);
    const previousScorePct =
      prevTop.olderCount > 0
        ? round1((100 * (prevOlderWins + 0.5 * prevOlderDraws)) / prevTop.olderCount)
        : prevTop.scorePct;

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
      currentScorePct,
      previousScorePct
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
 * Deduplicated by `fenKey` so transpositions never create duplicate rows.
 */
export function summarizeRepertoireMainLines(
  tree: OpeningRepertoireTree,
  maxLines = 8
): RepertoireMainLineSummary[] {
  const root = tree.nodes[tree.startFenKey];
  if (!root || tree.totalGames === 0) return [];

  const summariesByFen = new Map<string, RepertoireMainLineSummary>();
  const registerSummary = (summary: RepertoireMainLineSummary) => {
    const existing = summariesByFen.get(summary.fenKey);
    if (!existing || summary.visits > existing.visits) {
      summariesByFen.set(summary.fenKey, summary);
    }
  };

  if (tree.color === "w") {
    for (const first of root.moves) {
      if (first.count < Math.max(2, tree.totalGames * 0.03)) continue;
      const oppNode = tree.nodes[first.toFenKey];
      if (!oppNode) continue;
      for (const oppReply of oppNode.moves.slice(0, 6)) {
        if (oppReply.count < Math.max(2, tree.totalGames * 0.02)) continue;
        const userNode = tree.nodes[oppReply.toFenKey];
        const mainSecond = userNode?.moves[0];
        const targetNode = mainSecond ? tree.nodes[mainSecond.toFenKey] : userNode;
        if (!targetNode) continue;
        const recentSharePct =
          tree.recentGames > 0 ? round1((100 * targetNode.recentVisits) / tree.recentGames) : 0;
        const isAbandoned = tree.recentGames >= 15 && targetNode.recentVisits === 0 && targetNode.olderVisits >= 5;
        registerSummary({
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
    for (const whiteFirst of root.moves.slice(0, 5)) {
      if (whiteFirst.count < Math.max(2, tree.totalGames * 0.02)) continue;
      const blackNode = tree.nodes[whiteFirst.toFenKey];
      if (!blackNode) continue;
      for (const blackReply of blackNode.moves.slice(0, 3)) {
        if (blackReply.count < Math.max(2, blackNode.visits * 0.08)) continue;
        const afterNode = tree.nodes[blackReply.toFenKey];
        if (!afterNode) continue;
        const recentSharePct =
          tree.recentGames > 0 ? round1((100 * afterNode.recentVisits) / tree.recentGames) : 0;
        const isAbandoned =
          blackNode.recentVisits >= 8 && blackReply.recentCount === 0 && blackReply.olderCount >= 5;
        registerSummary({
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

  return [...summariesByFen.values()]
    .sort((a, b) => b.visits - a.visits || a.fenKey.localeCompare(b.fenKey))
    .slice(0, maxLines);
}

export interface RepertoireEvalTargetSelection {
  targets: RepertoireEvalTarget[];
  totalCandidates: number;
}

/**
 * Select a budgeted, priority-ordered list of unique FENs for Phase-2 local
 * Stockfish + Maia2 evaluation. Selects `(parent, child)` pairs together so
 * the classifier never receives orphaned half-pairs, includes ply >= 1 for
 * Black's move 1, prioritizes recent + underperforming nodes, and attaches
 * observed opponent replies so Maia2 can score both engine refutations and
 * actual opponent responses.
 */
export function selectRepertoireEvalTargetsWithMeta(
  tree: OpeningRepertoireTree,
  maxTargets = 200
): RepertoireEvalTargetSelection {
  interface CandidateBundle {
    parent: RepertoireEvalTarget;
    primaryChildren: RepertoireEvalTarget[];
    overflowChildren: RepertoireEvalTarget[];
    bundlePriority: number;
    isSharpCliff: boolean;
  }

  const bundles: CandidateBundle[] = [];
  const allCandidateKeys = new Set<string>();
  const baseline = tree.baselineScorePct;

  for (const node of Object.values(tree.nodes)) {
    if (!node.isUserTurn) continue;
    if (node.visits < 2 || node.minPly < 1 || node.minPly > 24) continue;

    // Skip dormant/abandoned positions when recent games exist
    const isDormant = tree.recentGames >= 15 && node.recentVisits === 0 && node.olderVisits >= 4;
    const recencyMultiplier = isDormant
      ? 0.2
      : 0.5 + (node.visits > 0 ? node.recentVisits / node.visits : 0);
    const deficitBoost = 1 + Math.max(0, baseline - node.scorePct) / 25;
    // Detect sharp win-rate cliffs (e.g. opponent gambits/traps like Alien Gambit where
    // score craters to <= 25% across >= 2-3 games) so they are NOT crowded out of the
    // initial eval budget by high-frequency normal mainlines.
    const isNodeSharpCliff =
      !isDormant &&
      ((node.visits >= 3 && node.scorePct <= Math.min(30, baseline - 20)) ||
        (node.visits >= 2 && node.scorePct <= Math.min(20, baseline - 25)));
    const nodeSharpBoost = isNodeSharpCliff ? (node.visits >= 3 ? 3.2 : 2.4) : 1.0;
    const parentPriority = round3(
      node.weightedVisits * recencyMultiplier * deficitBoost * nodeSharpBoost * 1.5
    );

    const needsMultiPv2 =
      node.visits >= 3 &&
      node.minPly >= 1 &&
      node.minPly <= 22 &&
      node.scorePct <= baseline - 10;

    const parentTarget: RepertoireEvalTarget = {
      fenKey: node.fenKey,
      fullFen: node.fullFen,
      color: tree.color,
      ply: node.minPly,
      visits: node.visits,
      isUserTurn: true,
      priority: parentPriority,
      ...(needsMultiPv2 ? { needsMultiPv2: true } : {})
    };
    allCandidateKeys.add(node.fenKey);

    const children: RepertoireEvalTarget[] = [];
    let hasSharpCliffEdge = false;
    for (const edge of node.moves) {
      if (edge.count < 2) continue;
      // If the user completely stopped playing this move in >=3 recent visits, deprioritize it
      const edgeRecovered = node.recentVisits >= 3 && edge.recentCount === 0;
      const edgeDeficitBoost = 1 + Math.max(0, baseline - edge.scorePct) / 20;
      const edgePlungeFromParent = node.scorePct - edge.scorePct;
      const isEdgeSharpCliff =
        !isDormant &&
        !edgeRecovered &&
        (edge.scorePct <= Math.min(25, baseline - 22) ||
          (edgePlungeFromParent >= 20 && edge.scorePct <= baseline - 15));
      if (isEdgeSharpCliff) {
        hasSharpCliffEdge = true;
      }
      const edgeSharpBoost = isEdgeSharpCliff ? (edge.count >= 3 ? 3.0 : 2.3) : 1.0;
      const edgePriority = round3(
        edge.weightedCount *
          (edgeRecovered ? 0.15 : recencyMultiplier) *
          edgeDeficitBoost *
          edgeSharpBoost *
          1.35
      );
      const childNode = tree.nodes[edge.toFenKey];
      const observedReplyUcis = childNode
        ? childNode.moves.slice(0, 6).map((m) => m.uci)
        : undefined;

      children.push({
        fenKey: edge.toFenKey,
        fullFen: edge.toFullFen,
        color: tree.color,
        ply: node.minPly + 1,
        visits: edge.count,
        isUserTurn: false,
        priority: edgePriority,
        parentFenKeys: [node.fenKey],
        ...(observedReplyUcis && observedReplyUcis.length > 0 ? { observedReplyUcis } : {})
      });
      allCandidateKeys.add(edge.toFenKey);
    }

    children.sort((a, b) => b.priority - a.priority || b.visits - a.visits);
    const maxChildPriority = children[0]?.priority ?? 0;
    bundles.push({
      parent: parentTarget,
      primaryChildren: children.slice(0, 3),
      overflowChildren: children.slice(3),
      bundlePriority: Math.max(parentPriority, maxChildPriority),
      isSharpCliff: isNodeSharpCliff || hasSharpCliffEdge
    });
  }

  bundles.sort(
    (a, b) =>
      b.bundlePriority - a.bundlePriority ||
      b.parent.visits - a.parent.visits ||
      a.parent.fenKey.localeCompare(b.parent.fenKey)
  );

  const selected = new Map<string, RepertoireEvalTarget>();
  const addChildTarget = (child: RepertoireEvalTarget, budgetCap: number): void => {
    if (selected.size >= budgetCap) return;
    const existing = selected.get(child.fenKey);
    if (!existing) {
      selected.set(child.fenKey, child);
    } else {
      const mergedReplies =
        existing.observedReplyUcis || child.observedReplyUcis
          ? Array.from(
              new Set([...(existing.observedReplyUcis ?? []), ...(child.observedReplyUcis ?? [])])
            )
          : undefined;
      const mergedParents =
        existing.parentFenKeys || child.parentFenKeys
          ? Array.from(
              new Set([...(existing.parentFenKeys ?? []), ...(child.parentFenKeys ?? [])])
            )
          : undefined;
      selected.set(child.fenKey, {
        ...existing,
        priority: Math.max(existing.priority, child.priority),
        ...(mergedReplies && mergedReplies.length > 0 ? { observedReplyUcis: mergedReplies } : {}),
        ...(mergedParents && mergedParents.length > 0 ? { parentFenKeys: mergedParents } : {})
      });
    }
  };
  const addBundleToSelected = (bundle: CandidateBundle, budgetCap: number): void => {
    if (selected.size >= budgetCap) return;
    const needParent = !selected.has(bundle.parent.fenKey);
    const firstChild = bundle.primaryChildren[0];
    const needFirstChild = firstChild ? !selected.has(firstChild.fenKey) : false;
    const minPairCost = (needParent ? 1 : 0) + (needFirstChild ? 1 : 0);

    // Ensure at least the parent + primary child fit together when pairing
    if (selected.size + minPairCost > budgetCap && needParent && needFirstChild) {
      return;
    }

    if (needParent && selected.size < budgetCap) {
      selected.set(bundle.parent.fenKey, bundle.parent);
    }
    for (const child of bundle.primaryChildren) {
      if (selected.size >= budgetCap) break;
      addChildTarget(child, budgetCap);
    }
  };

  // Reserve up to 30% of the budget for sharp win-rate-cliff traps/blunders first so low-frequency
  // high-damage traps (e.g. Alien Gambit) are guaranteed engine coverage in large libraries.
  const sharpReserveCap = Math.min(maxTargets, Math.floor(maxTargets * 0.3));
  for (const bundle of bundles) {
    if (selected.size >= sharpReserveCap) break;
    if (bundle.isSharpCliff) {
      addBundleToSelected(bundle, sharpReserveCap);
    }
  }
  for (const bundle of bundles) {
    if (selected.size >= maxTargets) break;
    addBundleToSelected(bundle, maxTargets);
  }
  // Fill any remaining budget (e.g. Deep Scan) with 4th+ children so 100% of `totalCandidates`
  // are reachable and coverage can always reach N / N cleanly.
  if (selected.size < maxTargets) {
    for (const bundle of bundles) {
      if (selected.size >= maxTargets) break;
      for (const child of bundle.overflowChildren) {
        if (selected.size >= maxTargets) break;
        addChildTarget(child, maxTargets);
      }
    }
  }

  return {
    targets: [...selected.values()],
    totalCandidates: allCandidateKeys.size
  };
}

export function selectRepertoireEvalTargets(
  tree: OpeningRepertoireTree,
  maxTargets = 200
): RepertoireEvalTarget[] {
  return selectRepertoireEvalTargetsWithMeta(tree, maxTargets).targets;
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

const subtreeFindingSummaryCache = new WeakMap<
  OpeningRepertoireTree,
  WeakMap<object, Record<string, RepertoireSubtreeSummary>>
>();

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
  > &
    Partial<Pick<ColorRepertoireAnalysis, "resolvedHabits" | "dismissedFindings">>
): Record<string, RepertoireSubtreeSummary> {
  const byAnalysis = subtreeFindingSummaryCache.get(tree);
  const cached = byAnalysis?.get(analysis);
  if (cached) {
    return cached;
  }

  const resolvedHabits = analysis.resolvedHabits ?? [];
  const dismissedFindings = analysis.dismissedFindings ?? [];
  const hasAnyFindings =
    analysis.activeLeaks.length > 0 ||
    analysis.practicalBlindSpots.length > 0 ||
    analysis.workingTraps.length > 0 ||
    analysis.coreStrengths.length > 0 ||
    resolvedHabits.length > 0 ||
    dismissedFindings.length > 0;
  if (!hasAnyFindings) {
    const empty: Record<string, RepertoireSubtreeSummary> = {};
    let treeMap = byAnalysis;
    if (!treeMap) {
      treeMap = new WeakMap();
      subtreeFindingSummaryCache.set(tree, treeMap);
    }
    treeMap.set(analysis, empty);
    return empty;
  }

  const parentsByChild = new Map<string, string[]>();
  const needsPropagation =
    analysis.activeLeaks.length > 0 ||
    analysis.practicalBlindSpots.length > 0 ||
    analysis.workingTraps.length > 0;
  if (needsPropagation) {
    for (const node of Object.values(tree.nodes)) {
      for (const edge of node.moves) {
        let list = parentsByChild.get(edge.toFenKey);
        if (!list) {
          list = [];
          parentsByChild.set(edge.toFenKey, list);
        }
        list.push(node.fenKey);
      }
    }
  }

  const leakIdsByFen = new Map<string, Set<string>>();
  const blindSpotIdsByFen = new Map<string, Set<string>>();
  const trapIdsByFen = new Map<string, Set<string>>();
  const directFindingByFen = new Map<string, RepertoireFinding>();
  const touchedFens = new Set<string>();

  const registerDirect = (finding: RepertoireFinding) => {
    touchedFens.add(finding.fenKey);
    const existing = directFindingByFen.get(finding.fenKey);
    const rank = (f: RepertoireFinding) =>
      f.dismissedFromQuadrant !== undefined
        ? -1
        : f.quadrant === "active_leak"
          ? 4
          : f.quadrant === "practical_blind_spot"
            ? 3
            : f.quadrant === "working_trap"
              ? 2
              : f.quadrant === "core_strength"
                ? 1
                : 0;
    if (
      !existing ||
      rank(finding) > rank(existing) ||
      (rank(finding) === rank(existing) && finding.priorityScore > existing.priorityScore)
    ) {
      directFindingByFen.set(finding.fenKey, finding);
    }
  };

  const propagateUp = (startFen: string, id: string, bucket: Map<string, Set<string>>) => {
    const visited = new Set<string>([startFen]);
    const queue = [startFen];
    let head = 0;
    while (head < queue.length) {
      const current = queue[head++]!;
      touchedFens.add(current);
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
  for (const f of resolvedHabits) {
    registerDirect(f);
  }
  for (const f of dismissedFindings) {
    registerDirect(f);
  }

  const result: Record<string, RepertoireSubtreeSummary> = {};
  for (const fenKey of touchedFens) {
    if (!tree.nodes[fenKey]) continue;
    const activeLeaks = leakIdsByFen.get(fenKey)?.size ?? 0;
    const blindSpots = blindSpotIdsByFen.get(fenKey)?.size ?? 0;
    const workingTraps = trapIdsByFen.get(fenKey)?.size ?? 0;
    const directFinding = directFindingByFen.get(fenKey);
    if (activeLeaks > 0 || blindSpots > 0 || workingTraps > 0 || directFinding) {
      result[fenKey] = {
        activeLeaks,
        blindSpots,
        workingTraps,
        ...(directFinding ? { directFinding } : {})
      };
    }
  }
  let treeMap = byAnalysis;
  if (!treeMap) {
    treeMap = new WeakMap();
    subtreeFindingSummaryCache.set(tree, treeMap);
  }
  treeMap.set(analysis, result);
  return result;
}
