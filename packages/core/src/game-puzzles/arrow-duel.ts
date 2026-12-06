/*
 * Adapted from Chessticize/chessticize-worker, lychee-org/retagger, and lichess-org/puzzler.
 * Original work Copyright 2020 lichess.org
 * Forked work Copyright 2023 lychee-org
 * Modified work Copyright 2024-2026 chessticize.com
 * Licensed under the MIT License.
 */

import { Chess } from "chess.js";
import type { EngineAnalysisLine } from "../engine-analysis.ts";
import {
  normalizeUci,
  parseUciMove,
  relativeScoreToCp,
  scoreForPov,
  tryPlayUci,
  winChances
} from "./score.ts";
import type {
  ExtractedArrowDuelMeta,
  PuzzleExtractionEngine,
  SearchLimitConfig
} from "./types.ts";

export const ARROW_DUEL_MIN_BEST_CP = -150;
export const ARROW_DUEL_MIN_CP_SWING = 200;
export const ARROW_DUEL_MIN_WIN_CHANCE_SWING = 0.35;
export const ARROW_DUEL_DECISIVE_WIN_CHANCE_SWING = 0.45;
export const ARROW_DUEL_MAX_STILL_WINNING_BLUNDER_CP = 200;
export const ARROW_DUEL_DECISIVE_LOSING_BLUNDER_CP = -200;
export const ARROW_DUEL_THROWN_WIN_BEST_CP = 300;
export const ARROW_DUEL_THROWN_WIN_MAX_BLUNDER_CP = 150;
export const ARROW_DUEL_LARGE_SWING_CP = 350;
export const ARROW_DUEL_BOUNDARY_RECHECK_MAX_GAP_CP = 450;
export const ARROW_DUEL_MATE_SCORE = 10000;
export const ARROW_DUEL_MAX_RAW_PV_PLIES = 10;
export const ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES = 7;
const ARROW_DUEL_UNRESOLVED_PAYOFF_EXTENSION_PLIES = 2;
const MAX_PV_CONTINUATION_SEARCHES = 3;

export const DEFAULT_ARROW_DUEL_LIMIT: SearchLimitConfig = {
  depth: 18,
  nodes: 500_000
};

export interface VerifyArrowDuelPairParams {
  engine: PuzzleExtractionEngine;
  decisionFen: string;
  blunderMove: string;
  expectedUserColor?: "w" | "b";
  limit?: SearchLimitConfig;
  maxPunishmentPlies?: number;
  /** Optional already-computed top line on `decisionFen` at `limit` to avoid redundant deep search. */
  precomputedBestLine?: EngineAnalysisLine;
  /** Optional already-computed top refutation line on `fenAfterBlunder` at `limit` to avoid redundant deep search. */
  precomputedAfterBlunderLine?: EngineAnalysisLine;
  /** Optional already-computed refutation PV on `fenAfterBlunder` at `limit` to avoid redundant TT-clearing search. */
  precomputedAfterBlunderPv?: readonly string[];
  signal?: AbortSignal;
}

export type ArrowDuelRejectionReason =
  | "invalid"
  | "best_equals_blunder"
  | "best_already_losing"
  | "blunder_still_winning"
  | "insufficient_swing"
  | "recheck_failed";

export type VerifyArrowDuelPairDetailedResult =
  | { duel: ExtractedArrowDuelMeta }
  | { duel: null; rejectionReason: ArrowDuelRejectionReason };

function synthesizeBlunderLineFromAfterReply(
  blunderMove: string,
  mover: "w" | "b",
  afterLine: EngineAnalysisLine
): EngineAnalysisLine {
  const afterScore = afterLine.score;
  const score =
    afterScore.kind === "mate"
      ? {
          kind: "mate" as const,
          whiteMate: afterScore.whiteMate,
          sideToMoveMate: mover === "w" ? afterScore.whiteMate : -afterScore.whiteMate
        }
      : {
          kind: "cp" as const,
          whiteCentipawns: afterScore.whiteCentipawns,
          sideToMoveCentipawns:
            mover === "w" ? afterScore.whiteCentipawns : -afterScore.whiteCentipawns
        };
  const replyPv = afterLine.pv.length > 0 ? afterLine.pv : afterLine.move ? [afterLine.move] : [];
  return {
    move: blunderMove,
    pv: [blunderMove, ...replyPv],
    multipv: 1,
    depth: afterLine.depth,
    ...(afterLine.nodes !== undefined ? { nodes: afterLine.nodes } : {}),
    score
  };
}

