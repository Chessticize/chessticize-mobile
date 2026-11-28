import { Chess } from "chess.js";

export const PREMOVE_MODES = ["off", "single", "multiple"] as const;

export type PremoveMode = (typeof PREMOVE_MODES)[number];

export const DEFAULT_PREMOVE_MODE: PremoveMode = "single";

export const MAX_PREMOVE_QUEUE_LENGTH = 5;

const PREMOVE_MODE_SET: ReadonlySet<string> = new Set(PREMOVE_MODES);

export type PremovePromotionPiece = "q" | "r" | "b" | "n";

export interface QueuedPremove {
  from: string;
  to: string;
  promotion?: PremovePromotionPiece;
}

export type BoardPieceMap = Record<string, string | null>;

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const PROMOTION_PIECES = new Set<string>(["q", "r", "b", "n"]);

export function isPremoveMode(value: unknown): value is PremoveMode {
  return typeof value === "string" && PREMOVE_MODE_SET.has(value);
}

export function normalizePremoveMode(value: unknown): PremoveMode {
  return isPremoveMode(value) ? value : DEFAULT_PREMOVE_MODE;
}

export function isPremoveEnabled(mode: PremoveMode): boolean {
  return mode !== "off";
}

export function maxPremoveQueueLengthForMode(mode: PremoveMode): number {
  switch (mode) {
    case "off":
      return 0;
    case "single":
      return 1;
    case "multiple":
      return MAX_PREMOVE_QUEUE_LENGTH;
  }
}

export function formatQueuedPremoveUci(move: QueuedPremove): string {
  const from = move.from.trim().toLowerCase();
  const to = move.to.trim().toLowerCase();
  const promotion = move.promotion ? move.promotion.toLowerCase() : "";
  return `${from}${to}${promotion}`;
}

export function parseQueuedPremoveUci(uci: string): QueuedPremove | null {
  const normalized = uci.trim().toLowerCase();
  const match = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(normalized);
  if (!match) {
    return null;
  }
  const promotion = match[3] as PremovePromotionPiece | undefined;
  return {
    from: match[1] ?? "",
    to: match[2] ?? "",
    ...(promotion ? { promotion } : {})
  };
}

function isValidSquare(square: string): boolean {
  return /^[a-h][1-8]$/.test(square);
}

function squareCoords(square: string): { file: number; rank: number } | null {
  if (!isValidSquare(square)) {
    return null;
  }
  return {
    file: square.charCodeAt(0) - "a".charCodeAt(0),
    rank: Number(square[1]) - 1
  };
}

function coordsToSquare(file: number, rank: number): string | null {
  if (file < 0 || file > 7 || rank < 0 || rank > 7) {
    return null;
  }
  return `${FILES[file]}${rank + 1}`;
}

export function boardPieceMapFromFen(fen: string): BoardPieceMap {
  const map: BoardPieceMap = {};
  for (let rank = 0; rank < 8; rank += 1) {
    for (let file = 0; file < 8; file += 1) {
      map[`${FILES[file]}${rank + 1}`] = null;
    }
  }
  const placement = fen.trim().split(/\s+/)[0] ?? "";
  const ranks = placement.split("/");
  if (ranks.length !== 8) {
    return map;
  }
  for (let r = 0; r < 8; r += 1) {
    const rankStr = ranks[r] ?? "";
    const rankNum = 8 - r;
    let fileIdx = 0;
    for (let i = 0; i < rankStr.length && fileIdx < 8; i += 1) {
      const ch = rankStr[i] ?? "";
      const digit = Number(ch);
      if (digit >= 1 && digit <= 8) {
        fileIdx += digit;
      } else {
        const lower = ch.toLowerCase();
        if ("pnbrqk".includes(lower)) {
          const color = ch === lower ? "b" : "w";
          const square = `${FILES[fileIdx]}${rankNum}`;
          map[square] = `${color}${lower}`;
          fileIdx += 1;
        }
      }
    }
  }
  return map;
}

function applySinglePremoveToMap(map: BoardPieceMap, move: QueuedPremove): void {
  const from = move.from.toLowerCase();
  const to = move.to.toLowerCase();
  const piece = map[from];
  if (!piece || !isValidSquare(to) || from === to) {
    return;
  }
  const color = piece[0];
  const pieceType = piece[1];

  map[from] = null;

  // Castling visual rook relocation
  if (pieceType === "k") {
    if (color === "w" && from === "e1" && to === "g1" && map["h1"] === "wr") {
      map["h1"] = null;
      map["f1"] = "wr";
    } else if (color === "w" && from === "e1" && to === "c1" && map["a1"] === "wr") {
      map["a1"] = null;
      map["d1"] = "wr";
    } else if (color === "b" && from === "e8" && to === "g8" && map["h8"] === "br") {
      map["h8"] = null;
      map["f8"] = "br";
    } else if (color === "b" && from === "e8" && to === "c8" && map["a8"] === "br") {
      map["a8"] = null;
      map["d8"] = "br";
    }
  }

  if (
    pieceType === "p" &&
    move.promotion &&
    PROMOTION_PIECES.has(move.promotion) &&
    ((color === "w" && to[1] === "8") || (color === "b" && to[1] === "1"))
  ) {
    map[to] = `${color}${move.promotion}`;
  } else {
    map[to] = piece;
  }
}

