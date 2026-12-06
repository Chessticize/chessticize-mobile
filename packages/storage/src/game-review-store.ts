import {
  USER_GAME_PUZZLE_ID_PREFIX,
  detectPhaseTag,
  fenAfterUci,
  fenPositionKey,
  fenSideToMove,
  isUserGamePuzzleId,
  namedThemesForSelection,
  puzzleMatchesAnyTheme,
  type AnalysisScore,
  type ClockBucket,
  type ExtractedGamePuzzle,
  type GamePlatform,
  type GamePlyEvaluation,
  type GamePuzzleMomentKind,
  type ImportedGameDraft,
  type MoveClassification,
  type Puzzle,
  type ReviewContext,
  type UserGamePuzzleMeta,
  type UserGamePuzzleRatingSource
} from "../../core/src/index.ts";
import type { ExportedSprintSession, LocalDataExport } from "./practice-store.ts";
import type { ProgressV2RecordIdentity } from "./progress-v2-persistence.ts";

export const DEFAULT_USER_GAME_PUZZLE_RATING = 1500;
export const USER_PUZZLE_CONTENT_REVISION = 2;
export const USER_GAME_RATING_KEY_PREFIX = USER_GAME_PUZZLE_ID_PREFIX;
export const USER_GAME_REVIEW_SESSION_PREFIX = `review-session:${USER_GAME_PUZZLE_ID_PREFIX}`;
export const USER_GAME_REVIEW_ATTEMPT_PREFIX = `review-attempt:${USER_GAME_PUZZLE_ID_PREFIX}`;

export type LinkedGameAccountPlatform = "chess_com" | "lichess";

export interface LinkedGameAccount {
  platform: LinkedGameAccountPlatform;
  username: string;
  lastSyncedAt?: string;
  createdAt: string;
}

export type GameAnalysisStatus = "none" | "partial" | "pass1_done" | "complete";

export const GAME_ANALYSIS_STATUS_RANK: Readonly<Record<GameAnalysisStatus, number>> = {
  none: 0,
  partial: 1,
  pass1_done: 2,
  complete: 3
};

export function maxGameAnalysisStatus(
  left: GameAnalysisStatus,
  right: GameAnalysisStatus
): GameAnalysisStatus {
  return GAME_ANALYSIS_STATUS_RANK[right] > GAME_ANALYSIS_STATUS_RANK[left] ? right : left;
}