/**
 * Verifies an Arrow Duel `(bestMove, blunderMove)` pair on the exact decision FEN
 * where it is the user's turn, enforcing worker/server caliber thresholds and
 * capturing the opponent's refutation PV (`punishmentLine`) after `blunderMove`.
 */
export async function verifyArrowDuelPair(
  params: VerifyArrowDuelPairParams
): Promise<ExtractedArrowDuelMeta | null> {
  const result = await verifyArrowDuelPairDetailed(params);
  return result.duel;
}

export async function verifyArrowDuelPairDetailed(
  params: VerifyArrowDuelPairParams
): Promise<VerifyArrowDuelPairDetailedResult> {
  const { engine, decisionFen, expectedUserColor, signal } = params;
  const limit = params.limit ?? DEFAULT_ARROW_DUEL_LIMIT;

  let board: Chess;
  try {
    board = new Chess(decisionFen);
  } catch {
    return { duel: null, rejectionReason: "invalid" };
  }

  if (board.isGameOver()) {
    return { duel: null, rejectionReason: "invalid" };
  }

  const mover = board.turn();
  if (expectedUserColor !== undefined && mover !== expectedUserColor) {
    return { duel: null, rejectionReason: "invalid" };
  }

  const normalizedBlunder = normalizeUci(params.blunderMove);
  const parsedBlunder = parseUciMove(normalizedBlunder);
  if (!parsedBlunder) {
    return { duel: null, rejectionReason: "invalid" };
  }
  const blunderOriginPiece = board.get(parsedBlunder.from);
  if (!blunderOriginPiece || blunderOriginPiece.color !== mover) {
    return { duel: null, rejectionReason: "invalid" };
  }

  const blunderCheckBoard = new Chess(decisionFen);
  const playedBlunder = tryPlayUci(blunderCheckBoard, normalizedBlunder);
  if (!playedBlunder) {
    return { duel: null, rejectionReason: "invalid" };
  }

  const bestLine =
    params.precomputedBestLine ??
    pickTopLine(
      await engine.analyze({
        fen: decisionFen,
        ...limit,
        multiPv: 1,
        priority: "batch",
        ...(signal !== undefined ? { signal } : {})
      })
    );
  if (!bestLine) {
    return { duel: null, rejectionReason: "invalid" };
  }

  const normalizedBest = normalizeUci(bestLine.move);
  const parsedBest = parseUciMove(normalizedBest);
  if (!parsedBest) {
    return { duel: null, rejectionReason: "invalid" };
  }
  const bestOriginPiece = board.get(parsedBest.from);
  if (!bestOriginPiece || bestOriginPiece.color !== mover) {
    return { duel: null, rejectionReason: "invalid" };
  }
  const bestCheckBoard = new Chess(decisionFen);
  if (!tryPlayUci(bestCheckBoard, normalizedBest)) {
    return { duel: null, rejectionReason: "invalid" };
  }

  if (normalizedBest === normalizedBlunder) {
    return { duel: null, rejectionReason: "best_equals_blunder" };
  }

  // Fast-reject already-losing decision positions BEFORE spending a second deep search on `blunderMove`.
  const preBestCp = relativeScoreToCp(scoreForPov(bestLine.score, mover), ARROW_DUEL_MATE_SCORE);
  if (preBestCp < ARROW_DUEL_MIN_BEST_CP) {
    return { duel: null, rejectionReason: "best_already_losing" };
  }

  let blunderLine: EngineAnalysisLine | undefined;
  if (params.precomputedAfterBlunderLine && !blunderCheckBoard.isGameOver()) {
    blunderLine = synthesizeBlunderLineFromAfterReply(
      normalizedBlunder,
      mover,
      params.precomputedAfterBlunderLine
    );
  } else {
    const blunderLines = await engine.analyze({
      fen: decisionFen,
      ...limit,
      multiPv: 1,
      searchMoves: [normalizedBlunder],
      priority: "batch",
      ...(signal !== undefined ? { signal } : {})
    });
    blunderLine = pickLineForMove(blunderLines, normalizedBlunder);
  }
  if (!blunderLine) {
    return { duel: null, rejectionReason: "invalid" };
  }

  let verifiedBestLine = bestLine;
  let verifiedBlunderLine = blunderLine;

  const passesStrictArrowDuelOutcome = (bCp: number, blCp: number): boolean =>
    blCp <= ARROW_DUEL_DECISIVE_LOSING_BLUNDER_CP ||
    (bCp >= ARROW_DUEL_THROWN_WIN_BEST_CP && blCp <= ARROW_DUEL_THROWN_WIN_MAX_BLUNDER_CP) ||
    bCp - blCp >= ARROW_DUEL_LARGE_SWING_CP;

  const evaluateArrowDuelThresholds = (
    bLine: EngineAnalysisLine,
    blLine: EngineAnalysisLine
  ): ArrowDuelRejectionReason | null => {
    const bScore = scoreForPov(bLine.score, mover);
    const blScore = scoreForPov(blLine.score, mover);
    const bCp = relativeScoreToCp(bScore, ARROW_DUEL_MATE_SCORE);
    const blCp = relativeScoreToCp(blScore, ARROW_DUEL_MATE_SCORE);
    const wcGap = winChances(bScore) - winChances(blScore);
    if (bCp < ARROW_DUEL_MIN_BEST_CP) return "best_already_losing";
    if (blCp >= ARROW_DUEL_MAX_STILL_WINNING_BLUNDER_CP) return "blunder_still_winning";
    if (bCp - blCp < ARROW_DUEL_MIN_CP_SWING) return "insufficient_swing";
    if (wcGap < ARROW_DUEL_MIN_WIN_CHANCE_SWING) return "insufficient_swing";
    if (
      passesStrictArrowDuelOutcome(bCp, blCp) ||
      wcGap >= ARROW_DUEL_DECISIVE_WIN_CHANCE_SWING
    ) {
      return null;
    }
    return "insufficient_swing";
  };

  const initialRejection = evaluateArrowDuelThresholds(verifiedBestLine, verifiedBlunderLine);
  if (initialRejection !== null) {
    return { duel: null, rejectionReason: initialRejection };
  }

  // Matched-budget deeper recheck on two fragile boundary regimes:
  // 1) Losing-boundary duels (`initialBestCp <= 0` with gap < 450cp) where shallow noise can invert arrows.
  // 2) Marginal duels admitted solely via the 0.45 win-chance swing branch (not strict outcome thresholds).
  const initialBestCp = relativeScoreToCp(scoreForPov(verifiedBestLine.score, mover), ARROW_DUEL_MATE_SCORE);
  const initialBlunderCp = relativeScoreToCp(scoreForPov(verifiedBlunderLine.score, mover), ARROW_DUEL_MATE_SCORE);
  const needsBoundaryRecheck =
    (initialBestCp <= 0 &&
      initialBestCp - initialBlunderCp < ARROW_DUEL_BOUNDARY_RECHECK_MAX_GAP_CP) ||
    !passesStrictArrowDuelOutcome(initialBestCp, initialBlunderCp);
  if (needsBoundaryRecheck) {
    const recheckLimit: SearchLimitConfig = {
      ...(limit.depth !== undefined ? { depth: Math.max(20, limit.depth + 4) } : {}),
      ...(limit.nodes !== undefined ? { nodes: Math.max(500_000, limit.nodes * 2) } : {}),
      ...(limit.movetimeMs !== undefined ? { movetimeMs: limit.movetimeMs * 2 } : {})
    };
    const pairLines = await engine.analyze({
      fen: decisionFen,
      ...recheckLimit,
      multiPv: 2,
      searchMoves: [normalizedBest, normalizedBlunder],
      priority: "batch",
      ...(signal !== undefined ? { signal } : {})
    });
    let recheckedBest = pairLines.find((l) => normalizeUci(l.move) === normalizedBest);
    let recheckedBlunder = pairLines.find((l) => normalizeUci(l.move) === normalizedBlunder);
    if (!recheckedBest) {
      const soloBest = await engine.analyze({
        fen: decisionFen,
        ...recheckLimit,
        multiPv: 1,
        searchMoves: [normalizedBest],
        priority: "batch",
        ...(signal !== undefined ? { signal } : {})
      });
      recheckedBest = soloBest.find((l) => normalizeUci(l.move) === normalizedBest);
    }
    if (!recheckedBlunder) {
      const soloBlunder = await engine.analyze({
        fen: decisionFen,
        ...recheckLimit,
        multiPv: 1,
        searchMoves: [normalizedBlunder],
        priority: "batch",
        ...(signal !== undefined ? { signal } : {})
      });
      recheckedBlunder = soloBlunder.find((l) => normalizeUci(l.move) === normalizedBlunder);
    }
    if (!recheckedBest || !recheckedBlunder) {
      return { duel: null, rejectionReason: "recheck_failed" };
    }
    verifiedBestLine = recheckedBest;
    verifiedBlunderLine = recheckedBlunder;
    const recheckRejection = evaluateArrowDuelThresholds(verifiedBestLine, verifiedBlunderLine);
    if (recheckRejection !== null) {
      return { duel: null, rejectionReason: recheckRejection };
    }
  }

  const bestEvalWhite = relativeScoreToCp(scoreForPov(verifiedBestLine.score, "w"), ARROW_DUEL_MATE_SCORE);
  const blunderEvalWhite = relativeScoreToCp(scoreForPov(verifiedBlunderLine.score, "w"), ARROW_DUEL_MATE_SCORE);
  const maxPunishmentPlies = Math.max(
    1,
    Math.floor(params.maxPunishmentPlies ?? ARROW_DUEL_MAX_RAW_PV_PLIES)
  );
  let punishmentLine = extractLegalPunishmentLine(
    blunderCheckBoard.fen(),
    normalizedBlunder,
    verifiedBlunderLine.pv,
    maxPunishmentPlies
  );
  if (
    punishmentLine.length < 5 &&
    params.precomputedAfterBlunderPv &&
    params.precomputedAfterBlunderPv.length > 0 &&
    !blunderCheckBoard.isGameOver()
  ) {
    const precomputedLine = extractLegalPunishmentLine(
      blunderCheckBoard.fen(),
      "",
      params.precomputedAfterBlunderPv,
      maxPunishmentPlies
    );
    if (precomputedLine.length > punishmentLine.length) {
      punishmentLine = precomputedLine;
    }
  }
  // If `searchMoves` from `decisionFen` returned a TT-truncated short PV (< 5 plies)
  // while the game continues after the blunder, search directly from `blunderCheckBoard`
  // WITHOUT sending `newGame: true` so transposition table warmth is preserved across the game.
  if (
    punishmentLine.length < 5 &&
    !blunderCheckBoard.isGameOver() &&
    !hasSettledTacticalPayoff(blunderCheckBoard.fen(), punishmentLine)
  ) {
    const replyLines = await engine.analyze({
      fen: blunderCheckBoard.fen(),
      ...limit,
      multiPv: 1,
      priority: "batch",
      ...(signal !== undefined ? { signal } : {})
    });
    const replyLine = pickTopLine(replyLines);
    if (replyLine) {
      const freshLine = extractLegalPunishmentLine(
        blunderCheckBoard.fen(),
        "",
        replyLine.pv.length > 0 ? replyLine.pv : [replyLine.move],
        maxPunishmentPlies
      );
      if (freshLine.length > punishmentLine.length) {
        punishmentLine = freshLine;
      }
    }
  }
  const finalBlunderCp = relativeScoreToCp(
    scoreForPov(verifiedBlunderLine.score, mover),
    ARROW_DUEL_MATE_SCORE
  );
  const punishingSide = blunderCheckBoard.turn();
  const baselineMat = materialBalanceFor(blunderCheckBoard, punishingSide);
  const tacticalTargetCap = Math.min(maxPunishmentPlies, ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES);
  let extraSearches = 0;
  while (
    punishmentLine.length > 0 &&
    punishmentLine.length < maxPunishmentPlies &&
    extraSearches < MAX_PV_CONTINUATION_SEARCHES
  ) {
    // Trim-before-extend: if the existing PV already proves a decisive tactical payoff
    // (checkmate or >= +2 settled pawns) within the tactical display cap, stop extending.
    if (hasSettledTacticalPayoff(blunderCheckBoard.fen(), punishmentLine)) {
      break;
    }
    const tailState = replayMoveSequence(blunderCheckBoard.fen(), punishmentLine);
    if (!tailState || tailState.board.isGameOver()) {
      break;
    }
    const endsOnDefenderMove = punishmentLine.length % 2 === 0;
    const hasImmediateRecapture = tailState.lastMove
      ? tailState.board
          .moves({ verbose: true })
          .some((candidate) => candidate.to === tailState.lastMove!.to && Boolean(candidate.captured))
      : false;
    const matGainSoFar = materialBalanceFor(tailState.board, punishingSide) - baselineMat;
    if (punishmentLine.length >= tacticalTargetCap && matGainSoFar >= 2 && !endsOnDefenderMove) {
      break;
    }
    // Only extend quiet pushes (e.g. unstoppable passed pawns) when the blunder is genuinely losing,
    // never on thrown-win duels hovering around 0.00 where continuation drifts into aimless checks.
    const unresolvedQuietPush =
      finalBlunderCp <= -150 && punishmentLine.length <= 5 && matGainSoFar < 2;
    const endsInTacticalTension =
      punishmentLine.length === 1 ||
      Boolean(tailState.lastMove?.captured) ||
      tailState.board.inCheck() ||
      hasImmediateRecapture ||
      unresolvedQuietPush;
    if (!endsOnDefenderMove && !endsInTacticalTension) {
      break;
    }
    extraSearches += 1;
    const contLines = await engine.analyze({
      fen: tailState.board.fen(),
      ...limit,
      multiPv: 1,
      priority: "batch",
      ...(signal !== undefined ? { signal } : {})
    });
    const contLine = pickTopLine(contLines);
    if (!contLine) {
      break;
    }
    const continuation = extractLegalPunishmentLine(
      tailState.board.fen(),
      "",
      contLine.pv.length > 0 ? contLine.pv : [contLine.move],
      maxPunishmentPlies - punishmentLine.length
    );
    if (continuation.length === 0) {
      break;
    }
    punishmentLine = [...punishmentLine, ...continuation];
  }

  return {
    duel: {
      bestMove: normalizedBest,
      blunderMove: normalizedBlunder,
      bestEvalWhite,
      blunderEvalWhite,
      punishmentLine,
      decisionFen
    }
  };
}

