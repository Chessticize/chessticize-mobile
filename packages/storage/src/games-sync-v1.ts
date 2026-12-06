import {
  isUserGamePuzzleId,
  MAIA_TIME_CLASSES,
  normalizePremoveMode,
  openingTriageDecisionKey,
  preferredMaiaRatingAnchor,
  preferredReviewScheduleChange,
  recomputeMaiaRatingFromGames,
  reviewScheduleChangedAt,
  type MaiaRatedGameRecord,
  type MaiaRatingAnchorRecord,
  type MaiaSetupPreferences,
  type MaiaTimeClass,
  type PremoveMode,
  type RatingRecord,
  type ReviewContext,
  type ReviewQueueState,
  type ReviewScheduleRemoval,
  type UserGamePuzzleRatingSource
} from "../../core/src/index.ts";
import { preferredAttemptHistoryRow } from "./attempt-sync.ts";
import {
  compareCanonicalUserPuzzleDecisionWinner,
  isExplicitlyUserArchivedPuzzle,
  isUserGameRatingKey,
  normalizeStoredGamePlyEvalMateSign,
  puzzleDecisionPositionKey,
  USER_PUZZLE_CONTENT_REVISION,
  userPuzzleDecisionKey,
  type GameAnalysisStatus,
  type LinkedGameAccount,
  type LinkedGameAccountPlatform,
  type StoredGamePlyEval,
  type StoredImportedGame,
  type StoredUserPuzzle
} from "./game-review-store.ts";
import {
  normalizeStoredOpeningPuzzle,
  type StoredOpeningNodeEval,
  type StoredOpeningPuzzle,
  type StoredOpeningTriageDecision
} from "./opening-repertoire-store.ts";
import {
  DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES,
  type ExportedReviewQueueState,
  type GameReviewAutoSyncCooldownMinutes,
  type PracticeSettings
} from "./practice-store.ts";
import {
  normalizeAppearancePreference,
  normalizeBoardTheme,
  normalizeGameReviewAutoSyncCooldownMinutes,
  normalizePieceSet
} from "./practice-settings.ts";
import {
  fingerprintOpaqueToken,
  ProgressV2ChangeTokenExpiredError,
  ProgressV2SyncCancelledError,
  ratingEntityKey,
  reviewEntityKey,
  type ProgressV2ChangePage,
  type ProgressV2DeletedRecord,
  type ProgressV2ModifyResult
} from "./progress-sync-v2.ts";
import type { AttemptHistoryRow } from "./query-types.ts";

export const GAMES_V1_ZONE_NAME = "GamesV1";
export const GAMES_V1_RECORD_TYPE = "ProgressV2Record";
/** Reuses CloudKit ProgressV2Record schemaVersion=2 so zero CloudKit Dashboard schema deployment is needed. */
export const GAMES_V1_CLOUDKIT_SCHEMA_VERSION = 2 as const;
export const GAMES_V1_FORMAT_VERSION = 1 as const;
export const OPENING_EVAL_SHARD_COUNT = 64;
export const GAMES_V1_MAX_BATCH_RECORDS = 50;
export const GAMES_V1_MAX_BATCH_BYTES = 512 * 1024;

export class GamesV1LimitExceededError extends Error {
  constructor(message = "CloudKit GamesV1 modify batch exceeded the request size limit") {
    super(message);
    this.name = "GamesV1LimitExceededError";
  }
}

export type GamesV1RecordKind =
  | "linked_account"
  | "imported_game"
  | "user_puzzle"
  | "opening_puzzle"
  | "opening_eval_shard"
  | "opening_triage"
  | "ug_attempt"
  | "ug_review_schedule"
  | "ug_rating"
  | "maia_rated_game"
  | "maia_rating_anchor"
  | "games_preferences";

export interface GamesV1RecordIdentity {
  kind: GamesV1RecordKind;
  entityKey: string;
}

export interface GamesV1OutboxEntry extends GamesV1RecordIdentity {
  enqueuedAt: string;
  revision: number;
}

export interface GamesV1OutboxStats {
  pendingCount: number;
  oldestEnqueuedAt?: string;
}

export interface GamesV1Record {
  recordName: string;
  kind: GamesV1RecordKind;
  schemaVersion: typeof GAMES_V1_CLOUDKIT_SCHEMA_VERSION;
  payload: string;
}

export interface GamesV1Tombstone extends GamesV1RecordIdentity {
  deletedAt: string;
}

export interface GamesV1SyncedPreferences {
  arrowDuel: {
    opponentReplyEnabled: boolean;
  };
  appearance: PracticeSettings["appearance"];
  lightBoardTheme: PracticeSettings["lightBoardTheme"];
  darkBoardTheme: PracticeSettings["darkBoardTheme"];
  pieceSet: PracticeSettings["pieceSet"];
  gameReview: {
    autoAddRecommendedToReview: boolean;
    autoSyncCooldownMinutes: GameReviewAutoSyncCooldownMinutes;
  };
  premoveMode?: PremoveMode;
  maiaSetup: MaiaSetupPreferences;
}

export interface GamesV1ImportedGameBundle {
  game: StoredImportedGame;
  plyEvals: StoredGamePlyEval[];
}

export interface GamesV1OpeningEvalShard {
  shardKey: string;
  evals: StoredOpeningNodeEval[];
}

export interface GamesV1LocalState {
  zoneInitialized: boolean;
  serverChangeToken?: string;
  serverChangeTokenFingerprint?: string;
  outboxSeededAt?: string;
  lastPullAt?: string;
  lastPushAt?: string;
}

export type GamesV1StatePatch = {
  zoneInitialized?: boolean;
  serverChangeToken?: string | null;
  serverChangeTokenFingerprint?: string | null;
  outboxSeededAt?: string | null;
  lastPullAt?: string | null;
  lastPushAt?: string | null;
};

export interface GamesV1LocalSnapshot {
  settings: PracticeSettings;
  maiaSetup: MaiaSetupPreferences;
  linkedAccounts: LinkedGameAccount[];
  importedGames: GamesV1ImportedGameBundle[];
  userPuzzles: StoredUserPuzzle[];
  openingPuzzles: StoredOpeningPuzzle[];
  openingNodeEvals: StoredOpeningNodeEval[];
  openingTriageDecisions?: StoredOpeningTriageDecision[];
  ugAttempts: AttemptHistoryRow[];
  ugReviewQueue: ExportedReviewQueueState[];
  ugReviewRemovals: ReviewScheduleRemoval[];
  ugRatings: RatingRecord[];
  maiaRatedGames: MaiaRatedGameRecord[];
  maiaRatingAnchors: MaiaRatingAnchorRecord[];
}

export interface GamesV1RemoteMergeBatch {
  linkedAccounts: LinkedGameAccount[];
  importedGames: GamesV1ImportedGameBundle[];
  userPuzzles: StoredUserPuzzle[];
  openingPuzzles: StoredOpeningPuzzle[];
  openingEvalShards: GamesV1OpeningEvalShard[];
  openingTriageDecisions?: StoredOpeningTriageDecision[];
  /** Internal hint set by chunked apply on non-final triage chunks to defer existing-schedule scan until the final chunk. */
  deferTriageScheduleReconcile?: boolean;
  /** Internal active triage decision keys accumulated from earlier deferred chunks to reconcile once on the final chunk. */
  reconcileActiveTriageKeys?: string[];
  ugAttempts: AttemptHistoryRow[];
  ugReviewQueue: ExportedReviewQueueState[];
  ugReviewRemovals: ReviewScheduleRemoval[];
  ugRatings: RatingRecord[];
  maiaRatedGames: MaiaRatedGameRecord[];
  maiaRatingAnchors: MaiaRatingAnchorRecord[];
  preferences?: GamesV1SyncedPreferences;
  tombstones: GamesV1Tombstone[];
}

export interface GamesV1Persistence {
  readState(): GamesV1LocalState;
  writeState(patch: GamesV1StatePatch): void;
  readSyncedHashes(): Map<string, string>;
  writeSyncedHashes(updates: ReadonlyMap<string, string>, deletes?: readonly string[]): void;
  stageOutbox(entries: readonly GamesV1RecordIdentity[], enqueuedAt: string): void;
  listOutbox(limit?: number): GamesV1OutboxEntry[];
  hasOutbox(identity: GamesV1RecordIdentity): boolean;
  getOutboxStats(): GamesV1OutboxStats;
  acknowledgeOutbox(entries: readonly GamesV1OutboxEntry[], pushedAt: string): void;
  resolveOutboxRecordValues(identities: readonly GamesV1RecordIdentity[]): Map<string, unknown>;
  listTombstones(): GamesV1Tombstone[];
  recordTombstones(tombstones: readonly GamesV1Tombstone[]): void;
  clearTombstone(identity: GamesV1RecordIdentity): void;
  exportGamesV1Snapshot(): GamesV1LocalSnapshot;
  applyGamesV1RemoteBatch(
    batch: GamesV1RemoteMergeBatch,
    statePatch: GamesV1StatePatch,
    syncedHashUpdates: ReadonlyMap<string, string>
  ): GamesV1ApplyResult;
}

export interface GamesV1ApplyResult {
  linkedAccounts: number;
  importedGames: number;
  /** Newly created games that did not exist locally before this sync. */
  newGames: number;
  /** Games whose analysisStatus newly became "complete" during this sync. */
  analyzedGames: number;
  userPuzzles: number;
  /** Newly added non-archived user-game puzzles that did not exist locally. */
  newUserPuzzles: number;
  openingPuzzles: number;
  /** Newly added opening puzzles that did not exist locally. */
  newOpeningPuzzles: number;
  openingNodeEvals: number;
  openingTriage?: number;
  ugAttempts: number;
  ugReviewQueue: number;
  maiaRatedGames: number;
  tombstonesApplied: number;
}

export type GamesV1SyncProgress =
  | {
      phase: "pulling";
      pulledRecords: number;
    }
  | {
      phase: "applying";
      appliedItems: number;
      totalItems: number;
    }
  | {
      phase: "pushing";
      pushedRecords: number;
      remainingRecords: number;
      totalRecords: number;
    };

export interface GamesV1SyncStore {
  getSettings(): PracticeSettings;
  readonly gamesV1: GamesV1Persistence;
}

export interface GamesV1PersistenceHost {
  readonly gamesV1?: GamesV1Persistence;
}

export interface GamesV1ZoneTransport {
  ensureZone(): Promise<void>;
  fetchZoneChanges(previousToken?: string): Promise<ProgressV2ChangePage>;
  modifyRecords(input: {
    saving: readonly GamesV1Record[];
    deleting: readonly string[];
  }): Promise<ProgressV2ModifyResult>;
}

export interface GamesV1SyncOptions {
  now?: () => string;
  isCurrent?: () => boolean;
  maxBatchRecords?: number;
  maxBatchBytes?: number;
  /**
   * Optional event-loop yield hook used between heavy chunked decode/apply/seed/push
   * steps so the JS thread stays responsive. Defaults to `setTimeout(resolve, 0)`.
   */
  yieldToEventLoop?: () => Promise<void>;
  /**
   * Invoked as Phase-1 remote changes are applied locally (incrementally per chunk on
   * large pulls, and immediately on small pulls — always before outbox seeding and
   * Phase-2 CloudKit pushes) so the UI can refresh counts and game lists in real time.
   */
  onRemoteApplied?: (applied: GamesV1ApplyResult) => void;
  /**
   * Optional progress callback invoked across pull pages, chunked local apply, and
   * batched outbox pushes so UI surfaces can display non-intrusive transfer progress.
   */
  onProgress?: (progress: GamesV1SyncProgress) => void;
}

export function hasGamesV1RemoteChanges(applied: GamesV1ApplyResult): boolean {
  return (
    applied.linkedAccounts > 0 ||
    applied.importedGames > 0 ||
    applied.userPuzzles > 0 ||
    applied.openingPuzzles > 0 ||
    applied.openingNodeEvals > 0 ||
    (applied.openingTriage ?? 0) > 0 ||
    applied.ugAttempts > 0 ||
    applied.ugReviewQueue > 0 ||
    applied.maiaRatedGames > 0 ||
    applied.tombstonesApplied > 0
  );
}

function defaultYieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function yieldSlice(options: GamesV1SyncOptions): Promise<void> {
  const yieldFn = options.yieldToEventLoop ?? defaultYieldToEventLoop;
  await yieldFn();
  assertCurrent(options);
}

export interface GamesV1SyncResult {
  status: "disabled" | "synced";
  pulledRecordCount: number;
  pushedRecordCount: number;
  applied: GamesV1ApplyResult;
}

interface GamesV1PresentPayload {
  formatVersion: typeof GAMES_V1_FORMAT_VERSION;
  kind: GamesV1RecordKind;
  entityKey: string;
  state: "present";
  value: unknown;
}

interface GamesV1DeletedPayload {
  formatVersion: typeof GAMES_V1_FORMAT_VERSION;
  kind: GamesV1RecordKind;
  entityKey: string;
  state: "deleted";
  deletedAt: string;
}

type GamesV1Payload = GamesV1PresentPayload | GamesV1DeletedPayload;

const EMPTY_APPLY_RESULT: GamesV1ApplyResult = {
  linkedAccounts: 0,
  importedGames: 0,
  newGames: 0,
  analyzedGames: 0,
  userPuzzles: 0,
  newUserPuzzles: 0,
  openingPuzzles: 0,
  newOpeningPuzzles: 0,
  openingNodeEvals: 0,
  openingTriage: 0,
  ugAttempts: 0,
  ugReviewQueue: 0,
  maiaRatedGames: 0,
  tombstonesApplied: 0
};

const ANALYSIS_STATUS_RANK: Readonly<Record<GameAnalysisStatus, number>> = {
  none: 0,
  partial: 1,
  pass1_done: 2,
  complete: 3
};

const RATING_SOURCE_RANK: Readonly<Record<UserGamePuzzleRatingSource, number>> = {
  game_anchor: 1,
  sf_heuristic_v1: 2,
  maia2_sf_v1: 3,
  sf_heuristic_v2: 4,
  maia2_sf_v2: 5
};

const RECORD_FRAMING_OVERHEAD_BYTES = 256;
const OUTBOX_FETCH_PAGE_SIZE = 40;
const DECODE_CHUNK_SIZE = 20;
const APPLY_GAMES_CHUNK_SIZE = 15;
const APPLY_PUZZLES_CHUNK_SIZE = 40;
const APPLY_OPENING_SHARDS_CHUNK_SIZE = 8;
const APPLY_PROGRESS_CHUNK_SIZE = 100;
const HASH_WRITE_CHUNK_SIZE = 150;
const SEED_CHUNK_SIZE = 25;
const PUSH_ENCODE_CHUNK_SIZE = 20;

