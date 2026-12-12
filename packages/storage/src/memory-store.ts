import {
  buildHistoryView,
  curatedPuzzleThemes,
  clonePracticeRun,
  createDefaultRating,
  DEFAULT_MAIA_SETUP_PREFERENCES,
  defaultPracticeRuns,
  defaultSprintConfig,
  effectivePuzzleRating,
  enrollReviewContext,
  filterHistoryAttemptsForQuery,
  isUserGamePuzzleId,
  normalizeMaiaSetupPreferences,
  normalizeRatingRecord,
  mergePracticeRunCatalogs,
  namedThemesForSelection,
  orderReviewQueue,
  preferredReviewScheduleChange,
  removeReviewContext,
  resetRating as resetRatingRecord,
  buildSessionMistakeReview,
  reviewDayFor,
  resolveHistoryRange,
  scheduleMistakeForContext,
  scheduleReview,
  samePracticeRun,
  sameReviewContext,
  sideToMoveForHistoryPuzzle,
  survivalRunKey,
  updateAttemptUnclearState
} from "../../core/src/index.ts";
import type {
  AppReviewRequestAttempt,
  AttemptEvent,
  AttemptResult,
  ClockBucket,
  CustomSprintConfigRecord,
  ExtractedGamePuzzle,
  HistoryAttemptView,
  HistoryEloPoint,
  HistoryQuery,
  HistoryView,
  ImportedGameDraft,
  MaiaGameState,
  MaiaRatingRecord,
  MaiaSetupPreferences,
  MaiaTimeClass,
  Puzzle,
  PracticeRunRecord,
  RatingRecord,
  ReviewContext,
  ReviewQueueItem,
  ReviewQueueState,
  ReviewScheduleChange,
  ReviewScheduleRemoval,
  SessionMistakeReviewItem,
  SprintState,
  SurvivalBestRecord,
  SurvivalPreferences
} from "../../core/src/index.ts";
import {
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
import { selectUserGamePuzzlesFromStore } from "./composite-puzzle-source.ts";
import {
  extractedGamePuzzleToStoredUserPuzzle,
  filterOutUserGameProgressV2Data,
  hasMatchingUserPuzzleGradedIdentity,
  hasSameStoredUserPuzzleContent,
  inferUserGameMetaFromStoredGame,
  isExplicitlyUserArchivedPuzzle,
  isUserGameSprintSession,
  matchesGameAnalysisStatusFilter,
  matchesUserPuzzleFilter,
  maxGameAnalysisStatus,
  maxIsoTimestamp,
  nextIsoMillisecond,
  normalizeStoredGamePlyEvalMateSign,
  sameImportedGameDraft,
  storedUserPuzzleToPuzzle,
  USER_PUZZLE_CONTENT_REVISION,
  type CompleteGameAnalysisInput,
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
  type UserPuzzleFilter,
  userPuzzleDecisionKey,
  userPuzzleReviewContextFor
} from "./game-review-store.ts";
import type { AttemptHistoryRow, HistoryFilter, PuzzleSelectionFilter } from "./query-types.ts";
import type {
  ClearSyncedHistoryResult,
  ExportedSprintSession,
  GamesV1MutationVersions,
  LocalDataImport,
  LocalDataImportObserver,
  LocalDataImportResult,
  LocalDataExport,
  PracticeRatingActivity,
  PracticeSettings,
  PracticeStore,
  ReviewQueueDuePromotionResult
} from "./practice-store.ts";
import type { SurvivalPuzzleBatch, SurvivalPuzzleBatchInput } from "./puzzle-source.ts";
import {
  eligibleSurvivalPuzzles,
  selectSurvivalPuzzleBatchFromPuzzles
} from "./survival-puzzle-selection.ts";
import { exportReviewQueueState, normalizeImportedReviewQueueState } from "./practice-store.ts";
import { buildPracticeProgressSummary } from "./rating-history.ts";
import { clonePracticeSettings, defaultPracticeSettings, reviewReminderPreferenceToSettings } from "./practice-settings.ts";
import type { ReviewReminderPreference } from "./practice-store.ts";
import type { ReviewReminderSettings } from "../../core/src/index.ts";
import {
  InMemoryProgressV2Persistence,
  type ProgressV2Tombstone
} from "./progress-v2-persistence.ts";
import {
  applyGamesV1BatchToTarget,
  extractGamesV1Preferences,
  GAMES_V1_OUTBOX_KIND_PRIORITY,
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
import {
  selectUniquePuzzles,
  selectUniquePuzzlesForRatingBands
} from "./puzzle-selection.ts";
import type {
  RatingBandPuzzleSelection,
  RatingBandPuzzleSelectionInput
} from "./puzzle-source.ts";
import { preferredSprintSession, sameSprintSession } from "./sprint-session-sync.ts";
import { cloneAttemptHistoryRow, preferredAttemptHistoryRow, sameAttemptHistoryRow } from "./attempt-sync.ts";
import {
  compatiblePracticeRun,
  compatiblePracticeRunMergeInputs
} from "./practice-run-sync.ts";

export class MemoryStore implements PracticeStore {
  private readonly puzzles = new Map<string, Puzzle>();
  private readonly ratings = new Map<string, RatingRecord>();
  private readonly customSprintConfigs = new Map<string, CustomSprintConfigRecord>();
  private readonly practiceRuns = new Map<string, PracticeRunRecord>(
    defaultPracticeRuns().map((run) => [run.id, run])
  );
  private readonly sessions = new Map<string, SprintState>();
  private readonly survivalBests = new Map<string, SurvivalBestRecord>();
  private survivalPreferences: SurvivalPreferences = { guideSeen: false };
  private readonly attempts: AttemptEvent[] = [];
  private readonly reviewQueue = new Map<string, ReviewQueueState>();
  private readonly reviewRemovals = new Map<string, ReviewScheduleRemoval>();
  private readonly linkedAccounts = new Map<string, LinkedGameAccount>();
  private readonly importedGames = new Map<string, StoredImportedGame>();
  private readonly gamePlyEvals = new Map<string, Map<number, StoredGamePlyEval>>();
  private readonly userPuzzles = new Map<string, StoredUserPuzzle>();
  private readonly maiaRatings = new Map<MaiaTimeClass, MaiaRatingRecord>();
  private readonly maiaRatedGames = new Map<string, MaiaRatedGameRecord>();
  private readonly maiaRatingAnchors = new Map<MaiaTimeClass, MaiaRatingAnchorRecord>();
  private maiaSetupPreferences: MaiaSetupPreferences = normalizeMaiaSetupPreferences(
    DEFAULT_MAIA_SETUP_PREFERENCES
  );
  private activeMaiaGame: MaiaGameState | undefined;
  private openingNodeEvals = new Map<string, StoredOpeningNodeEval>();
  private openingPuzzles = new Map<string, StoredOpeningPuzzle>();
  private openingGameMoves = new Map<string, StoredOpeningGameMoves>();
  private openingRepertoireCache = new Map<string, StoredOpeningRepertoireCache>();
  private openingTriageDecisions = new Map<string, StoredOpeningTriageDecision>();
  private settings = defaultPracticeSettings();
  private appReviewRequestAttempt: AppReviewRequestAttempt | undefined;
  private tacticalProfileSourceRevision = 0;
  private readonly gamesV1MutationVersions: GamesV1MutationVersions = {
    games: 0,
    openingEvals: 0,
    userPuzzles: 0,
    openingTriage: 0
  };
  private gamesV1State: GamesV1LocalState = { zoneInitialized: false };
  private readonly gamesV1SyncedHashes = new Map<string, string>();
  private readonly gamesV1Tombstones = new Map<string, GamesV1Tombstone>();
  private readonly gamesV1Outbox = new Map<string, GamesV1OutboxEntry>();
  private gamesV1OutboxSuppressed = false;
  readonly progressV2 = new InMemoryProgressV2Persistence(
    () => this.exportProgressV2Data(),
    (tombstones) => this.applyProgressV2MemoryTombstones(tombstones)
  );
  readonly gamesV1: GamesV1Persistence = {
    readState: () => ({ ...this.gamesV1State }),
    writeState: (patch) => {
      this.applyGamesV1StatePatch(patch);
    },
    readSyncedHashes: () => new Map(this.gamesV1SyncedHashes),
    writeSyncedHashes: (updates, deletes) => {
      for (const [k, v] of updates) {
        this.gamesV1SyncedHashes.set(k, v);
      }
      if (deletes) {
        for (const k of deletes) {
          this.gamesV1SyncedHashes.delete(k);
        }
      }
    },
    stageOutbox: (entries, enqueuedAt) => {
      this.stageGamesV1Outbox(entries, enqueuedAt);
    },
    listOutbox: (limit) => this.listGamesV1Outbox(limit),
    hasOutbox: (identity) => this.gamesV1Outbox.has(gamesV1IdentityMapKey(identity)),
    getOutboxStats: () => this.getGamesV1OutboxStats(),
    acknowledgeOutbox: (entries, pushedAt) => {
      this.acknowledgeGamesV1Outbox(entries, pushedAt);
    },
    resolveOutboxRecordValues: (identities) => this.resolveGamesV1OutboxRecordValues(identities),
    listTombstones: () => [...this.gamesV1Tombstones.values()].map((t) => ({ ...t })),
    recordTombstones: (tombstones) => {
      this.recordGamesV1Tombstones(tombstones);
    },
    clearTombstone: (identity) => {
      this.gamesV1Tombstones.delete(gamesV1IdentityMapKey(identity));
    },
    exportGamesV1Snapshot: () => this.exportGamesV1Snapshot(),
    applyGamesV1RemoteBatch: (batch, statePatch, syncedHashUpdates) =>
      this.applyGamesV1RemoteBatchInternal(batch, statePatch, syncedHashUpdates)
  };

  seedPuzzles(puzzles: Puzzle[]): void {
    for (const puzzle of puzzles) {
      this.puzzles.set(puzzle.id, puzzle);
    }
  }

  countPuzzles(filter?: PuzzleSelectionFilter): number {
    if (filter === undefined) {
      return [...this.puzzles.values()].filter((puzzle) => puzzle.source !== "user_game").length;
    }
    return this.selectPuzzles(filter).length;
  }

  getPuzzle(id: string): Puzzle | undefined {
    if (isUserGamePuzzleId(id)) {
      const stored = this.userPuzzles.get(id);
      if (stored) {
        return storedUserPuzzleToPuzzle(stored);
      }
      const openingStored = this.openingPuzzles.get(id);
      if (openingStored) {
        return storedOpeningPuzzleToPuzzle(openingStored);
      }
    }
    return this.puzzles.get(id);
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
    const packPool = [...this.puzzles.values()].filter(
      (puzzle) =>
        puzzle.source !== "user_game" ||
        (explicitUserIds !== undefined && explicitUserIds.has(puzzle.id))
    );

    if (source === "pack") {
      return selectUniquePuzzles({
        puzzles: packPool.sort((left, right) =>
          filter.preferredRating === undefined
            ? left.rating - right.rating || left.id.localeCompare(right.id)
            : Math.abs(left.rating - filter.preferredRating) -
                Math.abs(right.rating - filter.preferredRating) ||
              left.id.localeCompare(right.id)
        ),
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
    return eligibleSurvivalPuzzles(
      [...this.puzzles.values()].filter((puzzle) => puzzle.source !== "user_game"),
      input
    ).length;
  }

  selectSurvivalPuzzleBatch(input: SurvivalPuzzleBatchInput): SurvivalPuzzleBatch {
    return selectSurvivalPuzzleBatchFromPuzzles(
      [...this.puzzles.values()].filter((puzzle) => puzzle.source !== "user_game"),
      input
    );
  }

  selectPuzzlesForRatingBands(
    input: RatingBandPuzzleSelectionInput
  ): RatingBandPuzzleSelection[] {
    const source = input.filter.source ?? "pack";
    const pool =
      source === "user_game"
        ? this.listUserPuzzles({ includeArchived: false }).map(storedUserPuzzleToPuzzle)
        : source === "all"
          ? [
              ...[...this.puzzles.values()].filter((puzzle) => puzzle.source !== "user_game"),
              ...this.listUserPuzzles({ includeArchived: false }).map(storedUserPuzzleToPuzzle)
            ]
          : [...this.puzzles.values()].filter((puzzle) => puzzle.source !== "user_game");
    return selectUniquePuzzlesForRatingBands(pool, input);
  }

  getRating(key: string): RatingRecord {
    const existing = [...this.ratings.values()]
      .filter((rating) => rating.key === key)
      .sort((left, right) => right.generation - left.generation)[0];
    if (existing) {
      return normalizeRatingRecord(existing);
    }
    const created = createDefaultRating(key);
    this.saveRating(created);
    return created;
  }

  listRatings(): RatingRecord[] {
    const latest = new Map<string, RatingRecord>();
    for (const rating of this.ratings.values()) {
      const previous = latest.get(rating.key);
      if (!previous || rating.generation > previous.generation) {
        latest.set(rating.key, rating);
      }
    }
    return [...latest.values()]
      .map((rating) => normalizeRatingRecord(rating))
      .sort((left, right) => left.key.localeCompare(right.key));
  }

  listPlayedRatings(): RatingRecord[] {
    const playedKeys = new Set<string>();
    for (const rating of this.ratings.values()) {
      if (rating.games > 0) {
        playedKeys.add(rating.key);
      }
    }
    for (const session of this.sessions.values()) {
      if (session.completedAt && session.ratingAfter !== undefined) {
        playedKeys.add(session.config.ratingKey);
      }
    }
    return this.listRatings().filter((rating) => playedKeys.has(rating.key));
  }

  saveRating(record: RatingRecord): void {
    const normalized = normalizeRatingRecord(record);
    this.ratings.set(
      `${normalized.key}\u001f${normalized.generation}`,
      normalized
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
    this.customSprintConfigs.set(config.id, cloneCustomSprintConfig(config));
  }

  listCustomSprintConfigs(): CustomSprintConfigRecord[] {
    return [...this.customSprintConfigs.values()]
      .map(cloneCustomSprintConfig)
      .sort((left, right) =>
        right.lastStartedAt.localeCompare(left.lastStartedAt) || left.id.localeCompare(right.id)
      );
  }

  savePracticeRun(run: PracticeRunRecord): void {
    this.practiceRuns.set(run.id, compatiblePracticeRun(run));
  }

  listPracticeRuns(): PracticeRunRecord[] {
    return [...this.practiceRuns.values()]
      .map(clonePracticeRun)
      .sort((left, right) => Number(left.archived) - Number(right.archived)
        || left.homeOrder - right.homeOrder
        || left.id.localeCompare(right.id));
  }

  getSettings(): PracticeSettings {
    return clonePracticeSettings(this.settings);
  }

  saveSettings(settings: PracticeSettings): void {
    const previous = this.settings;
    const next = clonePracticeSettings(settings);
    this.settings = next;
    if (!this.gamesV1OutboxSuppressed) {
      const prevSynced = extractGamesV1Preferences(previous, this.maiaSetupPreferences);
      const nextSynced = extractGamesV1Preferences(next, this.maiaSetupPreferences);
      if (!sameGamesV1SyncedPreferences(prevSynced, nextSynced)) {
        this.stageGamesV1LocalMutation([{ kind: "games_preferences", entityKey: "default" }]);
      }
    }
  }

  getReviewReminderPreference(): ReviewReminderPreference {
    return clonePracticeSettings(this.settings).notifications.reviewReminder;
  }

  saveReviewReminderPreference(preference: ReviewReminderPreference): ReviewReminderPreference {
    this.settings = clonePracticeSettings({
      ...this.settings,
      notifications: {
        ...this.settings.notifications,
        reviewReminder: preference
      }
    });
    return this.getReviewReminderPreference();
  }

  getReviewReminderSettings(): ReviewReminderSettings {
    return reviewReminderPreferenceToSettings(this.getReviewReminderPreference());
  }

  getAppReviewRequestAttempt(): AppReviewRequestAttempt | undefined {
    return this.appReviewRequestAttempt
      ? { ...this.appReviewRequestAttempt }
      : undefined;
  }

  saveAppReviewRequestAttempt(
    attempt: AppReviewRequestAttempt
  ): AppReviewRequestAttempt {
    this.appReviewRequestAttempt = { ...attempt };
    return { ...attempt };
  }

  createSprintSession(state: SprintState): void {
    this.sessions.set(state.id, state);
  }

  updateSprintSession(state: SprintState): void {
    const previous = this.sessions.get(state.id);
    const previouslyEligible =
      isTacticalProfileEvidenceSession(previous) &&
      this.attempts.some((attempt) =>
        attempt.source === "sprint" && attempt.sessionId === state.id
      );
    this.sessions.set(state.id, state);
    const isNowEligible =
      isTacticalProfileEvidenceSession(state) &&
      this.attempts.some((attempt) =>
        attempt.source === "sprint" && attempt.sessionId === state.id
      );
    if (!previouslyEligible && isNowEligible) {
      this.tacticalProfileSourceRevision += 1;
    }
  }

  getResumableSurvivalSprint(id: string): SprintState | undefined {
    const state = this.sessions.get(id);
    return state?.config.survival && isOpenSprint(state)
      ? cloneSprintState(state)
      : undefined;
  }

  listResumableSurvivalSprints(): SprintState[] {
    return [...this.sessions.values()]
      .filter((state) => state.config.survival !== undefined && isOpenSprint(state))
      .sort((left, right) => (
        (right.survival?.lastTouchedAt ?? right.startedAt).localeCompare(
          left.survival?.lastTouchedAt ?? left.startedAt
        ) || right.id.localeCompare(left.id)
      ))
      .map(cloneSprintState);
  }

  listResumableFocusedSprints(): SprintState[] {
    return [...this.sessions.values()]
      .filter((state) => state.config.tacticalFocus !== undefined && isOpenSprint(state))
      .sort(compareResumableFocusedSprints)
      .map(cloneSprintState);
  }

  listSurvivalBests(): SurvivalBestRecord[] {
    return [...this.survivalBests.values()]
      .map((record) => ({ ...record }))
      .sort((left, right) => (
        left.challengeType.localeCompare(right.challengeType) ||
        left.minRating - right.minRating ||
        left.ruleVersion - right.ruleVersion
      ));
  }

  saveSurvivalBest(record: SurvivalBestRecord): void {
    const key = survivalRunKey({
      challengeType: record.challengeType,
      level: { minRating: record.minRating, maxRating: record.maxRating },
      ruleVersion: record.ruleVersion
    });
    const previous = this.survivalBests.get(key);
    if (!previous || record.score > previous.score) {
      this.survivalBests.set(key, { ...record });
    }
  }

  getSurvivalPreferences(): SurvivalPreferences {
    return { ...this.survivalPreferences };
  }

  saveSurvivalPreferences(preferences: SurvivalPreferences): void {
    this.survivalPreferences = { ...preferences };
  }

  recordAttempt(attempt: AttemptEvent): void {
    const cloned = cloneAttemptHistoryRow(attempt);
    this.attempts.push(cloned);
    if (
      attempt.source === "sprint" &&
      isTacticalProfileEvidenceSession(this.sessions.get(attempt.sessionId))
    ) {
      this.tacticalProfileSourceRevision += 1;
    }
    if (isUserGamePuzzleId(cloned.puzzleId)) {
      this.stageGamesV1LocalMutation([{ kind: "ug_attempt", entityKey: cloned.id }], cloned.completedAt);
    }
  }

  setAttemptUnclear(attemptId: string, unclear: boolean, updatedAt: string): AttemptHistoryRow {
    const index = this.attempts.findIndex((attempt) => attempt.id === attemptId);
    const attempt = this.attempts[index];
    if (!attempt) {
      throw new Error(`Attempt ${attemptId} was not found`);
    }
    const next = updateAttemptUnclearState(attempt, unclear, updatedAt);
    this.attempts[index] = next;
    if (isUserGamePuzzleId(next.puzzleId)) {
      this.stageGamesV1LocalMutation([{ kind: "ug_attempt", entityKey: attemptId }], updatedAt);
    }
    return cloneAttemptHistoryRow(next);
  }

  getAttempt(attemptId: string): AttemptHistoryRow | undefined {
    const attempt = this.attempts.find((candidate) => candidate.id === attemptId);
    return attempt ? this.attemptHistoryRow(attempt) : undefined;
  }

  countAttempts(filter: HistoryFilter = {}): number {
    return this.attempts.filter((attempt) => attemptMatchesHistoryFilter(attempt, filter)).length;
  }

  listAttempts(filter: HistoryFilter = {}): AttemptHistoryRow[] {
    return this.attempts
      .filter((attempt) => attemptMatchesHistoryFilter(attempt, filter))
      .map((attempt) => this.attemptHistoryRow(attempt))
      .sort((left, right) => right.completedAt.localeCompare(left.completedAt) || right.id.localeCompare(left.id));
  }

  getPracticeProgressSummary(nowMs: number, ratingKey: string) {
    return buildPracticeProgressSummary(
      this.attempts,
      [...this.sessions.values()].map(exportedSprintSessionFromState),
      nowMs,
      ratingKey
    );
  }

  listPracticeRatingActivity(): PracticeRatingActivity[] {
    const latestByRatingKey = new Map<string, string>();
    for (const rating of this.ratings.values()) {
      if (rating.games > 0) {
        latestByRatingKey.set(rating.key, "");
      }
    }
    for (const attempt of this.attempts) {
      const previous = latestByRatingKey.get(attempt.ratingKey);
      if (!previous || attempt.completedAt > previous) {
        latestByRatingKey.set(attempt.ratingKey, attempt.completedAt);
      }
    }
    for (const session of this.sessions.values()) {
      const playedAt = session.completedAt ?? session.startedAt;
      const previous = latestByRatingKey.get(session.config.ratingKey);
      if (!previous || playedAt > previous) {
        latestByRatingKey.set(session.config.ratingKey, playedAt);
      }
    }
    return [...latestByRatingKey]
      .map(([ratingKey, lastPlayedAt]) => ({ ratingKey, lastPlayedAt }))
      .sort((left, right) =>
        right.lastPlayedAt.localeCompare(left.lastPlayedAt) || left.ratingKey.localeCompare(right.ratingKey)
      );
  }

  hasPlayedRatingKey(ratingKey: string): boolean {
    return this.attempts.some((attempt) => attempt.source === "sprint" && attempt.ratingKey === ratingKey)
      || [...this.sessions.values()].some((session) =>
        session.config.ratingKey === ratingKey && session.ratingAfter !== undefined
      );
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
      ratings: [...this.ratings.values()]
        .map((rating) => normalizeRatingRecord(rating))
        .sort((left, right) =>
          left.key.localeCompare(right.key) || left.generation - right.generation
        )
    });
  }

  listSprintSessions(options?: { includeEndReason?: boolean }): ExportedSprintSession[] {
    return [...this.sessions.values()]
      .map(session => ({
        ...exportedSprintSessionFromState(session),
        ...(options?.includeEndReason && session.endReason ? { endReason: session.endReason } : {})
      }))
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id));
  }

  listSurvivalSessions(): ExportedSprintSession[] {
    return [...this.sessions.values()]
      .filter((session) => session.config.survival !== undefined)
      .map(exportedSprintSessionFromState)
      .sort((left, right) => right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id));
  }

  getSprintSessions(ids: readonly string[]): ExportedSprintSession[] {
    return [...new Set(ids)].flatMap((id) => {
      const session = this.sessions.get(id);
      return session ? [exportedSprintSessionFromState(session)] : [];
    });
  }

  listLatestTerminalFocusedSprintSessions(): ExportedSprintSession[] {
    const latest = new Map<
      NonNullable<SprintState["config"]["tacticalFocus"]>["taskFamily"],
      ExportedSprintSession
    >();
    for (const state of this.sessions.values()) {
      const taskFamily = state.config.tacticalFocus?.taskFamily;
      if (!taskFamily || !state.completedAt) {
        continue;
      }
      const session = exportedSprintSessionFromState(state);
      const current = latest.get(taskFamily);
      const currentCompletedAt = current?.completedAt;
      if (
        !current ||
        !currentCompletedAt ||
        state.completedAt > currentCompletedAt ||
        (
          state.completedAt === currentCompletedAt &&
          session.id > current.id
        )
      ) {
        latest.set(taskFamily, session);
      }
    }
    return (["line", "arrow_duel"] as const).flatMap((taskFamily) => {
      const session = latest.get(taskFamily);
      return session ? [session] : [];
    });
  }

  listSprintAttemptUtcDays(sessionIds: readonly string[]): string[] {
    const includedSessionIds = new Set(sessionIds);
    return [...new Set(
      this.attempts
        .filter((attempt) =>
          attempt.source === "sprint" &&
          includedSessionIds.has(attempt.sessionId)
        )
        .map((attempt) => utcDay(attempt.completedAt))
        .filter((day): day is string => day !== undefined)
    )].sort();
  }

  getTacticalProfileSourceRevision(): number {
    return this.tacticalProfileSourceRevision;
  }

  getGamesV1MutationVersions(): GamesV1MutationVersions {
    return { ...this.gamesV1MutationVersions };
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
    const result: LocalDataImportResult = {
      ratings: 0,
      attempts: 0,
      reviewQueue: 0,
      sprintSessions: 0,
      practiceRuns: 0
    };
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
    for (const run of mergePracticeRunCatalogs(
      compatibleRuns.localRuns,
      compatibleRuns.incomingRuns
    )) {
      if (!samePracticeRun(previousRuns.get(run.id), run)) {
        this.savePracticeRun(run);
        result.practiceRuns += 1;
      }
    }
    for (const rating of data.ratings) {
      const ratingMapKey = `${rating.key}\u001f${rating.generation}`;
      const previous = this.ratings.get(ratingMapKey);
      const next = previous === undefined ? rating : preferredRating(previous, rating);
      if (previous === undefined || !sameRating(previous, next)) {
        this.saveRating(next);
        result.ratings += 1;
      }
    }
    for (const session of data.sprintSessions) {
      const existing = this.sessions.get(session.id);
      if (existing && (session.status === "active" || session.status === "paused")) {
        continue;
      }
      const incoming = normalizedImportedSprintSession(session);
      const previous = existing ? exportedSprintSessionFromState(existing) : undefined;
      const next = previous ? preferredSprintSession(previous, incoming) : incoming;
      if (sameSprintSession(previous, next)) {
        continue;
      }
      const completedAt = next.completedAt ?? next.startedAt;
      const {
        ratingGeneration: _existingRatingGeneration,
        ratingAfter: _existingRatingAfter,
        run: _existingRun,
        ...existingBase
      } = existing ?? {};
      this.sessions.set(next.id, {
        ...existingBase,
        id: next.id,
        config: {
          ...(next.config ?? existing?.config ?? defaultSprintConfig(next.mode)),
          ratingKey: next.ratingKey
        },
        ...(next.ratingGeneration === undefined ? {} : { ratingGeneration: next.ratingGeneration }),
        ...(next.run === undefined ? {} : { run: { ...next.run } }),
        status: next.status,
        startedAt: next.startedAt,
        deadlineAt: completedAt,
        completedAt,
        correctCount: next.correctCount,
        mistakeCount: next.mistakeCount,
        currentStreak: existing?.currentStreak ?? 0,
        bestStreak: existing?.bestStreak ?? 0,
        hasUserSubmittedMove: next.correctCount + next.mistakeCount > 0,
        currentPuzzleIndex: next.correctCount + next.mistakeCount,
        puzzles: existing?.puzzles ?? [],
        ratingBefore: next.ratingBefore,
        ...(next.ratingGamesBefore === undefined ? {} : { ratingGamesBefore: next.ratingGamesBefore }),
        ...(next.ratingDeviationBefore === undefined ? {} : { ratingDeviationBefore: next.ratingDeviationBefore }),
        ...(next.volatilityBefore === undefined ? {} : { volatilityBefore: next.volatilityBefore }),
        ...(next.ratingAfter === undefined ? {} : { ratingAfter: next.ratingAfter })
      });
      observer?.onSprintSessionChanged(previous, next);
      changedProfileSessions.push({ previous, next });
      result.sprintSessions += 1;
    }
    for (const attempt of data.attempts) {
      const existingIndex = this.attempts.findIndex((candidate) => candidate.id === attempt.id);
      if (existingIndex < 0 && !this.getPuzzle(attempt.puzzleId)) {
        continue;
      }
      const previous = existingIndex < 0 ? undefined : cloneAttemptHistoryRow(this.attempts[existingIndex]!);
      const next = previous ? preferredAttemptHistoryRow(previous, attempt) : cloneAttemptHistoryRow(attempt);
      if (sameAttemptHistoryRow(previous, next)) {
        continue;
      }
      if (existingIndex < 0) {
        this.attempts.push(next);
      } else {
        this.attempts[existingIndex] = next;
      }
      if (isUserGamePuzzleId(next.puzzleId)) {
        this.stageGamesV1LocalMutation([{ kind: "ug_attempt", entityKey: next.id }], next.completedAt);
      }
      observer?.onAttemptChanged(previous, next);
      eligibleAttemptChanged ||= [previous, next].some((candidate) => {
        if (candidate?.source !== "sprint") {
          return false;
        }
        return isTacticalProfileEvidenceSession(
          this.sessions.get(candidate.sessionId)
        );
      });
      result.attempts += 1;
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
        this.attempts.some((attempt) =>
          attempt.source === "sprint" && attempt.sessionId === next.id
        )
    );
    if (eligibleSessionChanged || eligibleAttemptChanged) {
      this.tacticalProfileSourceRevision += 1;
    }
    return result;
  }

  clearSyncedHistory(now: string): ClearSyncedHistoryResult {
    const evidenceSessionIds = new Set(
      [...this.sessions.values()]
        .filter(isTacticalProfileEvidenceSession)
        .map((session) => session.id)
    );
    const hadTacticalProfileEvidence = this.attempts.some(
      (attempt) =>
        attempt.source === "sprint" &&
        evidenceSessionIds.has(attempt.sessionId)
    );
    const result: ClearSyncedHistoryResult = {
      attempts: this.attempts.length,
      reviewEvents: 0,
      reviewQueue: this.reviewQueue.size,
      sprintSessions: [...this.sessions.values()].filter((session) => !isOpenSprint(session)).length
    };
    this.progressV2.stageLocalTombstones([
      ...this.attempts
        .filter((attempt) => !isUserGamePuzzleId(attempt.puzzleId))
        .map((attempt) => ({
          kind: "attempt" as const,
          entityKey: attempt.id,
          deletedAt: now
        })),
      ...[...this.sessions.values()]
        .filter((session) => !isOpenSprint(session) && !isUserGameSprintSession(exportedSprintSessionFromState(session)))
        .map((session) => ({
          kind: "sprint_session" as const,
          entityKey: session.id,
          deletedAt: now
        }))
    ], now);
    this.attempts.splice(0, this.attempts.length);
    for (const review of this.reviewQueue.values()) {
      this.reviewRemovals.set(reviewQueueKey(review), {
        puzzleId: review.puzzleId,
        mode: review.mode,
        ratingKey: review.ratingKey,
        removedAt: now
      });
    }
    this.reviewQueue.clear();
    for (const [id, session] of this.sessions) {
      if (!isOpenSprint(session)) {
        this.sessions.delete(id);
      }
    }
    if (hadTacticalProfileEvidence) {
      this.tacticalProfileSourceRevision += 1;
    }
    return result;
  }

  private applyProgressV2MemoryTombstones(tombstones: readonly ProgressV2Tombstone[]): void {
    const deletedAttempts = new Set(
      tombstones.filter((item) => item.kind === "attempt").map((item) => item.entityKey)
    );
    for (let index = this.attempts.length - 1; index >= 0; index -= 1) {
      if (deletedAttempts.has(this.attempts[index]!.id)) {
        this.attempts.splice(index, 1);
      }
    }
    for (const tombstone of tombstones) {
      if (tombstone.kind === "sprint_session") {
        this.sessions.delete(tombstone.entityKey);
      } else if (tombstone.kind === "practice_run") {
        this.practiceRuns.delete(tombstone.entityKey);
      } else if (tombstone.kind === "review_schedule") {
        const [puzzleId, mode, ratingKey] = tombstone.entityKey.split("\u001f");
        if (puzzleId && mode && ratingKey) {
          const key = reviewQueueKey({ puzzleId, mode: mode as ReviewContext["mode"], ratingKey });
          this.reviewQueue.delete(key);
          this.reviewRemovals.set(key, {
            puzzleId,
            mode: mode as ReviewContext["mode"],
            ratingKey,
            removedAt: tombstone.deletedAt
          });
        }
      }
    }
  }

  getSessionMistakeReview(sessionId: string): SessionMistakeReviewItem[] {
    return buildSessionMistakeReview({
      sessionId,
      attempts: this.attempts,
      puzzles: [...this.puzzles.values()]
    });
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
    let initiatingAttempt: { index: number; next: AttemptHistoryRow } | undefined;
    if (initiatingAttemptId) {
      const index = this.attempts.findIndex((attempt) => attempt.id === initiatingAttemptId);
      const attempt = this.attempts[index];
      if (!attempt) {
        throw new Error(`Attempt ${initiatingAttemptId} was not found`);
      }
      if (!sameReviewContext(attempt, context)) {
        throw new Error("The initiating attempt must identify the same Review Context");
      }
      initiatingAttempt = { index, next: updateAttemptUnclearState(attempt, false, now) };
    }
    this.assertScheduledReviewWins(next);
    this.reviewQueue.set(reviewQueueKey(context), next);
    this.reviewRemovals.delete(reviewQueueKey(context));
    if (isUserGamePuzzleId(context.puzzleId)) {
      this.stageGamesV1LocalMutation(
        [
          {
            kind: "ug_review_schedule",
            entityKey: reviewEntityKey(context.puzzleId, context.mode, context.ratingKey)
          }
        ],
        now
      );
    }
    if (initiatingAttempt) {
      this.attempts[initiatingAttempt.index] = initiatingAttempt.next;
      if (isUserGamePuzzleId(initiatingAttempt.next.puzzleId)) {
        this.stageGamesV1LocalMutation(
          [{ kind: "ug_attempt", entityKey: initiatingAttempt.next.id }],
          now
        );
      }
    }
    return next;
  }

  removeReview(context: ReviewContext, now: string): ReviewScheduleRemoval {
    const key = reviewQueueKey(context);
    const previousReview = this.reviewQueue.get(key);
    const previousRemoval = this.reviewRemovals.get(key);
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
    this.reviewQueue.delete(key);
    this.reviewRemovals.set(key, removal);
    if (isUserGamePuzzleId(context.puzzleId)) {
      this.stageGamesV1LocalMutation(
        [
          {
            kind: "ug_review_schedule",
            entityKey: reviewEntityKey(context.puzzleId, context.mode, context.ratingKey)
          }
        ],
        removal.removedAt
      );
    }
    return removal;
  }

  recordReviewResult(context: ReviewContext, result: AttemptResult, now: string): ReviewQueueState {
    const previous = this.getReviewQueueState(context);
    const next = previous ? scheduleReview({ previous, result, now }) : scheduleReview({ context, result, now });
    this.commitScheduledReview(next);
    return next;
  }

  getReviewQueueState(context: ReviewContext): ReviewQueueState | undefined {
    return this.reviewQueue.get(reviewQueueKey(context));
  }

  listReviewQueue(): ReviewQueueState[] {
    return orderReviewQueue([...this.reviewQueue.values()]);
  }

  pruneOrphanedReviewQueue(): number {
    let removed = 0;
    for (const review of this.reviewQueue.values()) {
      if (!this.puzzles.has(review.puzzleId)) {
        this.reviewQueue.delete(reviewQueueKey(review));
        removed += 1;
      }
    }
    for (const removal of this.reviewRemovals.values()) {
      if (!this.puzzles.has(removal.puzzleId)) {
        this.reviewRemovals.delete(reviewQueueKey(removal));
      }
    }
    return removed;
  }

  promoteNextFutureReviewsToDue(now: string): ReviewQueueDuePromotionResult {
    const today = reviewDayFor(now);
    const [nextFutureReview] = this.listReviewQueue().filter((review) => review.dueDay > today);
    if (!nextFutureReview) {
      return { promotedCount: 0 };
    }

    const promotedDate = nextFutureReview.dueDay;
    let promotedCount = 0;
    const promotedUgEntries: GamesV1RecordIdentity[] = [];
    for (const review of this.reviewQueue.values()) {
      if (review.dueDay === promotedDate) {
        this.reviewQueue.set(reviewQueueKey(review), { ...review, dueDay: today });
        promotedCount += 1;
        if (isUserGamePuzzleId(review.puzzleId)) {
          promotedUgEntries.push({
            kind: "ug_review_schedule",
            entityKey: reviewEntityKey(review.puzzleId, review.mode, review.ratingKey)
          });
        }
      }
    }
    if (promotedUgEntries.length > 0) {
      this.stageGamesV1LocalMutation(promotedUgEntries, now);
    }
    return {
      promotedCount,
      promotedDate,
      dueDay: today
    };
  }

  getDueReviews(now: string): ReviewQueueState[] {
    const today = reviewDayFor(now);
    return this.listReviewQueue().filter((review) => review.dueDay <= today);
  }

  getDueReviewItems(now: string): ReviewQueueItem[] {
    return this.getDueReviews(now)
      .map((review) => {
        const puzzle = this.getPuzzle(review.puzzleId);
        return puzzle ? { puzzle, review } : undefined;
      })
      .filter((item): item is ReviewQueueItem => Boolean(item));
  }

  getHistoryView(query: HistoryQuery): HistoryView {
    const range = resolveHistoryRange(query.now, query.timeRange);
    const allAttempts = this.historyAttemptsForRange(query.ratingKey, range.since, range.until);
    const reviews = [...this.reviewQueue.values()];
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
      elo: query.ratingKey ? this.eloPointsForRange(query.ratingKey, range.since, range.until) : [],
      reviews,
      allAttemptsForOptions: allAttempts
    });
  }

  transaction<T>(work: () => T): T {
    return work();
  }

  listLinkedAccounts(): LinkedGameAccount[] {
    return [...this.linkedAccounts.values()]
      .map((account) => ({ ...account }))
      .sort(
        (left, right) =>
          left.platform.localeCompare(right.platform) ||
          left.username.toLowerCase().localeCompare(right.username.toLowerCase())
      );
  }

  upsertLinkedAccount(
    account: Omit<LinkedGameAccount, "createdAt"> & { createdAt?: string }
  ): LinkedGameAccount {
    const username = account.username.trim();
    if (!username) {
      throw new Error("Linked account username must not be empty");
    }
    const key = linkedAccountMapKey(account.platform, username);
    const existing = this.linkedAccounts.get(key);
    const stored: LinkedGameAccount = {
      platform: account.platform,
      username,
      ...(account.lastSyncedAt === undefined
        ? existing?.lastSyncedAt === undefined
          ? {}
          : { lastSyncedAt: existing.lastSyncedAt }
        : { lastSyncedAt: account.lastSyncedAt }),
      createdAt: existing?.createdAt ?? account.createdAt ?? new Date().toISOString()
    };
    this.linkedAccounts.set(key, stored);
    const entityKey = linkedAccountEntityKey(account.platform, username);
    this.gamesV1Tombstones.delete(
      gamesV1IdentityMapKey({
        kind: "linked_account",
        entityKey
      })
    );
    this.stageGamesV1LocalMutation([{ kind: "linked_account", entityKey }]);
    return { ...stored };
  }

  removeLinkedAccount(platform: LinkedGameAccountPlatform, username: string): void {
    const trimmed = username.trim();
    const key = linkedAccountMapKey(platform, trimmed);
    if (this.linkedAccounts.delete(key)) {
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

    for (const draft of games) {
      if (seenInBatch.has(draft.id)) {
        skipped += 1;
        continue;
      }
      seenInBatch.add(draft.id);
      const existing = this.importedGames.get(draft.id);
      if (!existing) {
        this.importedGames.set(draft.id, {
          ...cloneImportedGameDraft(draft),
          analysisStatus: "none",
          analysisCheckpointPly: 0,
          puzzleCount: 0,
          createdAt: nowIso,
          updatedAt: nowIso
        });
        this.gamesV1Tombstones.delete(
          gamesV1IdentityMapKey({ kind: "imported_game", entityKey: draft.id })
        );
        changedGameIds.push(draft.id);
        inserted += 1;
        continue;
      }
      if (sameImportedGameDraft(existing, draft)) {
        skipped += 1;
        continue;
      }
      this.importedGames.set(draft.id, {
        ...cloneImportedGameDraft(draft),
        analysisStatus: existing.analysisStatus,
        analysisCheckpointPly: existing.analysisCheckpointPly,
        ...(existing.whiteAccuracy === undefined ? {} : { whiteAccuracy: existing.whiteAccuracy }),
        ...(existing.blackAccuracy === undefined ? {} : { blackAccuracy: existing.blackAccuracy }),
        puzzleCount: existing.puzzleCount,
        createdAt: existing.createdAt,
        updatedAt: nowIso
      });
      this.openingGameMoves.delete(draft.id);
      changedGameIds.push(draft.id);
      updated += 1;
    }

    if (inserted > 0 || updated > 0) {
      this.openingRepertoireCache.clear();
      this.gamesV1MutationVersions.games += 1;
    }
    if (changedGameIds.length > 0) {
      this.stageGamesV1LocalMutation(
        changedGameIds.map((entityKey) => ({ kind: "imported_game" as const, entityKey })),
        nowIso
      );
    }

    return { inserted, skipped, updated };
  }

  listImportedGames(filter?: GameListFilter): StoredImportedGame[] {
    const wantedUsername = filter?.username?.trim().toLowerCase();
    const wantedTimeClasses =
      filter?.timeClasses && filter.timeClasses.length > 0
        ? new Set(filter.timeClasses.map((tc) => tc.trim().toLowerCase()))
        : filter?.timeClass !== undefined
          ? new Set([filter.timeClass.trim().toLowerCase()])
          : null;
    const filtered = [...this.importedGames.values()]
      .filter((game) => {
        if (filter?.platform !== undefined && game.platform !== filter.platform) {
          return false;
        }
        if (wantedUsername !== undefined && (game.username ?? "").trim().toLowerCase() !== wantedUsername) {
          return false;
        }
        if (wantedTimeClasses && !wantedTimeClasses.has((game.timeClass ?? "").trim().toLowerCase())) {
          return false;
        }
        return matchesGameAnalysisStatusFilter(game.analysisStatus, filter?.analysisStatus);
      })
      .sort((left, right) => right.playedAt.localeCompare(left.playedAt) || right.id.localeCompare(left.id));

    const offset = Math.max(0, Math.trunc(filter?.offset ?? 0));
    const sliced =
      filter?.limit === undefined
        ? filtered.slice(offset)
        : filtered.slice(offset, offset + Math.max(0, Math.trunc(filter.limit)));
    return sliced.map((game) => {
      const cloned = cloneStoredImportedGame(game);
      if (filter?.omitPgn) {
        cloned.pgn = "";
      }
      return cloned;
    });
  }

  countImportedGames(filter?: Omit<GameListFilter, "limit" | "offset">): number {
    if (!filter) {
      return this.importedGames.size;
    }
    return this.listImportedGames(filter).length;
  }

  getImportedGamesSummary(): ImportedGamesSummary {
    let completeCount = 0;
    const accountSeen = new Set<string>();
    const distinctAccounts: ImportedGamesSummary["distinctAccounts"] = [];
    const timeClassSet = new Set<string>();
    for (const game of this.importedGames.values()) {
      if (game.analysisStatus === "complete") {
        completeCount += 1;
      }
      const key = `${game.platform}:${game.username}`;
      if (!accountSeen.has(key)) {
        accountSeen.add(key);
        distinctAccounts.push({ platform: game.platform, username: game.username });
      }
      const tc = (game.timeClass ?? "").trim().toLowerCase();
      if (tc.length > 0) {
        timeClassSet.add(tc);
      }
    }
    const totalCount = this.importedGames.size;
    return {
      totalCount,
      completeCount,
      unanalyzedCount: Math.max(0, totalCount - completeCount),
      distinctAccounts,
      distinctTimeClasses: [...timeClassSet]
    };
  }

  getImportedGame(gameId: string): StoredImportedGame | undefined {
    const game = this.importedGames.get(gameId);
    return game ? cloneStoredImportedGame(game) : undefined;
  }

  deleteImportedGame(gameId: string): void {
    const existed = this.importedGames.has(gameId);
    const deletedPuzzleIds = this.deleteImportedGameRecords(gameId);
    if (existed) {
      const deletedAt = new Date().toISOString();
      const tombstones: GamesV1Tombstone[] = [
        { kind: "imported_game", entityKey: gameId, deletedAt },
        ...[...deletedPuzzleIds].map((puzzleId) => ({
          kind: "user_puzzle" as const,
          entityKey: puzzleId,
          deletedAt
        }))
      ];
      this.recordGamesV1Tombstones(tombstones);
      this.stageGamesV1LocalMutation(tombstones, deletedAt);
    }
  }

  private deleteImportedGameRecords(gameId: string): Set<string> {
    this.importedGames.delete(gameId);
    this.openingGameMoves.delete(gameId);
    this.openingRepertoireCache.clear();
    this.gamePlyEvals.delete(gameId);
    this.gamesV1MutationVersions.games += 1;
    const deletedPuzzleIds = new Set<string>();
    for (const [puzzleId, puzzle] of this.userPuzzles) {
      if (puzzle.gameId === gameId) {
        this.userPuzzles.delete(puzzleId);
        deletedPuzzleIds.add(puzzleId);
      }
    }
    if (deletedPuzzleIds.size > 0) {
      this.gamesV1MutationVersions.userPuzzles += 1;
      let removedAttempts = false;
      for (let index = this.attempts.length - 1; index >= 0; index -= 1) {
        if (deletedPuzzleIds.has(this.attempts[index]!.puzzleId)) {
          this.attempts.splice(index, 1);
          removedAttempts = true;
        }
      }
      if (removedAttempts) {
        this.tacticalProfileSourceRevision += 1;
      }
      for (const [key, item] of this.reviewQueue) {
        if (deletedPuzzleIds.has(item.puzzleId)) {
          this.reviewQueue.delete(key);
        }
      }
      for (const [key, removal] of this.reviewRemovals) {
        if (deletedPuzzleIds.has(removal.puzzleId)) {
          this.reviewRemovals.delete(key);
        }
      }
      for (const puzzleId of deletedPuzzleIds) {
        if (!this.isPuzzleReferencedByHistoryOrReview(puzzleId)) {
          this.puzzles.delete(puzzleId);
        }
      }
    }
    return deletedPuzzleIds;
  }

  saveGamePlyEvaluations(
    gameId: string,
    evals: readonly StoredGamePlyEval[],
    statusUpdate: SaveGamePlyEvaluationsStatusUpdate
  ): void {
    const game = this.importedGames.get(gameId);
    if (!game) {
      throw new Error(`Imported game ${gameId} was not found`);
    }
    let gameEvals = this.gamePlyEvals.get(gameId);
    if (!gameEvals) {
      gameEvals = new Map<number, StoredGamePlyEval>();
      this.gamePlyEvals.set(gameId, gameEvals);
    }
    for (const item of evals) {
      gameEvals.set(item.ply, normalizeStoredGamePlyEvalMateSign({ ...item, gameId }));
    }
    const effectiveStatus = maxGameAnalysisStatus(
      game.analysisStatus,
      statusUpdate.analysisStatus
    );
    const effectiveCheckpointPly = Math.max(
      game.analysisCheckpointPly,
      statusUpdate.analysisCheckpointPly
    );
    const nextGame: StoredImportedGame = {
      ...game,
      analysisStatus: effectiveStatus,
      analysisCheckpointPly: effectiveCheckpointPly,
      ...(statusUpdate.whiteAccuracy === undefined
        ? game.whiteAccuracy === undefined
          ? {}
          : { whiteAccuracy: game.whiteAccuracy }
        : { whiteAccuracy: statusUpdate.whiteAccuracy }),
      ...(statusUpdate.blackAccuracy === undefined
        ? game.blackAccuracy === undefined
          ? {}
          : { blackAccuracy: game.blackAccuracy }
        : { blackAccuracy: statusUpdate.blackAccuracy }),
      updatedAt: statusUpdate.updatedAt ?? new Date().toISOString()
    };
    this.importedGames.set(gameId, nextGame);
    this.stageGamesV1LocalMutation([{ kind: "imported_game", entityKey: gameId }], nextGame.updatedAt);
  }

  resetGameAnalysis(gameId: string, nowIso = new Date().toISOString()): void {
    const game = this.importedGames.get(gameId);
    if (!game) {
      return;
    }
    this.gamePlyEvals.delete(gameId);
    const nextGame: StoredImportedGame = {
      ...game,
      analysisStatus: "none",
      analysisCheckpointPly: 0,
      updatedAt: nowIso
    };
    delete nextGame.whiteAccuracy;
    delete nextGame.blackAccuracy;
    this.importedGames.set(gameId, nextGame);
    this.stageGamesV1LocalMutation([{ kind: "imported_game", entityKey: gameId }], nowIso);
  }

  listGamePlyEvaluations(gameId: string): StoredGamePlyEval[] {
    const gameEvals = this.gamePlyEvals.get(gameId);
    if (!gameEvals) {
      return [];
    }
    return [...gameEvals.values()]
      .sort((left, right) => left.ply - right.ply)
      .map((item) => ({ ...item }));
  }

  summarizeGamePlyClockErrors(gameIds?: readonly string[]): GameClockErrorAggregate[] {
    const allowedIds = gameIds !== undefined ? new Set(gameIds) : undefined;
    if (allowedIds && allowedIds.size === 0) {
      return [];
    }
    const results: GameClockErrorAggregate[] = [];
    for (const [gameId, evalMap] of this.gamePlyEvals.entries()) {
      if (evalMap.size === 0) {
        continue;
      }
      if (allowedIds && !allowedIds.has(gameId)) {
        continue;
      }
      const game = this.importedGames.get(gameId);
      if (
        !game ||
        (game.analysisStatus !== "pass1_done" && game.analysisStatus !== "complete")
      ) {
        continue;
      }
      const counts: Record<ClockBucket, number> = {
        time_trouble: 0,
        impulsive: 0,
        deliberate: 0,
        unknown: 0
      };
      for (const ply of evalMap.values()) {
        if (ply.color !== game.userColor) {
          continue;
        }
        if (
          ply.classification === "mistake" ||
          ply.classification === "blunder" ||
          ply.classification === "missed_win"
        ) {
          counts[ply.clockBucket] += 1;
        }
      }
      results.push({ gameId, counts });
    }
    return results;
  }

  replaceGameUserPuzzles(
    gameId: string,
    puzzles: readonly ExtractedGamePuzzle[],
    gameMeta: ReplaceGameUserPuzzlesMeta
  ): StoredUserPuzzle[] {
    const game = this.importedGames.get(gameId);
    if (!game) {
      throw new Error(`Imported game ${gameId} was not found`);
    }
    const effectiveMeta = inferUserGameMetaFromStoredGame(game, gameMeta);
    const nowIso = effectiveMeta.nowIso ?? new Date().toISOString();
    const existingById = new Map<string, StoredUserPuzzle>();
    const existingByDecisionKey = new Map<string, StoredUserPuzzle[]>();
    for (const stored of this.userPuzzles.values()) {
      if (stored.gameId === gameId) {
        existingById.set(stored.id, stored);
        const decisionKey = userPuzzleDecisionKey(stored);
        const bucket = existingByDecisionKey.get(decisionKey);
        if (bucket) {
          bucket.push(stored);
        } else {
          existingByDecisionKey.set(decisionKey, [stored]);
        }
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
                createdAt: sameDecisionUnclaimed.map((item) => item.createdAt).sort()[0]!,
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

    for (const stored of nextStored) {
      this.userPuzzles.set(stored.id, cloneStoredUserPuzzle(stored));
      this.puzzles.set(stored.id, storedUserPuzzleToPuzzle(stored));
      this.gamesV1Tombstones.delete(
        gamesV1IdentityMapKey({ kind: "user_puzzle", entityKey: stored.id })
      );
    }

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

    const activeReviewPuzzleIds = new Set<string>();
    for (const item of this.reviewQueue.values()) {
      activeReviewPuzzleIds.add(item.puzzleId);
    }
    const attemptedPuzzleIds = new Set<string>();
    for (const attempt of this.attempts) {
      attemptedPuzzleIds.add(attempt.puzzleId);
    }

    const retiredPuzzleIds: string[] = [];
    const preservedPriors: StoredUserPuzzle[] = [];
    for (const [decisionKey, stalePriors] of staleByDecisionKey) {
      const winner = winnerByDecisionKey.get(decisionKey);
      if (winner) {
        this.migrateUserPuzzleReviews(stalePriors, winner, nowIso);
        for (const prior of stalePriors) {
          if (!prior.archived) {
            this.userPuzzles.set(
              prior.id,
              cloneStoredUserPuzzle({
                ...prior,
                archived: true,
                archiveReason: "retired",
                contentRevision: Math.max(
                  USER_PUZZLE_CONTENT_REVISION,
                  (prior.contentRevision ?? 1) + 1
                )
              })
            );
            retiredPuzzleIds.push(prior.id);
          }
        }
        continue;
      }
      const retirablePriors: StoredUserPuzzle[] = [];
      for (const prior of stalePriors) {
        const isProtected =
          !prior.archived &&
          (activeReviewPuzzleIds.has(prior.id) || attemptedPuzzleIds.has(prior.id));
        if (isProtected) {
          preservedPriors.push(prior);
        } else {
          retirablePriors.push(prior);
        }
      }
      if (retirablePriors.length > 0) {
        this.migrateUserPuzzleReviews(retirablePriors, undefined, nowIso);
        for (const prior of retirablePriors) {
          // Always archive retired puzzles on reanalysis rather than tombstoning them so attempts
          // recorded offline on another device remain Replay-readable on every device & fresh restore.
          if (!prior.archived) {
            this.userPuzzles.set(
              prior.id,
              cloneStoredUserPuzzle({
                ...prior,
                archived: true,
                archiveReason: "retired",
                contentRevision: Math.max(
                  USER_PUZZLE_CONTENT_REVISION,
                  (prior.contentRevision ?? 1) + 1
                )
              })
            );
            retiredPuzzleIds.push(prior.id);
          }
        }
      }
    }

    this.importedGames.set(gameId, {
      ...game,
      puzzleCount:
        nextStored.filter((item) => !item.archived).length + preservedPriors.length,
      updatedAt: nowIso
    });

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
      return nextStored.map(cloneStoredUserPuzzle);
    }
    return [...nextStored, ...preservedPriors]
      .sort((left, right) => left.gamePly - right.gamePly || left.id.localeCompare(right.id))
      .map(cloneStoredUserPuzzle);
  }

  completeGameAnalysis(
    gameId: string,
    input: CompleteGameAnalysisInput
  ): StoredUserPuzzle[] {
    const game = this.importedGames.get(gameId);
    if (!game) {
      throw new Error(`Imported game ${gameId} was not found`);
    }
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
  }

  private migrateUserPuzzleReviews(
    stalePriors: readonly StoredUserPuzzle[],
    winner: StoredUserPuzzle | undefined,
    nowIso: string
  ): GamesV1RecordIdentity[] {
    const affected: GamesV1RecordIdentity[] = [];
    let migratedActiveReview = false;
    let latestMigratedReviewAt: string | undefined;
    let sawExplicitRemoval = false;
    for (const prior of stalePriors) {
      const priorReviews = [...this.reviewQueue.values()].filter(
        (item) => item.puzzleId === prior.id
      );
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
        const hasRemoval = [...this.reviewRemovals.values()].some(
          (item) => item.puzzleId === prior.id
        );
        if (hasRemoval) {
          sawExplicitRemoval = true;
        }
      }
    }
    if (winner) {
      const winnerReviewCtx = userPuzzleReviewContextFor(winner);
      const hasAnyWinnerReview = [...this.reviewQueue.values()].some(
        (item) => item.puzzleId === winner.id
      );
      const winnerRemoval = this.reviewRemovals.get(reviewQueueKey(winnerReviewCtx));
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
    const filtered = [...this.userPuzzles.values()]
      .filter((puzzle) => matchesUserPuzzleFilter(puzzle, filter))
      .sort(compareStoredUserPuzzles);
    const sliced =
      filter?.limit === undefined
        ? filtered
        : filtered.slice(0, Math.max(0, Math.trunc(filter.limit)));
    return sliced.map(cloneStoredUserPuzzle);
  }

  countUserPuzzles(filter?: Omit<UserPuzzleFilter, "limit">): number {
    return this.listUserPuzzles(filter).length;
  }

  getUserPuzzle(puzzleId: string): StoredUserPuzzle | undefined {
    const stored = this.userPuzzles.get(puzzleId);
    return stored ? cloneStoredUserPuzzle(stored) : undefined;
  }

  updateUserPuzzleRating(
    puzzleId: string,
    rating: number,
    ratingSource: StoredUserPuzzle["ratingSource"]
  ): void {
    const existing = this.userPuzzles.get(puzzleId);
    if (!existing) {
      return;
    }
    const rounded = Math.round(rating);
    const updated: StoredUserPuzzle = {
      ...existing,
      rating: rounded,
      ...(ratingSource === undefined ? {} : { ratingSource })
    };
    this.userPuzzles.set(puzzleId, updated);
    const cached = this.puzzles.get(puzzleId);
    if (cached && cached.source === "user_game") {
      this.puzzles.set(puzzleId, {
        ...cached,
        rating: rounded,
        ...(existing.puzzleKind === "arrow_duel" ? { arrowDuelRating: rounded } : {}),
        ...(cached.userGameMeta
          ? {
              userGameMeta: {
                ...cached.userGameMeta,
                ...(ratingSource === undefined ? {} : { ratingSource })
              }
            }
          : {})
      });
    }
    this.stageGamesV1LocalMutation([{ kind: "user_puzzle", entityKey: puzzleId }]);
    this.gamesV1MutationVersions.userPuzzles += 1;
  }

  archiveUserPuzzle(puzzleId: string, archived = true): void {
    const existing = this.userPuzzles.get(puzzleId);
    if (!existing) {
      return;
    }
    const { archiveReason: _ignored, ...rest } = existing;
    const nextRev = Math.max(USER_PUZZLE_CONTENT_REVISION, (existing.contentRevision ?? 1) + 1);
    this.userPuzzles.set(puzzleId, {
      ...rest,
      archived,
      ...(archived ? { archiveReason: "user" as const } : {}),
      contentRevision: nextRev
    });
    this.stageGamesV1LocalMutation([{ kind: "user_puzzle", entityKey: puzzleId }]);
    this.gamesV1MutationVersions.userPuzzles += 1;
  }

  getMaiaRating(timeClass: MaiaTimeClass): MaiaRatingRecord | undefined {
    const existing = this.maiaRatings.get(timeClass);
    return existing ? { ...existing } : undefined;
  }

  listMaiaRatings(): MaiaRatingRecord[] {
    return [...this.maiaRatings.values()].map((record) => ({ ...record }));
  }

  saveMaiaRating(record: MaiaRatingRecord): void {
    this.maiaRatings.set(record.timeClass, { ...record });
  }

  listMaiaRatedGames(timeClass?: MaiaTimeClass): MaiaRatedGameRecord[] {
    return [...this.maiaRatedGames.values()]
      .filter((game) => timeClass === undefined || game.timeClass === timeClass)
      .sort(
        (left, right) =>
          left.playedAt.localeCompare(right.playedAt) || left.gameId.localeCompare(right.gameId)
      )
      .map((game) => ({ ...game }));
  }

  upsertMaiaRatedGame(record: MaiaRatedGameRecord): void {
    const existing = this.maiaRatedGames.get(record.gameId);
    if (!existing) {
      this.maiaRatedGames.set(record.gameId, { ...record });
      this.stageGamesV1LocalMutation([{ kind: "maia_rated_game", entityKey: record.gameId }]);
      return;
    }
    if (existing.initialRatingAnchor === undefined && record.initialRatingAnchor !== undefined) {
      this.maiaRatedGames.set(record.gameId, {
        ...existing,
        initialRatingAnchor: record.initialRatingAnchor
      });
      this.stageGamesV1LocalMutation([{ kind: "maia_rated_game", entityKey: record.gameId }]);
    }
  }

  getMaiaRatingAnchor(timeClass: MaiaTimeClass): MaiaRatingAnchorRecord | undefined {
    const existing = this.maiaRatingAnchors.get(timeClass);
    return existing ? { ...existing } : undefined;
  }

  listMaiaRatingAnchors(): MaiaRatingAnchorRecord[] {
    return [...this.maiaRatingAnchors.values()].map((anchor) => ({ ...anchor }));
  }

  saveMaiaRatingAnchor(anchor: MaiaRatingAnchorRecord): void {
    this.maiaRatingAnchors.set(anchor.timeClass, { ...anchor });
    this.stageGamesV1LocalMutation([{ kind: "maia_rating_anchor", entityKey: anchor.timeClass }]);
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
    for (const entry of entries) {
      const key = gamesV1IdentityMapKey(entry);
      const prev = this.gamesV1Outbox.get(key);
      this.gamesV1Outbox.set(key, {
        kind: entry.kind,
        entityKey: entry.entityKey,
        enqueuedAt,
        revision: (prev?.revision ?? 0) + 1
      });
    }
  }

  private listGamesV1Outbox(limit = 200): GamesV1OutboxEntry[] {
    const safeLimit = Math.max(1, Math.min(400, Math.trunc(limit)));
    return [...this.gamesV1Outbox.values()]
      .sort(
        (left, right) =>
          (GAMES_V1_OUTBOX_KIND_PRIORITY[left.kind] ?? 3) -
            (GAMES_V1_OUTBOX_KIND_PRIORITY[right.kind] ?? 3) ||
          left.enqueuedAt.localeCompare(right.enqueuedAt) ||
          left.kind.localeCompare(right.kind) ||
          left.entityKey.localeCompare(right.entityKey)
      )
      .slice(0, safeLimit)
      .map((entry) => ({ ...entry }));
  }

  private getGamesV1OutboxStats(): GamesV1OutboxStats {
    const oldest = [...this.gamesV1Outbox.values()].sort((left, right) =>
      left.enqueuedAt.localeCompare(right.enqueuedAt)
    )[0];
    return {
      pendingCount: this.gamesV1Outbox.size,
      ...(oldest === undefined ? {} : { oldestEnqueuedAt: oldest.enqueuedAt })
    };
  }

  private acknowledgeGamesV1Outbox(
    entries: readonly GamesV1OutboxEntry[],
    pushedAt: string
  ): void {
    for (const entry of entries) {
      const key = gamesV1IdentityMapKey(entry);
      const current = this.gamesV1Outbox.get(key);
      if (current?.revision === entry.revision) {
        this.gamesV1Outbox.delete(key);
      }
    }
    this.applyGamesV1StatePatch({ lastPushAt: pushedAt });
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
        case "games_preferences":
          values.set(
            mapKey,
            extractGamesV1Preferences(this.getSettings(), this.getMaiaSetupPreferences())
          );
          break;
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
          if (account) values.set(mapKey, account);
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
          if (puzzle) values.set(mapKey, puzzle);
          break;
        }
        case "opening_puzzle": {
          const puzzle = this.getOpeningPuzzle(identity.entityKey);
          if (puzzle) values.set(mapKey, puzzle);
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
          const attempt = this.getAttempt(identity.entityKey);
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
              const removal = this.reviewRemovals.get(reviewQueueKey(context));
              if (removal) {
                values.set(mapKey, { kind: "removed", removal: { ...removal } });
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
              const rating = this.ratings.get(`${key}\u001f${generation}`);
              if (rating) values.set(mapKey, { ...rating });
            }
          }
          break;
        }
        case "maia_rated_game": {
          const game = this.maiaRatedGames.get(identity.entityKey);
          if (game) values.set(mapKey, { ...game });
          break;
        }
        case "maia_rating_anchor": {
          const anchor = this.getMaiaRatingAnchor(identity.entityKey as MaiaTimeClass);
          if (anchor) values.set(mapKey, anchor);
          break;
        }
      }
    }
    return values;
  }

  private applyGamesV1StatePatch(patch: GamesV1StatePatch): void {
    const next: Record<string, unknown> = { ...this.gamesV1State };
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) {
        delete next[key];
      } else if (value !== undefined) {
        next[key] = value;
      }
    }
    this.gamesV1State = next as unknown as GamesV1LocalState;
  }

  private recordGamesV1Tombstones(tombstones: readonly GamesV1Tombstone[]): void {
    for (const tombstone of tombstones) {
      const key = gamesV1IdentityMapKey(tombstone);
      const prev = this.gamesV1Tombstones.get(key);
      if (!prev || tombstone.deletedAt > prev.deletedAt) {
        this.gamesV1Tombstones.set(key, { ...tombstone });
      }
    }
  }

  private exportGamesV1Snapshot(): GamesV1LocalSnapshot {
    const allExported = this.exportLocalData();
    return {
      settings: this.getSettings(),
      maiaSetup: this.getMaiaSetupPreferences(),
      linkedAccounts: this.listLinkedAccounts(),
      importedGames: this.listImportedGames().map((game) => ({
        game,
        plyEvals: this.listGamePlyEvaluations(game.id)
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
    let outcome: ReturnType<typeof applyGamesV1BatchToTarget>;
    this.gamesV1OutboxSuppressed = true;
    try {
      let openingShardsByKey: Map<string, StoredOpeningNodeEval[]> | undefined;
      outcome = applyGamesV1BatchToTarget(
        {
          getSettings: () => this.getSettings(),
          saveSettings: (settings) => this.saveSettings(settings),
          getMaiaSetupPreferences: () => this.getMaiaSetupPreferences(),
          saveMaiaSetupPreferences: (prefs) => this.saveMaiaSetupPreferences(prefs),
          listLinkedAccounts: () => this.listLinkedAccounts(),
          upsertSyncedLinkedAccount: (account) => {
            const key = linkedAccountMapKey(account.platform, account.username.trim());
            this.linkedAccounts.set(key, { ...account });
          },
          removeLinkedAccountWithoutTombstone: (platform, username) => {
            this.linkedAccounts.delete(linkedAccountMapKey(platform, username.trim()));
          },
          getImportedGame: (gameId) => this.getImportedGame(gameId),
          listGamePlyEvaluations: (gameId) => this.listGamePlyEvaluations(gameId),
          upsertSyncedImportedGameBundle: (bundle: GamesV1ImportedGameBundle) => {
            const prev = this.importedGames.get(bundle.game.id);
            const g = bundle.game;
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
            this.importedGames.set(bundle.game.id, cloneStoredImportedGame(bundle.game));
            if (openingInputsChanged) {
              this.openingGameMoves.delete(bundle.game.id);
              this.openingRepertoireCache.clear();
              this.gamesV1MutationVersions.games += 1;
            }
            if (bundle.plyEvals.length > 0) {
              const evalMap = new Map<number, StoredGamePlyEval>();
              for (const item of bundle.plyEvals) {
                evalMap.set(item.ply, { ...item, gameId: bundle.game.id });
              }
              this.gamePlyEvals.set(bundle.game.id, evalMap);
            }
          },
          deleteImportedGameWithoutTombstone: (gameId) => {
            this.deleteImportedGameRecords(gameId);
          },
          getUserPuzzle: (puzzleId) => this.getUserPuzzle(puzzleId),
          getUserPuzzlesByIds: (puzzleIds) => {
            const out = new Map<string, StoredUserPuzzle>();
            for (const puzzleId of puzzleIds) {
              const found = this.getUserPuzzle(puzzleId);
              if (found) out.set(puzzleId, found);
            }
            return out;
          },
          listUserPuzzlesForGame: (gameId) =>
            this.listUserPuzzles({ gameId, includeArchived: true }),
          upsertSyncedUserPuzzle: (puzzle) => {
            this.userPuzzles.set(puzzle.id, cloneStoredUserPuzzle(puzzle));
            this.puzzles.set(puzzle.id, storedUserPuzzleToPuzzle(puzzle));
            this.gamesV1MutationVersions.userPuzzles += 1;
          },
          deleteSyncedUserPuzzle: (puzzleId) => {
            for (const [key, item] of this.reviewQueue) {
              if (item.puzzleId === puzzleId) {
                this.reviewQueue.delete(key);
              }
            }
            this.userPuzzles.delete(puzzleId);
            if (!this.isPuzzleReferencedByHistoryOrReview(puzzleId)) {
              this.puzzles.delete(puzzleId);
            }
            this.gamesV1MutationVersions.userPuzzles += 1;
          },
          getOpeningPuzzle: (puzzleId) => this.getOpeningPuzzle(puzzleId),
          getOpeningPuzzlesByIds: (puzzleIds) => {
            const out = new Map<string, StoredOpeningPuzzle>();
            for (const puzzleId of puzzleIds) {
              const found = this.getOpeningPuzzle(puzzleId);
              if (found) out.set(puzzleId, found);
            }
            return out;
          },
          upsertSyncedOpeningPuzzle: (puzzle) => {
            this.upsertOpeningPuzzle(puzzle);
          },
          deleteSyncedOpeningPuzzle: (puzzleId) => {
            for (const [key, item] of this.reviewQueue) {
              if (item.puzzleId === puzzleId) {
                this.reviewQueue.delete(key);
              }
            }
            this.openingPuzzles.delete(puzzleId);
            if (!this.isPuzzleReferencedByHistoryOrReview(puzzleId)) {
              this.puzzles.delete(puzzleId);
            }
          },
          listOpeningNodeEvalsForShard: (shardKey) => {
            if (!openingShardsByKey) {
              openingShardsByKey = groupOpeningNodeEvalsByShard(this.listOpeningNodeEvals());
            }
            return openingShardsByKey.get(shardKey) ?? [];
          },
          upsertSyncedOpeningNodeEval: (record) => {
            this.upsertOpeningNodeEval(record);
            if (openingShardsByKey) {
              const shardKey = openingEvalShardKey(record.fenKey);
              const existingBucket = openingShardsByKey.get(shardKey) ?? [];
              const nextBucket = [
                ...existingBucket.filter((item) => item.fenKey !== record.fenKey),
                record
              ].sort((a, b) => a.fenKey.localeCompare(b.fenKey));
              openingShardsByKey.set(shardKey, nextBucket);
            }
          },
          getOpeningTriageDecision: (decisionKey) => this.getOpeningTriageDecision(decisionKey),
          listOpeningTriageDecisions: () => this.listOpeningTriageDecisions(),
          upsertSyncedOpeningTriageDecision: (record) => {
            this.upsertOpeningTriageDecision(record);
          },
          listUserGameReviewQueueStates: (puzzleIds) => {
            const idFilter = puzzleIds ? new Set(puzzleIds) : null;
            const out: ReviewQueueState[] = [];
            for (const item of this.reviewQueue.values()) {
              if (!isUserGamePuzzleId(item.puzzleId)) continue;
              if (idFilter && !idFilter.has(item.puzzleId)) continue;
              out.push(item);
            }
            return out;
          },
          removeSyncedReviewSchedule: (context, removedAtIso) => {
            this.removeReview(context, removedAtIso);
          },
          migrateSyncedDuplicateReview: (loser, winner, nowIso) =>
            this.migrateUserPuzzleReviews([loser], winner, nowIso),
          reconcileImportedGamePuzzleCount: (gameId) => {
            const game = this.importedGames.get(gameId);
            if (!game) {
              return false;
            }
            const activeCount = this.countUserPuzzles({ gameId, includeArchived: false });
            if (activeCount === game.puzzleCount) {
              return false;
            }
            this.importedGames.set(gameId, { ...game, puzzleCount: activeCount });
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
          clearTombstone: (identity: GamesV1RecordIdentity) => {
            this.gamesV1Tombstones.delete(gamesV1IdentityMapKey(identity));
          },
          listTombstones: () => [...this.gamesV1Tombstones.values()].map((t) => ({ ...t }))
        },
        batch,
        statePatch.lastPullAt ?? new Date().toISOString()
      );
    } finally {
      this.gamesV1OutboxSuppressed = false;
    }
    if (outcome.restage.length > 0) {
      this.stageGamesV1Outbox(outcome.restage, statePatch.lastPullAt ?? new Date().toISOString());
    }
    for (const [k, v] of syncedHashUpdates) {
      this.gamesV1SyncedHashes.set(k, v);
    }
    this.applyGamesV1StatePatch(statePatch);
    return outcome.applied;
  }

  getMaiaSetupPreferences(): MaiaSetupPreferences {
    return {
      ...this.maiaSetupPreferences,
      timeControl: { ...this.maiaSetupPreferences.timeControl }
    };
  }

  saveMaiaSetupPreferences(preferences: MaiaSetupPreferences): void {
    const normalized = normalizeMaiaSetupPreferences(preferences);
    this.maiaSetupPreferences = {
      ...normalized,
      timeControl: { ...normalized.timeControl }
    };
    this.stageGamesV1LocalMutation([{ kind: "games_preferences", entityKey: "default" }]);
  }

  getActiveMaiaGame(): MaiaGameState | undefined {
    return this.activeMaiaGame ? JSON.parse(JSON.stringify(this.activeMaiaGame)) as MaiaGameState : undefined;
  }

  saveActiveMaiaGame(state: MaiaGameState): void {
    this.activeMaiaGame = JSON.parse(JSON.stringify(state)) as MaiaGameState;
  }

  clearActiveMaiaGame(): void {
    this.activeMaiaGame = undefined;
  }

  getOpeningNodeEval(fenKey: string): StoredOpeningNodeEval | undefined {
    const existing = this.openingNodeEvals.get(fenKey);
    return existing ? (JSON.parse(JSON.stringify(existing)) as StoredOpeningNodeEval) : undefined;
  }

  listOpeningNodeEvals(fenKeys?: readonly string[]): StoredOpeningNodeEval[] {
    if (fenKeys !== undefined) {
      if (fenKeys.length === 0) return [];
      const wanted = new Set(fenKeys);
      return [...this.openingNodeEvals.values()]
        .filter((entry) => wanted.has(entry.fenKey))
        .sort((a, b) => a.fenKey.localeCompare(b.fenKey))
        .map((entry) => JSON.parse(JSON.stringify(entry)) as StoredOpeningNodeEval);
    }
    return [...this.openingNodeEvals.values()]
      .sort((a, b) => a.fenKey.localeCompare(b.fenKey))
      .map((entry) => JSON.parse(JSON.stringify(entry)) as StoredOpeningNodeEval);
  }

  upsertOpeningNodeEval(record: StoredOpeningNodeEval): void {
    this.upsertOpeningNodeEvals([record]);
  }

  upsertOpeningNodeEvals(records: readonly StoredOpeningNodeEval[]): void {
    if (records.length === 0) return;
    const shardKeys = new Set<string>();
    let latestUpdatedAt = records[0]!.updatedAt;
    for (const record of records) {
      this.openingNodeEvals.set(
        record.fenKey,
        JSON.parse(JSON.stringify(record)) as StoredOpeningNodeEval
      );
      shardKeys.add(openingEvalShardKey(record.fenKey));
      if (record.updatedAt > latestUpdatedAt) {
        latestUpdatedAt = record.updatedAt;
      }
    }
    this.openingRepertoireCache.clear();
    this.stageGamesV1LocalMutation(
      [...shardKeys].map((entityKey) => ({ kind: "opening_eval_shard" as const, entityKey })),
      latestUpdatedAt
    );
    this.gamesV1MutationVersions.openingEvals += 1;
  }

  deleteOpeningNodeEvals(): void {
    this.openingNodeEvals.clear();
    this.openingRepertoireCache.clear();
    this.gamesV1MutationVersions.openingEvals += 1;
  }

  upsertOpeningPuzzle(record: StoredOpeningPuzzle): StoredOpeningPuzzle {
    const existing = this.openingPuzzles.get(record.id);
    const themes = record.themes.includes("opening")
      ? [...record.themes]
      : ["opening", ...record.themes];
    const stored: StoredOpeningPuzzle = {
      ...record,
      themes,
      solutionMoves: [...record.solutionMoves],
      ...(record.punishmentLine ? { punishmentLine: [...record.punishmentLine] } : {}),
      createdAt: existing?.createdAt ?? record.createdAt,
      updatedAt: record.updatedAt
    };
    this.openingPuzzles.set(stored.id, JSON.parse(JSON.stringify(stored)) as StoredOpeningPuzzle);
    this.seedPuzzles([storedOpeningPuzzleToPuzzle(stored)]);
    this.gamesV1Tombstones.delete(
      gamesV1IdentityMapKey({ kind: "opening_puzzle", entityKey: stored.id })
    );
    this.stageGamesV1LocalMutation(
      [{ kind: "opening_puzzle", entityKey: stored.id }],
      stored.updatedAt
    );
    return stored;
  }

  getOpeningPuzzle(puzzleId: string): StoredOpeningPuzzle | undefined {
    const existing = this.openingPuzzles.get(puzzleId);
    return existing ? (JSON.parse(JSON.stringify(existing)) as StoredOpeningPuzzle) : undefined;
  }

  listOpeningPuzzles(filter?: OpeningPuzzleFilter): StoredOpeningPuzzle[] {
    const wantedThemes = filter?.themes && filter.themes.length > 0 ? new Set(filter.themes) : null;
    return [...this.openingPuzzles.values()]
      .filter((item) => {
        if (!filter?.includeArchived && item.archived) return false;
        if (filter?.puzzleKind && item.puzzleKind !== filter.puzzleKind) return false;
        if (filter?.fenKey && item.fenKey !== filter.fenKey) return false;
        if (wantedThemes && !item.themes.some((t) => wantedThemes.has(t))) return false;
        return true;
      })
      .sort(
        (a, b) =>
          b.updatedAt.localeCompare(a.updatedAt) ||
          b.createdAt.localeCompare(a.createdAt) ||
          a.id.localeCompare(b.id)
      )
      .map((item) => JSON.parse(JSON.stringify(item)) as StoredOpeningPuzzle);
  }

  countOpeningPuzzles(filter?: OpeningPuzzleFilter): number {
    return this.listOpeningPuzzles(filter).length;
  }

  archiveOpeningPuzzle(puzzleId: string, archived = true): void {
    const existing = this.openingPuzzles.get(puzzleId);
    if (!existing) return;
    existing.archived = archived;
    existing.updatedAt = new Date().toISOString();
    this.stageGamesV1LocalMutation([{ kind: "opening_puzzle", entityKey: puzzleId }], existing.updatedAt);
  }

  listOpeningGameMoves(gameIds?: readonly string[]): StoredOpeningGameMoves[] {
    if (gameIds !== undefined) {
      if (gameIds.length === 0) return [];
      const wanted = new Set(gameIds);
      return [...this.openingGameMoves.values()]
        .filter((entry) => wanted.has(entry.gameId))
        .map((entry) => JSON.parse(JSON.stringify(entry)) as StoredOpeningGameMoves);
    }
    return [...this.openingGameMoves.values()]
      .sort((a, b) => b.playedAtMs - a.playedAtMs || b.gameId.localeCompare(a.gameId))
      .map((entry) => JSON.parse(JSON.stringify(entry)) as StoredOpeningGameMoves);
  }

  upsertOpeningGameMoves(records: readonly StoredOpeningGameMoves[]): void {
    for (const record of records) {
      this.openingGameMoves.set(
        record.gameId,
        JSON.parse(JSON.stringify(record)) as StoredOpeningGameMoves
      );
    }
  }

  deleteOpeningGameMoves(gameId?: string): void {
    if (gameId !== undefined) {
      this.openingGameMoves.delete(gameId);
      return;
    }
    this.openingGameMoves.clear();
  }

  getOpeningRepertoireCache(cacheKey: string): StoredOpeningRepertoireCache | undefined {
    const existing = this.openingRepertoireCache.get(cacheKey);
    return existing ? { ...existing } : undefined;
  }

  upsertOpeningRepertoireCache(record: StoredOpeningRepertoireCache): void {
    this.openingRepertoireCache.set(record.cacheKey, { ...record });
  }

  deleteOpeningRepertoireCache(): void {
    this.openingRepertoireCache.clear();
  }

  getOpeningRepertoireFingerprint(): string {
    const games = [...this.importedGames.values()].sort(
      (a, b) => b.playedAt.localeCompare(a.playedAt) || b.id.localeCompare(a.id)
    );
    const newestGame = games[0];
    const oldestGame = games[games.length - 1];
    let newestEvalUpdatedAt = "";
    for (const ev of this.openingNodeEvals.values()) {
      if (ev.updatedAt > newestEvalUpdatedAt) {
        newestEvalUpdatedAt = ev.updatedAt;
      }
    }
    return [
      OPENING_REPERTOIRE_CACHE_VERSION,
      String(games.length),
      newestGame ? `${newestGame.playedAt}#${newestGame.id}` : "",
      oldestGame ? `${oldestGame.playedAt}#${oldestGame.id}` : "",
      String(this.openingNodeEvals.size),
      newestEvalUpdatedAt,
      openingTriageDigestFor(this.listOpeningTriageDecisions())
    ].join("|");
  }

  getOpeningTriageDecision(decisionKey: string): StoredOpeningTriageDecision | undefined {
    const existing = this.openingTriageDecisions.get(decisionKey);
    return existing ? { ...existing } : undefined;
  }

  listOpeningTriageDecisions(): StoredOpeningTriageDecision[] {
    return [...this.openingTriageDecisions.values()]
      .sort((a, b) => a.decisionKey.localeCompare(b.decisionKey))
      .map((item) => ({ ...item }));
  }

  upsertOpeningTriageDecision(record: StoredOpeningTriageDecision): void {
    this.openingTriageDecisions.set(record.decisionKey, { ...record });
    this.openingRepertoireCache.clear();
    this.stageGamesV1LocalMutation(
      [{ kind: "opening_triage", entityKey: record.decisionKey }],
      record.updatedAt
    );
    this.gamesV1MutationVersions.openingTriage += 1;
  }

  private isPuzzleReferencedByHistoryOrReview(puzzleId: string): boolean {
    return (
      this.attempts.some((attempt) => attempt.puzzleId === puzzleId) ||
      [...this.reviewQueue.values()].some((review) => review.puzzleId === puzzleId) ||
      [...this.reviewRemovals.values()].some((removal) => removal.puzzleId === puzzleId)
    );
  }

  listReviewRemovals(): ReviewScheduleRemoval[] {
    return [...this.reviewRemovals.values()]
      .map((removal) => ({ ...removal }))
      .sort((left, right) => reviewQueueKey(left).localeCompare(reviewQueueKey(right)));
  }

  private attemptHistoryRow(attempt: AttemptEvent): AttemptHistoryRow {
    const run = this.sessions.get(attempt.sessionId)?.run;
    return {
      ...(run === undefined ? {} : { runId: run.id, runName: run.name }),
      id: attempt.id,
      source: attempt.source,
      sessionId: attempt.sessionId,
      puzzleId: attempt.puzzleId,
      mode: attempt.mode,
      ratingKey: attempt.ratingKey,
      result: attempt.result,
      ...(attempt.submittedMove === undefined ? {} : { submittedMove: attempt.submittedMove }),
      expectedMove: attempt.expectedMove,
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt,
      ...(attempt.elapsedMs === undefined ? {} : { elapsedMs: attempt.elapsedMs }),
      ...(attempt.timingStatus === undefined ? {} : { timingStatus: attempt.timingStatus }),
      ratingBefore: attempt.ratingBefore,
      ...(attempt.ratingAfter === undefined ? {} : { ratingAfter: attempt.ratingAfter }),
      ...(attempt.arrowDuelCandidateOrder === undefined
        ? {}
        : { arrowDuelCandidateOrder: [...attempt.arrowDuelCandidateOrder] }),
      ...(attempt.unclearUpdatedAt === undefined
        ? {}
        : { unclear: Boolean(attempt.unclear), unclearUpdatedAt: attempt.unclearUpdatedAt })
    };
  }

  private assertScheduledReviewWins(review: ReviewQueueState): void {
    const removal = this.reviewRemovals.get(reviewQueueKey(review));
    if (!removal) {
      return;
    }
    const winner = preferredReviewScheduleChange(
      { kind: "removed", removal },
      { kind: "scheduled", review }
    );
    if (winner.kind !== "scheduled") {
      throw new Error("Review enrollment must occur after the latest Review removal");
    }
  }

  private commitScheduledReview(review: ReviewQueueState): void {
    this.assertScheduledReviewWins(review);
    const key = reviewQueueKey(review);
    this.reviewQueue.set(key, review);
    this.reviewRemovals.delete(key);
    if (isUserGamePuzzleId(review.puzzleId)) {
      this.stageGamesV1LocalMutation(
        [
          {
            kind: "ug_review_schedule",
            entityKey: reviewEntityKey(review.puzzleId, review.mode, review.ratingKey)
          }
        ],
        review.lastReviewedAt ?? review.enrolledAt ?? new Date().toISOString()
      );
    }
  }

  private applyReviewScheduleChange(incoming: ReviewScheduleChange): boolean {
    const context = reviewContextForChange(incoming);
    const key = reviewQueueKey(context);
    const localReview = this.reviewQueue.get(key);
    const localRemoval = this.reviewRemovals.get(key);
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
      this.reviewQueue.set(key, next.review);
      this.reviewRemovals.delete(key);
      if (isUserGamePuzzleId(context.puzzleId)) {
        this.stageGamesV1LocalMutation(
          [
            {
              kind: "ug_review_schedule",
              entityKey: reviewEntityKey(context.puzzleId, context.mode, context.ratingKey)
            }
          ],
          next.review.lastReviewedAt ?? next.review.enrolledAt ?? new Date().toISOString()
        );
      }
    } else {
      this.reviewQueue.delete(key);
      this.reviewRemovals.set(key, next.removal);
      if (isUserGamePuzzleId(context.puzzleId)) {
        this.stageGamesV1LocalMutation(
          [
            {
              kind: "ug_review_schedule",
              entityKey: reviewEntityKey(context.puzzleId, context.mode, context.ratingKey)
            }
          ],
          next.removal.removedAt
        );
      }
    }
    return true;
  }

  private historyAttemptsForRange(ratingKey: string | undefined, since: string | undefined, until: string): HistoryAttemptView[] {
    return this.attempts
      .map((attempt) => this.toHistoryAttempt(attempt))
      .filter((attempt): attempt is HistoryAttemptView => Boolean(attempt))
      .filter((attempt) => ratingKey === undefined || attempt.ratingKey === ratingKey)
      .filter((attempt) => (since === undefined || attempt.completedAt >= since) && attempt.completedAt <= until)
      .sort((left, right) => right.completedAt.localeCompare(left.completedAt) || right.id.localeCompare(left.id));
  }

  private toHistoryAttempt(attempt: AttemptEvent): HistoryAttemptView | undefined {
    const session = this.sessions.get(attempt.sessionId);
    const puzzle = this.puzzles.get(attempt.puzzleId);
    if (!puzzle) {
      return undefined;
    }
    const ratingKey = attempt.ratingKey || session?.config.ratingKey;
    if (!ratingKey) {
      return undefined;
    }
    return {
      ...attempt,
      ratingKey,
      ...(session?.run === undefined ? {} : { runId: session.run.id, runName: session.run.name }),
      ...(session?.config.perPuzzleSeconds === undefined
        ? {}
        : { perPuzzleSeconds: session.config.perPuzzleSeconds }),
      puzzleRating: effectivePuzzleRating(puzzle, attempt.mode),
      side: sideToMoveForHistoryPuzzle({ puzzle, mode: attempt.mode }),
      themes: puzzle.themes,
      curatedThemes: curatedPuzzleThemes(puzzle.themes)
    };
  }

  private eloPointsForRange(ratingKey: string, since: string | undefined, until: string): HistoryEloPoint[] {
    return [...this.sessions.values()]
      .filter((session) => session.config.ratingKey === ratingKey)
      .filter((session) => session.completedAt !== undefined && session.ratingAfter !== undefined)
      .filter((session) => (since === undefined || (session.completedAt as string) >= since) && (session.completedAt as string) <= until)
      .map((session) => ({
        sessionId: session.id,
        completedAt: session.completedAt as string,
        ratingBefore: session.ratingBefore,
        ratingAfter: session.ratingAfter as number
      }))
      .sort((left, right) => left.completedAt.localeCompare(right.completedAt) || left.sessionId.localeCompare(right.sessionId));
  }
}

function cloneCustomSprintConfig(config: CustomSprintConfigRecord): CustomSprintConfigRecord {
  return {
    ...config,
    ...(config.themes === undefined ? {} : { themes: [...config.themes] })
  };
}

function exportedSprintSessionFromState(session: SprintState): ExportedSprintSession {
  return {
    id: session.id,
    mode: session.config.mode,
    ratingKey: session.config.ratingKey,
    ...(session.ratingGeneration === undefined ? {} : { ratingGeneration: session.ratingGeneration }),
    startedAt: session.startedAt,
    ...(session.completedAt === undefined ? {} : { completedAt: session.completedAt }),
    status: session.status,
    correctCount: session.correctCount,
    mistakeCount: session.mistakeCount,
    ratingBefore: session.ratingBefore,
    ...(session.ratingGamesBefore === undefined ? {} : { ratingGamesBefore: session.ratingGamesBefore }),
    ...(session.ratingDeviationBefore === undefined ? {} : { ratingDeviationBefore: session.ratingDeviationBefore }),
    ...(session.volatilityBefore === undefined ? {} : { volatilityBefore: session.volatilityBefore }),
    ...(session.ratingAfter === undefined ? {} : { ratingAfter: session.ratingAfter }),
    ...(session.run === undefined ? {} : { run: { ...session.run } }),
    config: {
      ...session.config,
      ...(session.config.puzzleTiming === undefined
        ? {}
        : { puzzleTiming: { ...session.config.puzzleTiming } }),
      ...(session.config.themes === undefined ? {} : { themes: [...session.config.themes] })
    }
  };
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

function linkedAccountMapKey(platform: LinkedGameAccountPlatform, username: string): string {
  return `${platform}\u0000${username.toLowerCase()}`;
}

function cloneImportedGameDraft(draft: ImportedGameDraft): ImportedGameDraft {
  return {
    ...draft,
    white: { ...draft.white },
    black: { ...draft.black }
  };
}

function cloneStoredImportedGame(game: StoredImportedGame): StoredImportedGame {
  return {
    ...game,
    white: { ...game.white },
    black: { ...game.black }
  };
}

function cloneStoredUserPuzzle(puzzle: StoredUserPuzzle): StoredUserPuzzle {
  return {
    ...puzzle,
    solutionMoves: [...puzzle.solutionMoves],
    themes: [...puzzle.themes],
    ...(puzzle.punishmentLine === undefined ? {} : { punishmentLine: [...puzzle.punishmentLine] })
  };
}

function compareStoredUserPuzzles(left: StoredUserPuzzle, right: StoredUserPuzzle): number {
  const leftPlayedAt = left.playedAt ?? "";
  const rightPlayedAt = right.playedAt ?? "";
  return (
    rightPlayedAt.localeCompare(leftPlayedAt) ||
    right.createdAt.localeCompare(left.createdAt) ||
    (right.caliberScore ?? 0) - (left.caliberScore ?? 0) ||
    left.id.localeCompare(right.id)
  );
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

function attemptMatchesHistoryFilter(attempt: AttemptEvent, filter: HistoryFilter): boolean {
  return (!filter.source || attempt.source === filter.source)
    && (!filter.result || attempt.result === filter.result)
    && (!filter.mode || attempt.mode === filter.mode)
    && (!filter.ratingKey || attempt.ratingKey === filter.ratingKey)
    && (!filter.since || attempt.completedAt >= filter.since)
    && (!filter.until || attempt.completedAt < filter.until)
    && (!filter.puzzleId || attempt.puzzleId === filter.puzzleId)
    && (!filter.sessionId || attempt.sessionId === filter.sessionId);
}

function utcDay(timestamp: string): string | undefined {
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime())
    ? date.toISOString().slice(0, 10)
    : undefined;
}

function reviewQueueKey(context: ReviewContext): string {
  return `${context.puzzleId}\u0000${context.mode}\u0000${context.ratingKey}`;
}

function reviewContextForChange(change: ReviewScheduleChange): ReviewContext {
  return change.kind === "scheduled" ? change.review : change.removal;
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

function isOpenSprint(session: SprintState): boolean {
  return session.status === "active" || session.status === "paused";
}

function cloneSprintState(state: SprintState): SprintState {
  return JSON.parse(JSON.stringify(state)) as SprintState;
}

function compareResumableFocusedSprints(left: SprintState, right: SprintState): number {
  return focusedSprintActivityAt(right).localeCompare(focusedSprintActivityAt(left)) ||
    right.id.localeCompare(left.id);
}

function focusedSprintActivityAt(state: SprintState): string {
  return state.pausedAt ?? state.currentPuzzleStartedAt ?? state.startedAt;
}