export interface StoredImportedGame extends ImportedGameDraft {
  analysisStatus: GameAnalysisStatus;
  analysisCheckpointPly: number;
  whiteAccuracy?: number;
  blackAccuracy?: number;
  puzzleCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface StoredGamePlyEval {
  gameId: string;
  ply: number;
  moveNumber: number;
  color: "w" | "b";
  uci: string;
  san: string;
  fenBefore: string;
  fenAfter: string;
  evalKind: "cp" | "mate";
  whiteScore: number;
  sideToMoveScore: number;
  /** Explicit checkmate winner persisted for terminal mate-in-0 (`M0` vs `-M0`) so JSON/SQLite round-trips never invert `-0` to `+0`. */
  mateWinner?: "w" | "b";
  whiteWinPercent: number;
  moverWinPercentBefore: number;
  moverWinPercentAfter: number;
  winPercentLoss: number;
  bestMove?: string;
  classification: MoveClassification;
  clockRemainingSec?: number;
  timeSpentSec?: number;
  clockBucket: ClockBucket;
  isKeyMomentCandidate: boolean;
  fromPreExistingEval: boolean;
  deepVerified: boolean;
}

export type UserPuzzleArchiveReason = "user" | "retired";

export interface StoredUserPuzzle {
  id: string;
  gameId: string;
  gamePly: number;
  gameMoveNumber: number;
  puzzleKind: "line" | "arrow_duel";
  momentKind: GamePuzzleMomentKind;
  initialFen: string;
  solutionMoves: string[];
  stockfishEval?: number;
  stockfishBestMove?: string;
  stockfishEvalAfterFirstMove?: number;
  punishmentLine?: string[];
  themes: string[];
  rating: number;
  ratingSource?: UserGamePuzzleRatingSource;
  opponentName?: string;
  playedAt?: string;
  timeClass?: string;
  clockRemainingSec?: number;
  timeSpentSec?: number;
  caliberScore?: number;
  archived: boolean;
  archiveReason?: UserPuzzleArchiveReason;
  createdAt: string;
  contentRevision?: number;
}

export interface GameListFilter {
  platform?: GamePlatform;
  /** Optional case-insensitive username filter. */
  username?: string;
  timeClass?: string;
  /** Optional case-insensitive list of time classes (e.g. ['bullet', 'ultraBullet']). */
  timeClasses?: readonly string[];
  analysisStatus?: GameAnalysisStatus | "analyzed" | "unanalyzed";
  limit?: number;
  offset?: number;
  /** When true, omits the large raw `pgn` blob (returning `""`) for fast list-only queries. */
  omitPgn?: boolean;
}

export interface ImportedGamesSummary {
  totalCount: number;
  completeCount: number;
  unanalyzedCount: number;
  distinctAccounts: Array<{ platform: GamePlatform; username: string }>;
  distinctTimeClasses: string[];
}

export interface UserPuzzleFilter {
  puzzleKind?: "line" | "arrow_duel";
  gameId?: string;
  timeClass?: string;
  themes?: string[];
  minRating?: number;
  maxRating?: number;
  includeArchived?: boolean;
  limit?: number;
}

export interface UpsertImportedGamesResult {
  inserted: number;
  skipped: number;
  updated: number;
}

export interface SaveGamePlyEvaluationsStatusUpdate {
  analysisStatus: GameAnalysisStatus;
  analysisCheckpointPly: number;
  whiteAccuracy?: number;
  blackAccuracy?: number;
  updatedAt?: string;
}

export interface ReplaceGameUserPuzzlesMeta {
  opponentName?: string;
  playedAt?: string;
  timeClass?: string;
  ratingAnchor?: number;
  nowIso?: string;
}

export interface GameClockErrorAggregate {
  gameId: string;
  counts: Record<ClockBucket, number>;
}

export interface CompleteGameAnalysisInput {
  plyEvals: readonly StoredGamePlyEval[];
  statusUpdate: Omit<SaveGamePlyEvaluationsStatusUpdate, "analysisStatus"> & {
    analysisStatus?: "complete";
  };
  puzzles: readonly ExtractedGamePuzzle[];
  gameMeta: ReplaceGameUserPuzzlesMeta;
}

export interface GameReviewStore {
  listLinkedAccounts(): LinkedGameAccount[];
  upsertLinkedAccount(
    account: Omit<LinkedGameAccount, "createdAt"> & { createdAt?: string }
  ): LinkedGameAccount;
  removeLinkedAccount(platform: LinkedGameAccountPlatform, username: string): void;
  upsertImportedGames(
    games: readonly ImportedGameDraft[],
    nowIso?: string
  ): UpsertImportedGamesResult;
  listImportedGames(filter?: GameListFilter): StoredImportedGame[];
  countImportedGames(filter?: Omit<GameListFilter, "limit" | "offset">): number;
  getImportedGamesSummary(): ImportedGamesSummary;
  getImportedGame(gameId: string): StoredImportedGame | undefined;
  deleteImportedGame(gameId: string): void;
  saveGamePlyEvaluations(
    gameId: string,
    evals: readonly StoredGamePlyEval[],
    statusUpdate: SaveGamePlyEvaluationsStatusUpdate
  ): void;
  resetGameAnalysis(gameId: string, nowIso?: string): void;
  listGamePlyEvaluations(gameId: string): StoredGamePlyEval[];
  summarizeGamePlyClockErrors(gameIds?: readonly string[]): GameClockErrorAggregate[];
  replaceGameUserPuzzles(
    gameId: string,
    puzzles: readonly ExtractedGamePuzzle[],
    gameMeta: ReplaceGameUserPuzzlesMeta
  ): StoredUserPuzzle[];
  completeGameAnalysis(
    gameId: string,
    input: CompleteGameAnalysisInput
  ): StoredUserPuzzle[];
  listUserPuzzles(filter?: UserPuzzleFilter): StoredUserPuzzle[];
  countUserPuzzles(filter?: Omit<UserPuzzleFilter, "limit">): number;
  getUserPuzzle(puzzleId: string): StoredUserPuzzle | undefined;
  updateUserPuzzleRating(
    puzzleId: string,
    rating: number,
    ratingSource: UserGamePuzzleRatingSource
  ): void;
  archiveUserPuzzle(puzzleId: string, archived?: boolean): void;
}

export function userGamePuzzleIdFor(
  gameId: string,
  extracted: Pick<ExtractedGamePuzzle, "idSeed">
): string {
  const input = `${gameId}|${extracted.idSeed}`;
  const high = fnv1a64Hex(input, 0xcbf29ce484222325n);
  const low = fnv1a64Hex(`ug2|${input}`, 0x84222325cbf29ce4n);
  return `${USER_GAME_PUZZLE_ID_PREFIX}${high}${low.slice(0, 8)}`;
}

/**
 * Resolves the exact decision FEN where the solver chooses a move:
 * - For `line` puzzles, advances past the opponent's auto-played setup move (`solutionMoves[0]`).
 * - For `arrow_duel` puzzles, `initialFen` is already the decision position.
 */
export function puzzleDecisionFen(
  puzzle: Pick<StoredUserPuzzle, "puzzleKind" | "initialFen" | "solutionMoves">
): string {
  return puzzle.puzzleKind === "line" && puzzle.solutionMoves[0]
    ? (fenAfterUci(puzzle.initialFen, puzzle.solutionMoves[0]) ?? puzzle.initialFen)
    : puzzle.initialFen;
}

/**
 * Classifies whether an ordinary game-extracted puzzle belongs to the opening phase,
 * reusing the standard puzzle tagger's `detectPhaseTag` (`ply <= 20 && majorsAndMinors >= 11`).
 */
export function isOpeningPhaseUserPuzzle(
  puzzle: Pick<StoredUserPuzzle, "puzzleKind" | "initialFen" | "solutionMoves" | "gamePly">
): boolean {
  return detectPhaseTag(puzzleDecisionFen(puzzle), puzzle.gamePly) === "opening";
}

/**
 * Cross-game and cross-source canonical decision position key (`"<solverColor>|<4-field FEN>"`).
 * Independent of `gameId` and `puzzleKind`.
 */
export function puzzleDecisionPositionKey(
  puzzle: Pick<StoredUserPuzzle, "puzzleKind" | "initialFen" | "solutionMoves">
): string {
  const decisionFen = puzzleDecisionFen(puzzle);
  const solverColor = fenSideToMove(decisionFen);
  return `${solverColor}|${fenPositionKey(decisionFen)}`;
}

export function userPuzzleDecisionKey(
  puzzle: Pick<StoredUserPuzzle, "gameId" | "puzzleKind" | "initialFen" | "solutionMoves">
): string {
  return `${puzzle.gameId}|${puzzleDecisionPositionKey(puzzle)}`;
}

/**
 * Checks whether two puzzles for the same decision represent the exact same graded exercise
 * (same kind, same starting position, and same graded move pair / opening moves).
 * Reusing an existing puzzle ID is only safe when this returns true so historical attempts
 * and Arrow Duel candidate-order Replay records never mismatch the stored puzzle.
 */
export function hasMatchingUserPuzzleGradedIdentity(
  prior: Pick<StoredUserPuzzle, "puzzleKind" | "initialFen" | "solutionMoves" | "stockfishBestMove">,
  candidate: Pick<StoredUserPuzzle, "puzzleKind" | "initialFen" | "solutionMoves" | "stockfishBestMove">
): boolean {
  if (prior.puzzleKind !== candidate.puzzleKind) {
    return false;
  }
  if (fenPositionKey(prior.initialFen) !== fenPositionKey(candidate.initialFen)) {
    return false;
  }
  const priorFirst = prior.solutionMoves[0]?.trim().toLowerCase() ?? "";
  const candidateFirst = candidate.solutionMoves[0]?.trim().toLowerCase() ?? "";
  if (priorFirst !== candidateFirst) {
    return false;
  }
  if (prior.puzzleKind === "arrow_duel") {
    const priorBest = prior.stockfishBestMove?.trim().toLowerCase() ?? "";
    const candidateBest = candidate.stockfishBestMove?.trim().toLowerCase() ?? "";
    return priorBest === candidateBest;
  }
  const priorSecond = prior.solutionMoves[1]?.trim().toLowerCase() ?? "";
  const candidateSecond = candidate.solutionMoves[1]?.trim().toLowerCase() ?? "";
  return priorSecond === candidateSecond;
}

export function nextIsoMillisecond(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) {
    return new Date().toISOString();
  }
  return new Date(parsed + 1).toISOString();
}

