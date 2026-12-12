import {
  buildHistoryView,
  ATTEMPT_MISTAKE_OUTCOMES,
  curatedPuzzleThemes,
  clonePracticeRun,
  buildSessionMistakeReview,
  createDefaultRating,
  DEFAULT_MAIA_SETUP_PREFERENCES,
  DEFAULT_OPPONENT_REPLY_SECONDS,
  DEFAULT_PREMOVE_MODE,
  defaultPuzzleTimingPolicy,
  effectivePuzzleRating,
  enrollReviewContext,
  filterHistoryAttemptsForQuery,
  isUserGamePuzzleId,
  normalizeMaiaSetupPreferences,
  normalizePremoveMode,
  normalizeThemeSelection,
  normalizeRatingRecord,
  mergePracticeRunCatalogs,
  namedThemesForSelection,
  OPPONENT_REPLY_MAX_SECONDS,
  OPPONENT_REPLY_MIN_SECONDS,
  orderReviewQueue,
  practiceRunsFromLegacyCustomConfigs,
  preferredReviewScheduleChange,
  puzzleMatchesAnyTheme,
  removeReviewContext,
  resetRating as resetRatingRecord,
  resolveOpponentReplyConfig,
  resolveHistoryRange,
  reviewDayFor,
  scheduleMistakeForContext,
  scheduleReview,
  samePracticeRun,
  sameReviewContext,
  sideToMoveForHistoryPuzzle,
  isAttemptMistake,
  updateAttemptUnclearState
} from "../../core/src/index.ts";
import type {
  AppReviewRequestAttempt,
  AttemptEvent,
  AttemptOutcome,
  AttemptResult,
  AttemptTimingStatus,
  ClockBucket,
  CustomSprintConfigRecord,
  ExtractedGamePuzzle,
  GamePlatform,
  GamePuzzleMomentKind,
  HistoryAttemptView,
  HistoryEloPoint,
  HistoryQuery,
  HistoryView,
  ImportedGameDraft,
  MaiaGameState,
  MaiaRatingRecord,
  MaiaSetupPreferences,
  MaiaTimeClass,
  UserGamePuzzleRatingSource,
  MoveClassification,
  Puzzle,
  PracticeRunKind,
  PracticeRunRecord,
  RatingRecord,
  RepertoireEngineLine,
  ReviewContext,
  ReviewQueueItem,
  ReviewQueueState,
  ReviewScheduleChange,
  ReviewScheduleRemoval,
  SessionMistakeReviewItem,
  SprintMode,
  SprintState,
  SurvivalBestRecord,
  SurvivalPreferences
} from "../../core/src/index.ts";
import type { AttemptHistoryRow, HistoryFilter, PuzzleSelectionFilter } from "./query-types.ts";
import {
  decodeCompactOpeningMoves,
  encodeCompactOpeningMoves,
  normalizeStoredOpeningPuzzle,
  OPENING_REPERTOIRE_CACHE_VERSION,
  openingTriageDigestFor,
  storedOpeningPuzzleToPuzzle,
  type OpeningPuzzleFilter,
  type StoredOpeningGameMoves,
  type StoredOpeningNodeEval,
  type StoredOpeningPuzzle,
  type StoredOpeningRepertoireCache,
  type StoredOpeningTriageDecision
} from "./opening-repertoire-store.ts";
import type {
  ClearSyncedHistoryResult,
  ExportedSprintSession,
  LocalDataImport,
  LocalDataImportObserver,
  LocalDataImportResult,
  LocalDataExport,
  PracticeRatingActivity,
  PracticeSettings,
  PracticeStore,
  ReviewQueueDuePromotionResult
} from "./practice-store.ts";
import {
  DEFAULT_DARK_BOARD_THEME,
  DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES,
  DEFAULT_LIGHT_BOARD_THEME,
  exportReviewQueueState,
  normalizeImportedReviewQueueState
} from "./practice-store.ts";
import {
  clonePracticeSettings,
  defaultPracticeSettings,
  normalizeAppearancePreference,
  normalizeBoardTheme,
  normalizeGameReviewAutoSyncCooldownMinutes,
  normalizeLanguagePreference,
  normalizePieceSet,
  normalizeReviewReminderPreference,
  normalizeWhatsNewSeenVersion,
  reviewReminderPreferenceToSettings
} from "./practice-settings.ts";
import {
  selectUniquePuzzles,
  selectUniquePuzzlesForRatingBands
} from "./puzzle-selection.ts";
import type {
  RatingBandPuzzleSelection,
  RatingBandPuzzleSelectionInput,
  SurvivalPuzzleBatch,
  SurvivalPuzzleBatchInput
} from "./puzzle-source.ts";
import {
  eligibleSurvivalPuzzles,
  selectSurvivalPuzzleBatchFromPuzzles
} from "./survival-puzzle-selection.ts";
import { preferredSprintSession, sameSprintSession } from "./sprint-session-sync.ts";
import { assignLegacyRatingGenerations } from "./rating-history.ts";
import type { PracticeProgressSummary } from "./rating-history.ts";
import type { GamesV1MutationVersions, ReviewReminderPreference } from "./practice-store.ts";
import type { ReviewReminderSettings } from "../../core/src/index.ts";
import { cloneAttemptHistoryRow, preferredAttemptHistoryRow, sameAttemptHistoryRow } from "./attempt-sync.ts";
import {
  compatiblePracticeRunMergeInputs
} from "./practice-run-sync.ts";
import type {
  ProgressV2LocalState,
  ProgressV2OutboxEntry,
  ProgressV2OutboxStats,
  ProgressV2Persistence,
  ProgressV2RecordIdentity,
  ProgressV2StatePatch,
  ProgressV2Tombstone
} from "./progress-v2-persistence.ts";
import {
  applyGamesV1BatchToTarget,
  extractGamesV1Preferences,
  gamesV1IdentityMapKey,
  groupOpeningNodeEvalsByShard,
  linkedAccountEntityKey,
  openingEvalShardKey,
  sameGamesV1SyncedPreferences,
  type GamesV1ApplyResult,
  type GamesV1ImportedGameBundle,
  type GamesV1LocalSnapshot,
  type GamesV1LocalState,
  type GamesV1OpeningEvalShard,
  type GamesV1OutboxEntry,
  type GamesV1OutboxStats,
  type GamesV1Persistence,
  type GamesV1RecordIdentity,
  type GamesV1RemoteMergeBatch,
  type GamesV1StatePatch,
  type GamesV1Tombstone
} from "./games-sync-v1.ts";
import { ratingEntityKey, reviewEntityKey } from "./progress-sync-v2.ts";
import { isUserGameRatingKey } from "./game-review-store.ts";
import type { MaiaRatedGameRecord, MaiaRatingAnchorRecord } from "../../core/src/index.ts";
import { selectUserGamePuzzlesFromStore } from "./composite-puzzle-source.ts";
import {
  extractedGamePuzzleToStoredUserPuzzle,
  filterOutUserGameProgressV2Data,
  hasMatchingUserPuzzleGradedIdentity,
  hasSameStoredUserPuzzleContent,
  isExplicitlyUserArchivedPuzzle,
  maxGameAnalysisStatus,
  maxIsoTimestamp,
  nextIsoMillisecond,
  normalizeStoredGamePlyEvalMateSign,
  USER_PUZZLE_CONTENT_REVISION,
  userPuzzleDecisionKey,
  userPuzzleReviewContextFor,
  inferUserGameMetaFromStoredGame,
  matchesUserPuzzleFilter,
  sameImportedGameDraft,
  storedUserPuzzleToPuzzle,
  type CompleteGameAnalysisInput,
  type GameAnalysisStatus,
  type GameClockErrorAggregate,
  type GameListFilter,
  type ImportedGamesSummary,
  type LinkedGameAccount,
  type LinkedGameAccountPlatform,
  type ReplaceGameUserPuzzlesMeta,
  type SaveGamePlyEvaluationsStatusUpdate,
  type StoredGamePlyEval,
  type StoredImportedGame,
  type StoredUserPuzzle,
  type UpsertImportedGamesResult,
  type UserPuzzleArchiveReason,
  type UserPuzzleFilter
} from "./game-review-store.ts";

interface AttemptHistoryDbRow extends Omit<
  AttemptHistoryRow,
  | "ratingAfter"
  | "submittedMove"
  | "elapsedMs"
  | "timingStatus"
  | "arrowDuelCandidateOrder"
  | "unclear"
  | "unclearUpdatedAt"
  | "runId"
  | "runName"
> {
  ratingAfter: number | null;
  submittedMove: string | null;
  elapsedMs: number | null;
  timingStatus: AttemptTimingStatus | null;
  arrowDuelCandidateOrderJson: string | null;
  unclear: number;
  unclearUpdatedAt: string | null;
  runId: string | null;
  runName: string | null;
}

interface HistoryAttemptDbRow extends PuzzleRow {
  attempt_id: string;
  attempt_source: "sprint" | "scheduled_review";
  session_id: string;
  mode: SprintMode;
  result: AttemptOutcome;
  submitted_move: string | null;
  expected_move: string;
  attempt_started_at: string;
  completed_at: string;
  elapsed_ms: number | null;
  timing_status: AttemptTimingStatus | null;
  rating_before: number;
  rating_after: number | null;
  arrow_duel_candidate_order_json: string | null;
  unclear: number;
  unclear_updated_at: string | null;
  rating_key: string;
  run_id: string | null;
  run_name: string | null;
  session_config_json: string;
}

interface HistoryEloDbRow {
  session_id: string;
  completed_at: string;
  rating_before: number;
  rating_after: number;
}

interface PuzzleRow {
  id: string;
  initial_fen: string;
  moves_json: string;
  rating: number;
  arrow_duel_rating: number | null;
  rating_deviation: number | null;
  popularity: number | null;
  nb_plays: number | null;
  themes_json: string;
  game_url: string | null;
  opening_tags_json: string;
  source: "lichess" | "synthetic" | "user_game";
  stockfish_eval: number | null;
  stockfish_bestmove: string | null;
  stockfish_eval_after_first_move: number | null;
}

interface RatingRow {
  key: string;
  generation: number;
  rating: number;
  rating_deviation: number | null;
  volatility: number | null;
  games: number;
}

interface ReviewRow {
  puzzle_id: string;
  mode: SprintMode;
  rating_key: string;
  due_day: string;
  interval_days: number;
  review_count: number;
  success_streak: number;
  lapse_count: number;
  last_result: AttemptResult | null;
  last_reviewed_at: string | null;
  enrolled_at: string | null;
}

interface DueReviewItemDbRow extends PuzzleRow {
  review_puzzle_id: string;
  review_mode: SprintMode;
  review_rating_key: string;
  review_due_day: string;
  review_interval_days: number;
  review_count: number;
  review_success_streak: number;
  review_lapse_count: number;
  review_last_result: AttemptResult | null;
  review_last_reviewed_at: string | null;
  review_enrolled_at: string | null;
}

interface ReviewRemovalRow {
  puzzle_id: string;
  mode: SprintMode;
  rating_key: string;
  removed_at: string;
}

interface CustomSprintConfigRow {
  id: string;
  mode: SprintMode;
  rating_key: string;
  duration_seconds: number;
  per_puzzle_seconds: number;
  target_correct: number;
  max_mistakes: number;
  theme: string | null;
  last_started_at: string;
  play_count: number;
}

interface PracticeRunRow {
  id: string;
  kind: PracticeRunKind;
  name: string;
  mode: PracticeRunRecord["mode"];
  rating_key: string;
  duration_seconds: number;
  per_puzzle_seconds: number;
  slow_after_seconds?: number | null;
  timeout_after_seconds?: number | null;
  target_correct: number;
  max_mistakes: number;
  opponent_reply_enabled?: number;
  opponent_reply_seconds?: number;
  themes_json: string | null;
  home_order: number;
  archived: number;
  updated_at: string;
}

interface AppSettingsRow {
  id: string;
  sync_icloud_enabled: number;
  sync_upload_allowed: number;
  arrow_duel_opponent_reply_enabled: number;
  game_review_auto_add_recommended?: number;
  game_review_auto_sync_cooldown_minutes?: number;
  appearance: PracticeSettings["appearance"];
  light_board_theme: PracticeSettings["lightBoardTheme"];
  dark_board_theme: PracticeSettings["darkBoardTheme"];
  piece_set: PracticeSettings["pieceSet"];
  language: string;
  whats_new_seen_version: string | null;
  review_reminder_mode: PracticeSettings["notifications"]["reviewReminder"]["mode"];
  review_reminder_fixed_local_time: string | null;
  move_feedback_sound_enabled: number;
  move_feedback_haptics_enabled: number;
  premove_mode?: string;
  sprint_rules_guide_seen: number;
  sprint_active_session_guide_seen: number;
  sprint_arrow_duel_guide_seen: number;
  sprint_focused_run_guide_seen: number;
  sprint_arrow_duel_reply_cue_stage: number;
  onboarding_welcome_seen?: number;
  onboarding_games_guide_seen?: number;
  onboarding_game_review_guide_seen?: number;
}

interface AppReviewRequestStateRow {
  app_version: string;
  attempted_at: string;
}

interface SprintSessionExportRow {
  id: string;
  endReason?: SprintState["endReason"] | null;
  mode: SprintMode;
  ratingKey: string;
  ratingGeneration: number | null;
  startedAt: string;
  completedAt: string | null;
  status: SprintState["status"];
  correctCount: number;
  mistakeCount: number;
  ratingBefore: number;
  ratingAfter: number | null;
  configJson?: string;
  runId?: string | null;
  runKind?: PracticeRunKind | null;
  runName?: string | null;
}

interface SprintResumeRow {
  id: string;
  resumeJson: string;
}

interface SurvivalBestRow {
  challenge_type: SurvivalBestRecord["challengeType"];
  min_rating: number;
  max_rating: number;
  rule_version: number;
  score: number;
  session_id: string;
  reached_at: string;
}

interface SurvivalPreferencesRow {
  puzzle_rating_source_run_id: string | null;
  arrow_duel_rating_source_run_id: string | null;
  guide_seen: number;
}

interface ProgressV2StateRow {
  phase: ProgressV2LocalState["phase"];
  zone_initialized: number;
  server_change_token: string | null;
  server_change_token_fingerprint: string | null;
  seeded_at: string | null;
  last_pull_at: string | null;
  last_push_at: string | null;
  last_v1_change_tag: string | null;
  pending_v1_change_tag: string | null;
  last_v1_import_at: string | null;
  last_v1_check_at: string | null;
  last_v1_check_status: "available" | "missing" | null;
  sealed_at: string | null;
}

interface ProgressV2OutboxRow {
  kind: ProgressV2RecordIdentity["kind"];
  entity_key: string;
  enqueued_at: string;
  revision: number;
}

interface ProgressV2TombstoneRow {
  kind: ProgressV2RecordIdentity["kind"];
  entity_key: string;
  deleted_at: string;
}

interface LinkedAccountRow {
  platform: LinkedGameAccountPlatform;
  username: string;
  last_synced_at: string | null;
  created_at: string;
}

interface ImportedGameRow {
  id: string;
  platform: GamePlatform;
  username: string;
  user_color: "w" | "b";
  played_at: string;
  time_control: string;
  time_class: ImportedGameDraft["timeClass"];
  rated: number;
  url: string | null;
  white_username: string;
  white_rating: number | null;
  white_is_ai: number;
  black_username: string;
  black_rating: number | null;
  black_is_ai: number;
  winner: ImportedGameDraft["winner"];
  termination: ImportedGameDraft["termination"];
  eco: string | null;
  opening: string | null;
  pgn: string;
  analysis_status: GameAnalysisStatus;
  analysis_checkpoint_ply: number;
  white_accuracy: number | null;
  black_accuracy: number | null;
  puzzle_count: number;
  created_at: string;
  updated_at: string;
}

interface GamePlyEvalRow {
  game_id: string;
  ply: number;
  move_number: number;
  color: "w" | "b";
  uci: string;
  san: string;
  fen_before: string;
  fen_after: string;
  eval_kind: "cp" | "mate";
  white_score: number;
  side_to_move_score: number;
  white_win_percent: number;
  mover_win_percent_before: number;
  mover_win_percent_after: number;
  win_percent_loss: number;
  best_move: string | null;
  classification: MoveClassification;
  clock_remaining_sec: number | null;
  time_spent_sec: number | null;
  clock_bucket: ClockBucket;
  is_key_moment_candidate: number;
  from_pre_existing_eval: number;
  deep_verified: number;
}

interface UserPuzzleRow {
  id: string;
  game_id: string;
  game_ply: number;
  game_move_number: number;
  puzzle_kind: "line" | "arrow_duel";
  game_moment_kind: GamePuzzleMomentKind;
  initial_fen: string;
  solution_moves_json: string;
  stockfish_eval: number | null;
  stockfish_best_move: string | null;
  stockfish_eval_after_first_move: number | null;
  punishment_line_json: string | null;
  themes_json: string;
  rating: number;
  rating_source: UserGamePuzzleRatingSource | null;
  opponent_name: string | null;
  played_at: string | null;
  time_class: string | null;
  clock_remaining_sec: number | null;
  time_spent_sec: number | null;
  caliber_score: number | null;
  created_at: string;
  archived: number;
  archive_reason?: UserPuzzleArchiveReason | null;
  content_revision?: number;
}

export type SyncSqliteValue =
  | string
  | number
  | null
  | ArrayBuffer
  | ArrayBufferView;

export interface SyncSqliteStatement {
  run(...params: SyncSqliteValue[]): void;
  get(...params: SyncSqliteValue[]): unknown;
  all(...params: SyncSqliteValue[]): unknown[];
}

export interface SyncSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SyncSqliteStatement;
}

export interface SyncSQLiteStoreOptions {
  randomId: () => string;
}

export const CURRENT_SCHEMA_VERSION = 41;
const MAX_SQL_ID_FILTER_VALUES = 400;

interface SQLiteMigration {
  from: number;
  to: number;
  apply: (db: SyncSqliteDatabase) => void;
}

const SQLITE_MIGRATIONS: readonly SQLiteMigration[] = [
  { from: 0, to: 1, apply: migrateUnversionedSchemaToV1 },
  { from: 1, to: 2, apply: migrateV1ToV2 },
  { from: 2, to: 3, apply: migrateV2ToV3 },
  { from: 3, to: 4, apply: migrateV3ToV4 },
  { from: 4, to: 5, apply: migrateV4ToV5 },
  { from: 5, to: 6, apply: migrateV5ToV6 },
  { from: 6, to: 7, apply: migrateV6ToV7 },
  { from: 7, to: 8, apply: migrateV7ToV8 },
  { from: 8, to: 9, apply: migrateV8ToV9 },
  { from: 9, to: 10, apply: migrateV9ToV10 },
  { from: 10, to: 11, apply: migrateV10ToV11 },
  { from: 11, to: 12, apply: migrateV11ToV12 },
  { from: 12, to: 13, apply: migrateV12ToV13 },
  { from: 13, to: 14, apply: migrateV13ToV14 },
  { from: 14, to: 15, apply: migrateV14ToV15 },
  { from: 15, to: 16, apply: migrateV15ToV16 },
  { from: 16, to: 17, apply: migrateV16ToV17 },
  { from: 17, to: 18, apply: migrateV17ToV18 },
  { from: 18, to: 19, apply: migrateV18ToV19 },
  { from: 19, to: 20, apply: migrateV19ToV20 },
  { from: 20, to: 21, apply: migrateV20ToV21 },
  { from: 21, to: 22, apply: migrateV21ToV22 },
  { from: 22, to: 23, apply: migrateV22ToV23 },
  { from: 23, to: 24, apply: migrateV23ToV24 },
  { from: 24, to: 25, apply: migrateV24ToV25 },
  { from: 25, to: 26, apply: migrateV25ToV26 },
  { from: 26, to: 27, apply: migrateV26ToV27 },
  { from: 27, to: 28, apply: migrateV27ToV28 },
  { from: 28, to: 29, apply: migrateV28ToV29 },
  { from: 29, to: 30, apply: migrateV29ToV30 },
  { from: 30, to: 31, apply: migrateV30ToV31 },
  { from: 31, to: 32, apply: migrateV31ToV32 },
  { from: 32, to: 33, apply: migrateV32ToV33 },
  { from: 33, to: 34, apply: migrateV33ToV34 },
  { from: 34, to: 35, apply: migrateV34ToV35 },
  { from: 35, to: 36, apply: migrateV35ToV36 },
  { from: 36, to: 37, apply: migrateV36ToV37 },
  { from: 37, to: 38, apply: migrateV37ToV38 },
  { from: 38, to: 39, apply: migrateV38ToV39 },
  { from: 39, to: 40, apply: migrateV39ToV40 },
  { from: 40, to: 41, apply: migrateV40ToV41 }
];

export class SyncSQLiteStore implements PracticeStore {
  readonly db: SyncSqliteDatabase;
  readonly progressV2: ProgressV2Persistence;
  readonly gamesV1: GamesV1Persistence;
  private readonly options: SyncSQLiteStoreOptions;
  private transactionDepth = 0;
  private gamesV1OutboxSuppressed = false;
  private readonly gamesV1MutationVersions: GamesV1MutationVersions = {
    games: 0,
    openingEvals: 0,
    openingTriage: 0,
    userPuzzles: 0
  };

  getGamesV1MutationVersions(): GamesV1MutationVersions {
    return { ...this.gamesV1MutationVersions };
  }

  constructor(db: SyncSqliteDatabase, options: SyncSQLiteStoreOptions) {
    this.db = db;
    this.options = options;
    this.progressV2 = {
      exportData: () => this.exportProgressV2Data(),
      readState: () => this.readProgressV2State(),
      writeState: (patch) => this.writeProgressV2State(patch),
      stageOutbox: (entries, enqueuedAt) => this.stageProgressV2Outbox(entries, enqueuedAt),
      listOutbox: (limit) => this.listProgressV2Outbox(limit),
      hasOutbox: (identity) => this.hasProgressV2Outbox(identity),
      getOutboxStats: () => this.getProgressV2OutboxStats(),
      acknowledgeOutbox: (entries, pushedAt) => this.acknowledgeProgressV2Outbox(entries, pushedAt),
      listTombstones: () => this.listProgressV2Tombstones(),
      applyTombstones: (tombstones) => this.applyProgressV2Tombstones(tombstones),
      applyRemoteBatch: (patch, work) => this.applyProgressV2RemoteBatch(patch, work),
      commitStateAndStage: (patch, entries, enqueuedAt) =>
        this.commitProgressV2StateAndStage(patch, entries, enqueuedAt)
    };
    this.gamesV1 = {
      readState: () => this.readGamesV1State(),
      writeState: (patch) => this.writeGamesV1State(patch),
      readSyncedHashes: () => this.readGamesV1SyncedHashes(),
      writeSyncedHashes: (updates, deletes) => this.writeGamesV1SyncedHashes(updates, deletes),
      stageOutbox: (entries, enqueuedAt) => this.stageGamesV1Outbox(entries, enqueuedAt),
      listOutbox: (limit) => this.listGamesV1Outbox(limit),
      hasOutbox: (identity) => this.hasGamesV1Outbox(identity),
      getOutboxStats: () => this.getGamesV1OutboxStats(),
      acknowledgeOutbox: (entries, pushedAt) => this.acknowledgeGamesV1Outbox(entries, pushedAt),
      resolveOutboxRecordValues: (identities) =>
        this.resolveGamesV1OutboxRecordValues(identities),
      listTombstones: () => this.listGamesV1Tombstones(),
      recordTombstones: (tombstones) => this.recordGamesV1Tombstones(tombstones),
      clearTombstone: (identity) => this.clearGamesV1Tombstone(identity),
      exportGamesV1Snapshot: () => this.exportGamesV1Snapshot(),
      applyGamesV1RemoteBatch: (batch, statePatch, syncedHashUpdates) =>
        this.applyGamesV1RemoteBatchInternal(batch, statePatch, syncedHashUpdates)
    };
  }

  migrate(): void {
    this.db.exec("PRAGMA foreign_keys = ON");
    const startingVersion = readSchemaVersion(this.db);
    if (startingVersion > CURRENT_SCHEMA_VERSION) {
      throw new Error(
        `SQLite schema version ${startingVersion} is newer than supported version ${CURRENT_SCHEMA_VERSION}`
      );
    }
    if (
      startingVersion === CURRENT_SCHEMA_VERSION &&
      hasCurrentSettingsColumns(this.db) &&
      hasProgressV2Schema(this.db) &&
      hasSurvivalSchema(this.db) &&
      hasGameReviewSchema(this.db) &&
      hasMaiaPlaySchema(this.db) &&
      hasGamesV1Schema(this.db) &&
      hasOpeningRepertoireSchema(this.db) &&
      !hasLegacyBrokenOpeningPuzzles(this.db)
    ) {
      return;
    }

    // Disable FK enforcement during schema rebuilds (e.g., v30 imported_games CHECK widening)
    // so parent table swaps never cascade-delete child evals/puzzles, then re-verify immediately.
    this.db.exec("PRAGMA foreign_keys = OFF");
    try {
      this.transaction(() => {
        let version = startingVersion;
        while (version < CURRENT_SCHEMA_VERSION) {
          const migration = SQLITE_MIGRATIONS.find((candidate) => candidate.from === version);
          if (!migration || migration.to !== version + 1 || migration.to > CURRENT_SCHEMA_VERSION) {
            throw new Error(`No SQLite migration is registered from schema version ${version}`);
          }
          migration.apply(this.db);
          assertForeignKeyIntegrity(this.db);
          setSchemaVersion(this.db, migration.to);
          version = migration.to;
        }
        if (version !== CURRENT_SCHEMA_VERSION) {
          throw new Error(`SQLite migration stopped at schema version ${version}`);
        }
        repairKnownSchemaDrift(this.db);
        assertForeignKeyIntegrity(this.db);
      });
    } finally {
      this.db.exec("PRAGMA foreign_keys = ON");
    }
    assertForeignKeyIntegrity(this.db);
  }

  transaction<T>(work: () => T): T {
    if (this.transactionDepth > 0) {
      this.transactionDepth += 1;
      try {
        return work();
      } finally {
        this.transactionDepth -= 1;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.transactionDepth = 1;
    try {
      const result = work();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    } finally {
      this.transactionDepth = 0;
    }
  }

  private readProgressV2State(): ProgressV2LocalState {
    const row = this.db.prepare(
      "SELECT * FROM progress_v2_sync_state WHERE id = 'default'"
    ).get() as ProgressV2StateRow | undefined;
    if (!row) {
      throw new Error("Progress V2 SQLite state is not initialized");
    }
    return {
      phase: row.phase,
      zoneInitialized: intToBool(row.zone_initialized),
      ...(row.server_change_token === null ? {} : { serverChangeToken: row.server_change_token }),
      ...(row.server_change_token_fingerprint === null
        ? {}
        : { serverChangeTokenFingerprint: row.server_change_token_fingerprint }),
      ...(row.seeded_at === null ? {} : { seededAt: row.seeded_at }),
      ...(row.last_pull_at === null ? {} : { lastPullAt: row.last_pull_at }),
      ...(row.last_push_at === null ? {} : { lastPushAt: row.last_push_at }),
      ...(row.last_v1_change_tag === null ? {} : { lastV1ChangeTag: row.last_v1_change_tag }),
      ...(row.pending_v1_change_tag === null ? {} : { pendingV1ChangeTag: row.pending_v1_change_tag }),
      ...(row.last_v1_import_at === null ? {} : { lastV1ImportAt: row.last_v1_import_at }),
      ...(row.last_v1_check_at === null ? {} : { lastV1CheckAt: row.last_v1_check_at }),
      ...(row.last_v1_check_status === null ? {} : { lastV1CheckStatus: row.last_v1_check_status }),
      ...(row.sealed_at === null ? {} : { sealedAt: row.sealed_at })
    };
  }

  private writeProgressV2State(patch: ProgressV2StatePatch): void {
    const current = this.readProgressV2State();
    const value = <K extends keyof ProgressV2StatePatch>(key: K): ProgressV2StatePatch[K] =>
      patch[key] === undefined ? current[key as keyof ProgressV2LocalState] as ProgressV2StatePatch[K] : patch[key];
    this.db.prepare(
      `UPDATE progress_v2_sync_state
       SET phase = ?,
           zone_initialized = ?,
           server_change_token = ?,
           server_change_token_fingerprint = ?,
           seeded_at = ?,
           last_pull_at = ?,
           last_push_at = ?,
           last_v1_change_tag = ?,
           pending_v1_change_tag = ?,
           last_v1_import_at = ?,
           last_v1_check_at = ?,
           last_v1_check_status = ?,
           sealed_at = ?
       WHERE id = 'default'`
    ).run(
      value("phase") ?? "bridging",
      boolToInt(value("zoneInitialized") ?? false),
      value("serverChangeToken") ?? null,
      value("serverChangeTokenFingerprint") ?? null,
      value("seededAt") ?? null,
      value("lastPullAt") ?? null,
      value("lastPushAt") ?? null,
      value("lastV1ChangeTag") ?? null,
      value("pendingV1ChangeTag") ?? null,
      value("lastV1ImportAt") ?? null,
      value("lastV1CheckAt") ?? null,
      value("lastV1CheckStatus") ?? null,
      value("sealedAt") ?? null
    );
  }

  private stageProgressV2Outbox(
    entries: readonly ProgressV2RecordIdentity[],
    enqueuedAt: string
  ): void {
    const statement = this.db.prepare(
      `INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at, revision)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(kind, entity_key) DO UPDATE SET
         enqueued_at = excluded.enqueued_at,
         revision = progress_v2_outbox.revision + 1`
    );
    this.transaction(() => {
      for (const entry of entries) {
        statement.run(entry.kind, entry.entityKey, enqueuedAt);
      }
    });
  }

  private listProgressV2Outbox(limit = 400): ProgressV2OutboxEntry[] {
    const boundedLimit = Math.max(1, Math.min(400, Math.trunc(limit)));
    return (this.db.prepare(
      `SELECT kind, entity_key, enqueued_at, revision
       FROM progress_v2_outbox
       ORDER BY CASE WHEN kind = 'manifest' THEN 1 ELSE 0 END ASC,
                enqueued_at ASC,
                kind ASC,
                entity_key ASC
       LIMIT ?`
    ).all(boundedLimit) as ProgressV2OutboxRow[]).map((row) => ({
      kind: row.kind,
      entityKey: row.entity_key,
      enqueuedAt: row.enqueued_at,
      revision: row.revision
    }));
  }

  private getProgressV2OutboxStats(): ProgressV2OutboxStats {
    const row = this.db.prepare(
      `SELECT COUNT(*) AS pending_count, MIN(enqueued_at) AS oldest_enqueued_at
       FROM progress_v2_outbox`
    ).get() as { pending_count: number; oldest_enqueued_at: string | null };
    return {
      pendingCount: row.pending_count,
      ...(row.oldest_enqueued_at === null ? {} : { oldestEnqueuedAt: row.oldest_enqueued_at })
    };
  }

  private hasProgressV2Outbox(identity: ProgressV2RecordIdentity): boolean {
    return this.db.prepare(
      "SELECT 1 FROM progress_v2_outbox WHERE kind = ? AND entity_key = ?"
    ).get(identity.kind, identity.entityKey) !== undefined;
  }

  private acknowledgeProgressV2Outbox(
    entries: readonly ProgressV2OutboxEntry[],
    pushedAt: string
  ): void {
    const statement = this.db.prepare(
      `DELETE FROM progress_v2_outbox
       WHERE kind = ? AND entity_key = ? AND revision = ?`
    );
    this.transaction(() => {
      for (const entry of entries) {
        statement.run(entry.kind, entry.entityKey, entry.revision);
      }
      this.writeProgressV2State({ lastPushAt: pushedAt });
    });
  }

  private listProgressV2Tombstones(): ProgressV2Tombstone[] {
    return (this.db.prepare(
      `SELECT kind, entity_key, deleted_at
       FROM progress_v2_tombstones
       ORDER BY kind ASC, entity_key ASC`
    ).all() as ProgressV2TombstoneRow[]).map((row) => ({
      kind: row.kind,
      entityKey: row.entity_key,
      deletedAt: row.deleted_at
    }));
  }

  private applyProgressV2Tombstones(tombstones: readonly ProgressV2Tombstone[]): void {
    const save = this.db.prepare(
      `INSERT INTO progress_v2_tombstones (kind, entity_key, deleted_at)
       VALUES (?, ?, ?)
       ON CONFLICT(kind, entity_key) DO UPDATE SET deleted_at = excluded.deleted_at
       WHERE excluded.deleted_at > progress_v2_tombstones.deleted_at`
    );
    this.transaction(() => {
      for (const tombstone of [...tombstones].sort(compareProgressV2Tombstones)) {
        save.run(tombstone.kind, tombstone.entityKey, tombstone.deletedAt);
        switch (tombstone.kind) {
          case "attempt":
            this.db.prepare("DELETE FROM attempts WHERE id = ?").run(tombstone.entityKey);
            break;
          case "sprint_session":
            this.db.prepare(
              `DELETE FROM sprint_sessions
               WHERE id = ?
                 AND NOT EXISTS (SELECT 1 FROM attempts WHERE attempts.session_id = sprint_sessions.id)`
            ).run(tombstone.entityKey);
            break;
          case "practice_run":
            this.db.prepare("DELETE FROM practice_runs WHERE id = ?").run(tombstone.entityKey);
            break;
          case "review_schedule": {
            const [puzzleId, mode, ratingKey] = tombstone.entityKey.split("\u001f");
            if (puzzleId && mode && ratingKey) {
              if (this.getPuzzle(puzzleId)) {
                this.saveReviewRemoval({
                  puzzleId,
                  mode: mode as SprintMode,
                  ratingKey,
                  removedAt: tombstone.deletedAt
                });
              }
              this.db.prepare(
                "DELETE FROM review_queue WHERE puzzle_id = ? AND mode = ? AND rating_key = ?"
              ).run(puzzleId, mode, ratingKey);
            }
            break;
          }
          case "manifest":
          case "preferences":
          case "rating":
            throw new Error(`Progress V2 does not support deleting ${tombstone.kind} records`);
        }
      }
    });
  }

  private applyProgressV2RemoteBatch<T>(patch: ProgressV2StatePatch, work: () => T): T {
    return this.transaction(() => {
      this.db.prepare(
        "UPDATE progress_v2_sync_state SET outbox_suppressed = 1 WHERE id = 'default'"
      ).run();
      const result = work();
      this.writeProgressV2State(patch);
      this.db.prepare(
        "UPDATE progress_v2_sync_state SET outbox_suppressed = 0 WHERE id = 'default'"
      ).run();
      return result;
    });
  }

  private commitProgressV2StateAndStage(
    patch: ProgressV2StatePatch,
    entries: readonly ProgressV2RecordIdentity[],
    enqueuedAt: string
  ): void {
    this.transaction(() => {
      this.writeProgressV2State(patch);
      this.stageProgressV2Outbox(entries, enqueuedAt);
    });
  }

  seedPuzzles(puzzles: Puzzle[]): void {
    const statement = this.db.prepare(`
      INSERT OR REPLACE INTO puzzles (
        id,
        initial_fen,
        moves_json,
        rating,
        arrow_duel_rating,
        rating_deviation,
        popularity,
        nb_plays,
        themes_json,
        game_url,
        opening_tags_json,
        source,
        stockfish_eval,
        stockfish_bestmove,
        stockfish_eval_after_first_move
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const puzzle of puzzles) {
      statement.run(
        puzzle.id,
        puzzle.initialFen,
        JSON.stringify(puzzle.solutionMoves),
        puzzle.rating,
        puzzle.arrowDuelRating ?? null,
        puzzle.ratingDeviation ?? null,
        puzzle.popularity ?? null,
        puzzle.nbPlays ?? null,
        JSON.stringify(puzzle.themes),
        puzzle.gameUrl ?? null,
        JSON.stringify(puzzle.openingTags ?? []),
        puzzle.source,
        puzzle.stockfishEval ?? null,
        puzzle.stockfishBestMove ?? null,
        puzzle.stockfishEvalAfterFirstMove ?? null
      );
    }
  }

  countPuzzles(filter?: PuzzleSelectionFilter): number {
    if (filter !== undefined) {
      return this.selectPuzzles(filter).length;
    }
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM puzzles WHERE source != 'user_game'").get() as { count: number };
    return row.count;
  }

  getPuzzle(id: string): Puzzle | undefined {
    if (isUserGamePuzzleId(id)) {
      const stored = this.getUserPuzzle(id);
      if (stored) {
        return storedUserPuzzleToPuzzle(stored);
      }
      const openingStored = this.getOpeningPuzzle(id);
      if (openingStored) {
        return storedOpeningPuzzleToPuzzle(openingStored);
      }
    }
    const row = this.db.prepare("SELECT * FROM puzzles WHERE id = ?").get(id) as PuzzleRow | undefined;
    return row ? puzzleFromRow(row) : undefined;
  }

  selectPuzzles(filter: PuzzleSelectionFilter): Puzzle[] {
    const source = filter.source ?? "pack";
    if (source === "user_game") {
      return selectUserGamePuzzlesFromStore(this, filter);
    }

    const explicitUserIds =
      source === "pack" && filter.includeIds !== undefined
        ? new Set(filter.includeIds.filter(isUserGamePuzzleId))
        : undefined;
    const ratingExpr =
      filter.mode === "arrow_duel"
        ? "COALESCE(arrow_duel_rating, rating)"
        : "rating";
    const rows = this.db
      .prepare(
        filter.preferredRating === undefined
          ? `SELECT * FROM puzzles WHERE ${ratingExpr} >= ? AND ${ratingExpr} <= ? ORDER BY ${ratingExpr} ASC, id ASC`
          : `SELECT * FROM puzzles WHERE ${ratingExpr} >= ? AND ${ratingExpr} <= ? ORDER BY ABS(${ratingExpr} - ?) ASC, id ASC`
      )
      .all(
        filter.minRating ?? 0,
        filter.maxRating ?? 4000,
        ...(filter.preferredRating === undefined
          ? []
          : [filter.preferredRating])
      ) as PuzzleRow[];

    if (source === "pack") {
      const packPuzzles = rows
        .filter(
          (row) =>
            row.source !== "user_game" ||
            (explicitUserIds !== undefined && explicitUserIds.has(row.id))
        )
        .map((row) =>
          row.source === "user_game"
            ? (this.getPuzzle(row.id) ?? puzzleFromRow(row))
            : puzzleFromRow(row)
        );
      return selectUniquePuzzles({
        puzzles: packPuzzles,
        mode: filter.mode,
        limit: filter.limit,
        ...(filter.rating === undefined ? {} : { rating: filter.rating }),
        ...(filter.minRating === undefined ? {} : { minRating: filter.minRating }),
        ...(filter.maxRating === undefined ? {} : { maxRating: filter.maxRating }),
        ...(filter.themes === undefined ? {} : { themes: filter.themes }),
        ...(filter.includeIds === undefined ? {} : { includeIds: filter.includeIds }),
        ...(filter.excludeIds === undefined ? {} : { excludeIds: filter.excludeIds }),
        ...(filter.randomSeed === undefined ? {} : { randomSeed: filter.randomSeed })
      });
    }

    // source === "all"
    const userPuzzles = selectUserGamePuzzlesFromStore(this, filter);
    if (filter.timeClass !== undefined || filter.gameId !== undefined) {
      return userPuzzles;
    }
    const packSelected = this.selectPuzzles({ ...filter, source: "pack" });
    return selectUniquePuzzles({
      puzzles: [...userPuzzles, ...packSelected],
      mode: filter.mode,
      limit: filter.limit,
      allPuzzlesArrowDuelEligible: filter.mode === "arrow_duel",
      ...(filter.minRating === undefined ? {} : { minRating: filter.minRating }),
      ...(filter.maxRating === undefined ? {} : { maxRating: filter.maxRating }),
      ...(filter.themes === undefined ? {} : { themes: filter.themes }),
      ...(filter.includeIds === undefined ? {} : { includeIds: filter.includeIds }),
      ...(filter.excludeIds === undefined ? {} : { excludeIds: filter.excludeIds }),
      ...(filter.randomSeed === undefined ? {} : { randomSeed: filter.randomSeed })
    });
  }

  countSurvivalPuzzles(
    input: Pick<SurvivalPuzzleBatchInput, "challengeType" | "level">
  ): number {
    return eligibleSurvivalPuzzles(this.survivalPuzzleRows(input), input).length;
  }

  selectSurvivalPuzzleBatch(input: SurvivalPuzzleBatchInput): SurvivalPuzzleBatch {
    return selectSurvivalPuzzleBatchFromPuzzles(this.survivalPuzzleRows(input), input);
  }

  private survivalPuzzleRows(
    input: Pick<SurvivalPuzzleBatchInput, "challengeType" | "level">
  ): Puzzle[] {
    const ratingExpr =
      input.challengeType === "arrow_duel"
        ? "COALESCE(arrow_duel_rating, rating)"
        : "rating";
    return (this.db.prepare(
      `SELECT * FROM puzzles WHERE source != 'user_game' AND ${ratingExpr} >= ? AND ${ratingExpr} <= ? ORDER BY id ASC`
    ).all(input.level.minRating, input.level.maxRating) as PuzzleRow[]).map(puzzleFromRow);
  }

  selectPuzzlesForRatingBands(
    input: RatingBandPuzzleSelectionInput
  ): RatingBandPuzzleSelection[] {
    const source = input.filter.source ?? "pack";
    if (source === "user_game") {
      return selectUniquePuzzlesForRatingBands(
        this.listUserPuzzles({ includeArchived: false }).map(storedUserPuzzleToPuzzle),
        input
      );
    }
    const widestHalfWidth = Math.max(...input.halfWidths, 0);
    const ratingExpr =
      input.filter.mode === "arrow_duel"
        ? "COALESCE(arrow_duel_rating, rating)"
        : "rating";
    const rows = this.db
      .prepare(
        `SELECT *
         FROM puzzles
         WHERE source != 'user_game'
           AND ${ratingExpr} >= ? AND ${ratingExpr} <= ?
         ORDER BY ABS(${ratingExpr} - ?) ASC, id ASC`
      )
      .all(
        Math.max(0, input.ratingAnchor - widestHalfWidth),
        input.ratingAnchor + widestHalfWidth,
        input.ratingAnchor
      ) as PuzzleRow[];
    const pool =
      source === "all"
        ? [
            ...rows.map(puzzleFromRow),
            ...this.listUserPuzzles({ includeArchived: false }).map(storedUserPuzzleToPuzzle)
          ]
        : rows.map(puzzleFromRow);
    return selectUniquePuzzlesForRatingBands(pool, input);
  }

  getRating(key: string): RatingRecord {
    const row = this.db
      .prepare("SELECT * FROM ratings WHERE key = ? ORDER BY generation DESC LIMIT 1")
      .get(key) as RatingRow | undefined;
    if (!row) {
      const created = createDefaultRating(key);
      this.saveRating(created);
      return created;
    }
    return ratingFromRow(row);
  }

  listRatings(): RatingRecord[] {
    const rows = this.db
      .prepare(
        `SELECT r.*
         FROM ratings r
         JOIN (
           SELECT key, MAX(generation) AS generation
           FROM ratings
           GROUP BY key
         ) latest ON latest.key = r.key AND latest.generation = r.generation
         ORDER BY r.key ASC`
      )
      .all() as RatingRow[];
    return rows.map((row) => ratingFromRow(row));
  }

  listPlayedRatings(): RatingRecord[] {
    const rows = this.db
      .prepare(
        `SELECT r.*
         FROM ratings r
         JOIN (
           SELECT key, MAX(generation) AS generation
           FROM ratings
           GROUP BY key
         ) latest ON latest.key = r.key AND latest.generation = r.generation
         JOIN (
           SELECT key
           FROM ratings
           GROUP BY key
           HAVING SUM(games) > 0
         ) played ON played.key = r.key
         ORDER BY r.key ASC`
      )
      .all() as RatingRow[];
    return rows.map((row) => ratingFromRow(row));
  }

  private listAllRatingGenerations(): RatingRecord[] {
    return (this.db.prepare(
      "SELECT * FROM ratings ORDER BY key ASC, generation ASC"
    ).all() as RatingRow[]).map(ratingFromRow);
  }

  private getRatingGeneration(key: string, generation: number): RatingRecord | undefined {
    const row = this.db.prepare(
      "SELECT * FROM ratings WHERE key = ? AND generation = ?"
    ).get(key, generation) as RatingRow | undefined;
    return row ? ratingFromRow(row) : undefined;
  }

  saveRating(record: RatingRecord): void {
    const normalized = normalizeRatingRecord(record);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO ratings (key, generation, rating, games, rating_deviation, volatility)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        normalized.key,
        normalized.generation,
        normalized.rating,
        normalized.games,
        normalized.ratingDeviation ?? null,
        normalized.volatility ?? null
      );
    if (isUserGameRatingKey(normalized.key)) {
      this.stageGamesV1LocalMutation([
        { kind: "ug_rating", entityKey: ratingEntityKey(normalized.key, normalized.generation) }
      ]);
    }
  }

  resetRating(key: string): RatingRecord {
    const next = resetRatingRecord(this.getRating(key));
    this.saveRating(next);
    return next;
  }

  saveCustomSprintConfig(config: CustomSprintConfigRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO custom_sprint_configs (
          id,
          mode,
          rating_key,
          duration_seconds,
          per_puzzle_seconds,
          target_correct,
          max_mistakes,
          theme,
          last_started_at,
          play_count
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        config.id,
        config.mode,
        config.ratingKey,
        config.durationSeconds,
        config.perPuzzleSeconds,
        config.targetCorrect,
        config.maxMistakes,
        encodeStoredThemeSelection(config),
        config.lastStartedAt,
        config.playCount
      );
  }

  listCustomSprintConfigs(): CustomSprintConfigRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM custom_sprint_configs ORDER BY last_started_at DESC, id ASC")
      .all() as CustomSprintConfigRow[];
    return rows.map(customSprintConfigFromRow);
  }

  savePracticeRun(run: PracticeRunRecord): void {
    const puzzleTiming = normalizedRunPuzzleTiming(run);
    const opponentReply = normalizedRunOpponentReply(run);
    this.db.prepare(
      `INSERT INTO practice_runs (
        id, kind, name, mode, rating_key, duration_seconds, per_puzzle_seconds,
        slow_after_seconds, timeout_after_seconds, target_correct, max_mistakes,
        opponent_reply_enabled, opponent_reply_seconds, themes_json, home_order,
        archived, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        kind = excluded.kind,
        name = excluded.name,
        mode = excluded.mode,
        rating_key = excluded.rating_key,
        duration_seconds = excluded.duration_seconds,
        per_puzzle_seconds = excluded.per_puzzle_seconds,
        slow_after_seconds = excluded.slow_after_seconds,
        timeout_after_seconds = excluded.timeout_after_seconds,
        target_correct = excluded.target_correct,
        max_mistakes = excluded.max_mistakes,
        opponent_reply_enabled = excluded.opponent_reply_enabled,
        opponent_reply_seconds = excluded.opponent_reply_seconds,
        themes_json = excluded.themes_json,
        home_order = excluded.home_order,
        archived = excluded.archived,
        updated_at = excluded.updated_at`
    ).run(
      run.id,
      run.kind,
      run.name,
      run.mode,
      run.ratingKey,
      run.durationSeconds,
      run.perPuzzleSeconds,
      puzzleTiming.slowAfterSeconds,
      puzzleTiming.timeoutAfterSeconds,
      run.targetCorrect,
      run.maxMistakes,
      boolToInt(opponentReply.enabled),
      opponentReply.seconds,
      run.themes === undefined ? null : JSON.stringify(run.themes),
      run.homeOrder,
      boolToInt(run.archived),
      run.updatedAt
    );
  }

  listPracticeRuns(): PracticeRunRecord[] {
    const rows = this.db.prepare(
      "SELECT * FROM practice_runs ORDER BY archived ASC, home_order ASC, id ASC"
    ).all() as PracticeRunRow[];
    return rows.map(practiceRunFromRow);
  }

  getSettings(): PracticeSettings {
    const row = this.db.prepare("SELECT * FROM app_settings WHERE id = 'default'").get() as AppSettingsRow | undefined;
    if (!row) {
      const settings = defaultPracticeSettings();
      this.saveSettings(settings);
      return settings;
    }
    return settingsFromRow(row);
  }

  saveSettings(settings: PracticeSettings): void {
    const previousRow = this.db
      .prepare("SELECT * FROM app_settings WHERE id = 'default'")
      .get() as AppSettingsRow | undefined;
    const previousSettings = previousRow ? settingsFromRow(previousRow) : undefined;
    const cloned = clonePracticeSettings(settings);
    this.db
      .prepare(
        `INSERT INTO app_settings (
          id,
          sync_icloud_enabled,
          sync_upload_allowed,
          arrow_duel_opponent_reply_enabled,
          game_review_auto_add_recommended,
          game_review_auto_sync_cooldown_minutes,
          appearance,
          light_board_theme,
          dark_board_theme,
          piece_set,
          language,
          whats_new_seen_version,
          review_reminder_mode,
          review_reminder_fixed_local_time,
          move_feedback_sound_enabled,
          move_feedback_haptics_enabled,
          premove_mode,
          sprint_rules_guide_seen,
          sprint_active_session_guide_seen,
          sprint_arrow_duel_guide_seen,
          sprint_focused_run_guide_seen,
          sprint_arrow_duel_reply_cue_stage,
          onboarding_welcome_seen,
          onboarding_games_guide_seen,
          onboarding_game_review_guide_seen
        ) VALUES ('default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          sync_icloud_enabled = excluded.sync_icloud_enabled,
          sync_upload_allowed = excluded.sync_upload_allowed,
          arrow_duel_opponent_reply_enabled = excluded.arrow_duel_opponent_reply_enabled,
          game_review_auto_add_recommended = excluded.game_review_auto_add_recommended,
          game_review_auto_sync_cooldown_minutes = excluded.game_review_auto_sync_cooldown_minutes,
          appearance = excluded.appearance,
          light_board_theme = excluded.light_board_theme,
          dark_board_theme = excluded.dark_board_theme,
          piece_set = excluded.piece_set,
          language = excluded.language,
          whats_new_seen_version = excluded.whats_new_seen_version,
          review_reminder_mode = excluded.review_reminder_mode,
          review_reminder_fixed_local_time = excluded.review_reminder_fixed_local_time,
          move_feedback_sound_enabled = excluded.move_feedback_sound_enabled,
          move_feedback_haptics_enabled = excluded.move_feedback_haptics_enabled,
          premove_mode = excluded.premove_mode,
          sprint_rules_guide_seen = excluded.sprint_rules_guide_seen,
          sprint_active_session_guide_seen = excluded.sprint_active_session_guide_seen,
          sprint_arrow_duel_guide_seen = excluded.sprint_arrow_duel_guide_seen,
          sprint_focused_run_guide_seen = excluded.sprint_focused_run_guide_seen,
          sprint_arrow_duel_reply_cue_stage = excluded.sprint_arrow_duel_reply_cue_stage,
          onboarding_welcome_seen = excluded.onboarding_welcome_seen,
          onboarding_games_guide_seen = excluded.onboarding_games_guide_seen,
          onboarding_game_review_guide_seen = excluded.onboarding_game_review_guide_seen`
      )
      .run(
        boolToInt(cloned.sync.iCloudEnabled),
        0,
        boolToInt(cloned.arrowDuel.opponentReplyEnabled),
        boolToInt(cloned.gameReview?.autoAddRecommendedToReview ?? false),
        normalizeGameReviewAutoSyncCooldownMinutes(
          cloned.gameReview?.autoSyncCooldownMinutes ?? DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES
        ),
        cloned.appearance,
        cloned.lightBoardTheme,
        cloned.darkBoardTheme,
        cloned.pieceSet,
        cloned.language ?? "system",
        cloned.whatsNewSeenVersion ?? null,
        cloned.notifications.reviewReminder.mode,
        cloned.notifications.reviewReminder.mode === "fixed"
          ? cloned.notifications.reviewReminder.fixedLocalTime
          : null,
        boolToInt(cloned.moveFeedback.soundEnabled),
        boolToInt(cloned.moveFeedback.hapticsEnabled),
        normalizePremoveMode(cloned.premoveMode ?? DEFAULT_PREMOVE_MODE),
        boolToInt(cloned.sprintGuides.rulesSeen),
        boolToInt(cloned.sprintGuides.activeSessionSeen),
        boolToInt(cloned.sprintGuides.arrowDuelSeen),
        boolToInt(cloned.sprintGuides.focusedRunSeen ?? false),
        cloned.sprintGuides.arrowDuelReplyCueStage ?? 0,
        boolToInt(cloned.onboarding?.welcomeSeen ?? false),
        boolToInt(cloned.onboarding?.gamesGuideSeen ?? false),
        boolToInt(cloned.onboarding?.gameReviewGuideSeen ?? false)
      );
    if (!this.gamesV1OutboxSuppressed && previousSettings !== undefined) {
      const maiaSetup = this.getMaiaSetupPreferences();
      const prevSynced = extractGamesV1Preferences(previousSettings, maiaSetup);
      const nextSynced = extractGamesV1Preferences(cloned, maiaSetup);
      if (!sameGamesV1SyncedPreferences(prevSynced, nextSynced)) {
        this.stageGamesV1LocalMutation([{ kind: "games_preferences", entityKey: "default" }]);
      }
    }
  }

  getReviewReminderPreference(): ReviewReminderPreference {
    return this.getSettings().notifications.reviewReminder;
  }

  saveReviewReminderPreference(preference: ReviewReminderPreference): ReviewReminderPreference {
    const settings = this.getSettings();
    this.saveSettings({
      ...settings,
      notifications: {
        ...settings.notifications,
        reviewReminder: preference
      }
    });
    return this.getReviewReminderPreference();
  }

  getReviewReminderSettings(): ReviewReminderSettings {
    return reviewReminderPreferenceToSettings(this.getReviewReminderPreference());
  }

  getAppReviewRequestAttempt(): AppReviewRequestAttempt | undefined {
    const row = this.db
      .prepare(
        `SELECT app_version, attempted_at
         FROM app_review_request_state
         WHERE singleton_id = 1`
      )
      .get() as AppReviewRequestStateRow | undefined;
    return row
      ? {
          appVersion: row.app_version,
          attemptedAt: row.attempted_at
        }
      : undefined;
  }

  saveAppReviewRequestAttempt(
    attempt: AppReviewRequestAttempt
  ): AppReviewRequestAttempt {
    this.db
      .prepare(
        `INSERT INTO app_review_request_state (
          singleton_id,
          app_version,
          attempted_at
        ) VALUES (1, ?, ?)
        ON CONFLICT(singleton_id) DO UPDATE SET
          app_version = excluded.app_version,
          attempted_at = excluded.attempted_at`
      )
      .run(attempt.appVersion, attempt.attemptedAt);
    return { ...attempt };
  }

  createSprintSession(state: SprintState): void {
    this.db
      .prepare(
        `INSERT INTO sprint_sessions (
          id,
          mode,
          rating_key,
          rating_generation,
          run_id,
          run_kind,
          run_name,
          config_json,
          resume_json,
          started_at,
          deadline_at,
          status,
          correct_count,
          mistake_count,
          rating_before
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        state.id,
        state.config.mode,
        state.config.ratingKey,
        state.ratingGeneration ?? this.getRating(state.config.ratingKey).generation,
        state.run?.id ?? null,
        state.run?.kind ?? null,
        state.run?.name ?? null,
        sprintSessionConfigJson(state.config, {
          ...(state.ratingGamesBefore === undefined ? {} : { ratingGamesBefore: state.ratingGamesBefore }),
          ...(state.ratingDeviationBefore === undefined ? {} : { ratingDeviationBefore: state.ratingDeviationBefore }),
          ...(state.volatilityBefore === undefined ? {} : { volatilityBefore: state.volatilityBefore })
        }),
        resumableSprintJson(state),
        state.startedAt,
        state.deadlineAt,
        state.status,
        state.correctCount,
        state.mistakeCount,
        state.ratingBefore
      );
  }

  updateSprintSession(state: SprintState): void {
    const previous = this.getSprintSessions([state.id])[0];
    const previouslyEligible =
      isTacticalProfileEvidenceSession(previous) &&
      this.countAttempts({ source: "sprint", sessionId: state.id }) > 0;
    this.db
      .prepare(
        `UPDATE sprint_sessions
         SET status = ?,
             rating_generation = COALESCE(?, rating_generation),
             completed_at = ?,
             end_reason = ?,
             correct_count = ?,
             mistake_count = ?,
             rating_after = ?,
             resume_json = ?
         WHERE id = ?`
      )
      .run(
        state.status,
        state.ratingGeneration ?? null,
        state.completedAt ?? null,
        state.endReason ?? null,
        state.correctCount,
        state.mistakeCount,
        state.ratingAfter ?? null,
        resumableSprintJson(state),
        state.id
      );
    const isNowEligible =
      isTacticalProfileEvidenceSession(state) &&
      this.countAttempts({ source: "sprint", sessionId: state.id }) > 0;
    if (!previouslyEligible && isNowEligible) {
      this.bumpTacticalProfileSourceRevision();
    }
  }

  getResumableSurvivalSprint(id: string): SprintState | undefined {
    const row = this.db.prepare(
      `SELECT id, resume_json AS resumeJson
       FROM sprint_sessions
       WHERE id = ?
         AND status IN ('active', 'paused')
         AND resume_json IS NOT NULL`
    ).get(id) as SprintResumeRow | undefined;
    if (!row) {
      return undefined;
    }
    const state = sprintStateFromResumeJson(row.resumeJson, row.id);
    return state.config.survival !== undefined && state.survival !== undefined
      ? state
      : undefined;
  }

  listResumableSurvivalSprints(): SprintState[] {
    const rows = this.db.prepare(
      `SELECT id, resume_json AS resumeJson
       FROM sprint_sessions
       WHERE status IN ('active', 'paused')
         AND resume_json IS NOT NULL`
    ).all() as SprintResumeRow[];
    return rows
      .map((row) => sprintStateFromResumeJson(row.resumeJson, row.id))
      .filter((state) => state.config.survival !== undefined && state.survival !== undefined)
      .sort((left, right) => (
        (right.survival?.lastTouchedAt ?? right.startedAt).localeCompare(
          left.survival?.lastTouchedAt ?? left.startedAt
        ) || right.id.localeCompare(left.id)
      ));
  }

  listResumableFocusedSprints(): SprintState[] {
    const rows = this.db.prepare(
      `SELECT id, resume_json AS resumeJson
       FROM sprint_sessions
       WHERE status IN ('active', 'paused')
         AND resume_json IS NOT NULL`
    ).all() as SprintResumeRow[];
    return rows
      .map((row) => sprintStateFromResumeJson(row.resumeJson, row.id))
      .filter((state) => state.config.tacticalFocus !== undefined)
      .sort(compareResumableFocusedSprints);
  }

  listSurvivalBests(): SurvivalBestRecord[] {
    return (this.db.prepare(
      `SELECT challenge_type, min_rating, max_rating, rule_version,
              score, session_id, reached_at
       FROM survival_bests
       ORDER BY challenge_type ASC, min_rating ASC, rule_version ASC`
    ).all() as SurvivalBestRow[]).map((row) => ({
      challengeType: row.challenge_type,
      minRating: row.min_rating,
      maxRating: row.max_rating,
      ruleVersion: row.rule_version,
      score: row.score,
      sessionId: row.session_id,
      reachedAt: row.reached_at
    }));
  }

  saveSurvivalBest(record: SurvivalBestRecord): void {
    this.db.prepare(
      `INSERT INTO survival_bests (
         challenge_type, min_rating, max_rating, rule_version,
         score, session_id, reached_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(challenge_type, min_rating, max_rating, rule_version)
       DO UPDATE SET
         score = excluded.score,
         session_id = excluded.session_id,
         reached_at = excluded.reached_at
       WHERE excluded.score > survival_bests.score`
    ).run(
      record.challengeType,
      record.minRating,
      record.maxRating,
      record.ruleVersion,
      record.score,
      record.sessionId,
      record.reachedAt
    );
  }

  getSurvivalPreferences(): SurvivalPreferences {
    const row = this.db.prepare(
      `SELECT puzzle_rating_source_run_id, arrow_duel_rating_source_run_id, guide_seen
       FROM survival_preferences
       WHERE singleton_id = 1`
    ).get() as SurvivalPreferencesRow | undefined;
    return row
      ? {
          ...(row.puzzle_rating_source_run_id === null
            ? {}
            : { puzzleRatingSourceRunId: row.puzzle_rating_source_run_id }),
          ...(row.arrow_duel_rating_source_run_id === null
            ? {}
            : { arrowDuelRatingSourceRunId: row.arrow_duel_rating_source_run_id }),
          guideSeen: intToBool(row.guide_seen)
        }
      : { guideSeen: false };
  }

  saveSurvivalPreferences(preferences: SurvivalPreferences): void {
    this.db.prepare(
      `INSERT INTO survival_preferences (
         singleton_id, puzzle_rating_source_run_id,
         arrow_duel_rating_source_run_id, guide_seen
       ) VALUES (1, ?, ?, ?)
       ON CONFLICT(singleton_id) DO UPDATE SET
         puzzle_rating_source_run_id = excluded.puzzle_rating_source_run_id,
         arrow_duel_rating_source_run_id = excluded.arrow_duel_rating_source_run_id,
         guide_seen = excluded.guide_seen`
    ).run(
      preferences.puzzleRatingSourceRunId ?? null,
      preferences.arrowDuelRatingSourceRunId ?? null,
      boolToInt(preferences.guideSeen)
    );
  }

  recordAttempt(attempt: AttemptEvent): void {
    const storedAttempt = cloneAttemptHistoryRow(attempt);
    if (storedAttempt.source === "scheduled_review") {
      this.ensureSyntheticReviewSession(storedAttempt);
    }
    this.db
      .prepare(
        `INSERT INTO attempts (
          id,
          source,
          session_id,
          puzzle_id,
          mode,
          rating_key,
          result,
          submitted_move,
          expected_move,
          started_at,
          completed_at,
          elapsed_ms,
          timing_status,
          rating_before,
          rating_after,
          arrow_duel_candidate_order_json,
          unclear,
          unclear_updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        storedAttempt.id,
        storedAttempt.source,
        storedAttempt.sessionId,
        storedAttempt.puzzleId,
        storedAttempt.mode,
        storedAttempt.ratingKey,
        storedAttempt.result,
        storedAttempt.submittedMove ?? null,
        storedAttempt.expectedMove,
        storedAttempt.startedAt,
        storedAttempt.completedAt,
        storedAttempt.elapsedMs ?? null,
        storedAttempt.timingStatus ?? null,
        storedAttempt.ratingBefore,
        storedAttempt.ratingAfter ?? null,
        storedAttempt.arrowDuelCandidateOrder ? JSON.stringify(storedAttempt.arrowDuelCandidateOrder) : null,
        storedAttempt.unclear ? 1 : 0,
        storedAttempt.unclearUpdatedAt ?? null
      );
    if (
      storedAttempt.source === "sprint" &&
      isTacticalProfileEvidenceSession(
        this.getSprintSessions([storedAttempt.sessionId])[0]
      )
    ) {
      this.bumpTacticalProfileSourceRevision();
    }
    if (isUserGamePuzzleId(storedAttempt.puzzleId)) {
      this.stageGamesV1LocalMutation(
        [{ kind: "ug_attempt", entityKey: storedAttempt.id }],
        storedAttempt.completedAt
      );
    }
  }

  setAttemptUnclear(attemptId: string, unclear: boolean, updatedAt: string): AttemptHistoryRow {
    const attempt = this.attemptById(attemptId);
    if (!attempt) {
      throw new Error(`Attempt ${attemptId} was not found`);
    }
    const next = updateAttemptUnclearState(attempt, unclear, updatedAt);
    if (next === attempt) {
      return attempt;
    }
    this.db
      .prepare("UPDATE attempts SET unclear = ?, unclear_updated_at = ? WHERE id = ?")
      .run(next.unclear ? 1 : 0, next.unclearUpdatedAt ?? null, attemptId);
    if (isUserGamePuzzleId(next.puzzleId)) {
      this.stageGamesV1LocalMutation([{ kind: "ug_attempt", entityKey: attemptId }], updatedAt);
    }
    return cloneAttemptHistoryRow(next);
  }

  getAttempt(attemptId: string): AttemptHistoryRow | undefined {
    return this.attemptById(attemptId);
  }

  countAttempts(filter: HistoryFilter = {}): number {
    const clauses: string[] = [];
    const params: SyncSqliteValue[] = [];
    if (filter.source !== undefined) {
      clauses.push("source = ?");
      params.push(filter.source);
    }
    if (filter.result !== undefined) {
      clauses.push("result = ?");
      params.push(filter.result);
    }
    if (filter.mode !== undefined) {
      clauses.push("mode = ?");
      params.push(filter.mode);
    }
    if (filter.ratingKey !== undefined) {
      clauses.push("rating_key = ?");
      params.push(filter.ratingKey);
    }
    if (filter.since !== undefined) {
      clauses.push("completed_at >= ?");
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      clauses.push("completed_at < ?");
      params.push(filter.until);
    }
    if (filter.puzzleId !== undefined) {
      clauses.push("puzzle_id = ?");
      params.push(filter.puzzleId);
    }
    if (filter.sessionId !== undefined) {
      clauses.push("session_id = ?");
      params.push(filter.sessionId);
    }
    const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
    return (
      this.db.prepare(`SELECT COUNT(*) AS count FROM attempts ${where}`).get(...params) as { count: number }
    ).count;
  }

  listAttempts(filter: HistoryFilter = {}): AttemptHistoryRow[] {
    const clauses: string[] = [];
    const params: SyncSqliteValue[] = [];
    if (filter.source !== undefined) {
      clauses.push("a.source = ?");
      params.push(filter.source);
    }
    if (filter.result !== undefined) {
      clauses.push("a.result = ?");
      params.push(filter.result);
    }
    if (filter.mode !== undefined) {
      clauses.push("a.mode = ?");
      params.push(filter.mode);
    }
    if (filter.ratingKey !== undefined) {
      clauses.push("a.rating_key = ?");
      params.push(filter.ratingKey);
    }
    if (filter.since !== undefined) {
      clauses.push("a.completed_at >= ?");
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      clauses.push("a.completed_at < ?");
      params.push(filter.until);
    }
    if (filter.puzzleId !== undefined) {
      clauses.push("a.puzzle_id = ?");
      params.push(filter.puzzleId);
    }
    if (filter.sessionId !== undefined) {
      clauses.push("a.session_id = ?");
      params.push(filter.sessionId);
    }
    const where = clauses.length === 0 ? "" : `WHERE ${clauses.join(" AND ")}`;
    const rows = this.db
      .prepare(
        `SELECT
          a.id,
          a.source,
          a.session_id AS sessionId,
          a.puzzle_id AS puzzleId,
          a.mode,
          a.rating_key AS ratingKey,
          a.result,
          a.submitted_move AS submittedMove,
          a.expected_move AS expectedMove,
          a.started_at AS startedAt,
          a.completed_at AS completedAt,
          a.elapsed_ms AS elapsedMs,
          a.timing_status AS timingStatus,
          a.rating_before AS ratingBefore,
          a.rating_after AS ratingAfter,
          a.arrow_duel_candidate_order_json AS arrowDuelCandidateOrderJson,
          a.unclear,
          a.unclear_updated_at AS unclearUpdatedAt,
          s.run_id AS runId,
          s.run_name AS runName
         FROM attempts a
         JOIN sprint_sessions s ON s.id = a.session_id
         ${where}
         ORDER BY a.completed_at DESC, a.id DESC`
      )
      .all(...params) as AttemptHistoryDbRow[];

    return rows.map(attemptHistoryRowFromDbRow);
  }

  getPracticeProgressSummary(nowMs: number, ratingKey: string): PracticeProgressSummary {
    const until = new Date(nowMs).toISOString();
    const since = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
    const attemptSummary = this.db
      .prepare(
        `SELECT
          SUM(CASE WHEN result = 'correct' THEN 1 ELSE 0 END) AS correct_count,
          SUM(CASE WHEN result IN (?, ?) THEN 1 ELSE 0 END) AS wrong_count
         FROM attempts
         WHERE rating_key = ? AND completed_at >= ? AND completed_at <= ?`
      )
      .get(...ATTEMPT_MISTAKE_OUTCOMES, ratingKey, since, until) as {
        correct_count: number | null;
        wrong_count: number | null;
      };
    const sessionSummary = this.db
      .prepare(
        `SELECT
          COUNT(*) AS rated_sprint_count,
          SUM(rating_after - rating_before) AS rating_delta
         FROM sprint_sessions
         WHERE rating_key = ?
           AND completed_at >= ?
           AND completed_at <= ?
           AND rating_after IS NOT NULL`
      )
      .get(ratingKey, since, until) as { rated_sprint_count: number; rating_delta: number | null };
    const correctThisWeek = attemptSummary.correct_count ?? 0;
    const wrongThisWeek = attemptSummary.wrong_count ?? 0;
    return {
      correctThisWeek,
      accuracyThisWeek: correctThisWeek + wrongThisWeek === 0
        ? null
        : Math.round((correctThisWeek / (correctThisWeek + wrongThisWeek)) * 100),
      ratingDeltaThisWeek: sessionSummary.rated_sprint_count === 0
        ? null
        : sessionSummary.rating_delta ?? 0,
      wrongThisWeek,
      netThisWeek: correctThisWeek - wrongThisWeek
    };
  }

  listPracticeRatingActivity(): PracticeRatingActivity[] {
    return this.db
      .prepare(
        `SELECT rating_key AS ratingKey, MAX(played_at) AS lastPlayedAt
         FROM (
           SELECT COALESCE(a.rating_key, s.rating_key) AS rating_key, a.completed_at AS played_at
           FROM attempts a
           LEFT JOIN sprint_sessions s ON s.id = a.session_id
           UNION ALL
           SELECT rating_key, COALESCE(completed_at, started_at) AS played_at
           FROM sprint_sessions
           UNION ALL
           SELECT key AS rating_key, '' AS played_at
           FROM ratings
           GROUP BY key
           HAVING SUM(games) > 0
         )
         WHERE rating_key IS NOT NULL
         GROUP BY rating_key
         ORDER BY lastPlayedAt DESC, ratingKey ASC`
      )
      .all() as PracticeRatingActivity[];
  }

  hasPlayedRatingKey(ratingKey: string): boolean {
    const row = this.db
      .prepare(
        `SELECT (
           EXISTS(
             SELECT 1
             FROM attempts a
             JOIN sprint_sessions s ON s.id = a.session_id
             WHERE a.source = 'sprint'
               AND (a.rating_key = ? OR (a.rating_key IS NULL AND s.rating_key = ?))
             LIMIT 1
           )
           OR EXISTS(
             SELECT 1
             FROM sprint_sessions
             WHERE rating_key = ? AND rating_after IS NOT NULL
             LIMIT 1
           )
         ) AS played`
      )
      .get(ratingKey, ratingKey, ratingKey) as { played: number };
    return row.played === 1;
  }

  private attemptById(attemptId: string): AttemptHistoryRow | undefined {
    const row = this.db
      .prepare(
        `SELECT
          a.id,
          a.source,
          a.session_id AS sessionId,
          a.puzzle_id AS puzzleId,
          a.mode,
          a.rating_key AS ratingKey,
          a.result,
          a.submitted_move AS submittedMove,
          a.expected_move AS expectedMove,
          a.started_at AS startedAt,
          a.completed_at AS completedAt,
          a.elapsed_ms AS elapsedMs,
          a.timing_status AS timingStatus,
          a.rating_before AS ratingBefore,
          a.rating_after AS ratingAfter,
          a.arrow_duel_candidate_order_json AS arrowDuelCandidateOrderJson,
          a.unclear,
          a.unclear_updated_at AS unclearUpdatedAt,
          s.run_id AS runId,
          s.run_name AS runName
         FROM attempts a
         JOIN sprint_sessions s ON s.id = a.session_id
         WHERE a.id = ?`
      )
      .get(attemptId) as AttemptHistoryDbRow | undefined;
    return row ? attemptHistoryRowFromDbRow(row) : undefined;
  }

  exportLocalData(): LocalDataExport {
    return {
      schemaVersion: 1,
      settings: this.getSettings(),
      ratings: this.listRatings(),
      attempts: this.listAttempts(),
      reviewQueue: this.listReviewQueue().map(exportReviewQueueState),
      reviewRemovals: this.listReviewRemovals(),
      sprintSessions: this.listSprintSessions(),
      practiceRuns: this.listPracticeRuns()
    };
  }

  private exportProgressV2Data(): LocalDataExport {
    return filterOutUserGameProgressV2Data({
      ...this.exportLocalData(),
      ratings: this.listAllRatingGenerations()
    });
  }

  importLocalData(
    data: LocalDataImport,
    observer?: LocalDataImportObserver
  ): LocalDataImportResult {
    const changedProfileSessions: Array<{
      previous: ExportedSprintSession | undefined;
      next: ExportedSprintSession;
    }> = [];
    let eligibleAttemptChanged = false;
    const trackingObserver: LocalDataImportObserver = {
      onSprintSessionChanged: (previous, next) => {
        changedProfileSessions.push({ previous, next });
        observer?.onSprintSessionChanged(previous, next);
      },
      onAttemptChanged: (previous, next) => {
        eligibleAttemptChanged ||= [previous, next].some((candidate) => {
          if (candidate?.source !== "sprint") {
            return false;
          }
          return isTacticalProfileEvidenceSession(
            this.getSprintSessions([candidate.sessionId])[0]
          );
        });
        observer?.onAttemptChanged(previous, next);
      }
    };
    const result: LocalDataImportResult = {
      ratings: 0,
      attempts: 0,
      reviewQueue: 0,
      sprintSessions: 0,
      practiceRuns: 0
    };
    this.transaction(() => {
      this.saveSettings({
        ...this.getSettings(),
        notifications: clonePracticeSettings(data.settings).notifications,
        moveFeedback: clonePracticeSettings(data.settings).moveFeedback
      });
      const currentRuns = this.listPracticeRuns();
      const previousRuns = new Map(currentRuns.map((run) => [run.id, run]));
      const compatibleRuns = compatiblePracticeRunMergeInputs(
        currentRuns,
        data.practiceRuns ?? []
      );
      const mergedRuns = mergePracticeRunCatalogs(
        compatibleRuns.localRuns,
        compatibleRuns.incomingRuns
      );
      const changedRunCount = mergedRuns.filter((run) => !samePracticeRun(previousRuns.get(run.id), run)).length;
      if (changedRunCount > 0) {
        // The catalog owns no incoming foreign keys, so replacing it inside
        // this transaction safely avoids transient NOCASE name collisions
        // when two devices concurrently create the same user-facing name.
        this.db.prepare("DELETE FROM practice_runs").run();
        for (const run of mergedRuns) {
          this.savePracticeRun(run);
        }
        result.practiceRuns = changedRunCount;
      }
      for (const rating of data.ratings) {
        const previous = this.getRatingGeneration(rating.key, rating.generation);
        const next = previous === undefined ? rating : preferredRating(previous, rating);
        if (previous === undefined || !sameRating(previous, next)) {
          this.saveRating(next);
          result.ratings += 1;
        }
      }
      for (const session of data.sprintSessions) {
        if (this.importSprintSession(session, trackingObserver)) {
          result.sprintSessions += 1;
        }
      }
      for (const attempt of data.attempts) {
        if (this.importAttempt(attempt, trackingObserver)) {
          result.attempts += 1;
        }
      }
      const importedReviewChanges: ReviewScheduleChange[] = [
        ...data.reviewQueue.map((review): ReviewScheduleChange => ({
          kind: "scheduled",
          review: normalizeImportedReviewQueueState(review)
        })),
        ...(data.reviewRemovals ?? []).map((removal): ReviewScheduleChange => ({ kind: "removed", removal }))
      ];
      for (const change of importedReviewChanges) {
        if (!this.getPuzzle(reviewContextForChange(change).puzzleId)) {
          continue;
        }
        if (this.applyReviewScheduleChange(change)) {
          result.reviewQueue += 1;
        }
      }
      const eligibleSessionChanged = changedProfileSessions.some(
        ({ previous, next }) =>
          (
            isTacticalProfileEvidenceSession(previous) ||
            isTacticalProfileEvidenceSession(next)
          ) &&
          this.countAttempts({ source: "sprint", sessionId: next.id }) > 0
      );
      if (eligibleSessionChanged || eligibleAttemptChanged) {
        this.bumpTacticalProfileSourceRevision();
      }
    });
    return result;
  }

  clearSyncedHistory(now: string): ClearSyncedHistoryResult {
    return this.transaction(() => this.clearSyncedHistoryInTransaction(now));
  }

  private clearSyncedHistoryInTransaction(now: string): ClearSyncedHistoryResult {
    const hadTacticalProfileEvidence = this
      .listSprintSessions()
      .some(
        (session) =>
          isTacticalProfileEvidenceSession(session) &&
          this.countAttempts({
            source: "sprint",
            sessionId: session.id
          }) > 0
      );
    const result: ClearSyncedHistoryResult = {
      attempts: countRows(this.db, "attempts"),
      reviewEvents: countRows(this.db, "review_events"),
      reviewQueue: countRows(this.db, "review_queue"),
      sprintSessions: countRows(this.db, "sprint_sessions", "status NOT IN ('active', 'paused')")
    };
    const attemptIds = (
      this.db
        .prepare("SELECT id FROM attempts WHERE substr(puzzle_id, 1, 3) != 'ug_' ORDER BY id")
        .all() as Array<{ id: string }>
    ).map((row) => row.id);
    const terminalSessionIds = (
      this.db
        .prepare(
          `SELECT id
           FROM sprint_sessions
           WHERE status NOT IN ('active', 'paused')
             AND substr(id, 1, 3) != 'ug_'
             AND substr(id, 1, 18) != 'review-session:ug_'
             AND substr(rating_key, 1, 3) != 'ug_'
           ORDER BY id`
        )
        .all() as Array<{ id: string }>
    ).map((row) => row.id);
    const tombstone = this.db.prepare(
      `INSERT INTO progress_v2_tombstones (kind, entity_key, deleted_at)
       VALUES (?, ?, ?)
       ON CONFLICT(kind, entity_key) DO UPDATE SET deleted_at = excluded.deleted_at`
    );
    for (const id of attemptIds) {
      tombstone.run("attempt", id, now);
    }
    for (const id of terminalSessionIds) {
      tombstone.run("sprint_session", id, now);
    }
    this.stageProgressV2Outbox([
      ...attemptIds.map((entityKey) => ({ kind: "attempt" as const, entityKey })),
      ...terminalSessionIds.map((entityKey) => ({ kind: "sprint_session" as const, entityKey }))
    ], now);
    for (const review of this.listReviewQueue()) {
      this.saveReviewRemoval({
        puzzleId: review.puzzleId,
        mode: review.mode,
        ratingKey: review.ratingKey,
        removedAt: now
      });
    }
    this.db.prepare("DELETE FROM attempts").run();
    this.db.prepare("DELETE FROM review_events").run();
    this.db.prepare("DELETE FROM review_queue").run();
    this.db.prepare("DELETE FROM sprint_sessions WHERE status NOT IN ('active', 'paused')").run();
    if (hadTacticalProfileEvidence) {
      this.bumpTacticalProfileSourceRevision();
    }
    return result;
  }

  getSessionMistakeReview(sessionId: string): SessionMistakeReviewItem[] {
    const attempts = this.listAttempts({ sessionId }).map(attemptEventFromHistoryRow);
    const puzzles = attempts
      .map((attempt) => this.getPuzzle(attempt.puzzleId))
      .filter((puzzle): puzzle is Puzzle => Boolean(puzzle));
    return buildSessionMistakeReview({ sessionId, attempts, puzzles });
  }

  scheduleMistakeReview(context: ReviewContext, now: string): ReviewQueueState {
    const previous = this.getReviewQueueState(context);
    const next = scheduleMistakeForContext(context, now, previous);
    this.commitScheduledReview(next);
    return next;
  }

  enrollReview(
    context: ReviewContext,
    now: string,
    initiatingAttemptId?: string,
    timeZone?: string
  ): ReviewQueueState {
    const previous = this.getReviewQueueState(context);
    const next = enrollReviewContext(context, now, previous, timeZone);
    let initiatingAttempt: AttemptHistoryRow | undefined;
    if (initiatingAttemptId) {
      initiatingAttempt = this.attemptById(initiatingAttemptId);
      if (!initiatingAttempt) {
        throw new Error(`Attempt ${initiatingAttemptId} was not found`);
      }
      if (!sameReviewContext(initiatingAttempt, context)) {
        throw new Error("The initiating attempt must identify the same Review Context");
      }
      updateAttemptUnclearState(initiatingAttempt, false, now);
    }
    this.commitScheduledReview(next);
    if (initiatingAttempt) {
      this.setAttemptUnclear(initiatingAttempt.id, false, now);
    }
    return next;
  }

  removeReview(context: ReviewContext, now: string): ReviewScheduleRemoval {
    const previousReview = this.getReviewQueueState(context);
    const previousRemoval = this.getReviewRemoval(context);
    if (!previousReview && previousRemoval) {
      return previousRemoval;
    }
    const removal = removeReviewContext(context, now, previousReview ? undefined : previousRemoval);
    if (previousReview) {
      const winner = preferredReviewScheduleChange(
        { kind: "scheduled", review: previousReview },
        { kind: "removed", removal }
      );
      if (winner.kind !== "removed") {
        throw new Error("Review removal must not be older than the active Review Schedule");
      }
    }
    this.saveReviewRemoval(removal);
    this.db
      .prepare("DELETE FROM review_queue WHERE puzzle_id = ? AND mode = ? AND rating_key = ?")
      .run(context.puzzleId, context.mode, context.ratingKey);
    return removal;
  }

  recordReviewResult(context: ReviewContext, result: AttemptResult, now: string): ReviewQueueState {
    const previous = this.getReviewQueueState(context);
    const next = previous
      ? scheduleReview({ previous, result, now })
      : scheduleReview({ context, result, now });
    this.commitScheduledReview(next);
    this.db
      .prepare(
        `INSERT INTO review_events (
          id,
          puzzle_id,
          mode,
          rating_key,
          result,
          reviewed_at,
          next_due_day,
          interval_days
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(this.options.randomId(), context.puzzleId, context.mode, context.ratingKey, result, now, next.dueDay, next.intervalDays);
    return next;
  }

  getReviewQueueState(context: ReviewContext): ReviewQueueState | undefined {
    const row = this.db
      .prepare("SELECT * FROM review_queue WHERE puzzle_id = ? AND mode = ? AND rating_key = ?")
      .get(context.puzzleId, context.mode, context.ratingKey) as ReviewRow | undefined;
    return row ? reviewFromRow(row) : undefined;
  }

  listReviewQueue(): ReviewQueueState[] {
    return this.listAllReviewQueueStates();
  }

  pruneOrphanedReviewQueue(): number {
    const removed = countRows(this.db, "review_queue", "NOT EXISTS (SELECT 1 FROM puzzles WHERE puzzles.id = review_queue.puzzle_id)");
    if (removed > 0) {
      this.db
        .prepare("DELETE FROM review_queue WHERE NOT EXISTS (SELECT 1 FROM puzzles WHERE puzzles.id = review_queue.puzzle_id)")
        .run();
    }
    this.db
      .prepare("DELETE FROM review_schedule_removals WHERE NOT EXISTS (SELECT 1 FROM puzzles WHERE puzzles.id = review_schedule_removals.puzzle_id)")
      .run();
    return removed;
  }

  promoteNextFutureReviewsToDue(now: string): ReviewQueueDuePromotionResult {
    const today = reviewDayFor(now);
    const nextFuture = this.db
      .prepare("SELECT due_day AS dueDay FROM review_queue WHERE due_day > ? ORDER BY due_day ASC, puzzle_id ASC, mode ASC, rating_key ASC LIMIT 1")
      .get(today) as { dueDay: string } | undefined;
    if (!nextFuture) {
      return { promotedCount: 0 };
    }

    const promotedDate = nextFuture.dueDay;
    const promotedRows = this.db
      .prepare("SELECT puzzle_id, mode, rating_key FROM review_queue WHERE due_day = ?")
      .all(promotedDate) as Array<{ puzzle_id: string; mode: SprintMode; rating_key: string }>;
    const promotedCount = promotedRows.length;

    if (promotedCount > 0) {
      this.db
        .prepare("UPDATE review_queue SET due_day = ? WHERE due_day = ?")
        .run(today, promotedDate);
      const ugEntries: GamesV1RecordIdentity[] = promotedRows
        .filter((row) => isUserGamePuzzleId(row.puzzle_id))
        .map((row) => ({
          kind: "ug_review_schedule",
          entityKey: reviewEntityKey(row.puzzle_id, row.mode, row.rating_key)
        }));
      if (ugEntries.length > 0) {
        this.stageGamesV1LocalMutation(ugEntries, now);
      }
    }

    return {
      promotedCount,
      promotedDate,
      dueDay: today
    };
  }

  getDueReviews(now: string): ReviewQueueState[] {
    const today = reviewDayFor(now);
    const rows = this.db
      .prepare("SELECT * FROM review_queue WHERE due_day <= ? ORDER BY due_day ASC, puzzle_id ASC, mode ASC, rating_key ASC")
      .all(today) as ReviewRow[];
    return orderReviewQueue(rows.map(reviewFromRow));
  }

  getDueReviewItems(now: string): ReviewQueueItem[] {
    const today = reviewDayFor(now);
    const rows = this.db
      .prepare(
        `SELECT
          p.*,
          r.puzzle_id AS review_puzzle_id,
          r.mode AS review_mode,
          r.rating_key AS review_rating_key,
          r.due_day AS review_due_day,
          r.interval_days AS review_interval_days,
          r.review_count,
          r.success_streak AS review_success_streak,
          r.lapse_count AS review_lapse_count,
          r.last_result AS review_last_result,
          r.last_reviewed_at AS review_last_reviewed_at,
          r.enrolled_at AS review_enrolled_at
         FROM review_queue r
         JOIN puzzles p ON p.id = r.puzzle_id
         WHERE r.due_day <= ?
         ORDER BY r.due_day ASC, r.puzzle_id ASC, r.mode ASC, r.rating_key ASC`
      )
      .all(today) as DueReviewItemDbRow[];
    return rows.map((row) => ({
      puzzle: isUserGamePuzzleId(row.id)
        ? (this.getPuzzle(row.id) ?? puzzleFromRow(row))
        : puzzleFromRow(row),
      review: reviewFromRow({
        puzzle_id: row.review_puzzle_id,
        mode: row.review_mode,
        rating_key: row.review_rating_key,
        due_day: row.review_due_day,
        interval_days: row.review_interval_days,
        review_count: row.review_count,
        success_streak: row.review_success_streak,
        lapse_count: row.review_lapse_count,
        last_result: row.review_last_result,
        last_reviewed_at: row.review_last_reviewed_at,
        enrolled_at: row.review_enrolled_at
      })
    }));
  }

  getHistoryView(query: HistoryQuery): HistoryView {
    const range = resolveHistoryRange(query.now, query.timeRange);
    const allAttempts = this.selectHistoryAttempts(query.ratingKey, range.since, range.until);
    const reviews = this.listAllReviewQueueStates();
    const { unclear: _unclear, ...queryWithoutUnclear } = query;
    const attemptsIgnoringUnclear = filterHistoryAttemptsForQuery({
      attempts: allAttempts,
      query: queryWithoutUnclear,
      reviews
    });
    const attempts = query.unclear === undefined
      ? attemptsIgnoringUnclear
      : filterHistoryAttemptsForQuery({
          attempts: attemptsIgnoringUnclear,
          query: { unclear: query.unclear },
          reviews
        });
    const unclearCount = filterHistoryAttemptsForQuery({
      attempts: attemptsIgnoringUnclear,
      query: { unclear: true },
      reviews
    }).length;
    return buildHistoryView({
      query,
      ratingKeys: this.listPlayedRatings(),
      attempts,
      unclearCount,
      elo: query.ratingKey ? this.selectHistoryElo(query.ratingKey, range.since, range.until) : [],
      reviews,
      allAttemptsForOptions: allAttempts
    });
  }

  listLinkedAccounts(): LinkedGameAccount[] {
    const rows = this.db
      .prepare(
        `SELECT platform, username, last_synced_at, created_at
         FROM linked_accounts
         ORDER BY platform ASC, lower(username) ASC`
      )
      .all() as LinkedAccountRow[];
    return rows.map(linkedAccountFromRow);
  }

  upsertLinkedAccount(
    account: Omit<LinkedGameAccount, "createdAt"> & { createdAt?: string }
  ): LinkedGameAccount {
    const username = account.username.trim();
    if (!username) {
      throw new Error("Linked account username must not be empty");
    }
    const existing = this.db
      .prepare(
        `SELECT platform, username, last_synced_at, created_at
         FROM linked_accounts
         WHERE platform = ? AND username = ?`
      )
      .get(account.platform, username) as LinkedAccountRow | undefined;
    const createdAt = existing?.created_at ?? account.createdAt ?? new Date().toISOString();
    const lastSyncedAt =
      account.lastSyncedAt === undefined ? existing?.last_synced_at ?? null : account.lastSyncedAt;

    this.db
      .prepare(
        `INSERT INTO linked_accounts (platform, username, last_synced_at, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(platform, username) DO UPDATE SET
           username = excluded.username,
           last_synced_at = excluded.last_synced_at`
      )
      .run(account.platform, username, lastSyncedAt, createdAt);
    this.clearGamesV1Tombstone({
      kind: "linked_account",
      entityKey: linkedAccountEntityKey(account.platform, username)
    });
    this.stageGamesV1LocalMutation([
      { kind: "linked_account", entityKey: linkedAccountEntityKey(account.platform, username) }
    ]);

    return {
      platform: account.platform,
      username,
      ...(lastSyncedAt === null ? {} : { lastSyncedAt }),
      createdAt
    };
  }

  removeLinkedAccount(platform: LinkedGameAccountPlatform, username: string): void {
    const trimmed = username.trim();
    const existing = this.db
      .prepare("SELECT 1 FROM linked_accounts WHERE platform = ? AND username = ?")
      .get(platform, trimmed);
    this.db
      .prepare("DELETE FROM linked_accounts WHERE platform = ? AND username = ?")
      .run(platform, trimmed);
    if (existing) {
      const deletedAt = new Date().toISOString();
      const entityKey = linkedAccountEntityKey(platform, trimmed);
      this.recordGamesV1Tombstones([
        {
          kind: "linked_account",
          entityKey,
          deletedAt
        }
      ]);
      this.stageGamesV1LocalMutation([{ kind: "linked_account", entityKey }], deletedAt);
    }
  }

  upsertImportedGames(
    games: readonly ImportedGameDraft[],
    nowIso = new Date().toISOString()
  ): UpsertImportedGamesResult {
    let inserted = 0;
    let skipped = 0;
    let updated = 0;
    const seenInBatch = new Set<string>();
    const changedGameIds: string[] = [];

    const selectExisting = this.db.prepare("SELECT * FROM imported_games WHERE id = ?");
    const insertGame = this.db.prepare(
      `INSERT INTO imported_games (
        id, platform, username, user_color, played_at, time_control, time_class, rated,
        url, white_username, white_rating, white_is_ai, black_username, black_rating,
        black_is_ai, winner, termination, eco, opening, pgn,
        analysis_status, analysis_checkpoint_ply, white_accuracy, black_accuracy,
        puzzle_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'none', 0, NULL, NULL, 0, ?, ?)`
    );
    const updateMetadata = this.db.prepare(
      `UPDATE imported_games
       SET platform = ?,
           username = ?,
           user_color = ?,
           played_at = ?,
           time_control = ?,
           time_class = ?,
           rated = ?,
           url = ?,
           white_username = ?,
           white_rating = ?,
           white_is_ai = ?,
           black_username = ?,
           black_rating = ?,
           black_is_ai = ?,
           winner = ?,
           termination = ?,
           eco = ?,
           opening = ?,
           pgn = ?,
           updated_at = ?
       WHERE id = ?`
    );

    this.transaction(() => {
      for (const draft of games) {
        if (seenInBatch.has(draft.id)) {
          skipped += 1;
          continue;
        }
        seenInBatch.add(draft.id);
        const existingRow = selectExisting.get(draft.id) as ImportedGameRow | undefined;
        if (!existingRow) {
          insertGame.run(
            draft.id,
            draft.platform,
            draft.username,
            draft.userColor,
            draft.playedAt,
            draft.timeControl,
            draft.timeClass,
            boolToInt(draft.rated),
            draft.url ?? null,
            draft.white.username,
            draft.white.rating ?? null,
            boolToInt(draft.white.isAi),
            draft.black.username,
            draft.black.rating ?? null,
            boolToInt(draft.black.isAi),
            draft.winner,
            draft.termination,
            draft.eco ?? null,
            draft.opening ?? null,
            draft.pgn,
            nowIso,
            nowIso
          );
          this.clearGamesV1Tombstone({ kind: "imported_game", entityKey: draft.id });
          changedGameIds.push(draft.id);
          inserted += 1;
          continue;
        }
        const existing = importedGameFromRow(existingRow);
        if (sameImportedGameDraft(existing, draft)) {
          skipped += 1;
          continue;
        }
        updateMetadata.run(
          draft.platform,
          draft.username,
          draft.userColor,
          draft.playedAt,
          draft.timeControl,
          draft.timeClass,
          boolToInt(draft.rated),
          draft.url ?? null,
          draft.white.username,
          draft.white.rating ?? null,
          boolToInt(draft.white.isAi),
          draft.black.username,
          draft.black.rating ?? null,
          boolToInt(draft.black.isAi),
          draft.winner,
          draft.termination,
          draft.eco ?? null,
          draft.opening ?? null,
          draft.pgn,
          nowIso,
          draft.id
        );
        this.db.prepare("DELETE FROM opening_game_moves WHERE game_id = ?").run(draft.id);
        changedGameIds.push(draft.id);
        updated += 1;
      }
      if (inserted > 0 || updated > 0) {
        this.db.prepare("DELETE FROM opening_repertoire_cache").run();
        this.gamesV1MutationVersions.games += 1;
      }
      if (changedGameIds.length > 0) {
        this.stageGamesV1LocalMutation(
          changedGameIds.map((entityKey) => ({ kind: "imported_game" as const, entityKey })),
          nowIso
        );
      }
    });

    return { inserted, skipped, updated };
  }

  listImportedGames(filter?: GameListFilter): StoredImportedGame[] {
    const { whereSql, params } = buildImportedGameFilterSql(filter);
    const limitClause =
      filter?.limit === undefined
        ? filter?.offset === undefined
          ? ""
          : " LIMIT -1 OFFSET ?"
        : filter?.offset === undefined
          ? " LIMIT ?"
          : " LIMIT ? OFFSET ?";
    const paginationParams: number[] = [];
    if (filter?.limit !== undefined) {
      paginationParams.push(Math.max(0, Math.trunc(filter.limit)));
    }
    if (filter?.offset !== undefined) {
      paginationParams.push(Math.max(0, Math.trunc(filter.offset)));
    }
    const selectCols = filter?.omitPgn
      ? `id, platform, username, user_color, played_at, time_control, time_class,
         rated, url, white_username, white_rating, white_is_ai, black_username,
         black_rating, black_is_ai, winner, termination, eco, opening, '' AS pgn,
         analysis_status, analysis_checkpoint_ply, white_accuracy, black_accuracy,
         puzzle_count, created_at, updated_at`
      : "*";
    const rows = this.db
      .prepare(
        `SELECT ${selectCols}
         FROM imported_games
         ${whereSql}
         ORDER BY played_at DESC, id DESC${limitClause}`
      )
      .all(...params, ...paginationParams) as ImportedGameRow[];
    return rows.map(importedGameFromRow);
  }

  countImportedGames(filter?: Omit<GameListFilter, "limit" | "offset">): number {
    const { whereSql, params } = buildImportedGameFilterSql(filter);
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM imported_games ${whereSql}`)
      .get(...params) as { count: number };
    return row.count;
  }

  getImportedGamesSummary(): ImportedGamesSummary {
    const totalRow = this.db
      .prepare("SELECT COUNT(*) AS count FROM imported_games")
      .get() as { count: number };
    const completeRow = this.db
      .prepare("SELECT COUNT(*) AS count FROM imported_games WHERE analysis_status = 'complete'")
      .get() as { count: number };
    const accountRows = this.db
      .prepare("SELECT DISTINCT platform, username FROM imported_games")
      .all() as Array<{ platform: ImportedGameRow["platform"]; username: string }>;
    const timeClassRows = this.db
      .prepare(
        "SELECT DISTINCT time_class FROM imported_games WHERE time_class IS NOT NULL AND time_class != ''"
      )
      .all() as Array<{ time_class: string }>;
    const totalCount = totalRow?.count ?? 0;
    const completeCount = completeRow?.count ?? 0;
    const distinctTimeClasses = Array.from(
      new Set(
        timeClassRows
          .map((row) => row.time_class.trim().toLowerCase())
          .filter((tc) => tc.length > 0)
      )
    );
    return {
      totalCount,
      completeCount,
      unanalyzedCount: Math.max(0, totalCount - completeCount),
      distinctAccounts: accountRows.map((row) => ({
        platform: row.platform,
        username: row.username
      })),
      distinctTimeClasses
    };
  }

  getImportedGame(gameId: string): StoredImportedGame | undefined {
    const row = this.db
      .prepare("SELECT * FROM imported_games WHERE id = ?")
      .get(gameId) as ImportedGameRow | undefined;
    return row ? importedGameFromRow(row) : undefined;
  }

  deleteImportedGame(gameId: string): void {
    this.transaction(() => {
      const existed = Boolean(
        this.db.prepare("SELECT 1 FROM imported_games WHERE id = ?").get(gameId)
      );
      const userPuzzleIds = this.deleteImportedGameRows(gameId);
      if (existed) {
        const deletedAt = new Date().toISOString();
        const tombstones: GamesV1Tombstone[] = [
          { kind: "imported_game", entityKey: gameId, deletedAt },
          ...userPuzzleIds.map((puzzleId) => ({
            kind: "user_puzzle" as const,
            entityKey: puzzleId,
            deletedAt
          }))
        ];
        this.recordGamesV1Tombstones(tombstones);
        this.stageGamesV1LocalMutation(tombstones, deletedAt);
      }
    });
  }

  private deleteImportedGameRows(gameId: string): string[] {
    const userPuzzleIds = (
      this.db
        .prepare("SELECT id FROM user_puzzles WHERE game_id = ?")
        .all(gameId) as Array<{ id: string }>
    ).map((row) => row.id);
    const deleteAttempts = this.db.prepare("DELETE FROM attempts WHERE puzzle_id = ?");
    const deleteReviewEvents = this.db.prepare("DELETE FROM review_events WHERE puzzle_id = ?");
    const deleteReviewQueue = this.db.prepare("DELETE FROM review_queue WHERE puzzle_id = ?");
    const deleteReviewRemovals = this.db.prepare(
      "DELETE FROM review_schedule_removals WHERE puzzle_id = ?"
    );
    for (const puzzleId of userPuzzleIds) {
      deleteAttempts.run(puzzleId);
      deleteReviewEvents.run(puzzleId);
      deleteReviewQueue.run(puzzleId);
      deleteReviewRemovals.run(puzzleId);
    }
    this.db.prepare("DELETE FROM opening_game_moves WHERE game_id = ?").run(gameId);
    this.db.prepare("DELETE FROM imported_games WHERE id = ?").run(gameId);
    this.db.prepare("DELETE FROM opening_repertoire_cache").run();
    this.gamesV1MutationVersions.games += 1;
    if (userPuzzleIds.length > 0) {
      this.gamesV1MutationVersions.userPuzzles += 1;
    }
    for (const puzzleId of userPuzzleIds) {
      this.deleteUnreferencedUserPuzzleCacheRow(puzzleId);
    }
    return userPuzzleIds;
  }

  saveGamePlyEvaluations(
    gameId: string,
    evals: readonly StoredGamePlyEval[],
    statusUpdate: SaveGamePlyEvaluationsStatusUpdate
  ): void {
    this.transaction(() => {
      const existing = this.getImportedGame(gameId);
      if (!existing) {
        throw new Error(`Imported game ${gameId} was not found`);
      }
      const upsertEval = this.db.prepare(
        `INSERT INTO game_ply_evals (
          game_id, ply, move_number, color, uci, san, fen_before, fen_after,
          eval_kind, white_score, side_to_move_score, white_win_percent,
          mover_win_percent_before, mover_win_percent_after, win_percent_loss,
          best_move, classification, clock_remaining_sec, time_spent_sec,
          clock_bucket, is_key_moment_candidate, from_pre_existing_eval, deep_verified
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(game_id, ply) DO UPDATE SET
          move_number = excluded.move_number,
          color = excluded.color,
          uci = excluded.uci,
          san = excluded.san,
          fen_before = excluded.fen_before,
          fen_after = excluded.fen_after,
          eval_kind = excluded.eval_kind,
          white_score = excluded.white_score,
          side_to_move_score = excluded.side_to_move_score,
          white_win_percent = excluded.white_win_percent,
          mover_win_percent_before = excluded.mover_win_percent_before,
          mover_win_percent_after = excluded.mover_win_percent_after,
          win_percent_loss = excluded.win_percent_loss,
          best_move = excluded.best_move,
          classification = excluded.classification,
          clock_remaining_sec = excluded.clock_remaining_sec,
          time_spent_sec = excluded.time_spent_sec,
          clock_bucket = excluded.clock_bucket,
          is_key_moment_candidate = excluded.is_key_moment_candidate,
          from_pre_existing_eval = excluded.from_pre_existing_eval,
          deep_verified = excluded.deep_verified`
      );
      for (const item of evals) {
        upsertEval.run(
          gameId,
          item.ply,
          item.moveNumber,
          item.color,
          item.uci,
          item.san,
          item.fenBefore,
          item.fenAfter,
          item.evalKind,
          item.whiteScore,
          item.sideToMoveScore,
          item.whiteWinPercent,
          item.moverWinPercentBefore,
          item.moverWinPercentAfter,
          item.winPercentLoss,
          item.bestMove ?? null,
          item.classification,
          item.clockRemainingSec ?? null,
          item.timeSpentSec ?? null,
          item.clockBucket,
          boolToInt(item.isKeyMomentCandidate),
          boolToInt(item.fromPreExistingEval),
          boolToInt(item.deepVerified)
        );
      }
      const effectiveStatus = maxGameAnalysisStatus(
        existing.analysisStatus,
        statusUpdate.analysisStatus
      );
      const effectiveCheckpointPly = Math.max(
        existing.analysisCheckpointPly,
        statusUpdate.analysisCheckpointPly
      );
      const whiteAccuracy =
        statusUpdate.whiteAccuracy === undefined
          ? existing.whiteAccuracy ?? null
          : statusUpdate.whiteAccuracy;
      const blackAccuracy =
        statusUpdate.blackAccuracy === undefined
          ? existing.blackAccuracy ?? null
          : statusUpdate.blackAccuracy;
      const updatedAt = statusUpdate.updatedAt ?? new Date().toISOString();
      this.db
        .prepare(
          `UPDATE imported_games
           SET analysis_status = ?,
               analysis_checkpoint_ply = ?,
               white_accuracy = ?,
               black_accuracy = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          effectiveStatus,
          effectiveCheckpointPly,
          whiteAccuracy,
          blackAccuracy,
          updatedAt,
          gameId
        );
      this.stageGamesV1LocalMutation([{ kind: "imported_game", entityKey: gameId }], updatedAt);
    });
  }

  resetGameAnalysis(gameId: string, nowIso = new Date().toISOString()): void {
    this.transaction(() => {
      const existing = this.getImportedGame(gameId);
      if (!existing) {
        return;
      }
      this.db.prepare("DELETE FROM game_ply_evals WHERE game_id = ?").run(gameId);
      this.db
        .prepare(
          `UPDATE imported_games
           SET analysis_status = 'none',
               analysis_checkpoint_ply = 0,
               white_accuracy = NULL,
               black_accuracy = NULL,
               updated_at = ?
           WHERE id = ?`
        )
        .run(nowIso, gameId);
      this.stageGamesV1LocalMutation([{ kind: "imported_game", entityKey: gameId }], nowIso);
    });
  }

  listGamePlyEvaluations(gameId: string): StoredGamePlyEval[] {
    const rows = this.db
      .prepare(
        `SELECT *
         FROM game_ply_evals
         WHERE game_id = ?
         ORDER BY ply ASC`
      )
      .all(gameId) as GamePlyEvalRow[];
    return rows.map(gamePlyEvalFromRow);
  }

  summarizeGamePlyClockErrors(gameIds?: readonly string[]): GameClockErrorAggregate[] {
    type AggregateRow = {
      game_id: string;
      time_trouble_count: number | null;
      impulsive_count: number | null;
      deliberate_count: number | null;
      unknown_count: number | null;
    };
    const toAggregate = (row: AggregateRow): GameClockErrorAggregate => ({
      gameId: row.game_id,
      counts: {
        time_trouble: Number(row.time_trouble_count ?? 0),
        impulsive: Number(row.impulsive_count ?? 0),
        deliberate: Number(row.deliberate_count ?? 0),
        unknown: Number(row.unknown_count ?? 0)
      }
    });

    const baseSelect = `
      SELECT
        e.game_id AS game_id,
        SUM(CASE WHEN e.color = g.user_color AND e.classification IN ('mistake', 'blunder', 'missed_win') AND e.clock_bucket = 'time_trouble' THEN 1 ELSE 0 END) AS time_trouble_count,
        SUM(CASE WHEN e.color = g.user_color AND e.classification IN ('mistake', 'blunder', 'missed_win') AND e.clock_bucket = 'impulsive' THEN 1 ELSE 0 END) AS impulsive_count,
        SUM(CASE WHEN e.color = g.user_color AND e.classification IN ('mistake', 'blunder', 'missed_win') AND e.clock_bucket = 'deliberate' THEN 1 ELSE 0 END) AS deliberate_count,
        SUM(CASE WHEN e.color = g.user_color AND e.classification IN ('mistake', 'blunder', 'missed_win') AND e.clock_bucket = 'unknown' THEN 1 ELSE 0 END) AS unknown_count
      FROM game_ply_evals e
      INNER JOIN imported_games g ON g.id = e.game_id
      WHERE g.analysis_status IN ('pass1_done', 'complete')
    `;

    if (gameIds === undefined) {
      const rows = this.db
        .prepare(`${baseSelect} GROUP BY e.game_id`)
        .all() as AggregateRow[];
      return rows.map(toAggregate);
    }

    const uniqueIds = [...new Set(gameIds)];
    if (uniqueIds.length === 0) {
      return [];
    }

    const CHUNK_SIZE = 400;
    const results: GameClockErrorAggregate[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += CHUNK_SIZE) {
      const chunk = uniqueIds.slice(offset, offset + CHUNK_SIZE);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = this.db
        .prepare(`${baseSelect} AND e.game_id IN (${placeholders}) GROUP BY e.game_id`)
        .all(...chunk) as AggregateRow[];
      for (const row of rows) {
        results.push(toAggregate(row));
      }
    }
    return results;
  }

  replaceGameUserPuzzles(
    gameId: string,
    puzzles: readonly ExtractedGamePuzzle[],
    gameMeta: ReplaceGameUserPuzzlesMeta
  ): StoredUserPuzzle[] {
    return this.transaction(() => {
      const game = this.getImportedGame(gameId);
      if (!game) {
        throw new Error(`Imported game ${gameId} was not found`);
      }
      const effectiveMeta = inferUserGameMetaFromStoredGame(game, gameMeta);
      const nowIso = effectiveMeta.nowIso ?? new Date().toISOString();
      const existingRows = this.db
        .prepare("SELECT * FROM user_puzzles WHERE game_id = ?")
        .all(gameId) as UserPuzzleRow[];
      const existingById = new Map(
        existingRows.map((row) => [row.id, userPuzzleFromRow(row)])
      );
      const existingByDecisionKey = new Map<string, StoredUserPuzzle[]>();
      for (const prior of existingById.values()) {
        const decisionKey = userPuzzleDecisionKey(prior);
        const bucket = existingByDecisionKey.get(decisionKey);
        if (bucket) {
          bucket.push(prior);
        } else {
          existingByDecisionKey.set(decisionKey, [prior]);
        }
      }

      const nextStored: StoredUserPuzzle[] = [];
      const nextIds = new Set<string>();
      const claimedPriorIds = new Set<string>();
      const winnerByDecisionKey = new Map<string, StoredUserPuzzle>();
      for (const extracted of puzzles) {
        const candidate = extractedGamePuzzleToStoredUserPuzzle(
          gameId,
          extracted,
          { ...effectiveMeta, nowIso }
        );
        const decisionKey = userPuzzleDecisionKey(candidate);
        const exactPrior = existingById.get(candidate.id);
        const decisionPriors = existingByDecisionKey.get(decisionKey) ?? [];
        const sameKindPrior =
          exactPrior &&
          !exactPrior.archived &&
          !claimedPriorIds.has(exactPrior.id) &&
          hasMatchingUserPuzzleGradedIdentity(exactPrior, candidate)
            ? exactPrior
            : (decisionPriors.find(
                (item) =>
                  !item.archived &&
                  !claimedPriorIds.has(item.id) &&
                  hasMatchingUserPuzzleGradedIdentity(item, candidate)
              ) ??
              (exactPrior &&
              !claimedPriorIds.has(exactPrior.id) &&
              hasMatchingUserPuzzleGradedIdentity(exactPrior, candidate)
                ? exactPrior
                : decisionPriors.find(
                    (item) =>
                      !claimedPriorIds.has(item.id) &&
                      hasMatchingUserPuzzleGradedIdentity(item, candidate)
                  )));
        const resolvedId = sameKindPrior?.id ?? candidate.id;
        if (nextIds.has(resolvedId)) {
          continue;
        }
        nextIds.add(resolvedId);
        if (sameKindPrior) {
          claimedPriorIds.add(sameKindPrior.id);
        }
        const sameDecisionUnclaimed =
          !sameKindPrior
            ? (existingByDecisionKey
                .get(decisionKey)
                ?.filter((item) => !claimedPriorIds.has(item.id) && !item.archived) ?? [])
            : [];
        const sameKindPreservesUserArchive =
          sameKindPrior !== undefined && isExplicitlyUserArchivedPuzzle(sameKindPrior);
        const sameKindRestoringRetired =
          sameKindPrior !== undefined && sameKindPrior.archived && !sameKindPreservesUserArchive;
        const sameKindNextRevision = sameKindPrior
          ? !sameKindRestoringRetired && hasSameStoredUserPuzzleContent(sameKindPrior, candidate)
            ? Math.max(USER_PUZZLE_CONTENT_REVISION, sameKindPrior.contentRevision ?? 1)
            : Math.max(USER_PUZZLE_CONTENT_REVISION, (sameKindPrior.contentRevision ?? 1) + 1)
          : USER_PUZZLE_CONTENT_REVISION;
        const stored = sameKindPrior
          ? extractedGamePuzzleToStoredUserPuzzle(
              gameId,
              extracted,
              { ...effectiveMeta, nowIso },
              {
                id: sameKindPrior.id,
                createdAt: sameKindPrior.createdAt,
                archived: sameKindPreservesUserArchive,
                ...(sameKindPreservesUserArchive ? { archiveReason: "user" as const } : {}),
                contentRevision: sameKindNextRevision
              }
            )
          : sameDecisionUnclaimed.length > 0
            ? extractedGamePuzzleToStoredUserPuzzle(
                gameId,
                extracted,
                { ...effectiveMeta, nowIso },
                {
                  createdAt: sameDecisionUnclaimed
                    .map((item) => item.createdAt)
                    .sort()[0]!,
                  archived: false,
                  contentRevision: USER_PUZZLE_CONTENT_REVISION
                }
              )
            : candidate;
        nextStored.push(stored);
        if (!winnerByDecisionKey.has(decisionKey)) {
          winnerByDecisionKey.set(decisionKey, stored);
        }
      }

      const upsertUserPuzzle = this.db.prepare(
        `INSERT INTO user_puzzles (
          id, game_id, game_ply, game_move_number, puzzle_kind, game_moment_kind,
          initial_fen, solution_moves_json, stockfish_eval, stockfish_best_move,
          stockfish_eval_after_first_move, punishment_line_json, themes_json,
          rating, rating_source, opponent_name, played_at, time_class, clock_remaining_sec,
          time_spent_sec, caliber_score, created_at, archived, archive_reason, content_revision
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          game_id = excluded.game_id,
          game_ply = excluded.game_ply,
          game_move_number = excluded.game_move_number,
          puzzle_kind = excluded.puzzle_kind,
          game_moment_kind = excluded.game_moment_kind,
          initial_fen = excluded.initial_fen,
          solution_moves_json = excluded.solution_moves_json,
          stockfish_eval = excluded.stockfish_eval,
          stockfish_best_move = excluded.stockfish_best_move,
          stockfish_eval_after_first_move = excluded.stockfish_eval_after_first_move,
          punishment_line_json = excluded.punishment_line_json,
          themes_json = excluded.themes_json,
          rating = excluded.rating,
          rating_source = excluded.rating_source,
          opponent_name = excluded.opponent_name,
          played_at = excluded.played_at,
          time_class = excluded.time_class,
          clock_remaining_sec = excluded.clock_remaining_sec,
          time_spent_sec = excluded.time_spent_sec,
          caliber_score = excluded.caliber_score,
          archived = excluded.archived,
          archive_reason = excluded.archive_reason,
          content_revision = excluded.content_revision`
      );
      for (const stored of nextStored) {
        upsertUserPuzzle.run(
          stored.id,
          stored.gameId,
          stored.gamePly,
          stored.gameMoveNumber,
          stored.puzzleKind,
          stored.momentKind,
          stored.initialFen,
          JSON.stringify(stored.solutionMoves),
          stored.stockfishEval ?? null,
          stored.stockfishBestMove ?? null,
          stored.stockfishEvalAfterFirstMove ?? null,
          stored.punishmentLine === undefined ? null : JSON.stringify(stored.punishmentLine),
          JSON.stringify(stored.themes),
          stored.rating,
          stored.ratingSource ?? null,
          stored.opponentName ?? null,
          stored.playedAt ?? null,
          stored.timeClass ?? null,
          stored.clockRemainingSec ?? null,
          stored.timeSpentSec ?? null,
          stored.caliberScore ?? null,
          stored.createdAt,
          boolToInt(stored.archived),
          stored.archived ? (stored.archiveReason ?? "user") : null,
          stored.contentRevision ?? USER_PUZZLE_CONTENT_REVISION
        );
      }

      if (nextStored.length > 0) {
        this.seedPuzzles(nextStored.map(storedUserPuzzleToPuzzle));
        for (const stored of nextStored) {
          this.clearGamesV1Tombstone({ kind: "user_puzzle", entityKey: stored.id });
        }
      }

      const retireStale = this.db.prepare(
        "UPDATE user_puzzles SET archived = 1, archive_reason = 'retired', content_revision = ? WHERE id = ?"
      );
      const staleByDecisionKey = new Map<string, StoredUserPuzzle[]>();
      for (const [priorId, prior] of existingById) {
        if (nextIds.has(priorId)) {
          continue;
        }
        const decisionKey = userPuzzleDecisionKey(prior);
        const bucket = staleByDecisionKey.get(decisionKey);
        if (bucket) {
          bucket.push(prior);
        } else {
          staleByDecisionKey.set(decisionKey, [prior]);
        }
      }

      const hasActiveReviewForPuzzle = this.db.prepare(
        "SELECT 1 FROM review_queue WHERE puzzle_id = ? LIMIT 1"
      );
      const hasAttemptForPuzzle = this.db.prepare(
        "SELECT 1 FROM attempts WHERE puzzle_id = ? LIMIT 1"
      );
      const retiredPuzzleIds: string[] = [];
      const preservedPriors: StoredUserPuzzle[] = [];
      for (const [decisionKey, stalePriors] of staleByDecisionKey) {
        const winner = winnerByDecisionKey.get(decisionKey);
        if (winner) {
          this.migrateUserPuzzleReviews(stalePriors, winner, nowIso);
          for (const prior of stalePriors) {
            if (!prior.archived) {
              const retiredRev = Math.max(
                USER_PUZZLE_CONTENT_REVISION,
                (prior.contentRevision ?? 1) + 1
              );
              retireStale.run(retiredRev, prior.id);
              retiredPuzzleIds.push(prior.id);
            }
          }
          continue;
        }
        // When a re-scan drops an old puzzle without a same-decision replacement, never delete
        // or hide puzzles that the user has already solved/attempted or enrolled in Review.
        const retirablePriors: StoredUserPuzzle[] = [];
        for (const prior of stalePriors) {
          const isProtected =
            !prior.archived &&
            (hasActiveReviewForPuzzle.get(prior.id) !== undefined ||
              hasAttemptForPuzzle.get(prior.id) !== undefined);
          if (isProtected) {
            preservedPriors.push(prior);
          } else {
            retirablePriors.push(prior);
          }
        }
        if (retirablePriors.length > 0) {
          this.migrateUserPuzzleReviews(retirablePriors, undefined, nowIso);
          for (const prior of retirablePriors) {
            // Always retire stale puzzles on reanalysis rather than tombstoning them so attempts
            // recorded offline on another device remain Replay-readable on every device & fresh restore,
            // while distinguishing automatic retirement ('retired') from explicit user archive ('user').
            if (!prior.archived) {
              const retiredRev = Math.max(
                USER_PUZZLE_CONTENT_REVISION,
                (prior.contentRevision ?? 1) + 1
              );
              retireStale.run(retiredRev, prior.id);
              retiredPuzzleIds.push(prior.id);
            }
          }
        }
      }

      const activePuzzleCount =
        nextStored.filter((item) => !item.archived).length + preservedPriors.length;
      this.db
        .prepare(
          `UPDATE imported_games
           SET puzzle_count = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(activePuzzleCount, nowIso, gameId);

      this.stageGamesV1LocalMutation(
        [
          { kind: "imported_game", entityKey: gameId },
          ...nextStored.map((item) => ({ kind: "user_puzzle" as const, entityKey: item.id })),
          ...retiredPuzzleIds.map((entityKey) => ({ kind: "user_puzzle" as const, entityKey }))
        ],
        nowIso
      );
      this.gamesV1MutationVersions.userPuzzles += 1;

      if (preservedPriors.length === 0) {
        return nextStored;
      }
      return [...nextStored, ...preservedPriors].sort(
        (left, right) => left.gamePly - right.gamePly || left.id.localeCompare(right.id)
      );
    });
  }

  completeGameAnalysis(
    gameId: string,
    input: CompleteGameAnalysisInput
  ): StoredUserPuzzle[] {
    return this.transaction(() => {
      const nowIso = input.gameMeta.nowIso ?? input.statusUpdate.updatedAt ?? new Date().toISOString();
      const savedPuzzles = this.replaceGameUserPuzzles(gameId, input.puzzles, {
        ...input.gameMeta,
        nowIso
      });
      this.saveGamePlyEvaluations(gameId, input.plyEvals, {
        ...input.statusUpdate,
        analysisStatus: "complete",
        updatedAt: nowIso
      });
      return savedPuzzles;
    });
  }

  private migrateUserPuzzleReviews(
    stalePriors: readonly StoredUserPuzzle[],
    winner: StoredUserPuzzle | undefined,
    nowIso: string
  ): GamesV1RecordIdentity[] {
    const affected: GamesV1RecordIdentity[] = [];
    const selectReviewsForPuzzle = this.db.prepare(
      "SELECT * FROM review_queue WHERE puzzle_id = ?"
    );
    const selectRemovalsForPuzzle = this.db.prepare(
      "SELECT * FROM review_schedule_removals WHERE puzzle_id = ?"
    );
    let migratedActiveReview = false;
    let latestMigratedReviewAt: string | undefined;
    let sawExplicitRemoval = false;
    for (const prior of stalePriors) {
      const priorReviews = (selectReviewsForPuzzle.all(prior.id) as ReviewRow[]).map(reviewFromRow);
      for (const priorReview of priorReviews) {
        const priorChangedAt = priorReview.lastReviewedAt ?? priorReview.enrolledAt ?? nowIso;
        if (latestMigratedReviewAt === undefined || priorChangedAt > latestMigratedReviewAt) {
          latestMigratedReviewAt = priorChangedAt;
        }
        const removalNow = maxIsoTimestamp(nowIso, priorChangedAt);
        this.removeReview(
          {
            puzzleId: priorReview.puzzleId,
            mode: priorReview.mode,
            ratingKey: priorReview.ratingKey
          },
          removalNow
        );
        affected.push({
          kind: "ug_review_schedule",
          entityKey: reviewEntityKey(priorReview.puzzleId, priorReview.mode, priorReview.ratingKey)
        });
        migratedActiveReview = true;
      }
      if (priorReviews.length === 0) {
        const priorRemovals = selectRemovalsForPuzzle.all(prior.id) as ReviewRemovalRow[];
        if (priorRemovals.length > 0) {
          sawExplicitRemoval = true;
        }
      }
    }
    if (winner) {
      const winnerReviewCtx = userPuzzleReviewContextFor(winner);
      const hasAnyWinnerReview =
        (selectReviewsForPuzzle.all(winner.id) as ReviewRow[]).length > 0;
      const winnerRemoval = this.getReviewRemoval(winnerReviewCtx);
      if (migratedActiveReview && !hasAnyWinnerReview) {
        const winnerExplicitlyRemovedAtOrAfterPrior =
          winnerRemoval !== undefined &&
          (latestMigratedReviewAt === undefined ||
            winnerRemoval.removedAt >= latestMigratedReviewAt);
        if (!winnerExplicitlyRemovedAtOrAfterPrior) {
          const enrollAt =
            winnerRemoval && nowIso <= winnerRemoval.removedAt
              ? nextIsoMillisecond(winnerRemoval.removedAt)
              : nowIso;
          this.enrollReview(winnerReviewCtx, enrollAt);
          affected.push({
            kind: "ug_review_schedule",
            entityKey: reviewEntityKey(
              winnerReviewCtx.puzzleId,
              winnerReviewCtx.mode,
              winnerReviewCtx.ratingKey
            )
          });
        }
      } else if (
        !migratedActiveReview &&
        sawExplicitRemoval &&
        !hasAnyWinnerReview &&
        !winnerRemoval
      ) {
        this.removeReview(winnerReviewCtx, nowIso);
        affected.push({
          kind: "ug_review_schedule",
          entityKey: reviewEntityKey(
            winnerReviewCtx.puzzleId,
            winnerReviewCtx.mode,
            winnerReviewCtx.ratingKey
          )
        });
      }
    }
    return affected;
  }

  listUserPuzzles(filter?: UserPuzzleFilter): StoredUserPuzzle[] {
    const { whereSql, params } = buildUserPuzzleFilterSql(filter);
    const selectedThemes = namedThemesForSelection(filter?.themes);
    const canPushLimitToSql = selectedThemes.length === 0 && filter?.limit !== undefined;
    const limitClause = canPushLimitToSql ? " LIMIT ?" : "";
    const queryParams = canPushLimitToSql
      ? [...params, Math.max(0, Math.trunc(filter.limit!))]
      : params;
    const rows = this.db
      .prepare(
        `SELECT *
         FROM user_puzzles
         ${whereSql}
         ORDER BY played_at DESC, created_at DESC, caliber_score DESC, id ASC${limitClause}`
      )
      .all(...queryParams) as UserPuzzleRow[];

    const parsed = rows.map(userPuzzleFromRow);
    const matched =
      selectedThemes.length === 0
        ? parsed
        : parsed.filter((puzzle) => matchesUserPuzzleFilter(puzzle, filter));
    return filter?.limit === undefined || canPushLimitToSql
      ? matched
      : matched.slice(0, Math.max(0, Math.trunc(filter.limit)));
  }

  countUserPuzzles(filter?: Omit<UserPuzzleFilter, "limit">): number {
    const { whereSql, params } = buildUserPuzzleFilterSql(filter);
    const selectedThemes = namedThemesForSelection(filter?.themes);
    if (selectedThemes.length === 0) {
      const row = this.db
        .prepare(`SELECT COUNT(*) AS count FROM user_puzzles ${whereSql}`)
        .get(...params) as { count: number };
      return row.count;
    }
    const rows = this.db
      .prepare(`SELECT themes_json FROM user_puzzles ${whereSql}`)
      .all(...params) as Array<{ themes_json: string }>;
    let count = 0;
    for (const row of rows) {
      const themes = JSON.parse(row.themes_json) as string[];
      if (puzzleMatchesAnyTheme(themes, selectedThemes)) {
        count += 1;
      }
    }
    return count;
  }

  getUserPuzzle(puzzleId: string): StoredUserPuzzle | undefined {
    const row = this.db
      .prepare("SELECT * FROM user_puzzles WHERE id = ?")
      .get(puzzleId) as UserPuzzleRow | undefined;
    return row ? userPuzzleFromRow(row) : undefined;
  }

  updateUserPuzzleRating(
    puzzleId: string,
    rating: number,
    ratingSource: UserGamePuzzleRatingSource
  ): void {
    const rounded = Math.round(rating);
    this.db
      .prepare("UPDATE user_puzzles SET rating = ?, rating_source = ? WHERE id = ?")
      .run(rounded, ratingSource, puzzleId);
    const row = this.db
      .prepare("SELECT puzzle_kind FROM user_puzzles WHERE id = ?")
      .get(puzzleId) as { puzzle_kind: string } | undefined;
    if (row) {
      if (row.puzzle_kind === "arrow_duel") {
        this.db
          .prepare(
            "UPDATE puzzles SET rating = ?, arrow_duel_rating = ? WHERE id = ? AND source = 'user_game'"
          )
          .run(rounded, rounded, puzzleId);
      } else {
        this.db
          .prepare("UPDATE puzzles SET rating = ? WHERE id = ? AND source = 'user_game'")
          .run(rounded, puzzleId);
      }
      this.stageGamesV1LocalMutation([{ kind: "user_puzzle", entityKey: puzzleId }]);
      this.gamesV1MutationVersions.userPuzzles += 1;
    }
  }

  archiveUserPuzzle(puzzleId: string, archived = true): void {
    const existing = this.getUserPuzzle(puzzleId);
    if (!existing) {
      return;
    }
    const nextRev = Math.max(USER_PUZZLE_CONTENT_REVISION, (existing.contentRevision ?? 1) + 1);
    this.db
      .prepare(
        "UPDATE user_puzzles SET archived = ?, archive_reason = ?, content_revision = ? WHERE id = ?"
      )
      .run(boolToInt(archived), archived ? "user" : null, nextRev, puzzleId);
    this.stageGamesV1LocalMutation([{ kind: "user_puzzle", entityKey: puzzleId }]);
    this.gamesV1MutationVersions.userPuzzles += 1;
  }

  getMaiaRating(timeClass: MaiaTimeClass): MaiaRatingRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT time_class, rating, rating_deviation, volatility, games, wins, losses, draws, updated_at
         FROM maia_ratings
         WHERE time_class = ?`
      )
      .get(timeClass) as
      | {
          time_class: MaiaTimeClass;
          rating: number;
          rating_deviation: number;
          volatility: number;
          games: number;
          wins: number;
          losses: number;
          draws: number;
          updated_at: string;
        }
      | undefined;
    if (!row) {
      return undefined;
    }
    return {
      timeClass: row.time_class,
      rating: row.rating,
      ratingDeviation: row.rating_deviation,
      volatility: row.volatility,
      games: row.games,
      wins: row.wins,
      losses: row.losses,
      draws: row.draws,
      updatedAt: row.updated_at
    };
  }

  listMaiaRatings(): MaiaRatingRecord[] {
    const rows = this.db
      .prepare(
        `SELECT time_class, rating, rating_deviation, volatility, games, wins, losses, draws, updated_at
         FROM maia_ratings
         ORDER BY time_class ASC`
      )
      .all() as Array<{
      time_class: MaiaTimeClass;
      rating: number;
      rating_deviation: number;
      volatility: number;
      games: number;
      wins: number;
      losses: number;
      draws: number;
      updated_at: string;
    }>;
    return rows.map((row) => ({
      timeClass: row.time_class,
      rating: row.rating,
      ratingDeviation: row.rating_deviation,
      volatility: row.volatility,
      games: row.games,
      wins: row.wins,
      losses: row.losses,
      draws: row.draws,
      updatedAt: row.updated_at
    }));
  }

  saveMaiaRating(record: MaiaRatingRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maia_ratings (
          time_class,
          rating,
          rating_deviation,
          volatility,
          games,
          wins,
          losses,
          draws,
          updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.timeClass,
        Math.round(record.rating),
        record.ratingDeviation,
        record.volatility,
        record.games,
        record.wins,
        record.losses,
        record.draws,
        record.updatedAt
      );
  }

  listMaiaRatedGames(timeClass?: MaiaTimeClass): MaiaRatedGameRecord[] {
    const rows = (
      timeClass === undefined
        ? this.db
            .prepare(
              `SELECT game_id, time_class, played_at, outcome, opponent_rating, initial_rating_anchor
               FROM maia_rated_games
               ORDER BY played_at ASC, game_id ASC`
            )
            .all()
        : this.db
            .prepare(
              `SELECT game_id, time_class, played_at, outcome, opponent_rating, initial_rating_anchor
               FROM maia_rated_games
               WHERE time_class = ?
               ORDER BY played_at ASC, game_id ASC`
            )
            .all(timeClass)
    ) as Array<{
      game_id: string;
      time_class: MaiaTimeClass;
      played_at: string;
      outcome: "win" | "loss" | "draw";
      opponent_rating: number;
      initial_rating_anchor: number | null;
    }>;
    return rows.map((row) => ({
      gameId: row.game_id,
      timeClass: row.time_class,
      playedAt: row.played_at,
      outcome: row.outcome,
      opponentRating: row.opponent_rating,
      ...(row.initial_rating_anchor === null
        ? {}
        : { initialRatingAnchor: row.initial_rating_anchor })
    }));
  }

  upsertMaiaRatedGame(record: MaiaRatedGameRecord): void {
    this.db
      .prepare(
        `INSERT INTO maia_rated_games (
          game_id, time_class, played_at, outcome, opponent_rating, initial_rating_anchor
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(game_id) DO UPDATE SET
          initial_rating_anchor = COALESCE(maia_rated_games.initial_rating_anchor, excluded.initial_rating_anchor)`
      )
      .run(
        record.gameId,
        record.timeClass,
        record.playedAt,
        record.outcome,
        Math.round(record.opponentRating),
        record.initialRatingAnchor === undefined ? null : Math.round(record.initialRatingAnchor)
      );
    this.stageGamesV1LocalMutation([{ kind: "maia_rated_game", entityKey: record.gameId }]);
  }

  getMaiaRatingAnchor(timeClass: MaiaTimeClass): MaiaRatingAnchorRecord | undefined {
    const row = this.db
      .prepare(
        `SELECT time_class, initial_rating, set_at
         FROM maia_rating_anchors
         WHERE time_class = ?`
      )
      .get(timeClass) as
      | { time_class: MaiaTimeClass; initial_rating: number; set_at: string }
      | undefined;
    if (!row) {
      return undefined;
    }
    return {
      timeClass: row.time_class,
      initialRating: row.initial_rating,
      setAt: row.set_at
    };
  }

  listMaiaRatingAnchors(): MaiaRatingAnchorRecord[] {
    const rows = this.db
      .prepare(
        `SELECT time_class, initial_rating, set_at
         FROM maia_rating_anchors
         ORDER BY time_class ASC`
      )
      .all() as Array<{ time_class: MaiaTimeClass; initial_rating: number; set_at: string }>;
    return rows.map((row) => ({
      timeClass: row.time_class,
      initialRating: row.initial_rating,
      setAt: row.set_at
    }));
  }

  saveMaiaRatingAnchor(anchor: MaiaRatingAnchorRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maia_rating_anchors (time_class, initial_rating, set_at)
         VALUES (?, ?, ?)`
      )
      .run(anchor.timeClass, Math.round(anchor.initialRating), anchor.setAt);
    this.stageGamesV1LocalMutation([{ kind: "maia_rating_anchor", entityKey: anchor.timeClass }]);
  }

  private readGamesV1State(): GamesV1LocalState {
    const row = this.db
      .prepare(
        `SELECT zone_initialized, server_change_token, server_change_token_fingerprint, outbox_seeded_at, last_pull_at, last_push_at
         FROM games_v1_sync_state
         WHERE id = 'default'`
      )
      .get() as
      | {
          zone_initialized: number;
          server_change_token: string | null;
          server_change_token_fingerprint: string | null;
          outbox_seeded_at: string | null;
          last_pull_at: string | null;
          last_push_at: string | null;
        }
      | undefined;
    if (!row) {
      return { zoneInitialized: false };
    }
    return {
      zoneInitialized: row.zone_initialized !== 0,
      ...(row.server_change_token === null ? {} : { serverChangeToken: row.server_change_token }),
      ...(row.server_change_token_fingerprint === null
        ? {}
        : { serverChangeTokenFingerprint: row.server_change_token_fingerprint }),
      ...(row.outbox_seeded_at === null ? {} : { outboxSeededAt: row.outbox_seeded_at }),
      ...(row.last_pull_at === null ? {} : { lastPullAt: row.last_pull_at }),
      ...(row.last_push_at === null ? {} : { lastPushAt: row.last_push_at })
    };
  }

  private writeGamesV1State(patch: GamesV1StatePatch): void {
    const current = this.readGamesV1State();
    const zoneInitialized = patch.zoneInitialized ?? current.zoneInitialized;
    const serverChangeToken =
      patch.serverChangeToken === undefined
        ? (current.serverChangeToken ?? null)
        : patch.serverChangeToken;
    const serverChangeTokenFingerprint =
      patch.serverChangeTokenFingerprint === undefined
        ? (current.serverChangeTokenFingerprint ?? null)
        : patch.serverChangeTokenFingerprint;
    const outboxSeededAt =
      patch.outboxSeededAt === undefined
        ? (current.outboxSeededAt ?? null)
        : patch.outboxSeededAt;
    const lastPullAt =
      patch.lastPullAt === undefined ? (current.lastPullAt ?? null) : patch.lastPullAt;
    const lastPushAt =
      patch.lastPushAt === undefined ? (current.lastPushAt ?? null) : patch.lastPushAt;
    this.db
      .prepare(
        `INSERT INTO games_v1_sync_state (
          id, zone_initialized, server_change_token, server_change_token_fingerprint, outbox_seeded_at, last_pull_at, last_push_at
        ) VALUES ('default', ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          zone_initialized = excluded.zone_initialized,
          server_change_token = excluded.server_change_token,
          server_change_token_fingerprint = excluded.server_change_token_fingerprint,
          outbox_seeded_at = excluded.outbox_seeded_at,
          last_pull_at = excluded.last_pull_at,
          last_push_at = excluded.last_push_at`
      )
      .run(
        boolToInt(zoneInitialized),
        serverChangeToken,
        serverChangeTokenFingerprint,
        outboxSeededAt,
        lastPullAt,
        lastPushAt
      );
  }

  private stageGamesV1LocalMutation(
    entries: readonly GamesV1RecordIdentity[],
    enqueuedAt = new Date().toISOString()
  ): void {
    if (this.gamesV1OutboxSuppressed || entries.length === 0) {
      return;
    }
    this.stageGamesV1Outbox(entries, enqueuedAt);
  }

  private stageGamesV1Outbox(
    entries: readonly GamesV1RecordIdentity[],
    enqueuedAt: string
  ): void {
    if (entries.length === 0) {
      return;
    }
    const statement = this.db.prepare(
      `INSERT INTO games_v1_outbox (kind, entity_key, enqueued_at, revision)
       VALUES (?, ?, ?, 1)
       ON CONFLICT(kind, entity_key) DO UPDATE SET
         enqueued_at = excluded.enqueued_at,
         revision = games_v1_outbox.revision + 1`
    );
    this.transaction(() => {
      for (const entry of entries) {
        statement.run(entry.kind, entry.entityKey, enqueuedAt);
      }
    });
  }

  private listGamesV1Outbox(limit = 200): GamesV1OutboxEntry[] {
    const safeLimit = Math.max(1, Math.min(400, Math.trunc(limit)));
    const rows = this.db
      .prepare(
        `SELECT kind, entity_key, enqueued_at, revision
         FROM games_v1_outbox
         ORDER BY
           CASE kind
             WHEN 'linked_account' THEN 0
             WHEN 'games_preferences' THEN 0
             WHEN 'maia_rating_anchor' THEN 0
             WHEN 'imported_game' THEN 1
             WHEN 'user_puzzle' THEN 2
             WHEN 'opening_puzzle' THEN 2
             WHEN 'opening_eval_shard' THEN 2
             WHEN 'opening_triage' THEN 2
             WHEN 'maia_rated_game' THEN 2
             ELSE 3
           END ASC,
           enqueued_at ASC,
           kind ASC,
           entity_key ASC
         LIMIT ?`
      )
      .all(safeLimit) as Array<{
        kind: GamesV1RecordIdentity["kind"];
        entity_key: string;
        enqueued_at: string;
        revision: number;
      }>;
    return rows.map((row) => ({
      kind: row.kind,
      entityKey: row.entity_key,
      enqueuedAt: row.enqueued_at,
      revision: row.revision
    }));
  }

  private hasGamesV1Outbox(identity: GamesV1RecordIdentity): boolean {
    const row = this.db
      .prepare("SELECT 1 FROM games_v1_outbox WHERE kind = ? AND entity_key = ?")
      .get(identity.kind, identity.entityKey);
    return Boolean(row);
  }

  private getGamesV1OutboxStats(): GamesV1OutboxStats {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS count, MIN(enqueued_at) AS oldest
         FROM games_v1_outbox`
      )
      .get() as { count: number; oldest: string | null };
    return {
      pendingCount: row.count,
      ...(row.oldest === null ? {} : { oldestEnqueuedAt: row.oldest })
    };
  }

  private acknowledgeGamesV1Outbox(
    entries: readonly GamesV1OutboxEntry[],
    pushedAt: string
  ): void {
    const del = this.db.prepare(
      `DELETE FROM games_v1_outbox
       WHERE kind = ? AND entity_key = ? AND revision = ?`
    );
    this.transaction(() => {
      for (const entry of entries) {
        del.run(entry.kind, entry.entityKey, entry.revision);
      }
      this.writeGamesV1State({ lastPushAt: pushedAt });
    });
  }

  private resolveGamesV1OutboxRecordValues(
    identities: readonly GamesV1RecordIdentity[]
  ): Map<string, unknown> {
    const values = new Map<string, unknown>();
    if (identities.length === 0) {
      return values;
    }

    let linkedAccountsByKey: Map<string, LinkedGameAccount> | undefined;
    let openingShardsByKey: Map<string, StoredOpeningNodeEval[]> | undefined;

    for (const identity of identities) {
      const mapKey = gamesV1IdentityMapKey(identity);
      switch (identity.kind) {
        case "games_preferences": {
          values.set(
            mapKey,
            extractGamesV1Preferences(this.getSettings(), this.getMaiaSetupPreferences())
          );
          break;
        }
        case "linked_account": {
          if (!linkedAccountsByKey) {
            linkedAccountsByKey = new Map(
              this.listLinkedAccounts().map((acc) => [
                linkedAccountEntityKey(acc.platform, acc.username),
                acc
              ])
            );
          }
          const account = linkedAccountsByKey.get(identity.entityKey);
          if (account) {
            values.set(mapKey, account);
          }
          break;
        }
        case "imported_game": {
          const game = this.getImportedGame(identity.entityKey);
          if (game) {
            values.set(mapKey, {
              game,
              plyEvals: this.listGamePlyEvaluations(game.id)
            } satisfies GamesV1ImportedGameBundle);
          }
          break;
        }
        case "user_puzzle": {
          const puzzle = this.getUserPuzzle(identity.entityKey);
          if (puzzle) {
            values.set(mapKey, puzzle);
          }
          break;
        }
        case "opening_puzzle": {
          const puzzle = this.getOpeningPuzzle(identity.entityKey);
          if (puzzle) {
            values.set(mapKey, puzzle);
          }
          break;
        }
        case "opening_eval_shard": {
          if (!openingShardsByKey) {
            openingShardsByKey = groupOpeningNodeEvalsByShard(this.listOpeningNodeEvals());
          }
          const evals = openingShardsByKey.get(identity.entityKey);
          if (evals && evals.length > 0) {
            values.set(mapKey, {
              shardKey: identity.entityKey,
              evals
            } satisfies GamesV1OpeningEvalShard);
          }
          break;
        }
        case "opening_triage": {
          const decision = this.getOpeningTriageDecision(identity.entityKey);
          if (decision) {
            values.set(mapKey, decision);
          }
          break;
        }
        case "ug_attempt": {
          const attempt = this.attemptById(identity.entityKey);
          if (attempt && isUserGamePuzzleId(attempt.puzzleId)) {
            values.set(mapKey, attempt);
          }
          break;
        }
        case "ug_review_schedule": {
          const [puzzleId, mode, ratingKey] = identity.entityKey.split("\u001f");
          if (
            puzzleId &&
            (mode === "standard" || mode === "custom" || mode === "arrow_duel") &&
            ratingKey !== undefined &&
            isUserGamePuzzleId(puzzleId)
          ) {
            const context: ReviewContext = { puzzleId, mode, ratingKey };
            const scheduled = this.getReviewQueueState(context);
            if (scheduled) {
              values.set(mapKey, {
                kind: "scheduled",
                review: exportReviewQueueState(scheduled)
              });
            } else {
              const removal = this.getReviewRemoval(context);
              if (removal) {
                values.set(mapKey, { kind: "removed", removal });
              }
            }
          }
          break;
        }
        case "ug_rating": {
          const sep = identity.entityKey.lastIndexOf("\u001f");
          if (sep > 0) {
            const key = identity.entityKey.slice(0, sep);
            const generation = Number(identity.entityKey.slice(sep + 1));
            if (isUserGameRatingKey(key) && Number.isInteger(generation)) {
              const rating = this.getRatingGeneration(key, generation);
              if (rating) {
                values.set(mapKey, rating);
              }
            }
          }
          break;
        }
        case "maia_rated_game": {
          const row = this.db
            .prepare(
              `SELECT game_id, time_class, played_at, outcome, opponent_rating, initial_rating_anchor
               FROM maia_rated_games
               WHERE game_id = ?`
            )
            .get(identity.entityKey) as
            | {
                game_id: string;
                time_class: MaiaTimeClass;
                played_at: string;
                outcome: "win" | "loss" | "draw";
                opponent_rating: number;
                initial_rating_anchor: number | null;
              }
            | undefined;
          if (row) {
            values.set(mapKey, {
              gameId: row.game_id,
              timeClass: row.time_class,
              playedAt: row.played_at,
              outcome: row.outcome,
              opponentRating: row.opponent_rating,
              ...(row.initial_rating_anchor === null
                ? {}
                : { initialRatingAnchor: row.initial_rating_anchor })
            } satisfies MaiaRatedGameRecord);
          }
          break;
        }
        case "maia_rating_anchor": {
          const anchor = this.getMaiaRatingAnchor(identity.entityKey as MaiaTimeClass);
          if (anchor) {
            values.set(mapKey, anchor);
          }
          break;
        }
      }
    }

    return values;
  }

  private readGamesV1SyncedHashes(): Map<string, string> {
    const rows = this.db
      .prepare("SELECT kind, entity_key, content_hash FROM games_v1_synced_hashes")
      .all() as Array<{ kind: GamesV1RecordIdentity["kind"]; entity_key: string; content_hash: string }>;
    const map = new Map<string, string>();
    for (const row of rows) {
      map.set(gamesV1IdentityMapKey({ kind: row.kind, entityKey: row.entity_key }), row.content_hash);
    }
    return map;
  }

  private writeGamesV1SyncedHashes(
    updates: ReadonlyMap<string, string>,
    deletes?: readonly string[]
  ): void {
    this.transaction(() => {
      const upsert = this.db.prepare(
        `INSERT INTO games_v1_synced_hashes (kind, entity_key, content_hash)
         VALUES (?, ?, ?)
         ON CONFLICT(kind, entity_key) DO UPDATE SET content_hash = excluded.content_hash`
      );
      for (const [mapKey, hash] of updates) {
        const sep = mapKey.indexOf("\u0000");
        if (sep <= 0) continue;
        upsert.run(mapKey.slice(0, sep), mapKey.slice(sep + 1), hash);
      }
      if (deletes && deletes.length > 0) {
        const del = this.db.prepare(
          "DELETE FROM games_v1_synced_hashes WHERE kind = ? AND entity_key = ?"
        );
        for (const mapKey of deletes) {
          const sep = mapKey.indexOf("\u0000");
          if (sep <= 0) continue;
          del.run(mapKey.slice(0, sep), mapKey.slice(sep + 1));
        }
      }
    });
  }

  private listGamesV1Tombstones(): GamesV1Tombstone[] {
    const rows = this.db
      .prepare("SELECT kind, entity_key, deleted_at FROM games_v1_tombstones")
      .all() as Array<{ kind: GamesV1RecordIdentity["kind"]; entity_key: string; deleted_at: string }>;
    return rows.map((row) => ({
      kind: row.kind,
      entityKey: row.entity_key,
      deletedAt: row.deleted_at
    }));
  }

  private recordGamesV1Tombstones(tombstones: readonly GamesV1Tombstone[]): void {
    if (tombstones.length === 0) {
      return;
    }
    const upsert = this.db.prepare(
      `INSERT INTO games_v1_tombstones (kind, entity_key, deleted_at)
       VALUES (?, ?, ?)
       ON CONFLICT(kind, entity_key) DO UPDATE SET
         deleted_at = CASE
           WHEN excluded.deleted_at > games_v1_tombstones.deleted_at THEN excluded.deleted_at
           ELSE games_v1_tombstones.deleted_at
         END`
    );
    for (const t of tombstones) {
      upsert.run(t.kind, t.entityKey, t.deletedAt);
    }
  }

  private clearGamesV1Tombstone(identity: GamesV1RecordIdentity): void {
    this.db
      .prepare("DELETE FROM games_v1_tombstones WHERE kind = ? AND entity_key = ?")
      .run(identity.kind, identity.entityKey);
  }

  private exportGamesV1Snapshot(): GamesV1LocalSnapshot {
    const allExported = this.exportLocalData();
    const plyRows = this.db
      .prepare("SELECT * FROM game_ply_evals ORDER BY game_id ASC, ply ASC")
      .all() as GamePlyEvalRow[];
    const plyEvalsByGameId = new Map<string, StoredGamePlyEval[]>();
    for (const row of plyRows) {
      const bucket = plyEvalsByGameId.get(row.game_id);
      const mapped = gamePlyEvalFromRow(row);
      if (bucket) {
        bucket.push(mapped);
      } else {
        plyEvalsByGameId.set(row.game_id, [mapped]);
      }
    }
    return {
      settings: this.getSettings(),
      maiaSetup: this.getMaiaSetupPreferences(),
      linkedAccounts: this.listLinkedAccounts(),
      importedGames: this.listImportedGames().map((game) => ({
        game,
        plyEvals: plyEvalsByGameId.get(game.id) ?? []
      })),
      userPuzzles: this.listUserPuzzles({ includeArchived: true }),
      openingPuzzles: this.listOpeningPuzzles({ includeArchived: true }),
      openingNodeEvals: this.listOpeningNodeEvals(),
      openingTriageDecisions: this.listOpeningTriageDecisions(),
      ugAttempts: allExported.attempts.filter((a) => isUserGamePuzzleId(a.puzzleId)),
      ugReviewQueue: allExported.reviewQueue.filter((r) => isUserGamePuzzleId(r.puzzleId)),
      ugReviewRemovals: (allExported.reviewRemovals ?? []).filter((r) =>
        isUserGamePuzzleId(r.puzzleId)
      ),
      ugRatings: allExported.ratings.filter((r) => isUserGameRatingKey(r.key)),
      maiaRatedGames: this.listMaiaRatedGames(),
      maiaRatingAnchors: this.listMaiaRatingAnchors()
    };
  }

  private applyGamesV1RemoteBatchInternal(
    batch: GamesV1RemoteMergeBatch,
    statePatch: GamesV1StatePatch,
    syncedHashUpdates: ReadonlyMap<string, string>
  ): GamesV1ApplyResult {
    return this.transaction(() => {
      let outcome: ReturnType<typeof applyGamesV1BatchToTarget>;
      let anyOpeningInputsChanged = false;
      this.gamesV1OutboxSuppressed = true;
      try {
        let openingShardsByKey: Map<string, Map<string, StoredOpeningNodeEval>> | undefined;
        let upsertImportedGameStmt: ReturnType<typeof this.db.prepare> | undefined;
        let deleteOpeningGameMovesStmt: ReturnType<typeof this.db.prepare> | undefined;
        let upsertUserPuzzleStmt: ReturnType<typeof this.db.prepare> | undefined;
        let countActiveUserPuzzlesStmt: ReturnType<typeof this.db.prepare> | undefined;
        let updateGamePuzzleCountStmt: ReturnType<typeof this.db.prepare> | undefined;
        outcome = applyGamesV1BatchToTarget(
          {
            getSettings: () => this.getSettings(),
            saveSettings: (settings) => this.saveSettings(settings),
            getMaiaSetupPreferences: () => this.getMaiaSetupPreferences(),
            saveMaiaSetupPreferences: (prefs) => this.saveMaiaSetupPreferences(prefs),
            listLinkedAccounts: () => this.listLinkedAccounts(),
            upsertSyncedLinkedAccount: (account) => {
              this.db
                .prepare(
                  `INSERT INTO linked_accounts (platform, username, last_synced_at, created_at)
                   VALUES (?, ?, ?, ?)
                   ON CONFLICT(platform, username) DO UPDATE SET
                     username = excluded.username,
                     last_synced_at = excluded.last_synced_at,
                     created_at = excluded.created_at`
                )
                .run(
                  account.platform,
                  account.username.trim(),
                  account.lastSyncedAt ?? null,
                  account.createdAt
                );
            },
            removeLinkedAccountWithoutTombstone: (platform, username) => {
              this.db
                .prepare("DELETE FROM linked_accounts WHERE platform = ? AND username = ?")
                .run(platform, username.trim());
            },
            getImportedGame: (gameId) => this.getImportedGame(gameId),
            listGamePlyEvaluations: (gameId) => this.listGamePlyEvaluations(gameId),
            upsertSyncedImportedGameBundle: (bundle: GamesV1ImportedGameBundle) => {
              const g = bundle.game;
              const prev = this.getImportedGame(g.id);
              const openingInputsChanged =
                !prev ||
                prev.pgn !== g.pgn ||
                prev.platform !== g.platform ||
                prev.username !== g.username ||
                prev.userColor !== g.userColor ||
                prev.winner !== g.winner ||
                prev.playedAt !== g.playedAt ||
                prev.opening !== g.opening ||
                prev.eco !== g.eco ||
                prev.timeClass !== g.timeClass ||
                prev.white.rating !== g.white.rating ||
                prev.black.rating !== g.black.rating ||
                Boolean(prev.white.isAi) !== Boolean(g.white.isAi) ||
                Boolean(prev.black.isAi) !== Boolean(g.black.isAi);
              upsertImportedGameStmt ??= this.db.prepare(
                `INSERT INTO imported_games (
                    id, platform, username, user_color, played_at, time_control, time_class, rated,
                    url, white_username, white_rating, white_is_ai, black_username, black_rating,
                    black_is_ai, winner, termination, eco, opening, pgn,
                    analysis_status, analysis_checkpoint_ply, white_accuracy, black_accuracy,
                    puzzle_count, created_at, updated_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(id) DO UPDATE SET
                    platform = excluded.platform,
                    username = excluded.username,
                    user_color = excluded.user_color,
                    played_at = excluded.played_at,
                    time_control = excluded.time_control,
                    time_class = excluded.time_class,
                    rated = excluded.rated,
                    url = excluded.url,
                    white_username = excluded.white_username,
                    white_rating = excluded.white_rating,
                    white_is_ai = excluded.white_is_ai,
                    black_username = excluded.black_username,
                    black_rating = excluded.black_rating,
                    black_is_ai = excluded.black_is_ai,
                    winner = excluded.winner,
                    termination = excluded.termination,
                    eco = excluded.eco,
                    opening = excluded.opening,
                    pgn = excluded.pgn,
                    analysis_status = excluded.analysis_status,
                    analysis_checkpoint_ply = excluded.analysis_checkpoint_ply,
                    white_accuracy = excluded.white_accuracy,
                    black_accuracy = excluded.black_accuracy,
                    puzzle_count = excluded.puzzle_count,
                    created_at = excluded.created_at,
                    updated_at = excluded.updated_at`
              );
              upsertImportedGameStmt.run(
                g.id,
                g.platform,
                g.username ?? null,
                g.userColor,
                g.playedAt,
                g.timeControl ?? null,
                g.timeClass,
                boolToInt(g.rated),
                g.url ?? null,
                g.white.username,
                g.white.rating ?? null,
                boolToInt(g.white.isAi ?? false),
                g.black.username,
                g.black.rating ?? null,
                boolToInt(g.black.isAi ?? false),
                g.winner ?? null,
                g.termination ?? null,
                g.eco ?? null,
                g.opening ?? null,
                g.pgn,
                g.analysisStatus,
                g.analysisCheckpointPly,
                g.whiteAccuracy ?? null,
                g.blackAccuracy ?? null,
                g.puzzleCount,
                g.createdAt,
                g.updatedAt
              );
              if (openingInputsChanged) {
                deleteOpeningGameMovesStmt ??= this.db.prepare(
                  "DELETE FROM opening_game_moves WHERE game_id = ?"
                );
                deleteOpeningGameMovesStmt.run(g.id);
                anyOpeningInputsChanged = true;
                this.gamesV1MutationVersions.games += 1;
              }
              if (bundle.plyEvals.length > 0) {
                this.saveGamePlyEvaluations(g.id, bundle.plyEvals, {
                  analysisStatus: g.analysisStatus,
                  analysisCheckpointPly: g.analysisCheckpointPly,
                  ...(g.whiteAccuracy === undefined ? {} : { whiteAccuracy: g.whiteAccuracy }),
                  ...(g.blackAccuracy === undefined ? {} : { blackAccuracy: g.blackAccuracy }),
                  updatedAt: g.updatedAt
                });
              }
            },
            deleteImportedGameWithoutTombstone: (gameId) => {
              this.deleteImportedGameRows(gameId);
            },
            getUserPuzzle: (puzzleId) => this.getUserPuzzle(puzzleId),
            getUserPuzzlesByIds: (puzzleIds) => {
              const out = new Map<string, StoredUserPuzzle>();
              if (puzzleIds.length === 0) return out;
              for (let start = 0; start < puzzleIds.length; start += MAX_SQL_ID_FILTER_VALUES) {
                const slice = puzzleIds.slice(start, start + MAX_SQL_ID_FILTER_VALUES);
                const placeholders = slice.map(() => "?").join(", ");
                const rows = this.db
                  .prepare(`SELECT * FROM user_puzzles WHERE id IN (${placeholders})`)
                  .all(...slice) as UserPuzzleRow[];
                for (const row of rows) {
                  const decoded = userPuzzleFromRow(row);
                  out.set(decoded.id, decoded);
                }
              }
              return out;
            },
            listUserPuzzlesForGame: (gameId) =>
              this.listUserPuzzles({ gameId, includeArchived: true }),
            upsertSyncedUserPuzzle: (stored) => {
              upsertUserPuzzleStmt ??= this.db.prepare(
                `INSERT INTO user_puzzles (
                    id, game_id, game_ply, game_move_number, puzzle_kind, game_moment_kind,
                    initial_fen, solution_moves_json, stockfish_eval, stockfish_best_move,
                    stockfish_eval_after_first_move, punishment_line_json, themes_json,
                    rating, rating_source, opponent_name, played_at, time_class, clock_remaining_sec,
                    time_spent_sec, caliber_score, created_at, archived, archive_reason, content_revision
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(id) DO UPDATE SET
                    game_id = excluded.game_id,
                    game_ply = excluded.game_ply,
                    game_move_number = excluded.game_move_number,
                    puzzle_kind = excluded.puzzle_kind,
                    game_moment_kind = excluded.game_moment_kind,
                    initial_fen = excluded.initial_fen,
                    solution_moves_json = excluded.solution_moves_json,
                    stockfish_eval = excluded.stockfish_eval,
                    stockfish_best_move = excluded.stockfish_best_move,
                    stockfish_eval_after_first_move = excluded.stockfish_eval_after_first_move,
                    punishment_line_json = excluded.punishment_line_json,
                    themes_json = excluded.themes_json,
                    rating = excluded.rating,
                    rating_source = excluded.rating_source,
                    opponent_name = excluded.opponent_name,
                    played_at = excluded.played_at,
                    time_class = excluded.time_class,
                    clock_remaining_sec = excluded.clock_remaining_sec,
                    time_spent_sec = excluded.time_spent_sec,
                    caliber_score = excluded.caliber_score,
                    created_at = excluded.created_at,
                    archived = excluded.archived,
                    archive_reason = excluded.archive_reason,
                    content_revision = excluded.content_revision`
              );
              upsertUserPuzzleStmt.run(
                stored.id,
                stored.gameId,
                stored.gamePly,
                stored.gameMoveNumber,
                stored.puzzleKind,
                stored.momentKind,
                stored.initialFen,
                JSON.stringify(stored.solutionMoves),
                stored.stockfishEval ?? null,
                stored.stockfishBestMove ?? null,
                stored.stockfishEvalAfterFirstMove ?? null,
                stored.punishmentLine === undefined ? null : JSON.stringify(stored.punishmentLine),
                JSON.stringify(stored.themes),
                stored.rating,
                stored.ratingSource ?? null,
                stored.opponentName ?? null,
                stored.playedAt ?? null,
                stored.timeClass ?? null,
                stored.clockRemainingSec ?? null,
                stored.timeSpentSec ?? null,
                stored.caliberScore ?? null,
                stored.createdAt,
                boolToInt(stored.archived),
                stored.archived ? (stored.archiveReason ?? "user") : null,
                stored.contentRevision ?? 1
              );
              this.seedPuzzles([storedUserPuzzleToPuzzle(stored)]);
              this.gamesV1MutationVersions.userPuzzles += 1;
            },
            deleteSyncedUserPuzzle: (puzzleId) => {
              this.db.prepare("DELETE FROM review_queue WHERE puzzle_id = ?").run(puzzleId);
              this.db.prepare("DELETE FROM user_puzzles WHERE id = ?").run(puzzleId);
              this.deleteUnreferencedUserPuzzleCacheRow(puzzleId);
              this.gamesV1MutationVersions.userPuzzles += 1;
            },
            getOpeningPuzzle: (puzzleId) => this.getOpeningPuzzle(puzzleId),
            getOpeningPuzzlesByIds: (puzzleIds) => {
              const out = new Map<string, StoredOpeningPuzzle>();
              if (puzzleIds.length === 0) return out;
              for (let start = 0; start < puzzleIds.length; start += MAX_SQL_ID_FILTER_VALUES) {
                const slice = puzzleIds.slice(start, start + MAX_SQL_ID_FILTER_VALUES);
                const placeholders = slice.map(() => "?").join(", ");
                const rows = this.db
                  .prepare(`SELECT * FROM opening_puzzles WHERE id IN (${placeholders})`)
                  .all(...slice) as Record<string, unknown>[];
                for (const row of rows) {
                  const decoded = decodeOpeningPuzzleRow(row);
                  if (decoded) {
                    out.set(decoded.id, decoded);
                  }
                }
              }
              return out;
            },
            upsertSyncedOpeningPuzzle: (stored) => {
              this.upsertOpeningPuzzle(stored);
            },
            deleteSyncedOpeningPuzzle: (puzzleId) => {
              this.db.prepare("DELETE FROM review_queue WHERE puzzle_id = ?").run(puzzleId);
              this.db.prepare("DELETE FROM opening_puzzles WHERE id = ?").run(puzzleId);
              this.deleteUnreferencedUserPuzzleCacheRow(puzzleId);
            },
            listOpeningNodeEvalsForShard: (shardKey) => {
              if (!openingShardsByKey) {
                openingShardsByKey = new Map();
                for (const item of this.listOpeningNodeEvals()) {
                  const key = openingEvalShardKey(item.fenKey);
                  let shardMap = openingShardsByKey.get(key);
                  if (!shardMap) {
                    shardMap = new Map();
                    openingShardsByKey.set(key, shardMap);
                  }
                  shardMap.set(item.fenKey, item);
                }
              }
              const shardMap = openingShardsByKey.get(shardKey);
              return shardMap ? [...shardMap.values()] : [];
            },
            upsertSyncedOpeningNodeEval: (record) => {
              this.upsertOpeningNodeEval(record);
              if (openingShardsByKey) {
                const shardKey = openingEvalShardKey(record.fenKey);
                let shardMap = openingShardsByKey.get(shardKey);
                if (!shardMap) {
                  shardMap = new Map();
                  openingShardsByKey.set(shardKey, shardMap);
                }
                shardMap.set(record.fenKey, record);
              }
            },
            getOpeningTriageDecision: (decisionKey) => this.getOpeningTriageDecision(decisionKey),
            listOpeningTriageDecisions: () => this.listOpeningTriageDecisions(),
            upsertSyncedOpeningTriageDecision: (record) => {
              this.upsertOpeningTriageDecision(record);
            },
            listUserGameReviewQueueStates: (puzzleIds) => {
              if (puzzleIds) {
                const filtered = puzzleIds.filter((id) => isUserGamePuzzleId(id));
                if (filtered.length === 0) {
                  return [];
                }
                const out: ReviewQueueState[] = [];
                for (let start = 0; start < filtered.length; start += MAX_SQL_ID_FILTER_VALUES) {
                  const slice = filtered.slice(start, start + MAX_SQL_ID_FILTER_VALUES);
                  const placeholders = slice.map(() => "?").join(", ");
                  const rows = this.db
                    .prepare(
                      `SELECT * FROM review_queue
                       WHERE puzzle_id IN (${placeholders})`
                    )
                    .all(...slice) as ReviewRow[];
                  for (const row of rows) {
                    out.push(reviewFromRow(row));
                  }
                }
                return out;
              }
              const rows = this.db
                .prepare("SELECT * FROM review_queue WHERE puzzle_id LIKE 'ug_%'")
                .all() as ReviewRow[];
              return rows.map(reviewFromRow);
            },
            removeSyncedReviewSchedule: (context, removedAtIso) => {
              this.removeReview(context, removedAtIso);
            },
            migrateSyncedDuplicateReview: (loser, winner, nowIso) =>
              this.migrateUserPuzzleReviews([loser], winner, nowIso),
            reconcileImportedGamePuzzleCount: (gameId) => {
              const existingGame = this.getImportedGame(gameId);
              if (!existingGame) {
                return false;
              }
              countActiveUserPuzzlesStmt ??= this.db.prepare(
                "SELECT COUNT(*) AS count FROM user_puzzles WHERE game_id = ? AND archived = 0"
              );
              const countRow = countActiveUserPuzzlesStmt.get(gameId) as { count: number };
              if (countRow.count === existingGame.puzzleCount) {
                return false;
              }
              updateGamePuzzleCountStmt ??= this.db.prepare(
                "UPDATE imported_games SET puzzle_count = ? WHERE id = ?"
              );
              updateGamePuzzleCountStmt.run(countRow.count, gameId);
              return true;
            },
            importSyncedUserGameProgress: ({ attempts, reviewQueue, reviewRemovals, ratings }) => {
              const res = this.importLocalData({
                schemaVersion: 1,
                settings: this.getSettings(),
                ratings,
                attempts,
                reviewQueue,
                reviewRemovals,
                sprintSessions: [],
                practiceRuns: []
              });
              return { attempts: res.attempts, reviewQueue: res.reviewQueue };
            },
            listMaiaRatedGames: (tc) => this.listMaiaRatedGames(tc),
            upsertMaiaRatedGame: (record) => this.upsertMaiaRatedGame(record),
            getMaiaRatingAnchor: (tc) => this.getMaiaRatingAnchor(tc),
            saveMaiaRatingAnchor: (anchor) => this.saveMaiaRatingAnchor(anchor),
            getMaiaRating: (tc) => this.getMaiaRating(tc),
            saveMaiaRating: (record) => this.saveMaiaRating(record),
            recordTombstones: (tombstones) => this.recordGamesV1Tombstones(tombstones),
            clearTombstone: (identity) => this.clearGamesV1Tombstone(identity),
            listTombstones: () => this.listGamesV1Tombstones()
          },
          batch,
          statePatch.lastPullAt ?? new Date().toISOString()
        );
      } finally {
        this.gamesV1OutboxSuppressed = false;
      }
      if (anyOpeningInputsChanged) {
        this.db.prepare("DELETE FROM opening_repertoire_cache").run();
      }
      if (outcome.restage.length > 0) {
        this.stageGamesV1Outbox(outcome.restage, statePatch.lastPullAt ?? new Date().toISOString());
      }
      if (syncedHashUpdates.size > 0) {
        this.writeGamesV1SyncedHashes(syncedHashUpdates);
      }
      this.writeGamesV1State(statePatch);
      return outcome.applied;
    });
  }

  getMaiaSetupPreferences(): MaiaSetupPreferences {
    const row = this.db
      .prepare(
        `SELECT time_control_json, rated, opponent_rating, color_preference, thinking_pace
         FROM maia_preferences
         WHERE singleton_id = 1`
      )
      .get() as
      | {
          time_control_json: string;
          rated: number;
          opponent_rating: number;
          color_preference: string;
          thinking_pace: string;
        }
      | undefined;
    if (!row) {
      return normalizeMaiaSetupPreferences(DEFAULT_MAIA_SETUP_PREFERENCES);
    }
    try {
      const parsedTimeControl = JSON.parse(row.time_control_json) as MaiaSetupPreferences["timeControl"];
      return normalizeMaiaSetupPreferences({
        timeControl: parsedTimeControl,
        rated: row.rated !== 0,
        opponentRating: row.opponent_rating,
        colorPreference: row.color_preference as MaiaSetupPreferences["colorPreference"],
        thinkingPace: row.thinking_pace as MaiaSetupPreferences["thinkingPace"]
      });
    } catch {
      return normalizeMaiaSetupPreferences(DEFAULT_MAIA_SETUP_PREFERENCES);
    }
  }

  saveMaiaSetupPreferences(preferences: MaiaSetupPreferences): void {
    const normalized = normalizeMaiaSetupPreferences(preferences);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maia_preferences (
          singleton_id,
          time_control_json,
          rated,
          opponent_rating,
          color_preference,
          thinking_pace,
          updated_at
        ) VALUES (1, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        JSON.stringify(normalized.timeControl),
        boolToInt(normalized.rated),
        normalized.opponentRating,
        normalized.colorPreference,
        normalized.thinkingPace,
        new Date().toISOString()
      );
    this.stageGamesV1LocalMutation([{ kind: "games_preferences", entityKey: "default" }]);
  }

  getActiveMaiaGame(): MaiaGameState | undefined {
    const row = this.db
      .prepare("SELECT state_json FROM maia_active_game WHERE singleton_id = 1")
      .get() as { state_json: string } | undefined;
    if (!row?.state_json) {
      return undefined;
    }
    try {
      return JSON.parse(row.state_json) as MaiaGameState;
    } catch {
      return undefined;
    }
  }

  saveActiveMaiaGame(state: MaiaGameState): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO maia_active_game (singleton_id, state_json, updated_at)
         VALUES (1, ?, ?)`
      )
      .run(JSON.stringify(state), new Date().toISOString());
  }

  clearActiveMaiaGame(): void {
    this.db.prepare("DELETE FROM maia_active_game WHERE singleton_id = 1").run();
  }

  getOpeningNodeEval(fenKey: string): StoredOpeningNodeEval | undefined {
    const row = this.db
      .prepare(
        `SELECT fen_key, depth, requested_multipv, lines_json, maia_rating_band, maia_move_probs_json, maia_full_legal, maia_updated_at, updated_at
         FROM opening_node_evals
         WHERE fen_key = ?`
      )
      .get(fenKey) as Record<string, unknown> | undefined;
    return row ? decodeOpeningNodeEvalRow(row) : undefined;
  }

  listOpeningNodeEvals(fenKeys?: readonly string[]): StoredOpeningNodeEval[] {
    if (fenKeys === undefined) {
      const rows = this.db
        .prepare(
          `SELECT fen_key, depth, requested_multipv, lines_json, maia_rating_band, maia_move_probs_json, maia_full_legal, maia_updated_at, updated_at
           FROM opening_node_evals
           ORDER BY fen_key ASC`
        )
        .all() as Record<string, unknown>[];
      const results: StoredOpeningNodeEval[] = [];
      for (const row of rows) {
        const decoded = decodeOpeningNodeEvalRow(row);
        if (decoded) results.push(decoded);
      }
      return results;
    }
    if (fenKeys.length === 0) {
      return [];
    }
    const uniqueKeys = [...new Set(fenKeys)];
    const results: StoredOpeningNodeEval[] = [];
    for (let i = 0; i < uniqueKeys.length; i += MAX_SQL_ID_FILTER_VALUES) {
      const chunk = uniqueKeys.slice(i, i + MAX_SQL_ID_FILTER_VALUES);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = this.db
        .prepare(
          `SELECT fen_key, depth, requested_multipv, lines_json, maia_rating_band, maia_move_probs_json, maia_full_legal, maia_updated_at, updated_at
           FROM opening_node_evals
           WHERE fen_key IN (${placeholders})
           ORDER BY fen_key ASC`
        )
        .all(...chunk) as Record<string, unknown>[];
      for (const row of rows) {
        const decoded = decodeOpeningNodeEvalRow(row);
        if (decoded) results.push(decoded);
      }
    }
    return results.sort((a, b) => a.fenKey.localeCompare(b.fenKey));
  }

  upsertOpeningNodeEval(record: StoredOpeningNodeEval): void {
    this.upsertOpeningNodeEvals([record]);
  }

  upsertOpeningNodeEvals(records: readonly StoredOpeningNodeEval[]): void {
    if (records.length === 0) {
      return;
    }
    this.transaction(() => {
      const stmt = this.db.prepare(
        `INSERT OR REPLACE INTO opening_node_evals (
           fen_key, depth, requested_multipv, lines_json, maia_rating_band, maia_move_probs_json, maia_full_legal, maia_updated_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const shardKeys = new Set<string>();
      let latestUpdatedAt = records[0]!.updatedAt;
      for (const record of records) {
        stmt.run(
          record.fenKey,
          Math.max(0, Math.round(record.depth)),
          record.requestedMultiPv !== undefined ? Math.max(1, Math.round(record.requestedMultiPv)) : null,
          JSON.stringify(record.lines),
          record.maiaRatingBand ?? null,
          record.maiaMoveProbabilities ? JSON.stringify(record.maiaMoveProbabilities) : null,
          record.maiaFullLegal ? 1 : 0,
          record.maiaUpdatedAt ?? null,
          record.updatedAt
        );
        shardKeys.add(openingEvalShardKey(record.fenKey));
        if (record.updatedAt > latestUpdatedAt) {
          latestUpdatedAt = record.updatedAt;
        }
      }
      this.db.prepare("DELETE FROM opening_repertoire_cache").run();
      this.stageGamesV1LocalMutation(
        [...shardKeys].map((entityKey) => ({ kind: "opening_eval_shard" as const, entityKey })),
        latestUpdatedAt
      );
      this.gamesV1MutationVersions.openingEvals += 1;
    });
  }

  deleteOpeningNodeEvals(): void {
    this.db.prepare("DELETE FROM opening_node_evals").run();
    this.db.prepare("DELETE FROM opening_repertoire_cache").run();
    this.gamesV1MutationVersions.openingEvals += 1;
  }

  upsertOpeningPuzzle(record: StoredOpeningPuzzle): StoredOpeningPuzzle {
    return this.transaction(() => {
      const existing = this.getOpeningPuzzle(record.id);
      const themes = record.themes.includes("opening")
        ? [...record.themes]
        : ["opening", ...record.themes];
      const stored: StoredOpeningPuzzle = {
        ...record,
        themes,
        createdAt: existing?.createdAt ?? record.createdAt,
        updatedAt: record.updatedAt
      };
      this.db
        .prepare(
          `INSERT INTO opening_puzzles (
            id, fen_key, color, ply, move_number, puzzle_kind, initial_fen,
            solution_moves_json, stockfish_eval, stockfish_best_move,
            stockfish_eval_after_first_move, punishment_line_json, themes_json,
            rating, caliber_score, canonical_line, sample_game_id,
            created_at, updated_at, archived
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            fen_key = excluded.fen_key,
            color = excluded.color,
            ply = excluded.ply,
            move_number = excluded.move_number,
            puzzle_kind = excluded.puzzle_kind,
            initial_fen = excluded.initial_fen,
            solution_moves_json = excluded.solution_moves_json,
            stockfish_eval = excluded.stockfish_eval,
            stockfish_best_move = excluded.stockfish_best_move,
            stockfish_eval_after_first_move = excluded.stockfish_eval_after_first_move,
            punishment_line_json = excluded.punishment_line_json,
            themes_json = excluded.themes_json,
            rating = excluded.rating,
            caliber_score = excluded.caliber_score,
            canonical_line = excluded.canonical_line,
            sample_game_id = excluded.sample_game_id,
            updated_at = excluded.updated_at,
            archived = excluded.archived`
        )
        .run(
          stored.id,
          stored.fenKey,
          stored.color,
          stored.ply,
          stored.moveNumber,
          stored.puzzleKind,
          stored.initialFen,
          JSON.stringify(stored.solutionMoves),
          stored.stockfishEval ?? null,
          stored.stockfishBestMove ?? null,
          stored.stockfishEvalAfterFirstMove ?? null,
          stored.punishmentLine === undefined ? null : JSON.stringify(stored.punishmentLine),
          JSON.stringify(stored.themes),
          Math.round(stored.rating),
          stored.caliberScore ?? null,
          stored.canonicalLine ?? null,
          stored.sampleGameId ?? null,
          stored.createdAt,
          stored.updatedAt,
          boolToInt(stored.archived)
        );
      this.seedPuzzles([storedOpeningPuzzleToPuzzle(stored)]);
      this.clearGamesV1Tombstone({ kind: "opening_puzzle", entityKey: stored.id });
      this.stageGamesV1LocalMutation(
        [{ kind: "opening_puzzle", entityKey: stored.id }],
        stored.updatedAt
      );
      return stored;
    });
  }

  getOpeningPuzzle(puzzleId: string): StoredOpeningPuzzle | undefined {
    const row = this.db
      .prepare("SELECT * FROM opening_puzzles WHERE id = ?")
      .get(puzzleId) as Record<string, unknown> | undefined;
    return row ? decodeOpeningPuzzleRow(row) : undefined;
  }

  listOpeningPuzzles(filter?: OpeningPuzzleFilter): StoredOpeningPuzzle[] {
    const clauses: string[] = [];
    const params: SyncSqliteValue[] = [];
    if (!filter?.includeArchived) {
      clauses.push("archived = 0");
    }
    if (filter?.puzzleKind) {
      clauses.push("puzzle_kind = ?");
      params.push(filter.puzzleKind);
    }
    if (filter?.fenKey) {
      clauses.push("fen_key = ?");
      params.push(filter.fenKey);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(
        `SELECT * FROM opening_puzzles ${whereSql} ORDER BY updated_at DESC, created_at DESC, id ASC`
      )
      .all(...params) as Record<string, unknown>[];
    const decoded = rows
      .map(decodeOpeningPuzzleRow)
      .filter((item): item is StoredOpeningPuzzle => item !== undefined);
    if (filter?.themes && filter.themes.length > 0) {
      const wanted = new Set(filter.themes);
      return decoded.filter((item) => item.themes.some((t) => wanted.has(t)));
    }
    return decoded;
  }

  countOpeningPuzzles(filter?: OpeningPuzzleFilter): number {
    if (filter?.themes && filter.themes.length > 0) {
      return this.listOpeningPuzzles(filter).length;
    }
    const clauses: string[] = [];
    const params: SyncSqliteValue[] = [];
    if (!filter?.includeArchived) {
      clauses.push("archived = 0");
    }
    if (filter?.puzzleKind) {
      clauses.push("puzzle_kind = ?");
      params.push(filter.puzzleKind);
    }
    if (filter?.fenKey) {
      clauses.push("fen_key = ?");
      params.push(filter.fenKey);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const row = this.db
      .prepare(`SELECT COUNT(*) AS count FROM opening_puzzles ${whereSql}`)
      .get(...params) as { count: number } | undefined;
    return row?.count ?? 0;
  }

  archiveOpeningPuzzle(puzzleId: string, archived = true): void {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare("UPDATE opening_puzzles SET archived = ?, updated_at = ? WHERE id = ?")
      .run(boolToInt(archived), updatedAt, puzzleId);
    this.stageGamesV1LocalMutation([{ kind: "opening_puzzle", entityKey: puzzleId }], updatedAt);
  }

  listOpeningGameMoves(gameIds?: readonly string[]): StoredOpeningGameMoves[] {
    if (gameIds === undefined) {
      const rows = this.db
        .prepare(
          `SELECT game_id, pgn_signature, user_color, played_at_ms, outcome,
                  time_class, user_rating, eco, opening_name, moves_json, updated_at
           FROM opening_game_moves
           ORDER BY played_at_ms DESC, game_id DESC`
        )
        .all() as Record<string, unknown>[];
      const out: StoredOpeningGameMoves[] = [];
      for (const row of rows) {
        const decoded = decodeOpeningGameMovesRow(row);
        if (decoded) out.push(decoded);
      }
      return out;
    }
    if (gameIds.length === 0) {
      return [];
    }
    const uniqueIds = [...new Set(gameIds)];
    const out: StoredOpeningGameMoves[] = [];
    for (let i = 0; i < uniqueIds.length; i += MAX_SQL_ID_FILTER_VALUES) {
      const chunk = uniqueIds.slice(i, i + MAX_SQL_ID_FILTER_VALUES);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = this.db
        .prepare(
          `SELECT game_id, pgn_signature, user_color, played_at_ms, outcome,
                  time_class, user_rating, eco, opening_name, moves_json, updated_at
           FROM opening_game_moves
           WHERE game_id IN (${placeholders})`
        )
        .all(...chunk) as Record<string, unknown>[];
      for (const row of rows) {
        const decoded = decodeOpeningGameMovesRow(row);
        if (decoded) out.push(decoded);
      }
    }
    return out;
  }

  upsertOpeningGameMoves(records: readonly StoredOpeningGameMoves[]): void {
    if (records.length === 0) return;
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO opening_game_moves (
         game_id, pgn_signature, user_color, played_at_ms, outcome,
         time_class, user_rating, eco, opening_name, moves_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    this.transaction(() => {
      for (const record of records) {
        stmt.run(
          record.gameId,
          record.pgnSignature,
          record.userColor,
          Math.trunc(record.playedAtMs),
          record.outcome,
          record.timeClass ?? null,
          record.userRating !== undefined ? Math.round(record.userRating) : null,
          record.eco ?? null,
          record.openingName ?? null,
          encodeCompactOpeningMoves(record.moves),
          record.updatedAt
        );
      }
    });
  }

  deleteOpeningGameMoves(gameId?: string): void {
    if (gameId !== undefined) {
      this.db.prepare("DELETE FROM opening_game_moves WHERE game_id = ?").run(gameId);
      return;
    }
    this.db.prepare("DELETE FROM opening_game_moves").run();
  }

  getOpeningRepertoireCache(cacheKey: string): StoredOpeningRepertoireCache | undefined {
    const row = this.db
      .prepare(
        `SELECT cache_key, fingerprint, snapshot_json, updated_at
         FROM opening_repertoire_cache
         WHERE cache_key = ?`
      )
      .get(cacheKey) as Record<string, unknown> | undefined;
    if (
      !row ||
      typeof row.cache_key !== "string" ||
      typeof row.fingerprint !== "string" ||
      typeof row.snapshot_json !== "string" ||
      typeof row.updated_at !== "string"
    ) {
      return undefined;
    }
    return {
      cacheKey: row.cache_key,
      fingerprint: row.fingerprint,
      snapshotJson: row.snapshot_json,
      updatedAt: row.updated_at
    };
  }

  upsertOpeningRepertoireCache(record: StoredOpeningRepertoireCache): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO opening_repertoire_cache (
           cache_key, fingerprint, snapshot_json, updated_at
         ) VALUES (?, ?, ?, ?)`
      )
      .run(record.cacheKey, record.fingerprint, record.snapshotJson, record.updatedAt);
  }

  deleteOpeningRepertoireCache(): void {
    this.db.prepare("DELETE FROM opening_repertoire_cache").run();
  }

  getOpeningRepertoireFingerprint(): string {
    // Index-only queries: never touches imported_games.pgn blobs or updated_at
    // (so Batch Game Analysis ply saves never invalidate the opening snapshot cache).
    const gameCountRow = this.db
      .prepare("SELECT COUNT(*) AS count FROM imported_games")
      .get() as { count: number };
    const newestGameRow = this.db
      .prepare("SELECT played_at, id FROM imported_games ORDER BY played_at DESC, id DESC LIMIT 1")
      .get() as { played_at: string; id: string } | undefined;
    const oldestGameRow = this.db
      .prepare("SELECT played_at, id FROM imported_games ORDER BY played_at ASC, id ASC LIMIT 1")
      .get() as { played_at: string; id: string } | undefined;
    const evalCountRow = this.db
      .prepare("SELECT COUNT(*) AS count FROM opening_node_evals")
      .get() as { count: number };
    const newestEvalRow = this.db
      .prepare("SELECT updated_at FROM opening_node_evals ORDER BY updated_at DESC LIMIT 1")
      .get() as { updated_at: string } | undefined;
    const triageDigest = openingTriageDigestFor(this.listOpeningTriageDecisions());
    return [
      OPENING_REPERTOIRE_CACHE_VERSION,
      String(gameCountRow?.count ?? 0),
      newestGameRow ? `${newestGameRow.played_at}#${newestGameRow.id}` : "",
      oldestGameRow ? `${oldestGameRow.played_at}#${oldestGameRow.id}` : "",
      String(evalCountRow?.count ?? 0),
      newestEvalRow?.updated_at ?? "",
      triageDigest
    ].join("|");
  }

  getOpeningTriageDecision(decisionKey: string): StoredOpeningTriageDecision | undefined {
    const row = this.db
      .prepare(
        `SELECT decision_key, color, fen_key, move_uci, status, updated_at
         FROM opening_triage_decisions
         WHERE decision_key = ?`
      )
      .get(decisionKey) as Record<string, unknown> | undefined;
    return row ? decodeOpeningTriageDecisionRow(row) : undefined;
  }

  listOpeningTriageDecisions(): StoredOpeningTriageDecision[] {
    const rows = this.db
      .prepare(
        `SELECT decision_key, color, fen_key, move_uci, status, updated_at
         FROM opening_triage_decisions
         ORDER BY decision_key ASC`
      )
      .all() as Record<string, unknown>[];
    const results: StoredOpeningTriageDecision[] = [];
    for (const row of rows) {
      const decoded = decodeOpeningTriageDecisionRow(row);
      if (decoded) {
        results.push(decoded);
      }
    }
    return results;
  }

  upsertOpeningTriageDecision(record: StoredOpeningTriageDecision): void {
    this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO opening_triage_decisions (
             decision_key, color, fen_key, move_uci, status, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(decision_key) DO UPDATE SET
             color = excluded.color,
             fen_key = excluded.fen_key,
             move_uci = excluded.move_uci,
             status = excluded.status,
             updated_at = excluded.updated_at`
        )
        .run(
          record.decisionKey,
          record.color,
          record.fenKey,
          record.moveUci,
          record.status,
          record.updatedAt
        );
      this.db.prepare("DELETE FROM opening_repertoire_cache").run();
      this.stageGamesV1LocalMutation(
        [{ kind: "opening_triage", entityKey: record.decisionKey }],
        record.updatedAt
      );
      this.gamesV1MutationVersions.openingTriage += 1;
    });
  }

  private deleteUnreferencedUserPuzzleCacheRow(puzzleId: string): void {
    const referenced = this.db
      .prepare(
        `SELECT 1 FROM attempts WHERE puzzle_id = ?
         UNION ALL
         SELECT 1 FROM review_queue WHERE puzzle_id = ?
         UNION ALL
         SELECT 1 FROM review_events WHERE puzzle_id = ?
         UNION ALL
         SELECT 1 FROM review_schedule_removals WHERE puzzle_id = ?
         LIMIT 1`
      )
      .get(puzzleId, puzzleId, puzzleId, puzzleId);
    if (!referenced) {
      this.db.prepare("DELETE FROM puzzles WHERE id = ? AND source = 'user_game'").run(puzzleId);
    }
  }

  private saveReviewQueueState(state: ReviewQueueState): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO review_queue (
          puzzle_id,
          mode,
          rating_key,
          due_day,
          interval_days,
          review_count,
          success_streak,
          lapse_count,
          last_result,
          last_reviewed_at,
          enrolled_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        state.puzzleId,
        state.mode,
        state.ratingKey,
        state.dueDay,
        state.intervalDays,
        state.reviewCount,
        state.successStreak,
        state.lapseCount,
        state.lastResult,
        state.lastReviewedAt,
        state.enrolledAt ?? null
      );
    if (isUserGamePuzzleId(state.puzzleId)) {
      this.stageGamesV1LocalMutation(
        [
          {
            kind: "ug_review_schedule",
            entityKey: reviewEntityKey(state.puzzleId, state.mode, state.ratingKey)
          }
        ],
        state.lastReviewedAt ?? state.enrolledAt ?? new Date().toISOString()
      );
    }
  }

  listReviewRemovals(): ReviewScheduleRemoval[] {
    const rows = this.db
      .prepare("SELECT * FROM review_schedule_removals ORDER BY puzzle_id ASC, mode ASC, rating_key ASC")
      .all() as ReviewRemovalRow[];
    return rows.map(reviewRemovalFromRow);
  }

  private getReviewRemoval(context: ReviewContext): ReviewScheduleRemoval | undefined {
    const row = this.db
      .prepare("SELECT * FROM review_schedule_removals WHERE puzzle_id = ? AND mode = ? AND rating_key = ?")
      .get(context.puzzleId, context.mode, context.ratingKey) as ReviewRemovalRow | undefined;
    return row ? reviewRemovalFromRow(row) : undefined;
  }

  private saveReviewRemoval(removal: ReviewScheduleRemoval): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO review_schedule_removals (puzzle_id, mode, rating_key, removed_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(removal.puzzleId, removal.mode, removal.ratingKey, removal.removedAt);
    if (isUserGamePuzzleId(removal.puzzleId)) {
      this.stageGamesV1LocalMutation(
        [
          {
            kind: "ug_review_schedule",
            entityKey: reviewEntityKey(removal.puzzleId, removal.mode, removal.ratingKey)
          }
        ],
        removal.removedAt
      );
    }
  }

  private commitScheduledReview(review: ReviewQueueState): void {
    const removal = this.getReviewRemoval(review);
    if (removal) {
      const winner = preferredReviewScheduleChange(
        { kind: "removed", removal },
        { kind: "scheduled", review }
      );
      if (winner.kind !== "scheduled") {
        throw new Error("Review enrollment must occur after the latest Review removal");
      }
    }
    this.saveReviewQueueState(review);
    this.db
      .prepare("DELETE FROM review_schedule_removals WHERE puzzle_id = ? AND mode = ? AND rating_key = ?")
      .run(review.puzzleId, review.mode, review.ratingKey);
  }

  private applyReviewScheduleChange(incoming: ReviewScheduleChange): boolean {
    const context = reviewContextForChange(incoming);
    const localRemoval = this.getReviewRemoval(context);
    const localReview = this.getReviewQueueState(context);
    const local: ReviewScheduleChange | undefined = localRemoval
      ? { kind: "removed", removal: localRemoval }
      : localReview
        ? { kind: "scheduled", review: localReview }
        : undefined;
    const next = preferredReviewScheduleChange(local, incoming);
    if (sameReviewScheduleChange(local, next)) {
      return false;
    }
    if (next.kind === "scheduled") {
      this.saveReviewQueueState(next.review);
      this.db
        .prepare("DELETE FROM review_schedule_removals WHERE puzzle_id = ? AND mode = ? AND rating_key = ?")
        .run(context.puzzleId, context.mode, context.ratingKey);
    } else {
      this.saveReviewRemoval(next.removal);
      this.db
        .prepare("DELETE FROM review_queue WHERE puzzle_id = ? AND mode = ? AND rating_key = ?")
        .run(context.puzzleId, context.mode, context.ratingKey);
    }
    return true;
  }

  private selectHistoryAttempts(ratingKey: string | undefined, since: string | undefined, until: string): HistoryAttemptView[] {
    const clauses: string[] = [];
    const params: SyncSqliteValue[] = [];
    if (ratingKey !== undefined) {
      clauses.push("COALESCE(a.rating_key, s.rating_key) = ?");
      params.push(ratingKey);
    }
    if (since !== undefined) {
      clauses.push("a.completed_at >= ?");
      params.push(since);
    }
    clauses.push("a.completed_at <= ?");
    params.push(until);
    const rows = this.db
      .prepare(
        `SELECT
          a.id AS attempt_id,
          a.source AS attempt_source,
          a.session_id,
          a.mode,
          a.result,
          a.submitted_move,
          a.expected_move,
          a.started_at AS attempt_started_at,
          a.completed_at,
          a.elapsed_ms,
          a.timing_status,
          a.rating_before,
          a.rating_after,
          a.arrow_duel_candidate_order_json,
          a.unclear,
          a.unclear_updated_at,
          COALESCE(a.rating_key, s.rating_key) AS rating_key,
          s.run_id,
          s.run_name,
          s.config_json AS session_config_json,
          p.*
         FROM attempts a
         JOIN sprint_sessions s ON s.id = a.session_id
         JOIN puzzles p ON p.id = a.puzzle_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY a.completed_at DESC, a.id DESC`
      )
      .all(...params) as HistoryAttemptDbRow[];

    const puzzlesById = new Map<string, Puzzle>();
    const sidesByPuzzleAndMode = new Map<string, HistoryAttemptView["side"]>();
    const perPuzzleSecondsBySession = new Map<string, number | undefined>();
    return rows.map((row) => {
      let puzzle = puzzlesById.get(row.id);
      if (!puzzle) {
        puzzle = puzzleFromRow(row);
        puzzlesById.set(row.id, puzzle);
      }
      const candidateOrder = optionalHistoryStringArrayFromJson(row.arrow_duel_candidate_order_json);
      let perPuzzleSeconds = perPuzzleSecondsBySession.get(row.session_id);
      if (!perPuzzleSecondsBySession.has(row.session_id)) {
        perPuzzleSeconds = positivePerPuzzleSecondsFromConfigJson(row.session_config_json);
        perPuzzleSecondsBySession.set(row.session_id, perPuzzleSeconds);
      }
      const sideKey = `${puzzle.id}\u0000${row.mode}`;
      let side = sidesByPuzzleAndMode.get(sideKey);
      if (!side) {
        side = sideToMoveForHistoryPuzzle({ puzzle, mode: row.mode });
        sidesByPuzzleAndMode.set(sideKey, side);
      }
      return {
        id: row.attempt_id,
        source: row.attempt_source,
        sessionId: row.session_id,
        puzzleId: puzzle.id,
        mode: row.mode,
        ratingKey: row.rating_key,
        result: row.result,
        ...(row.submitted_move === null ? {} : { submittedMove: row.submitted_move }),
        expectedMove: row.expected_move,
        startedAt: row.attempt_started_at,
        completedAt: row.completed_at,
        ...(row.elapsed_ms === null ? {} : { elapsedMs: row.elapsed_ms }),
        ...(row.timing_status === null ? {} : { timingStatus: row.timing_status }),
        ratingBefore: row.rating_before,
        ...(row.rating_after === null ? {} : { ratingAfter: row.rating_after }),
        ...(candidateOrder.status === "valid" ? { arrowDuelCandidateOrder: candidateOrder.value } : {}),
        ...(candidateOrder.status === "corrupt" ? { arrowDuelCandidateOrderStatus: "corrupt" as const } : {}),
        ...(row.unclear_updated_at === null
          ? {}
          : { unclear: row.unclear === 1, unclearUpdatedAt: row.unclear_updated_at }),
        ...(row.run_id === null || row.run_name === null
          ? {}
          : { runId: row.run_id, runName: row.run_name }),
        ...(perPuzzleSeconds === undefined ? {} : { perPuzzleSeconds }),
        puzzleRating: effectivePuzzleRating(puzzle, row.mode),
        side,
        themes: puzzle.themes,
        curatedThemes: curatedPuzzleThemes(puzzle.themes)
      };
    });
  }

  private selectHistoryElo(ratingKey: string, since: string | undefined, until: string): HistoryEloPoint[] {
    const clauses = [
      "rating_key = ?",
      "completed_at IS NOT NULL",
      "rating_after IS NOT NULL"
    ];
    const params: SyncSqliteValue[] = [ratingKey];
    if (since !== undefined) {
      clauses.push("completed_at >= ?");
      params.push(since);
    }
    clauses.push("completed_at <= ?");
    params.push(until);
    const rows = this.db
      .prepare(
        `SELECT
          id AS session_id,
          completed_at,
          rating_before,
          rating_after
         FROM sprint_sessions
         WHERE ${clauses.join(" AND ")}
         ORDER BY completed_at ASC, id ASC`
      )
      .all(...params) as HistoryEloDbRow[];
    return rows.map((row) => ({
      sessionId: row.session_id,
      completedAt: row.completed_at,
      ratingBefore: row.rating_before,
      ratingAfter: row.rating_after
    }));
  }

  private listAllReviewQueueStates(): ReviewQueueState[] {
    const rows = this.db.prepare("SELECT * FROM review_queue ORDER BY due_day ASC, puzzle_id ASC, mode ASC, rating_key ASC").all() as ReviewRow[];
    return orderReviewQueue(rows.map(reviewFromRow));
  }

  listSprintSessions(options?: { includeEndReason?: boolean }): ExportedSprintSession[] {
    const rows = this.db
      .prepare(
        `SELECT
          id,
          mode,
          rating_key AS ratingKey,
          rating_generation AS ratingGeneration,
          config_json AS configJson,
          run_id AS runId,
          run_kind AS runKind,
          run_name AS runName,
          started_at AS startedAt,
          completed_at AS completedAt,
          ${options?.includeEndReason ? "end_reason AS endReason," : ""}
          status,
          correct_count AS correctCount,
          mistake_count AS mistakeCount,
          rating_before AS ratingBefore,
          rating_after AS ratingAfter
         FROM sprint_sessions
         ORDER BY started_at DESC, id DESC`
      )
      .all() as SprintSessionExportRow[];

    return rows.map(exportedSprintSessionFromRow);
  }

  listSurvivalSessions(): ExportedSprintSession[] {
    const rows = this.db
      .prepare(
        `SELECT
          id,
          mode,
          rating_key AS ratingKey,
          rating_generation AS ratingGeneration,
          config_json AS configJson,
          run_id AS runId,
          run_kind AS runKind,
          run_name AS runName,
          started_at AS startedAt,
          completed_at AS completedAt,
          status,
          correct_count AS correctCount,
          mistake_count AS mistakeCount,
          rating_before AS ratingBefore,
          rating_after AS ratingAfter
         FROM sprint_sessions
         WHERE config_json LIKE '%"survival":%'
         ORDER BY started_at DESC, id DESC`
      )
      .all() as SprintSessionExportRow[];

    return rows.map(exportedSprintSessionFromRow);
  }

  getSprintSessions(ids: readonly string[]): ExportedSprintSession[] {
    const uniqueIds = [...new Set(ids)];
    const sessions: ExportedSprintSession[] = [];
    for (let offset = 0; offset < uniqueIds.length; offset += MAX_SQL_ID_FILTER_VALUES) {
      const chunk = uniqueIds.slice(offset, offset + MAX_SQL_ID_FILTER_VALUES);
      const rows = this.db
        .prepare(
          `SELECT
            id,
            mode,
            rating_key AS ratingKey,
            rating_generation AS ratingGeneration,
            config_json AS configJson,
            run_id AS runId,
            run_kind AS runKind,
            run_name AS runName,
            started_at AS startedAt,
            completed_at AS completedAt,
            status,
            correct_count AS correctCount,
            mistake_count AS mistakeCount,
            rating_before AS ratingBefore,
            rating_after AS ratingAfter
           FROM sprint_sessions
           WHERE id IN (${chunk.map(() => "?").join(", ")})`
        )
        .all(...chunk) as SprintSessionExportRow[];
      sessions.push(...rows.map(exportedSprintSessionFromRow));
    }
    const byId = new Map(sessions.map((session) => [session.id, session]));
    return uniqueIds.flatMap((id) => {
      const session = byId.get(id);
      return session ? [session] : [];
    });
  }

  listLatestTerminalFocusedSprintSessions(): ExportedSprintSession[] {
    const sessions: ExportedSprintSession[] = [];
    for (const taskFamily of ["line", "arrow_duel"] as const) {
      const row = this.db
        .prepare(
          `SELECT
            id,
            mode,
            rating_key AS ratingKey,
            rating_generation AS ratingGeneration,
            config_json AS configJson,
            run_id AS runId,
            run_kind AS runKind,
            run_name AS runName,
            started_at AS startedAt,
            completed_at AS completedAt,
            status,
            correct_count AS correctCount,
            mistake_count AS mistakeCount,
            rating_before AS ratingBefore,
            rating_after AS ratingAfter
           FROM sprint_sessions
           WHERE completed_at IS NOT NULL
             AND json_extract(
               config_json,
               '$.tacticalFocus.taskFamily'
             ) = ?
           ORDER BY completed_at DESC, id DESC
           LIMIT 1`
        )
        .get(taskFamily) as SprintSessionExportRow | undefined;
      if (row) {
        sessions.push(exportedSprintSessionFromRow(row));
      }
    }
    return sessions;
  }

  listSprintAttemptUtcDays(sessionIds: readonly string[]): string[] {
    const uniqueIds = [...new Set(sessionIds)];
    const days = new Set<string>();
    for (let offset = 0; offset < uniqueIds.length; offset += MAX_SQL_ID_FILTER_VALUES) {
      const chunk = uniqueIds.slice(offset, offset + MAX_SQL_ID_FILTER_VALUES);
      const rows = this.db
        .prepare(
          `SELECT DISTINCT strftime('%Y-%m-%d', completed_at) AS day
           FROM attempts
           WHERE source = 'sprint'
             AND session_id IN (${chunk.map(() => "?").join(", ")})
             AND strftime('%Y-%m-%d', completed_at) IS NOT NULL`
        )
        .all(...chunk) as Array<{ day: string }>;
      for (const row of rows) {
        days.add(row.day);
      }
    }
    return [...days].sort();
  }

  getTacticalProfileSourceRevision(): number {
    const row = this.db.prepare(`
      SELECT revision
      FROM tactical_profile_source_state
      WHERE singleton_id = 1
    `).get() as { revision?: unknown } | undefined;
    return typeof row?.revision === "number" &&
        Number.isSafeInteger(row.revision) &&
        row.revision >= 0
      ? row.revision
      : 0;
  }

  private importSprintSession(
    session: ExportedSprintSession,
    observer?: LocalDataImportObserver
  ): boolean {
    const existingRow = this.db
      .prepare(
        `SELECT
          id,
          mode,
          rating_key AS ratingKey,
          rating_generation AS ratingGeneration,
          config_json AS configJson,
          run_id AS runId,
          run_kind AS runKind,
          run_name AS runName,
          started_at AS startedAt,
          completed_at AS completedAt,
          status,
          correct_count AS correctCount,
          mistake_count AS mistakeCount,
          rating_before AS ratingBefore,
          rating_after AS ratingAfter
         FROM sprint_sessions
         WHERE id = ?`
      )
      .get(session.id) as SprintSessionExportRow | undefined;
    if (existingRow && (session.status === "active" || session.status === "paused")) {
      return false;
    }
    const previous = existingRow ? exportedSprintSessionFromRow(existingRow) : undefined;
    const incoming = normalizedImportedSprintSession(session);
    const next = previous ? preferredSprintSession(previous, incoming) : incoming;
    if (sameSprintSession(previous, next)) {
      return false;
    }
    const completedAt = next.completedAt ?? next.startedAt;
    if (existingRow) {
      this.db
        .prepare(
          `UPDATE sprint_sessions
           SET mode = ?,
               rating_key = ?,
               rating_generation = ?,
               config_json = ?,
               run_id = ?,
               run_kind = ?,
               run_name = ?,
               started_at = ?,
               deadline_at = ?,
               completed_at = ?,
               status = ?,
               correct_count = ?,
               mistake_count = ?,
               rating_before = ?,
               rating_after = ?
           WHERE id = ?`
        )
        .run(
          next.mode,
          next.ratingKey,
          next.ratingGeneration ?? null,
          sprintSessionConfigJson(next.config ?? existingRow.configJson, next),
          next.run?.id ?? null,
          next.run?.kind ?? null,
          next.run?.name ?? null,
          next.startedAt,
          completedAt,
          completedAt,
          next.status,
          next.correctCount,
          next.mistakeCount,
          next.ratingBefore,
          next.ratingAfter ?? null,
          next.id
        );
      observer?.onSprintSessionChanged(previous, next);
      return true;
    }
    this.db
      .prepare(
        `INSERT INTO sprint_sessions (
          id,
          mode,
          rating_key,
          rating_generation,
          run_id,
          run_kind,
          run_name,
          config_json,
          started_at,
          deadline_at,
          completed_at,
          status,
          correct_count,
          mistake_count,
          rating_before,
          rating_after
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        next.id,
        next.mode,
        next.ratingKey,
        next.ratingGeneration ?? null,
        next.run?.id ?? null,
        next.run?.kind ?? null,
        next.run?.name ?? null,
        sprintSessionConfigJson(
          next.config ?? { source: "icloud_sync", mode: next.mode, ratingKey: next.ratingKey },
          next
        ),
        next.startedAt,
        completedAt,
        completedAt,
        next.status,
        next.correctCount,
        next.mistakeCount,
        next.ratingBefore,
        next.ratingAfter ?? null
      );
    observer?.onSprintSessionChanged(previous, next);
    return true;
  }

  private importAttempt(
    attempt: AttemptEvent,
    observer?: LocalDataImportObserver
  ): boolean {
    const existing = this.attemptById(attempt.id);
    if (existing) {
      const next = preferredAttemptHistoryRow(existing, attempt);
      if (sameAttemptHistoryRow(existing, next)) {
        return false;
      }
      this.db
        .prepare(
          `UPDATE attempts
           SET source = ?,
               session_id = ?,
               puzzle_id = ?,
               mode = ?,
               rating_key = ?,
               result = ?,
               submitted_move = ?,
               expected_move = ?,
               started_at = ?,
               completed_at = ?,
               elapsed_ms = ?,
               timing_status = ?,
               rating_before = ?,
               rating_after = ?,
               arrow_duel_candidate_order_json = ?,
               unclear = ?,
               unclear_updated_at = ?
           WHERE id = ?`
        )
        .run(
          next.source,
          next.sessionId,
          next.puzzleId,
          next.mode,
          next.ratingKey,
          next.result,
          next.submittedMove ?? null,
          next.expectedMove,
          next.startedAt,
          next.completedAt,
          next.elapsedMs ?? null,
          next.timingStatus ?? null,
          next.ratingBefore,
          next.ratingAfter ?? null,
          next.arrowDuelCandidateOrder ? JSON.stringify(next.arrowDuelCandidateOrder) : null,
          next.unclear ? 1 : 0,
          next.unclearUpdatedAt ?? null,
          next.id
        );
      observer?.onAttemptChanged(existing, next);
      if (isUserGamePuzzleId(next.puzzleId)) {
        this.stageGamesV1LocalMutation([{ kind: "ug_attempt", entityKey: next.id }], next.completedAt);
      }
      return true;
    }
    if (!this.getPuzzle(attempt.puzzleId)) {
      return false;
    }
    this.ensureSessionForAttempt(attempt);
    const next = cloneAttemptHistoryRow(attempt);
    this.recordAttempt(next);
    observer?.onAttemptChanged(undefined, next);
    return true;
  }

  private ensureSessionForAttempt(attempt: AttemptEvent): void {
    const existing = this.db.prepare("SELECT id FROM sprint_sessions WHERE id = ?").get(attempt.sessionId);
    if (existing) {
      return;
    }
    this.db
      .prepare(
        `INSERT INTO sprint_sessions (
          id,
          mode,
          rating_key,
          config_json,
          started_at,
          deadline_at,
          completed_at,
          status,
          correct_count,
          mistake_count,
          rating_before,
          rating_after
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        attempt.sessionId,
        attempt.mode,
        attempt.ratingKey,
        JSON.stringify({ source: "icloud_sync", mode: attempt.mode, ratingKey: attempt.ratingKey }),
        attempt.startedAt,
        attempt.completedAt,
        attempt.completedAt,
        attempt.result === "correct" ? "won" : "failed",
        attempt.result === "correct" ? 1 : 0,
        isAttemptMistake(attempt.result) ? 1 : 0,
        attempt.ratingBefore,
        attempt.ratingAfter ?? null
      );
  }

  private ensureSyntheticReviewSession(attempt: AttemptEvent): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO sprint_sessions (
          id,
          mode,
          rating_key,
          config_json,
          started_at,
          deadline_at,
          completed_at,
          status,
          correct_count,
          mistake_count,
          rating_before,
          rating_after
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        attempt.sessionId,
        attempt.mode,
        attempt.ratingKey,
        JSON.stringify({ source: "scheduled_review", mode: attempt.mode, ratingKey: attempt.ratingKey }),
        attempt.startedAt,
        attempt.completedAt,
        attempt.completedAt,
        "won",
        attempt.result === "correct" ? 1 : 0,
        isAttemptMistake(attempt.result) ? 1 : 0,
        attempt.ratingBefore,
        null
      );
  }

  private bumpTacticalProfileSourceRevision(): void {
    this.db.prepare(`
      UPDATE tactical_profile_source_state
      SET revision = revision + 1
      WHERE singleton_id = 1
    `).run();
  }

}

function migrateUnversionedSchemaToV1(db: SyncSqliteDatabase): void {
  db.exec(SCHEMA_V1_SQL);
  ensureColumn(
    db,
    "app_settings",
    "sync_upload_allowed",
    "ALTER TABLE app_settings ADD COLUMN sync_upload_allowed INTEGER NOT NULL DEFAULT 0"
  );
  ensureColumn(
    db,
    "attempts",
    "arrow_duel_candidate_order_json",
    "ALTER TABLE attempts ADD COLUMN arrow_duel_candidate_order_json TEXT"
  );
  ensureColumn(
    db,
    "ratings",
    "rating_deviation",
    "ALTER TABLE ratings ADD COLUMN rating_deviation REAL NOT NULL DEFAULT 350"
  );
  ensureColumn(
    db,
    "ratings",
    "volatility",
    "ALTER TABLE ratings ADD COLUMN volatility REAL NOT NULL DEFAULT 0.06"
  );
}

function migrateV1ToV2(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "attempts",
    "rating_key",
    "ALTER TABLE attempts ADD COLUMN rating_key TEXT"
  );
  db.prepare(
    `UPDATE attempts
     SET rating_key = (
       SELECT sprint_sessions.rating_key
       FROM sprint_sessions
       WHERE sprint_sessions.id = attempts.session_id
     )
     WHERE rating_key IS NULL
       AND EXISTS (
         SELECT 1
         FROM sprint_sessions
         WHERE sprint_sessions.id = attempts.session_id
       )`
  ).run();
  db.exec(INDEX_V2_SQL);
}

function migrateV2ToV3(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "sprint_sessions",
    "rating_generation",
    "ALTER TABLE sprint_sessions ADD COLUMN rating_generation INTEGER"
  );
  const ratingRows = db
    .prepare(
      `SELECT r.*
       FROM ratings r
       JOIN (
         SELECT key, MAX(generation) AS generation
         FROM ratings
         GROUP BY key
       ) latest ON latest.key = r.key AND latest.generation = r.generation`
    )
    .all() as RatingRow[];
  const ratings = ratingRows.map(ratingFromRow);
  const tagSession = db.prepare(
    "UPDATE sprint_sessions SET rating_generation = ? WHERE id = ? AND rating_generation IS NULL"
  );
  for (const rating of ratings) {
    if (rating.generation === 0) {
      db.prepare(
        "UPDATE sprint_sessions SET rating_generation = 0 WHERE rating_key = ? AND rating_generation IS NULL"
      ).run(rating.key);
      continue;
    }
    db.prepare(
      `UPDATE sprint_sessions
       SET rating_generation = ?
       WHERE rating_key = ?
         AND rating_generation IS NULL
         AND status IN ('active', 'paused')`
    ).run(rating.generation, rating.key);
    const sessionRows = db
      .prepare(
        `SELECT
          id,
          mode,
          rating_key AS ratingKey,
          rating_generation AS ratingGeneration,
          config_json AS configJson,
          started_at AS startedAt,
          completed_at AS completedAt,
          status,
          correct_count AS correctCount,
          mistake_count AS mistakeCount,
          rating_before AS ratingBefore,
          rating_after AS ratingAfter
         FROM sprint_sessions
         WHERE rating_key = ?
         ORDER BY started_at DESC, id DESC`
      )
      .all(rating.key) as SprintSessionExportRow[];
    const assigned = assignLegacyRatingGenerations(
      [rating],
      sessionRows.map(exportedSprintSessionFromRow)
    );
    for (const session of assigned) {
      if (session.ratingGeneration === rating.generation) {
        tagSession.run(rating.generation, session.id);
      }
    }
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS sprint_sessions_rating_generation_completed_at_id_idx " +
    "ON sprint_sessions(rating_key, rating_generation, completed_at, id)"
  );
}

function migrateV3ToV4(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE TABLE review_queue_v4 (
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'standard',
      rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
      due_day TEXT NOT NULL,
      interval_days INTEGER NOT NULL,
      review_count INTEGER NOT NULL,
      success_streak INTEGER NOT NULL,
      lapse_count INTEGER NOT NULL,
      last_result TEXT NOT NULL,
      last_reviewed_at TEXT NOT NULL,
      PRIMARY KEY (puzzle_id, mode, rating_key),
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
    );

    INSERT INTO review_queue_v4 (
      puzzle_id,
      mode,
      rating_key,
      due_day,
      interval_days,
      review_count,
      success_streak,
      lapse_count,
      last_result,
      last_reviewed_at
    )
    SELECT
      puzzle_id,
      mode,
      rating_key,
      COALESCE(strftime('%Y-%m-%d', due_at, 'localtime', '-4 hours'), substr(due_at, 1, 10)),
      MAX(1, CAST((interval_hours + 23) / 24 AS INTEGER)),
      review_count,
      success_streak,
      lapse_count,
      last_result,
      last_reviewed_at
    FROM review_queue;

    CREATE TABLE review_events_v4 (
      id TEXT PRIMARY KEY,
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'standard',
      rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
      result TEXT NOT NULL,
      reviewed_at TEXT NOT NULL,
      next_due_day TEXT NOT NULL,
      interval_days INTEGER NOT NULL,
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
    );

    INSERT INTO review_events_v4 (
      id,
      puzzle_id,
      mode,
      rating_key,
      result,
      reviewed_at,
      next_due_day,
      interval_days
    )
    SELECT
      id,
      puzzle_id,
      mode,
      rating_key,
      result,
      reviewed_at,
      COALESCE(strftime('%Y-%m-%d', next_due_at, 'localtime', '-4 hours'), substr(next_due_at, 1, 10)),
      MAX(1, CAST((interval_hours + 23) / 24 AS INTEGER))
    FROM review_events;

    DROP TABLE review_events;
    DROP TABLE review_queue;
    ALTER TABLE review_queue_v4 RENAME TO review_queue;
    ALTER TABLE review_events_v4 RENAME TO review_events;

    CREATE INDEX review_queue_due_day_order_idx ON review_queue(due_day, puzzle_id, mode, rating_key);
    CREATE INDEX review_events_puzzle_id_idx ON review_events(puzzle_id);
    CREATE INDEX review_events_reviewed_at_idx ON review_events(reviewed_at);
  `);
}

function ensureColumn(db: SyncSqliteDatabase, table: string, column: string, alterSql: string): void {
  if (!hasColumn(db, table, column)) {
    db.exec(alterSql);
  }
}

function hasColumn(db: SyncSqliteDatabase, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return columns.some((candidate) => candidate.name === column);
}

function hasTable(db: SyncSqliteDatabase, table: string): boolean {
  const row = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    )
    .get(table) as { name?: unknown } | undefined;
  return row?.name === table;
}

function hasTrigger(db: SyncSqliteDatabase, trigger: string): boolean {
  const row = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ?"
    )
    .get(trigger) as { name?: unknown } | undefined;
  return row?.name === trigger;
}

function hasIndex(db: SyncSqliteDatabase, indexName: string): boolean {
  const row = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?"
    )
    .get(indexName) as { name?: unknown } | undefined;
  return row?.name === indexName;
}

function migrateV4ToV5(db: SyncSqliteDatabase): void {
  db.exec(`
    ALTER TABLE attempts
      ADD COLUMN unclear INTEGER NOT NULL DEFAULT 0
      CHECK (unclear IN (0, 1));
    ALTER TABLE attempts
      ADD COLUMN unclear_updated_at TEXT;

    CREATE INDEX attempts_unclear_completed_at_idx
      ON attempts(unclear, completed_at DESC);

    CREATE TABLE review_queue_v5 (
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'standard',
      rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
      due_day TEXT NOT NULL,
      interval_days INTEGER NOT NULL,
      review_count INTEGER NOT NULL,
      success_streak INTEGER NOT NULL,
      lapse_count INTEGER NOT NULL,
      last_result TEXT,
      last_reviewed_at TEXT,
      enrolled_at TEXT,
      PRIMARY KEY (puzzle_id, mode, rating_key),
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id),
      CHECK (
        (last_result IS NOT NULL AND last_reviewed_at IS NOT NULL)
        OR
        (last_result IS NULL AND last_reviewed_at IS NULL AND enrolled_at IS NOT NULL)
      )
    );

    INSERT INTO review_queue_v5 (
      puzzle_id,
      mode,
      rating_key,
      due_day,
      interval_days,
      review_count,
      success_streak,
      lapse_count,
      last_result,
      last_reviewed_at,
      enrolled_at
    )
    SELECT
      puzzle_id,
      mode,
      rating_key,
      due_day,
      interval_days,
      review_count,
      success_streak,
      lapse_count,
      last_result,
      last_reviewed_at,
      NULL
    FROM review_queue;

    DROP TABLE review_queue;
    ALTER TABLE review_queue_v5 RENAME TO review_queue;
    CREATE INDEX review_queue_due_day_order_idx
      ON review_queue(due_day, puzzle_id, mode, rating_key);
  `);
}

function migrateV5ToV6(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE TABLE review_schedule_removals (
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      rating_key TEXT NOT NULL,
      removed_at TEXT NOT NULL,
      PRIMARY KEY (puzzle_id, mode, rating_key),
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
    );

    CREATE INDEX review_schedule_removals_removed_at_idx
      ON review_schedule_removals(removed_at, puzzle_id, mode, rating_key);
  `);
}

function migrateV6ToV7(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS practice_runs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('standard', 'arrow_duel', 'custom')),
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      mode TEXT NOT NULL CHECK (mode IN ('standard', 'arrow_duel', 'custom')),
      rating_key TEXT NOT NULL UNIQUE,
      duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
      per_puzzle_seconds INTEGER NOT NULL CHECK (per_puzzle_seconds > 0),
      target_correct INTEGER NOT NULL CHECK (target_correct > 0),
      max_mistakes INTEGER NOT NULL CHECK (max_mistakes > 0),
      themes_json TEXT,
      home_order INTEGER NOT NULL CHECK (home_order >= 0),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS practice_runs_home_order_idx
      ON practice_runs(archived, home_order, id);
    CREATE INDEX IF NOT EXISTS practice_runs_updated_at_idx
      ON practice_runs(updated_at, id);

    INSERT OR IGNORE INTO practice_runs (
      id, kind, name, mode, rating_key, duration_seconds, per_puzzle_seconds,
      target_correct, max_mistakes, themes_json, home_order, archived, updated_at
    ) VALUES
      ('standard', 'standard', 'Standard', 'standard', 'standard 5/20', 300, 20,
       15, 3, NULL, 0, 0, '1970-01-01T00:00:00.000Z'),
      ('arrow-duel', 'arrow_duel', 'Arrow Duel', 'arrow_duel', 'arrow_duel 5/30', 300, 30,
       10, 3, NULL, 1, 0, '1970-01-01T00:00:00.000Z');

  `);
  ensureColumn(db, "sprint_sessions", "run_id", "ALTER TABLE sprint_sessions ADD COLUMN run_id TEXT");
  ensureColumn(db, "sprint_sessions", "run_kind", "ALTER TABLE sprint_sessions ADD COLUMN run_kind TEXT");
  ensureColumn(db, "sprint_sessions", "run_name", "ALTER TABLE sprint_sessions ADD COLUMN run_name TEXT");
  db.exec(`
    CREATE INDEX IF NOT EXISTS sprint_sessions_run_id_started_at_idx
      ON sprint_sessions(run_id, started_at DESC, id DESC);
  `);
}

function migrateV7ToV8(db: SyncSqliteDatabase): void {
  const configs = (db.prepare(
    "SELECT * FROM custom_sprint_configs ORDER BY last_started_at DESC, id ASC"
  ).all() as CustomSprintConfigRow[]).map(customSprintConfigFromRow);
  const existingRuns = (db.prepare(
    "SELECT * FROM practice_runs ORDER BY archived ASC, home_order ASC, id ASC"
  ).all() as PracticeRunRow[]).map(practiceRunFromRow);
  const migratedRuns = practiceRunsFromLegacyCustomConfigs(configs, existingRuns);
  const statement = db.prepare(`
    INSERT OR IGNORE INTO practice_runs (
      id, kind, name, mode, rating_key, duration_seconds, per_puzzle_seconds,
      target_correct, max_mistakes, themes_json, home_order, archived, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const run of migratedRuns) {
    statement.run(
      run.id,
      run.kind,
      run.name,
      run.mode,
      run.ratingKey,
      run.durationSeconds,
      run.perPuzzleSeconds,
      run.targetCorrect,
      run.maxMistakes,
      run.themes === undefined ? null : JSON.stringify(run.themes),
      run.homeOrder,
      boolToInt(run.archived),
      run.updatedAt
    );
  }
}

function migrateV8ToV9(db: SyncSqliteDatabase): void {
  ensureMoveFeedbackColumns(db);
}

function repairKnownSchemaDrift(db: SyncSqliteDatabase): void {
  // The timing and move-feedback branches both used schema v9 before they were
  // merged. Devices that ran the timing build can therefore report the current
  // version while still lacking these columns.
  const hadMoveFeedbackSoundColumn = hasColumn(
    db,
    "app_settings",
    "move_feedback_sound_enabled"
  );
  const hadOpponentReplyColumns = hasColumn(
    db,
    "practice_runs",
    "opponent_reply_enabled"
  ) && hasColumn(db, "practice_runs", "opponent_reply_seconds");
  ensureMoveFeedbackColumns(db);
  if (!hadMoveFeedbackSoundColumn) {
    db.exec("UPDATE app_settings SET move_feedback_sound_enabled = 0");
  }
  migrateV10ToV11(db);
  migrateV11ToV12(db);
  migrateV14ToV15(db);
  migrateV16ToV17(db);
  migrateV18ToV19(db);
  if (!hadOpponentReplyColumns) {
    migrateV17ToV18(db);
  }
  if (!hasProgressV2Schema(db)) {
    migrateV19ToV20(db);
  }
  migrateV20ToV21(db);
  migrateV21ToV22(db);
  migrateV22ToV23(db);
  migrateV23ToV24(db);
  migrateV24ToV25(db);
  migrateV25ToV26(db);
  migrateV26ToV27(db);
  migrateV27ToV28(db);
  migrateV28ToV29(db);
  migrateV29ToV30(db);
  migrateV30ToV31(db);
  migrateV31ToV32(db);
  migrateV32ToV33(db);
  migrateV33ToV34(db);
  migrateV34ToV35(db);
  migrateV35ToV36(db);
  migrateV36ToV37(db);
  migrateV37ToV38(db);
  migrateV38ToV39(db);
  migrateV39ToV40(db);
  migrateV40ToV41(db);
  repairLegacyOpeningPuzzles(db);
}

function hasOpeningRepertoireSchema(db: SyncSqliteDatabase): boolean {
  return (
    hasTable(db, "opening_node_evals") &&
    hasColumn(db, "opening_node_evals", "requested_multipv") &&
    hasColumn(db, "opening_node_evals", "maia_full_legal") &&
    hasColumn(db, "opening_node_evals", "maia_updated_at") &&
    hasIndex(db, "opening_node_evals_updated_at_idx") &&
    hasTable(db, "opening_puzzles") &&
    hasIndex(db, "opening_puzzles_fen_key_idx") &&
    hasTable(db, "opening_game_moves") &&
    hasIndex(db, "opening_game_moves_color_played_idx") &&
    hasTable(db, "opening_repertoire_cache") &&
    hasTable(db, "opening_triage_decisions") &&
    hasIndex(db, "imported_games_platform_username_played_idx")
  );
}

function hasLegacyBrokenOpeningPuzzles(db: SyncSqliteDatabase): boolean {
  if (!hasTable(db, "opening_puzzles")) return false;
  const rows = db
    .prepare(
      `SELECT id, puzzle_kind, solution_moves_json, stockfish_best_move
       FROM opening_puzzles
       WHERE archived = 0`
    )
    .all() as Array<{
    id: string;
    puzzle_kind: string;
    solution_moves_json: string;
    stockfish_best_move: string | null;
  }>;
  for (const row of rows) {
    try {
      const moves = JSON.parse(row.solution_moves_json) as unknown;
      if (!Array.isArray(moves)) return true;
      if (row.puzzle_kind === "arrow_duel") {
        if (
          moves.length === 0 ||
          typeof row.stockfish_best_move !== "string" ||
          row.stockfish_best_move.trim().length === 0 ||
          String(moves[0]).trim().toLowerCase() === row.stockfish_best_move.trim().toLowerCase()
        ) {
          return true;
        }
      }
      if (row.puzzle_kind === "line" && moves.length < 2) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

function repairLegacyOpeningPuzzles(db: SyncSqliteDatabase): void {
  if (!hasTable(db, "opening_puzzles")) return;
  const rows = db
    .prepare("SELECT * FROM opening_puzzles WHERE archived = 0")
    .all() as Record<string, unknown>[];
  if (rows.length === 0) return;
  const updateMoves = db.prepare(
    "UPDATE opening_puzzles SET solution_moves_json = ? WHERE id = ?"
  );
  const updateSeededPuzzle =
    hasTable(db, "puzzles") && hasColumn(db, "puzzles", "moves_json")
      ? db.prepare("UPDATE puzzles SET moves_json = ? WHERE id = ?")
      : null;
  const archiveBroken = db.prepare("UPDATE opening_puzzles SET archived = 1 WHERE id = ?");
  const deleteBrokenReview = hasTable(db, "review_queue")
    ? db.prepare("DELETE FROM review_queue WHERE puzzle_id = ?")
    : null;

  for (const row of rows) {
    const decoded = decodeOpeningPuzzleRow(row);
    if (!decoded) {
      if (typeof row.id === "string") {
        archiveBroken.run(row.id);
        deleteBrokenReview?.run(row.id);
      }
      continue;
    }
    if (decoded.puzzleKind === "arrow_duel") {
      const repaired = normalizeStoredOpeningPuzzle(decoded);
      if (repaired !== decoded) {
        const json = JSON.stringify(repaired.solutionMoves);
        updateMoves.run(json, repaired.id);
        updateSeededPuzzle?.run(json, repaired.id);
      } else if (
        repaired.solutionMoves.length === 0 ||
        !repaired.stockfishBestMove ||
        repaired.solutionMoves[0]?.trim().toLowerCase() ===
          repaired.stockfishBestMove.trim().toLowerCase()
      ) {
        archiveBroken.run(repaired.id);
        deleteBrokenReview?.run(repaired.id);
      }
    } else if (decoded.puzzleKind === "line" && decoded.solutionMoves.length < 2) {
      // Unplayable 1-move legacy line puzzle (no opponent setup move) — archive and clear broken queue entry
      archiveBroken.run(decoded.id);
      deleteBrokenReview?.run(decoded.id);
    }
  }
}

function hasCurrentSettingsColumns(db: SyncSqliteDatabase): boolean {
  return hasColumn(db, "app_settings", "arrow_duel_opponent_reply_enabled") &&
    hasColumn(db, "app_settings", "game_review_auto_add_recommended") &&
    hasColumn(db, "app_settings", "game_review_auto_sync_cooldown_minutes") &&
    hasColumn(db, "app_settings", "appearance") &&
    hasColumn(db, "app_settings", "light_board_theme") &&
    hasColumn(db, "app_settings", "dark_board_theme") &&
    hasColumn(db, "app_settings", "piece_set") &&
    hasColumn(db, "app_settings", "language") &&
    hasColumn(db, "app_settings", "whats_new_seen_version") &&
    hasColumn(db, "app_settings", "move_feedback_sound_enabled") &&
    hasColumn(db, "app_settings", "move_feedback_haptics_enabled") &&
    hasColumn(db, "app_settings", "premove_mode") &&
    hasColumn(db, "app_settings", "sprint_rules_guide_seen") &&
    hasColumn(db, "app_settings", "sprint_active_session_guide_seen") &&
    hasColumn(db, "app_settings", "sprint_arrow_duel_guide_seen") &&
    hasColumn(db, "app_settings", "sprint_focused_run_guide_seen") &&
    hasColumn(db, "app_settings", "sprint_arrow_duel_reply_cue_stage") &&
    hasColumn(db, "app_settings", "onboarding_welcome_seen") &&
    hasColumn(db, "app_settings", "onboarding_games_guide_seen") &&
    hasColumn(db, "app_settings", "onboarding_game_review_guide_seen") &&
    hasTable(db, "app_review_request_state") &&
    hasColumn(db, "practice_runs", "opponent_reply_enabled") &&
    hasColumn(db, "practice_runs", "opponent_reply_seconds");
}

function hasProgressV2Schema(db: SyncSqliteDatabase): boolean {
  return hasTable(db, "progress_v2_sync_state") &&
    hasTable(db, "progress_v2_outbox") &&
    hasTable(db, "progress_v2_tombstones") &&
    hasColumn(db, "progress_v2_outbox", "revision") &&
    hasColumn(db, "progress_v2_sync_state", "outbox_suppressed") &&
    hasColumn(db, "progress_v2_sync_state", "last_v1_check_at") &&
    hasColumn(db, "progress_v2_sync_state", "last_v1_check_status") &&
    hasColumn(db, "progress_v2_sync_state", "sealed_at") &&
    hasTrigger(db, "progress_v2_settings_insert") &&
    hasTrigger(db, "progress_v2_settings_update") &&
    hasTrigger(db, "progress_v2_outbox_revision_update");
}

function hasSurvivalSchema(db: SyncSqliteDatabase): boolean {
  return hasColumn(db, "sprint_sessions", "resume_json") &&
    hasTable(db, "survival_bests") &&
    hasTable(db, "survival_preferences");
}

function hasGameReviewSchema(db: SyncSqliteDatabase): boolean {
  return hasTable(db, "linked_accounts") &&
    hasTable(db, "imported_games") &&
    hasTable(db, "game_ply_evals") &&
    hasTable(db, "user_puzzles") &&
    hasColumn(db, "user_puzzles", "rating_source") &&
    hasColumn(db, "user_puzzles", "archive_reason") &&
    hasColumn(db, "user_puzzles", "content_revision") &&
    hasIndex(db, "imported_games_platform_played_at_idx") &&
    hasIndex(db, "imported_games_analysis_status_played_at_idx") &&
    hasIndex(db, "user_puzzles_archived_order_idx");
}

function importedGamesAllowsMaiaPlatform(db: SyncSqliteDatabase): boolean {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'imported_games'")
    .get() as { sql?: string } | undefined;
  return typeof row?.sql === "string" && row.sql.includes("'maia'");
}

function hasMaiaPlaySchema(db: SyncSqliteDatabase): boolean {
  return hasTable(db, "maia_ratings") &&
    hasTable(db, "maia_preferences") &&
    hasTable(db, "maia_active_game") &&
    importedGamesAllowsMaiaPlatform(db);
}

function ensureMoveFeedbackColumns(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "move_feedback_sound_enabled",
    "ALTER TABLE app_settings ADD COLUMN move_feedback_sound_enabled INTEGER NOT NULL DEFAULT 1 CHECK (move_feedback_sound_enabled IN (0, 1))"
  );
  ensureColumn(
    db,
    "app_settings",
    "move_feedback_haptics_enabled",
    "ALTER TABLE app_settings ADD COLUMN move_feedback_haptics_enabled INTEGER NOT NULL DEFAULT 1 CHECK (move_feedback_haptics_enabled IN (0, 1))"
  );
}

function migrateV9ToV10(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "practice_runs",
    "slow_after_seconds",
    "ALTER TABLE practice_runs ADD COLUMN slow_after_seconds INTEGER " +
      "CHECK (slow_after_seconds IS NULL OR slow_after_seconds > 0)"
  );
  ensureColumn(
    db,
    "practice_runs",
    "timeout_after_seconds",
    "ALTER TABLE practice_runs ADD COLUMN timeout_after_seconds INTEGER " +
      "CHECK (timeout_after_seconds IS NULL OR timeout_after_seconds > 0)"
  );
  const legacyRuns = db.prepare(
    `SELECT id, per_puzzle_seconds
     FROM practice_runs
     WHERE slow_after_seconds IS NULL
       AND timeout_after_seconds IS NULL`
  ).all() as Array<{ id: string; per_puzzle_seconds: number }>;
  const updateRunTiming = db.prepare(
    `UPDATE practice_runs
     SET slow_after_seconds = ?,
         timeout_after_seconds = ?
     WHERE id = ?`
  );
  for (const run of legacyRuns) {
    const defaults = defaultPuzzleTimingPolicy(run.per_puzzle_seconds);
    updateRunTiming.run(
      defaults.slowAfterSeconds,
      defaults.timeoutAfterSeconds,
      run.id
    );
  }

  const attemptCount = countRows(db, "attempts");
  db.exec(`
    CREATE TABLE attempts_v10 (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'sprint',
      session_id TEXT NOT NULL,
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      rating_key TEXT,
      result TEXT NOT NULL,
      submitted_move TEXT,
      expected_move TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      elapsed_ms INTEGER CHECK (elapsed_ms IS NULL OR elapsed_ms >= 0),
      timing_status TEXT CHECK (
        timing_status IS NULL OR timing_status IN ('slow', 'timed_out')
      ),
      rating_before INTEGER NOT NULL,
      rating_after INTEGER,
      arrow_duel_candidate_order_json TEXT,
      unclear INTEGER NOT NULL DEFAULT 0 CHECK (unclear IN (0, 1)),
      unclear_updated_at TEXT,
      FOREIGN KEY (session_id) REFERENCES sprint_sessions(id),
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id),
      CHECK (
        (result = 'timed_out' AND timing_status = 'timed_out')
        OR
        (result <> 'timed_out' AND (timing_status IS NULL OR timing_status = 'slow'))
      ),
      CHECK (
        (result = 'timed_out' AND submitted_move IS NULL)
        OR
        (result <> 'timed_out' AND submitted_move IS NOT NULL)
      ),
      CHECK (timing_status IS NULL OR elapsed_ms IS NOT NULL)
    );

    INSERT INTO attempts_v10 (
      id,
      source,
      session_id,
      puzzle_id,
      mode,
      rating_key,
      result,
      submitted_move,
      expected_move,
      started_at,
      completed_at,
      elapsed_ms,
      timing_status,
      rating_before,
      rating_after,
      arrow_duel_candidate_order_json,
      unclear,
      unclear_updated_at
    )
    SELECT
      id,
      source,
      session_id,
      puzzle_id,
      mode,
      rating_key,
      result,
      submitted_move,
      expected_move,
      started_at,
      completed_at,
      NULL,
      NULL,
      rating_before,
      rating_after,
      arrow_duel_candidate_order_json,
      unclear,
      unclear_updated_at
    FROM attempts;
  `);
  if (countRows(db, "attempts_v10") !== attemptCount) {
    throw new Error("SQLite v10 attempt rebuild changed the attempt row count");
  }
  db.exec(`
    DROP TABLE attempts;
    ALTER TABLE attempts_v10 RENAME TO attempts;

    CREATE INDEX attempts_completed_at_id_idx
      ON attempts(completed_at DESC, id DESC);
    CREATE INDEX attempts_rating_key_completed_at_id_idx
      ON attempts(rating_key, completed_at DESC, id DESC);
    CREATE INDEX attempts_session_result_completed_at_id_idx
      ON attempts(session_id, result, completed_at DESC, id DESC);
    CREATE INDEX attempts_puzzle_id_completed_at_id_idx
      ON attempts(puzzle_id, completed_at DESC, id DESC);
    CREATE INDEX attempts_unclear_completed_at_idx
      ON attempts(unclear, completed_at DESC);
  `);
}

function migrateV10ToV11(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "sprint_rules_guide_seen",
    "ALTER TABLE app_settings ADD COLUMN sprint_rules_guide_seen INTEGER NOT NULL DEFAULT 0 CHECK (sprint_rules_guide_seen IN (0, 1))"
  );
  ensureColumn(
    db,
    "app_settings",
    "sprint_active_session_guide_seen",
    "ALTER TABLE app_settings ADD COLUMN sprint_active_session_guide_seen INTEGER NOT NULL DEFAULT 0 CHECK (sprint_active_session_guide_seen IN (0, 1))"
  );
  ensureColumn(
    db,
    "app_settings",
    "sprint_arrow_duel_guide_seen",
    "ALTER TABLE app_settings ADD COLUMN sprint_arrow_duel_guide_seen INTEGER NOT NULL DEFAULT 0 CHECK (sprint_arrow_duel_guide_seen IN (0, 1))"
  );
}

function migrateV11ToV12(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "sprint_focused_run_guide_seen",
    "ALTER TABLE app_settings ADD COLUMN sprint_focused_run_guide_seen INTEGER NOT NULL DEFAULT 0 CHECK (sprint_focused_run_guide_seen IN (0, 1))"
  );
}

function migrateV12ToV13(db: SyncSqliteDatabase): void {
  if (hasColumn(db, "sprint_sessions", "config_json")) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS sprint_sessions_tactical_focus_family_completed_at_id_idx
      ON sprint_sessions(
        json_extract(config_json, '$.tacticalFocus.taskFamily'),
        completed_at DESC,
        id DESC
      );
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS tactical_profile_source_state (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      revision INTEGER NOT NULL CHECK (revision >= 0)
    );
    INSERT OR IGNORE INTO tactical_profile_source_state (singleton_id, revision)
    VALUES (1, 0);
  `);
}

function migrateV13ToV14(db: SyncSqliteDatabase): void {
  // Sound was previously on by default, and the stored boolean cannot
  // distinguish that inherited default from an explicit opt-in. Apply the new
  // quiet default once during upgrade; later user changes persist because this
  // migration cannot run again after user_version reaches 14.
  ensureMoveFeedbackColumns(db);
  db.exec("UPDATE app_settings SET move_feedback_sound_enabled = 0");
}

function migrateV14ToV15(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS app_review_request_state (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      app_version TEXT NOT NULL CHECK (length(trim(app_version)) > 0),
      attempted_at TEXT NOT NULL
    );
  `);
}

function migrateV15ToV16(db: SyncSqliteDatabase): void {
  const attemptCount = countRows(db, "attempts");
  db.exec(`
    CREATE TABLE attempts_v16 (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'sprint',
      session_id TEXT NOT NULL,
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      rating_key TEXT,
      result TEXT NOT NULL,
      submitted_move TEXT,
      expected_move TEXT NOT NULL,
      started_at TEXT NOT NULL,
      completed_at TEXT NOT NULL,
      elapsed_ms INTEGER CHECK (elapsed_ms IS NULL OR elapsed_ms >= 0),
      timing_status TEXT CHECK (
        timing_status IS NULL OR timing_status IN ('slow', 'timed_out')
      ),
      rating_before INTEGER NOT NULL,
      rating_after INTEGER,
      arrow_duel_candidate_order_json TEXT,
      unclear INTEGER NOT NULL DEFAULT 0 CHECK (unclear IN (0, 1)),
      unclear_updated_at TEXT,
      FOREIGN KEY (session_id) REFERENCES sprint_sessions(id),
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id),
      CHECK (
        (result = 'timed_out' AND timing_status = 'timed_out')
        OR
        (result <> 'timed_out' AND (timing_status IS NULL OR timing_status = 'slow'))
      ),
      CHECK (
        (result IN ('timed_out', 'incomplete') AND submitted_move IS NULL)
        OR
        (result NOT IN ('timed_out', 'incomplete') AND submitted_move IS NOT NULL)
      ),
      CHECK (timing_status IS NULL OR elapsed_ms IS NOT NULL)
    );

    INSERT INTO attempts_v16 (
      id,
      source,
      session_id,
      puzzle_id,
      mode,
      rating_key,
      result,
      submitted_move,
      expected_move,
      started_at,
      completed_at,
      elapsed_ms,
      timing_status,
      rating_before,
      rating_after,
      arrow_duel_candidate_order_json,
      unclear,
      unclear_updated_at
    )
    SELECT
      id,
      source,
      session_id,
      puzzle_id,
      mode,
      rating_key,
      result,
      submitted_move,
      expected_move,
      started_at,
      completed_at,
      elapsed_ms,
      timing_status,
      rating_before,
      rating_after,
      arrow_duel_candidate_order_json,
      unclear,
      unclear_updated_at
    FROM attempts;
  `);
  if (countRows(db, "attempts_v16") !== attemptCount) {
    throw new Error("SQLite v16 attempt rebuild changed the attempt row count");
  }
  db.exec(`
    DROP TABLE attempts;
    ALTER TABLE attempts_v16 RENAME TO attempts;

    CREATE INDEX attempts_completed_at_id_idx
      ON attempts(completed_at DESC, id DESC);
    CREATE INDEX attempts_rating_key_completed_at_id_idx
      ON attempts(rating_key, completed_at DESC, id DESC);
    CREATE INDEX attempts_session_result_completed_at_id_idx
      ON attempts(session_id, result, completed_at DESC, id DESC);
    CREATE INDEX attempts_puzzle_id_completed_at_id_idx
      ON attempts(puzzle_id, completed_at DESC, id DESC);
    CREATE INDEX attempts_unclear_completed_at_idx
      ON attempts(unclear, completed_at DESC);
  `);
}

function migrateV16ToV17(db: SyncSqliteDatabase): void {
  const hadOpponentReplyEnabled = hasColumn(
    db,
    "practice_runs",
    "opponent_reply_enabled"
  );
  ensureColumn(
    db,
    "practice_runs",
    "opponent_reply_enabled",
    "ALTER TABLE practice_runs ADD COLUMN opponent_reply_enabled INTEGER NOT NULL DEFAULT 0 " +
      "CHECK (opponent_reply_enabled IN (0, 1))"
  );
  ensureColumn(
    db,
    "practice_runs",
    "opponent_reply_seconds",
    `ALTER TABLE practice_runs ADD COLUMN opponent_reply_seconds INTEGER NOT NULL DEFAULT ${DEFAULT_OPPONENT_REPLY_SECONDS} ` +
      "CHECK (opponent_reply_seconds BETWEEN 1 AND 10)"
  );
  if (!hadOpponentReplyEnabled) {
    db.exec(
      "UPDATE practice_runs SET opponent_reply_enabled = 1 WHERE mode = 'arrow_duel'"
    );
  }
}

function migrateV17ToV18(db: SyncSqliteDatabase): void {
  const runCount = countRows(db, "practice_runs");
  db.exec(`
    CREATE TABLE practice_runs_v18 (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('standard', 'arrow_duel', 'custom')),
      name TEXT NOT NULL COLLATE NOCASE UNIQUE,
      mode TEXT NOT NULL CHECK (mode IN ('standard', 'arrow_duel', 'custom')),
      rating_key TEXT NOT NULL UNIQUE,
      duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
      per_puzzle_seconds INTEGER NOT NULL CHECK (per_puzzle_seconds > 0),
      target_correct INTEGER NOT NULL CHECK (target_correct > 0),
      max_mistakes INTEGER NOT NULL CHECK (max_mistakes > 0),
      themes_json TEXT,
      home_order INTEGER NOT NULL CHECK (home_order >= 0),
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      updated_at TEXT NOT NULL,
      slow_after_seconds INTEGER CHECK (
        slow_after_seconds IS NULL OR slow_after_seconds > 0
      ),
      timeout_after_seconds INTEGER CHECK (
        timeout_after_seconds IS NULL OR timeout_after_seconds > 0
      ),
      opponent_reply_enabled INTEGER NOT NULL DEFAULT 0 CHECK (
        opponent_reply_enabled IN (0, 1)
      ),
      opponent_reply_seconds INTEGER NOT NULL DEFAULT ${DEFAULT_OPPONENT_REPLY_SECONDS} CHECK (
        opponent_reply_seconds BETWEEN ${OPPONENT_REPLY_MIN_SECONDS} AND ${OPPONENT_REPLY_MAX_SECONDS}
      )
    );

    INSERT INTO practice_runs_v18 (
      id,
      kind,
      name,
      mode,
      rating_key,
      duration_seconds,
      per_puzzle_seconds,
      target_correct,
      max_mistakes,
      themes_json,
      home_order,
      archived,
      updated_at,
      slow_after_seconds,
      timeout_after_seconds,
      opponent_reply_enabled,
      opponent_reply_seconds
    )
    SELECT
      id,
      kind,
      name,
      mode,
      rating_key,
      duration_seconds,
      per_puzzle_seconds,
      target_correct,
      max_mistakes,
      themes_json,
      home_order,
      archived,
      updated_at,
      slow_after_seconds,
      timeout_after_seconds,
      opponent_reply_enabled,
      opponent_reply_seconds
    FROM practice_runs;
  `);
  if (countRows(db, "practice_runs_v18") !== runCount) {
    throw new Error("SQLite v18 practice Run rebuild changed the row count");
  }
  db.exec(`
    DROP TABLE practice_runs;
    ALTER TABLE practice_runs_v18 RENAME TO practice_runs;

    CREATE INDEX practice_runs_home_order_idx
      ON practice_runs(archived, home_order, id);
    CREATE INDEX practice_runs_updated_at_idx
      ON practice_runs(updated_at, id);
  `);
}

function migrateV18ToV19(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "sprint_arrow_duel_reply_cue_stage",
    "ALTER TABLE app_settings ADD COLUMN sprint_arrow_duel_reply_cue_stage INTEGER NOT NULL DEFAULT 0 " +
      "CHECK (sprint_arrow_duel_reply_cue_stage BETWEEN 0 AND 3)"
  );
}

function migrateV19ToV20(db: SyncSqliteDatabase): void {
  if (hasTable(db, "progress_v2_outbox")) {
    ensureColumn(
      db,
      "progress_v2_outbox",
      "revision",
      "ALTER TABLE progress_v2_outbox ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)"
    );
  }
  if (hasTable(db, "progress_v2_sync_state")) {
    ensureColumn(
      db,
      "progress_v2_sync_state",
      "last_v1_check_at",
      "ALTER TABLE progress_v2_sync_state ADD COLUMN last_v1_check_at TEXT"
    );
    ensureColumn(
      db,
      "progress_v2_sync_state",
      "last_v1_check_status",
      "ALTER TABLE progress_v2_sync_state ADD COLUMN last_v1_check_status TEXT CHECK (last_v1_check_status IN ('available', 'missing'))"
    );
  }
  db.exec(`
    DROP TRIGGER IF EXISTS progress_v2_ratings_insert;
    DROP TRIGGER IF EXISTS progress_v2_ratings_update;
    DROP TRIGGER IF EXISTS progress_v2_attempts_insert;
    DROP TRIGGER IF EXISTS progress_v2_attempts_update;
    DROP TRIGGER IF EXISTS progress_v2_sprint_sessions_insert;
    DROP TRIGGER IF EXISTS progress_v2_sprint_sessions_update;
    DROP TRIGGER IF EXISTS progress_v2_review_queue_insert;
    DROP TRIGGER IF EXISTS progress_v2_review_queue_update;
    DROP TRIGGER IF EXISTS progress_v2_review_removals_insert;
    DROP TRIGGER IF EXISTS progress_v2_review_removals_update;
    DROP TRIGGER IF EXISTS progress_v2_practice_runs_insert;
    DROP TRIGGER IF EXISTS progress_v2_practice_runs_update;
    DROP TRIGGER IF EXISTS progress_v2_settings_insert;
    DROP TRIGGER IF EXISTS progress_v2_settings_update;
    DROP TRIGGER IF EXISTS progress_v2_outbox_revision_update;

    -- Some supported historical/repair fixtures intentionally contain only
    -- the tables needed by their feature boundary. Restore the three V2
    -- source families that older forward migrations did not need to touch so
    -- trigger creation and initial outbox seeding remain total.
    CREATE TABLE IF NOT EXISTS ratings (
      key TEXT NOT NULL,
      generation INTEGER NOT NULL,
      rating INTEGER NOT NULL,
      rating_deviation REAL NOT NULL DEFAULT 350,
      volatility REAL NOT NULL DEFAULT 0.06,
      games INTEGER NOT NULL,
      PRIMARY KEY (key, generation)
    );

    CREATE TABLE IF NOT EXISTS review_queue (
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'standard',
      rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
      due_day TEXT NOT NULL,
      interval_days INTEGER NOT NULL,
      review_count INTEGER NOT NULL,
      success_streak INTEGER NOT NULL,
      lapse_count INTEGER NOT NULL,
      last_result TEXT,
      last_reviewed_at TEXT,
      enrolled_at TEXT,
      PRIMARY KEY (puzzle_id, mode, rating_key),
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id),
      CHECK (
        (last_result IS NOT NULL AND last_reviewed_at IS NOT NULL)
        OR
        (last_result IS NULL AND last_reviewed_at IS NULL AND enrolled_at IS NOT NULL)
      )
    );

    CREATE INDEX IF NOT EXISTS review_queue_due_day_order_idx
      ON review_queue(due_day, puzzle_id, mode, rating_key);

    CREATE TABLE IF NOT EXISTS review_schedule_removals (
      puzzle_id TEXT NOT NULL,
      mode TEXT NOT NULL,
      rating_key TEXT NOT NULL,
      removed_at TEXT NOT NULL,
      PRIMARY KEY (puzzle_id, mode, rating_key),
      FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
    );

    CREATE INDEX IF NOT EXISTS review_schedule_removals_removed_at_idx
      ON review_schedule_removals(removed_at, puzzle_id, mode, rating_key);

    CREATE TABLE IF NOT EXISTS progress_v2_sync_state (
      id TEXT PRIMARY KEY CHECK (id = 'default'),
      phase TEXT NOT NULL DEFAULT 'bridging' CHECK (phase IN ('bridging', 'sealed')),
      zone_initialized INTEGER NOT NULL DEFAULT 0 CHECK (zone_initialized IN (0, 1)),
      server_change_token TEXT,
      server_change_token_fingerprint TEXT,
      seeded_at TEXT,
      last_pull_at TEXT,
      last_push_at TEXT,
      last_v1_change_tag TEXT,
      pending_v1_change_tag TEXT,
      last_v1_import_at TEXT,
      last_v1_check_at TEXT,
      last_v1_check_status TEXT CHECK (last_v1_check_status IN ('available', 'missing')),
      sealed_at TEXT,
      outbox_suppressed INTEGER NOT NULL DEFAULT 0 CHECK (outbox_suppressed IN (0, 1))
    );

    INSERT OR IGNORE INTO progress_v2_sync_state (id, seeded_at)
    VALUES ('default', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

    CREATE TABLE IF NOT EXISTS progress_v2_outbox (
      kind TEXT NOT NULL,
      entity_key TEXT NOT NULL,
      enqueued_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      PRIMARY KEY (kind, entity_key)
    );

    CREATE INDEX IF NOT EXISTS progress_v2_outbox_enqueued_at_idx
      ON progress_v2_outbox(enqueued_at, kind, entity_key);

    CREATE TRIGGER progress_v2_outbox_revision_update
    AFTER UPDATE OF enqueued_at ON progress_v2_outbox
    WHEN NEW.revision = OLD.revision
    BEGIN
      UPDATE progress_v2_outbox
      SET revision = OLD.revision + 1
      WHERE kind = NEW.kind AND entity_key = NEW.entity_key;
    END;

    CREATE TABLE IF NOT EXISTS progress_v2_tombstones (
      kind TEXT NOT NULL,
      entity_key TEXT NOT NULL,
      deleted_at TEXT NOT NULL,
      PRIMARY KEY (kind, entity_key)
    );

    CREATE INDEX IF NOT EXISTS progress_v2_tombstones_deleted_at_idx
      ON progress_v2_tombstones(deleted_at, kind, entity_key);

    CREATE TRIGGER IF NOT EXISTS progress_v2_ratings_insert
    AFTER INSERT ON ratings
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('rating', NEW.key || char(31) || NEW.generation,
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      DELETE FROM progress_v2_tombstones
      WHERE kind = 'rating' AND entity_key = NEW.key || char(31) || NEW.generation;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_ratings_update
    AFTER UPDATE ON ratings
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('rating', NEW.key || char(31) || NEW.generation,
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_attempts_insert
    AFTER INSERT ON attempts
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('attempt', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      DELETE FROM progress_v2_tombstones WHERE kind = 'attempt' AND entity_key = NEW.id;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_attempts_update
    AFTER UPDATE ON attempts
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('attempt', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_sprint_sessions_insert
    AFTER INSERT ON sprint_sessions
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('sprint_session', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      DELETE FROM progress_v2_tombstones WHERE kind = 'sprint_session' AND entity_key = NEW.id;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_sprint_sessions_update
    AFTER UPDATE ON sprint_sessions
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('sprint_session', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_review_queue_insert
    AFTER INSERT ON review_queue
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_review_queue_update
    AFTER UPDATE ON review_queue
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_review_removals_insert
    AFTER INSERT ON review_schedule_removals
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_review_removals_update
    AFTER UPDATE ON review_schedule_removals
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
              strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_practice_runs_insert
    AFTER INSERT ON practice_runs
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('practice_run', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      DELETE FROM progress_v2_tombstones WHERE kind = 'practice_run' AND entity_key = NEW.id;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_practice_runs_update
    AFTER UPDATE ON practice_runs
    WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('practice_run', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_settings_insert
    AFTER INSERT ON app_settings
    WHEN NEW.id = 'default'
      AND (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('preferences', 'default', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    CREATE TRIGGER IF NOT EXISTS progress_v2_settings_update
    AFTER UPDATE ON app_settings
    WHEN NEW.id = 'default'
      AND (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
      AND (
        NEW.review_reminder_mode IS NOT OLD.review_reminder_mode
        OR NEW.review_reminder_fixed_local_time IS NOT OLD.review_reminder_fixed_local_time
        OR NEW.move_feedback_sound_enabled IS NOT OLD.move_feedback_sound_enabled
        OR NEW.move_feedback_haptics_enabled IS NOT OLD.move_feedback_haptics_enabled
      )
    BEGIN
      INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
      VALUES ('preferences', 'default', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
    END;

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    VALUES ('manifest', 'default', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    SELECT 'preferences', 'default', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM app_settings WHERE id = 'default';

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    SELECT 'rating', key || char(31) || generation, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM ratings;

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    SELECT 'attempt', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM attempts;

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    SELECT 'sprint_session', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM sprint_sessions;

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    SELECT 'practice_run', id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM practice_runs;

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    SELECT 'review_schedule', puzzle_id || char(31) || mode || char(31) || rating_key,
           strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM review_queue;

    INSERT OR IGNORE INTO progress_v2_outbox (kind, entity_key, enqueued_at)
    SELECT 'review_schedule', puzzle_id || char(31) || mode || char(31) || rating_key,
           strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    FROM review_schedule_removals;
  `);
  ensureColumn(
    db,
    "progress_v2_sync_state",
    "last_v1_check_at",
    "ALTER TABLE progress_v2_sync_state ADD COLUMN last_v1_check_at TEXT"
  );
  ensureColumn(
    db,
    "progress_v2_sync_state",
    "last_v1_check_status",
    "ALTER TABLE progress_v2_sync_state ADD COLUMN last_v1_check_status TEXT CHECK (last_v1_check_status IN ('available', 'missing'))"
  );
  ensureColumn(
    db,
    "progress_v2_outbox",
    "revision",
    "ALTER TABLE progress_v2_outbox ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0)"
  );
  ensureColumn(
    db,
    "progress_v2_sync_state",
    "sealed_at",
    "ALTER TABLE progress_v2_sync_state ADD COLUMN sealed_at TEXT"
  );
}

function migrateV20ToV21(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "arrow_duel_opponent_reply_enabled",
    "ALTER TABLE app_settings ADD COLUMN arrow_duel_opponent_reply_enabled INTEGER NOT NULL DEFAULT 1 " +
      "CHECK (arrow_duel_opponent_reply_enabled IN (0, 1))"
  );
}

function migrateV22ToV23(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "appearance",
    "ALTER TABLE app_settings ADD COLUMN appearance TEXT NOT NULL DEFAULT 'system' " +
      "CHECK (appearance IN ('system', 'light', 'dark'))"
  );
}

// Device-local: the progress sync triggers watch only the synced preference
// columns, so recording this version never enqueues an iCloud change.
function migrateV23ToV24(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "whats_new_seen_version",
    "ALTER TABLE app_settings ADD COLUMN whats_new_seen_version TEXT"
  );
}

// Device-local board themes and piece set; progress sync triggers ignore them.
function migrateV24ToV25(db: SyncSqliteDatabase): void {
  const boardThemeCheck =
    "('slate', 'graphite', 'brown', 'green', 'blue', 'deep-blue', 'purple', 'walnut', 'forest')";
  const pieceSetCheck =
    "('default', 'cburnett', 'merida', 'chessnut', 'spatial', 'fantasy')";
  ensureColumn(
    db,
    "app_settings",
    "light_board_theme",
    `ALTER TABLE app_settings ADD COLUMN light_board_theme TEXT NOT NULL DEFAULT 'slate' CHECK (light_board_theme IN ${boardThemeCheck})`
  );
  ensureColumn(
    db,
    "app_settings",
    "dark_board_theme",
    `ALTER TABLE app_settings ADD COLUMN dark_board_theme TEXT NOT NULL DEFAULT 'graphite' CHECK (dark_board_theme IN ${boardThemeCheck})`
  );
  ensureColumn(
    db,
    "app_settings",
    "piece_set",
    `ALTER TABLE app_settings ADD COLUMN piece_set TEXT NOT NULL DEFAULT 'default' CHECK (piece_set IN ${pieceSetCheck})`
  );
}

// Device-local language override: follow the system language ("system") or
// choose an explicit locale. Excluded from CloudKit ProgressV2 sync.
function migrateV25ToV26(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "language",
    "ALTER TABLE app_settings ADD COLUMN language TEXT NOT NULL DEFAULT 'system' " +
      "CHECK (length(trim(language)) > 0)"
  );
}

// Local Game Review persistence (linked accounts, imported games, ply evals,
// and user-game puzzles) plus ProgressV2 outbox guards keeping ug_* records local.
function migrateV26ToV27(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS linked_accounts (
      platform TEXT NOT NULL CHECK (platform IN ('chess_com', 'lichess')),
      username TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(username)) > 0),
      last_synced_at TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (platform, username)
    );

    CREATE TABLE IF NOT EXISTS imported_games (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL CHECK (platform IN ('chess_com', 'lichess', 'pgn', 'maia')),
      username TEXT NOT NULL,
      user_color TEXT NOT NULL CHECK (user_color IN ('w', 'b')),
      played_at TEXT NOT NULL,
      time_control TEXT NOT NULL,
      time_class TEXT NOT NULL,
      rated INTEGER NOT NULL CHECK (rated IN (0, 1)),
      url TEXT,
      white_username TEXT NOT NULL,
      white_rating INTEGER,
      white_is_ai INTEGER NOT NULL DEFAULT 0 CHECK (white_is_ai IN (0, 1)),
      black_username TEXT NOT NULL,
      black_rating INTEGER,
      black_is_ai INTEGER NOT NULL DEFAULT 0 CHECK (black_is_ai IN (0, 1)),
      winner TEXT NOT NULL CHECK (winner IN ('w', 'b', 'none')),
      termination TEXT NOT NULL,
      eco TEXT,
      opening TEXT,
      pgn TEXT NOT NULL,
      analysis_status TEXT NOT NULL DEFAULT 'none'
        CHECK (analysis_status IN ('none', 'partial', 'pass1_done', 'complete')),
      analysis_checkpoint_ply INTEGER NOT NULL DEFAULT 0 CHECK (analysis_checkpoint_ply >= 0),
      white_accuracy REAL,
      black_accuracy REAL,
      puzzle_count INTEGER NOT NULL DEFAULT 0 CHECK (puzzle_count >= 0),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS imported_games_played_at_idx
      ON imported_games(played_at DESC, id DESC);

    CREATE INDEX IF NOT EXISTS imported_games_platform_time_status_idx
      ON imported_games(platform, time_class, analysis_status, played_at DESC);

    CREATE TABLE IF NOT EXISTS game_ply_evals (
      game_id TEXT NOT NULL,
      ply INTEGER NOT NULL CHECK (ply > 0),
      move_number INTEGER NOT NULL CHECK (move_number > 0),
      color TEXT NOT NULL CHECK (color IN ('w', 'b')),
      uci TEXT NOT NULL,
      san TEXT NOT NULL,
      fen_before TEXT NOT NULL,
      fen_after TEXT NOT NULL,
      eval_kind TEXT NOT NULL CHECK (eval_kind IN ('cp', 'mate')),
      white_score REAL NOT NULL,
      side_to_move_score REAL NOT NULL,
      white_win_percent REAL NOT NULL,
      mover_win_percent_before REAL NOT NULL,
      mover_win_percent_after REAL NOT NULL,
      win_percent_loss REAL NOT NULL,
      best_move TEXT,
      classification TEXT NOT NULL,
      clock_remaining_sec REAL,
      time_spent_sec REAL,
      clock_bucket TEXT NOT NULL,
      is_key_moment_candidate INTEGER NOT NULL DEFAULT 0 CHECK (is_key_moment_candidate IN (0, 1)),
      from_pre_existing_eval INTEGER NOT NULL DEFAULT 0 CHECK (from_pre_existing_eval IN (0, 1)),
      deep_verified INTEGER NOT NULL DEFAULT 0 CHECK (deep_verified IN (0, 1)),
      PRIMARY KEY (game_id, ply),
      FOREIGN KEY (game_id) REFERENCES imported_games(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS user_puzzles (
      id TEXT PRIMARY KEY CHECK (substr(id, 1, 3) = 'ug_'),
      game_id TEXT NOT NULL,
      game_ply INTEGER NOT NULL CHECK (game_ply > 0),
      game_move_number INTEGER NOT NULL CHECK (game_move_number > 0),
      puzzle_kind TEXT NOT NULL CHECK (puzzle_kind IN ('line', 'arrow_duel')),
      game_moment_kind TEXT NOT NULL,
      initial_fen TEXT NOT NULL,
      solution_moves_json TEXT NOT NULL,
      stockfish_eval REAL,
      stockfish_best_move TEXT,
      stockfish_eval_after_first_move REAL,
      punishment_line_json TEXT,
      themes_json TEXT NOT NULL,
      rating INTEGER NOT NULL,
      opponent_name TEXT,
      played_at TEXT,
      time_class TEXT,
      clock_remaining_sec REAL,
      time_spent_sec REAL,
      caliber_score REAL,
      created_at TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
      FOREIGN KEY (game_id) REFERENCES imported_games(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS user_puzzles_game_id_idx
      ON user_puzzles(game_id, game_ply);

    CREATE INDEX IF NOT EXISTS user_puzzles_filter_idx
      ON user_puzzles(archived, puzzle_kind, time_class, rating, id);
  `);

  if (hasTable(db, "progress_v2_outbox") && hasTable(db, "progress_v2_sync_state")) {
    db.exec(`
      DROP TRIGGER IF EXISTS progress_v2_ratings_insert;
      CREATE TRIGGER progress_v2_ratings_insert
      AFTER INSERT ON ratings
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.key, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('rating', NEW.key || char(31) || NEW.generation,
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
        DELETE FROM progress_v2_tombstones
        WHERE kind = 'rating' AND entity_key = NEW.key || char(31) || NEW.generation;
      END;

      DROP TRIGGER IF EXISTS progress_v2_ratings_update;
      CREATE TRIGGER progress_v2_ratings_update
      AFTER UPDATE ON ratings
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.key, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('rating', NEW.key || char(31) || NEW.generation,
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      END;

      DROP TRIGGER IF EXISTS progress_v2_attempts_insert;
      CREATE TRIGGER progress_v2_attempts_insert
      AFTER INSERT ON attempts
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.puzzle_id, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('attempt', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
        DELETE FROM progress_v2_tombstones WHERE kind = 'attempt' AND entity_key = NEW.id;
      END;

      DROP TRIGGER IF EXISTS progress_v2_attempts_update;
      CREATE TRIGGER progress_v2_attempts_update
      AFTER UPDATE ON attempts
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.puzzle_id, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('attempt', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      END;

      DROP TRIGGER IF EXISTS progress_v2_sprint_sessions_insert;
      CREATE TRIGGER progress_v2_sprint_sessions_insert
      AFTER INSERT ON sprint_sessions
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.id, 1, 3) != 'ug_'
        AND substr(NEW.id, 1, 18) != 'review-session:ug_'
        AND substr(NEW.rating_key, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('sprint_session', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
        DELETE FROM progress_v2_tombstones WHERE kind = 'sprint_session' AND entity_key = NEW.id;
      END;

      DROP TRIGGER IF EXISTS progress_v2_sprint_sessions_update;
      CREATE TRIGGER progress_v2_sprint_sessions_update
      AFTER UPDATE ON sprint_sessions
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.id, 1, 3) != 'ug_'
        AND substr(NEW.id, 1, 18) != 'review-session:ug_'
        AND substr(NEW.rating_key, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('sprint_session', NEW.id, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      END;

      DROP TRIGGER IF EXISTS progress_v2_review_queue_insert;
      CREATE TRIGGER progress_v2_review_queue_insert
      AFTER INSERT ON review_queue
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.puzzle_id, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      END;

      DROP TRIGGER IF EXISTS progress_v2_review_queue_update;
      CREATE TRIGGER progress_v2_review_queue_update
      AFTER UPDATE ON review_queue
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.puzzle_id, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      END;

      DROP TRIGGER IF EXISTS progress_v2_review_removals_insert;
      CREATE TRIGGER progress_v2_review_removals_insert
      AFTER INSERT ON review_schedule_removals
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.puzzle_id, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      END;

      DROP TRIGGER IF EXISTS progress_v2_review_removals_update;
      CREATE TRIGGER progress_v2_review_removals_update
      AFTER UPDATE ON review_schedule_removals
      WHEN (SELECT outbox_suppressed FROM progress_v2_sync_state WHERE id = 'default') = 0
        AND substr(NEW.puzzle_id, 1, 3) != 'ug_'
      BEGIN
        INSERT INTO progress_v2_outbox (kind, entity_key, enqueued_at)
        VALUES ('review_schedule', NEW.puzzle_id || char(31) || NEW.mode || char(31) || NEW.rating_key,
                strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        ON CONFLICT(kind, entity_key) DO UPDATE SET enqueued_at = excluded.enqueued_at;
      END;

      DELETE FROM progress_v2_outbox
      WHERE (kind = 'review_schedule' AND substr(entity_key, 1, 3) = 'ug_')
         OR (kind = 'rating' AND substr(entity_key, 1, 3) = 'ug_')
         OR (kind = 'sprint_session' AND (substr(entity_key, 1, 3) = 'ug_' OR substr(entity_key, 1, 18) = 'review-session:ug_'))
         OR (kind = 'attempt' AND substr(entity_key, 1, 18) = 'review-attempt:ug_');
    `);
  }
}

function migrateV27ToV28(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "user_puzzles",
    "rating_source",
    "ALTER TABLE user_puzzles ADD COLUMN rating_source TEXT"
  );
  ensureColumn(
    db,
    "puzzles",
    "arrow_duel_rating",
    "ALTER TABLE puzzles ADD COLUMN arrow_duel_rating INTEGER"
  );
}

function migrateV28ToV29(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "game_review_auto_add_recommended",
    "ALTER TABLE app_settings ADD COLUMN game_review_auto_add_recommended INTEGER NOT NULL DEFAULT 0 " +
      "CHECK (game_review_auto_add_recommended IN (0, 1))"
  );
}

// Local Play-with-Maia persistence (independent blitz/rapid/classical Glicko-2 ratings,
// remembered setup preferences, resumable active game, and widening imported_games.platform
// CHECK to include 'maia' without touching ProgressV2 sync).
function migrateV29ToV30(db: SyncSqliteDatabase): void {
  if (hasTable(db, "imported_games") && !importedGamesAllowsMaiaPlatform(db)) {
    const existingCount = countRows(db, "imported_games");
    db.exec(`
      CREATE TABLE imported_games_v30 (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL CHECK (platform IN ('chess_com', 'lichess', 'pgn', 'maia')),
        username TEXT NOT NULL,
        user_color TEXT NOT NULL CHECK (user_color IN ('w', 'b')),
        played_at TEXT NOT NULL,
        time_control TEXT NOT NULL,
        time_class TEXT NOT NULL,
        rated INTEGER NOT NULL CHECK (rated IN (0, 1)),
        url TEXT,
        white_username TEXT NOT NULL,
        white_rating INTEGER,
        white_is_ai INTEGER NOT NULL DEFAULT 0 CHECK (white_is_ai IN (0, 1)),
        black_username TEXT NOT NULL,
        black_rating INTEGER,
        black_is_ai INTEGER NOT NULL DEFAULT 0 CHECK (black_is_ai IN (0, 1)),
        winner TEXT NOT NULL CHECK (winner IN ('w', 'b', 'none')),
        termination TEXT NOT NULL,
        eco TEXT,
        opening TEXT,
        pgn TEXT NOT NULL,
        analysis_status TEXT NOT NULL DEFAULT 'none'
          CHECK (analysis_status IN ('none', 'partial', 'pass1_done', 'complete')),
        analysis_checkpoint_ply INTEGER NOT NULL DEFAULT 0 CHECK (analysis_checkpoint_ply >= 0),
        white_accuracy REAL,
        black_accuracy REAL,
        puzzle_count INTEGER NOT NULL DEFAULT 0 CHECK (puzzle_count >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO imported_games_v30 (
        id, platform, username, user_color, played_at, time_control, time_class, rated, url,
        white_username, white_rating, white_is_ai, black_username, black_rating, black_is_ai,
        winner, termination, eco, opening, pgn, analysis_status, analysis_checkpoint_ply,
        white_accuracy, black_accuracy, puzzle_count, created_at, updated_at
      )
      SELECT
        id, platform, username, user_color, played_at, time_control, time_class, rated, url,
        white_username, white_rating, white_is_ai, black_username, black_rating, black_is_ai,
        winner, termination, eco, opening, pgn, analysis_status, analysis_checkpoint_ply,
        white_accuracy, black_accuracy, puzzle_count, created_at, updated_at
      FROM imported_games;
    `);
    if (countRows(db, "imported_games_v30") !== existingCount) {
      throw new Error("SQLite v30 imported_games rebuild changed the row count");
    }
    db.exec(`
      DROP TABLE imported_games;
      ALTER TABLE imported_games_v30 RENAME TO imported_games;

      CREATE INDEX IF NOT EXISTS imported_games_played_at_idx
        ON imported_games(played_at DESC, id DESC);

      CREATE INDEX IF NOT EXISTS imported_games_platform_time_status_idx
        ON imported_games(platform, time_class, analysis_status, played_at DESC);
    `);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS maia_ratings (
      time_class TEXT PRIMARY KEY CHECK (time_class IN ('blitz', 'rapid', 'classical')),
      rating INTEGER NOT NULL CHECK (rating >= 600),
      rating_deviation REAL NOT NULL DEFAULT 350,
      volatility REAL NOT NULL DEFAULT 0.06,
      games INTEGER NOT NULL DEFAULT 0 CHECK (games >= 0),
      wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
      losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
      draws INTEGER NOT NULL DEFAULT 0 CHECK (draws >= 0),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS maia_preferences (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      time_control_json TEXT NOT NULL,
      rated INTEGER NOT NULL DEFAULT 1 CHECK (rated IN (0, 1)),
      opponent_rating INTEGER NOT NULL DEFAULT 1200 CHECK (opponent_rating >= 600),
      color_preference TEXT NOT NULL DEFAULT 'random' CHECK (color_preference IN ('random', 'w', 'b')),
      thinking_pace TEXT NOT NULL DEFAULT 'human' CHECK (thinking_pace IN ('human', 'instant')),
      updated_at TEXT NOT NULL
    );

    INSERT OR IGNORE INTO maia_preferences (
      singleton_id,
      time_control_json,
      rated,
      opponent_rating,
      color_preference,
      thinking_pace,
      updated_at
    ) VALUES (
      1,
      '{"initialMinutes":10,"incrementSeconds":0,"unlimited":false}',
      1,
      1200,
      'random',
      'human',
      '1970-01-01T00:00:00.000Z'
    );

    CREATE TABLE IF NOT EXISTS maia_active_game (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      state_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

function migrateV30ToV31(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "game_review_auto_sync_cooldown_minutes",
    "ALTER TABLE app_settings ADD COLUMN game_review_auto_sync_cooldown_minutes INTEGER NOT NULL DEFAULT 10 " +
      "CHECK (game_review_auto_sync_cooldown_minutes IN (0, 5, 10, 30))"
  );
}

function hasGamesV1Schema(db: SyncSqliteDatabase): boolean {
  return hasTable(db, "maia_rated_games") &&
    hasTable(db, "maia_rating_anchors") &&
    hasTable(db, "games_v1_sync_state") &&
    hasColumn(db, "games_v1_sync_state", "outbox_seeded_at") &&
    hasTable(db, "games_v1_synced_hashes") &&
    hasTable(db, "games_v1_tombstones") &&
    hasTable(db, "games_v1_outbox") &&
    hasIndex(db, "games_v1_outbox_enqueued_at_idx");
}

function migrateV31ToV32(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS maia_rated_games (
      game_id TEXT PRIMARY KEY,
      time_class TEXT NOT NULL CHECK (time_class IN ('blitz', 'rapid', 'classical')),
      played_at TEXT NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('win', 'loss', 'draw')),
      opponent_rating INTEGER NOT NULL,
      initial_rating_anchor INTEGER
    );

    CREATE INDEX IF NOT EXISTS maia_rated_games_time_class_played_at_idx
      ON maia_rated_games (time_class, played_at ASC, game_id ASC);

    CREATE TABLE IF NOT EXISTS maia_rating_anchors (
      time_class TEXT PRIMARY KEY CHECK (time_class IN ('blitz', 'rapid', 'classical')),
      initial_rating INTEGER NOT NULL,
      set_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS games_v1_sync_state (
      id TEXT PRIMARY KEY CHECK (id = 'default'),
      zone_initialized INTEGER NOT NULL DEFAULT 0 CHECK (zone_initialized IN (0, 1)),
      server_change_token TEXT,
      server_change_token_fingerprint TEXT,
      last_pull_at TEXT,
      last_push_at TEXT
    );

    INSERT OR IGNORE INTO games_v1_sync_state (id, zone_initialized)
    VALUES ('default', 0);

    CREATE TABLE IF NOT EXISTS games_v1_synced_hashes (
      kind TEXT NOT NULL,
      entity_key TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      PRIMARY KEY (kind, entity_key)
    );

    CREATE TABLE IF NOT EXISTS games_v1_tombstones (
      kind TEXT NOT NULL,
      entity_key TEXT NOT NULL,
      deleted_at TEXT NOT NULL,
      PRIMARY KEY (kind, entity_key)
    );
  `);
}

function migrateV32ToV33(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "onboarding_welcome_seen",
    "ALTER TABLE app_settings ADD COLUMN onboarding_welcome_seen INTEGER NOT NULL DEFAULT 0 " +
      "CHECK (onboarding_welcome_seen IN (0, 1))"
  );
  ensureColumn(
    db,
    "app_settings",
    "onboarding_games_guide_seen",
    "ALTER TABLE app_settings ADD COLUMN onboarding_games_guide_seen INTEGER NOT NULL DEFAULT 0 " +
      "CHECK (onboarding_games_guide_seen IN (0, 1))"
  );
  ensureColumn(
    db,
    "app_settings",
    "onboarding_game_review_guide_seen",
    "ALTER TABLE app_settings ADD COLUMN onboarding_game_review_guide_seen INTEGER NOT NULL DEFAULT 0 " +
      "CHECK (onboarding_game_review_guide_seen IN (0, 1))"
  );
}

function migrateV33ToV34(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE INDEX IF NOT EXISTS imported_games_platform_played_at_idx
      ON imported_games(platform, played_at DESC, id DESC);

    CREATE INDEX IF NOT EXISTS imported_games_analysis_status_played_at_idx
      ON imported_games(analysis_status, played_at DESC, id DESC);

    CREATE INDEX IF NOT EXISTS user_puzzles_archived_order_idx
      ON user_puzzles(archived, played_at DESC, created_at DESC, caliber_score DESC, id ASC);
  `);
}

function migrateV34ToV35(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "user_puzzles",
    "archive_reason",
    "ALTER TABLE user_puzzles ADD COLUMN archive_reason TEXT CHECK (archive_reason IN ('user', 'retired'))"
  );
  ensureColumn(
    db,
    "user_puzzles",
    "content_revision",
    "ALTER TABLE user_puzzles ADD COLUMN content_revision INTEGER NOT NULL DEFAULT 1"
  );
}

function migrateV35ToV36(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "app_settings",
    "premove_mode",
    "ALTER TABLE app_settings ADD COLUMN premove_mode TEXT NOT NULL DEFAULT 'single' " +
      "CHECK (premove_mode IN ('off', 'single', 'multiple'))"
  );
}

function migrateV36ToV37(db: SyncSqliteDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS opening_node_evals (
      fen_key TEXT PRIMARY KEY,
      depth INTEGER NOT NULL CHECK (depth >= 0),
      lines_json TEXT NOT NULL,
      maia_rating_band INTEGER,
      maia_move_probs_json TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS opening_puzzles (
      id TEXT PRIMARY KEY,
      fen_key TEXT NOT NULL,
      color TEXT NOT NULL CHECK (color IN ('w', 'b')),
      ply INTEGER NOT NULL,
      move_number INTEGER NOT NULL,
      puzzle_kind TEXT NOT NULL CHECK (puzzle_kind IN ('line', 'arrow_duel')),
      initial_fen TEXT NOT NULL,
      solution_moves_json TEXT NOT NULL,
      stockfish_eval REAL,
      stockfish_best_move TEXT,
      stockfish_eval_after_first_move REAL,
      punishment_line_json TEXT,
      themes_json TEXT NOT NULL,
      rating INTEGER NOT NULL,
      caliber_score REAL,
      canonical_line TEXT,
      sample_game_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1))
    );

    CREATE INDEX IF NOT EXISTS opening_puzzles_fen_key_idx
      ON opening_puzzles(fen_key, archived);

    CREATE INDEX IF NOT EXISTS opening_node_evals_updated_at_idx
      ON opening_node_evals(updated_at DESC);

    CREATE INDEX IF NOT EXISTS imported_games_platform_username_played_idx
      ON imported_games(platform, username, played_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS opening_game_moves (
      game_id TEXT PRIMARY KEY REFERENCES imported_games(id) ON DELETE CASCADE,
      pgn_signature TEXT NOT NULL,
      user_color TEXT NOT NULL CHECK (user_color IN ('w', 'b')),
      played_at_ms INTEGER NOT NULL,
      outcome TEXT NOT NULL CHECK (outcome IN ('win', 'draw', 'loss')),
      time_class TEXT,
      user_rating INTEGER,
      eco TEXT,
      opening_name TEXT,
      moves_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS opening_game_moves_color_played_idx
      ON opening_game_moves(user_color, played_at_ms DESC);

    CREATE TABLE IF NOT EXISTS opening_repertoire_cache (
      cache_key TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

function migrateV37ToV38(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "opening_node_evals",
    "requested_multipv",
    "ALTER TABLE opening_node_evals ADD COLUMN requested_multipv INTEGER"
  );
  ensureColumn(
    db,
    "opening_node_evals",
    "maia_full_legal",
    "ALTER TABLE opening_node_evals ADD COLUMN maia_full_legal INTEGER NOT NULL DEFAULT 0 CHECK (maia_full_legal IN (0, 1))"
  );
}

function migrateV38ToV39(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "games_v1_sync_state",
    "outbox_seeded_at",
    "ALTER TABLE games_v1_sync_state ADD COLUMN outbox_seeded_at TEXT"
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS games_v1_outbox (
      kind TEXT NOT NULL,
      entity_key TEXT NOT NULL,
      enqueued_at TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
      PRIMARY KEY (kind, entity_key)
    );

    CREATE INDEX IF NOT EXISTS games_v1_outbox_enqueued_at_idx
      ON games_v1_outbox(enqueued_at, kind, entity_key);
  `);
}

function migrateV39ToV40(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "opening_node_evals",
    "maia_updated_at",
    "ALTER TABLE opening_node_evals ADD COLUMN maia_updated_at TEXT"
  );
}

function migrateV40ToV41(db: SyncSqliteDatabase): void {
  const hadTriageTable = hasTable(db, "opening_triage_decisions");
  // Intentionally no narrow CHECK constraint on `status` so future triage statuses
  // from newer clients round-trip cleanly across older clients during CloudKit sync.
  db.exec(`
    CREATE TABLE IF NOT EXISTS opening_triage_decisions (
      decision_key TEXT PRIMARY KEY,
      color TEXT NOT NULL CHECK (color IN ('w', 'b')),
      fen_key TEXT NOT NULL,
      move_uci TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  // One-time GamesV1 zone-token reset ONLY when upgrading from a pre-v41 schema without
  // `opening_triage_decisions`, so any `opening_triage` records skipped past a v40 token
  // are backfilled on the next sync while idempotent drift repairs never clear the token.
  if (!hadTriageTable && hasTable(db, "games_v1_sync_state")) {
    db.exec(`
      UPDATE games_v1_sync_state
      SET server_change_token = NULL,
          server_change_token_fingerprint = NULL
      WHERE server_change_token IS NOT NULL;
    `);
  }
}

function decodeOpeningTriageDecisionRow(
  row: Record<string, unknown>
): StoredOpeningTriageDecision | undefined {
  if (
    typeof row.decision_key !== "string" ||
    (row.color !== "w" && row.color !== "b") ||
    typeof row.fen_key !== "string" ||
    typeof row.move_uci !== "string" ||
    typeof row.status !== "string" ||
    typeof row.updated_at !== "string"
  ) {
    return undefined;
  }
  return {
    decisionKey: row.decision_key,
    color: row.color,
    fenKey: row.fen_key,
    moveUci: row.move_uci,
    status: row.status as StoredOpeningTriageDecision["status"],
    updatedAt: row.updated_at
  };
}

function decodeOpeningGameMovesRow(
  row: Record<string, unknown>
): StoredOpeningGameMoves | undefined {
  if (
    typeof row.game_id !== "string" ||
    typeof row.pgn_signature !== "string" ||
    (row.user_color !== "w" && row.user_color !== "b") ||
    typeof row.played_at_ms !== "number" ||
    (row.outcome !== "win" && row.outcome !== "draw" && row.outcome !== "loss") ||
    typeof row.moves_json !== "string" ||
    typeof row.updated_at !== "string"
  ) {
    return undefined;
  }
  return {
    gameId: row.game_id,
    pgnSignature: row.pgn_signature,
    userColor: row.user_color,
    playedAtMs: row.played_at_ms,
    outcome: row.outcome,
    ...(typeof row.time_class === "string" && row.time_class.length > 0
      ? { timeClass: row.time_class }
      : {}),
    ...(typeof row.user_rating === "number" ? { userRating: row.user_rating } : {}),
    ...(typeof row.eco === "string" && row.eco.length > 0 ? { eco: row.eco } : {}),
    ...(typeof row.opening_name === "string" && row.opening_name.length > 0
      ? { openingName: row.opening_name }
      : {}),
    moves: decodeCompactOpeningMoves(row.moves_json),
    updatedAt: row.updated_at
  };
}

function decodeOpeningPuzzleRow(row: Record<string, unknown>): StoredOpeningPuzzle | undefined {
  if (
    typeof row.id !== "string" ||
    typeof row.fen_key !== "string" ||
    (row.color !== "w" && row.color !== "b") ||
    typeof row.initial_fen !== "string" ||
    typeof row.solution_moves_json !== "string" ||
    typeof row.themes_json !== "string"
  ) {
    return undefined;
  }
  try {
    const solutionMoves = JSON.parse(row.solution_moves_json) as string[];
    const themes = JSON.parse(row.themes_json) as string[];
    const punishmentLine =
      typeof row.punishment_line_json === "string"
        ? (JSON.parse(row.punishment_line_json) as string[])
        : undefined;
    return {
      id: row.id,
      fenKey: row.fen_key,
      color: row.color,
      ply: Number(row.ply ?? 0),
      moveNumber: Number(row.move_number ?? 1),
      puzzleKind: row.puzzle_kind === "arrow_duel" ? "arrow_duel" : "line",
      initialFen: row.initial_fen,
      solutionMoves: Array.isArray(solutionMoves) ? solutionMoves : [],
      ...(typeof row.stockfish_eval === "number" ? { stockfishEval: row.stockfish_eval } : {}),
      ...(typeof row.stockfish_best_move === "string"
        ? { stockfishBestMove: row.stockfish_best_move }
        : {}),
      ...(typeof row.stockfish_eval_after_first_move === "number"
        ? { stockfishEvalAfterFirstMove: row.stockfish_eval_after_first_move }
        : {}),
      ...(Array.isArray(punishmentLine) ? { punishmentLine } : {}),
      themes: Array.isArray(themes) ? themes : ["opening"],
      rating: Number(row.rating ?? 1500),
      ...(typeof row.caliber_score === "number" ? { caliberScore: row.caliber_score } : {}),
      ...(typeof row.canonical_line === "string" ? { canonicalLine: row.canonical_line } : {}),
      ...(typeof row.sample_game_id === "string" ? { sampleGameId: row.sample_game_id } : {}),
      createdAt: typeof row.created_at === "string" ? row.created_at : new Date(0).toISOString(),
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : new Date(0).toISOString(),
      archived: Boolean(row.archived)
    };
  } catch {
    return undefined;
  }
}

function decodeOpeningNodeEvalRow(row: Record<string, unknown>): StoredOpeningNodeEval | undefined {
  if (typeof row.fen_key !== "string" || typeof row.lines_json !== "string") {
    return undefined;
  }
  try {
    const lines = JSON.parse(row.lines_json) as RepertoireEngineLine[];
    if (!Array.isArray(lines)) return undefined;
    const maiaMoveProbabilities =
      typeof row.maia_move_probs_json === "string"
        ? (JSON.parse(row.maia_move_probs_json) as Record<string, number>)
        : undefined;
    return {
      fenKey: row.fen_key,
      depth: typeof row.depth === "number" ? row.depth : 0,
      ...(typeof row.requested_multipv === "number" && row.requested_multipv > 0
        ? { requestedMultiPv: row.requested_multipv }
        : {}),
      lines,
      ...(typeof row.maia_rating_band === "number" ? { maiaRatingBand: row.maia_rating_band } : {}),
      ...(maiaMoveProbabilities ? { maiaMoveProbabilities } : {}),
      ...(Boolean(row.maia_full_legal) ? { maiaFullLegal: true } : {}),
      ...(typeof row.maia_updated_at === "string" && row.maia_updated_at.length > 0
        ? { maiaUpdatedAt: row.maia_updated_at }
        : {}),
      updatedAt: typeof row.updated_at === "string" ? row.updated_at : new Date(0).toISOString()
    };
  } catch {
    return undefined;
  }
}

function migrateV21ToV22(db: SyncSqliteDatabase): void {
  ensureColumn(
    db,
    "sprint_sessions",
    "resume_json",
    "ALTER TABLE sprint_sessions ADD COLUMN resume_json TEXT"
  );
  db.exec(`
    CREATE TABLE IF NOT EXISTS survival_bests (
      challenge_type TEXT NOT NULL CHECK (challenge_type IN ('puzzle', 'arrow_duel')),
      min_rating INTEGER NOT NULL,
      max_rating INTEGER NOT NULL,
      rule_version INTEGER NOT NULL CHECK (rule_version > 0),
      score INTEGER NOT NULL CHECK (score >= 0),
      session_id TEXT NOT NULL,
      reached_at TEXT NOT NULL,
      PRIMARY KEY (challenge_type, min_rating, max_rating, rule_version)
    );

    CREATE TABLE IF NOT EXISTS survival_preferences (
      singleton_id INTEGER PRIMARY KEY CHECK (singleton_id = 1),
      puzzle_rating_source_run_id TEXT,
      arrow_duel_rating_source_run_id TEXT,
      guide_seen INTEGER NOT NULL DEFAULT 0 CHECK (guide_seen IN (0, 1))
    );

    INSERT OR IGNORE INTO survival_preferences (singleton_id, guide_seen)
    VALUES (1, 0);
  `);
  if (hasColumn(db, "sprint_sessions", "status") && hasColumn(db, "sprint_sessions", "started_at")) {
    db.exec(`
      CREATE INDEX IF NOT EXISTS sprint_sessions_survival_resume_idx
        ON sprint_sessions(status, started_at DESC, id DESC)
        WHERE resume_json IS NOT NULL;
    `);
  }
}

function readSchemaVersion(db: SyncSqliteDatabase): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version?: unknown } | undefined;
  const version = row?.user_version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
    throw new Error(`SQLite returned an invalid schema version: ${String(version)}`);
  }
  return version;
}

function setSchemaVersion(db: SyncSqliteDatabase, version: number): void {
  db.exec(`PRAGMA user_version = ${version}`);
}

function assertForeignKeyIntegrity(db: SyncSqliteDatabase): void {
  const violations = db.prepare("PRAGMA foreign_key_check").all();
  if (violations.length > 0) {
    throw new Error(`SQLite migration found ${violations.length} foreign key violation(s)`);
  }
}

function encodeStoredThemeSelection(config: CustomSprintConfigRecord): string | null {
  const themes = normalizeThemeSelection(config.themes);
  if (themes.length === 0) {
    return null;
  }
  return themes.length === 1 ? themes[0] as string : JSON.stringify(themes);
}

function customSprintConfigFromRow(row: CustomSprintConfigRow): CustomSprintConfigRecord {
  return {
    id: row.id,
    mode: row.mode,
    ratingKey: row.rating_key,
    durationSeconds: row.duration_seconds,
    perPuzzleSeconds: row.per_puzzle_seconds,
    targetCorrect: row.target_correct,
    maxMistakes: row.max_mistakes,
    ...decodeStoredThemeSelection(row.theme),
    lastStartedAt: row.last_started_at,
    playCount: row.play_count
  };
}

function decodeStoredThemeSelection(value: string | null): {
  themes?: string[];
} {
  if (value === null) {
    return {};
  }
  if (value.startsWith("[")) {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (Array.isArray(parsed) && parsed.every((theme) => typeof theme === "string")) {
        return decodedThemeSelection(parsed);
      }
    } catch {
      // Treat malformed or legacy scalar values as one theme below.
    }
  }
  return decodedThemeSelection([value]);
}

function decodedThemeSelection(themes: readonly string[]): { themes?: string[] } {
  const normalizedThemes = normalizeThemeSelection(themes);
  return normalizedThemes.length === 0 ? {} : { themes: normalizedThemes };
}

function puzzleFromRow(row: PuzzleRow): Puzzle {
  return {
    id: row.id,
    initialFen: row.initial_fen,
    solutionMoves: JSON.parse(row.moves_json) as string[],
    rating: row.rating,
    ...(row.arrow_duel_rating === null || row.arrow_duel_rating === undefined
      ? {}
      : { arrowDuelRating: row.arrow_duel_rating }),
    ...(row.rating_deviation === null ? {} : { ratingDeviation: row.rating_deviation }),
    ...(row.popularity === null ? {} : { popularity: row.popularity }),
    ...(row.nb_plays === null ? {} : { nbPlays: row.nb_plays }),
    themes: JSON.parse(row.themes_json) as string[],
    ...(row.game_url ? { gameUrl: row.game_url } : {}),
    openingTags: JSON.parse(row.opening_tags_json) as string[],
    source: row.source,
    ...(row.stockfish_eval === null ? {} : { stockfishEval: row.stockfish_eval }),
    ...(row.stockfish_bestmove ? { stockfishBestMove: row.stockfish_bestmove } : {}),
    ...(row.stockfish_eval_after_first_move === null
      ? {}
      : { stockfishEvalAfterFirstMove: row.stockfish_eval_after_first_move })
  };
}

function ratingFromRow(row: RatingRow): RatingRecord {
  return normalizeRatingRecord({
    key: row.key,
    generation: row.generation,
    rating: row.rating,
    ...(row.rating_deviation === null ? {} : { ratingDeviation: row.rating_deviation }),
    ...(row.volatility === null ? {} : { volatility: row.volatility }),
    games: row.games
  });
}

function reviewFromRow(row: ReviewRow): ReviewQueueState {
  return {
    puzzleId: row.puzzle_id,
    mode: row.mode,
    ratingKey: row.rating_key,
    dueDay: row.due_day,
    intervalDays: row.interval_days,
    reviewCount: row.review_count,
    successStreak: row.success_streak,
    lapseCount: row.lapse_count,
    lastResult: row.last_result,
    lastReviewedAt: row.last_reviewed_at,
    ...(row.enrolled_at === null ? {} : { enrolledAt: row.enrolled_at })
  };
}

function reviewRemovalFromRow(row: ReviewRemovalRow): ReviewScheduleRemoval {
  return {
    puzzleId: row.puzzle_id,
    mode: row.mode,
    ratingKey: row.rating_key,
    removedAt: row.removed_at
  };
}

function whatsNewSeenVersionField(value: string | null): { whatsNewSeenVersion?: string } {
  const version = normalizeWhatsNewSeenVersion(value);
  return version === undefined ? {} : { whatsNewSeenVersion: version };
}

function settingsFromRow(row: AppSettingsRow): PracticeSettings {
  const reminder = normalizeReviewReminderPreference(
    row.review_reminder_mode === "fixed"
      ? { mode: "fixed", fixedLocalTime: row.review_reminder_fixed_local_time ?? "" }
      : { mode: row.review_reminder_mode }
  );
  return {
    appearance: normalizeAppearancePreference(row.appearance),
    lightBoardTheme: normalizeBoardTheme(row.light_board_theme, DEFAULT_LIGHT_BOARD_THEME),
    darkBoardTheme: normalizeBoardTheme(row.dark_board_theme, DEFAULT_DARK_BOARD_THEME),
    pieceSet: normalizePieceSet(row.piece_set),
    language: normalizeLanguagePreference(row.language),
    ...whatsNewSeenVersionField(row.whats_new_seen_version),
    sync: {
      iCloudEnabled: intToBool(row.sync_icloud_enabled)
    },
    arrowDuel: {
      opponentReplyEnabled: intToBool(row.arrow_duel_opponent_reply_enabled ?? 1)
    },
    gameReview: {
      autoAddRecommendedToReview: intToBool(row.game_review_auto_add_recommended ?? 0),
      autoSyncCooldownMinutes: normalizeGameReviewAutoSyncCooldownMinutes(
        row.game_review_auto_sync_cooldown_minutes
      )
    },
    notifications: {
      reviewReminder: reminder
    },
    moveFeedback: {
      soundEnabled: intToBool(row.move_feedback_sound_enabled),
      hapticsEnabled: intToBool(row.move_feedback_haptics_enabled)
    },
    premoveMode: normalizePremoveMode(row.premove_mode),
    sprintGuides: {
      rulesSeen: intToBool(row.sprint_rules_guide_seen),
      activeSessionSeen: intToBool(row.sprint_active_session_guide_seen),
      arrowDuelSeen: intToBool(row.sprint_arrow_duel_guide_seen),
      focusedRunSeen: intToBool(row.sprint_focused_run_guide_seen),
      arrowDuelReplyCueStage: normalizeArrowDuelReplyCueStage(
        row.sprint_arrow_duel_reply_cue_stage
      )
    },
    onboarding: {
      welcomeSeen: intToBool(row.onboarding_welcome_seen ?? 0),
      gamesGuideSeen: intToBool(row.onboarding_games_guide_seen ?? 0),
      gameReviewGuideSeen: intToBool(row.onboarding_game_review_guide_seen ?? 0)
    }
  };
}

function preferredRating(local: RatingRecord, incoming: RatingRecord): RatingRecord {
  const normalizedLocal = normalizeRatingRecord(local);
  const normalizedIncoming = normalizeRatingRecord(incoming);
  if (normalizedIncoming.generation !== normalizedLocal.generation) {
    return normalizedIncoming.generation > normalizedLocal.generation ? normalizedIncoming : normalizedLocal;
  }
  if (normalizedIncoming.games !== normalizedLocal.games) {
    return normalizedIncoming.games > normalizedLocal.games ? normalizedIncoming : normalizedLocal;
  }
  return normalizedIncoming;
}

function sameRating(left: RatingRecord, right: RatingRecord): boolean {
  return left.key === right.key &&
    left.generation === right.generation &&
    left.rating === right.rating &&
    left.games === right.games &&
    left.ratingDeviation === right.ratingDeviation &&
    left.volatility === right.volatility;
}

function sameReviewQueue(left: ReviewQueueState | undefined, right: ReviewQueueState): boolean {
  return left !== undefined &&
    left.puzzleId === right.puzzleId &&
    left.mode === right.mode &&
    left.ratingKey === right.ratingKey &&
    left.dueDay === right.dueDay &&
    left.intervalDays === right.intervalDays &&
    left.reviewCount === right.reviewCount &&
    left.successStreak === right.successStreak &&
    left.lapseCount === right.lapseCount &&
    left.lastResult === right.lastResult &&
    left.lastReviewedAt === right.lastReviewedAt &&
    left.enrolledAt === right.enrolledAt;
}

function reviewContextForChange(change: ReviewScheduleChange): ReviewContext {
  return change.kind === "scheduled" ? change.review : change.removal;
}

function compareProgressV2Tombstones(
  left: ProgressV2Tombstone,
  right: ProgressV2Tombstone
): number {
  const priority = (kind: ProgressV2Tombstone["kind"]): number =>
    kind === "attempt" ? 0 : kind === "review_schedule" ? 1 : 2;
  return priority(left.kind) - priority(right.kind) ||
    left.kind.localeCompare(right.kind) ||
    left.entityKey.localeCompare(right.entityKey);
}

function sameReviewScheduleChange(
  left: ReviewScheduleChange | undefined,
  right: ReviewScheduleChange
): boolean {
  if (!left || left.kind !== right.kind) {
    return false;
  }
  if (left.kind === "removed" && right.kind === "removed") {
    return left.removal.removedAt === right.removal.removedAt &&
      sameReviewContext(left.removal, right.removal);
  }
  return left.kind === "scheduled" && right.kind === "scheduled" &&
    sameReviewQueue(left.review, right.review);
}

function attemptHistoryRowFromDbRow(row: AttemptHistoryDbRow): AttemptHistoryRow {
  const candidateOrder = optionalStringArrayFromJson(row.arrowDuelCandidateOrderJson);
  const {
    ratingAfter,
    submittedMove,
    elapsedMs,
    timingStatus,
    arrowDuelCandidateOrderJson: _arrowDuelCandidateOrderJson,
    unclear,
    unclearUpdatedAt,
    runId,
    runName,
    ...attempt
  } = row;
  return {
    ...attempt,
    ...(ratingAfter === null ? {} : { ratingAfter }),
    ...(submittedMove === null ? {} : { submittedMove }),
    ...(elapsedMs === null ? {} : { elapsedMs }),
    ...(timingStatus === null ? {} : { timingStatus }),
    ...(candidateOrder === undefined ? {} : { arrowDuelCandidateOrder: candidateOrder }),
    ...(unclearUpdatedAt === null ? {} : { unclear: unclear === 1, unclearUpdatedAt }),
    ...(runId === null || runId === undefined ? {} : { runId }),
    ...(runName === null || runName === undefined ? {} : { runName })
  };
}

function attemptEventFromHistoryRow(row: AttemptHistoryRow): AttemptEvent {
  return {
    id: row.id,
    source: row.source,
    sessionId: row.sessionId,
    puzzleId: row.puzzleId,
    mode: row.mode,
    ratingKey: row.ratingKey,
    result: row.result,
    ...(row.submittedMove === undefined ? {} : { submittedMove: row.submittedMove }),
    expectedMove: row.expectedMove,
    startedAt: row.startedAt,
    completedAt: row.completedAt,
    ...(row.elapsedMs === undefined ? {} : { elapsedMs: row.elapsedMs }),
    ...(row.timingStatus === undefined ? {} : { timingStatus: row.timingStatus }),
    ratingBefore: row.ratingBefore,
    ...(row.ratingAfter === undefined ? {} : { ratingAfter: row.ratingAfter }),
    ...(row.arrowDuelCandidateOrder === undefined ? {} : { arrowDuelCandidateOrder: row.arrowDuelCandidateOrder }),
    ...(row.unclearUpdatedAt === undefined
      ? {}
      : { unclear: Boolean(row.unclear), unclearUpdatedAt: row.unclearUpdatedAt })
  };
}

function optionalStringArrayFromJson(value: string | null): string[] | undefined {
  if (value === null) {
    return undefined;
  }
  const parsed = JSON.parse(value) as unknown;
  if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== "string")) {
    throw new Error("Stored Arrow Duel candidate order must be a string array");
  }
  return parsed;
}

function optionalHistoryStringArrayFromJson(value: string | null):
  | { status: "absent" }
  | { status: "valid"; value: string[] }
  | { status: "corrupt" } {
  try {
    const parsed = optionalStringArrayFromJson(value);
    return parsed === undefined ? { status: "absent" } : { status: "valid", value: parsed };
  } catch {
    // Keep the row readable, but preserve the corruption so consumers cannot
    // silently fabricate a different Arrow Duel candidate set for replay.
    return { status: "corrupt" };
  }
}

function positivePerPuzzleSecondsFromConfigJson(value: string): number | undefined {
  try {
    const parsed = JSON.parse(value) as { perPuzzleSeconds?: unknown };
    return typeof parsed.perPuzzleSeconds === "number" &&
      Number.isInteger(parsed.perPuzzleSeconds) &&
      parsed.perPuzzleSeconds > 0
      ? parsed.perPuzzleSeconds
      : undefined;
  } catch {
    return undefined;
  }
}

function countRows(db: SyncSqliteDatabase, table: string, where?: string): number {
  const sql = `SELECT COUNT(*) AS count FROM ${table}${where ? ` WHERE ${where}` : ""}`;
  return (db.prepare(sql).get() as { count: number }).count;
}

function exportedSprintSessionFromRow(row: SprintSessionExportRow): ExportedSprintSession {
  const config = sprintSessionConfigFromConfigJson(row.configJson);
  const ratingAnchor = sprintSessionRatingAnchorFromConfigJson(row.configJson);
  return {
    id: row.id,
    mode: row.mode,
    ratingKey: row.ratingKey,
    ...(row.ratingGeneration === null ? {} : { ratingGeneration: row.ratingGeneration }),
    startedAt: row.startedAt,
    ...(row.completedAt === null ? {} : { completedAt: row.completedAt }),
    ...(row.endReason ? { endReason: row.endReason } : {}),
    status: row.status,
    correctCount: row.correctCount,
    mistakeCount: row.mistakeCount,
    ratingBefore: row.ratingBefore,
    ...ratingAnchor,
    ...(row.ratingAfter === null ? {} : { ratingAfter: row.ratingAfter }),
    ...(row.runId == null || row.runKind == null || row.runName == null
      ? {}
      : { run: { id: row.runId, kind: row.runKind, name: row.runName } }),
    ...(config === undefined ? {} : { config })
  };
}

function resumableSprintJson(state: SprintState): string | null {
  const supportsResume =
    (state.config.survival !== undefined && state.survival !== undefined) ||
    state.config.tacticalFocus !== undefined;
  return supportsResume && (state.status === "active" || state.status === "paused")
    ? JSON.stringify(state)
    : null;
}

function sprintStateFromResumeJson(value: string, expectedId: string): SprintState {
  const parsed = JSON.parse(value) as unknown;
  if (!isJsonObject(parsed)) {
    throw new Error(`Stored resumable Run ${expectedId} is not an object`);
  }
  const state = parsed as unknown as SprintState;
  const isSurvival = state.config?.survival !== undefined && state.survival !== undefined;
  const isFocused = state.config?.tacticalFocus !== undefined;
  if (
    state.id !== expectedId ||
    (state.status !== "active" && state.status !== "paused") ||
    (!isSurvival && !isFocused) ||
    !Array.isArray(state.puzzles) ||
    !state.currentPuzzle
  ) {
    throw new Error(`Stored resumable Run ${expectedId} is incomplete`);
  }
  return state;
}

function compareResumableFocusedSprints(left: SprintState, right: SprintState): number {
  return focusedSprintActivityAt(right).localeCompare(focusedSprintActivityAt(left)) ||
    right.id.localeCompare(left.id);
}

function focusedSprintActivityAt(state: SprintState): string {
  return state.pausedAt ?? state.currentPuzzleStartedAt ?? state.startedAt;
}

function practiceRunFromRow(row: PracticeRunRow): PracticeRunRecord {
  const themes = optionalStringArrayFromJson(row.themes_json);
  const puzzleTiming = row.slow_after_seconds === undefined || row.timeout_after_seconds === undefined
    ? defaultRunPuzzleTiming(row.per_puzzle_seconds)
    : {
        slowAfterSeconds: row.slow_after_seconds,
        timeoutAfterSeconds: row.timeout_after_seconds
      };
  const opponentReply = row.mode === "arrow_duel"
    ? resolveOpponentReplyConfig(
        row.mode,
        row.opponent_reply_enabled === undefined || row.opponent_reply_seconds === undefined
          ? undefined
          : {
              enabled: intToBool(row.opponent_reply_enabled),
              seconds: row.opponent_reply_seconds
            }
      )
    : undefined;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    mode: row.mode,
    ratingKey: row.rating_key,
    durationSeconds: row.duration_seconds,
    perPuzzleSeconds: row.per_puzzle_seconds,
    puzzleTiming,
    targetCorrect: row.target_correct,
    maxMistakes: row.max_mistakes,
    ...(opponentReply === undefined ? {} : { opponentReply }),
    ...(themes === undefined ? {} : { themes }),
    homeOrder: row.home_order,
    archived: intToBool(row.archived),
    updatedAt: row.updated_at
  };
}

function normalizedRunOpponentReply(run: PracticeRunRecord): {
  enabled: boolean;
  seconds: number;
} {
  return resolveOpponentReplyConfig(run.mode, run.opponentReply) ?? {
    enabled: false,
    seconds: DEFAULT_OPPONENT_REPLY_SECONDS
  };
}

function normalizedRunPuzzleTiming(run: PracticeRunRecord): {
  slowAfterSeconds: number | null;
  timeoutAfterSeconds: number | null;
} {
  return run.puzzleTiming ?? defaultRunPuzzleTiming(run.perPuzzleSeconds);
}

function defaultRunPuzzleTiming(perPuzzleSeconds: number): {
  slowAfterSeconds: number | null;
  timeoutAfterSeconds: number | null;
} {
  return defaultPuzzleTimingPolicy(perPuzzleSeconds);
}

function isTacticalProfileEvidenceSession(
  session:
    | Pick<SprintState, "completedAt" | "config">
    | Pick<ExportedSprintSession, "completedAt" | "config">
    | undefined
): boolean {
  return Boolean(
    session?.completedAt &&
    session.config &&
    session.config.tacticalFocus === undefined &&
    session.config.survival === undefined &&
    session.config.userGamePuzzles === undefined &&
    namedThemesForSelection(session.config.themes).length === 0
  );
}

function buildUserPuzzleFilterSql(
  filter?: Omit<UserPuzzleFilter, "limit">
): { whereSql: string; params: SyncSqliteValue[] } {
  const clauses: string[] = [];
  const params: SyncSqliteValue[] = [];
  if (!filter?.includeArchived) {
    clauses.push("archived = 0");
  }
  if (filter?.puzzleKind !== undefined) {
    clauses.push("puzzle_kind = ?");
    params.push(filter.puzzleKind);
  }
  if (filter?.gameId !== undefined) {
    clauses.push("game_id = ?");
    params.push(filter.gameId);
  }
  if (filter?.timeClass !== undefined) {
    clauses.push("time_class = ?");
    params.push(filter.timeClass);
  }
  if (filter?.minRating !== undefined) {
    clauses.push("rating >= ?");
    params.push(filter.minRating);
  }
  if (filter?.maxRating !== undefined) {
    clauses.push("rating <= ?");
    params.push(filter.maxRating);
  }
  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
    params
  };
}

function buildImportedGameFilterSql(
  filter?: Omit<GameListFilter, "limit" | "offset">
): { whereSql: string; params: SyncSqliteValue[] } {
  const clauses: string[] = [];
  const params: SyncSqliteValue[] = [];
  if (filter?.platform !== undefined) {
    clauses.push("platform = ?");
    params.push(filter.platform);
  }
  if (filter?.username !== undefined) {
    clauses.push("LOWER(username) = ?");
    params.push(filter.username.trim().toLowerCase());
  }
  if (filter?.timeClasses !== undefined && filter.timeClasses.length > 0) {
    const normalized = filter.timeClasses.map((tc) => tc.trim().toLowerCase());
    const placeholders = normalized.map(() => "?").join(", ");
    clauses.push(`LOWER(time_class) IN (${placeholders})`);
    params.push(...normalized);
  } else if (filter?.timeClass !== undefined) {
    clauses.push("LOWER(time_class) = ?");
    params.push(filter.timeClass.trim().toLowerCase());
  }
  if (filter?.analysisStatus !== undefined) {
    if (filter.analysisStatus === "analyzed") {
      clauses.push("analysis_status IN ('pass1_done', 'complete')");
    } else if (filter.analysisStatus === "unanalyzed") {
      clauses.push("analysis_status IN ('none', 'partial')");
    } else {
      clauses.push("analysis_status = ?");
      params.push(filter.analysisStatus);
    }
  }
  return {
    whereSql: clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "",
    params
  };
}

function linkedAccountFromRow(row: LinkedAccountRow): LinkedGameAccount {
  return {
    platform: row.platform,
    username: row.username,
    ...(row.last_synced_at === null ? {} : { lastSyncedAt: row.last_synced_at }),
    createdAt: row.created_at
  };
}

function importedGameFromRow(row: ImportedGameRow): StoredImportedGame {
  return {
    id: row.id,
    platform: row.platform,
    username: row.username,
    userColor: row.user_color,
    playedAt: row.played_at,
    timeControl: row.time_control,
    timeClass: row.time_class,
    rated: intToBool(row.rated),
    ...(row.url === null ? {} : { url: row.url }),
    white: {
      username: row.white_username,
      ...(row.white_rating === null ? {} : { rating: row.white_rating }),
      isAi: intToBool(row.white_is_ai)
    },
    black: {
      username: row.black_username,
      ...(row.black_rating === null ? {} : { rating: row.black_rating }),
      isAi: intToBool(row.black_is_ai)
    },
    winner: row.winner,
    termination: row.termination,
    ...(row.eco === null ? {} : { eco: row.eco }),
    ...(row.opening === null ? {} : { opening: row.opening }),
    pgn: row.pgn,
    analysisStatus: row.analysis_status,
    analysisCheckpointPly: row.analysis_checkpoint_ply,
    ...(row.white_accuracy === null ? {} : { whiteAccuracy: row.white_accuracy }),
    ...(row.black_accuracy === null ? {} : { blackAccuracy: row.black_accuracy }),
    puzzleCount: row.puzzle_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function gamePlyEvalFromRow(row: GamePlyEvalRow): StoredGamePlyEval {
  return normalizeStoredGamePlyEvalMateSign({
    gameId: row.game_id,
    ply: row.ply,
    moveNumber: row.move_number,
    color: row.color,
    uci: row.uci,
    san: row.san,
    fenBefore: row.fen_before,
    fenAfter: row.fen_after,
    evalKind: row.eval_kind,
    whiteScore: row.white_score,
    sideToMoveScore: row.side_to_move_score,
    whiteWinPercent: row.white_win_percent,
    moverWinPercentBefore: row.mover_win_percent_before,
    moverWinPercentAfter: row.mover_win_percent_after,
    winPercentLoss: row.win_percent_loss,
    ...(row.best_move === null ? {} : { bestMove: row.best_move }),
    classification: row.classification,
    ...(row.clock_remaining_sec === null ? {} : { clockRemainingSec: row.clock_remaining_sec }),
    ...(row.time_spent_sec === null ? {} : { timeSpentSec: row.time_spent_sec }),
    clockBucket: row.clock_bucket,
    isKeyMomentCandidate: intToBool(row.is_key_moment_candidate),
    fromPreExistingEval: intToBool(row.from_pre_existing_eval),
    deepVerified: intToBool(row.deep_verified)
  });
}

function userPuzzleFromRow(row: UserPuzzleRow): StoredUserPuzzle {
  return {
    id: row.id,
    gameId: row.game_id,
    gamePly: row.game_ply,
    gameMoveNumber: row.game_move_number,
    puzzleKind: row.puzzle_kind,
    momentKind: row.game_moment_kind,
    initialFen: row.initial_fen,
    solutionMoves: JSON.parse(row.solution_moves_json) as string[],
    ...(row.stockfish_eval === null ? {} : { stockfishEval: row.stockfish_eval }),
    ...(row.stockfish_best_move === null ? {} : { stockfishBestMove: row.stockfish_best_move }),
    ...(row.stockfish_eval_after_first_move === null
      ? {}
      : { stockfishEvalAfterFirstMove: row.stockfish_eval_after_first_move }),
    ...(row.punishment_line_json === null
      ? {}
      : { punishmentLine: JSON.parse(row.punishment_line_json) as string[] }),
    themes: JSON.parse(row.themes_json) as string[],
    rating: row.rating,
    ...(row.rating_source === null || row.rating_source === undefined
      ? {}
      : { ratingSource: row.rating_source }),
    ...(row.opponent_name === null ? {} : { opponentName: row.opponent_name }),
    ...(row.played_at === null ? {} : { playedAt: row.played_at }),
    ...(row.time_class === null ? {} : { timeClass: row.time_class }),
    ...(row.clock_remaining_sec === null ? {} : { clockRemainingSec: row.clock_remaining_sec }),
    ...(row.time_spent_sec === null ? {} : { timeSpentSec: row.time_spent_sec }),
    ...(row.caliber_score === null ? {} : { caliberScore: row.caliber_score }),
    createdAt: row.created_at,
    archived: intToBool(row.archived),
    ...(row.archive_reason === "user" || row.archive_reason === "retired"
      ? { archiveReason: row.archive_reason }
      : {}),
    contentRevision: row.content_revision ?? 1
  };
}

function sprintSessionConfigJson(
  existingConfig: unknown,
  ratingAnchor: Pick<
    ExportedSprintSession,
    "ratingGamesBefore" | "ratingDeviationBefore" | "volatilityBefore"
  >
): string {
  const parsed = typeof existingConfig === "string"
    ? parseJsonObject(existingConfig)
    : isJsonObject(existingConfig)
      ? existingConfig
      : {};
  const hasCompleteAnchor =
    ratingAnchor.ratingGamesBefore !== undefined &&
    ratingAnchor.ratingDeviationBefore !== undefined &&
    ratingAnchor.volatilityBefore !== undefined;
  return JSON.stringify({
    ...parsed,
    ...(hasCompleteAnchor
      ? {
          ratingStateBefore: {
            games: ratingAnchor.ratingGamesBefore,
            ratingDeviation: ratingAnchor.ratingDeviationBefore,
            volatility: ratingAnchor.volatilityBefore
          }
        }
      : {})
  });
}

function sprintSessionRatingAnchorFromConfigJson(
  configJson: string | undefined
): Pick<
  ExportedSprintSession,
  "ratingGamesBefore" | "ratingDeviationBefore" | "volatilityBefore"
> {
  if (configJson === undefined) {
    return {};
  }
  const parsed = parseJsonObject(configJson);
  const anchor = isJsonObject(parsed.ratingStateBefore) ? parsed.ratingStateBefore : undefined;
  if (
    !anchor ||
    !isNonNegativeInteger(anchor.games) ||
    !isPositiveFiniteNumber(anchor.ratingDeviation) ||
    !isPositiveFiniteNumber(anchor.volatility)
  ) {
    return {};
  }
  return {
    ratingGamesBefore: anchor.games,
    ratingDeviationBefore: anchor.ratingDeviation,
    volatilityBefore: anchor.volatility
  };
}

function sprintSessionConfigFromConfigJson(
  configJson: string | undefined
): ExportedSprintSession["config"] | undefined {
  if (configJson === undefined) {
    return undefined;
  }
  const parsed = JSON.parse(configJson) as unknown;
  if (!isJsonObject(parsed)) {
    return parsed as ExportedSprintSession["config"];
  }
  const { ratingStateBefore: _ratingStateBefore, ...config } = parsed;
  return config as unknown as ExportedSprintSession["config"];
}

function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return isJsonObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function normalizedImportedSprintSession(session: ExportedSprintSession): ExportedSprintSession {
  if (session.status !== "active" && session.status !== "paused") {
    return { ...session };
  }
  return {
    ...session,
    status: "failed",
    completedAt: session.completedAt ?? session.startedAt
  };
}

function boolToInt(value: boolean): number {
  return value ? 1 : 0;
}

function intToBool(value: number): boolean {
  return value !== 0;
}

function normalizeArrowDuelReplyCueStage(value: number): 0 | 1 | 2 | 3 {
  return value === 1 || value === 2 || value === 3 ? value : 0;
}

// This is the frozen schema produced by migration 0 -> 1. Add a new migration
// instead of editing it after schema version 1 has shipped.
const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS app_settings (
  id TEXT PRIMARY KEY,
  sync_icloud_enabled INTEGER NOT NULL,
  sync_upload_allowed INTEGER NOT NULL,
  review_reminder_mode TEXT NOT NULL,
  review_reminder_fixed_local_time TEXT
);

CREATE TABLE IF NOT EXISTS puzzles (
  id TEXT PRIMARY KEY,
  initial_fen TEXT NOT NULL,
  moves_json TEXT NOT NULL,
  rating INTEGER NOT NULL,
  arrow_duel_rating INTEGER,
  rating_deviation INTEGER,
  popularity INTEGER,
  nb_plays INTEGER,
  themes_json TEXT NOT NULL,
  game_url TEXT,
  opening_tags_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL,
  stockfish_eval REAL,
  stockfish_bestmove TEXT,
  stockfish_eval_after_first_move REAL
);

CREATE TABLE IF NOT EXISTS ratings (
  key TEXT NOT NULL,
  generation INTEGER NOT NULL,
  rating INTEGER NOT NULL,
  rating_deviation REAL NOT NULL DEFAULT 350,
  volatility REAL NOT NULL DEFAULT 0.06,
  games INTEGER NOT NULL,
  PRIMARY KEY (key, generation)
);

CREATE TABLE IF NOT EXISTS sprint_sessions (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  rating_key TEXT NOT NULL,
  config_json TEXT NOT NULL,
  started_at TEXT NOT NULL,
  deadline_at TEXT NOT NULL,
  completed_at TEXT,
  status TEXT NOT NULL,
  end_reason TEXT,
  correct_count INTEGER NOT NULL,
  mistake_count INTEGER NOT NULL,
  rating_before INTEGER NOT NULL,
  rating_after INTEGER
);

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL DEFAULT 'sprint',
  session_id TEXT NOT NULL,
  puzzle_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  rating_key TEXT,
  result TEXT NOT NULL,
  submitted_move TEXT NOT NULL,
  expected_move TEXT NOT NULL,
  started_at TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  rating_before INTEGER NOT NULL,
  rating_after INTEGER,
  arrow_duel_candidate_order_json TEXT,
  FOREIGN KEY (session_id) REFERENCES sprint_sessions(id),
  FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
);

CREATE INDEX IF NOT EXISTS attempts_completed_at_idx ON attempts(completed_at);
CREATE INDEX IF NOT EXISTS attempts_result_idx ON attempts(result);
CREATE INDEX IF NOT EXISTS attempts_mode_idx ON attempts(mode);
CREATE INDEX IF NOT EXISTS attempts_session_id_idx ON attempts(session_id);
CREATE INDEX IF NOT EXISTS sprint_sessions_rating_key_completed_at_idx ON sprint_sessions(rating_key, completed_at);

CREATE TABLE IF NOT EXISTS custom_sprint_configs (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL,
  rating_key TEXT NOT NULL,
  duration_seconds INTEGER NOT NULL,
  per_puzzle_seconds INTEGER NOT NULL,
  target_correct INTEGER NOT NULL,
  max_mistakes INTEGER NOT NULL,
  theme TEXT,
  last_started_at TEXT NOT NULL,
  play_count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS custom_sprint_configs_last_started_at_idx ON custom_sprint_configs(last_started_at);

CREATE TABLE IF NOT EXISTS review_queue (
  puzzle_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'standard',
  rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
  due_at TEXT NOT NULL,
  interval_hours INTEGER NOT NULL,
  review_count INTEGER NOT NULL,
  success_streak INTEGER NOT NULL,
  lapse_count INTEGER NOT NULL,
  last_result TEXT NOT NULL,
  last_reviewed_at TEXT NOT NULL,
  PRIMARY KEY (puzzle_id, mode, rating_key),
  FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
);

CREATE INDEX IF NOT EXISTS review_queue_due_at_idx ON review_queue(due_at);

CREATE TABLE IF NOT EXISTS review_events (
  id TEXT PRIMARY KEY,
  puzzle_id TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'standard',
  rating_key TEXT NOT NULL DEFAULT 'standard 5/20',
  result TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  next_due_at TEXT NOT NULL,
  interval_hours INTEGER NOT NULL,
  FOREIGN KEY (puzzle_id) REFERENCES puzzles(id)
);
CREATE INDEX IF NOT EXISTS review_events_puzzle_id_idx ON review_events(puzzle_id);
CREATE INDEX IF NOT EXISTS review_events_reviewed_at_idx ON review_events(reviewed_at);
`;

const INDEX_V2_SQL = `
DROP INDEX IF EXISTS attempts_completed_at_idx;
DROP INDEX IF EXISTS attempts_result_idx;
DROP INDEX IF EXISTS attempts_mode_idx;
DROP INDEX IF EXISTS attempts_session_id_idx;
DROP INDEX IF EXISTS sprint_sessions_rating_key_completed_at_idx;
DROP INDEX IF EXISTS custom_sprint_configs_last_started_at_idx;
DROP INDEX IF EXISTS review_queue_due_at_idx;
DROP INDEX IF EXISTS review_events_reviewed_at_idx;

CREATE INDEX IF NOT EXISTS puzzles_rating_id_idx ON puzzles(rating, id);
CREATE INDEX IF NOT EXISTS attempts_completed_at_id_idx ON attempts(completed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS attempts_rating_key_completed_at_id_idx ON attempts(rating_key, completed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS attempts_session_result_completed_at_id_idx ON attempts(session_id, result, completed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS attempts_puzzle_id_completed_at_id_idx ON attempts(puzzle_id, completed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS sprint_sessions_rating_key_completed_at_id_idx ON sprint_sessions(rating_key, completed_at, id);
CREATE INDEX IF NOT EXISTS sprint_sessions_started_at_id_idx ON sprint_sessions(started_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS custom_sprint_configs_last_started_at_id_idx ON custom_sprint_configs(last_started_at DESC, id ASC);
CREATE INDEX IF NOT EXISTS review_queue_due_at_order_idx ON review_queue(due_at, puzzle_id, mode, rating_key);
CREATE INDEX IF NOT EXISTS review_events_puzzle_id_idx ON review_events(puzzle_id);
`;