function hasSettledTacticalPayoff(fenAfterBlunder: string, line: readonly string[]): boolean {
  if (line.length === 0) {
    return false;
  }
  const trimmed = trimPunishmentLineToTacticalPayoff(
    fenAfterBlunder,
    line,
    ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES
  );
  if (trimmed.length === 0) {
    return false;
  }
  const replayed = replayMoveSequence(fenAfterBlunder, trimmed);
  if (!replayed) {
    return false;
  }
  if (replayed.board.isCheckmate()) {
    return true;
  }
  if (replayed.board.inCheck()) {
    return false;
  }
  // Check whether the defender has an immediate recapture on the last destination square.
  if (
    replayed.lastMove &&
    replayed.board
      .moves({ verbose: true })
      .some((candidate) => candidate.to === replayed.lastMove!.to && Boolean(candidate.captured))
  ) {
    return false;
  }
  let startBoard: Chess;
  try {
    startBoard = new Chess(fenAfterBlunder);
  } catch {
    return false;
  }
  const punishingSide = startBoard.turn();
  const gain =
    materialBalanceFor(replayed.board, punishingSide) -
    materialBalanceFor(startBoard, punishingSide);
  return gain >= 2;
}

function pickTopLine(lines: readonly EngineAnalysisLine[]): EngineAnalysisLine | undefined {
  if (lines.length === 0) {
    return undefined;
  }
  return [...lines].sort((a, b) => a.multipv - b.multipv)[0];
}

