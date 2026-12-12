import type {
  AppReviewRequestAttempt,
  AttemptEvent,
  AttemptResult,
  CustomSprintConfigRecord,
  LanguagePreference,
  PremoveMode,
  Puzzle,
  PracticeRunRecord,
  PracticeRunSnapshot,
  RatingRecord,
  ReviewContext,
  ReviewQueueItem,
  ReviewQueueState,
  ReviewScheduleRemoval,
  SessionMistakeReviewItem,
  SprintMode,
  SprintConfig,
  SprintState,
  SurvivalBestRecord,
  SurvivalPreferences
} from "../../core/src/index.ts";
import { isReviewDay, reviewDayFor } from "../../core/src/index.ts";
import type { HistoryQuery, HistoryView, ReviewReminderSettings } from "../../core/src/index.ts";
import type { OnboardingGuideProgress, SprintGuideProgress } from "../../core/src/index.ts";
import type { AttemptHistoryRow, HistoryFilter, PuzzleSelectionFilter } from "./query-types.ts";
import type { PracticeProgressSummary } from "./rating-history.ts";
import type { ProgressV2PersistenceHost } from "./progress-v2-persistence.ts";
import type { GamesV1PersistenceHost } from "./games-sync-v1.ts";
import type { SurvivalPuzzleBatch, SurvivalPuzzleBatchInput } from "./puzzle-source.ts";
import type { GameReviewStore } from "./game-review-store.ts";
import type { MaiaPlayStore } from "./maia-play-store.ts";
import type { OpeningRepertoireStore } from "./opening-repertoire-store.ts";

export interface ClearSyncedHistoryResult {
  attempts: number;
  reviewEvents: number;
  reviewQueue: number;
  sprintSessions: number;
}

export interface ExportedSprintSession {
  id: string;
  mode: SprintMode;
  ratingKey: string;
  ratingGeneration?: number;
  startedAt: string;
  completedAt?: string;
  endReason?: SprintState["endReason"];
  status: SprintState["status"];
  correctCount: number;
  mistakeCount: number;
  ratingBefore: number;
  ratingAfter?: number;
  ratingGamesBefore?: number;
  ratingDeviationBefore?: number;
  volatilityBefore?: number;
  run?: PracticeRunSnapshot;
  config?: SprintConfig;
}

export interface LegacyReviewQueueState extends Omit<ReviewQueueState, "dueDay" | "intervalDays"> {
  dueAt: string;
  intervalHours: number;
}

export interface ExportedReviewQueueState extends ReviewQueueState {
  dueAt: string;
  intervalHours: number;
}

export interface LocalDataExport {
  schemaVersion: 1;
  settings: PracticeSettings;
  ratings: RatingRecord[];
  attempts: AttemptHistoryRow[];
  reviewQueue: ExportedReviewQueueState[];
  reviewRemovals?: ReviewScheduleRemoval[];
  sprintSessions: ExportedSprintSession[];
  practiceRuns: PracticeRunRecord[];
}

export interface LocalDataImport extends Omit<LocalDataExport, "reviewQueue" | "practiceRuns"> {
  reviewQueue: Array<ReviewQueueState | ExportedReviewQueueState | LegacyReviewQueueState>;
  practiceRuns?: PracticeRunRecord[];
}

export interface LocalDataImportResult {
  ratings: number;
  attempts: number;
  reviewQueue: number;
  sprintSessions: number;
  practiceRuns: number;
}

export interface LocalDataImportObserver {
  onAttemptChanged(
    previous: AttemptHistoryRow | undefined,
    next: AttemptHistoryRow
  ): void;
  onSprintSessionChanged(
    previous: ExportedSprintSession | undefined,
    next: ExportedSprintSession
  ): void;
}

// Device appearance override: follow the system, or force light or dark.
export type AppearancePreference = "system" | "light" | "dark";

export const BOARD_THEME_IDS = [
  "slate",
  "graphite",
  "brown",
  "green",
  "blue",
  "deep-blue",
  "purple",
  "walnut",
  "forest"
] as const;

export type BoardThemeId = (typeof BOARD_THEME_IDS)[number];

export const CHESS_PIECE_SET_IDS = [
  "default",
  "cburnett",
  "merida",
  "chessnut",
  "spatial",
  "fantasy"
] as const;

export type ChessPieceSetId = (typeof CHESS_PIECE_SET_IDS)[number];

export const DEFAULT_LIGHT_BOARD_THEME: BoardThemeId = "slate";
export const DEFAULT_DARK_BOARD_THEME: BoardThemeId = "graphite";
export const DEFAULT_PIECE_SET: ChessPieceSetId = "default";