export function applyPremovesToBoard(
  fen: string,
  queue: readonly QueuedPremove[]
): BoardPieceMap {
  const map = boardPieceMapFromFen(fen);
  for (const move of queue) {
    applySinglePremoveToMap(map, move);
  }
  return map;
}

export function isPremovePromotion(
  board: BoardPieceMap,
  color: "w" | "b",
  from: string,
  to: string
): boolean {
  const normalizedFrom = from.toLowerCase();
  const normalizedTo = to.toLowerCase();
  const piece = board[normalizedFrom];
  if (piece !== `${color}p`) {
    return false;
  }
  const targetRank = normalizedTo[1];
  return (color === "w" && targetRank === "8") || (color === "b" && targetRank === "1");
}

function availableCastlingRights(
  fen: string,
  queue: readonly QueuedPremove[]
): { wK: boolean; wQ: boolean; bK: boolean; bQ: boolean } {
  const castlingField = fen.trim().split(/\s+/)[2] ?? "-";
  let wK = castlingField.includes("K");
  let wQ = castlingField.includes("Q");
  let bK = castlingField.includes("k");
  let bQ = castlingField.includes("q");

  for (const move of queue) {
    const from = move.from.toLowerCase();
    if (from === "e1") {
      wK = false;
      wQ = false;
    } else if (from === "h1") {
      wK = false;
    } else if (from === "a1") {
      wQ = false;
    } else if (from === "e8") {
      bK = false;
      bQ = false;
    } else if (from === "h8") {
      bK = false;
    } else if (from === "a8") {
      bQ = false;
    }
  }
  return { wK, wQ, bK, bQ };
}

/**
 * Generates pseudo-legal premove destination squares for `color`'s piece on `from`
 * following standard Lichess/Chess.com premove geometry:
 * - Ignores turn, checks, pins, and blocking pieces (opponent or own pieces may
 *   move/be captured before the premove executes).
 * - Allows targeting squares occupied by own non-king pieces (automatic recaptures).
 * - Excludes own king square and the origin square.
 */
export function getPremoveTargets(
  fen: string,
  color: "w" | "b",
  from: string,
  queue: readonly QueuedPremove[] = []
): string[] {
  const normalizedFrom = from.toLowerCase();
  const coords = squareCoords(normalizedFrom);
  if (!coords) {
    return [];
  }
  const board = applyPremovesToBoard(fen, queue);
  const piece = board[normalizedFrom];
  if (!piece || piece[0] !== color) {
    return [];
  }

  let ownKingSquare: string | null = null;
  const ownKingCode = `${color}k`;
  for (const [sq, code] of Object.entries(board)) {
    if (code === ownKingCode) {
      ownKingSquare = sq;
      break;
    }
  }

  const targets: string[] = [];
  const pushTarget = (file: number, rank: number): void => {
    const sq = coordsToSquare(file, rank);
    if (!sq || sq === normalizedFrom || sq === ownKingSquare) {
      return;
    }
    targets.push(sq);
  };

  const pieceType = piece[1];
  const { file, rank } = coords;

  if (pieceType === "p") {
    const dir = color === "w" ? 1 : -1;
    const startRank = color === "w" ? 1 : 6;
    pushTarget(file, rank + dir);
    if (rank === startRank) {
      pushTarget(file, rank + dir * 2);
    }
    pushTarget(file - 1, rank + dir);
    pushTarget(file + 1, rank + dir);
  } else if (pieceType === "n") {
    const offsets = [
      [-2, -1], [-2, 1], [-1, -2], [-1, 2],
      [1, -2], [1, 2], [2, -1], [2, 1]
    ] as const;
    for (const [df, dr] of offsets) {
      pushTarget(file + df, rank + dr);
    }
  } else if (pieceType === "b" || pieceType === "r" || pieceType === "q") {
    const dirs: Array<readonly [number, number]> = [];
    if (pieceType === "b" || pieceType === "q") {
      dirs.push([-1, -1], [-1, 1], [1, -1], [1, 1]);
    }
    if (pieceType === "r" || pieceType === "q") {
      dirs.push([-1, 0], [1, 0], [0, -1], [0, 1]);
    }
    for (const [df, dr] of dirs) {
      for (let step = 1; step < 8; step += 1) {
        const nextFile = file + df * step;
        const nextRank = rank + dr * step;
        if (nextFile < 0 || nextFile > 7 || nextRank < 0 || nextRank > 7) {
          break;
        }
        pushTarget(nextFile, nextRank);
      }
    }
  } else if (pieceType === "k") {
    for (let df = -1; df <= 1; df += 1) {
      for (let dr = -1; dr <= 1; dr += 1) {
        if (df !== 0 || dr !== 0) {
          pushTarget(file + df, rank + dr);
        }
      }
    }
    const rights = availableCastlingRights(fen, queue);
    if (color === "w" && normalizedFrom === "e1") {
      if (rights.wK && board["h1"] === "wr") {
        pushTarget(6, 0); // g1
      }
      if (rights.wQ && board["a1"] === "wr") {
        pushTarget(2, 0); // c1
      }
    } else if (color === "b" && normalizedFrom === "e8") {
      if (rights.bK && board["h8"] === "br") {
        pushTarget(6, 7); // g8
      }
      if (rights.bQ && board["a8"] === "br") {
        pushTarget(2, 7); // c8
      }
    }
  }

  return targets;
}