export const GAMES_V1_OUTBOX_KIND_PRIORITY: Readonly<Record<GamesV1RecordKind, number>> = {
  linked_account: 0,
  games_preferences: 0,
  maia_rating_anchor: 0,
  imported_game: 1,
  user_puzzle: 2,
  opening_puzzle: 2,
  opening_eval_shard: 2,
  opening_triage: 2,
  maia_rated_game: 2,
  ug_attempt: 3,
  ug_review_schedule: 3,
  ug_rating: 3
};

export function openingEvalShardKey(fenKey: string): string {
  // Exact low-6-bit equivalence of 64-bit FNV-1a (`0xcbf29ce484222325n`, prime `0x100000001b3n`)
  // mod 64 without heap-allocating BigInts on Hermes.
  let hash = 0x25; // 0xcbf29ce484222325n & 63n
  for (let i = 0; i < fenKey.length; i += 1) {
    hash = ((hash ^ (fenKey.charCodeAt(i) & 63)) * 0x33) & 63; // 0x100000001b3n & 63n === 0x33
  }
  return `s${String(hash).padStart(2, "0")}`;
}

export function linkedAccountEntityKey(
  platform: LinkedGameAccountPlatform,
  username: string
): string {
  return `${platform}:${username.trim().toLowerCase()}`;
}

export function gamesV1IdentityMapKey(identity: GamesV1RecordIdentity): string {
  return `${identity.kind}\u0000${identity.entityKey}`;
}

export function gamesV1RecordName(identity: GamesV1RecordIdentity): string {
  return `g1|${identity.kind}|${encodeURIComponent(identity.entityKey)}`;
}

export function parseGamesV1RecordName(recordName: string): GamesV1RecordIdentity | undefined {
  const match = /^g1\|([^|]+)\|(.*)$/.exec(recordName);
  if (!match || !isGamesV1RecordKind(match[1])) {
    return undefined;
  }
  try {
    return { kind: match[1], entityKey: decodeURIComponent(match[2] ?? "") };
  } catch {
    return undefined;
  }
}

export function isGamesV1RecordKind(value: unknown): value is GamesV1RecordKind {
  return (
    value === "linked_account" ||
    value === "imported_game" ||
    value === "user_puzzle" ||
    value === "opening_puzzle" ||
    value === "opening_eval_shard" ||
    value === "opening_triage" ||
    value === "ug_attempt" ||
    value === "ug_review_schedule" ||
    value === "ug_rating" ||
    value === "maia_rated_game" ||
    value === "maia_rating_anchor" ||
    value === "games_preferences"
  );
}

/**
 * Deterministic, monotonic merge for two `LinkedGameAccount` records (same platform + username).
 * Keeps earliest `createdAt` and latest `lastSyncedAt` so two devices syncing the same linked
 * account never regress each other's incremental sync watermark.
 */
export function mergeLinkedGameAccounts(
  local: LinkedGameAccount,
  incoming: LinkedGameAccount
): LinkedGameAccount {
  const createdAt =
    local.createdAt <= incoming.createdAt ? local.createdAt : incoming.createdAt;
  const lastSyncedAt = maxOptionalIso(local.lastSyncedAt, incoming.lastSyncedAt);
  return {
    platform: local.platform,
    username: local.username || incoming.username,
    createdAt,
    ...(lastSyncedAt !== undefined ? { lastSyncedAt } : {})
  };
}

/**
 * Deterministic, monotonic merge for two `StoredImportedGame` + `StoredGamePlyEval[]` bundles
 * with the same deterministic `game.id`.
 *
 * Guarantees that if Device A and Device B independently import the same Chess.com / Lichess game
 * (or both analyze it), analysis progress never regresses (`complete > pass1_done > partial > none`),
 * richer ply evaluations win, and both devices converge identically.
 */
export function mergeImportedGameBundles(
  local: GamesV1ImportedGameBundle,
  incoming: GamesV1ImportedGameBundle
): GamesV1ImportedGameBundle {
  const localRank = ANALYSIS_STATUS_RANK[local.game.analysisStatus] ?? 0;
  const incomingRank = ANALYSIS_STATUS_RANK[incoming.game.analysisStatus] ?? 0;

  let preferredAnalysis: GamesV1ImportedGameBundle;
  let other: GamesV1ImportedGameBundle;
  if (incomingRank !== localRank) {
    preferredAnalysis = incomingRank > localRank ? incoming : local;
    other = incomingRank > localRank ? local : incoming;
  } else if (incoming.plyEvals.length !== local.plyEvals.length) {
    preferredAnalysis = incoming.plyEvals.length > local.plyEvals.length ? incoming : local;
    other = incoming.plyEvals.length > local.plyEvals.length ? local : incoming;
  } else if (incoming.game.analysisCheckpointPly !== local.game.analysisCheckpointPly) {
    preferredAnalysis =
      incoming.game.analysisCheckpointPly > local.game.analysisCheckpointPly ? incoming : local;
    other =
      incoming.game.analysisCheckpointPly > local.game.analysisCheckpointPly ? local : incoming;
  } else {
    const incomingDeep = countDeepVerified(incoming.plyEvals);
    const localDeep = countDeepVerified(local.plyEvals);
    if (incomingDeep !== localDeep) {
      preferredAnalysis = incomingDeep > localDeep ? incoming : local;
      other = incomingDeep > localDeep ? local : incoming;
    } else {
      preferredAnalysis = incoming.game.updatedAt > local.game.updatedAt ? incoming : local;
      other = preferredAnalysis === incoming ? local : incoming;
    }
  }

  const createdAt =
    local.game.createdAt <= incoming.game.createdAt ? local.game.createdAt : incoming.game.createdAt;
  const updatedAt =
    local.game.updatedAt >= incoming.game.updatedAt ? local.game.updatedAt : incoming.game.updatedAt;
  const whiteAccuracy = preferredAnalysis.game.whiteAccuracy ?? other.game.whiteAccuracy;
  const blackAccuracy = preferredAnalysis.game.blackAccuracy ?? other.game.blackAccuracy;
  const puzzleCount = Math.max(local.game.puzzleCount, incoming.game.puzzleCount);

  return {
    game: {
      ...other.game,
      ...preferredAnalysis.game,
      analysisStatus: preferredAnalysis.game.analysisStatus,
      analysisCheckpointPly: Math.max(
        preferredAnalysis.game.analysisCheckpointPly,
        other.game.analysisCheckpointPly
      ),
      ...(whiteAccuracy !== undefined ? { whiteAccuracy } : {}),
      ...(blackAccuracy !== undefined ? { blackAccuracy } : {}),
      puzzleCount,
      createdAt,
      updatedAt
    },
    plyEvals:
      preferredAnalysis.plyEvals.length > 0
        ? preferredAnalysis.plyEvals.map((e) => normalizeStoredGamePlyEvalMateSign({ ...e }))
        : other.plyEvals.map((e) => normalizeStoredGamePlyEvalMateSign({ ...e }))
  };
}

function storedUserPuzzleContentSignature(puzzle: StoredUserPuzzle): string {
  return [
    puzzle.solutionMoves.join(","),
    puzzle.punishmentLine?.join(",") ?? "",
    puzzle.momentKind,
    puzzle.themes.join(","),
    puzzle.stockfishBestMove ?? "",
    puzzle.stockfishEval ?? "",
    puzzle.stockfishEvalAfterFirstMove ?? "",
    puzzle.caliberScore ?? "",
    puzzle.gamePly,
    puzzle.gameMoveNumber,
    puzzle.clockRemainingSec ?? "",
    puzzle.timeSpentSec ?? "",
    puzzle.archived ? "1" : "0",
    puzzle.archiveReason ?? ""
  ].join("|");
}

function compareStoredUserPuzzleContent(left: StoredUserPuzzle, right: StoredUserPuzzle): number {
  const leftRev = left.contentRevision ?? 1;
  const rightRev = right.contentRevision ?? 1;
  if (leftRev !== rightRev) {
    return leftRev - rightRev;
  }
  if (left.createdAt !== right.createdAt) {
    // Earlier createdAt wins when contentRevision is tied.
    return left.createdAt < right.createdAt ? 1 : -1;
  }
  const leftSig = storedUserPuzzleContentSignature(left);
  const rightSig = storedUserPuzzleContentSignature(right);
  if (leftSig !== rightSig) {
    return leftSig > rightSig ? 1 : -1;
  }
  return 0;
}

/**
 * Deterministic, commutative merge for two `StoredUserPuzzle` records with the same `id`.
 * Prefers newer `contentRevision` (so both punishment-line shortening and extension converge cleanly
 * over legacy rev-1 copies), higher difficulty rating provenance (`maia2_sf_v1 > sf_heuristic_v1 > game_anchor`),
 * preserves archived state monotonically, and converges across devices regardless of sync order.
 */
export function mergeStoredUserPuzzles(
  local: StoredUserPuzzle,
  incoming: StoredUserPuzzle
): StoredUserPuzzle {
  const localQuality = local.ratingSource ? (RATING_SOURCE_RANK[local.ratingSource] ?? 0) : 0;
  const incomingQuality = incoming.ratingSource
    ? (RATING_SOURCE_RANK[incoming.ratingSource] ?? 0)
    : 0;
  const base = compareStoredUserPuzzleContent(incoming, local) > 0 ? incoming : local;
  const ratingWinner =
    incomingQuality > localQuality
      ? incoming
      : localQuality > incomingQuality
        ? local
        : incoming.createdAt !== local.createdAt
          ? incoming.createdAt < local.createdAt
            ? incoming
            : local
          : incoming.rating !== local.rating
            ? incoming.rating > local.rating
              ? incoming
              : local
            : base;
  const userArchived =
    isExplicitlyUserArchivedPuzzle(local) || isExplicitlyUserArchivedPuzzle(incoming);
  const mergedArchived = userArchived ? true : Boolean(base.archived);
  const mergedArchiveReason = userArchived
    ? "user"
    : mergedArchived
      ? (base.archiveReason ?? "retired")
      : undefined;
  const { archiveReason: _ignoredArchiveReason, ...baseWithoutArchiveReason } = base;
  return {
    ...baseWithoutArchiveReason,
    rating: ratingWinner.rating,
    ...(ratingWinner.ratingSource !== undefined
      ? { ratingSource: ratingWinner.ratingSource }
      : {}),
    archived: mergedArchived,
    ...(mergedArchiveReason !== undefined ? { archiveReason: mergedArchiveReason } : {}),
    createdAt: local.createdAt <= incoming.createdAt ? local.createdAt : incoming.createdAt,
    contentRevision: Math.max(local.contentRevision ?? 1, incoming.contentRevision ?? 1)
  };
}

function canonicalOpeningSfLaneKey(record: StoredOpeningNodeEval): string {
  return JSON.stringify({
    depth: record.depth,
    requestedMultiPv: record.requestedMultiPv ?? null,
    lines: record.lines.map((line) => ({
      move: line.move,
      score: line.score,
      pv: line.pv ?? null
    }))
  });
}

function canonicalOpeningMaiaLaneKey(record: StoredOpeningNodeEval): string {
  const probs = record.maiaMoveProbabilities;
  const sortedEntries = probs
    ? Object.keys(probs)
        .sort()
        .map((k) => [k, probs[k]])
    : null;
  return JSON.stringify({
    band: record.maiaRatingBand ?? null,
    fullLegal: Boolean(record.maiaFullLegal),
    probs: sortedEntries
  });
}

/**
 * Pure Stockfish-lane total order (completely decoupled from shared record `updatedAt` and
 * Maia fields so mixed-lane 3-device merges are strictly associative, commutative, and idempotent).
 * Returns > 0 if `a` beats `b`, < 0 if `b` beats `a`, 0 if equal.
 */
function compareOpeningSfLane(a: StoredOpeningNodeEval, b: StoredOpeningNodeEval): number {
  const aHasLines = a.lines.length > 0 ? 1 : 0;
  const bHasLines = b.lines.length > 0 ? 1 : 0;
  if (aHasLines !== bHasLines) return aHasLines - bHasLines;
  if (a.depth !== b.depth) return a.depth - b.depth;
  const aWidth = aHasLines ? (a.requestedMultiPv ?? 3) : 0;
  const bWidth = bHasLines ? (b.requestedMultiPv ?? 3) : 0;
  if (aWidth !== bWidth) return aWidth - bWidth;
  if (a.lines.length !== b.lines.length) return a.lines.length - b.lines.length;
  const aExplicitWidth = a.requestedMultiPv !== undefined ? 1 : 0;
  const bExplicitWidth = b.requestedMultiPv !== undefined ? 1 : 0;
  if (aExplicitWidth !== bExplicitWidth) return aExplicitWidth - bExplicitWidth;
  const keyA = canonicalOpeningSfLaneKey(a);
  const keyB = canonicalOpeningSfLaneKey(b);
  if (keyA === keyB) return 0;
  return keyA > keyB ? 1 : -1;
}

function effectiveOpeningMaiaUpdatedAt(record: StoredOpeningNodeEval): string {
  return record.maiaUpdatedAt ?? record.updatedAt;
}

/**
 * Pure Maia-lane total order (completely decoupled from Stockfish-only writes via
 * `maiaUpdatedAt`, falling back to `updatedAt` on legacy records). Preserves newer
 * rating-band backfills in either direction (upward OR downward) while staying strictly
 * associative, commutative, and idempotent across mixed-lane and mixed-`fullLegal` triples.
 */
function compareOpeningMaiaLane(a: StoredOpeningNodeEval, b: StoredOpeningNodeEval): number {
  const aHasMaia =
    a.maiaMoveProbabilities && Object.keys(a.maiaMoveProbabilities).length > 0 ? 1 : 0;
  const bHasMaia =
    b.maiaMoveProbabilities && Object.keys(b.maiaMoveProbabilities).length > 0 ? 1 : 0;
  if (aHasMaia !== bHasMaia) return aHasMaia - bHasMaia;
  if (!aHasMaia) return 0;
  const aFullLegal = a.maiaFullLegal ? 1 : 0;
  const bFullLegal = b.maiaFullLegal ? 1 : 0;
  if (aFullLegal !== bFullLegal) return aFullLegal - bFullLegal;
  const aMaiaAt = effectiveOpeningMaiaUpdatedAt(a);
  const bMaiaAt = effectiveOpeningMaiaUpdatedAt(b);
  if (aMaiaAt !== bMaiaAt) return aMaiaAt > bMaiaAt ? 1 : -1;
  const keyA = canonicalOpeningMaiaLaneKey(a);
  const keyB = canonicalOpeningMaiaLaneKey(b);
  if (keyA !== keyB) return keyA > keyB ? 1 : -1;
  const aExplicitMaiaTs = a.maiaUpdatedAt !== undefined ? 1 : 0;
  const bExplicitMaiaTs = b.maiaUpdatedAt !== undefined ? 1 : 0;
  return aExplicitMaiaTs - bExplicitMaiaTs;
}