export const GAME_REVIEW_AUTO_SYNC_COOLDOWN_OPTIONS = [0, 5, 10, 30] as const;

export type GameReviewAutoSyncCooldownMinutes =
  (typeof GAME_REVIEW_AUTO_SYNC_COOLDOWN_OPTIONS)[number];

export const DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES: GameReviewAutoSyncCooldownMinutes = 10;

export interface PracticeSettings {
  appearance: AppearancePreference;
  lightBoardTheme: BoardThemeId;
  darkBoardTheme: BoardThemeId;
  pieceSet: ChessPieceSetId;
  /**
   * Device-local language override: follow the OS language ("system") or force
   * one supported locale. Device-local: iCloud progress sync and local-data
   * import never carry it.
   */
  language?: LanguagePreference;
  /**
   * Release version whose What's New notes were last seen or skipped on this
   * device (for example "2.0.0"). Absent until recorded. Device-local: iCloud
   * progress sync and local-data import never carry it.
   */
  whatsNewSeenVersion?: string;
  /**
   * Device-local 2.0 onboarding and contextual guide progress. Excluded from
   * CloudKit ProgressV2 sync and local-data import.
   */
  onboarding?: OnboardingGuideProgress;
  sync: {
    iCloudEnabled: boolean;
  };
  arrowDuel: {
    opponentReplyEnabled: boolean;
  };
  /**
   * Device-local Game Review preferences. Excluded from CloudKit ProgressV2 sync
   * because imported games and user_puzzles stay local to each device.
   */
  gameReview?: {
    autoAddRecommendedToReview: boolean;
    /** Minimum minutes between automatic Games tab / foreground refreshes; 0 disables auto-sync. */
    autoSyncCooldownMinutes?: GameReviewAutoSyncCooldownMinutes;
  };
  notifications: {
    reviewReminder: ReviewReminderPreference;
  };
  moveFeedback: {
    soundEnabled: boolean;
    hapticsEnabled: boolean;
  };
  /**
   * Premove behavior across Play with Maia and Puzzles:
   * "off" disables premoves, "single" queues 1 move (replacing prior),
   * "multiple" chains up to 5 moves. Defaults to "single".
   */
  premoveMode?: PremoveMode;
  sprintGuides: SprintGuideProgress;
}

export type ReviewReminderPreference =
  | { mode: "smart" }
  | { mode: "fixed"; fixedLocalTime: string }
  | { mode: "off" };

export interface ReviewQueueDuePromotionResult {
  promotedCount: number;
  promotedDate?: string;
  dueDay?: string;
}

export interface PracticeRatingActivity {
  ratingKey: string;
  lastPlayedAt: string;
}

export interface GamesV1MutationVersions {
  games: number;
  openingEvals: number;
  userPuzzles: number;
  openingTriage: number;
}