export interface EnqueuePremoveResult {
  accepted: boolean;
  queue: QueuedPremove[];
}

export function enqueuePremove(input: {
  mode: PremoveMode;
  fen: string;
  color: "w" | "b";
  queue: readonly QueuedPremove[];
  move: QueuedPremove;
}): EnqueuePremoveResult {
  const { mode, fen, color, queue, move } = input;
  if (mode === "off") {
    return { accepted: false, queue: [] };
  }

  const from = move.from.trim().toLowerCase();
  const to = move.to.trim().toLowerCase();
  const baseQueue: readonly QueuedPremove[] = mode === "single" ? [] : queue;

  const targets = getPremoveTargets(fen, color, from, baseQueue);
  if (!targets.includes(to)) {
    return { accepted: false, queue: [] };
  }

  if (mode === "multiple" && baseQueue.length >= MAX_PREMOVE_QUEUE_LENGTH) {
    return { accepted: false, queue: [...baseQueue] };
  }

  const board = applyPremovesToBoard(fen, baseQueue);
  const needsPromotion = isPremovePromotion(board, color, from, to);
  const promotion: PremovePromotionPiece | undefined = needsPromotion
    ? (move.promotion && PROMOTION_PIECES.has(move.promotion) ? move.promotion : "q")
    : undefined;

  const normalized: QueuedPremove = {
    from,
    to,
    ...(promotion ? { promotion } : {})
  };

  return {
    accepted: true,
    queue: [...baseQueue, normalized]
  };
}

export interface ResolvePremoveResult {
  executeUci: string | null;
  remainingQueue: QueuedPremove[];
}

/**
 * Resolves the head of a premove queue once the opponent's move has landed and
 * it is `color`'s turn on `fenAfterOpponent`.
 * - If the head move is legal, returns its UCI and the longest still-coherent
 *   prefix of the remaining queue on top of the post-premove position.
 * - If the head move is illegal (check, capture, blocked, etc.), cancels the
 *   entire queue.
 */
export function resolvePremoveOnTurn(input: {
  fenAfterOpponent: string;
  color: "w" | "b";
  queue: readonly QueuedPremove[];
}): ResolvePremoveResult {
  const { fenAfterOpponent, color, queue } = input;
  if (queue.length === 0) {
    return { executeUci: null, remainingQueue: [] };
  }

  const head = queue[0];
  if (!head) {
    return { executeUci: null, remainingQueue: [] };
  }

  let chess: Chess;
  try {
    chess = new Chess(fenAfterOpponent);
  } catch {
    return { executeUci: null, remainingQueue: [] };
  }

  if (chess.turn() !== color || chess.isGameOver()) {
    return { executeUci: null, remainingQueue: [] };
  }

  const from = head.from.toLowerCase();
  const to = head.to.toLowerCase();
  let played = null;
  try {
    played = chess.move({
      from,
      to,
      ...(head.promotion ? { promotion: head.promotion } : {})
    });
  } catch {
    played = null;
  }

  if (!played && !head.promotion) {
    try {
      played = chess.move({ from, to, promotion: "q" });
    } catch {
      played = null;
    }
  }

  if (!played) {
    return { executeUci: null, remainingQueue: [] };
  }

  const executeUci = `${played.from}${played.to}${played.promotion ?? ""}`;
  if (chess.isGameOver()) {
    return { executeUci, remainingQueue: [] };
  }

  const fenAfterPremove = chess.fen();
  const remainingQueue = pruneCoherentPremoveTail(
    fenAfterPremove,
    color,
    queue.slice(1)
  );

  return {
    executeUci,
    remainingQueue
  };
}

function pruneCoherentPremoveTail(
  fen: string,
  color: "w" | "b",
  tail: readonly QueuedPremove[]
): QueuedPremove[] {
  const valid: QueuedPremove[] = [];
  for (const move of tail) {
    const targets = getPremoveTargets(fen, color, move.from, valid);
    if (!targets.includes(move.to.toLowerCase())) {
      break;
    }
    valid.push(move);
  }
  return valid;
}

export function premoveSquareHighlights(
  queue: readonly QueuedPremove[],
  color: string
): Array<{ square: string; color: string }> {
  if (queue.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const highlights: Array<{ square: string; color: string }> = [];
  for (const move of queue) {
    const from = move.from.toLowerCase();
    const to = move.to.toLowerCase();
    if (!seen.has(from)) {
      seen.add(from);
      highlights.push({ square: from, color });
    }
    if (!seen.has(to)) {
      seen.add(to);
      highlights.push({ square: to, color });
    }
  }
  return highlights;
}