export function maxIsoTimestamp(left: string, right: string): string {
  return left >= right ? left : right;
}

export function hasSameStoredUserPuzzleContent(
  left: Pick<
    StoredUserPuzzle,
    | "puzzleKind"
    | "momentKind"
    | "initialFen"
    | "solutionMoves"
    | "stockfishBestMove"
    | "punishmentLine"
    | "themes"
    | "caliberScore"
  >,
  right: Pick<
    StoredUserPuzzle,
    | "puzzleKind"
    | "momentKind"
    | "initialFen"
    | "solutionMoves"
    | "stockfishBestMove"
    | "punishmentLine"
    | "themes"
    | "caliberScore"
  >
): boolean {
  return (
    left.puzzleKind === right.puzzleKind &&
    left.momentKind === right.momentKind &&
    left.initialFen === right.initialFen &&
    (left.stockfishBestMove ?? "") === (right.stockfishBestMove ?? "") &&
    left.solutionMoves.join(",") === right.solutionMoves.join(",") &&
    (left.punishmentLine?.join(",") ?? "") === (right.punishmentLine?.join(",") ?? "") &&
    left.themes.join(",") === right.themes.join(",") &&
    (left.caliberScore ?? null) === (right.caliberScore ?? null)
  );
}

/**
 * Deterministic, symmetric ordering for choosing a single active canonical puzzle when two
 * different IDs represent the same `(gameId, solverColor, decisionPosition)` across devices.
 * Returns positive if `left` should win over `right`, negative if `right` should win.
 */