/**
 * Deterministic, monotonic merge for two `StoredOpeningNodeEval` entries for the same `fenKey`.
 * Stockfish and Maia lanes are merged independently with total orders so multi-device
 * convergence is associative, commutative, idempotent, and immune to cross-lane timestamp inflation.
 */
export function mergeStoredOpeningNodeEvals(
  local: StoredOpeningNodeEval,
  incoming: StoredOpeningNodeEval
): StoredOpeningNodeEval {
  const sfWinner = compareOpeningSfLane(incoming, local) > 0 ? incoming : local;
  const maiaCmp = compareOpeningMaiaLane(incoming, local);
  const maiaWinner = maiaCmp > 0 ? incoming : local;
  const maiaSource =
    maiaWinner.maiaMoveProbabilities && Object.keys(maiaWinner.maiaMoveProbabilities).length > 0
      ? maiaWinner
      : undefined;
  const mergedUpdatedAt =
    local.updatedAt >= incoming.updatedAt ? local.updatedAt : incoming.updatedAt;
  const mergedMaiaUpdatedAt = maiaSource
    ? maiaSource.maiaUpdatedAt !== undefined
      ? maiaSource.maiaUpdatedAt
      : maiaSource.updatedAt !== mergedUpdatedAt
        ? maiaSource.updatedAt
        : undefined
    : undefined;

  return {
    fenKey: local.fenKey,
    depth: sfWinner.depth,
    ...(sfWinner.requestedMultiPv !== undefined
      ? { requestedMultiPv: sfWinner.requestedMultiPv }
      : {}),
    lines: sfWinner.lines.map((line) => ({
      move: line.move,
      score: { ...line.score },
      ...(line.pv ? { pv: [...line.pv] } : {})
    })),
    ...(maiaSource?.maiaRatingBand !== undefined ? { maiaRatingBand: maiaSource.maiaRatingBand } : {}),
    ...(maiaSource?.maiaMoveProbabilities !== undefined
      ? { maiaMoveProbabilities: { ...maiaSource.maiaMoveProbabilities } }
      : {}),
    ...(maiaSource?.maiaFullLegal ? { maiaFullLegal: true } : {}),
    ...(mergedMaiaUpdatedAt !== undefined ? { maiaUpdatedAt: mergedMaiaUpdatedAt } : {}),
    updatedAt: mergedUpdatedAt
  };
}

export function mergeOpeningEvalShards(
  localEvals: readonly StoredOpeningNodeEval[],
  incomingEvals: readonly StoredOpeningNodeEval[]
): {
  merged: StoredOpeningNodeEval[];
  changedLocal: StoredOpeningNodeEval[];
  differsFromIncoming: boolean;
} {
  const localByFen = new Map(localEvals.map((item) => [item.fenKey, item]));
  const incomingByFen = new Map(incomingEvals.map((item) => [item.fenKey, item]));
  const allFens = new Set<string>([...localByFen.keys(), ...incomingByFen.keys()]);
  const merged: StoredOpeningNodeEval[] = [];
  const changedLocal: StoredOpeningNodeEval[] = [];
  let differsFromIncoming = false;

  for (const fenKey of [...allFens].sort((left, right) => left.localeCompare(right))) {
    const local = localByFen.get(fenKey);
    const incoming = incomingByFen.get(fenKey);
    if (local && incoming) {
      const combined = mergeStoredOpeningNodeEvals(local, incoming);
      merged.push(combined);
      if (hashCanonicalValue(combined) !== hashCanonicalValue(local)) {
        changedLocal.push(combined);
      }
      if (hashCanonicalValue(combined) !== hashCanonicalValue(incoming)) {
        differsFromIncoming = true;
      }
    } else if (incoming) {
      merged.push(incoming);
      changedLocal.push(incoming);
    } else if (local) {
      merged.push(local);
      differsFromIncoming = true;
    }
  }

  return { merged, changedLocal, differsFromIncoming };
}

/**
 * Pure total-order LWW merge for `StoredOpeningTriageDecision` records sharing a `decisionKey`.
 * Strictly associative, commutative, and idempotent across all 3-device merge orders; tolerates
 * unknown future status values deterministically without throwing.
 */
export function mergeStoredOpeningTriageDecisions(
  local: StoredOpeningTriageDecision,
  incoming: StoredOpeningTriageDecision
): StoredOpeningTriageDecision {
  if (incoming.updatedAt !== local.updatedAt) {
    return incoming.updatedAt > local.updatedAt ? { ...incoming } : { ...local };
  }
  const keyLocal = `${local.status}\u001f${local.color}\u001f${local.fenKey}\u001f${local.moveUci}`;
  const keyIncoming = `${incoming.status}\u001f${incoming.color}\u001f${incoming.fenKey}\u001f${incoming.moveUci}`;
  return keyIncoming >= keyLocal ? { ...incoming } : { ...local };
}

/**
 * Deterministic, commutative merge for two `StoredOpeningPuzzle` records with the same `id`.
 * Normalizes both copies, prefers newer `updatedAt` (breaking ties deterministically), and
 * preserves earliest `createdAt`.
 */
export function mergeStoredOpeningPuzzles(
  localRaw: StoredOpeningPuzzle,
  incomingRaw: StoredOpeningPuzzle
): StoredOpeningPuzzle {
  const local = normalizeStoredOpeningPuzzle(localRaw);
  const incoming = normalizeStoredOpeningPuzzle(incomingRaw);
  let winner: StoredOpeningPuzzle;
  if (incoming.updatedAt !== local.updatedAt) {
    winner = incoming.updatedAt > local.updatedAt ? incoming : local;
  } else if (incoming.archived !== local.archived) {
    winner = incoming.archived ? local : incoming;
  } else if ((incoming.punishmentLine?.length ?? 0) !== (local.punishmentLine?.length ?? 0)) {
    winner = (incoming.punishmentLine?.length ?? 0) > (local.punishmentLine?.length ?? 0)
      ? incoming
      : local;
  } else {
    winner = hashCanonicalValue(incoming) >= hashCanonicalValue(local) ? incoming : local;
  }
  const themes = winner.themes.includes("opening")
    ? [...winner.themes]
    : ["opening", ...winner.themes];
  return {
    ...winner,
    themes,
    solutionMoves: [...winner.solutionMoves],
    ...(winner.punishmentLine !== undefined ? { punishmentLine: [...winner.punishmentLine] } : {}),
    createdAt: local.createdAt <= incoming.createdAt ? local.createdAt : incoming.createdAt,
    updatedAt: local.updatedAt >= incoming.updatedAt ? local.updatedAt : incoming.updatedAt
  };
}

export function extractGamesV1Preferences(
  settings: PracticeSettings,
  maiaSetup: MaiaSetupPreferences
): GamesV1SyncedPreferences {
  return {
    arrowDuel: {
      opponentReplyEnabled: Boolean(settings.arrowDuel?.opponentReplyEnabled ?? true)
    },
    appearance: normalizeAppearancePreference(settings.appearance),
    lightBoardTheme: normalizeBoardTheme(settings.lightBoardTheme, settings.lightBoardTheme),
    darkBoardTheme: normalizeBoardTheme(settings.darkBoardTheme, settings.darkBoardTheme),
    pieceSet: normalizePieceSet(settings.pieceSet),
    gameReview: {
      autoAddRecommendedToReview: Boolean(settings.gameReview?.autoAddRecommendedToReview ?? false),
      autoSyncCooldownMinutes: normalizeGameReviewAutoSyncCooldownMinutes(
        settings.gameReview?.autoSyncCooldownMinutes ??
          DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES
      )
    },
    premoveMode: normalizePremoveMode(settings.premoveMode),
    maiaSetup: {
      timeControl: { ...maiaSetup.timeControl },
      rated: maiaSetup.rated,
      opponentRating: maiaSetup.opponentRating,
      colorPreference: maiaSetup.colorPreference,
      thinkingPace: maiaSetup.thinkingPace
    }
  };
}

export function sameGamesV1SyncedPreferences(
  left: GamesV1SyncedPreferences,
  right: GamesV1SyncedPreferences
): boolean {
  return hashCanonicalValue(left) === hashCanonicalValue(right);
}

export function groupOpeningNodeEvalsByShard(
  evals: readonly StoredOpeningNodeEval[]
): Map<string, StoredOpeningNodeEval[]> {
  const byShard = new Map<string, StoredOpeningNodeEval[]>();
  for (const item of evals) {
    const shardKey = openingEvalShardKey(item.fenKey);
    const bucket = byShard.get(shardKey);
    if (bucket) {
      bucket.push(item);
    } else {
      byShard.set(shardKey, [item]);
    }
  }
  for (const bucket of byShard.values()) {
    bucket.sort((left, right) => left.fenKey.localeCompare(right.fenKey));
  }
  return byShard;
}

function emptyRemoteMergeBatch(): GamesV1RemoteMergeBatch {
  return {
    linkedAccounts: [],
    importedGames: [],
    userPuzzles: [],
    openingPuzzles: [],
    openingEvalShards: [],
    openingTriageDecisions: [],
    ugAttempts: [],
    ugReviewQueue: [],
    ugReviewRemovals: [],
    ugRatings: [],
    maiaRatedGames: [],
    maiaRatingAnchors: [],
    tombstones: []
  };
}

interface SeedHashEntry {
  identity: GamesV1RecordIdentity;
  mapKey: string;
  value: unknown;
}

async function seedGamesV1OutboxIfNeededAsync(
  persistence: GamesV1Persistence,
  now: () => string,
  options: GamesV1SyncOptions
): Promise<void> {
  const state = persistence.readState();
  if (state.outboxSeededAt !== undefined) {
    return;
  }
  const snapshot = persistence.exportGamesV1Snapshot();
  const tombstones = persistence.listTombstones();
  const syncedHashes = persistence.readSyncedHashes();

  // Collect lightweight references without JSON.stringify — only identity + canonical hash are needed.
  const candidates: SeedHashEntry[] = [];
  const seenKeys = new Set<string>();
  const addPresent = (identity: GamesV1RecordIdentity, value: unknown): void => {
    const mapKey = gamesV1IdentityMapKey(identity);
    seenKeys.add(mapKey);
    candidates.push({ identity, mapKey, value });
  };

  addPresent(
    { kind: "games_preferences", entityKey: "default" },
    extractGamesV1Preferences(snapshot.settings, snapshot.maiaSetup)
  );
  for (const account of snapshot.linkedAccounts) {
    addPresent(
      {
        kind: "linked_account",
        entityKey: linkedAccountEntityKey(account.platform, account.username)
      },
      account
    );
  }
  for (const bundle of snapshot.importedGames) {
    addPresent({ kind: "imported_game", entityKey: bundle.game.id }, bundle);
  }
  for (const puzzle of snapshot.userPuzzles) {
    addPresent({ kind: "user_puzzle", entityKey: puzzle.id }, puzzle);
  }
  for (const puzzle of snapshot.openingPuzzles) {
    addPresent({ kind: "opening_puzzle", entityKey: puzzle.id }, puzzle);
  }
  const openingShards = groupOpeningNodeEvalsByShard(snapshot.openingNodeEvals);
  for (const [shardKey, evals] of openingShards.entries()) {
    const shard: GamesV1OpeningEvalShard = { shardKey, evals };
    addPresent({ kind: "opening_eval_shard", entityKey: shardKey }, shard);
  }
  for (const decision of snapshot.openingTriageDecisions ?? []) {
    addPresent({ kind: "opening_triage", entityKey: decision.decisionKey }, decision);
  }
  for (const attempt of snapshot.ugAttempts) {
    if (isUserGamePuzzleId(attempt.puzzleId)) {
      addPresent({ kind: "ug_attempt", entityKey: attempt.id }, attempt);
    }
  }
  for (const review of snapshot.ugReviewQueue) {
    if (isUserGamePuzzleId(review.puzzleId)) {
      addPresent(
        {
          kind: "ug_review_schedule",
          entityKey: reviewEntityKey(review.puzzleId, review.mode, review.ratingKey)
        },
        { kind: "scheduled", review }
      );
    }
  }
  for (const removal of snapshot.ugReviewRemovals) {
    if (isUserGamePuzzleId(removal.puzzleId)) {
      const entityKey = reviewEntityKey(removal.puzzleId, removal.mode, removal.ratingKey);
      const mapKey = gamesV1IdentityMapKey({ kind: "ug_review_schedule", entityKey });
      if (!seenKeys.has(mapKey)) {
        addPresent({ kind: "ug_review_schedule", entityKey }, { kind: "removed", removal });
      }
    }
  }
  for (const rating of snapshot.ugRatings) {
    if (isUserGameRatingKey(rating.key)) {
      addPresent(
        { kind: "ug_rating", entityKey: ratingEntityKey(rating.key, rating.generation) },
        rating
      );
    }
  }
  for (const maiaGame of snapshot.maiaRatedGames) {
    addPresent({ kind: "maia_rated_game", entityKey: maiaGame.gameId }, maiaGame);
  }
  for (const anchor of snapshot.maiaRatingAnchors) {
    addPresent({ kind: "maia_rating_anchor", entityKey: anchor.timeClass }, anchor);
  }
  for (const tombstone of tombstones) {
    const identity: GamesV1RecordIdentity = {
      kind: tombstone.kind,
      entityKey: tombstone.entityKey
    };
    const mapKey = gamesV1IdentityMapKey(identity);
    if (!seenKeys.has(mapKey)) {
      addPresent(identity, { state: "deleted", deletedAt: tombstone.deletedAt });
    }
  }

  const dirty: GamesV1RecordIdentity[] = [];
  for (let i = 0; i < candidates.length; i += SEED_CHUNK_SIZE) {
    if (i > 0) {
      await yieldSlice(options);
    }
    const end = Math.min(i + SEED_CHUNK_SIZE, candidates.length);
    for (let j = i; j < end; j += 1) {
      const entry = candidates[j]!;
      if (syncedHashes.get(entry.mapKey) === hashCanonicalValue(entry.value)) {
        continue;
      }
      dirty.push(entry.identity);
    }
  }

  const seededAt = now();
  if (dirty.length > 0) {
    for (let i = 0; i < dirty.length; i += HASH_WRITE_CHUNK_SIZE) {
      if (i > 0) {
        await yieldSlice(options);
      }
      persistence.stageOutbox(dirty.slice(i, i + HASH_WRITE_CHUNK_SIZE), seededAt);
    }
  }
  persistence.writeState({ outboxSeededAt: seededAt });
}

