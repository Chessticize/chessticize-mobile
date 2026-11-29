import {
  USER_GAME_PUZZLE_ID_PREFIX,
  type Puzzle,
  type RepertoireColor,
  type RepertoireEngineLine,
  type RepertoireNodeEvalInput,
  type RepertoireNodeMaiaInput
} from "../../core/src/index.ts";
import {
  storedUserPuzzleToPuzzle,
  type StoredUserPuzzle
} from "./game-review-store.ts";

export type OpeningPuzzleKind = StoredUserPuzzle["puzzleKind"];

/**
 * Device-local cached evaluation for a single normalized opening FEN node
 * (Stockfish MultiPV lines + optional rating-band Maia2 move probabilities).
 * Excluded from CloudKit ProgressV2 / GamesV1 sync because it is deterministically
 * recomputable on-device from local Stockfish + bundled Maia2.
 */
export interface StoredOpeningNodeEval {
  fenKey: string;
  depth: number;
  lines: readonly RepertoireEngineLine[];
  maiaRatingBand?: number;
  maiaMoveProbabilities?: Readonly<Record<string, number>>;
  updatedAt: string;
}

/**
 * Durable device-local opening reinforcement puzzle (Contrastive Arrow Duel or
 * Short-Line Drill). Owned by the opening repertoire rather than a single
 * `imported_games` row so re-analyzing or deleting one game never wipes it and
 * SQLite foreign keys are never violated.
 */
export interface StoredOpeningPuzzle {
  id: string;
  fenKey: string;
  color: RepertoireColor;
  ply: number;
  moveNumber: number;
  puzzleKind: OpeningPuzzleKind;
  initialFen: string;
  solutionMoves: readonly string[];
  stockfishEval?: number;
  stockfishBestMove?: string;
  stockfishEvalAfterFirstMove?: number;
  punishmentLine?: readonly string[];
  themes: readonly string[];
  rating: number;
  caliberScore?: number;
  canonicalLine?: string;
  sampleGameId?: string;
  createdAt: string;
  updatedAt: string;
  archived: boolean;
}

export interface OpeningPuzzleFilter {
  includeArchived?: boolean;
  puzzleKind?: OpeningPuzzleKind;
  fenKey?: string;
  themes?: readonly string[];
}

export const OPENING_PUZZLE_ID_PREFIX = `${USER_GAME_PUZZLE_ID_PREFIX}op_`;

function fnv1a64Hex(input: string, seed: bigint): string {
  let hash = seed;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Deterministic, collision-free puzzle ID computed from the FULL normalized FEN
 * and graded move identity (never truncating FENs).
 */
export function openingPuzzleIdFor(params: {
  color: RepertoireColor;
  fenKey: string;
  playedUci?: string;
  bestUci?: string;
  puzzleKind: OpeningPuzzleKind;
}): string {
  const input = `${params.color}|${params.puzzleKind}|${params.fenKey}|${params.playedUci ?? ""}|${params.bestUci ?? ""}`;
  const high = fnv1a64Hex(input, 0xcbf29ce484222325n);
  const low = fnv1a64Hex(`op2|${input}`, 0x84222325cbf29ce4n);
  return `${OPENING_PUZZLE_ID_PREFIX}${high}${low.slice(0, 8)}`;
}

export function isOpeningPuzzleId(puzzleId: string): boolean {
  return puzzleId.startsWith(OPENING_PUZZLE_ID_PREFIX);
}

export function storedOpeningPuzzleToUserPuzzle(
  stored: StoredOpeningPuzzle
): StoredUserPuzzle {
  const themes = stored.themes.includes("opening")
    ? [...stored.themes]
    : ["opening", ...stored.themes];
  return {
    id: stored.id,
    gameId: stored.sampleGameId ?? stored.id,
    gamePly: stored.ply,
    gameMoveNumber: stored.moveNumber,
    puzzleKind: stored.puzzleKind,
    momentKind: "own_mistake_punished",
    initialFen: stored.initialFen,
    solutionMoves: [...stored.solutionMoves],
    ...(stored.stockfishEval !== undefined ? { stockfishEval: stored.stockfishEval } : {}),
    ...(stored.stockfishBestMove !== undefined
      ? { stockfishBestMove: stored.stockfishBestMove }
      : {}),
    ...(stored.stockfishEvalAfterFirstMove !== undefined
      ? { stockfishEvalAfterFirstMove: stored.stockfishEvalAfterFirstMove }
      : {}),
    ...(stored.punishmentLine !== undefined
      ? { punishmentLine: [...stored.punishmentLine] }
      : {}),
    themes,
    rating: stored.rating,
    ratingSource: "game_anchor",
    ...(stored.canonicalLine !== undefined ? { opponentName: stored.canonicalLine } : {}),
    playedAt: stored.updatedAt,
    timeClass: "opening",
    ...(stored.caliberScore !== undefined ? { caliberScore: stored.caliberScore } : {}),
    createdAt: stored.createdAt,
    archived: stored.archived
  };
}

export function storedOpeningPuzzleToPuzzle(stored: StoredOpeningPuzzle): Puzzle {
  return storedUserPuzzleToPuzzle(storedOpeningPuzzleToUserPuzzle(stored));
}

export interface OpeningRepertoireStore {
  getOpeningNodeEval(fenKey: string): StoredOpeningNodeEval | undefined;
  listOpeningNodeEvals(fenKeys?: readonly string[]): StoredOpeningNodeEval[];
  upsertOpeningNodeEval(record: StoredOpeningNodeEval): void;
  deleteOpeningNodeEvals(): void;
  upsertOpeningPuzzle(record: StoredOpeningPuzzle): StoredOpeningPuzzle;
  getOpeningPuzzle(puzzleId: string): StoredOpeningPuzzle | undefined;
  listOpeningPuzzles(filter?: OpeningPuzzleFilter): StoredOpeningPuzzle[];
  archiveOpeningPuzzle(puzzleId: string, archived?: boolean): void;
}

export function toRepertoireNodeEvalInput(
  record: StoredOpeningNodeEval
): RepertoireNodeEvalInput {
  return {
    fenKey: record.fenKey,
    lines: record.lines
  };
}

export function toRepertoireNodeMaiaInput(
  record: StoredOpeningNodeEval
): RepertoireNodeMaiaInput | undefined {
  if (!record.maiaMoveProbabilities) {
    return undefined;
  }
  return {
    fenKey: record.fenKey,
    ...(record.maiaRatingBand !== undefined ? { ratingBand: record.maiaRatingBand } : {}),
    moveProbabilities: record.maiaMoveProbabilities
  };
}