export function compareCanonicalUserPuzzleDecisionWinner(
  left: Pick<StoredUserPuzzle, "id" | "puzzleKind" | "contentRevision" | "createdAt">,
  right: Pick<StoredUserPuzzle, "id" | "puzzleKind" | "contentRevision" | "createdAt">
): number {
  // Prefer Standard `line` over `arrow_duel` for the same decision (matches extractor precedence).
  const leftKindRank = left.puzzleKind === "line" ? 1 : 0;
  const rightKindRank = right.puzzleKind === "line" ? 1 : 0;
  if (leftKindRank !== rightKindRank) {
    return leftKindRank - rightKindRank;
  }
  const leftRev = left.contentRevision ?? 1;
  const rightRev = right.contentRevision ?? 1;
  if (leftRev !== rightRev) {
    return leftRev - rightRev;
  }
  if (left.createdAt !== right.createdAt) {
    return left.createdAt < right.createdAt ? 1 : -1;
  }
  if (left.id !== right.id) {
    return left.id < right.id ? 1 : -1;
  }
  return 0;
}

export function userPuzzleReviewContextFor(
  puzzle: Pick<StoredUserPuzzle, "id" | "puzzleKind">
): ReviewContext {
  const mode = puzzle.puzzleKind === "arrow_duel" ? "arrow_duel" : "standard";
  return {
    puzzleId: puzzle.id,
    mode,
    ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:${mode}`
  };
}

export function storedUserPuzzleToPuzzle(stored: StoredUserPuzzle): Puzzle {
  const normalizedSolutionMoves = [...stored.solutionMoves];
  const normalizedPunishmentLine =
    stored.punishmentLine === undefined ? undefined : [...stored.punishmentLine];

  const userGameMeta: UserGamePuzzleMeta = {
    gameId: stored.gameId,
    gamePly: stored.gamePly,
    gameMoveNumber: stored.gameMoveNumber,
    puzzleKind: stored.puzzleKind,
    momentKind: stored.momentKind,
    ...(stored.opponentName === undefined ? {} : { opponentName: stored.opponentName }),
    ...(stored.playedAt === undefined ? {} : { playedAt: stored.playedAt }),
    ...(stored.timeClass === undefined ? {} : { timeClass: stored.timeClass }),
    ...(stored.clockRemainingSec === undefined
      ? {}
      : { clockRemainingSec: stored.clockRemainingSec }),
    ...(stored.timeSpentSec === undefined ? {} : { timeSpentSec: stored.timeSpentSec }),
    ...(normalizedPunishmentLine === undefined
      ? {}
      : { punishmentLine: normalizedPunishmentLine }),
    ...(stored.caliberScore === undefined ? {} : { caliberScore: stored.caliberScore }),
    ...(stored.ratingSource === undefined ? {} : { ratingSource: stored.ratingSource })
  };

  return {
    id: stored.id,
    initialFen: stored.initialFen,
    solutionMoves: normalizedSolutionMoves,
    rating: stored.rating,
    ...(stored.puzzleKind === "arrow_duel" ? { arrowDuelRating: stored.rating } : {}),
    themes: [...stored.themes],
    source: "user_game",
    ...(stored.stockfishEval === undefined ? {} : { stockfishEval: stored.stockfishEval }),
    ...(stored.stockfishBestMove === undefined
      ? {}
      : { stockfishBestMove: stored.stockfishBestMove }),
    ...(stored.stockfishEvalAfterFirstMove === undefined
      ? {}
      : { stockfishEvalAfterFirstMove: stored.stockfishEvalAfterFirstMove }),
    userGameMeta
  };
}

export function isExplicitlyUserArchivedPuzzle(
  puzzle: Pick<StoredUserPuzzle, "archived" | "archiveReason">
): boolean {
  return Boolean(puzzle.archived && puzzle.archiveReason !== "retired");
}

export function extractedGamePuzzleToStoredUserPuzzle(
  gameId: string,
  extracted: ExtractedGamePuzzle,
  gameMeta: ReplaceGameUserPuzzlesMeta,
  existing?: Pick<StoredUserPuzzle, "createdAt" | "archived" | "archiveReason"> & {
    id?: string;
    contentRevision?: number;
  }
): StoredUserPuzzle {
  const nowIso = gameMeta.nowIso ?? new Date().toISOString();
  const id = existing?.id ?? userGamePuzzleIdFor(gameId, extracted);
  const contentRevision = existing?.contentRevision ?? USER_PUZZLE_CONTENT_REVISION;
  const archived = existing?.archived ?? false;
  const archiveReason = archived ? existing?.archiveReason : undefined;
  const rating = normalizeUserPuzzleRating(extracted.estimatedRating ?? gameMeta.ratingAnchor);
  const ratingSource: UserGamePuzzleRatingSource =
    extracted.estimatedRating !== undefined
      ? (extracted.ratingSource ?? "sf_heuristic_v2")
      : "game_anchor";

  if (extracted.puzzleKind === "arrow_duel") {
    const arrowDuel = extracted.arrowDuel;
    const initialFen = arrowDuel?.decisionFen ?? extracted.initialFen;
    const punishmentLine = arrowDuel ? [...arrowDuel.punishmentLine] : [];
    const blunderMove = arrowDuel?.blunderMove ?? extracted.solutionMoves[0];
    const solutionMoves =
      blunderMove !== undefined &&
      extracted.solutionMoves[0]?.trim().toLowerCase() !== blunderMove.trim().toLowerCase()
        ? [blunderMove, ...punishmentLine]
        : extracted.solutionMoves.length > 0
          ? [...extracted.solutionMoves]
          : blunderMove !== undefined
            ? [blunderMove, ...punishmentLine]
            : [];

    return {
      id,
      gameId,
      gamePly: extracted.ply,
      gameMoveNumber: extracted.moveNumber,
      puzzleKind: "arrow_duel",
      momentKind: extracted.momentKind,
      initialFen,
      solutionMoves,
      ...(arrowDuel === undefined
        ? {}
        : {
            stockfishEval: arrowDuel.bestEvalWhite,
            stockfishBestMove: arrowDuel.bestMove,
            stockfishEvalAfterFirstMove: arrowDuel.blunderEvalWhite,
            punishmentLine
          }),
      themes: [...extracted.themes],
      rating,
      ratingSource,
      ...(gameMeta.opponentName === undefined ? {} : { opponentName: gameMeta.opponentName }),
      ...(gameMeta.playedAt === undefined ? {} : { playedAt: gameMeta.playedAt }),
      ...(gameMeta.timeClass === undefined ? {} : { timeClass: gameMeta.timeClass }),
      ...(extracted.clockRemainingSec === undefined
        ? {}
        : { clockRemainingSec: extracted.clockRemainingSec }),
      ...(extracted.timeSpentSec === undefined ? {} : { timeSpentSec: extracted.timeSpentSec }),
      caliberScore: extracted.caliberScore,
      archived,
      ...(archiveReason === undefined ? {} : { archiveReason }),
      createdAt: existing?.createdAt ?? nowIso,
      contentRevision
    };
  }

  return {
    id,
    gameId,
    gamePly: extracted.ply,
    gameMoveNumber: extracted.moveNumber,
    puzzleKind: "line",
    momentKind: extracted.momentKind,
    initialFen: extracted.initialFen,
    solutionMoves: [...extracted.solutionMoves],
    themes: [...extracted.themes],
    rating,
    ratingSource,
    ...(gameMeta.opponentName === undefined ? {} : { opponentName: gameMeta.opponentName }),
    ...(gameMeta.playedAt === undefined ? {} : { playedAt: gameMeta.playedAt }),
    ...(gameMeta.timeClass === undefined ? {} : { timeClass: gameMeta.timeClass }),
    ...(extracted.clockRemainingSec === undefined
      ? {}
      : { clockRemainingSec: extracted.clockRemainingSec }),
    ...(extracted.timeSpentSec === undefined ? {} : { timeSpentSec: extracted.timeSpentSec }),
    caliberScore: extracted.caliberScore,
    archived,
    ...(archiveReason === undefined ? {} : { archiveReason }),
    createdAt: existing?.createdAt ?? nowIso,
    contentRevision
  };
}

export function resolveTerminalMateWinner(
  stored: Pick<
    StoredGamePlyEval,
    "evalKind" | "whiteScore" | "whiteWinPercent" | "fenAfter" | "color" | "mateWinner"
  >
): "w" | "b" | undefined {
  if (stored.evalKind !== "mate" || stored.whiteScore !== 0) {
    return undefined;
  }
  if (stored.mateWinner === "w" || stored.mateWinner === "b") {
    return stored.mateWinner;
  }
  if (Object.is(stored.whiteScore, -0)) {
    return "b";
  }
  if (Number.isFinite(stored.whiteWinPercent)) {
    if (stored.whiteWinPercent <= 1) {
      return "b";
    }
    if (stored.whiteWinPercent >= 99) {
      return "w";
    }
  }
  if (stored.fenAfter) {
    // In a terminal checkmate FEN, the side to move is the side that was checkmated.
    return fenSideToMove(stored.fenAfter) === "w" ? "b" : "w";
  }
  return stored.color;
}

export function normalizeStoredGamePlyEvalMateSign(
  stored: StoredGamePlyEval
): StoredGamePlyEval {
  const mateWinner = resolveTerminalMateWinner(stored);
  if (mateWinner === undefined) {
    return stored;
  }
  return {
    ...stored,
    whiteScore: mateWinner === "w" ? 0 : -0,
    sideToMoveScore: -0,
    mateWinner
  };
}

export function storedGamePlyEvalFromEvaluation(
  gameId: string,
  evaluation: GamePlyEvaluation,
  deepVerified = false
): StoredGamePlyEval {
  const score = evaluation.scoreAfter;
  const whiteScore = score.kind === "mate" ? score.whiteMate : score.whiteCentipawns;
  const sideToMoveScore =
    score.kind === "mate" ? score.sideToMoveMate : score.sideToMoveCentipawns;
  const mateWinner: "w" | "b" | undefined =
    score.kind === "mate" && score.whiteMate === 0
      ? Object.is(score.whiteMate, -0)
        ? "b"
        : "w"
      : undefined;
  return {
    gameId,
    ply: evaluation.ply,
    moveNumber: evaluation.moveNumber,
    color: evaluation.color,
    uci: evaluation.uci,
    san: evaluation.san,
    fenBefore: evaluation.fenBefore,
    fenAfter: evaluation.fenAfter,
    evalKind: score.kind,
    whiteScore,
    sideToMoveScore,
    ...(mateWinner === undefined ? {} : { mateWinner }),
    whiteWinPercent: evaluation.whiteWinPercent,
    moverWinPercentBefore: evaluation.moverWinPercentBefore,
    moverWinPercentAfter: evaluation.moverWinPercentAfter,
    winPercentLoss: evaluation.winPercentLoss,
    ...(evaluation.bestMove === undefined ? {} : { bestMove: evaluation.bestMove }),
    classification: evaluation.classification,
    ...(evaluation.clockRemainingSec === undefined
      ? {}
      : { clockRemainingSec: evaluation.clockRemainingSec }),
    ...(evaluation.timeSpentSec === undefined ? {} : { timeSpentSec: evaluation.timeSpentSec }),
    clockBucket: evaluation.clockBucket,
    isKeyMomentCandidate: evaluation.isKeyMomentCandidate,
    fromPreExistingEval: evaluation.fromPreExistingEval,
    deepVerified
  };
}

export function gamePlyEvaluationFromStored(stored: StoredGamePlyEval): GamePlyEvaluation {
  const normalized = normalizeStoredGamePlyEvalMateSign(stored);
  const scoreAfter: AnalysisScore =
    normalized.evalKind === "mate"
      ? {
          kind: "mate",
          whiteMate: normalized.whiteScore,
          sideToMoveMate: normalized.sideToMoveScore
        }
      : {
          kind: "cp",
          whiteCentipawns: normalized.whiteScore,
          sideToMoveCentipawns: normalized.sideToMoveScore
        };

  return {
    ply: normalized.ply,
    moveNumber: normalized.moveNumber,
    color: normalized.color,
    uci: normalized.uci,
    san: normalized.san,
    fenBefore: normalized.fenBefore,
    fenAfter: normalized.fenAfter,
    scoreAfter,
    whiteWinPercent: normalized.whiteWinPercent,
    moverWinPercentBefore: normalized.moverWinPercentBefore,
    moverWinPercentAfter: normalized.moverWinPercentAfter,
    winPercentLoss: normalized.winPercentLoss,
    ...(normalized.bestMove === undefined ? {} : { bestMove: normalized.bestMove }),
    classification: normalized.classification,
    ...(normalized.clockRemainingSec === undefined
      ? {}
      : { clockRemainingSec: normalized.clockRemainingSec }),
    ...(normalized.timeSpentSec === undefined ? {} : { timeSpentSec: normalized.timeSpentSec }),
    clockBucket: normalized.clockBucket,
    isKeyMomentCandidate: normalized.isKeyMomentCandidate,
    fromPreExistingEval: normalized.fromPreExistingEval
  };
}

export function matchesGameAnalysisStatusFilter(
  status: GameAnalysisStatus,
  filterStatus: GameListFilter["analysisStatus"]
): boolean {
  if (filterStatus === undefined) {
    return true;
  }
  if (filterStatus === "analyzed") {
    return status === "pass1_done" || status === "complete";
  }
  if (filterStatus === "unanalyzed") {
    return status === "none" || status === "partial";
  }
  return status === filterStatus;
}

export function matchesUserPuzzleFilter(
  puzzle: StoredUserPuzzle,
  filter?: UserPuzzleFilter
): boolean {
  if (!filter?.includeArchived && puzzle.archived) {
    return false;
  }
  if (filter?.puzzleKind !== undefined && puzzle.puzzleKind !== filter.puzzleKind) {
    return false;
  }
  if (filter?.gameId !== undefined && puzzle.gameId !== filter.gameId) {
    return false;
  }
  if (filter?.timeClass !== undefined && puzzle.timeClass !== filter.timeClass) {
    return false;
  }
  if (filter?.minRating !== undefined && puzzle.rating < filter.minRating) {
    return false;
  }
  if (filter?.maxRating !== undefined && puzzle.rating > filter.maxRating) {
    return false;
  }
  const selectedThemes = namedThemesForSelection(filter?.themes);
  if (selectedThemes.length > 0 && !puzzleMatchesAnyTheme(puzzle.themes, selectedThemes)) {
    return false;
  }
  return true;
}

export function isEligibleUserGamePuzzleForMode(
  puzzle: Puzzle,
  mode: "standard" | "blitz" | "arrow_duel" | "custom"
): boolean {
  const kind = puzzle.userGameMeta?.puzzleKind;
  if (mode === "arrow_duel") {
    const wrongMove = puzzle.solutionMoves[0]?.trim().toLowerCase();
    const bestMove = puzzle.stockfishBestMove?.trim().toLowerCase();
    return (
      (kind === undefined || kind === "arrow_duel") &&
      Boolean(wrongMove) &&
      Boolean(bestMove) &&
      wrongMove !== bestMove
    );
  }
  return (kind === undefined || kind === "line") && puzzle.solutionMoves.length >= 2;
}

export function sameImportedGameDraft(
  existing: ImportedGameDraft,
  incoming: ImportedGameDraft
): boolean {
  return (
    existing.id === incoming.id &&
    existing.platform === incoming.platform &&
    existing.username === incoming.username &&
    existing.userColor === incoming.userColor &&
    existing.playedAt === incoming.playedAt &&
    existing.timeControl === incoming.timeControl &&
    existing.timeClass === incoming.timeClass &&
    existing.rated === incoming.rated &&
    existing.url === incoming.url &&
    existing.white.username === incoming.white.username &&
    existing.white.rating === incoming.white.rating &&
    existing.white.isAi === incoming.white.isAi &&
    existing.black.username === incoming.black.username &&
    existing.black.rating === incoming.black.rating &&
    existing.black.isAi === incoming.black.isAi &&
    existing.winner === incoming.winner &&
    existing.termination === incoming.termination &&
    existing.eco === incoming.eco &&
    existing.opening === incoming.opening &&
    existing.pgn === incoming.pgn
  );
}

export function inferUserGameMetaFromStoredGame(
  game: StoredImportedGame | undefined,
  gameMeta: ReplaceGameUserPuzzlesMeta
): ReplaceGameUserPuzzlesMeta {
  if (!game) {
    return gameMeta;
  }
  const opponent = game.userColor === "w" ? game.black : game.white;
  const user = game.userColor === "w" ? game.white : game.black;
  return {
    ...gameMeta,
    ...(gameMeta.opponentName === undefined && opponent.username
      ? { opponentName: opponent.username }
      : {}),
    ...(gameMeta.playedAt === undefined && game.playedAt ? { playedAt: game.playedAt } : {}),
    ...(gameMeta.timeClass === undefined && game.timeClass ? { timeClass: game.timeClass } : {}),
    ...(gameMeta.ratingAnchor === undefined && user.rating !== undefined
      ? { ratingAnchor: user.rating }
      : {})
  };
}

function normalizeUserPuzzleRating(ratingAnchor: number | undefined): number {
  if (ratingAnchor === undefined || !Number.isFinite(ratingAnchor)) {
    return DEFAULT_USER_GAME_PUZZLE_RATING;
  }
  return Math.max(400, Math.min(3500, Math.round(ratingAnchor)));
}

function fnv1a64Hex(input: string, offsetBasis: bigint): string {
  let hash = offsetBasis;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, "0");
}

export function isUserGameRatingKey(ratingKey: string): boolean {
  return ratingKey.startsWith(USER_GAME_RATING_KEY_PREFIX);
}

export function isUserGameSprintSession(
  session: Partial<Pick<ExportedSprintSession, "id" | "ratingKey" | "config">> | null | undefined
): boolean {
  if (!session || typeof session !== "object") {
    return false;
  }
  const id = typeof session.id === "string" ? session.id : "";
  const ratingKey = typeof session.ratingKey === "string" ? session.ratingKey : "";
  return (
    isUserGamePuzzleId(id) ||
    id.startsWith(USER_GAME_REVIEW_SESSION_PREFIX) ||
    isUserGameRatingKey(ratingKey) ||
    session.config?.userGamePuzzles !== undefined
  );
}

export function isUserGameProgressV2Identity(identity: ProgressV2RecordIdentity): boolean {
  switch (identity.kind) {
    case "review_schedule":
      return isUserGamePuzzleId(identity.entityKey.split("\u001f")[0] ?? "");
    case "rating":
      return isUserGameRatingKey(identity.entityKey.split("\u001f")[0] ?? "");
    case "sprint_session":
      return (
        isUserGamePuzzleId(identity.entityKey) ||
        identity.entityKey.startsWith(USER_GAME_REVIEW_SESSION_PREFIX)
      );
    case "attempt":
      return identity.entityKey.startsWith(USER_GAME_REVIEW_ATTEMPT_PREFIX);
    default:
      return false;
  }
}

export function filterOutUserGameProgressV2Data(data: LocalDataExport): LocalDataExport {
  const userGameAttemptSessionIds = new Set<string>();
  const nonUserGameAttemptSessionIds = new Set<string>();
  for (const attempt of data.attempts) {
    if (isUserGamePuzzleId(attempt.puzzleId)) {
      userGameAttemptSessionIds.add(attempt.sessionId);
    } else {
      nonUserGameAttemptSessionIds.add(attempt.sessionId);
    }
  }
  const excludedSessionIds = new Set<string>();
  for (const session of data.sprintSessions) {
    if (
      isUserGameSprintSession(session) ||
      (userGameAttemptSessionIds.has(session.id) &&
        !nonUserGameAttemptSessionIds.has(session.id))
    ) {
      excludedSessionIds.add(session.id);
    }
  }

  return {
    ...data,
    ratings: data.ratings.filter((rating) => !isUserGameRatingKey(rating.key)),
    attempts: data.attempts.filter((attempt) => !isUserGamePuzzleId(attempt.puzzleId)),
    reviewQueue: data.reviewQueue.filter((review) => !isUserGamePuzzleId(review.puzzleId)),
    ...(data.reviewRemovals === undefined
      ? {}
      : {
          reviewRemovals: data.reviewRemovals.filter(
            (removal) => !isUserGamePuzzleId(removal.puzzleId)
          )
        }),
    sprintSessions: data.sprintSessions.filter((session) => !excludedSessionIds.has(session.id))
  };
}