function isSmallRemoteMergeBatch(batch: GamesV1RemoteMergeBatch): boolean {
  return (
    batch.importedGames.length <= APPLY_GAMES_CHUNK_SIZE &&
    batch.userPuzzles.length <= APPLY_PUZZLES_CHUNK_SIZE &&
    batch.openingPuzzles.length <= APPLY_PUZZLES_CHUNK_SIZE &&
    batch.openingEvalShards.length <= APPLY_OPENING_SHARDS_CHUNK_SIZE &&
    (batch.openingTriageDecisions?.length ?? 0) <= APPLY_PUZZLES_CHUNK_SIZE &&
    batch.ugAttempts.length <= APPLY_PROGRESS_CHUNK_SIZE &&
    batch.ugReviewQueue.length <= APPLY_PROGRESS_CHUNK_SIZE &&
    batch.ugReviewRemovals.length <= APPLY_PROGRESS_CHUNK_SIZE &&
    batch.maiaRatedGames.length <= APPLY_PROGRESS_CHUNK_SIZE
  );
}

/**
 * Splits a large remote merge batch into topologically ordered chunks so each
 * SQLite transaction stays short (~5-15ms) and the JS event loop can service
 * touches, tab switches, and UI renders between chunks.
 *
 * Crash safety: intermediate chunks never advance `serverChangeToken`; the token
 * is committed only after every chunk and hash update completes. Because every
 * entity merge is deterministic and monotonic, an interrupted pull resumes cleanly.
 */
async function applyGamesV1RemoteBatchChunked(params: {
  persistence: GamesV1Persistence;
  batch: GamesV1RemoteMergeBatch;
  finalStatePatch: GamesV1StatePatch;
  hashUpdates: ReadonlyMap<string, string>;
  options: GamesV1SyncOptions;
}): Promise<GamesV1ApplyResult> {
  const { persistence, batch, finalStatePatch, hashUpdates, options } = params;

  const totalApplyItems =
    batch.tombstones.length +
    batch.linkedAccounts.length +
    batch.importedGames.length +
    batch.userPuzzles.length +
    batch.openingPuzzles.length +
    batch.openingEvalShards.length +
    (batch.openingTriageDecisions?.length ?? 0) +
    batch.ugAttempts.length +
    batch.ugReviewQueue.length +
    batch.ugReviewRemovals.length +
    batch.ugRatings.length +
    batch.maiaRatingAnchors.length +
    batch.maiaRatedGames.length;

  if (isSmallRemoteMergeBatch(batch) && hashUpdates.size <= HASH_WRITE_CHUNK_SIZE) {
    if (totalApplyItems > 0) {
      options.onProgress?.({
        phase: "applying",
        appliedItems: 0,
        totalItems: totalApplyItems
      });
    }
    const applied = persistence.applyGamesV1RemoteBatch(batch, finalStatePatch, hashUpdates);
    if (totalApplyItems > 0) {
      options.onProgress?.({
        phase: "applying",
        appliedItems: totalApplyItems,
        totalItems: totalApplyItems
      });
    }
    if (hasGamesV1RemoteChanges(applied)) {
      options.onRemoteApplied?.({ ...applied });
    }
    return applied;
  }

  const totalApplied: GamesV1ApplyResult = { ...EMPTY_APPLY_RESULT };
  const emptyHashes = new Map<string, string>();
  const intermediatePatch: GamesV1StatePatch = {
    zoneInitialized: true,
    ...(finalStatePatch.lastPullAt !== undefined ? { lastPullAt: finalStatePatch.lastPullAt } : {})
  };
  let chunksExecuted = 0;
  let appliedItems = 0;
  if (totalApplyItems > 0) {
    options.onProgress?.({
      phase: "applying",
      appliedItems: 0,
      totalItems: totalApplyItems
    });
  }

  const chunkItemCount = (chunk: GamesV1RemoteMergeBatch): number =>
    chunk.tombstones.length +
    chunk.linkedAccounts.length +
    chunk.importedGames.length +
    chunk.userPuzzles.length +
    chunk.openingPuzzles.length +
    chunk.openingEvalShards.length +
    (chunk.openingTriageDecisions?.length ?? 0) +
    chunk.ugAttempts.length +
    chunk.ugReviewQueue.length +
    chunk.ugReviewRemovals.length +
    chunk.ugRatings.length +
    chunk.maiaRatingAnchors.length +
    chunk.maiaRatedGames.length;

  const applyChunk = async (chunk: GamesV1RemoteMergeBatch): Promise<GamesV1ApplyResult> => {
    if (chunksExecuted > 0) {
      await yieldSlice(options);
    }
    chunksExecuted += 1;
    const delta = persistence.applyGamesV1RemoteBatch(chunk, intermediatePatch, emptyHashes);
    addApplyResult(totalApplied, delta);
    appliedItems = Math.min(totalApplyItems, appliedItems + chunkItemCount(chunk));
    if (totalApplyItems > 0) {
      options.onProgress?.({
        phase: "applying",
        appliedItems,
        totalItems: totalApplyItems
      });
    }
    if (hasGamesV1RemoteChanges(delta)) {
      options.onRemoteApplied?.({ ...delta });
    }
    return delta;
  };

  // 1) Tombstones, linked accounts, and synced preferences first so tombstones are persisted
  //    before any entity upserts run.
  if (
    batch.tombstones.length > 0 ||
    batch.linkedAccounts.length > 0 ||
    batch.preferences !== undefined
  ) {
    const metaChunk = emptyRemoteMergeBatch();
    metaChunk.tombstones = batch.tombstones;
    metaChunk.linkedAccounts = batch.linkedAccounts;
    if (batch.preferences !== undefined) {
      metaChunk.preferences = batch.preferences;
    }
    await applyChunk(metaChunk);
  }

  // 2) Co-locate each game's userPuzzles in the same chunk as its importedGame so
  //    reconcileImportedGamePuzzleCount sees accurate counts immediately without false restage.
  const puzzlesByGameId = new Map<string, StoredUserPuzzle[]>();
  for (const puzzle of batch.userPuzzles) {
    const bucket = puzzlesByGameId.get(puzzle.gameId);
    if (bucket) {
      bucket.push(puzzle);
    } else {
      puzzlesByGameId.set(puzzle.gameId, [puzzle]);
    }
  }

  for (let i = 0; i < batch.importedGames.length; i += APPLY_GAMES_CHUNK_SIZE) {
    const slice = batch.importedGames.slice(i, i + APPLY_GAMES_CHUNK_SIZE);
    const chunk = emptyRemoteMergeBatch();
    chunk.importedGames = slice;
    for (const bundle of slice) {
      const matching = puzzlesByGameId.get(bundle.game.id);
      if (matching) {
        chunk.userPuzzles.push(...matching);
        puzzlesByGameId.delete(bundle.game.id);
      }
    }
    await applyChunk(chunk);
  }

  // 3) Remaining userPuzzles belonging to games that already existed locally.
  if (puzzlesByGameId.size > 0) {
    const remainingPuzzles: StoredUserPuzzle[] = [];
    for (const bucket of puzzlesByGameId.values()) {
      remainingPuzzles.push(...bucket);
    }
    for (let i = 0; i < remainingPuzzles.length; i += APPLY_PUZZLES_CHUNK_SIZE) {
      const chunk = emptyRemoteMergeBatch();
      chunk.userPuzzles = remainingPuzzles.slice(i, i + APPLY_PUZZLES_CHUNK_SIZE);
      await applyChunk(chunk);
    }
  }

  // 4) Opening puzzles & opening eval shards (needed before ug_* progress checks hasKnownPuzzle).
  for (let i = 0; i < batch.openingPuzzles.length; i += APPLY_PUZZLES_CHUNK_SIZE) {
    const chunk = emptyRemoteMergeBatch();
    chunk.openingPuzzles = batch.openingPuzzles.slice(i, i + APPLY_PUZZLES_CHUNK_SIZE);
    await applyChunk(chunk);
  }

  for (let i = 0; i < batch.openingEvalShards.length; i += APPLY_OPENING_SHARDS_CHUNK_SIZE) {
    const chunk = emptyRemoteMergeBatch();
    chunk.openingEvalShards = batch.openingEvalShards.slice(i, i + APPLY_OPENING_SHARDS_CHUNK_SIZE);
    await applyChunk(chunk);
  }

  const triageDecisions = batch.openingTriageDecisions ?? [];
  const candidateActiveTriageKeys: string[] = [];
  for (let i = 0; i < triageDecisions.length; i += APPLY_PUZZLES_CHUNK_SIZE) {
    const slice = triageDecisions.slice(i, i + APPLY_PUZZLES_CHUNK_SIZE);
    for (const decision of slice) {
      if (decision.status === "keep_weapon" || decision.status === "dismissed") {
        candidateActiveTriageKeys.push(decision.decisionKey);
      }
    }
    const isLastTriageChunk = i + APPLY_PUZZLES_CHUNK_SIZE >= triageDecisions.length;
    const chunk = emptyRemoteMergeBatch();
    chunk.openingTriageDecisions = slice;
    if (!isLastTriageChunk) {
      chunk.deferTriageScheduleReconcile = true;
    } else if (candidateActiveTriageKeys.length > 0) {
      chunk.reconcileActiveTriageKeys = candidateActiveTriageKeys;
    }
    await applyChunk(chunk);
  }

  // 5) User-game attempts, review queue, removals, ratings (chunked if large).
  for (let i = 0; i < batch.ugAttempts.length; i += APPLY_PROGRESS_CHUNK_SIZE) {
    const chunk = emptyRemoteMergeBatch();
    chunk.ugAttempts = batch.ugAttempts.slice(i, i + APPLY_PROGRESS_CHUNK_SIZE);
    await applyChunk(chunk);
  }

  for (let i = 0; i < batch.ugReviewQueue.length; i += APPLY_PROGRESS_CHUNK_SIZE) {
    const chunk = emptyRemoteMergeBatch();
    chunk.ugReviewQueue = batch.ugReviewQueue.slice(i, i + APPLY_PROGRESS_CHUNK_SIZE);
    await applyChunk(chunk);
  }

  if (batch.ugReviewRemovals.length > 0 || batch.ugRatings.length > 0) {
    const chunk = emptyRemoteMergeBatch();
    chunk.ugReviewRemovals = batch.ugReviewRemovals;
    chunk.ugRatings = batch.ugRatings;
    await applyChunk(chunk);
  }

  // 6) Maia anchors + rated games (anchors first so deterministic recompute always sees them).
  if (batch.maiaRatingAnchors.length > 0 || batch.maiaRatedGames.length > 0) {
    if (batch.maiaRatedGames.length <= APPLY_PROGRESS_CHUNK_SIZE) {
      const chunk = emptyRemoteMergeBatch();
      chunk.maiaRatingAnchors = batch.maiaRatingAnchors;
      chunk.maiaRatedGames = batch.maiaRatedGames;
      await applyChunk(chunk);
    } else {
      if (batch.maiaRatingAnchors.length > 0) {
        const anchorChunk = emptyRemoteMergeBatch();
        anchorChunk.maiaRatingAnchors = batch.maiaRatingAnchors;
        await applyChunk(anchorChunk);
      }
      for (let i = 0; i < batch.maiaRatedGames.length; i += APPLY_PROGRESS_CHUNK_SIZE) {
        const chunk = emptyRemoteMergeBatch();
        chunk.maiaRatedGames = batch.maiaRatedGames.slice(i, i + APPLY_PROGRESS_CHUNK_SIZE);
        await applyChunk(chunk);
      }
    }
  }

  // 7) Persist synced hashes in small batches, then atomically advance serverChangeToken.
  if (hashUpdates.size > 0) {
    const entries = [...hashUpdates.entries()];
    for (let i = 0; i < entries.length; i += HASH_WRITE_CHUNK_SIZE) {
      if (chunksExecuted > 0 || i > 0) {
        await yieldSlice(options);
      }
      persistence.writeSyncedHashes(new Map(entries.slice(i, i + HASH_WRITE_CHUNK_SIZE)));
    }
  }
  persistence.writeState(finalStatePatch);

  return totalApplied;
}