function pickLineForMove(
  lines: readonly EngineAnalysisLine[],
  expectedMove: string
): EngineAnalysisLine | undefined {
  const normalizedExpected = normalizeUci(expectedMove);
  const exact = lines.find((line) => normalizeUci(line.move) === normalizedExpected);
  return exact ?? pickTopLine(lines);
}

function extractLegalPunishmentLine(
  fenAfterBlunder: string,
  blunderMove: string,
  pv: readonly string[],
  maxPlies: number
): string[] {
  if (pv.length === 0 || maxPlies <= 0) {
    return [];
  }
  const normalizedPv = pv.map(normalizeUci).filter((move) => move.length >= 4);
  const candidateTail =
    normalizedPv[0] === normalizeUci(blunderMove) ? normalizedPv.slice(1) : normalizedPv;

  const board = new Chess(fenAfterBlunder);
  const legalLine: string[] = [];
  for (const move of candidateTail) {
    if (legalLine.length >= maxPlies) {
      break;
    }
    const played = tryPlayUci(board, move);
    if (!played) {
      break;
    }
    legalLine.push(move);
  }
  return legalLine;
}

const PIECE_MATERIAL_VALUES: Readonly<Record<string, number>> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0
};

function materialBalanceFor(board: Chess, side: "w" | "b"): number {
  let balance = 0;
  for (const rank of board.board()) {
    for (const square of rank) {
      if (!square) {
        continue;
      }
      const value = PIECE_MATERIAL_VALUES[square.type] ?? 0;
      balance += square.color === side ? value : -value;
    }
  }
  return balance;
}