export interface PracticeStore
  extends ProgressV2PersistenceHost,
    GamesV1PersistenceHost,
    GameReviewStore,
    MaiaPlayStore,
    OpeningRepertoireStore {
  seedPuzzles(puzzles: Puzzle[]): void;
  countPuzzles(filter?: PuzzleSelectionFilter): number;
  getPuzzle(id: string): Puzzle | undefined;
  selectPuzzles(filter: PuzzleSelectionFilter): Puzzle[];
  countSurvivalPuzzles(input: Pick<SurvivalPuzzleBatchInput, "challengeType" | "level">): number;
  selectSurvivalPuzzleBatch(input: SurvivalPuzzleBatchInput): SurvivalPuzzleBatch;
  getRating(key: string): RatingRecord;
  listRatings(): RatingRecord[];
  listPlayedRatings(): RatingRecord[];
  saveRating(record: RatingRecord): void;
  resetRating(key: string): RatingRecord;
  saveCustomSprintConfig(config: CustomSprintConfigRecord): void;
  listCustomSprintConfigs(): CustomSprintConfigRecord[];
  savePracticeRun(run: PracticeRunRecord): void;
  listPracticeRuns(): PracticeRunRecord[];
  getSettings(): PracticeSettings;
  saveSettings(settings: PracticeSettings): void;
  getReviewReminderPreference(): ReviewReminderPreference;
  saveReviewReminderPreference(preference: ReviewReminderPreference): ReviewReminderPreference;
  getReviewReminderSettings(): ReviewReminderSettings;
  getAppReviewRequestAttempt(): AppReviewRequestAttempt | undefined;
  saveAppReviewRequestAttempt(
    attempt: AppReviewRequestAttempt
  ): AppReviewRequestAttempt;
  createSprintSession(state: SprintState): void;
  updateSprintSession(state: SprintState): void;
  getResumableSurvivalSprint(id: string): SprintState | undefined;
  listResumableSurvivalSprints(): SprintState[];
  listResumableFocusedSprints(): SprintState[];
  listSurvivalBests(): SurvivalBestRecord[];
  saveSurvivalBest(record: SurvivalBestRecord): void;
  getSurvivalPreferences(): SurvivalPreferences;
  saveSurvivalPreferences(preferences: SurvivalPreferences): void;
  recordAttempt(attempt: AttemptEvent): void;
  setAttemptUnclear(attemptId: string, unclear: boolean, updatedAt: string): AttemptHistoryRow;
  getAttempt(attemptId: string): AttemptHistoryRow | undefined;
  countAttempts(filter?: HistoryFilter): number;
  listAttempts(filter?: HistoryFilter): AttemptHistoryRow[];
  getPracticeProgressSummary(nowMs: number, ratingKey: string): PracticeProgressSummary;
  listPracticeRatingActivity(): PracticeRatingActivity[];
  hasPlayedRatingKey(ratingKey: string): boolean;
  getSprintSessions(ids: readonly string[]): ExportedSprintSession[];
  listLatestTerminalFocusedSprintSessions(): ExportedSprintSession[];
  listSprintAttemptUtcDays(sessionIds: readonly string[]): string[];
  listSprintSessions(options?: { includeEndReason?: boolean }): ExportedSprintSession[];
  listSurvivalSessions(): ExportedSprintSession[];
  getTacticalProfileSourceRevision(): number;
  getGamesV1MutationVersions?(): GamesV1MutationVersions | undefined;
  exportLocalData(): LocalDataExport;
  importLocalData(
    data: LocalDataImport,
    observer?: LocalDataImportObserver
  ): LocalDataImportResult;
  clearSyncedHistory(now: string): ClearSyncedHistoryResult;
  getSessionMistakeReview(sessionId: string): SessionMistakeReviewItem[];
  scheduleMistakeReview(context: ReviewContext, now: string): ReviewQueueState;
  enrollReview(context: ReviewContext, now: string, initiatingAttemptId?: string, timeZone?: string): ReviewQueueState;
  removeReview(context: ReviewContext, now: string): ReviewScheduleRemoval;
  recordReviewResult(context: ReviewContext, result: AttemptResult, now: string): ReviewQueueState;
  getReviewQueueState(context: ReviewContext): ReviewQueueState | undefined;
  listReviewQueue(): ReviewQueueState[];
  listReviewRemovals(): ReviewScheduleRemoval[];
  pruneOrphanedReviewQueue(): number;
  promoteNextFutureReviewsToDue(now: string): ReviewQueueDuePromotionResult;
  getDueReviews(now: string): ReviewQueueState[];
  getDueReviewItems(now: string): ReviewQueueItem[];
  getHistoryView(query: HistoryQuery): HistoryView;
  transaction<T>(work: () => T): T;
}

export function exportReviewQueueState(review: ReviewQueueState): ExportedReviewQueueState {
  const [year, month, day] = review.dueDay.split("-").map(Number);
  const dueAt = new Date(year!, month! - 1, day!, 4, 0, 0, 0).toISOString();
  return {
    ...review,
    dueAt,
    intervalHours: review.intervalDays * 24
  };
}

export function normalizeImportedReviewQueueState(
  review: ReviewQueueState | ExportedReviewQueueState | LegacyReviewQueueState
): ReviewQueueState {
  if ("dueDay" in review && "intervalDays" in review && isReviewDay(review.dueDay)) {
    return {
      puzzleId: review.puzzleId,
      mode: review.mode,
      ratingKey: review.ratingKey,
      dueDay: review.dueDay,
      intervalDays: review.intervalDays,
      reviewCount: review.reviewCount,
      successStreak: review.successStreak,
      lapseCount: review.lapseCount,
      lastResult: review.lastResult,
      lastReviewedAt: review.lastReviewedAt,
      ...(review.enrolledAt === undefined ? {} : { enrolledAt: review.enrolledAt })
    };
  }
  if (!("dueAt" in review) || !("intervalHours" in review)) {
    throw new Error("Imported review queue entry has no valid due date");
  }
  return {
    puzzleId: review.puzzleId,
    mode: review.mode,
    ratingKey: review.ratingKey,
    dueDay: reviewDayFor(review.dueAt),
    intervalDays: Math.max(1, Math.ceil(review.intervalHours / 24)),
    reviewCount: review.reviewCount,
    successStreak: review.successStreak,
    lapseCount: review.lapseCount,
    lastResult: review.lastResult,
    lastReviewedAt: review.lastReviewedAt,
    ...(review.enrolledAt === undefined ? {} : { enrolledAt: review.enrolledAt })
  };
}