export async function syncGamesV1(
  store: GamesV1SyncStore,
  transport: GamesV1ZoneTransport,
  options: GamesV1SyncOptions = {}
): Promise<GamesV1SyncResult> {
  if (!store.getSettings().sync.iCloudEnabled) {
    return {
      status: "disabled",
      pulledRecordCount: 0,
      pushedRecordCount: 0,
      applied: { ...EMPTY_APPLY_RESULT }
    };
  }
  assertCurrent(options);
  await transport.ensureZone();
  assertCurrent(options);
  store.gamesV1.writeState({ zoneInitialized: true });

  const now = options.now ?? (() => new Date().toISOString());
  let state = store.gamesV1.readState();
  // Existing synced devices upgrading to outbox seed BEFORE pulling so localPrefsDirty
  // reflects pre-upgrade local preference edits; fresh devices pull first so remote state
  // populates syncedHashes before any one-time seed runs.
  if (state.serverChangeToken !== undefined && state.outboxSeededAt === undefined) {
    await seedGamesV1OutboxIfNeededAsync(store.gamesV1, now, options);
    state = store.gamesV1.readState();
  }

  let pulledRecordCount = 0;
  const applied: GamesV1ApplyResult = { ...EMPTY_APPLY_RESULT };

  // --- Phase 1: Pull incremental changes from GamesV1 zone ---
  // Accumulate all pages before applying so cross-page parent/child records
  // (e.g. imported_game -> user_puzzle -> ug_attempt) always resolve in topological order.
  let moreComing = true;
  let token = state.serverChangeToken;
  let rebuiltExpiredToken = false;
  const pulledRecords: ProgressV2ChangePage["records"] = [];
  const pulledDeletedRecords: ProgressV2DeletedRecord[] = [];
  let pulledAnyPage = false;

  options.onProgress?.({ phase: "pulling", pulledRecords: 0 });
  while (moreComing) {
    let page: ProgressV2ChangePage;
    try {
      page = await transport.fetchZoneChanges(token);
    } catch (error) {
      if (
        error instanceof ProgressV2ChangeTokenExpiredError &&
        token !== undefined &&
        !rebuiltExpiredToken
      ) {
        rebuiltExpiredToken = true;
        token = undefined;
        pulledRecords.length = 0;
        pulledDeletedRecords.length = 0;
        pulledAnyPage = false;
        continue;
      }
      throw error;
    }
    assertCurrent(options);

    pulledAnyPage = true;
    pulledRecords.push(...page.records);
    pulledDeletedRecords.push(...page.deletedRecords);
    token = page.nextToken;
    moreComing = page.moreComing;
    options.onProgress?.({
      phase: "pulling",
      pulledRecords: pulledRecords.length + pulledDeletedRecords.length
    });
  }

  if (pulledAnyPage && token !== undefined) {
    pulledRecordCount = pulledRecords.length + pulledDeletedRecords.length;
    if (pulledRecordCount === 0) {
      store.gamesV1.writeState({
        zoneInitialized: true,
        serverChangeToken: token,
        serverChangeTokenFingerprint: fingerprintOpaqueToken(token),
        lastPullAt: now()
      });
      state = store.gamesV1.readState();
    } else {
      const localTombstones = store.gamesV1.listTombstones();
      const localPrefsDirty =
        (state.serverChangeToken !== undefined || state.zoneInitialized) &&
        store.gamesV1.hasOutbox({ kind: "games_preferences", entityKey: "default" });

      const { batch, hashUpdates } = await decodeGamesV1PageAsync({
        records: pulledRecords,
        deletedRecords: pulledDeletedRecords,
        localTombstones,
        skipRemotePreferences: localPrefsDirty,
        deletedAtFallback: now(),
        options
      });

      const pageApplied = await applyGamesV1RemoteBatchChunked({
        persistence: store.gamesV1,
        batch,
        finalStatePatch: {
          zoneInitialized: true,
          serverChangeToken: token,
          serverChangeTokenFingerprint: fingerprintOpaqueToken(token),
          lastPullAt: now()
        },
        hashUpdates,
        options
      });
      addApplyResult(applied, pageApplied);
      state = store.gamesV1.readState();
    }
  }

  if (state.outboxSeededAt === undefined) {
    await seedGamesV1OutboxIfNeededAsync(store.gamesV1, now, options);
    state = store.gamesV1.readState();
  }

  // --- Phase 2: Push only locally-dirty outbox records & tombstones in byte-capped batches ---
  assertCurrent(options);
  const pushedRecordCount = await pushGamesV1Changes(store.gamesV1, transport, options, now);

  return {
    status: "synced",
    pulledRecordCount,
    pushedRecordCount,
    applied
  };
}

async function decodeGamesV1PageAsync(params: {
  records: readonly { recordName: string; kind: string; schemaVersion: number; payload: string }[];
  deletedRecords: readonly ProgressV2DeletedRecord[];
  localTombstones: readonly GamesV1Tombstone[];
  skipRemotePreferences: boolean;
  deletedAtFallback: string;
  options: GamesV1SyncOptions;
}): Promise<{ batch: GamesV1RemoteMergeBatch; hashUpdates: Map<string, string> }> {
  const {
    records,
    deletedRecords,
    localTombstones,
    skipRemotePreferences,
    deletedAtFallback,
    options
  } = params;

  const physicallyDeleted = new Set(deletedRecords.map((item) => item.recordName));
  const localTombstoneByKey = new Map(
    localTombstones.map((t) => [gamesV1IdentityMapKey(t), t])
  );

  const batch = emptyRemoteMergeBatch();
  const hashUpdates = new Map<string, string>();

  for (const deleted of deletedRecords) {
    const identity = parseGamesV1RecordName(deleted.recordName);
    if (!identity || identity.kind === "games_preferences" || identity.kind === "opening_eval_shard") {
      continue;
    }
    batch.tombstones.push({ ...identity, deletedAt: deletedAtFallback });
  }

  for (let start = 0; start < records.length; start += DECODE_CHUNK_SIZE) {
    if (start > 0) {
      await yieldSlice(options);
    }
    const end = Math.min(start + DECODE_CHUNK_SIZE, records.length);
    for (let index = start; index < end; index += 1) {
      const record = records[index]!;
      if (physicallyDeleted.has(record.recordName)) {
        continue;
      }
      const payload = decodeGamesV1Record(record);
      if (!payload) {
        // Forward-compatibility: ignore unknown future record kinds in GamesV1 cleanly.
        continue;
      }
      const identity: GamesV1RecordIdentity = {
        kind: payload.kind,
        entityKey: payload.entityKey
      };
      const mapKey = gamesV1IdentityMapKey(identity);

      if (payload.state === "deleted") {
        batch.tombstones.push({ ...identity, deletedAt: payload.deletedAt });
        hashUpdates.set(mapKey, hashCanonicalValue({ state: "deleted", deletedAt: payload.deletedAt }));
        continue;
      }

      const existingTombstone = localTombstoneByKey.get(mapKey);
      hashUpdates.set(mapKey, hashCanonicalValue(payload.value));

      switch (payload.kind) {
        case "linked_account": {
          const account = payload.value as LinkedGameAccount;
          if (existingTombstone && existingTombstone.deletedAt >= account.createdAt) {
            continue;
          }
          batch.linkedAccounts.push(account);
          break;
        }
        case "imported_game": {
          const rawBundle = payload.value as GamesV1ImportedGameBundle;
          if (existingTombstone && existingTombstone.deletedAt >= rawBundle.game.updatedAt) {
            continue;
          }
          batch.importedGames.push({
            game: rawBundle.game,
            plyEvals: Array.isArray(rawBundle.plyEvals)
              ? rawBundle.plyEvals.map((item) => normalizeStoredGamePlyEvalMateSign({ ...item }))
              : []
          });
          break;
        }
        case "user_puzzle": {
          const puzzle = payload.value as StoredUserPuzzle;
          const gameTombstone = localTombstoneByKey.get(
            gamesV1IdentityMapKey({ kind: "imported_game", entityKey: puzzle.gameId })
          );
          if (gameTombstone && gameTombstone.deletedAt >= puzzle.createdAt) {
            continue;
          }
          if (existingTombstone && existingTombstone.deletedAt >= puzzle.createdAt) {
            continue;
          }
          batch.userPuzzles.push(puzzle);
          break;
        }
        case "opening_puzzle": {
          const puzzle = payload.value as StoredOpeningPuzzle;
          if (existingTombstone && existingTombstone.deletedAt >= puzzle.updatedAt) {
            continue;
          }
          batch.openingPuzzles.push(puzzle);
          break;
        }
        case "opening_eval_shard": {
          const shard = payload.value as Partial<GamesV1OpeningEvalShard> | null | undefined;
          if (shard && typeof shard.shardKey === "string" && Array.isArray(shard.evals)) {
            batch.openingEvalShards.push({
              shardKey: shard.shardKey,
              evals: shard.evals
            });
          }
          break;
        }
        case "opening_triage": {
          const decision = payload.value as Partial<StoredOpeningTriageDecision> | null | undefined;
          if (
            decision &&
            typeof decision.decisionKey === "string" &&
            (decision.color === "w" || decision.color === "b") &&
            typeof decision.fenKey === "string" &&
            typeof decision.moveUci === "string" &&
            typeof decision.status === "string" &&
            typeof decision.updatedAt === "string" &&
            decision.decisionKey === payload.entityKey &&
            decision.decisionKey ===
              openingTriageDecisionKey(decision.color, decision.fenKey, decision.moveUci)
          ) {
            (batch.openingTriageDecisions ??= []).push({
              decisionKey: decision.decisionKey,
              color: decision.color,
              fenKey: decision.fenKey,
              moveUci: decision.moveUci,
              status: decision.status as StoredOpeningTriageDecision["status"],
              updatedAt: decision.updatedAt
            });
          } else {
            hashUpdates.delete(mapKey);
          }
          break;
        }
        case "ug_attempt": {
          const attempt = payload.value as AttemptHistoryRow;
          if (!isUserGamePuzzleId(attempt.puzzleId)) {
            continue;
          }
          if (existingTombstone) {
            continue;
          }
          batch.ugAttempts.push(attempt);
          break;
        }
        case "ug_review_schedule": {
          const entry = payload.value as
            | { kind: "scheduled"; review: ExportedReviewQueueState }
            | { kind: "removed"; removal: ReviewScheduleRemoval };
          if (entry?.kind === "scheduled" && isUserGamePuzzleId(entry.review.puzzleId)) {
            batch.ugReviewQueue.push(entry.review);
          } else if (entry?.kind === "removed" && isUserGamePuzzleId(entry.removal.puzzleId)) {
            batch.ugReviewRemovals.push(entry.removal);
          }
          break;
        }
        case "ug_rating": {
          const rating = payload.value as RatingRecord;
          if (isUserGameRatingKey(rating.key)) {
            batch.ugRatings.push(rating);
          }
          break;
        }
        case "maia_rated_game": {
          batch.maiaRatedGames.push(payload.value as MaiaRatedGameRecord);
          break;
        }
        case "maia_rating_anchor": {
          batch.maiaRatingAnchors.push(payload.value as MaiaRatingAnchorRecord);
          break;
        }
        case "games_preferences": {
          if (!skipRemotePreferences) {
            batch.preferences = payload.value as GamesV1SyncedPreferences;
          }
          break;
        }
      }
    }
  }

  return { batch, hashUpdates };
}