function replayMoveSequence(
  startFen: string,
  moves: readonly string[]
): { board: Chess; lastMove: ReturnType<Chess["move"]> | null } | null {
  try {
    const board = new Chess(startFen);
    let lastMove: ReturnType<Chess["move"]> | null = null;
    for (const raw of moves) {
      const parsed = parseUciMove(normalizeUci(raw));
      if (!parsed) {
        return null;
      }
      lastMove = board.move({
        from: parsed.from,
        to: parsed.to,
        ...(parsed.promotion ? { promotion: parsed.promotion } : {})
      });
      if (!lastMove) {
        return null;
      }
    }
    return { board, lastMove };
  } catch {
    return null;
  }
}

/**
 * Trim a raw Stockfish refutation PV after `blunderMove` to the tactical payoff:
 * - Always keeps at least ply 1 (the opponent's immediate punishing reply).
 * - Measures material gain relative to `fenAfterBlunder` (immediately after the blunder, before
 *   the punishment begins) so capturing blunders like `Ne2+ -> Kf2 Re7 Rxe2` still see the won piece.
 * - Evaluates each punisher ply (`1, 3, 5, 7, ...`) by its immediate post-exchange settled gain
 *   (`min(gain[i], gain[i+1])` if the defender immediately recaptures, else `gain[i]`), which is
 *   immune to unrelated queen trades occurring later in the PV.
 * - Runs through forced checkmate if mate occurs within `maxPlies`.
 * - Never leaves a sacrifice unresolved (`settledGain[0] < 0`, e.g. `Bxf7+ Kxf7 Ne5+ Ke8 Qxg4`).
 * - Stops extending once a clear tactical gain (>= 2 pawns) is locked in unless a subsequent ply
 *   produces a meaningful additional gain (>= +2 pawns, e.g. winning an exchange, piece, or promotion).
 */
