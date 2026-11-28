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
export const ARROW_DUEL_MAX_STILL_WINNING_BLUNDER_CP = 200;
export const ARROW_DUEL_DECISIVE_LOSING_BLUNDER_CP = -200;
export const ARROW_DUEL_THROWN_WIN_BEST_CP = 300;
export const ARROW_DUEL_THROWN_WIN_MAX_BLUNDER_CP = 150;
export const ARROW_DUEL_LARGE_SWING_CP = 350;
export const ARROW_DUEL_MATE_SCORE = 10000;
export const ARROW_DUEL_MAX_RAW_PV_PLIES = 8;
export const ARROW_DUEL_MAX_TACTICAL_PUNISHMENT_PLIES = 7;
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
  signal?: AbortSignal;
}

/**
 * Verifies an Arrow Duel `(bestMove, blunderMove)` pair on the exact decision FEN
 * where it is the user's turn, enforcing worker/server caliber thresholds and
 * capturing the opponent's refutation PV (`punishmentLine`) after `blunderMove`.
 */
export async function verifyArrowDuelPair(
  params: VerifyArrowDuelPairParams
): Promise<ExtractedArrowDuelMeta | null> {
  const { engine, decisionFen, expectedUserColor, signal } = params;
  const limit = params.limit ?? DEFAULT_ARROW_DUEL_LIMIT;

  let board: Chess;
  try {
    board = new Chess(decisionFen);
  } catch {
    return null;
  }

  if (board.isGameOver()) {
    return null;
  }

  const mover = board.turn();
  if (expectedUserColor !== undefined && mover !== expectedUserColor) {
    return null;
  }

  const normalizedBlunder = normalizeUci(params.blunderMove);
  const parsedBlunder = parseUciMove(normalizedBlunder);
  if (!parsedBlunder) {
    return null;
  }
  const blunderOriginPiece = board.get(parsedBlunder.from);
  if (!blunderOriginPiece || blunderOriginPiece.color !== mover) {
    return null;
  }

  const blunderCheckBoard = new Chess(decisionFen);
  const playedBlunder = tryPlayUci(blunderCheckBoard, normalizedBlunder);
  if (!playedBlunder) {
    return null;
  }

  const bestLines = await engine.analyze({
    fen: decisionFen,
    ...limit,
    multiPv: 1,
    priority: "batch",
    ...(signal !== undefined ? { signal } : {})
  });
  const bestLine = pickTopLine(bestLines);
  if (!bestLine) {
    return null;
  }

  const normalizedBest = normalizeUci(bestLine.move);
  const parsedBest = parseUciMove(normalizedBest);
  if (!parsedBest) {
    return null;
  }
  const bestOriginPiece = board.get(parsedBest.from);
  if (!bestOriginPiece || bestOriginPiece.color !== mover) {
    return null;
  }
  const bestCheckBoard = new Chess(decisionFen);
  if (!tryPlayUci(bestCheckBoard, normalizedBest)) {
    return null;
  }

  if (normalizedBest === normalizedBlunder) {
    return null;
  }

  const blunderLines = await engine.analyze({
    fen: decisionFen,
    ...limit,
    multiPv: 1,
    searchMoves: [normalizedBlunder],
    priority: "batch",
    ...(signal !== undefined ? { signal } : {})
  });
  const blunderLine = pickLineForMove(blunderLines, normalizedBlunder);
  if (!blunderLine) {
    return null;
  }

  const bestMoverScore = scoreForPov(bestLine.score, mover);
  const blunderMoverScore = scoreForPov(blunderLine.score, mover);
  const bestCpMover = relativeScoreToCp(bestMoverScore, ARROW_DUEL_MATE_SCORE);
  const blunderCpMover = relativeScoreToCp(blunderMoverScore, ARROW_DUEL_MATE_SCORE);

  if (bestCpMover < ARROW_DUEL_MIN_BEST_CP) {
    return null;
  }
  if (blunderCpMover >= ARROW_DUEL_MAX_STILL_WINNING_BLUNDER_CP) {
    return null;
  }
  if (bestCpMover - blunderCpMover < ARROW_DUEL_MIN_CP_SWING) {
    return null;
  }
  if (winChances(bestMoverScore) - winChances(blunderMoverScore) < ARROW_DUEL_MIN_WIN_CHANCE_SWING) {
    return null;
  }
  const isDecisiveOutcomeChange =
    blunderCpMover <= ARROW_DUEL_DECISIVE_LOSING_BLUNDER_CP ||
    (bestCpMover >= ARROW_DUEL_THROWN_WIN_BEST_CP &&
      blunderCpMover <= ARROW_DUEL_THROWN_WIN_MAX_BLUNDER_CP) ||
    bestCpMover - blunderCpMover >= ARROW_DUEL_LARGE_SWING_CP;
  if (!isDecisiveOutcomeChange) {
    return null;
  }

  const bestEvalWhite = relativeScoreToCp(scoreForPov(bestLine.score, "w"), ARROW_DUEL_MATE_SCORE);
  const blunderEvalWhite = relativeScoreToCp(scoreForPov(blunderLine.score, "w"), ARROW_DUEL_MATE_SCORE);
  const maxPunishmentPlies = Math.max(
    1,
    Math.floor(params.maxPunishmentPlies ?? ARROW_DUEL_MAX_RAW_PV_PLIES)
  );
  let punishmentLine = extractLegalPunishmentLine(
    blunderCheckBoard.fen(),
    normalizedBlunder,
    blunderLine.pv,
    maxPunishmentPlies
  );
  if (punishmentLine.length === 0 && !blunderCheckBoard.isGameOver()) {
    const replyLines = await engine.analyze({
      fen: blunderCheckBoard.fen(),
      ...limit,
      multiPv: 1,
      priority: "batch",
      ...(signal !== undefined ? { signal } : {})
    });
    const replyLine = pickTopLine(replyLines);
    if (replyLine) {
      punishmentLine = extractLegalPunishmentLine(
        blunderCheckBoard.fen(),
        "",
        replyLine.pv.length > 0 ? replyLine.pv : [replyLine.move],
        maxPunishmentPlies
      );
    }
  }
  let extraSearches = 0;
  while (
    punishmentLine.length > 0 &&
    punishmentLine.length < maxPunishmentPlies &&
    extraSearches < MAX_PV_CONTINUATION_SEARCHES
  ) {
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
    const endsInTacticalTension =
      punishmentLine.length === 1 ||
      Boolean(tailState.lastMove?.captured) ||
      tailState.board.inCheck() ||
      hasImmediateRecapture;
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
    bestMove: normalizedBest,
    blunderMove: normalizedBlunder,
    bestEvalWhite,
    blunderEvalWhite,
    punishmentLine,
    decisionFen
  };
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
    isCheckmate: boolean;
    materialGain: number;
  }> = [];

  for (const rawMove of fullLine) {
    // Allow one lookahead ply beyond `oddCap` so we can detect immediate recaptures at `oddCap`.
    if (played.length >= oddCap + 1) {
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

  return played.slice(0, bestEndIndex).map((step) => step.uci);
}