interface PreparedGamesV1PushItem {
  entry: GamesV1OutboxEntry;
  mapKey: string;
  record: GamesV1Record;
  hash: string;
  estimatedBytes: number;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function encodePresentRecord(
  identity: GamesV1RecordIdentity,
  value: unknown
): { record: GamesV1Record; hash: string } {
  const payload: GamesV1PresentPayload = {
    formatVersion: GAMES_V1_FORMAT_VERSION,
    kind: identity.kind,
    entityKey: identity.entityKey,
    state: "present",
    value
  };
  return {
    record: {
      recordName: gamesV1RecordName(identity),
      kind: identity.kind,
      schemaVersion: GAMES_V1_CLOUDKIT_SCHEMA_VERSION,
      payload: JSON.stringify(payload)
    },
    hash: hashCanonicalValue(value)
  };
}

function encodeDeletedRecord(
  tombstone: GamesV1Tombstone
): { record: GamesV1Record; hash: string } {
  const identity: GamesV1RecordIdentity = {
    kind: tombstone.kind,
    entityKey: tombstone.entityKey
  };
  const payload: GamesV1DeletedPayload = {
    formatVersion: GAMES_V1_FORMAT_VERSION,
    kind: tombstone.kind,
    entityKey: tombstone.entityKey,
    state: "deleted",
    deletedAt: tombstone.deletedAt
  };
  return {
    record: {
      recordName: gamesV1RecordName(identity),
      kind: tombstone.kind,
      schemaVersion: GAMES_V1_CLOUDKIT_SCHEMA_VERSION,
      payload: JSON.stringify(payload)
    },
    hash: hashCanonicalValue({ state: "deleted", deletedAt: tombstone.deletedAt })
  };
}

export function packGamesV1ModifyBatches<T extends { estimatedBytes: number }>(
  items: readonly T[],
  maxRecords: number = GAMES_V1_MAX_BATCH_RECORDS,
  maxBytes: number = GAMES_V1_MAX_BATCH_BYTES
): T[][] {
  const safeMaxRecords = Math.max(1, Math.trunc(maxRecords));
  const safeMaxBytes = Math.max(1, Math.trunc(maxBytes));
  const batches: T[][] = [];
  let current: T[] = [];
  let currentBytes = 0;

  for (const item of items) {
    if (
      current.length > 0 &&
      (current.length >= safeMaxRecords || currentBytes + item.estimatedBytes > safeMaxBytes)
    ) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += item.estimatedBytes;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

async function sendGamesV1BatchWithLimitRetry(
  slice: readonly PreparedGamesV1PushItem[],
  persistence: GamesV1Persistence,
  transport: GamesV1ZoneTransport,
  options: GamesV1SyncOptions,
  now: () => string
): Promise<number> {
  if (slice.length === 0) {
    return 0;
  }
  assertCurrent(options);

  let result: ProgressV2ModifyResult;
  try {
    result = await transport.modifyRecords({
      saving: slice.map((item) => item.record),
      deleting: []
    });
  } catch (error) {
    if (error instanceof GamesV1LimitExceededError && slice.length > 1) {
      const mid = Math.ceil(slice.length / 2);
      const leftPushed = await sendGamesV1BatchWithLimitRetry(
        slice.slice(0, mid),
        persistence,
        transport,
        options,
        now
      );
      const rightPushed = await sendGamesV1BatchWithLimitRetry(
        slice.slice(mid),
        persistence,
        transport,
        options,
        now
      );
      return leftPushed + rightPushed;
    }
    throw error;
  }
  assertCurrent(options);

  const confirmedNames = new Set(result.savedRecordNames);
  const hashUpdates = new Map<string, string>();
  const acknowledged: GamesV1OutboxEntry[] = [];
  const remaining: PreparedGamesV1PushItem[] = [];

  for (const item of slice) {
    if (confirmedNames.has(item.record.recordName)) {
      hashUpdates.set(item.mapKey, item.hash);
      acknowledged.push(item.entry);
    } else {
      remaining.push(item);
    }
  }

  if (acknowledged.length > 0) {
    if (hashUpdates.size > 0) {
      persistence.writeSyncedHashes(hashUpdates);
    }
    persistence.acknowledgeOutbox(acknowledged, now());
  }

  if (remaining.length > 0) {
    const hasLimitExceededError = result.errors.some((err) => err.code === "27" || err.code === "icloud_limit_exceeded");
    if (hasLimitExceededError && remaining.length > 1) {
      const mid = Math.ceil(remaining.length / 2);
      const leftPushed = await sendGamesV1BatchWithLimitRetry(
        remaining.slice(0, mid),
        persistence,
        transport,
        options,
        now
      );
      const rightPushed = await sendGamesV1BatchWithLimitRetry(
        remaining.slice(mid),
        persistence,
        transport,
        options,
        now
      );
      return acknowledged.length + leftPushed + rightPushed;
    }
    if (result.errors.length > 0 && acknowledged.length === 0) {
      throw new Error(
        `GamesV1 CloudKit write failed: ${result.errors[0]?.code ?? "unknown"} ${result.errors[0]?.message ?? ""}`.trim()
      );
    }
  }

  return acknowledged.length;
}

async function pushGamesV1Changes(
  persistence: GamesV1Persistence,
  transport: GamesV1ZoneTransport,
  options: GamesV1SyncOptions,
  now: () => string
): Promise<number> {
  const maxRecords = options.maxBatchRecords ?? GAMES_V1_MAX_BATCH_RECORDS;
  const maxBytes = options.maxBatchBytes ?? GAMES_V1_MAX_BATCH_BYTES;
  let pushed = 0;
  let totalPushRecords = persistence.getOutboxStats().pendingCount;
  if (totalPushRecords > 0) {
    options.onProgress?.({
      phase: "pushing",
      pushedRecords: 0,
      remainingRecords: totalPushRecords,
      totalRecords: totalPushRecords
    });
  }

  let pageIterations = 0;
  while (true) {
    assertCurrent(options);
    const outbox = persistence.listOutbox(OUTBOX_FETCH_PAGE_SIZE);
    if (outbox.length === 0) {
      if (pushed > 0 || totalPushRecords > 0) {
        options.onProgress?.({
          phase: "pushing",
          pushedRecords: pushed,
          remainingRecords: 0,
          totalRecords: Math.max(totalPushRecords, pushed)
        });
      }
      return pushed;
    }
    if (pageIterations > 0) {
      await yieldSlice(options);
    }
    pageIterations += 1;

    const resolvedValues = persistence.resolveOutboxRecordValues(outbox);
    const tombstones = persistence.listTombstones();
    const tombstoneByKey = new Map(tombstones.map((t) => [gamesV1IdentityMapKey(t), t]));
    const toPush: PreparedGamesV1PushItem[] = [];
    const obsoleteEntries: GamesV1OutboxEntry[] = [];

    for (let start = 0; start < outbox.length; start += PUSH_ENCODE_CHUNK_SIZE) {
      if (start > 0) {
        await yieldSlice(options);
      }
      const end = Math.min(start + PUSH_ENCODE_CHUNK_SIZE, outbox.length);
      for (let i = start; i < end; i += 1) {
        const entry = outbox[i]!;
        const mapKey = gamesV1IdentityMapKey(entry);
        if (resolvedValues.has(mapKey)) {
          const value = resolvedValues.get(mapKey);
          const encoded = encodePresentRecord(entry, value);
          toPush.push({
            entry,
            mapKey,
            record: encoded.record,
            hash: encoded.hash,
            estimatedBytes: utf8ByteLength(encoded.record.payload) + RECORD_FRAMING_OVERHEAD_BYTES
          });
          continue;
        }
        const tombstone = tombstoneByKey.get(mapKey);
        if (tombstone) {
          const encoded = encodeDeletedRecord(tombstone);
          toPush.push({
            entry,
            mapKey,
            record: encoded.record,
            hash: encoded.hash,
            estimatedBytes: utf8ByteLength(encoded.record.payload) + RECORD_FRAMING_OVERHEAD_BYTES
          });
          continue;
        }
        obsoleteEntries.push(entry);
      }
    }

    if (obsoleteEntries.length > 0) {
      persistence.acknowledgeOutbox(obsoleteEntries, now());
    }

    if (toPush.length === 0) {
      continue;
    }

    const batches = packGamesV1ModifyBatches(toPush, maxRecords, maxBytes);
    let pagePushed = 0;
    for (const slice of batches) {
      const slicePushed = await sendGamesV1BatchWithLimitRetry(
        slice,
        persistence,
        transport,
        options,
        now
      );
      pagePushed += slicePushed;
      const remainingRecords = persistence.getOutboxStats().pendingCount;
      const cumulativePushed = pushed + pagePushed;
      totalPushRecords = Math.max(totalPushRecords, cumulativePushed + remainingRecords);
      options.onProgress?.({
        phase: "pushing",
        pushedRecords: cumulativePushed,
        remainingRecords,
        totalRecords: totalPushRecords
      });
    }
    pushed += pagePushed;

    if (pagePushed === 0 && obsoleteEntries.length === 0) {
      throw new Error("GamesV1 CloudKit write made no progress on pending outbox entries");
    }
  }
}

export function buildLocalGamesV1RecordMap(
  snapshot: GamesV1LocalSnapshot,
  tombstones: readonly GamesV1Tombstone[]
): Map<string, { identity: GamesV1RecordIdentity; record: GamesV1Record; hash: string }> {
  const map = new Map<
    string,
    { identity: GamesV1RecordIdentity; record: GamesV1Record; hash: string }
  >();

  const putPresent = (identity: GamesV1RecordIdentity, value: unknown): void => {
    const mapKey = gamesV1IdentityMapKey(identity);
    const encoded = encodePresentRecord(identity, value);
    map.set(mapKey, {
      identity,
      record: encoded.record,
      hash: encoded.hash
    });
  };

  const putDeleted = (tombstone: GamesV1Tombstone): void => {
    const identity: GamesV1RecordIdentity = {
      kind: tombstone.kind,
      entityKey: tombstone.entityKey
    };
    const mapKey = gamesV1IdentityMapKey(identity);
    if (map.has(mapKey)) {
      return;
    }
    const encoded = encodeDeletedRecord(tombstone);
    map.set(mapKey, {
      identity,
      record: encoded.record,
      hash: encoded.hash
    });
  };

  putPresent(
    { kind: "games_preferences", entityKey: "default" },
    extractGamesV1Preferences(snapshot.settings, snapshot.maiaSetup)
  );

  for (const account of snapshot.linkedAccounts) {
    putPresent(
      {
        kind: "linked_account",
        entityKey: linkedAccountEntityKey(account.platform, account.username)
      },
      account
    );
  }

  for (const bundle of snapshot.importedGames) {
    putPresent({ kind: "imported_game", entityKey: bundle.game.id }, bundle);
  }

  for (const puzzle of snapshot.userPuzzles) {
    putPresent({ kind: "user_puzzle", entityKey: puzzle.id }, puzzle);
  }

  for (const puzzle of snapshot.openingPuzzles) {
    putPresent({ kind: "opening_puzzle", entityKey: puzzle.id }, puzzle);
  }

  const openingShards = groupOpeningNodeEvalsByShard(snapshot.openingNodeEvals);
  for (const [shardKey, evals] of openingShards.entries()) {
    const shard: GamesV1OpeningEvalShard = { shardKey, evals };
    putPresent({ kind: "opening_eval_shard", entityKey: shardKey }, shard);
  }

  for (const decision of snapshot.openingTriageDecisions ?? []) {
    putPresent({ kind: "opening_triage", entityKey: decision.decisionKey }, decision);
  }

  for (const attempt of snapshot.ugAttempts) {
    if (isUserGamePuzzleId(attempt.puzzleId)) {
      putPresent({ kind: "ug_attempt", entityKey: attempt.id }, attempt);
    }
  }

  for (const review of snapshot.ugReviewQueue) {
    if (isUserGamePuzzleId(review.puzzleId)) {
      putPresent(
        {
          kind: "ug_review_schedule",
          entityKey: reviewEntityKey(review.puzzleId, review.mode, review.ratingKey)
        },
        { kind: "scheduled", review }
      );
    }
  }

  for (const removal of snapshot.ugReviewRemovals) {
    if (isUserGamePuzzleId(removal.puzzleId)) {
      const entityKey = reviewEntityKey(removal.puzzleId, removal.mode, removal.ratingKey);
      if (!map.has(gamesV1IdentityMapKey({ kind: "ug_review_schedule", entityKey }))) {
        putPresent({ kind: "ug_review_schedule", entityKey }, { kind: "removed", removal });
      }
    }
  }

  for (const rating of snapshot.ugRatings) {
    if (isUserGameRatingKey(rating.key)) {
      putPresent(
        { kind: "ug_rating", entityKey: ratingEntityKey(rating.key, rating.generation) },
        rating
      );
    }
  }

  for (const maiaGame of snapshot.maiaRatedGames) {
    putPresent({ kind: "maia_rated_game", entityKey: maiaGame.gameId }, maiaGame);
  }

  for (const anchor of snapshot.maiaRatingAnchors) {
    putPresent({ kind: "maia_rating_anchor", entityKey: anchor.timeClass }, anchor);
  }

  for (const tombstone of tombstones) {
    putDeleted(tombstone);
  }

  return map;
}

export function decodeGamesV1Record(record: {
  recordName: string;
  kind: string;
  schemaVersion: number;
  payload: string;
}): GamesV1Payload | undefined {
  if (record.schemaVersion !== GAMES_V1_CLOUDKIT_SCHEMA_VERSION || !isGamesV1RecordKind(record.kind)) {
    return undefined;
  }
  const identity = parseGamesV1RecordName(record.recordName);
  if (!identity || identity.kind !== record.kind) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(record.payload);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object") {
    return undefined;
  }
  const candidate = parsed as Partial<GamesV1Payload>;
  if (
    candidate.formatVersion !== GAMES_V1_FORMAT_VERSION ||
    candidate.kind !== identity.kind ||
    candidate.entityKey !== identity.entityKey
  ) {
    return undefined;
  }
  if (candidate.state === "present") {
    return candidate as GamesV1PresentPayload;
  }
  if (candidate.state === "deleted" && typeof candidate.deletedAt === "string") {
    return candidate as GamesV1DeletedPayload;
  }
  return undefined;
}

/**
 * Zero-BigInt, zero-intermediate-JSON streaming 128-bit canonical value hash
 * using 4 independent 32-bit integer lanes (`Math.imul`). Avoids Hermes BigInt
 * heap allocation and ICU `localeCompare` overhead on large game/eval bundles.
 */
export function hashCanonicalValue(value: unknown): string {
  let h0 = 0x811c9dc5;
  let h1 = 0x9e3779b9;
  let h2 = 0x85ebca6b;
  let h3 = 0xc2b2ae35;

  const mixCode = (code: number): void => {
    h0 = Math.imul(h0 ^ code, 0x01000193);
    h1 = Math.imul(h1 ^ ((code + 0x9e3779b9) | 0), 0x85ebca6b);
    h2 = Math.imul(h2 ^ ((code ^ 0x55aa) | 0), 0xc2b2ae35);
    h3 = Math.imul(h3 ^ (((code << 5) | (code >>> 27)) ^ 0xa5a5), 0x27d4eb2f);
  };

  const mixString = (str: string): void => {
    mixCode(0x22); // '"'
    for (let i = 0; i < str.length; i += 1) {
      mixCode(str.charCodeAt(i));
    }
    mixCode(0x22);
    mixCode(str.length);
  };

  const walk = (node: unknown): void => {
    if (node === null) {
      mixCode(0x6e); // 'n'
      return;
    }
    switch (typeof node) {
      case "boolean":
        mixCode(node ? 0x74 : 0x66); // 't' / 'f'
        return;
      case "number": {
        mixCode(0x23); // '#'
        const text = Number.isFinite(node) ? String(node) : "null";
        for (let i = 0; i < text.length; i += 1) {
          mixCode(text.charCodeAt(i));
        }
        return;
      }
      case "string":
        mixString(node);
        return;
      case "undefined":
        mixCode(0x75); // 'u'
        return;
      case "object": {
        if (Array.isArray(node)) {
          mixCode(0x5b); // '['
          for (let i = 0; i < node.length; i += 1) {
            if (i > 0) mixCode(0x2c); // ','
            const item = node[i];
            walk(item === undefined ? null : item);
          }
          mixCode(0x5d); // ']'
          return;
        }
        const record = node as Record<string, unknown>;
        const keys = Object.keys(record);
        if (keys.length > 1) {
          keys.sort(); // UTF-16 code unit order (fast, deterministic across engines)
        }
        mixCode(0x7b); // '{'
        let emitted = 0;
        for (let i = 0; i < keys.length; i += 1) {
          const key = keys[i]!;
          const child = record[key];
          if (child === undefined) {
            continue;
          }
          if (emitted > 0) mixCode(0x2c); // ','
          mixString(key);
          mixCode(0x3a); // ':'
          walk(child);
          emitted += 1;
        }
        mixCode(0x7d); // '}'
        return;
      }
      default:
        mixCode(0x3f);
    }
  };

  walk(value);

  // Final avalanche across all 4 lanes
  h0 ^= h2 >>> 16;
  h0 = Math.imul(h0, 0x85ebca6b);
  h1 ^= h3 >>> 16;
  h1 = Math.imul(h1, 0xc2b2ae35);
  h2 ^= h0 >>> 16;
  h2 = Math.imul(h2, 0x27d4eb2f);
  h3 ^= h1 >>> 16;
  h3 = Math.imul(h3, 0x165667b1);

  return (
    (h0 >>> 0).toString(16).padStart(8, "0") +
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0") +
    (h3 >>> 0).toString(16).padStart(8, "0")
  );
}

function maxOptionalIso(a?: string, b?: string): string | undefined {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}

function countDeepVerified(evals: readonly StoredGamePlyEval[]): number {
  let count = 0;
  for (const item of evals) {
    if (item.deepVerified) {
      count += 1;
    }
  }
  return count;
}

function assertCurrent(options: GamesV1SyncOptions): void {
  if (options.isCurrent && !options.isCurrent()) {
    throw new ProgressV2SyncCancelledError();
  }
}

function addApplyResult(target: GamesV1ApplyResult, delta: GamesV1ApplyResult): void {
  target.linkedAccounts += delta.linkedAccounts;
  target.importedGames += delta.importedGames;
  target.newGames += delta.newGames;
  target.analyzedGames += delta.analyzedGames;
  target.userPuzzles += delta.userPuzzles;
  target.newUserPuzzles += delta.newUserPuzzles;
  target.openingPuzzles += delta.openingPuzzles;
  target.newOpeningPuzzles += delta.newOpeningPuzzles;
  target.openingNodeEvals += delta.openingNodeEvals;
  target.openingTriage = (target.openingTriage ?? 0) + (delta.openingTriage ?? 0);
  target.ugAttempts += delta.ugAttempts;
  target.ugReviewQueue += delta.ugReviewQueue;
  target.maiaRatedGames += delta.maiaRatedGames;
  target.tombstonesApplied += delta.tombstonesApplied;
}

export interface GamesV1BatchApplyTarget {
  getSettings(): PracticeSettings;
  saveSettings(settings: PracticeSettings): void;
  getMaiaSetupPreferences(): MaiaSetupPreferences;
  saveMaiaSetupPreferences(preferences: MaiaSetupPreferences): void;
  listLinkedAccounts(): LinkedGameAccount[];
  upsertSyncedLinkedAccount(account: LinkedGameAccount): void;
  removeLinkedAccountWithoutTombstone(platform: LinkedGameAccountPlatform, username: string): void;
  getImportedGame(gameId: string): StoredImportedGame | undefined;
  listGamePlyEvaluations(gameId: string): StoredGamePlyEval[];
  upsertSyncedImportedGameBundle(bundle: GamesV1ImportedGameBundle): void;
  deleteImportedGameWithoutTombstone(gameId: string): void;
  getUserPuzzle(puzzleId: string): StoredUserPuzzle | undefined;
  getUserPuzzlesByIds(puzzleIds: readonly string[]): Map<string, StoredUserPuzzle>;
  listUserPuzzlesForGame(gameId: string): StoredUserPuzzle[];
  upsertSyncedUserPuzzle(puzzle: StoredUserPuzzle): void;
  deleteSyncedUserPuzzle(puzzleId: string): void;
  getOpeningPuzzle(puzzleId: string): StoredOpeningPuzzle | undefined;
  getOpeningPuzzlesByIds(puzzleIds: readonly string[]): Map<string, StoredOpeningPuzzle>;
  upsertSyncedOpeningPuzzle(puzzle: StoredOpeningPuzzle): void;
  deleteSyncedOpeningPuzzle(puzzleId: string): void;
  listOpeningNodeEvalsForShard(shardKey: string): StoredOpeningNodeEval[];
  upsertSyncedOpeningNodeEval(record: StoredOpeningNodeEval): void;
  getOpeningTriageDecision(decisionKey: string): StoredOpeningTriageDecision | undefined;
  listOpeningTriageDecisions(): StoredOpeningTriageDecision[];
  upsertSyncedOpeningTriageDecision(record: StoredOpeningTriageDecision): void;
  /** List scheduled `ug_*` Review items, optionally scoped to specific `puzzleIds` (avoids full queue scans). */
  listUserGameReviewQueueStates(puzzleIds?: readonly string[]): ReviewQueueState[];
  removeSyncedReviewSchedule(context: ReviewContext, removedAtIso: string): void;
  migrateSyncedDuplicateReview(
    loser: StoredUserPuzzle,
    winner: StoredUserPuzzle,
    nowIso: string
  ): GamesV1RecordIdentity[];
  reconcileImportedGamePuzzleCount(gameId: string): boolean;
  importSyncedUserGameProgress(input: {
    attempts: AttemptHistoryRow[];
    reviewQueue: ExportedReviewQueueState[];
    reviewRemovals: ReviewScheduleRemoval[];
    ratings: RatingRecord[];
  }): { attempts: number; reviewQueue: number };
  listMaiaRatedGames(timeClass?: MaiaTimeClass): MaiaRatedGameRecord[];
  upsertMaiaRatedGame(record: MaiaRatedGameRecord): void;
  getMaiaRatingAnchor(timeClass: MaiaTimeClass): MaiaRatingAnchorRecord | undefined;
  saveMaiaRatingAnchor(anchor: MaiaRatingAnchorRecord): void;
  getMaiaRating(timeClass: MaiaTimeClass): { rating: number; updatedAt: string } | undefined;
  saveMaiaRating(record: ReturnType<typeof recomputeMaiaRatingFromGames>): void;
  recordTombstones(tombstones: readonly GamesV1Tombstone[]): void;
  clearTombstone(identity: GamesV1RecordIdentity): void;
  listTombstones(): GamesV1Tombstone[];
}

export interface GamesV1BatchApplyOutcome {
  applied: GamesV1ApplyResult;
  restage: GamesV1RecordIdentity[];
}

/**
 * Shared conflict-free applier used by both `MemoryStore` and `SyncSQLiteStore` inside a single
 * transaction so remote merges behave identically across store implementations.
 */
export function applyGamesV1BatchToTarget(
  target: GamesV1BatchApplyTarget,
  batch: GamesV1RemoteMergeBatch,
  nowIso = new Date().toISOString()
): GamesV1BatchApplyOutcome {
  const result: GamesV1ApplyResult = { ...EMPTY_APPLY_RESULT };
  const touchedGameIds = new Set<string>();
  const restageByKey = new Map<string, GamesV1RecordIdentity>();
  const addRestage = (identity: GamesV1RecordIdentity): void => {
    restageByKey.set(gamesV1IdentityMapKey(identity), identity);
  };

  // 1) Record & apply incoming tombstones first.
  const incomingTombstonesByKey = new Map<string, GamesV1Tombstone>();
  for (const t of batch.tombstones) {
    const key = gamesV1IdentityMapKey(t);
    const prev = incomingTombstonesByKey.get(key);
    if (!prev || t.deletedAt > prev.deletedAt) {
      incomingTombstonesByKey.set(key, t);
    }
  }
  if (incomingTombstonesByKey.size > 0) {
    target.recordTombstones([...incomingTombstonesByKey.values()]);
  }

  const allTombstonesByKey = new Map(
    target.listTombstones().map((t) => [gamesV1IdentityMapKey(t), t])
  );

  for (const tombstone of incomingTombstonesByKey.values()) {
    switch (tombstone.kind) {
      case "linked_account": {
        const sep = tombstone.entityKey.indexOf(":");
        if (sep > 0) {
          const platform = tombstone.entityKey.slice(0, sep) as LinkedGameAccountPlatform;
          const usernameLower = tombstone.entityKey.slice(sep + 1);
          const local = target
            .listLinkedAccounts()
            .find(
              (acc) =>
                acc.platform === platform && acc.username.trim().toLowerCase() === usernameLower
            );
          if (local && tombstone.deletedAt >= local.createdAt) {
            target.removeLinkedAccountWithoutTombstone(local.platform, local.username);
            result.tombstonesApplied += 1;
          } else if (local) {
            addRestage({ kind: "linked_account", entityKey: tombstone.entityKey });
          }
        }
        break;
      }
      case "imported_game": {
        const localGame = target.getImportedGame(tombstone.entityKey);
        if (localGame && tombstone.deletedAt >= localGame.updatedAt) {
          target.deleteImportedGameWithoutTombstone(tombstone.entityKey);
          result.tombstonesApplied += 1;
        } else if (localGame) {
          addRestage({ kind: "imported_game", entityKey: tombstone.entityKey });
        }
        break;
      }
      case "user_puzzle": {
        const localPuzzle = target.getUserPuzzle(tombstone.entityKey);
        if (localPuzzle && tombstone.deletedAt >= localPuzzle.createdAt) {
          touchedGameIds.add(localPuzzle.gameId);
          target.deleteSyncedUserPuzzle(tombstone.entityKey);
          result.tombstonesApplied += 1;
        } else if (localPuzzle) {
          addRestage({ kind: "user_puzzle", entityKey: tombstone.entityKey });
        }
        break;
      }
      case "opening_puzzle": {
        const localPuzzle = target.getOpeningPuzzle(tombstone.entityKey);
        if (localPuzzle && tombstone.deletedAt >= localPuzzle.updatedAt) {
          target.deleteSyncedOpeningPuzzle(tombstone.entityKey);
          result.tombstonesApplied += 1;
        } else if (localPuzzle) {
          addRestage({ kind: "opening_puzzle", entityKey: tombstone.entityKey });
        }
        break;
      }
      default:
        break;
    }
  }

  // 2) Merge linked accounts (max lastSyncedAt, min createdAt).
  const localAccountsByKey = new Map(
    target
      .listLinkedAccounts()
      .map((acc) => [linkedAccountEntityKey(acc.platform, acc.username), acc])
  );
  for (const incoming of batch.linkedAccounts) {
    const key = linkedAccountEntityKey(incoming.platform, incoming.username);
    const tomb = allTombstonesByKey.get(
      gamesV1IdentityMapKey({ kind: "linked_account", entityKey: key })
    );
    if (tomb && tomb.deletedAt >= incoming.createdAt) {
      addRestage({ kind: "linked_account", entityKey: key });
      continue;
    }
    const existing = localAccountsByKey.get(key);
    const merged = existing ? mergeLinkedGameAccounts(existing, incoming) : incoming;
    target.upsertSyncedLinkedAccount(merged);
    if (tomb && incoming.createdAt > tomb.deletedAt) {
      target.clearTombstone({ kind: "linked_account", entityKey: key });
    }
    if (existing && hashCanonicalValue(merged) !== hashCanonicalValue(incoming)) {
      addRestage({ kind: "linked_account", entityKey: key });
    }
    localAccountsByKey.set(key, merged);
    result.linkedAccounts += 1;
  }

  // 3) Merge imported games + ply evaluations monotonically (complete > pass1_done > partial > none).
  for (const incoming of batch.importedGames) {
    const tomb = allTombstonesByKey.get(
      gamesV1IdentityMapKey({ kind: "imported_game", entityKey: incoming.game.id })
    );
    if (tomb && tomb.deletedAt >= incoming.game.updatedAt) {
      addRestage({ kind: "imported_game", entityKey: incoming.game.id });
      continue;
    }
    const localGame = target.getImportedGame(incoming.game.id);
    const merged = localGame
      ? mergeImportedGameBundles(
          { game: localGame, plyEvals: target.listGamePlyEvaluations(incoming.game.id) },
          incoming
        )
      : incoming;
    target.upsertSyncedImportedGameBundle(merged);
    touchedGameIds.add(incoming.game.id);
    if (tomb && incoming.game.updatedAt > tomb.deletedAt) {
      target.clearTombstone({ kind: "imported_game", entityKey: incoming.game.id });
    }
    if (localGame && hashCanonicalValue(merged) !== hashCanonicalValue(incoming)) {
      addRestage({ kind: "imported_game", entityKey: incoming.game.id });
    }
    result.importedGames += 1;
    if (!localGame) {
      result.newGames += 1;
    }
    if (
      merged.game.analysisStatus === "complete" &&
      localGame?.analysisStatus !== "complete"
    ) {
      result.analyzedGames += 1;
    }
  }

  // 4) Merge user puzzles deterministically (preferring newer contentRevision and higher ratingSource),
  // and deduplicate same-decision puzzles created independently on legacy + fresh devices.
  for (const incoming of batch.userPuzzles) {
    const gameTomb = allTombstonesByKey.get(
      gamesV1IdentityMapKey({ kind: "imported_game", entityKey: incoming.gameId })
    );
    if (gameTomb && gameTomb.deletedAt >= incoming.createdAt) {
      continue;
    }
    const puzzleTomb = allTombstonesByKey.get(
      gamesV1IdentityMapKey({ kind: "user_puzzle", entityKey: incoming.id })
    );
    if (puzzleTomb && puzzleTomb.deletedAt >= incoming.createdAt) {
      addRestage({ kind: "user_puzzle", entityKey: incoming.id });
      continue;
    }
    if (!target.getImportedGame(incoming.gameId)) {
      continue;
    }
    const localPuzzle = target.getUserPuzzle(incoming.id);
    const merged = localPuzzle ? mergeStoredUserPuzzles(localPuzzle, incoming) : incoming;
    target.upsertSyncedUserPuzzle(merged);
    touchedGameIds.add(merged.gameId);
    if (localPuzzle && hashCanonicalValue(merged) !== hashCanonicalValue(incoming)) {
      addRestage({ kind: "user_puzzle", entityKey: merged.id });
    }
    result.userPuzzles += 1;
    if (!localPuzzle && !merged.archived) {
      result.newUserPuzzles += 1;
    }

    if (!merged.archived) {
      const mergedDecisionKey = userPuzzleDecisionKey(merged);
      let currentWinner = merged;
      for (const sibling of target.listUserPuzzlesForGame(merged.gameId)) {
        if (
          sibling.archived ||
          sibling.id === currentWinner.id ||
          userPuzzleDecisionKey(sibling) !== mergedDecisionKey
        ) {
          continue;
        }
        const siblingWins =
          compareCanonicalUserPuzzleDecisionWinner(sibling, currentWinner) > 0;
        const winner = siblingWins ? sibling : currentWinner;
        const loser = siblingWins ? currentWinner : sibling;
        const archivedLoser: StoredUserPuzzle = {
          ...loser,
          archived: true,
          archiveReason: isExplicitlyUserArchivedPuzzle(loser) ? "user" : "retired",
          contentRevision: Math.max(USER_PUZZLE_CONTENT_REVISION, (loser.contentRevision ?? 1) + 1)
        };
        target.upsertSyncedUserPuzzle(archivedLoser);
        addRestage({ kind: "user_puzzle", entityKey: archivedLoser.id });
        for (const migratedIdentity of target.migrateSyncedDuplicateReview(loser, winner, nowIso)) {
          addRestage(migratedIdentity);
        }
        currentWinner = winner;
      }
    }
  }

  // 4b) Merge opening puzzles (`ug_op_*`) and sharded opening node evaluations (`opening_eval_shard`).
  for (const incomingRaw of batch.openingPuzzles) {
    const incoming = normalizeStoredOpeningPuzzle(incomingRaw);
    const puzzleTomb = allTombstonesByKey.get(
      gamesV1IdentityMapKey({ kind: "opening_puzzle", entityKey: incoming.id })
    );
    if (puzzleTomb && puzzleTomb.deletedAt >= incoming.updatedAt) {
      addRestage({ kind: "opening_puzzle", entityKey: incoming.id });
      continue;
    }
    const localPuzzle = target.getOpeningPuzzle(incoming.id);
    const merged = localPuzzle ? mergeStoredOpeningPuzzles(localPuzzle, incoming) : incoming;
    target.upsertSyncedOpeningPuzzle(merged);
    if (puzzleTomb && incoming.updatedAt > puzzleTomb.deletedAt) {
      target.clearTombstone({ kind: "opening_puzzle", entityKey: incoming.id });
    }
    if (localPuzzle && hashCanonicalValue(merged) !== hashCanonicalValue(incoming)) {
      addRestage({ kind: "opening_puzzle", entityKey: merged.id });
    }
    result.openingPuzzles += 1;
    if (!localPuzzle) {
      result.newOpeningPuzzles += 1;
    }
  }

  for (const shard of batch.openingEvalShards) {
    const validIncoming = shard.evals.filter(
      (item) => item && typeof item.fenKey === "string" && openingEvalShardKey(item.fenKey) === shard.shardKey
    );
    const localEvals = target.listOpeningNodeEvalsForShard(shard.shardKey);
    const { changedLocal, differsFromIncoming } = mergeOpeningEvalShards(localEvals, validIncoming);
    for (const item of changedLocal) {
      target.upsertSyncedOpeningNodeEval(item);
      result.openingNodeEvals += 1;
    }
    if (differsFromIncoming) {
      addRestage({ kind: "opening_eval_shard", entityKey: shard.shardKey });
    }
  }

  const changedActiveTriageByKey = new Map<string, StoredOpeningTriageDecision>();
  for (const incoming of batch.openingTriageDecisions ?? []) {
    const localDecision = target.getOpeningTriageDecision(incoming.decisionKey);
    const merged = localDecision
      ? mergeStoredOpeningTriageDecisions(localDecision, incoming)
      : { ...incoming };
    if (!localDecision || hashCanonicalValue(merged) !== hashCanonicalValue(localDecision)) {
      target.upsertSyncedOpeningTriageDecision(merged);
      result.openingTriage = (result.openingTriage ?? 0) + 1;
      if (merged.status === "keep_weapon" || merged.status === "dismissed") {
        changedActiveTriageByKey.set(merged.decisionKey, merged);
      }
    }
    if (localDecision && hashCanonicalValue(merged) !== hashCanonicalValue(incoming)) {
      addRestage({ kind: "opening_triage", entityKey: merged.decisionKey });
    }
  }

  // 5) Import ug_* attempts, review queue, removals, and ratings (for any synced user-game OR opening
  // puzzle definition, including archived historical puzzles so fresh restores keep historical Replay attempts intact).
  const hasKnownPuzzle = (puzzleId: string): boolean =>
    Boolean(target.getUserPuzzle(puzzleId) || target.getOpeningPuzzle(puzzleId));
  const validAttempts = batch.ugAttempts.filter((attempt) => hasKnownPuzzle(attempt.puzzleId));
  const validReviewQueue = batch.ugReviewQueue.filter((item) => hasKnownPuzzle(item.puzzleId));
  const validReviewRemovals = batch.ugReviewRemovals.filter((removal) =>
    hasKnownPuzzle(removal.puzzleId)
  );
  if (
    validAttempts.length > 0 ||
    validReviewQueue.length > 0 ||
    validReviewRemovals.length > 0 ||
    batch.ugRatings.length > 0
  ) {
    const importedProgress = target.importSyncedUserGameProgress({
      attempts: validAttempts,
      reviewQueue: validReviewQueue,
      reviewRemovals: validReviewRemovals,
      ratings: batch.ugRatings
    });
    result.ugAttempts += importedProgress.attempts;
    result.ugReviewQueue += importedProgress.reviewQueue;

    // If a synced Review schedule targeted an archived duplicate puzzle while a canonical active
    // sibling exists for the same decision, migrate the schedule to the active canonical winner.
    for (const item of validReviewQueue) {
      const puzzle = target.getUserPuzzle(item.puzzleId);
      if (!puzzle || !puzzle.archived) {
        continue;
      }
      const decisionKey = userPuzzleDecisionKey(puzzle);
      const activeWinner = target
        .listUserPuzzlesForGame(puzzle.gameId)
        .find((candidate) => !candidate.archived && userPuzzleDecisionKey(candidate) === decisionKey);
      if (activeWinner) {
        for (const migratedIdentity of target.migrateSyncedDuplicateReview(
          puzzle,
          activeWinner,
          nowIso
        )) {
          addRestage(migratedIdentity);
        }
      }
    }
  }

  // 5b) Reconcile active keep_weapon/dismissed triage decisions against scheduled ug_* Review
  // items using timestamps so an offline enrollment predating a winning dismissal never survives.
  // Scoped strictly to avoid O(chunks * reviewQueueSize) scans on large puzzle imports:
  // - Incoming puzzle/schedule chunks inspect ONLY the touched puzzle IDs via indexed lookup.
  // - Changed keep_weapon/dismissed triage decisions inspect existing `ug_*` schedules once,
  //   matching ONLY against the changed decision keys.
  const reconcileSchedules = (
    schedules: readonly ReviewQueueState[],
    decisionsByKey: ReadonlyMap<string, StoredOpeningTriageDecision>
  ): void => {
    if (schedules.length === 0 || decisionsByKey.size === 0) return;
    const uniquePuzzleIds = [...new Set(schedules.map((scheduled) => scheduled.puzzleId))];
    const userPuzzlesById = target.getUserPuzzlesByIds(uniquePuzzleIds);
    const missingOpeningIds = uniquePuzzleIds.filter((id) => !userPuzzlesById.has(id));
    const openingPuzzlesById =
      missingOpeningIds.length > 0
        ? target.getOpeningPuzzlesByIds(missingOpeningIds)
        : new Map<string, StoredOpeningPuzzle>();
    for (const scheduled of schedules) {
      const userPuzzle = userPuzzlesById.get(scheduled.puzzleId);
      const openingPuzzle = userPuzzle ? undefined : openingPuzzlesById.get(scheduled.puzzleId);
      const puzzle = userPuzzle ?? openingPuzzle;
      if (!puzzle) continue;
      const posKey = userPuzzle
        ? puzzleDecisionPositionKey(userPuzzle)
        : `${openingPuzzle!.color}|${openingPuzzle!.fenKey}`;
      const sep = posKey.indexOf("|");
      if (sep <= 0) continue;
      const color = posKey.slice(0, sep) as "w" | "b";
      const fenKey = posKey.slice(sep + 1);
      const moveUci =
        puzzle.puzzleKind === "arrow_duel"
          ? (puzzle.solutionMoves[0]?.trim().toLowerCase() ?? "")
          : "";
      if (puzzle.puzzleKind === "arrow_duel" && moveUci.length === 0) continue;
      const decision = decisionsByKey.get(openingTriageDecisionKey(color, fenKey, moveUci));
      if (!decision) continue;
      const scheduleChangedAt = reviewScheduleChangedAt({ kind: "scheduled", review: scheduled });
      if (decision.updatedAt >= scheduleChangedAt) {
        target.removeSyncedReviewSchedule(
          {
            puzzleId: scheduled.puzzleId,
            mode: scheduled.mode,
            ratingKey: scheduled.ratingKey
          },
          decision.updatedAt
        );
        addRestage({
          kind: "ug_review_schedule",
          entityKey: reviewEntityKey(scheduled.puzzleId, scheduled.mode, scheduled.ratingKey)
        });
      }
    }
  };

  if (!batch.deferTriageScheduleReconcile) {
    if (batch.reconcileActiveTriageKeys && batch.reconcileActiveTriageKeys.length > 0) {
      for (const decisionKey of batch.reconcileActiveTriageKeys) {
        if (changedActiveTriageByKey.has(decisionKey)) continue;
        const stored = target.getOpeningTriageDecision(decisionKey);
        if (stored && (stored.status === "keep_weapon" || stored.status === "dismissed")) {
          changedActiveTriageByKey.set(stored.decisionKey, stored);
        }
      }
    }
    if (changedActiveTriageByKey.size > 0) {
      reconcileSchedules(target.listUserGameReviewQueueStates(), changedActiveTriageByKey);
    }
  }

  const touchedPuzzleIds = new Set<string>();
  for (const item of validReviewQueue) touchedPuzzleIds.add(item.puzzleId);
  for (const puzzle of batch.userPuzzles) touchedPuzzleIds.add(puzzle.id);
  for (const puzzle of batch.openingPuzzles) touchedPuzzleIds.add(puzzle.id);

  if (touchedPuzzleIds.size > 0) {
    const touchedSchedules = target.listUserGameReviewQueueStates([...touchedPuzzleIds]);
    if (touchedSchedules.length > 0) {
      const activeTriageByKey = new Map<string, StoredOpeningTriageDecision>();
      for (const decision of target.listOpeningTriageDecisions()) {
        if (decision.status === "keep_weapon" || decision.status === "dismissed") {
          activeTriageByKey.set(decision.decisionKey, decision);
        }
      }
      reconcileSchedules(touchedSchedules, activeTriageByKey);
    }
  }

  // Reconcile stored active puzzleCount on every game touched by this batch.
  for (const gameId of touchedGameIds) {
    if (target.reconcileImportedGamePuzzleCount(gameId)) {
      addRestage({ kind: "imported_game", entityKey: gameId });
    }
  }

  // 6) Merge Maia rating anchors & rated games ledger, then deterministically recompute Maia ratings.
  const touchedMaiaTimeClasses = new Set<MaiaTimeClass>();
  for (const incomingAnchor of batch.maiaRatingAnchors) {
    const existing = target.getMaiaRatingAnchor(incomingAnchor.timeClass);
    const merged = existing
      ? preferredMaiaRatingAnchor(existing, incomingAnchor)
      : incomingAnchor;
    target.saveMaiaRatingAnchor(merged);
    if (existing && hashCanonicalValue(merged) !== hashCanonicalValue(incomingAnchor)) {
      addRestage({ kind: "maia_rating_anchor", entityKey: merged.timeClass });
    }
    touchedMaiaTimeClasses.add(incomingAnchor.timeClass);
  }
  for (const incomingGame of batch.maiaRatedGames) {
    target.upsertMaiaRatedGame(incomingGame);
    touchedMaiaTimeClasses.add(incomingGame.timeClass);
    result.maiaRatedGames += 1;
  }
  for (const timeClass of touchedMaiaTimeClasses) {
    const anchor = target.getMaiaRatingAnchor(timeClass);
    const ratedGames = target.listMaiaRatedGames(timeClass);
    const existingRating = target.getMaiaRating(timeClass);
    const recomputed = recomputeMaiaRatingFromGames({
      timeClass,
      ...(anchor !== undefined ? { anchor } : {}),
      ratedGames,
      ...(existingRating !== undefined
        ? {
            fallbackInitialRating: existingRating.rating,
            fallbackUpdatedAt: existingRating.updatedAt
          }
        : {})
    });
    target.saveMaiaRating(recomputed);
  }

  // 7) Merge 2.0 synced preferences (arrowDuel, appearance, board/piece themes, gameReview, maiaSetup).
  if (batch.preferences) {
    const currentSettings = target.getSettings();
    target.saveSettings({
      ...currentSettings,
      appearance: normalizeAppearancePreference(batch.preferences.appearance),
      lightBoardTheme: normalizeBoardTheme(
        batch.preferences.lightBoardTheme,
        currentSettings.lightBoardTheme
      ),
      darkBoardTheme: normalizeBoardTheme(
        batch.preferences.darkBoardTheme,
        currentSettings.darkBoardTheme
      ),
      pieceSet: normalizePieceSet(batch.preferences.pieceSet),
      arrowDuel: {
        opponentReplyEnabled: Boolean(batch.preferences.arrowDuel.opponentReplyEnabled)
      },
      gameReview: {
        autoAddRecommendedToReview: Boolean(
          batch.preferences.gameReview.autoAddRecommendedToReview
        ),
        autoSyncCooldownMinutes: normalizeGameReviewAutoSyncCooldownMinutes(
          batch.preferences.gameReview.autoSyncCooldownMinutes
        )
      },
      ...(batch.preferences.premoveMode !== undefined
        ? { premoveMode: normalizePremoveMode(batch.preferences.premoveMode) }
        : {})
    });
    target.saveMaiaSetupPreferences(batch.preferences.maiaSetup);
  }

  return {
    applied: result,
    restage: [...restageByKey.values()]
  };
}

/**
 * Helper used by both MemoryStore and SyncSQLiteStore to apply a `GamesV1RemoteMergeBatch`
 * and deterministically recompute all Maia ratings from the merged ledger.
 */
export function applyGamesV1MergeHelpers() {
  return {
    preferredAttemptHistoryRow,
    preferredReviewScheduleChange,
    preferredMaiaRatingAnchor,
    recomputeMaiaRatingFromGames,
    MAIA_TIME_CLASSES
  };
}

/**
 * Maintained in-memory CloudKit zone transport for deterministic multi-device GamesV1 sync tests.
 */
export class FakeGamesV1ZoneTransport implements GamesV1ZoneTransport {
  readonly zoneName: string;
  readonly maxModifyBytes?: number;
  private zoneCreated = false;
  private readonly recordsByName = new Map<string, GamesV1Record>();
  private readonly changeLog: Array<
    | { kind: "upsert"; record: GamesV1Record }
    | { kind: "delete"; recordName: string }
  > = [];
  readonly modifyBatches: Array<{ saving: GamesV1Record[]; deleting: string[] }> = [];

  constructor(zoneName: string = GAMES_V1_ZONE_NAME, options?: { maxModifyBytes?: number }) {
    this.zoneName = zoneName;
    if (options?.maxModifyBytes !== undefined) {
      this.maxModifyBytes = options.maxModifyBytes;
    }
  }

  get records(): GamesV1Record[] {
    return [...this.recordsByName.values()].map((record) => ({ ...record }));
  }

  async ensureZone(): Promise<void> {
    this.zoneCreated = true;
  }

  isZoneCreated(): boolean {
    return this.zoneCreated;
  }

  async fetchZoneChanges(previousToken?: string): Promise<ProgressV2ChangePage> {
    const startIndex = previousToken ? Number(previousToken) : 0;
    if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex > this.changeLog.length) {
      throw new ProgressV2ChangeTokenExpiredError();
    }
    const latestRecords = new Map<string, GamesV1Record>();
    const deletedNames = new Set<string>();
    for (let i = startIndex; i < this.changeLog.length; i += 1) {
      const event = this.changeLog[i]!;
      if (event.kind === "upsert") {
        deletedNames.delete(event.record.recordName);
        latestRecords.set(event.record.recordName, { ...event.record });
      } else {
        latestRecords.delete(event.recordName);
        deletedNames.add(event.recordName);
      }
    }
    return {
      records: [...latestRecords.values()] as unknown as ProgressV2ChangePage["records"],
      deletedRecords: [...deletedNames].map((recordName) => ({ recordName })),
      nextToken: String(this.changeLog.length),
      moreComing: false
    };
  }

  async modifyRecords(input: {
    saving: readonly GamesV1Record[];
    deleting: readonly string[];
  }): Promise<ProgressV2ModifyResult> {
    this.modifyBatches.push({
      saving: input.saving.map((r) => ({ ...r })),
      deleting: [...input.deleting]
    });
    if (this.maxModifyBytes !== undefined) {
      let totalBytes = 0;
      for (const record of input.saving) {
        totalBytes += utf8ByteLength(record.payload);
      }
      if (totalBytes > this.maxModifyBytes) {
        throw new GamesV1LimitExceededError(
          `Simulated CloudKit limit exceeded (${totalBytes} > ${this.maxModifyBytes})`
        );
      }
    }
    const savedRecordNames: string[] = [];
    const deletedRecordNames: string[] = [];
    for (const record of input.saving) {
      this.recordsByName.set(record.recordName, { ...record });
      this.changeLog.push({ kind: "upsert", record: { ...record } });
      savedRecordNames.push(record.recordName);
    }
    for (const recordName of input.deleting) {
      this.recordsByName.delete(recordName);
      this.changeLog.push({ kind: "delete", recordName });
      deletedRecordNames.push(recordName);
    }
    return { savedRecordNames, deletedRecordNames, errors: [] };
  }
}