export function trimPunishmentLineToTacticalPayoff(
  fenAfterBlunder: string,
  fullLine: readonly string[],
  maxPlies = ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES
): string[] {
  const effectiveMax = Math.max(1, Math.floor(maxPlies));
  const oddCap = effectiveMax % 2 === 1 ? effectiveMax : Math.max(1, effectiveMax - 1);
  if (fullLine.length === 0) {
    return [];
  }

  let board: Chess;
  try {
    board = new Chess(fenAfterBlunder);
  } catch {
    return [];
  }

  const punishingSide = board.turn();
  const baselineMaterial = materialBalanceFor(board, punishingSide);

  const played: Array<{
    uci: string;
    isCapture: boolean;
    isPromotion: boolean;
    isCheckmate: boolean;
    materialGain: number;
  }> = [];

  const extendedOddCap =
    oddCap >= ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES
      ? oddCap + ARROW_DUEL_UNRESOLVED_PAYOFF_EXTENSION_PLIES
      : oddCap;

  for (const rawMove of fullLine) {
    // Allow one lookahead ply beyond `extendedOddCap` so we can detect immediate recaptures.
    if (played.length >= extendedOddCap + 1) {
      break;
    }
    const uci = normalizeUci(rawMove);
    const parsed = parseUciMove(uci);
    if (!parsed) {
      break;
    }
    let moveResult: ReturnType<Chess["move"]> | null = null;
    try {
      moveResult = board.move({
        from: parsed.from,
        to: parsed.to,
        ...(parsed.promotion ? { promotion: parsed.promotion } : {})
      });
    } catch {
      moveResult = null;
    }
    if (!moveResult) {
      break;
    }
    played.push({
      uci,
      isCapture: Boolean(moveResult.captured),
      isPromotion: Boolean(moveResult.promotion),
      isCheckmate: board.isCheckmate(),
      materialGain: materialBalanceFor(board, punishingSide) - baselineMaterial
    });
  }

  if (played.length === 0) {
    return [];
  }

  const maxOppIndex = Math.min(played.length, oddCap);

  // If checkmate occurs on any punisher ply within the cap, demonstrate through mate.
  for (let i = 0; i < maxOppIndex; i += 2) {
    if (played[i]!.isCheckmate) {
      return played.slice(0, i + 1).map((step) => step.uci);
    }
  }

  const settledGainAt = (oppIndex: number): number => {
    const oppStep = played[oppIndex]!;
    const replyStep = played[oppIndex + 1];
    if (replyStep && replyStep.isCapture) {
      return Math.min(oppStep.materialGain, replyStep.materialGain);
    }
    return oppStep.materialGain;
  };

  let bestEndIndex = 1;
  let bestSettledGain = settledGainAt(0);

  for (let i = 2; i < maxOppIndex; i += 2) {
    const candidateGain = settledGainAt(i);
    const shouldExtend =
      bestSettledGain >= 2
        ? candidateGain >= bestSettledGain + 2
        : candidateGain > bestSettledGain;
    if (shouldExtend) {
      bestSettledGain = candidateGain;
      bestEndIndex = i + 1;
    }
  }

  // If no decisive payoff (>= +2 pawns) occurred within the standard 7-ply cap (e.g. a
  // passed-pawn race with a tempo move delaying promotion to ply 9), extend up to `extendedOddCap`
  // ONLY when those extra plies directly deliver checkmate or pawn promotion.
  if (bestSettledGain < 2 && extendedOddCap > oddCap) {
    const maxExtendedIndex = Math.min(played.length, extendedOddCap);
    for (let i = maxOppIndex + (maxOppIndex % 2); i < maxExtendedIndex; i += 2) {
      if (played[i]!.isCheckmate || played[i]!.isPromotion) {
        return played.slice(0, i + 1).map((step) => step.uci);
      }
    }
  }

  return played.slice(0, bestEndIndex).map((step) => step.uci);
}
