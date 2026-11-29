import {
  acknowledgeArrowDuelReplyCue,
  analyzeColorRepertoire,
  appendSurvivalPuzzleBatch,
  applyMaiaGameRatingResult,
  abandonSprint as abandonSprintCore,
  advanceArrowDuelReplyCueSprint,
  advanceSprintTime as advanceSprintTimeCore,
  applySprintRatingChange,
  archivePracticeRun,
  assertValidManualRating,
  assertValidPracticeRunRating,
  buildImportedGameDraftFromMaiaGame,
  buildOpeningRepertoireTree,
  buildSessionReplay,
  buildSprintConfig,
  sprintHasRunDeadline,
  buildSprintResultSummary,
  beginSurvivalSitting,
  beginArrowDuelReply as beginArrowDuelReplyCore,
  clonePracticeRun,
  compactSurvivalPuzzleBuffer,
  computeEffectiveReviewBenchmarkRating,
  createCustomPracticeRun,
  createDefaultMaiaRatingRecord,
  createDefaultRating,
  defaultSprintConfig,
  DEFAULT_RATING_DEVIATION,
  DEFAULT_VOLATILITY,
  evaluateAppReviewRequestEligibility,
  isAttemptMistake,
  isCustomMaiaInitialFen,
  MAIA_TIME_CLASSES,
  maiaGameOutcomeForUser,
  namedThemesForSelection,
  selectRepertoireEvalTargetsWithMeta,
  normalizeGameRatingToPuzzleScale,
  normalizeThemeSelection,
  practiceRunSprintConfig,
  renamePracticeRun,
  reorderPracticeRuns,
  repertoireGameFromPgn,
  resolveEffectiveOpponentReplyConfig,
  resolveOpponentReplyConfig,
  resolvePuzzleTimingPolicy,
  restorePracticeRun,
  samePracticeRun,
  pauseSprint as pauseSprintCore,
  reviewDayFor,
  resumeSprint as resumeSprintCore,
  serializeSprintView,
  startSurvival as startSurvivalCore,
  startSprint,
  submitSprintMove,
  suggestInitialMaiaRating,
  SURVIVAL_PUZZLE_BATCH_SIZE,
  SURVIVAL_RULE_VERSION,
  survivalLevelForRating,
  survivalRunKey,
  touchSurvivalState,
  validatePuzzleTimingPolicy
} from "../../core/src/index.ts";
import type {
  AppReviewRequestAttempt,
  AppReviewRequestEligibility,
  AttemptEvent,
  AttemptResult,
  CustomSprintConfigRecord,
  ExtractedGamePuzzle,
  GamePlatform,
  HistoryQuery,
  HistoryView,
  ImportedGameDraft,
  MaiaGameState,
  MaiaRatingRecord,
  MaiaSetupPreferences,
  MaiaTimeClass,
  OpeningRepertoireAnalysisResult,
  OpeningRepertoireTree,
  OpponentReplyConfig,
  Puzzle,
  PracticeRunRecord,
  PuzzleTimingPolicy,
  RatingRecord,
  RepertoireAnalysisOptions,
  RepertoireEvalTarget,
  RepertoireGameInput,
  RepertoireGameOutcome,
  RepertoireNodeEvalInput,
  RepertoireNodeMaiaInput,
  ReviewContext,
  ReviewQueueItem,
  ReviewQueueState,
  ReviewScheduleRemoval,
  SessionMistakeReviewItem,
  SessionReplayItem,
  SprintConfig,
  SprintCommandResult,
  SprintMode,
  SprintResultSummary,
  SprintRunClock,
  SprintState,
  SurvivalBestRecord,
  SurvivalChallengeType,
  SurvivalLevel,
  SurvivalPreferences
} from "../../core/src/index.ts";
import {
  USER_GAME_RATING_KEY_PREFIX,
  puzzleDecisionPositionKey,
  userPuzzleReviewContextFor,
  type GameListFilter,
  type ImportedGamesSummary,
  type GameReviewStore,
  type LinkedGameAccount,
  type LinkedGameAccountPlatform,
  type ReplaceGameUserPuzzlesMeta,
  type SaveGamePlyEvaluationsStatusUpdate,
  type StoredGamePlyEval,
  type StoredImportedGame,
  type StoredUserPuzzle,
  type UpsertImportedGamesResult,
  type UserPuzzleFilter
} from "./game-review-store.ts";
import {
  buildContrastiveSiblingDuelFromFinding,
  buildOpeningPuzzleFromFinding,
  dedupePuzzlesByDecisionPosition,
  extractCompanionOpeningPuzzleIds,
  hydrateOpeningTreeFromCache,
  isOpeningPuzzleId,
  meetsOpeningPuzzleQualityBar,
  openingPgnSignatureFor,
  openingPuzzleSignatureMatches,
  passesOpeningArrowDuelQualityBar,
  storedOpeningGameMovesToRepertoireInput,
  storedOpeningPuzzleToUserPuzzle,
  stripOpeningTreeSummaryForCache,
  toRepertoireNodeEvalInput,
  toRepertoireNodeMaiaInput,
  withCompanionOpeningPuzzleIds,
  type OpeningNodeEvalPatch,
  type OpeningPuzzleFilter,
  type OpeningPuzzlesColorSummary,
  type OpeningPuzzlesSyncResult,
  type StoredOpeningGameMoves,
  type StoredOpeningNodeEval,
  type StoredOpeningPuzzle
} from "./opening-repertoire-store.ts";
import type { AttemptHistoryRow, HistoryFilter } from "./query-types.ts";
import type {
  ClearSyncedHistoryResult,
  ExportedSprintSession,
  LocalDataImport,
  LocalDataImportResult,
  LocalDataExport,
  PracticeSettings,
  PracticeStore,
  ReviewQueueDuePromotionResult,
  ReviewReminderPreference
} from "./practice-store.ts";
import type { ReviewReminderSettings } from "../../core/src/index.ts";
import type {
  ProgressV2Diagnostics,
  ProgressV2Persistence,
  ProgressV2RecordIdentity,
  ProgressV2StatePatch,
  ProgressV2Tombstone
} from "./progress-v2-persistence.ts";
import type { GamesV1Persistence } from "./games-sync-v1.ts";
import {
  indexSprintSessionsByRatingKey,
  reconcileRatingWithSprintSessions
} from "./rating-history.ts";
import {
  buildReviewTodayPresentation,
  reviewTodayContextKey,
  type CompletedReviewItem,
  type ReviewTodayPresentation
} from "./review-today.ts";
export type {
  CompletedReviewItem,
  ReviewTodayPresentation
} from "./review-today.ts";
import {
  TacticalProfileService,
  type FocusedRunPreflightResult,
  type PrepareFocusedRunResult,
  type PreparedFocusedRun,
  type TacticalProfileProgress,
  type TacticalProfileSnapshot
} from "./tactical-profile-service.ts";
import type { TacticalProfileTaskFamily } from "../../core/src/index.ts";

const MANUAL_RATING_DEVIATION_CAP = 100;

export interface PracticeServiceOptions {
  survivalPackVersion?: number;
  survivalPackHash?: string;
}

export interface StartSurvivalCommand {
  challengeType: SurvivalChallengeType;
  level: SurvivalLevel;
  ratingSourceRunId: string;
  selectionSeed?: string;
}

export interface SurvivalRatingSource {
  run: PracticeRunRecord;
  rating: RatingRecord;
  isOnHome: boolean;
}

export interface StartSprintCommand {
  mode: SprintMode;
  durationSeconds?: number;
  perPuzzleSeconds?: number;
  targetCorrect?: number;
  maxMistakes?: number;
  opponentReply?: OpponentReplyConfig;
  themes?: string[];
  /** @deprecated Accept legacy callers, then normalize to themes. */
  theme?: string;
  minRating?: number;
  maxRating?: number;
  puzzleSelectionSeed?: string | number;
  persistCustomConfig?: boolean;
  practiceRunId?: string;
}

export interface CreatePracticeRunCommand {
  id?: string;
  name: string;
  mode: "custom" | "arrow_duel";
  durationSeconds: number;
  perPuzzleSeconds: number;
  puzzleTiming?: PuzzleTimingPolicy;
  targetCorrect?: number;
  maxMistakes?: number;
  opponentReply?: OpponentReplyConfig;
  themes?: string[];
  initialRating: number;
}

export interface UpdatePracticeRunCommand {
  name: string;
  rating: number;
  puzzleTiming?: PuzzleTimingPolicy;
  opponentReply?: OpponentReplyConfig;
}

export class PracticeRunAvailabilityError extends Error {
  constructor() {
    super("No eligible puzzles are available for this Practice Run");
    this.name = "PracticeRunAvailabilityError";
  }
}

/** Thrown when a Run is started while another Run is active or paused. */
export class ActiveSprintConflictError extends Error {
  constructor() {
    super("Cannot start a new sprint while another sprint is active");
    this.name = "ActiveSprintConflictError";
  }
}

export class FocusedRunUnavailableError extends Error {
  readonly reason: Exclude<PrepareFocusedRunResult, { status: "ready" }>["reason"];

  constructor(reason: Exclude<PrepareFocusedRunResult, { status: "ready" }>["reason"]) {
    super(`Focused Run is unavailable: ${reason}`);
    this.name = "FocusedRunUnavailableError";
    this.reason = reason;
  }
}

export interface RecordReviewAttemptCommand extends ReviewContext {
  result: AttemptResult;
  submittedMove: string;
  expectedMove: string;
  startedAt?: string;
  arrowDuelCandidateOrder?: string[];
}

export interface RecordGameReviewRetryOutcomeCommand {
  puzzleId: string;
  mode: SprintMode;
  ratingKey: string;
  result: AttemptResult;
  now?: string;
  timeZone?: string;
}

export interface GameReviewRetryOutcomeResult {
  enrolled: boolean;
  review?: ReviewQueueState;
}

export interface StartMyGamePuzzlesSessionCommand {
  mode?: "standard" | "arrow_duel" | "custom";
  durationSeconds?: number;
  perPuzzleSeconds?: number;
  targetCorrect?: number;
  maxMistakes?: number;
  opponentReply?: OpponentReplyConfig;
  timeClass?: string;
  themes?: string[];
  gameId?: string;
  limit?: number;
  ratingPolicy?: "unrated" | "rated";
  runClock?: SprintRunClock;
  puzzleSelectionSeed?: string | number;
}

export interface OpeningRepertoireCohortFilter {
  platform?: GamePlatform;
  username?: string;
  timeClass?: string;
  timeClasses?: readonly string[];
  excludeBotGames?: boolean;
  limit?: number;
}

export interface OpeningColorEvalCoverage {
  covered: number;
  total: number;
  totalCandidates: number;
  /** Number of positions across ALL candidate nodes (not just initial 200 budget) cached at >= minEvalDepth. */
  coveredAllCandidates?: number;
  pendingTargets: readonly RepertoireEvalTarget[];
  missingMaiaTargets: readonly RepertoireEvalTarget[];
}

export interface OpeningRepertoireBuildProgress {
  completed: number;
  total: number;
  stage: "parsing" | "building";
}

export interface OpeningRepertoireSnapshot {
  analysis: OpeningRepertoireAnalysisResult;
  trees: { white: OpeningRepertoireTree; black: OpeningRepertoireTree };
  /**
   * False when hydrated from the compact persistent Openings Hub summary cache (which stores
   * only root tree nodes for O(1) cold launch). Full trees are lazily built from indexed
   * `opening_game_moves` when opening `OpeningNodeScreen` or running Deep Scan.
   */
  treesLoaded?: boolean;
  cachedEvalCount: number;
  evalCoverage: {
    white: OpeningColorEvalCoverage;
    black: OpeningColorEvalCoverage;
  };
  estimatedUserRating: number;
  totalMatchingGames: number;
  analyzedGames: number;
  truncatedGamesCount: number;
}

export class PracticeService {
  private activeSprint: SprintState | undefined;
  private puzzleSelectionScopeIds: string[] | undefined;
  private readonly parsedRepertoireGameCache = new Map<
    string,
    { signature: string; parsed: RepertoireGameInput | undefined }
  >();
  private repertoireGamesRevision = 0;
  private repertoireEvalsRevision = 0;
  private repertoireTreeCache = new Map<
    string,
    {
      whiteTree: OpeningRepertoireTree;
      blackTree: OpeningRepertoireTree;
      totalGames: number;
      referenceTimestampMs: number;
      totalMatchingGames: number;
      truncatedGamesCount: number;
      estimatedUserRating: number;
    }
  >();
  private repertoireSnapshotCache = new Map<string, OpeningRepertoireSnapshot>();
  private repertoireRamSnapshotCache = new Map<string, OpeningRepertoireSnapshot>();
  private openingNodeEvalsCache: Map<string, StoredOpeningNodeEval> | null = null;
  private readonly store: PracticeStore;
  private readonly tacticalProfile: TacticalProfileService | undefined;
  private readonly options: Required<PracticeServiceOptions>;

  constructor(
    store: PracticeStore,
    tacticalProfile?: TacticalProfileService,
    options: PracticeServiceOptions = {}
  ) {
    this.store = store;
    this.tacticalProfile = tacticalProfile;
    this.options = {
      survivalPackVersion: options.survivalPackVersion ?? 0,
      survivalPackHash: options.survivalPackHash ?? "unversioned-local-pack"
    };
    this.reconcilePersistedRatings();
    this.restoreInterruptedFocusedSprint();
  }

  private restoreInterruptedFocusedSprint(): void {
    const stored = this.store.listResumableFocusedSprints()[0];
    if (!stored) {
      return;
    }
    if (stored.status === "paused") {
      this.activeSprint = stored;
      return;
    }
    const paused: SprintState = {
      ...stored,
      status: "paused",
      pausedAt: stored.currentPuzzleStartedAt ?? stored.startedAt
    };
    this.store.updateSprintSession(paused);
    this.activeSprint = paused;
  }

  get progressV2(): ProgressV2Persistence {
    if (!this.store.progressV2) {
      throw new Error("Progress V2 persistence is unavailable for this store");
    }
    return this.store.progressV2;
  }

  get gamesV1(): GamesV1Persistence {
    if (!this.store.gamesV1) {
      throw new Error("Games V1 persistence is unavailable for this store");
    }
    return this.store.gamesV1;
  }

  get gameReviewStore(): GameReviewStore {
    return this.store;
  }

  listLinkedAccounts(): LinkedGameAccount[] {
    return this.store.listLinkedAccounts();
  }

  upsertLinkedAccount(
    account: Omit<LinkedGameAccount, "createdAt"> & { createdAt?: string }
  ): LinkedGameAccount {
    return this.store.upsertLinkedAccount(account);
  }

  removeLinkedAccount(platform: LinkedGameAccountPlatform, username: string): void {
    this.store.removeLinkedAccount(platform, username);
  }

  upsertImportedGames(
    games: readonly ImportedGameDraft[],
    nowIso = new Date().toISOString()
  ): UpsertImportedGamesResult {
    const result = this.store.upsertImportedGames(games, nowIso);
    if (result.inserted > 0 || result.updated > 0) {
      if (games.length <= 250) {
        this.indexOpeningMovesForImportedGames(games, nowIso);
      }
      this.invalidateOpeningRepertoireCache();
    }
    return result;
  }

  listImportedGames(filter?: GameListFilter): StoredImportedGame[] {
    return this.store.listImportedGames(filter);
  }

  countImportedGames(filter?: Omit<GameListFilter, "limit" | "offset">): number {
    return this.store.countImportedGames(filter);
  }

  getImportedGamesSummary(): ImportedGamesSummary {
    return this.store.getImportedGamesSummary();
  }

  getImportedGame(gameId: string): StoredImportedGame | undefined {
    return this.store.getImportedGame(gameId);
  }

  deleteImportedGame(gameId: string): void {
    this.store.deleteImportedGame(gameId);
    this.parsedRepertoireGameCache.delete(gameId);
    this.invalidateOpeningRepertoireCache();
  }

  saveGamePlyEvaluations(
    gameId: string,
    evals: readonly StoredGamePlyEval[],
    statusUpdate: SaveGamePlyEvaluationsStatusUpdate
  ): void {
    this.store.saveGamePlyEvaluations(gameId, evals, statusUpdate);
  }

  resetGameAnalysis(gameId: string, nowIso?: string): void {
    this.store.resetGameAnalysis(gameId, nowIso);
  }

  listGamePlyEvaluations(gameId: string): StoredGamePlyEval[] {
    return this.store.listGamePlyEvaluations(gameId);
  }

  replaceGameUserPuzzles(
    gameId: string,
    puzzles: readonly ExtractedGamePuzzle[],
    gameMeta: ReplaceGameUserPuzzlesMeta
  ): StoredUserPuzzle[] {
    return this.store.replaceGameUserPuzzles(gameId, puzzles, gameMeta);
  }

  listUserPuzzles(filter?: UserPuzzleFilter): StoredUserPuzzle[] {
    return this.store.listUserPuzzles(filter);
  }

  countUserPuzzles(filter?: Omit<UserPuzzleFilter, "limit">): number {
    return this.store.countUserPuzzles(filter);
  }

  getUserPuzzle(puzzleId: string): StoredUserPuzzle | undefined {
    return this.store.getUserPuzzle(puzzleId);
  }

  updateUserPuzzleRating(
    puzzleId: string,
    rating: number,
    ratingSource: NonNullable<StoredUserPuzzle["ratingSource"]>
  ): void {
    this.store.updateUserPuzzleRating(puzzleId, rating, ratingSource);
  }

  archiveUserPuzzle(puzzleId: string, archived?: boolean): void {
    this.store.archiveUserPuzzle(puzzleId, archived);
  }

  /**
   * Computes the player's effective Lichess/puzzle-scale reference rating across their latest
   * imported game ratings (calibrated for Chess.com vs Lichess), Play with Maia ratings, and
   * Chessticize puzzle ratings, taking the maximum so established ratings are never dragged down
   * and older stretch puzzles unlock automatically as the player improves.
   */
  getEffectiveReviewBenchmarkRating(sourceGame?: StoredImportedGame): number | undefined {
    const recentGames = this.store.listImportedGames({ limit: 50, omitPgn: true });
    const latestByPlatformTimeClass = new Map<string, { rating: number; platform: StoredImportedGame["platform"]; timeClass?: string }>();
    for (const game of recentGames) {
      if (game.platform === "maia") {
        continue;
      }
      const rawUserRating = game.userColor === "w" ? game.white.rating : game.black.rating;
      if (typeof rawUserRating !== "number" || !Number.isFinite(rawUserRating) || rawUserRating < 400) {
        continue;
      }
      const key = `${game.platform}:${game.timeClass ?? "unknown"}`;
      if (!latestByPlatformTimeClass.has(key)) {
        latestByPlatformTimeClass.set(key, {
          rating: rawUserRating,
          platform: game.platform,
          timeClass: game.timeClass
        });
      }
    }

    const sourceRating =
      sourceGame &&
      typeof (sourceGame.userColor === "w" ? sourceGame.white.rating : sourceGame.black.rating) === "number"
        ? {
            rating: (sourceGame.userColor === "w" ? sourceGame.white.rating : sourceGame.black.rating)!,
            platform: sourceGame.platform,
            timeClass: sourceGame.timeClass
          }
        : undefined;

    const puzzleRatings = this.store
      .listRatings()
      .filter((record) => !record.key.startsWith("ug_"))
      .map((record) => ({ rating: record.rating, games: record.games }));

    const maiaRatings = MAIA_TIME_CLASSES.map((tc) => this.store.getMaiaRating(tc))
      .filter((record): record is MaiaRatingRecord => record !== undefined)
      .map((record) => ({ rating: record.rating, games: record.games }));

    return computeEffectiveReviewBenchmarkRating({
      ...(sourceRating ? { gameRating: sourceRating } : {}),
      recentGameRatings: [...latestByPlatformTimeClass.values()],
      puzzleRatings,
      maiaRatings
    });
  }

  listReviewRemovals(): ReviewScheduleRemoval[] {
    return this.store.listReviewRemovals();
  }

  listRemovedReviewPuzzleIds(): Set<string> {
    return new Set(this.store.listReviewRemovals().map((removal) => removal.puzzleId));
  }

  private suggestSeedMaiaRating(timeClass: MaiaTimeClass): number {
    const recentGames = this.store.listImportedGames({ limit: 50 });
    const importedGameRatings: Partial<Record<MaiaTimeClass, number>> = {};
    let fallbackImportedRating: number | undefined;

    for (const game of recentGames) {
      if (game.platform === "maia") {
        continue;
      }
      const rawUserRating = game.userColor === "w" ? game.white.rating : game.black.rating;
      if (typeof rawUserRating !== "number" || !Number.isFinite(rawUserRating) || rawUserRating < 400) {
        continue;
      }
      // Maia-2 is trained on Lichess Rapid games, so calibrate Chess.com / fast-control ratings
      // onto the canonical Lichess scale before seeding initial Maia opponent strength.
      const userRating = normalizeGameRatingToPuzzleScale(
        rawUserRating,
        game.platform,
        game.timeClass
      );
      if (fallbackImportedRating === undefined) {
        fallbackImportedRating = userRating;
      }
      if (
        (game.timeClass === "blitz" || game.timeClass === "rapid" || game.timeClass === "classical") &&
        importedGameRatings[game.timeClass] === undefined
      ) {
        importedGameRatings[game.timeClass] = userRating;
      }
    }

    const standardKey = defaultSprintConfig("standard").ratingKey;
    const standardRecord = this.store.listRatings().find((record) => record.key === standardKey);
    const sprintRating = standardRecord && standardRecord.games > 0 ? standardRecord.rating : undefined;

    return suggestInitialMaiaRating({
      timeClass,
      importedGameRatings,
      ...(fallbackImportedRating === undefined ? {} : { fallbackImportedRating }),
      ...(sprintRating === undefined ? {} : { sprintRating })
    });
  }

  getMaiaRating(timeClass: MaiaTimeClass, now = new Date().toISOString()): MaiaRatingRecord {
    const existing = this.store.getMaiaRating(timeClass);
    if (existing) {
      return existing;
    }
    return createDefaultMaiaRatingRecord(
      timeClass,
      this.suggestSeedMaiaRating(timeClass),
      now
    );
  }

  listMaiaRatings(now = new Date().toISOString()): MaiaRatingRecord[] {
    return MAIA_TIME_CLASSES.map((tc) => this.getMaiaRating(tc, now));
  }

  setInitialMaiaRating(
    timeClass: MaiaTimeClass,
    rating: number,
    now = new Date().toISOString()
  ): MaiaRatingRecord {
    const current = this.getMaiaRating(timeClass, now);
    if (current.games > 0) {
      return current;
    }
    const next = createDefaultMaiaRatingRecord(timeClass, rating, now);
    this.store.saveMaiaRatingAnchor({
      timeClass,
      initialRating: next.rating,
      setAt: now
    });
    this.store.saveMaiaRating(next);
    return next;
  }

  getMaiaSetupPreferences(): MaiaSetupPreferences {
    return this.store.getMaiaSetupPreferences();
  }

  saveMaiaSetupPreferences(preferences: MaiaSetupPreferences): void {
    this.store.saveMaiaSetupPreferences(preferences);
  }

  getActiveMaiaGame(): MaiaGameState | undefined {
    return this.store.getActiveMaiaGame();
  }

  saveActiveMaiaGame(state: MaiaGameState): void {
    this.store.saveActiveMaiaGame(state);
  }

  clearActiveMaiaGame(): void {
    this.store.clearActiveMaiaGame();
  }

  completeMaiaGame(
    state: MaiaGameState,
    userLabel = "You",
    now = new Date().toISOString(),
    options?: { ephemeral?: boolean }
  ): {
    state: MaiaGameState;
    savedGameId?: string;
    ratingRecord: MaiaRatingRecord;
  } {
    return this.store.transaction(() => {
      const nowIso = state.endedAt ?? now;
      const currentRating = this.getMaiaRating(state.timeClass, nowIso);
      const keepActiveSlot = options?.ephemeral ?? isCustomMaiaInitialFen(state.initialFen);

      if (state.status === "aborted") {
        if (!keepActiveSlot) {
          this.store.clearActiveMaiaGame();
        }
        return { state, ratingRecord: currentRating };
      }

      let nextRatingRecord = currentRating;
      let nextState: MaiaGameState = {
        ...state,
        endedAt: nowIso
      };

      if (state.rated && !isCustomMaiaInitialFen(state.initialFen)) {
        const outcome = maiaGameOutcomeForUser(state);
        const applied = applyMaiaGameRatingResult(
          currentRating,
          outcome,
          nowIso,
          state.maiaRating
        );
        nextRatingRecord = applied.nextRecord;
        this.store.saveMaiaRating(nextRatingRecord);
        nextState = {
          ...nextState,
          userRatingAfter: applied.change.ratingAfter,
          userRatingChange: applied.change.ratingChange
        };
      }

      const draft = buildImportedGameDraftFromMaiaGame(nextState, userLabel);
      this.store.upsertImportedGames([draft], nowIso);
      this.invalidateOpeningRepertoireCache();
      if (state.rated && !isCustomMaiaInitialFen(state.initialFen)) {
        const outcome = maiaGameOutcomeForUser(state);
        this.store.upsertMaiaRatedGame({
          gameId: draft.id,
          timeClass: state.timeClass,
          playedAt: draft.playedAt,
          outcome,
          opponentRating: state.maiaRating,
          ...(currentRating.games === 0 ? { initialRatingAnchor: currentRating.rating } : {})
        });
      }
      if (!keepActiveSlot) {
        this.store.clearActiveMaiaGame();
      }

      nextState = {
        ...nextState,
        savedGameId: draft.id
      };

      return {
        state: nextState,
        savedGameId: draft.id,
        ratingRecord: nextRatingRecord
      };
    });
  }

  getOpeningNodeEvalsMap(): ReadonlyMap<string, StoredOpeningNodeEval> {
    if (!this.openingNodeEvalsCache) {
      const map = new Map<string, StoredOpeningNodeEval>();
      for (const record of this.store.listOpeningNodeEvals()) {
        map.set(record.fenKey, record);
      }
      this.openingNodeEvalsCache = map;
    }
    return this.openingNodeEvalsCache;
  }

  getOpeningNodeEval(fenKey: string): StoredOpeningNodeEval | undefined {
    if (this.openingNodeEvalsCache) {
      return this.openingNodeEvalsCache.get(fenKey);
    }
    return this.store.getOpeningNodeEval(fenKey);
  }

  listOpeningNodeEvals(fenKeys?: readonly string[]): StoredOpeningNodeEval[] {
    if (!fenKeys) {
      return [...this.getOpeningNodeEvalsMap().values()];
    }
    if (this.openingNodeEvalsCache) {
      const out: StoredOpeningNodeEval[] = [];
      for (const key of fenKeys) {
        const hit = this.openingNodeEvalsCache.get(key);
        if (hit) out.push(hit);
      }
      return out;
    }
    return this.store.listOpeningNodeEvals(fenKeys);
  }

  saveOpeningNodeEval(record: StoredOpeningNodeEval): void {
    this.saveOpeningNodeEvals([record]);
  }

  saveOpeningNodeEvals(records: readonly StoredOpeningNodeEval[]): void {
    if (records.length === 0) {
      return;
    }
    this.store.upsertOpeningNodeEvals(records);
    if (this.openingNodeEvalsCache) {
      for (const record of records) {
        this.openingNodeEvalsCache.set(record.fenKey, record);
      }
    }
    this.repertoireEvalsRevision += 1;
    this.repertoireSnapshotCache.clear();
    this.repertoireRamSnapshotCache.clear();
  }

  /**
   * Field-level merge for concurrent Stockfish + independent Maia-2 lanes so a late
   * Maia write never clobbers a Stockfish eval (and vice versa), committed in a single
   * SQLite transaction.
   */
  mergeOpeningNodeEvalPatches(patches: readonly OpeningNodeEvalPatch[]): StoredOpeningNodeEval[] {
    if (patches.length === 0) {
      return [];
    }
    const mergedByFen = new Map<string, StoredOpeningNodeEval>();
    for (const patch of patches) {
      const existing = mergedByFen.get(patch.fenKey) ?? this.getOpeningNodeEval(patch.fenKey);
      let depth = existing?.depth ?? 0;
      let requestedMultiPv = existing?.requestedMultiPv;
      let lines: readonly StoredOpeningNodeEval["lines"][number][] = existing?.lines ?? [];
      if (patch.stockfish) {
        const prevWidth = existing?.requestedMultiPv ?? (existing && existing.lines.length > 0 ? 3 : 0);
        const shouldReplaceSf =
          !existing ||
          existing.lines.length === 0 ||
          patch.stockfish.depth > existing.depth ||
          (patch.stockfish.depth === existing.depth &&
            patch.stockfish.requestedMultiPv >= prevWidth);
        if (shouldReplaceSf) {
          depth = Math.max(depth, patch.stockfish.depth);
          requestedMultiPv = patch.stockfish.requestedMultiPv;
          lines = patch.stockfish.lines;
        }
      }
      let maiaRatingBand = existing?.maiaRatingBand;
      let maiaMoveProbabilities = existing?.maiaMoveProbabilities;
      let maiaFullLegal = existing?.maiaFullLegal;
      if (patch.maia) {
        maiaRatingBand = patch.maia.ratingBand;
        maiaMoveProbabilities = patch.maia.moveProbabilities;
        maiaFullLegal = patch.maia.fullLegal ?? maiaFullLegal;
      }
      mergedByFen.set(patch.fenKey, {
        fenKey: patch.fenKey,
        depth,
        ...(requestedMultiPv !== undefined ? { requestedMultiPv } : {}),
        lines,
        ...(maiaRatingBand !== undefined ? { maiaRatingBand } : {}),
        ...(maiaMoveProbabilities !== undefined ? { maiaMoveProbabilities } : {}),
        ...(maiaFullLegal ? { maiaFullLegal: true } : {}),
        updatedAt: patch.updatedAt
      });
    }
    const mergedRecords = [...mergedByFen.values()];
    this.saveOpeningNodeEvals(mergedRecords);
    return mergedRecords;
  }

  clearOpeningNodeEvals(): void {
    this.store.deleteOpeningNodeEvals();
    this.openingNodeEvalsCache = null;
    this.repertoireEvalsRevision += 1;
    this.repertoireSnapshotCache.clear();
    this.repertoireRamSnapshotCache.clear();
  }

  invalidateOpeningRepertoireCache(): void {
    this.repertoireGamesRevision += 1;
    this.repertoireTreeCache.clear();
    this.repertoireSnapshotCache.clear();
    this.repertoireRamSnapshotCache.clear();
  }

  /**
   * Manually clear and rebuild all derived opening repertoire caches (`opening_game_moves`
   * and `opening_repertoire_cache`) from source `imported_games`, while preserving expensive
   * cached Stockfish/Maia `opening_node_evals` and Review-enrolled `opening_puzzles`.
   */
  rebuildOpeningIndex(): void {
    this.store.deleteOpeningGameMoves();
    this.store.deleteOpeningRepertoireCache();
    this.parsedRepertoireGameCache.clear();
    this.repertoireGamesRevision += 1;
    this.repertoireTreeCache.clear();
    this.repertoireSnapshotCache.clear();
    this.repertoireRamSnapshotCache.clear();
  }

  upsertOpeningPuzzle(record: StoredOpeningPuzzle): StoredOpeningPuzzle {
    return this.store.upsertOpeningPuzzle(record);
  }

  getOpeningPuzzle(puzzleId: string): StoredOpeningPuzzle | undefined {
    return this.store.getOpeningPuzzle(puzzleId);
  }

  listOpeningPuzzles(filter?: OpeningPuzzleFilter): StoredOpeningPuzzle[] {
    return this.store.listOpeningPuzzles(filter);
  }

  countOpeningPuzzles(filter?: OpeningPuzzleFilter): number {
    return this.store.countOpeningPuzzles(filter);
  }

  listOpeningPuzzlesAsUserPuzzles(filter?: OpeningPuzzleFilter): StoredUserPuzzle[] {
    return this.store.listOpeningPuzzles(filter).map(storedOpeningPuzzleToUserPuzzle);
  }

  archiveOpeningPuzzle(puzzleId: string, archived?: boolean): void {
    this.store.archiveOpeningPuzzle(puzzleId, archived);
  }

  /**
   * Idempotently materialize `opening_puzzles` from an analyzed opening repertoire snapshot
   * (`activeLeaks` -> Arrow Duel + optional contrastive sibling; `practicalBlindSpots` -> Line
   * Drill). Respects previously archived opening puzzles, preserves existing Review companion
   * tags and `createdAt`, and skips redundant SQLite writes when content is unchanged.
   */
  /**
   * Lightweight summary of already-persisted opening puzzles by color (avoids rebuilding
   * full opening trees or scanning `opening_node_evals` during cold Openings Hub display).
   */
  summarizeStoredOpeningPuzzles(): {
    white: OpeningPuzzlesColorSummary;
    black: OpeningPuzzlesColorSummary;
  } {
    const empty = (): OpeningPuzzlesColorSummary => ({
      puzzleIds: [],
      arrowDuelCount: 0,
      lineCount: 0
    });
    const white = empty();
    const black = empty();
    for (const puzzle of this.store.listOpeningPuzzles({ includeArchived: false })) {
      const bucket = puzzle.color === "w" ? white : black;
      bucket.puzzleIds.push(puzzle.id);
      if (puzzle.puzzleKind === "arrow_duel") {
        bucket.arrowDuelCount += 1;
      } else {
        bucket.lineCount += 1;
      }
    }
    return { white, black };
  }

  syncOpeningPuzzlesFromSnapshot(
    snapshot: OpeningRepertoireSnapshot,
    nowIso = new Date().toISOString()
  ): OpeningPuzzlesSyncResult {
    // Compact cold Hub summary snapshots omit non-root tree nodes; preserve already-persisted
    // opening puzzles without pruning or loading the eval cache until full trees are built.
    if (snapshot.treesLoaded === false) {
      return { upserted: 0, pruned: 0, ...this.summarizeStoredOpeningPuzzles() };
    }
    const evalByFen = this.getOpeningNodeEvalsMap();
    let upserted = 0;
    let pruned = 0;
    const validIds = new Set<string>();

    const syncColor = (color: "w" | "b"): OpeningPuzzlesColorSummary => {
      const colorAnalysis = color === "w" ? snapshot.analysis.white : snapshot.analysis.black;
      const tree = color === "w" ? snapshot.trees.white : snapshot.trees.black;
      const findings = [...colorAnalysis.activeLeaks, ...colorAnalysis.practicalBlindSpots].sort(
        (left, right) =>
          right.priorityScore - left.priorityScore || left.fenKey.localeCompare(right.fenKey)
      );
      const seenDecisionKeys = new Set<string>();
      const puzzleIds: string[] = [];
      let arrowDuelCount = 0;
      let lineCount = 0;

      const recordDraft = (draft: StoredOpeningPuzzle): void => {
        const decisionKey = puzzleDecisionPositionKey(storedOpeningPuzzleToUserPuzzle(draft));
        if (seenDecisionKeys.has(decisionKey)) {
          return;
        }
        const existing = this.store.getOpeningPuzzle(draft.id);
        if (existing?.archived) {
          return;
        }
        const existingCompanions = existing
          ? extractCompanionOpeningPuzzleIds(existing.themes)
          : [];
        const nextRecord: StoredOpeningPuzzle = {
          ...draft,
          createdAt: existing?.createdAt ?? draft.createdAt,
          themes: withCompanionOpeningPuzzleIds(draft.themes, existingCompanions)
        };
        if (!existing || !openingPuzzleSignatureMatches(existing, nextRecord)) {
          this.store.upsertOpeningPuzzle(nextRecord);
          upserted += 1;
        }
        seenDecisionKeys.add(decisionKey);
        validIds.add(nextRecord.id);
        puzzleIds.push(nextRecord.id);
        if (nextRecord.puzzleKind === "arrow_duel") {
          arrowDuelCount += 1;
        } else {
          lineCount += 1;
        }
      };

      for (const finding of findings) {
        if (!meetsOpeningPuzzleQualityBar({ finding, evalByFen })) {
          continue;
        }
        const matchingDrillAction = colorAnalysis.reinforcementActions.find(
          (action) => action.kind === "short_line_drill" && action.sourceFindingId === finding.id
        );
        const primaryDraft = buildOpeningPuzzleFromFinding({
          finding,
          tree,
          estimatedRating: snapshot.estimatedUserRating,
          nowIso,
          ...(matchingDrillAction?.expectedOpponentReplies
            ? { expectedOpponentReplies: matchingDrillAction.expectedOpponentReplies }
            : {}),
          evalByFen
        });
        if (!primaryDraft) {
          continue;
        }
        recordDraft(primaryDraft);

        const siblingDraft = buildContrastiveSiblingDuelFromFinding({
          finding,
          tree,
          evalByFen,
          estimatedRating: snapshot.estimatedUserRating,
          nowIso
        });
        if (
          siblingDraft &&
          siblingDraft.stockfishEval !== undefined &&
          siblingDraft.stockfishEvalAfterFirstMove !== undefined
        ) {
          const sign = siblingDraft.color === "w" ? 1 : -1;
          if (
            passesOpeningArrowDuelQualityBar(
              siblingDraft.stockfishEval * sign,
              siblingDraft.stockfishEvalAfterFirstMove * sign
            )
          ) {
            recordDraft(siblingDraft);
          }
        }
      }

      return { puzzleIds, arrowDuelCount, lineCount };
    };

    const white = syncColor("w");
    const black = syncColor("b");

    // Clean up any previously auto-materialized sub-bar opening puzzles belonging to this
    // snapshot's repertoire trees (preserving anything the user explicitly enrolled in Review).
    for (const existing of this.store.listOpeningPuzzles({ includeArchived: false })) {
      if (validIds.has(existing.id)) {
        continue;
      }
      const tree = existing.color === "w" ? snapshot.trees.white : snapshot.trees.black;
      if (!(existing.fenKey in tree.nodes)) {
        continue;
      }
      const reviewCtx = userPuzzleReviewContextFor({
        id: existing.id,
        puzzleKind: existing.puzzleKind
      });
      if (this.getReviewQueueState(reviewCtx)) {
        continue;
      }
      this.store.archiveOpeningPuzzle(existing.id, true);
      pruned += 1;
    }

    return { upserted, pruned, white, black };
  }

  /**
   * List merged game + opening practice puzzles deduplicated by canonical decision position
   * (`"<solverColor>|<4-field FEN>"`). Explicit `puzzleIds` or single-game `gameId` queries
   * resolve those exact requested records without dropping explicit targets.
   */
  listDeduplicatedPracticePuzzles(
    filter?: UserPuzzleFilter & { puzzleIds?: readonly string[] }
  ): StoredUserPuzzle[] {
    if (filter?.puzzleIds && filter.puzzleIds.length > 0) {
      const resolved: StoredUserPuzzle[] = [];
      const seenIds = new Set<string>();
      for (const id of filter.puzzleIds) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        if (isOpeningPuzzleId(id)) {
          const openingPuzzle = this.store.getOpeningPuzzle(id);
          if (openingPuzzle && (filter.includeArchived || !openingPuzzle.archived)) {
            resolved.push(storedOpeningPuzzleToUserPuzzle(openingPuzzle));
          }
        } else {
          const userPuzzle = this.store.getUserPuzzle(id);
          if (userPuzzle && (filter.includeArchived || !userPuzzle.archived)) {
            resolved.push(userPuzzle);
          }
        }
      }
      return resolved;
    }
    if (filter?.gameId) {
      return this.store.listUserPuzzles(filter);
    }
    const userPuzzles = this.store.listUserPuzzles(filter);
    const includeOpeningPuzzles = !filter?.timeClass || filter.timeClass === "opening";
    const openingPuzzles = includeOpeningPuzzles
      ? this.listOpeningPuzzlesAsUserPuzzles({
          ...(filter?.includeArchived !== undefined
            ? { includeArchived: filter.includeArchived }
            : {}),
          ...(filter?.puzzleKind ? { puzzleKind: filter.puzzleKind } : {}),
          ...(filter?.themes && filter.themes.length > 0 ? { themes: filter.themes } : {})
        }).filter((puzzle) => {
          if (filter?.minRating !== undefined && puzzle.rating < filter.minRating) {
            return false;
          }
          if (filter?.maxRating !== undefined && puzzle.rating > filter.maxRating) {
            return false;
          }
          return true;
        })
      : [];
    return dedupePuzzlesByDecisionPosition({
      userPuzzles,
      openingPuzzles,
      isEnrolled: (puzzle) => Boolean(this.getReviewQueueState(userPuzzleReviewContextFor(puzzle)))
    });
  }

  /**
   * Canonical decision position keys for all currently Review-enrolled `user_puzzles` and
   * `opening_puzzles`, used to prevent cross-game and cross-source duplicate Review enrollments.
   */
  listEnrolledDecisionPositionKeys(): Set<string> {
    const keys = new Set<string>();
    for (const puzzle of this.store.listUserPuzzles({ includeArchived: false })) {
      if (this.getReviewQueueState(userPuzzleReviewContextFor(puzzle))) {
        keys.add(puzzleDecisionPositionKey(puzzle));
      }
    }
    for (const puzzle of this.listOpeningPuzzlesAsUserPuzzles({ includeArchived: false })) {
      if (this.getReviewQueueState(userPuzzleReviewContextFor(puzzle))) {
        keys.add(puzzleDecisionPositionKey(puzzle));
      }
    }
    return keys;
  }

  /**
   * Select the next highest-priority uncovered candidate positions across an entire opening tree
   * (beyond the initial 200-node budget) for on-demand Deep Scan blindspot mining.
   */
  listUncoveredDeepOpeningTargets(
    tree: OpeningRepertoireTree,
    minEvalDepth = 13,
    batchSize = 300
  ): RepertoireEvalTarget[] {
    const { targets } = selectRepertoireEvalTargetsWithMeta(tree, Number.MAX_SAFE_INTEGER);
    if (targets.length === 0) {
      return [];
    }
    const cachedByFen = this.getOpeningNodeEvalsMap();
    const uncovered: RepertoireEvalTarget[] = [];
    for (const target of targets) {
      const cached = cachedByFen.get(target.fenKey);
      if (!cached || cached.depth < minEvalDepth) {
        uncovered.push(target);
        if (uncovered.length >= batchSize) {
          break;
        }
      }
    }
    return uncovered;
  }

  private parseGameToStoredOpeningMoves(
    game: Pick<
      ImportedGameDraft,
      "id" | "pgn" | "userColor" | "winner" | "playedAt" | "timeClass" | "white" | "black" | "eco" | "opening"
    >,
    nowIso: string
  ): { record: StoredOpeningGameMoves; parsed: RepertoireGameInput | undefined } {
    const userRating = game.userColor === "w" ? game.white.rating : game.black.rating;
    const pgnSignature = openingPgnSignatureFor({
      pgn: game.pgn,
      userColor: game.userColor,
      winner: game.winner,
      playedAt: game.playedAt,
      ...(game.timeClass ? { timeClass: game.timeClass } : {}),
      ...(userRating !== undefined ? { userRating } : {}),
      ...(game.eco ? { eco: game.eco } : {}),
      ...(game.opening ? { opening: game.opening } : {})
    });
    const outcome: RepertoireGameOutcome =
      game.winner === "none" ? "draw" : game.winner === game.userColor ? "win" : "loss";
    const parsedPlayedAtMs = Date.parse(game.playedAt);
    if (!Number.isFinite(parsedPlayedAtMs)) {
      const record: StoredOpeningGameMoves = {
        gameId: game.id,
        pgnSignature,
        userColor: game.userColor,
        playedAtMs: 0,
        outcome,
        ...(game.timeClass ? { timeClass: game.timeClass } : {}),
        ...(userRating !== undefined ? { userRating } : {}),
        ...(game.eco ? { eco: game.eco } : {}),
        ...(game.opening ? { openingName: game.opening } : {}),
        moves: [],
        updatedAt: nowIso
      };
      this.parsedRepertoireGameCache.set(game.id, { signature: pgnSignature, parsed: undefined });
      return { record, parsed: undefined };
    }

    const cached = this.parsedRepertoireGameCache.get(game.id);
    let parsed: RepertoireGameInput | undefined;
    if (cached && cached.signature === pgnSignature) {
      parsed = cached.parsed;
    } else {
      parsed = repertoireGameFromPgn({
        id: game.id,
        pgn: game.pgn,
        userColor: game.userColor,
        outcome,
        playedAtMs: parsedPlayedAtMs,
        ...(game.timeClass ? { timeClass: game.timeClass } : {}),
        ...(userRating !== undefined ? { userRating } : {}),
        ...(game.eco ? { eco: game.eco } : {}),
        ...(game.opening ? { openingName: game.opening } : {})
      });
      this.parsedRepertoireGameCache.set(game.id, { signature: pgnSignature, parsed });
    }

    const record: StoredOpeningGameMoves = {
      gameId: game.id,
      pgnSignature,
      userColor: game.userColor,
      playedAtMs: parsedPlayedAtMs,
      outcome,
      ...(game.timeClass ? { timeClass: game.timeClass } : {}),
      ...(userRating !== undefined ? { userRating } : {}),
      ...(game.eco ? { eco: game.eco } : {}),
      ...(game.opening ? { openingName: game.opening } : {}),
      moves: parsed?.moves ?? [],
      updatedAt: nowIso
    };
    return { record, parsed };
  }

  private indexOpeningMovesForImportedGames(
    games: readonly ImportedGameDraft[],
    nowIso: string
  ): void {
    if (games.length === 0) return;
    const uniqueGames = new Map<string, ImportedGameDraft>();
    for (const game of games) {
      if (!uniqueGames.has(game.id)) {
        uniqueGames.set(game.id, game);
      }
    }
    const existingRows = this.store.listOpeningGameMoves([...uniqueGames.keys()]);
    const existingById = new Map(existingRows.map((row) => [row.gameId, row]));
    const toUpsert: StoredOpeningGameMoves[] = [];
    for (const game of uniqueGames.values()) {
      const userRating = game.userColor === "w" ? game.white.rating : game.black.rating;
      const sig = openingPgnSignatureFor({
        pgn: game.pgn,
        userColor: game.userColor,
        winner: game.winner,
        playedAt: game.playedAt,
        ...(game.timeClass ? { timeClass: game.timeClass } : {}),
        ...(userRating !== undefined ? { userRating } : {}),
        ...(game.eco ? { eco: game.eco } : {}),
        ...(game.opening ? { opening: game.opening } : {})
      });
      if (existingById.get(game.id)?.pgnSignature === sig) {
        continue;
      }
      const { record } = this.parseGameToStoredOpeningMoves(game, nowIso);
      toUpsert.push(record);
    }
    if (toUpsert.length > 0) {
      this.store.upsertOpeningGameMoves(toUpsert);
    }
  }

  private repertoireFilterCacheKey(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions
  ): string {
    const timeClasses = filter?.timeClasses?.map((t) => t.trim().toLowerCase()).sort().join(",") ?? "";
    const filterKey = `${filter?.platform ?? ""}|${filter?.username?.trim().toLowerCase() ?? ""}|${filter?.timeClass?.trim().toLowerCase() ?? ""}|${timeClasses}|${filter?.excludeBotGames ?? true}|${filter?.limit ?? 5000}`;
    const optKey = options ? JSON.stringify(options) : "";
    const gameCount = this.store.countImportedGames();
    return `${this.repertoireGamesRevision}|${gameCount}|${filterKey}|${optKey}`;
  }

  private persistentRepertoireCacheKey(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions,
    minEvalDepth = 13
  ): string {
    const timeClasses = filter?.timeClasses?.map((t) => t.trim().toLowerCase()).sort().join(",") ?? "";
    const filterKey = `${filter?.platform ?? ""}|${filter?.username?.trim().toLowerCase() ?? ""}|${filter?.timeClass?.trim().toLowerCase() ?? ""}|${timeClasses}|${filter?.excludeBotGames ?? true}|${filter?.limit ?? 5000}`;
    const optKey = options ? JSON.stringify(options) : "";
    return `${filterKey}|${optKey}|${minEvalDepth}`;
  }

  private ramRepertoireCacheKey(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions,
    minEvalDepth = 13
  ): string {
    return `${this.repertoireGamesRevision}|${this.repertoireEvalsRevision}|${this.persistentRepertoireCacheKey(filter, options, minEvalDepth)}`;
  }

  private setRepertoireSnapshotCaches(
    snapKey: string,
    ramKey: string,
    snapshot: OpeningRepertoireSnapshot
  ): void {
    if (this.repertoireSnapshotCache.size >= 6) {
      this.repertoireSnapshotCache.clear();
    }
    this.repertoireSnapshotCache.set(snapKey, snapshot);
    if (this.repertoireRamSnapshotCache.size >= 6) {
      this.repertoireRamSnapshotCache.clear();
    }
    this.repertoireRamSnapshotCache.set(ramKey, snapshot);
  }

  private loadPersistentRepertoireSnapshot(
    filter: OpeningRepertoireCohortFilter | undefined,
    options: RepertoireAnalysisOptions | undefined,
    minEvalDepth: number,
    snapKey: string
  ): OpeningRepertoireSnapshot | null {
    const persistKey = this.persistentRepertoireCacheKey(filter, options, minEvalDepth);
    const cached = this.store.getOpeningRepertoireCache(persistKey);
    if (!cached) {
      return null;
    }
    const fingerprint = this.store.getOpeningRepertoireFingerprint();
    if (cached.fingerprint !== fingerprint) {
      return null;
    }
    try {
      const payload = JSON.parse(cached.snapshotJson) as {
        whiteAnalysis: OpeningRepertoireAnalysisResult["white"];
        blackAnalysis: OpeningRepertoireAnalysisResult["black"];
        totalGames: number;
        referenceTimestampMs: number;
        whiteTree: unknown;
        blackTree: unknown;
        treesLoaded?: boolean;
        cachedEvalCount: number;
        evalCoverage: OpeningRepertoireSnapshot["evalCoverage"];
        estimatedUserRating: number;
        totalMatchingGames: number;
        analyzedGames: number;
        truncatedGamesCount: number;
      };
      if (!payload || !payload.whiteAnalysis || !payload.blackAnalysis || !payload.whiteTree || !payload.blackTree) {
        return null;
      }
      const whiteTree = hydrateOpeningTreeFromCache(payload.whiteTree);
      const blackTree = hydrateOpeningTreeFromCache(payload.blackTree);
      const trees = { white: whiteTree, black: blackTree };
      const analysis: OpeningRepertoireAnalysisResult = {
        white: payload.whiteAnalysis,
        black: payload.blackAnalysis,
        trees,
        totalGames: payload.totalGames,
        referenceTimestampMs: payload.referenceTimestampMs
      };
      const snapshot: OpeningRepertoireSnapshot = {
        analysis,
        trees,
        treesLoaded: payload.treesLoaded === true,
        cachedEvalCount: payload.cachedEvalCount,
        evalCoverage: payload.evalCoverage,
        estimatedUserRating: payload.estimatedUserRating,
        totalMatchingGames: payload.totalMatchingGames,
        analyzedGames: payload.analyzedGames,
        truncatedGamesCount: payload.truncatedGamesCount
      };
      const ramKey = this.ramRepertoireCacheKey(filter, options, minEvalDepth);
      this.setRepertoireSnapshotCaches(snapKey, ramKey, snapshot);
      return snapshot;
    } catch {
      return null;
    }
  }

  private savePersistentRepertoireSnapshot(
    filter: OpeningRepertoireCohortFilter | undefined,
    options: RepertoireAnalysisOptions | undefined,
    minEvalDepth: number,
    snapshot: OpeningRepertoireSnapshot
  ): void {
    try {
      const persistKey = this.persistentRepertoireCacheKey(filter, options, minEvalDepth);
      const fingerprint = this.store.getOpeningRepertoireFingerprint();
      const snapshotJson = JSON.stringify({
        whiteAnalysis: snapshot.analysis.white,
        blackAnalysis: snapshot.analysis.black,
        totalGames: snapshot.analysis.totalGames,
        referenceTimestampMs: snapshot.analysis.referenceTimestampMs,
        whiteTree: stripOpeningTreeSummaryForCache(snapshot.trees.white),
        blackTree: stripOpeningTreeSummaryForCache(snapshot.trees.black),
        treesLoaded: false,
        cachedEvalCount: snapshot.cachedEvalCount,
        evalCoverage: snapshot.evalCoverage,
        estimatedUserRating: snapshot.estimatedUserRating,
        totalMatchingGames: snapshot.totalMatchingGames,
        analyzedGames: snapshot.analyzedGames,
        truncatedGamesCount: snapshot.truncatedGamesCount
      });
      this.store.upsertOpeningRepertoireCache({
        cacheKey: persistKey,
        fingerprint,
        snapshotJson,
        updatedAt: new Date().toISOString()
      });
    } catch {
      // Never block Openings display if cache serialization/storage fails
    }
  }

  private collectMatchingImportedGames(
    filter?: OpeningRepertoireCohortFilter,
    omitPgn = true
  ): {
    capped: StoredImportedGame[];
    totalMatchingGames: number;
    truncatedGamesCount: number;
  } {
    const limit = filter?.limit ?? 5000;
    const excludeBotGames = filter?.excludeBotGames ?? true;
    const wantedTimeClasses =
      filter?.timeClasses && filter.timeClasses.length > 0
        ? new Set(filter.timeClasses.map((t) => t.trim().toLowerCase()))
        : filter?.timeClass
          ? new Set([filter.timeClass.trim().toLowerCase()])
          : null;
    const wantedUsername = filter?.username?.trim().toLowerCase();

    // Paginate through all matching platform/timeClass rows so bot-heavy or multi-account
    // libraries NEVER hide eligible games behind an arbitrary prefilter cap.
    const PAGE_SIZE = 2000;
    const singleTimeClass =
      wantedTimeClasses && wantedTimeClasses.size === 1 ? [...wantedTimeClasses][0]! : undefined;
    const matching: StoredImportedGame[] = [];
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const page = this.store.listImportedGames({
        ...(filter?.platform !== undefined ? { platform: filter.platform } : {}),
        ...(singleTimeClass !== undefined ? { timeClass: singleTimeClass } : {}),
        ...(omitPgn ? { omitPgn: true } : {}),
        limit: PAGE_SIZE,
        offset
      });
      for (const game of page) {
        if (excludeBotGames && (game.platform === "maia" || game.white.isAi || game.black.isAi)) {
          continue;
        }
        if (wantedUsername && game.username.trim().toLowerCase() !== wantedUsername) {
          continue;
        }
        if (wantedTimeClasses) {
          const tc = (game.timeClass ?? "").trim().toLowerCase();
          if (!wantedTimeClasses.has(tc)) continue;
        }
        matching.push(game);
      }
      if (page.length < PAGE_SIZE) {
        break;
      }
    }

    const totalMatchingGames = matching.length;
    const capped = matching.slice(0, limit);
    const truncatedGamesCount = Math.max(0, totalMatchingGames - capped.length);
    return { capped, totalMatchingGames, truncatedGamesCount };
  }

  private finishRepertoireSnapshotFromTrees(
    treeEntry: {
      whiteTree: OpeningRepertoireTree;
      blackTree: OpeningRepertoireTree;
      totalGames: number;
      referenceTimestampMs: number;
      totalMatchingGames: number;
      truncatedGamesCount: number;
      estimatedUserRating: number;
    },
    options: RepertoireAnalysisOptions | undefined,
    minEvalDepth: number
  ): OpeningRepertoireSnapshot {
    const targetBand = Math.max(
      800,
      Math.min(2000, Math.round(treeEntry.estimatedUserRating / 100) * 100)
    );
    const cachedByFen = this.getOpeningNodeEvalsMap();
    const evalByFen = new Map<string, RepertoireNodeEvalInput>();
    const maiaByFen = new Map<string, RepertoireNodeMaiaInput>();
    for (const record of cachedByFen.values()) {
      evalByFen.set(record.fenKey, toRepertoireNodeEvalInput(record));
      const maia = toRepertoireNodeMaiaInput(record);
      if (
        maia &&
        record.maiaRatingBand !== undefined &&
        Math.abs(record.maiaRatingBand - targetBand) <= 100
      ) {
        maiaByFen.set(record.fenKey, maia);
      }
    }

    const resolvedOptions: RepertoireAnalysisOptions = {
      ...(options ?? {}),
      referenceTimestampMs: options?.referenceTimestampMs ?? treeEntry.referenceTimestampMs
    };

    const white = analyzeColorRepertoire(treeEntry.whiteTree, evalByFen, maiaByFen, resolvedOptions);
    const black = analyzeColorRepertoire(treeEntry.blackTree, evalByFen, maiaByFen, resolvedOptions);
    return this.assembleRepertoireSnapshot(
      treeEntry,
      white,
      black,
      cachedByFen,
      cachedByFen.size,
      targetBand,
      minEvalDepth,
      resolvedOptions.referenceTimestampMs ?? 0
    );
  }

  private assembleRepertoireSnapshot(
    treeEntry: {
      whiteTree: OpeningRepertoireTree;
      blackTree: OpeningRepertoireTree;
      totalGames: number;
      referenceTimestampMs: number;
      totalMatchingGames: number;
      truncatedGamesCount: number;
      estimatedUserRating: number;
    },
    white: OpeningRepertoireAnalysisResult["white"],
    black: OpeningRepertoireAnalysisResult["black"],
    cachedByFen: ReadonlyMap<string, StoredOpeningNodeEval>,
    cachedEvalCount: number,
    targetBand: number,
    minEvalDepth: number,
    referenceTimestampMs: number
  ): OpeningRepertoireSnapshot {
    const analysis: OpeningRepertoireAnalysisResult = {
      white,
      black,
      trees: {
        white: treeEntry.whiteTree,
        black: treeEntry.blackTree
      },
      totalGames: treeEntry.totalGames,
      referenceTimestampMs
    };

    const computeCoverage = (
      tree: OpeningRepertoireTree,
      targets: readonly RepertoireEvalTarget[],
      totalCandidates: number
    ): OpeningColorEvalCoverage => {
      const pendingTargets: RepertoireEvalTarget[] = [];
      const missingMaiaTargets: RepertoireEvalTarget[] = [];
      let covered = 0;
      for (const target of targets) {
        const cached = cachedByFen.get(target.fenKey);
        if (!cached || cached.depth < minEvalDepth) {
          pendingTargets.push(target);
        } else {
          covered += 1;
          if (
            !target.isUserTurn &&
            (!cached.maiaMoveProbabilities ||
              Object.keys(cached.maiaMoveProbabilities).length === 0 ||
              cached.maiaRatingBand !== targetBand)
          ) {
            missingMaiaTargets.push(target);
          }
        }
      }
      // Count coverage across ALL candidate nodes in the tree so Deep Scan knows exact progress.
      const seenCandidateKeys = new Set<string>();
      for (const node of Object.values(tree.nodes)) {
        if (!node.isUserTurn || node.visits < 2 || node.minPly < 1 || node.minPly > 24) continue;
        seenCandidateKeys.add(node.fenKey);
        for (const edge of node.moves) {
          if (edge.count >= 2) {
            seenCandidateKeys.add(edge.toFenKey);
          }
        }
      }
      let coveredAllCandidates = 0;
      for (const key of seenCandidateKeys) {
        const cached = cachedByFen.get(key);
        if (cached && cached.depth >= minEvalDepth) {
          coveredAllCandidates += 1;
        }
      }
      return {
        covered,
        total: targets.length,
        totalCandidates,
        coveredAllCandidates,
        pendingTargets,
        missingMaiaTargets
      };
    };

    return {
      analysis,
      trees: analysis.trees,
      treesLoaded: true,
      cachedEvalCount,
      evalCoverage: {
        white: computeCoverage(
          treeEntry.whiteTree,
          analysis.white.evalTargets,
          analysis.white.totalEvalCandidates
        ),
        black: computeCoverage(
          treeEntry.blackTree,
          analysis.black.evalTargets,
          analysis.black.totalEvalCandidates
        )
      },
      estimatedUserRating: treeEntry.estimatedUserRating,
      totalMatchingGames: treeEntry.totalMatchingGames,
      analyzedGames: treeEntry.totalGames,
      truncatedGamesCount: treeEntry.truncatedGamesCount
    };
  }

  /** Pure O(1) RAM-only lookup with ZERO SQLite calls — safe inside React render / useMemo. */
  peekInMemoryOpeningRepertoireSnapshot(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions,
    minEvalDepth = 13
  ): OpeningRepertoireSnapshot | null {
    const ramKey = this.ramRepertoireCacheKey(filter, options, minEvalDepth);
    return this.repertoireRamSnapshotCache.get(ramKey) ?? null;
  }

  /** Fast cache peek; hits in-memory or compact (~190 KB) persistent Openings Hub SQLite summary. */
  peekCachedOpeningRepertoireSnapshot(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions,
    minEvalDepth = 13
  ): OpeningRepertoireSnapshot | null {
    const treeKey = this.repertoireFilterCacheKey(filter, options);
    const snapKey = `${treeKey}|${this.repertoireEvalsRevision}|${minEvalDepth}`;
    const mem = this.repertoireSnapshotCache.get(snapKey);
    if (mem) {
      return mem;
    }
    return this.loadPersistentRepertoireSnapshot(filter, options, minEvalDepth, snapKey);
  }

  getOpeningRepertoireSnapshot(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions,
    minEvalDepth = 13
  ): OpeningRepertoireSnapshot {
    const treeKey = this.repertoireFilterCacheKey(filter, options);
    const snapKey = `${treeKey}|${this.repertoireEvalsRevision}|${minEvalDepth}`;
    const ramKey = this.ramRepertoireCacheKey(filter, options, minEvalDepth);
    const cachedSnap =
      this.repertoireSnapshotCache.get(snapKey) ??
      this.loadPersistentRepertoireSnapshot(filter, options, minEvalDepth, snapKey);
    if (cachedSnap && cachedSnap.treesLoaded !== false) {
      return cachedSnap;
    }

    let treeEntry = this.repertoireTreeCache.get(treeKey);
    if (!treeEntry) {
      const { capped, totalMatchingGames, truncatedGamesCount } =
        this.collectMatchingImportedGames(filter, true);
      const storedRows = this.store.listOpeningGameMoves(capped.map((g) => g.id));
      const storedById = new Map(storedRows.map((row) => [row.gameId, row]));
      const newlyParsed: StoredOpeningGameMoves[] = [];
      const nowIso = new Date().toISOString();
      const out: RepertoireGameInput[] = [];
      const recentRatings: number[] = [];
      let referenceTimestampMs = options?.referenceTimestampMs ?? 0;
      for (const game of capped) {
        const stored = storedById.get(game.id);
        let parsed: RepertoireGameInput | undefined;
        if (stored) {
          parsed = storedOpeningGameMovesToRepertoireInput(stored);
        } else {
          const fullGame = this.store.getImportedGame(game.id);
          if (fullGame) {
            const res = this.parseGameToStoredOpeningMoves(fullGame, nowIso);
            newlyParsed.push(res.record);
            parsed = res.parsed;
          }
        }
        if (parsed) {
          out.push(parsed);
          if (options?.referenceTimestampMs === undefined && parsed.playedAtMs > referenceTimestampMs) {
            referenceTimestampMs = parsed.playedAtMs;
          }
          if (parsed.userRating !== undefined && recentRatings.length < 40) {
            recentRatings.push(parsed.userRating);
          }
        }
      }
      if (newlyParsed.length > 0) {
        this.store.upsertOpeningGameMoves(newlyParsed);
      }
      let estimatedUserRating = 1400;
      if (recentRatings.length > 0) {
        const sorted = [...recentRatings].sort((a, b) => a - b);
        estimatedUserRating = sorted[Math.floor(sorted.length / 2)] ?? 1400;
      }
      const resolvedOptions: RepertoireAnalysisOptions = {
        ...(options ?? {}),
        referenceTimestampMs
      };
      const whiteTree = buildOpeningRepertoireTree(out, "w", resolvedOptions);
      const blackTree = buildOpeningRepertoireTree(out, "b", resolvedOptions);
      treeEntry = {
        whiteTree,
        blackTree,
        totalGames: out.length,
        referenceTimestampMs,
        totalMatchingGames,
        truncatedGamesCount,
        estimatedUserRating
      };
      if (this.repertoireTreeCache.size >= 6) {
        this.repertoireTreeCache.clear();
      }
      this.repertoireTreeCache.set(treeKey, treeEntry);
    }

    const snapshot = this.finishRepertoireSnapshotFromTrees(treeEntry, options, minEvalDepth);
    this.setRepertoireSnapshotCaches(snapKey, ramKey, snapshot);
    this.savePersistentRepertoireSnapshot(filter, options, minEvalDepth, snapshot);
    return snapshot;
  }

  /**
   * Persist an already-built in-memory opening repertoire snapshot to SQLite when
   * background analysis pauses or finishes (so mid-scan UI refreshes skip expensive
   * JSON serialization of both trees on the JS thread).
   */
  persistCachedOpeningRepertoireSnapshot(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions,
    minEvalDepth = 13
  ): boolean {
    const treeKey = this.repertoireFilterCacheKey(filter, options);
    const snapKey = `${treeKey}|${this.repertoireEvalsRevision}|${minEvalDepth}`;
    const memSnap = this.repertoireSnapshotCache.get(snapKey);
    if (!memSnap) {
      return false;
    }
    this.savePersistentRepertoireSnapshot(filter, options, minEvalDepth, memSnap);
    return true;
  }

  /**
   * Non-blocking chunked opening repertoire snapshot builder for mobile UI (Hermes).
   * Yields to the JS event loop before reading SQLite and between parse/tree/classification
   * stages so opening the Openings tab or opening a node commits the UI state immediately.
   */
  async getOpeningRepertoireSnapshotAsync(
    filter?: OpeningRepertoireCohortFilter,
    options?: RepertoireAnalysisOptions,
    minEvalDepth = 13,
    signal?: AbortSignal,
    onProgress?: (progress: OpeningRepertoireBuildProgress) => void,
    persistSnapshot = true,
    extraOptions?: { requireFullTrees?: boolean }
  ): Promise<OpeningRepertoireSnapshot> {
    const requireFullTrees = extraOptions?.requireFullTrees === true;
    const yieldFrame = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
    const startEvalsRevision = this.repertoireEvalsRevision;
    const ramKey = this.ramRepertoireCacheKey(filter, options, minEvalDepth);
    const ramHit = this.repertoireRamSnapshotCache.get(ramKey);
    if (ramHit && (!requireFullTrees || ramHit.treesLoaded !== false)) {
      return ramHit;
    }

    // Yield one frame BEFORE touching SQLite so the UI tab highlight & spinner paint first!
    await yieldFrame();
    if (signal?.aborted) {
      throw new Error("aborted");
    }

    const treeKey = this.repertoireFilterCacheKey(filter, options);
    const snapKey = `${treeKey}|${startEvalsRevision}|${minEvalDepth}`;
    const cachedSnap =
      this.repertoireSnapshotCache.get(snapKey) ??
      this.loadPersistentRepertoireSnapshot(filter, options, minEvalDepth, snapKey);
    if (cachedSnap && (!requireFullTrees || cachedSnap.treesLoaded !== false)) {
      return cachedSnap;
    }

    let treeEntry = this.repertoireTreeCache.get(treeKey);
    if (!treeEntry) {
      const { capped, totalMatchingGames, truncatedGamesCount } =
        this.collectMatchingImportedGames(filter, true);
      const total = capped.length;
      const storedRows = this.store.listOpeningGameMoves(capped.map((g) => g.id));
      const storedById = new Map(storedRows.map((row) => [row.gameId, row]));
      const needsParseCount = capped.reduce(
        (count, game) => count + (storedById.has(game.id) ? 0 : 1),
        0
      );
      if (needsParseCount > 0) {
        onProgress?.({ completed: 0, total, stage: "parsing" });
      } else {
        onProgress?.({ completed: total, total, stage: "building" });
      }
      const out: RepertoireGameInput[] = [];
      const recentRatings: number[] = [];
      let referenceTimestampMs = options?.referenceTimestampMs ?? 0;
      const CHUNK_SIZE = 50;
      const pendingPersist: StoredOpeningGameMoves[] = [];
      const nowIso = new Date().toISOString();
      let parsedInSlice = 0;
      for (let i = 0; i < total; i += 1) {
        if (signal?.aborted) {
          if (pendingPersist.length > 0) {
            this.store.upsertOpeningGameMoves(pendingPersist);
          }
          throw new Error("aborted");
        }
        const game = capped[i]!;
        const stored = storedById.get(game.id);
        let parsed: RepertoireGameInput | undefined;
        if (stored) {
          parsed = storedOpeningGameMovesToRepertoireInput(stored);
        } else {
          const fullGame = this.store.getImportedGame(game.id);
          if (fullGame) {
            const res = this.parseGameToStoredOpeningMoves(fullGame, nowIso);
            pendingPersist.push(res.record);
            parsed = res.parsed;
            parsedInSlice += 1;
          }
        }
        if (parsed) {
          out.push(parsed);
          if (options?.referenceTimestampMs === undefined && parsed.playedAtMs > referenceTimestampMs) {
            referenceTimestampMs = parsed.playedAtMs;
          }
          if (parsed.userRating !== undefined && recentRatings.length < 40) {
            recentRatings.push(parsed.userRating);
          }
        }
        if (parsedInSlice >= CHUNK_SIZE && i + 1 < total) {
          if (pendingPersist.length > 0) {
            this.store.upsertOpeningGameMoves(pendingPersist);
            pendingPersist.length = 0;
          }
          parsedInSlice = 0;
          onProgress?.({ completed: i + 1, total, stage: "parsing" });
          await yieldFrame();
        }
      }
      if (pendingPersist.length > 0) {
        this.store.upsertOpeningGameMoves(pendingPersist);
        pendingPersist.length = 0;
      }
      if (signal?.aborted) {
        throw new Error("aborted");
      }
      onProgress?.({ completed: total, total, stage: "building" });
      let estimatedUserRating = 1400;
      if (recentRatings.length > 0) {
        const sorted = [...recentRatings].sort((a, b) => a - b);
        estimatedUserRating = sorted[Math.floor(sorted.length / 2)] ?? 1400;
      }
      const resolvedOptions: RepertoireAnalysisOptions = {
        ...(options ?? {}),
        referenceTimestampMs
      };
      await yieldFrame();
      if (signal?.aborted) throw new Error("aborted");
      const whiteTree = buildOpeningRepertoireTree(out, "w", resolvedOptions);
      await yieldFrame();
      if (signal?.aborted) throw new Error("aborted");
      const blackTree = buildOpeningRepertoireTree(out, "b", resolvedOptions);
      treeEntry = {
        whiteTree,
        blackTree,
        totalGames: out.length,
        referenceTimestampMs,
        totalMatchingGames,
        truncatedGamesCount,
        estimatedUserRating
      };
      if (this.repertoireTreeCache.size >= 6) {
        this.repertoireTreeCache.clear();
      }
      this.repertoireTreeCache.set(treeKey, treeEntry);
    }

    if (cachedSnap && cachedSnap.treesLoaded === false) {
      const upgradedTrees = {
        white: treeEntry.whiteTree,
        black: treeEntry.blackTree
      };
      const upgraded: OpeningRepertoireSnapshot = {
        ...cachedSnap,
        trees: upgradedTrees,
        treesLoaded: true,
        analysis: {
          ...cachedSnap.analysis,
          trees: upgradedTrees
        }
      };
      if (this.repertoireEvalsRevision === startEvalsRevision) {
        this.setRepertoireSnapshotCaches(snapKey, ramKey, upgraded);
      }
      return upgraded;
    }

    await yieldFrame();
    if (signal?.aborted) throw new Error("aborted");
    const targetBand = Math.max(
      800,
      Math.min(2000, Math.round(treeEntry.estimatedUserRating / 100) * 100)
    );
    const cachedByFen = this.getOpeningNodeEvalsMap();
    const evalByFen = new Map<string, RepertoireNodeEvalInput>();
    const maiaByFen = new Map<string, RepertoireNodeMaiaInput>();
    for (const record of cachedByFen.values()) {
      evalByFen.set(record.fenKey, toRepertoireNodeEvalInput(record));
      const maia = toRepertoireNodeMaiaInput(record);
      if (
        maia &&
        record.maiaRatingBand !== undefined &&
        Math.abs(record.maiaRatingBand - targetBand) <= 100
      ) {
        maiaByFen.set(record.fenKey, maia);
      }
    }
    const resolvedOptions: RepertoireAnalysisOptions = {
      ...(options ?? {}),
      referenceTimestampMs: options?.referenceTimestampMs ?? treeEntry.referenceTimestampMs
    };
    const white = analyzeColorRepertoire(treeEntry.whiteTree, evalByFen, maiaByFen, resolvedOptions);
    await yieldFrame();
    if (signal?.aborted) throw new Error("aborted");
    const black = analyzeColorRepertoire(treeEntry.blackTree, evalByFen, maiaByFen, resolvedOptions);
    const snapshot = this.assembleRepertoireSnapshot(
      treeEntry,
      white,
      black,
      cachedByFen,
      cachedByFen.size,
      targetBand,
      minEvalDepth,
      resolvedOptions.referenceTimestampMs ?? 0
    );
    if (this.repertoireEvalsRevision === startEvalsRevision) {
      this.setRepertoireSnapshotCaches(snapKey, ramKey, snapshot);
      if (persistSnapshot) {
        this.savePersistentRepertoireSnapshot(filter, options, minEvalDepth, snapshot);
      }
    }
    return snapshot;
  }

  getProgressV2Diagnostics(): ProgressV2Diagnostics {
    const state = this.progressV2.readState();
    const outbox = this.progressV2.getOutboxStats();
    return {
      phase: state.phase,
      zoneInitialized: state.zoneInitialized,
      ...(state.serverChangeTokenFingerprint === undefined
        ? {}
        : { serverChangeTokenFingerprint: state.serverChangeTokenFingerprint }),
      pendingOutboxCount: outbox.pendingCount,
      ...(outbox.oldestEnqueuedAt === undefined
        ? {}
        : { oldestPendingOutboxAt: outbox.oldestEnqueuedAt }),
      ...(state.lastPullAt === undefined ? {} : { lastPullAt: state.lastPullAt }),
      ...(state.lastPushAt === undefined ? {} : { lastPushAt: state.lastPushAt }),
      ...(state.lastV1ChangeTag === undefined ? {} : { lastV1ChangeTag: state.lastV1ChangeTag }),
      ...(state.pendingV1ChangeTag === undefined ? {} : { pendingV1ChangeTag: state.pendingV1ChangeTag }),
      ...(state.lastV1ImportAt === undefined ? {} : { lastV1ImportAt: state.lastV1ImportAt }),
      ...(state.lastV1CheckAt === undefined ? {} : { lastV1CheckAt: state.lastV1CheckAt }),
      ...(state.lastV1CheckStatus === undefined ? {} : { lastV1CheckStatus: state.lastV1CheckStatus })
    };
  }

  applyProgressV2RemoteBatch(
    data: LocalDataImport,
    tombstones: readonly ProgressV2Tombstone[],
    patch: ProgressV2StatePatch,
    restage: readonly ProgressV2RecordIdentity[] = []
  ): LocalDataImportResult {
    const result = this.progressV2.applyRemoteBatch(patch, () => {
      const imported = this.importLocalData(data);
      this.progressV2.applyTombstones(tombstones);
      this.progressV2.stageOutbox(
        restage,
        patch.lastPullAt ?? new Date().toISOString()
      );
      return imported;
    });
    if (tombstones.length > 0) {
      this.tacticalProfile?.markCanonicalImportChanged();
    }
    return result;
  }

  startSprint(command: StartSprintCommand, now = new Date().toISOString()): SprintState {
    if (this.activeSprint && (this.activeSprint.status === "active" || this.activeSprint.status === "paused")) {
      throw new ActiveSprintConflictError();
    }
    const practiceRun = command.practiceRunId === undefined
      ? undefined
      : this.requirePracticeRun(command.practiceRunId, false);
    const config = this.resolveSprintConfig(command, practiceRun);
    const rating = this.store.getRating(config.ratingKey);
    const puzzles = this.store.selectPuzzles(this.puzzleFilterForCommand(command, config, rating.rating));
    if (puzzles.length === 0) {
      throw new Error("No eligible puzzles are available for this sprint");
    }

    const coreSprint = startSprint({
      config,
      puzzles,
      ratingBefore: rating.rating,
      ratingBeforeRecord: rating,
      now
    });
    const sprint: SprintState = practiceRun
      ? {
          ...coreSprint,
          run: { id: practiceRun.id, kind: practiceRun.kind, name: practiceRun.name }
        }
      : coreSprint;
    this.activeSprint = sprint;
    this.store.transaction(() => {
      if (command.persistCustomConfig) {
        const previousConfig = this.store.listCustomSprintConfigs().find((record) => record.id === customSprintConfigId(config));
        this.store.saveCustomSprintConfig(buildCustomSprintConfigRecord({
          config,
          lastStartedAt: now,
          ...(previousConfig ? { previous: previousConfig } : {})
        }));
      }
      this.advanceReplyCueForStartedSprint(config);
      this.store.createSprintSession(sprint);
    });
    return sprint;
  }

  submitMove(move: string, now = new Date().toISOString()): {
    state: SprintState;
    feedback?: unknown;
    attempt?: AttemptEvent;
  } {
    if (!this.activeSprint) {
      throw new Error("No active sprint");
    }
    const previousSprint = this.prepareSurvivalBufferForMove(this.activeSprint, now);
    const coreResult = submitSprintMove(previousSprint, move, now);
    const state = previousSprint.config.survival
      ? isOpenSprint(coreResult.state) && coreResult.attempt
        ? compactSurvivalPuzzleBuffer(coreResult.state, now, true)
        : touchSurvivalState(coreResult.state, now, coreResult.attempt !== undefined)
      : coreResult.state;
    const result = { ...coreResult, state };
    let attemptToReturn = result.attempt;

    if (result.attempt) {
      const attempt =
        result.state.ratingAfter === undefined
          ? result.attempt
          : { ...result.attempt, ratingAfter: result.state.ratingAfter };
      attemptToReturn = attempt;
    }

    const survivalBest = this.newSurvivalBestFor(state, now);
    this.store.transaction(() => {
      if (attemptToReturn) {
        this.recordSprintAttempt(attemptToReturn);
      }

      if (!isOpenSprint(result.state)) {
        this.persistCompletedSprint(result.state);
      } else if (attemptToReturn || result.state.config.survival) {
        this.store.updateSprintSession(result.state);
      }
      if (survivalBest) {
        this.store.saveSurvivalBest(survivalBest);
      }
    });

    if (isOpenSprint(result.state)) {
      this.activeSprint = result.state;
    } else {
      this.activeSprint = undefined;
      this.markTacticalProfileForCompletedSprint(result.state);
    }

    const response: {
      state: SprintState;
      feedback?: unknown;
      attempt?: AttemptEvent;
    } = {
      state: result.state
    };
    if (result.feedback !== undefined) {
      response.feedback = result.feedback;
    }
    if (attemptToReturn !== undefined) {
      response.attempt = attemptToReturn;
    }
    return response;
  }

  beginArrowDuelReply(now = new Date().toISOString()): SprintState {
    if (!this.activeSprint) {
      throw new Error("No active sprint");
    }
    const coreNext = beginArrowDuelReplyCore(this.activeSprint, now);
    const next = coreNext.config.survival
      ? touchSurvivalState(coreNext, now)
      : coreNext;
    this.activeSprint = next;
    this.store.updateSprintSession(next);
    return next;
  }

  advanceSprintTime(now = new Date().toISOString()): {
    state: SprintState;
    attempt?: AttemptEvent;
  } {
    if (!this.activeSprint) {
      throw new Error("No active sprint");
    }
    const result = advanceSprintTimeCore(this.activeSprint, now);
    this.store.transaction(() => {
      if (result.attempt) {
        this.recordSprintAttempt(result.attempt);
      }
      if (isOpenSprint(result.state)) {
        if (result.attempt) {
          this.store.updateSprintSession(result.state);
        }
      } else {
        this.persistCompletedSprint(result.state);
      }
    });
    this.activeSprint = isOpenSprint(result.state) ? result.state : undefined;
    if (!isOpenSprint(result.state)) {
      this.markTacticalProfileForCompletedSprint(result.state);
    }
    return {
      state: result.state,
      ...(result.attempt === undefined ? {} : { attempt: result.attempt })
    };
  }

  abandonSprint(now = new Date().toISOString()): SprintCommandResult {
    if (!this.activeSprint) {
      throw new Error("No active sprint");
    }
    if (this.activeSprint.config.survival) {
      throw new Error("Survival can only end after three mistakes or a pool clear");
    }
    const opponentReplyClocksPaused =
      this.activeSprint.currentPuzzle?.kind === "arrow_duel" &&
      this.activeSprint.currentPuzzle.phase !== "choice";
    if (
      this.activeSprint.status === "active" &&
      !opponentReplyClocksPaused &&
      sprintHasRunDeadline(this.activeSprint.config) &&
      new Date(now).getTime() >= new Date(this.activeSprint.deadlineAt).getTime()
    ) {
      return this.advanceSprintTime(now);
    }
    const completed = abandonSprintCore(this.activeSprint, now);
    this.store.transaction(() => {
      this.persistCompletedSprint(completed);
    });
    this.activeSprint = undefined;
    this.markTacticalProfileForCompletedSprint(completed);
    return { state: completed };
  }

  pauseSprint(now = new Date().toISOString()): SprintCommandResult {
    if (!this.activeSprint) {
      throw new Error("No active sprint");
    }
    const coreResult = pauseSprintCore(this.activeSprint, now);
    const result = coreResult.state.config.survival
      ? { ...coreResult, state: touchSurvivalState(coreResult.state, now, coreResult.attempt !== undefined) }
      : coreResult;
    this.store.transaction(() => {
      if (result.attempt) {
        this.recordSprintAttempt(result.attempt);
      }
      if (isOpenSprint(result.state)) {
        this.store.updateSprintSession(result.state);
      } else {
        this.persistCompletedSprint(result.state);
      }
    });
    this.activeSprint = isOpenSprint(result.state) ? result.state : undefined;
    if (!isOpenSprint(result.state)) {
      this.markTacticalProfileForCompletedSprint(result.state);
    }
    return result;
  }

  resumeSprint(now = new Date().toISOString()): SprintState {
    if (!this.activeSprint) {
      throw new Error("No active sprint");
    }
    const coreResumed = resumeSprintCore(this.activeSprint, now);
    const resumed = coreResumed.config.survival
      ? touchSurvivalState(coreResumed, now)
      : coreResumed;
    this.activeSprint = resumed;
    this.store.updateSprintSession(resumed);
    return resumed;
  }

  getState(): unknown {
    return this.activeSprint ? serializeSprintView(this.activeSprint) : null;
  }

  getActiveSprint(): SprintState | undefined {
    return this.activeSprint;
  }

  startSurvival(
    command: StartSurvivalCommand,
    now = new Date().toISOString()
  ): SprintState {
    const level = survivalLevelForRating(command.level.minRating);
    if (
      level.minRating !== command.level.minRating ||
      level.maxRating !== command.level.maxRating
    ) {
      throw new Error(`Unsupported Survival level ${command.level.minRating}-${command.level.maxRating}`);
    }
    const existing = this.store.listResumableSurvivalSprints().find((state) => (
      state.config.survival !== undefined &&
      survivalRunKey({
        challengeType: state.config.survival.challengeType,
        level: {
          minRating: state.config.survival.minRating,
          maxRating: state.config.survival.maxRating
        },
        ruleVersion: state.config.survival.ruleVersion
      }) === survivalRunKey({ challengeType: command.challengeType, level })
    ));
    if (existing) {
      return this.resumeSurvival(existing.id, now);
    }
    if (this.activeSprint && isOpenSprint(this.activeSprint)) {
      throw new Error("Cannot start Survival while another Run is active");
    }
    const source = this.requireSurvivalRatingSource(
      command.challengeType,
      command.ratingSourceRunId
    );
    const eligibleCount = this.store.countSurvivalPuzzles({
      challengeType: command.challengeType,
      level
    });
    if (eligibleCount < 1) {
      throw new Error("No eligible puzzles are available for this Survival level");
    }
    const selectionSeed = command.selectionSeed ?? `${now}:${command.challengeType}:${level.minRating}`;
    const initialBatch = this.store.selectSurvivalPuzzleBatch({
      challengeType: command.challengeType,
      level,
      limit: Math.min(SURVIVAL_PUZZLE_BATCH_SIZE, eligibleCount),
      selectionSeed
    });
    if (initialBatch.puzzles.length < 1 || !initialBatch.cursor) {
      throw new Error("Survival puzzle selection returned an incomplete initial batch");
    }
    const bestBefore = this.getSurvivalBest(command.challengeType, level)?.score ?? null;
    const state = startSurvivalCore({
      challengeType: command.challengeType,
      level,
      ratingSourceRunId: source.run.id,
      ratingSource: source.rating,
      packVersion: this.options.survivalPackVersion,
      packHash: this.options.survivalPackHash,
      eligibleCount,
      selectionSeed,
      initialPuzzles: initialBatch.puzzles,
      selectionStartPuzzleId: initialBatch.cursor.startPuzzleId,
      selectionCursorPuzzleId: initialBatch.cursor.afterPuzzleId,
      selectionWrapped: initialBatch.cursor.wrapped,
      poolExhaustedAfterBuffer: initialBatch.puzzles.length === eligibleCount,
      opponentReplyEnabled: command.challengeType === "arrow_duel"
        ? this.store.getSettings().arrowDuel.opponentReplyEnabled
        : false,
      bestBefore,
      now
    });
    this.store.transaction(() => {
      this.store.createSprintSession(state);
      this.saveSurvivalRatingSourcePreference(command.challengeType, source.run.id);
    });
    this.activeSprint = state;
    return state;
  }

  resumeSurvival(id: string, now = new Date().toISOString()): SprintState {
    if (this.activeSprint && isOpenSprint(this.activeSprint) && this.activeSprint.id !== id) {
      throw new Error("Cannot resume Survival while another Run is active");
    }
    let stored = this.store.getResumableSurvivalSprint(id);
    if (!stored?.config.survival || !stored.survival) {
      throw new Error(`Survival Run ${id} is not resumable`);
    }
    if (stored.status === "active") {
      stored = pauseSprintCore(
        stored,
        stored.survival.lastTouchedAt
      ).state;
    }
    const resumed = beginSurvivalSitting(resumeSprintCore(stored, now), now);
    this.store.updateSprintSession(resumed);
    this.activeSprint = resumed;
    return resumed;
  }

  leavePausedSurvival(): SprintState {
    if (
      !this.activeSprint?.config.survival ||
      this.activeSprint.status !== "paused"
    ) {
      throw new Error("No paused Survival Run is active");
    }
    const paused = this.activeSprint;
    this.activeSprint = undefined;
    return paused;
  }

  listResumableSurvivalRuns(): SprintState[] {
    return this.store.listResumableSurvivalSprints();
  }

  listSurvivalBests(): SurvivalBestRecord[] {
    return this.store.listSurvivalBests();
  }

  getSurvivalBest(
    challengeType: SurvivalChallengeType,
    level: SurvivalLevel
  ): SurvivalBestRecord | undefined {
    const key = survivalRunKey({ challengeType, level });
    return this.store.listSurvivalBests().find((record) => (
      survivalRunKey({
        challengeType: record.challengeType,
        level: { minRating: record.minRating, maxRating: record.maxRating },
        ruleVersion: record.ruleVersion
      }) === key
    ));
  }

  listSurvivalSessions(): ExportedSprintSession[] {
    return this.store.listSurvivalSessions();
  }

  listSurvivalRatingSources(challengeType: SurvivalChallengeType): SurvivalRatingSource[] {
    return this.store.listPracticeRuns()
      .filter((run) => this.isCompatibleSurvivalRatingSource(run, challengeType))
      .filter((run) => !run.archived || isBuiltInPracticeRun(run.id))
      .map((run) => ({
        run: clonePracticeRun(run),
        rating: { ...this.store.getRating(run.ratingKey) },
        isOnHome: !run.archived
      }));
  }

  getSurvivalPreferences(): SurvivalPreferences {
    return this.store.getSurvivalPreferences();
  }

  selectedSurvivalRatingSourceId(challengeType: SurvivalChallengeType): string {
    const preferences = this.store.getSurvivalPreferences();
    return challengeType === "puzzle"
      ? preferences.puzzleRatingSourceRunId ?? "standard"
      : preferences.arrowDuelRatingSourceRunId ?? "arrow-duel";
  }

  saveSurvivalRatingSourcePreference(
    challengeType: SurvivalChallengeType,
    runId: string
  ): SurvivalPreferences {
    this.requireSurvivalRatingSource(challengeType, runId);
    const current = this.store.getSurvivalPreferences();
    const next: SurvivalPreferences = {
      ...current,
      ...(challengeType === "puzzle"
        ? { puzzleRatingSourceRunId: runId }
        : { arrowDuelRatingSourceRunId: runId })
    };
    this.store.saveSurvivalPreferences(next);
    return this.store.getSurvivalPreferences();
  }

  markSurvivalGuideSeen(): SurvivalPreferences {
    const current = this.store.getSurvivalPreferences();
    this.store.saveSurvivalPreferences({ ...current, guideSeen: true });
    return this.store.getSurvivalPreferences();
  }

  listHistory(filter: HistoryFilter = {}): AttemptHistoryRow[] {
    return this.store.listAttempts(filter);
  }

  getHistoryAttempt(attemptId: string): AttemptHistoryRow | undefined {
    return this.store.getAttempt(attemptId);
  }

  countHistory(filter: HistoryFilter = {}): number {
    return this.store.countAttempts(filter);
  }

  /**
   * Whether this database shows the user has practiced here before: an attempt,
   * a rated Run, or a first-use guide they already got past. The settings row
   * itself says nothing (it is created on every launch), and a user who never
   * completed a puzzle or dismissed a guide is indistinguishable from a new
   * install. What's New uses this to tell an update from a fresh install.
   */
  hasPracticeActivity(): boolean {
    if (this.countHistory() > 0 || this.listPlayedRatings().length > 0) {
      return true;
    }
    const guides = this.getSettings().sprintGuides;
    return guides.rulesSeen
      || guides.activeSessionSeen
      || guides.arrowDuelSeen
      || guides.focusedRunSeen === true;
  }

  getSprintResultSummary(
    state: Pick<SprintState, "id" | "correctCount" | "mistakeCount">
  ): SprintResultSummary {
    return buildSprintResultSummary(
      state,
      this.store.listAttempts({ sessionId: state.id })
    );
  }

  getPracticeProgressSummary(nowMs: number, ratingKey: string) {
    return this.store.getPracticeProgressSummary(nowMs, ratingKey);
  }

  listPracticeRatingActivity() {
    return this.store.listPracticeRatingActivity();
  }

  hasPlayedRatingKey(ratingKey: string): boolean {
    return this.store.hasPlayedRatingKey(ratingKey);
  }

  setAttemptUnclear(attemptId: string, unclear: boolean, updatedAt = new Date().toISOString()): AttemptHistoryRow {
    return this.store.setAttemptUnclear(attemptId, unclear, updatedAt);
  }

  listCompletedReviewsForDay(now = new Date().toISOString()): CompletedReviewItem[] {
    const reviewDay = reviewDayFor(now);
    const conservativeSince = new Date(new Date(now).getTime() - 36 * 60 * 60 * 1000).toISOString();
    return this.store
      .listAttempts({ source: "scheduled_review", since: conservativeSince })
      .filter((attempt) => reviewDayFor(attempt.completedAt) === reviewDay)
      .map((attempt) => {
        const puzzle = this.store.getPuzzle(attempt.puzzleId);
        return puzzle ? { attempt, puzzle } : undefined;
      })
      .filter((item): item is CompletedReviewItem => Boolean(item));
  }

  getReviewTodayPresentation(now = new Date().toISOString()): ReviewTodayPresentation {
    const dueItems = this.store.getDueReviewItems(now);
    const completedItems = this.listCompletedReviewsForDay(now);
    const reviews = this.store.listReviewQueue();
    const contexts = new Map<string, ReviewContext>();
    for (const item of dueItems) {
      contexts.set(reviewTodayContextKey(item.review), item.review);
    }
    for (const item of completedItems) {
      contexts.set(reviewTodayContextKey(item.attempt), item.attempt);
    }
    const attemptsById = new Map<string, AttemptHistoryRow>();
    for (const context of contexts.values()) {
      for (const attempt of this.store.listAttempts({
        puzzleId: context.puzzleId,
        mode: context.mode,
        ratingKey: context.ratingKey
      })) {
        attemptsById.set(attempt.id, attempt);
      }
    }
    return buildReviewTodayPresentation({
      now,
      dueItems,
      completedItems,
      reviews,
      attempts: [...attemptsById.values()]
    });
  }

  exportLocalData(): LocalDataExport {
    return this.store.exportLocalData();
  }

  importLocalData(data: LocalDataImport): LocalDataImportResult {
    const tacticalProfileImport =
      this.tacticalProfile?.beginCanonicalImport();
    const result = this.store.importLocalData(
      data,
      tacticalProfileImport?.observer
    );
    tacticalProfileImport?.finish();
    const repairedRatings = this.reconcilePersistedRatings();
    return {
      ...result,
      ratings: result.ratings + repairedRatings
    };
  }

  clearSyncedHistory(now = new Date().toISOString()): ClearSyncedHistoryResult {
    const result = this.store.transaction(() => this.store.clearSyncedHistory(now));
    this.tacticalProfile?.markCanonicalImportChanged();
    return result;
  }

  getTacticalProfileSnapshot(now = new Date().toISOString()): TacticalProfileSnapshot | undefined {
    return this.tacticalProfile?.getSnapshot(now);
  }

  getTacticalProfileProgress(now = new Date().toISOString()): TacticalProfileProgress | undefined {
    return this.tacticalProfile?.getProgress(now);
  }

  /**
   * The player's usual solve time on a Focused Run's themes, from ordinary
   * mixed Runs in the Tactical Profile. Undefined for other Runs or when the
   * Profile has too few such solves.
   */
  getFocusedRunUsualSolveSeconds(
    config: Pick<SprintConfig, "tacticalFocus">,
    now = new Date().toISOString()
  ): number | undefined {
    const focus = config.tacticalFocus;
    return focus === undefined
      ? undefined
      : this.tacticalProfile?.getUsualSolveSeconds(focus.taskFamily, focus.themes, now);
  }

  preflightFocusedRun(
    taskFamily: TacticalProfileTaskFamily,
    snapshot?: TacticalProfileSnapshot
  ): FocusedRunPreflightResult {
    return this.tacticalProfile?.preflightFocusedRun(taskFamily, snapshot) ??
      { status: "unavailable", reason: "policy_unavailable" };
  }

  prepareFocusedRun(
    taskFamily: TacticalProfileTaskFamily,
    now = new Date().toISOString(),
    randomSeed: string | number = now
  ): PrepareFocusedRunResult {
    const result = this.tacticalProfile?.prepareFocusedRun(taskFamily, now, randomSeed) ??
      { status: "unavailable" as const, reason: "policy_unavailable" as const };
    if (result.status !== "ready") {
      return result;
    }
    return {
      status: "ready",
      prepared: {
        ...result.prepared,
        config: this.effectiveSprintConfig(result.prepared.config)
      }
    };
  }

  prepareBlindspotFocusedRun(
    input: {
      theme: string;
      taskFamily?: TacticalProfileTaskFamily;
      preferRecognitionMix?: boolean;
    },
    now = new Date().toISOString(),
    randomSeed: string | number = now
  ): PrepareFocusedRunResult {
    const result = this.tacticalProfile?.prepareBlindspotFocusedRun(input, now, randomSeed) ??
      { status: "unavailable" as const, reason: "policy_unavailable" as const };
    if (result.status !== "ready") {
      return result;
    }
    return {
      status: "ready",
      prepared: {
        ...result.prepared,
        config: this.effectiveSprintConfig(result.prepared.config)
      }
    };
  }

  startBlindspotFocusedRun(
    input: {
      theme: string;
      taskFamily?: TacticalProfileTaskFamily;
      preferRecognitionMix?: boolean;
    },
    now = new Date().toISOString(),
    randomSeed: string | number = now
  ): SprintState {
    if (this.activeSprint && isOpenSprint(this.activeSprint)) {
      throw new ActiveSprintConflictError();
    }
    const result = this.prepareBlindspotFocusedRun(input, now, randomSeed);
    if (result.status !== "ready") {
      throw new FocusedRunUnavailableError(result.reason);
    }
    return this.startPreparedFocusedRun(result.prepared, now);
  }

  startFocusedRun(
    taskFamily: TacticalProfileTaskFamily,
    now = new Date().toISOString(),
    randomSeed: string | number = now
  ): SprintState {
    if (this.activeSprint && isOpenSprint(this.activeSprint)) {
      throw new ActiveSprintConflictError();
    }
    const result = this.prepareFocusedRun(taskFamily, now, randomSeed);
    if (result.status !== "ready") {
      throw new FocusedRunUnavailableError(result.reason);
    }
    return this.startPreparedFocusedRun(result.prepared, now);
  }

  startPreparedFocusedRun(
    prepared: PreparedFocusedRun,
    now = new Date().toISOString()
  ): SprintState {
    if (this.activeSprint && isOpenSprint(this.activeSprint)) {
      throw new ActiveSprintConflictError();
    }
    assertPreparedFocusedRun(prepared);
    const rating = this.store.getRating(prepared.config.ratingKey);
    const sprint = startSprint({
      config: prepared.config,
      puzzles: [...prepared.puzzles],
      ratingBefore: rating.rating,
      ratingBeforeRecord: rating,
      now
    });
    this.activeSprint = sprint;
    this.store.transaction(() => {
      this.store.seedPuzzles([...prepared.puzzles]);
      this.advanceReplyCueForStartedSprint(sprint.config);
      this.store.createSprintSession(sprint);
    });
    return sprint;
  }

  getDueReviews(now = new Date().toISOString()): ReviewQueueState[] {
    return this.store.getDueReviews(now);
  }

  listReviewQueue(): ReviewQueueState[] {
    return this.store.listReviewQueue();
  }

  pruneOrphanedReviewQueue(): number {
    return this.store.transaction(() => this.store.pruneOrphanedReviewQueue());
  }

  promoteNextFutureReviewsToDue(now = new Date().toISOString()): ReviewQueueDuePromotionResult {
    return this.store.transaction(() => this.store.promoteNextFutureReviewsToDue(now));
  }

  getDueReviewItems(now = new Date().toISOString()): ReviewQueueItem[] {
    return this.store.getDueReviewItems(now);
  }

  getSessionMistakeReview(sessionId: string): SessionMistakeReviewItem[] {
    return this.store.getSessionMistakeReview(sessionId);
  }

  getSessionReplay(sessionId: string): SessionReplayItem[] {
    const attempts = this.store.listAttempts({ sessionId });
    const puzzles = attempts
      .map((attempt) => this.store.getPuzzle(attempt.puzzleId))
      .filter((puzzle): puzzle is Puzzle => Boolean(puzzle));
    return buildSessionReplay({
      sessionId,
      attempts,
      puzzles,
      reviewQueue: this.store.listReviewQueue()
    });
  }

  getPuzzle(id: string): Puzzle | undefined {
    return this.store.getPuzzle(id);
  }

  getHistoryView(query: HistoryQuery): HistoryView {
    return this.store.getHistoryView(query);
  }

  enrollReview(
    context: ReviewContext,
    now = new Date().toISOString(),
    initiatingAttemptId?: string,
    timeZone?: string
  ): ReviewQueueState {
    return this.store.transaction(() => {
      const puzzle = this.store.getPuzzle(context.puzzleId);
      if (puzzle?.source === "user_game") {
        this.store.seedPuzzles([puzzle]);
      }
      return this.store.enrollReview(context, now, initiatingAttemptId, timeZone);
    });
  }

  recordGameReviewRetryOutcome(
    command: RecordGameReviewRetryOutcomeCommand
  ): GameReviewRetryOutcomeResult {
    const puzzle = this.store.getPuzzle(command.puzzleId);
    if (!puzzle) {
      throw new Error(`User game puzzle ${command.puzzleId} was not found`);
    }
    if (command.result !== "wrong") {
      return { enrolled: false };
    }
    const now = command.now ?? new Date().toISOString();
    const context: ReviewContext = {
      puzzleId: command.puzzleId,
      mode: command.mode,
      ratingKey: command.ratingKey
    };
    const review = this.store.transaction(() => {
      this.store.seedPuzzles([puzzle]);
      return this.store.enrollReview(context, now, undefined, command.timeZone);
    });
    return { enrolled: true, review };
  }

  startMyGamePuzzlesSession(
    command: StartMyGamePuzzlesSessionCommand = {},
    now = new Date().toISOString()
  ): SprintState {
    if (
      this.activeSprint &&
      (this.activeSprint.status === "active" || this.activeSprint.status === "paused")
    ) {
      throw new ActiveSprintConflictError();
    }
    const mode = command.mode ?? "standard";
    const ratingPolicy = command.ratingPolicy ?? "unrated";
    const maxMistakes = command.maxMistakes ?? 3;
    const normalizedThemes = normalizeThemeSelection(command.themes ?? []);
    const requestedLimit =
      command.limit ??
      (command.targetCorrect === undefined
        ? 10 + maxMistakes
        : Math.max(command.targetCorrect + maxMistakes, command.targetCorrect));
    const puzzles = this.store.selectPuzzles({
      mode,
      source: "user_game",
      limit: requestedLimit,
      ...(command.timeClass === undefined ? {} : { timeClass: command.timeClass }),
      ...(normalizedThemes.length === 0 ? {} : { themes: normalizedThemes }),
      ...(command.gameId === undefined ? {} : { gameId: command.gameId }),
      ...(command.puzzleSelectionSeed === undefined
        ? {}
        : { randomSeed: command.puzzleSelectionSeed })
    });
    if (puzzles.length === 0) {
      throw new Error("No eligible user game puzzles are available for this session");
    }

    const targetCorrect = Math.max(
      1,
      Math.min(command.targetCorrect ?? puzzles.length, puzzles.length)
    );
    const baseConfig = buildSprintConfig({
      mode,
      durationSeconds: command.durationSeconds ?? 5 * 60,
      perPuzzleSeconds: command.perPuzzleSeconds ?? defaultPerPuzzleSeconds(mode),
      targetCorrect,
      maxMistakes,
      ...(command.opponentReply === undefined ? {} : { opponentReply: command.opponentReply }),
      ...(normalizedThemes.length === 0 ? {} : { themes: normalizedThemes })
    });
    const ratingKey = `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:${mode}`;
    const config: SprintConfig = this.effectiveSprintConfig({
      ...baseConfig,
      ratingKey,
      ratingPolicy,
      ...(command.runClock === undefined ? {} : { runClock: command.runClock }),
      userGamePuzzles: {
        ...(command.timeClass === undefined ? {} : { timeClass: command.timeClass }),
        ...(command.gameId === undefined ? {} : { gameId: command.gameId })
      }
    });
    const rating =
      ratingPolicy === "unrated"
        ? createDefaultRating(ratingKey)
        : this.store.getRating(ratingKey);
    const sprint = startSprint({
      config,
      puzzles,
      ratingBefore: rating.rating,
      ratingBeforeRecord: rating,
      now
    });
    this.activeSprint = sprint;
    this.store.transaction(() => {
      this.store.seedPuzzles(puzzles);
      this.advanceReplyCueForStartedSprint(config);
      this.store.createSprintSession(sprint);
    });
    return sprint;
  }

  removeReview(context: ReviewContext, now = new Date().toISOString()): ReviewScheduleRemoval {
    return this.store.transaction(() => this.store.removeReview(context, now));
  }

  getReviewQueueState(context: ReviewContext): ReviewQueueState | undefined {
    return this.store.getReviewQueueState(context);
  }

  getRating(ratingKey: string): RatingRecord {
    return this.store.getRating(ratingKey);
  }

  listSprintSessions(): ExportedSprintSession[] {
    return this.store.listSprintSessions();
  }

  listRatings(): RatingRecord[] {
    return this.store.listRatings();
  }

  listPlayedRatings(): RatingRecord[] {
    return this.store.listPlayedRatings();
  }

  listCustomSprintConfigs() {
    return this.store.listCustomSprintConfigs();
  }

  listPracticeRuns(): PracticeRunRecord[] {
    return this.store.listPracticeRuns().map(clonePracticeRun);
  }

  effectiveOpponentReplyConfig(
    mode: SprintMode,
    savedConfig?: OpponentReplyConfig
  ): OpponentReplyConfig | undefined {
    return resolveEffectiveOpponentReplyConfig(
      mode,
      savedConfig,
      this.store.getSettings().arrowDuel.opponentReplyEnabled
    );
  }

  opponentReplyForReview(input: {
    mode: SprintMode;
    ratingKey: string;
    attempt?: Pick<AttemptEvent, "source" | "sessionId">;
  }): OpponentReplyConfig | undefined {
    if (input.mode !== "arrow_duel") {
      return undefined;
    }
    if (input.attempt?.source === "sprint") {
      const originalSession = this.store.getSprintSessions([input.attempt.sessionId])[0];
      if (originalSession?.config?.mode === "arrow_duel") {
        return this.effectiveOpponentReplyConfig(
          "arrow_duel",
          originalSession.config.opponentReply
        );
      }
    }
    const run = this.store.listPracticeRuns().find(
      (candidate) => candidate.ratingKey === input.ratingKey
    );
    return this.effectiveOpponentReplyConfig("arrow_duel", run?.opponentReply);
  }

  createPracticeRun(
    command: CreatePracticeRunCommand,
    now = new Date().toISOString()
  ): PracticeRunRecord {
    assertValidPracticeRunRating(command.initialRating);
    const existingRuns = this.store.listPracticeRuns();
    const activeCount = existingRuns.filter((run) => !run.archived).length;
    const run = createCustomPracticeRun({
      id: command.id ?? generatePracticeRunId(),
      name: command.name,
      mode: command.mode,
      durationSeconds: command.durationSeconds,
      perPuzzleSeconds: command.perPuzzleSeconds,
      ...(command.puzzleTiming === undefined ? {} : { puzzleTiming: command.puzzleTiming }),
      targetCorrect: command.targetCorrect ?? Math.floor(command.durationSeconds / command.perPuzzleSeconds),
      maxMistakes: command.maxMistakes ?? 3,
      ...(command.opponentReply === undefined
        ? {}
        : { opponentReply: command.opponentReply }),
      ...(command.themes === undefined ? {} : { themes: command.themes }),
      homeOrder: activeCount,
      updatedAt: now,
      existingRuns
    });
    if (!this.canCreatePracticeRun(command)) {
      throw new PracticeRunAvailabilityError();
    }
    this.store.transaction(() => {
      this.store.savePracticeRun(run);
      this.store.saveRating({
        ...createDefaultRating(run.ratingKey),
        rating: command.initialRating
      });
    });
    return clonePracticeRun(run);
  }

  reorderPracticeRun(runId: string, targetRunId: string, now = new Date().toISOString()): PracticeRunRecord[] {
    this.requirePracticeRun(runId, false);
    this.requirePracticeRun(targetRunId, false);
    return this.savePracticeRunCatalog(
      reorderPracticeRuns(this.store.listPracticeRuns(), runId, targetRunId, now)
    );
  }

  archivePracticeRun(runId: string, now = new Date().toISOString()): PracticeRunRecord[] {
    this.requirePracticeRun(runId, false);
    return this.savePracticeRunCatalog(archivePracticeRun(this.store.listPracticeRuns(), runId, now));
  }

  restorePracticeRun(runId: string, now = new Date().toISOString()): PracticeRunRecord[] {
    this.requirePracticeRun(runId, true);
    return this.savePracticeRunCatalog(restorePracticeRun(this.store.listPracticeRuns(), runId, now));
  }

  setPracticeRunRating(runId: string, rating: number): RatingRecord {
    assertValidPracticeRunRating(rating);
    const run = this.requirePracticeRun(runId);
    const current = this.store.getRating(run.ratingKey);
    return current.rating === rating ? current : this.setRating(run.ratingKey, rating);
  }

  updatePracticeRun(
    runId: string,
    command: UpdatePracticeRunCommand,
    now = new Date().toISOString()
  ): { run: PracticeRunRecord; rating: RatingRecord } {
    assertValidPracticeRunRating(command.rating);
    this.requirePracticeRun(runId, false);
    const existingRuns = this.store.listPracticeRuns();
    const currentRun = existingRuns.find((run) => run.id === runId)!;
    const renamedRun = renamePracticeRun(runId, command.name, existingRuns, now);
    const updatedRun: PracticeRunRecord = {
      ...renamedRun,
      ...(currentRun.mode === "arrow_duel"
        ? {
            opponentReply: resolveOpponentReplyConfig(
              "arrow_duel",
              command.opponentReply ?? currentRun.opponentReply
            )!
          }
        : {}),
      puzzleTiming: command.puzzleTiming === undefined
        ? resolvePuzzleTimingPolicy(currentRun.puzzleTiming, currentRun.perPuzzleSeconds)
        : validatePuzzleTimingPolicy(command.puzzleTiming)
    };
    const nextRun = samePracticeRun(currentRun, updatedRun)
      ? clonePracticeRun(currentRun)
      : { ...updatedRun, updatedAt: now };
    const currentRating = this.store.getRating(currentRun.ratingKey);
    const nextRating = currentRating.rating === command.rating
      ? currentRating
      : nextManualRating(currentRating, command.rating);

    this.store.transaction(() => {
      if (!samePracticeRun(currentRun, nextRun)) {
        this.store.savePracticeRun(nextRun);
      }
      if (currentRating.rating !== nextRating.rating) {
        this.store.saveRating(nextRating);
      }
    });
    return {
      run: clonePracticeRun(nextRun),
      rating: { ...nextRating }
    };
  }

  getActivePracticeRun(runId: string): PracticeRunRecord {
    return clonePracticeRun(this.requirePracticeRun(runId, false));
  }

  getSettings(): PracticeSettings {
    return this.store.getSettings();
  }

  saveSettings(settings: PracticeSettings): PracticeSettings {
    this.store.saveSettings(settings);
    return this.store.getSettings();
  }

  private prepareSurvivalBufferForMove(state: SprintState, now: string): SprintState {
    const config = state.config.survival;
    const progress = state.survival;
    if (
      !config ||
      !progress ||
      state.status !== "active" ||
      state.currentPuzzleIndex < state.puzzles.length - 1 ||
      progress.poolExhaustedAfterBuffer
    ) {
      return state;
    }
    const remaining = config.eligibleCount - progress.loadedPuzzleCount;
    if (remaining < 1) {
      return {
        ...state,
        survival: { ...progress, poolExhaustedAfterBuffer: true }
      };
    }
    const batch = this.store.selectSurvivalPuzzleBatch({
      challengeType: config.challengeType,
      level: { minRating: config.minRating, maxRating: config.maxRating },
      limit: Math.min(SURVIVAL_PUZZLE_BATCH_SIZE, remaining),
      selectionSeed: config.selectionSeed,
      cursor: {
        startPuzzleId: progress.selectionStartPuzzleId,
        afterPuzzleId: progress.selectionCursorPuzzleId,
        wrapped: progress.selectionWrapped
      }
    });
    if (batch.puzzles.length < 1 || !batch.cursor) {
      throw new Error("Survival puzzle refill failed before the eligible pool was consumed");
    }
    return appendSurvivalPuzzleBatch({
      state,
      puzzles: batch.puzzles,
      selectionCursorPuzzleId: batch.cursor.afterPuzzleId,
      selectionWrapped: batch.cursor.wrapped,
      poolExhaustedAfterBuffer: progress.loadedPuzzleCount + batch.puzzles.length === config.eligibleCount,
      now
    });
  }

  private newSurvivalBestFor(state: SprintState, reachedAt: string): SurvivalBestRecord | undefined {
    const config = state.config.survival;
    if (!config || state.correctCount < 1) {
      return undefined;
    }
    const previous = this.getSurvivalBest(config.challengeType, {
      minRating: config.minRating,
      maxRating: config.maxRating
    });
    if (previous && previous.score >= state.correctCount) {
      return undefined;
    }
    return {
      challengeType: config.challengeType,
      minRating: config.minRating,
      maxRating: config.maxRating,
      ruleVersion: config.ruleVersion,
      score: state.correctCount,
      sessionId: state.id,
      reachedAt: new Date(reachedAt).toISOString()
    };
  }

  private requireSurvivalRatingSource(
    challengeType: SurvivalChallengeType,
    runId: string
  ): SurvivalRatingSource {
    const source = this.listSurvivalRatingSources(challengeType).find((candidate) => (
      candidate.run.id === runId
    ));
    if (!source) {
      throw new Error(`Survival Rating source ${runId} is unavailable`);
    }
    return source;
  }

  private isCompatibleSurvivalRatingSource(
    run: PracticeRunRecord,
    challengeType: SurvivalChallengeType
  ): boolean {
    if (namedThemesForSelection(run.themes).length > 0) {
      return false;
    }
    if (challengeType === "puzzle") {
      return run.mode === "standard" || run.mode === "custom";
    }
    return run.mode === "arrow_duel" && run.opponentReply?.enabled !== false;
  }

  private advanceReplyCueForStartedSprint(config: SprintConfig): void {
    if (config.mode !== "arrow_duel" || config.opponentReply?.enabled !== true) {
      return;
    }
    const settings = this.store.getSettings();
    this.store.saveSettings({
      ...settings,
      sprintGuides: advanceArrowDuelReplyCueSprint(settings.sprintGuides)
    });
  }

  acknowledgeArrowDuelReplyCue(): PracticeSettings {
    const settings = this.store.getSettings();
    this.store.saveSettings({
      ...settings,
      sprintGuides: acknowledgeArrowDuelReplyCue(settings.sprintGuides)
    });
    return this.store.getSettings();
  }

  getReviewReminderPreference(): ReviewReminderPreference {
    return this.store.getReviewReminderPreference();
  }

  saveReviewReminderPreference(preference: ReviewReminderPreference): ReviewReminderPreference {
    return this.store.saveReviewReminderPreference(preference);
  }

  getReviewReminderSettings(): ReviewReminderSettings {
    return this.store.getReviewReminderSettings();
  }

  getAppReviewRequestAttempt(): AppReviewRequestAttempt | undefined {
    return this.store.getAppReviewRequestAttempt();
  }

  getAppReviewRequestEligibility(
    currentSessionId: string,
    appVersion: string,
    nowMs: number,
    timeZone?: string
  ): AppReviewRequestEligibility {
    const lastAttempt = this.store.getAppReviewRequestAttempt();
    return evaluateAppReviewRequestEligibility({
      appVersion,
      currentSessionId,
      nowMs,
      sessions: this.store.listSprintSessions().map((session) => ({
        id: session.id,
        ...(session.completedAt === undefined
          ? {}
          : { completedAt: session.completedAt }),
        correctCount: session.correctCount,
        focused: session.config?.tacticalFocus !== undefined,
        mistakeCount: session.mistakeCount,
        rated:
          session.ratingAfter !== undefined &&
          session.config?.ratingPolicy !== "unrated",
        status: session.status,
        survival: session.config?.survival !== undefined,
        ...(session.config?.targetCorrect === undefined
          ? {}
          : { targetCorrect: session.config.targetCorrect })
      })),
      ...(lastAttempt === undefined ? {} : { lastAttempt }),
      ...(timeZone === undefined ? {} : { timeZone })
    });
  }

  recordAppReviewRequestAttempt(
    appVersion: string,
    attemptedAt = new Date().toISOString()
  ): AppReviewRequestAttempt {
    const normalizedVersion = appVersion.trim();
    if (normalizedVersion.length === 0) {
      throw new Error("App review request app version must not be empty");
    }
    if (!Number.isFinite(Date.parse(attemptedAt))) {
      throw new Error("App review request attempt time must be valid");
    }
    return this.store.saveAppReviewRequestAttempt({
      appVersion: normalizedVersion,
      attemptedAt
    });
  }

  countEligibleSprintPuzzles(
    command: StartSprintCommand,
    maximum = Number.MAX_SAFE_INTEGER
  ): number {
    const practiceRun = command.practiceRunId === undefined
      ? undefined
      : this.requirePracticeRun(command.practiceRunId, false);
    const config = this.resolveSprintConfig(command, practiceRun);
    const rating = this.store.getRating(config.ratingKey);
    return this.store.countPuzzles({
      ...this.puzzleFilterForCommand(command, config, rating.rating),
      limit: maximum
    });
  }

  countEligiblePracticeRunPuzzles(
    command: CreatePracticeRunCommand,
    maximum = Number.MAX_SAFE_INTEGER
  ): number {
    assertValidPracticeRunRating(command.initialRating);
    const config = this.sprintConfigForCommand(command);
    return this.store.countPuzzles({
      ...this.puzzleFilterForCommand(command, config, command.initialRating),
      limit: maximum
    });
  }

  canCreatePracticeRun(command: CreatePracticeRunCommand): boolean {
    return this.countEligiblePracticeRunPuzzles(command, 1) > 0;
  }

  resetRating(ratingKey: string): unknown {
    return this.store.resetRating(ratingKey);
  }

  setRating(ratingKey: string, rating: number): RatingRecord {
    assertValidManualRating(rating);
    const current = this.store.getRating(ratingKey);
    const next = nextManualRating(current, rating);
    this.store.saveRating(next);
    return next;
  }

  private requirePracticeRun(runId: string, archived?: boolean): PracticeRunRecord {
    const run = this.store.listPracticeRuns().find((candidate) => candidate.id === runId);
    if (!run || (archived !== undefined && run.archived !== archived)) {
      throw new Error(`Practice Run ${runId} is not available`);
    }
    return run;
  }

  private savePracticeRunCatalog(nextRuns: readonly PracticeRunRecord[]): PracticeRunRecord[] {
    const previous = new Map(this.store.listPracticeRuns().map((run) => [run.id, run]));
    this.store.transaction(() => {
      for (const run of nextRuns) {
        if (JSON.stringify(previous.get(run.id)) !== JSON.stringify(run)) {
          this.store.savePracticeRun(run);
        }
      }
    });
    return this.listPracticeRuns();
  }

  recordReviewAttempt(command: RecordReviewAttemptCommand, now = new Date().toISOString()): {
    attempt: AttemptEvent;
    review: ReviewQueueState;
  } {
    const completedAt = new Date(now).toISOString();
    const rating = this.store.getRating(command.ratingKey);
    const attempt: AttemptEvent = {
      id: generateReviewAttemptId(command.puzzleId, completedAt),
      source: "scheduled_review",
      sessionId: generateReviewSessionId(command.puzzleId, completedAt),
      puzzleId: command.puzzleId,
      mode: command.mode,
      ratingKey: command.ratingKey,
      result: command.result,
      submittedMove: command.submittedMove,
      expectedMove: command.expectedMove,
      startedAt: command.startedAt ?? completedAt,
      completedAt,
      ratingBefore: rating.rating,
      ...(command.arrowDuelCandidateOrder === undefined ? {} : { arrowDuelCandidateOrder: [...command.arrowDuelCandidateOrder] })
    };
    let review!: ReviewQueueState;
    this.store.transaction(() => {
      this.store.recordAttempt(attempt);
      review = this.store.recordReviewResult(command, command.result, completedAt);
    });
    return { attempt, review };
  }

  recordReviewResult(context: ReviewContext, result: AttemptResult, now = new Date().toISOString()): ReviewQueueState {
    return this.store.recordReviewResult(context, result, now);
  }

  private recordSprintAttempt(attempt: AttemptEvent): void {
    this.store.recordAttempt(attempt);
    if (isAttemptMistake(attempt.result)) {
      this.store.scheduleMistakeReview(reviewContextFromAttempt(attempt), attempt.completedAt);
    }
  }

  loadFixturePuzzles(puzzles: Puzzle[]): void {
    this.store.seedPuzzles(puzzles);
  }

  setPuzzleSelectionScope(puzzles: Puzzle[] | undefined): void {
    if (puzzles === undefined) {
      this.setPuzzleSelectionScopeIds(undefined);
      return;
    }
    this.store.seedPuzzles(puzzles);
    this.setPuzzleSelectionScopeIds(puzzles.map((puzzle) => puzzle.id));
  }

  setPuzzleSelectionScopeIds(puzzleIds: string[] | undefined): void {
    this.puzzleSelectionScopeIds = puzzleIds;
  }

  private sprintConfigForCommand(command: StartSprintCommand): SprintConfig {
    const configInput: {
      mode: SprintMode;
      durationSeconds: number;
      perPuzzleSeconds: number;
      targetCorrect?: number;
      maxMistakes?: number;
      opponentReply?: OpponentReplyConfig;
      themes?: string[];
    } = {
      mode: command.mode,
      durationSeconds: command.durationSeconds ?? 5 * 60,
      perPuzzleSeconds: command.perPuzzleSeconds ?? defaultPerPuzzleSeconds(command.mode)
    };
    if (command.targetCorrect !== undefined) {
      configInput.targetCorrect = command.targetCorrect;
    }
    if (command.maxMistakes !== undefined) {
      configInput.maxMistakes = command.maxMistakes;
    }
    if (command.opponentReply !== undefined) {
      configInput.opponentReply = command.opponentReply;
    }
    const themes = normalizeThemeSelection([
      ...(command.themes ?? []),
      ...(command.theme === undefined ? [] : [command.theme])
    ]);
    if (themes.length > 0) {
      configInput.themes = themes;
    }
    return buildSprintConfig(configInput);
  }

  private resolveSprintConfig(
    command: StartSprintCommand,
    practiceRun: PracticeRunRecord | undefined
  ): SprintConfig {
    const storedRunConfig = practiceRun ? practiceRunSprintConfig(practiceRun) : undefined;
    const config = storedRunConfig
      ? {
          ...storedRunConfig,
          ...(command.targetCorrect === undefined ? {} : { targetCorrect: command.targetCorrect })
        }
      : this.sprintConfigForCommand(command);
    return this.effectiveSprintConfig(config);
  }

  private effectiveSprintConfig(config: SprintConfig): SprintConfig {
    const opponentReply = this.effectiveOpponentReplyConfig(
      config.mode,
      config.opponentReply
    );
    const { opponentReply: _savedOpponentReply, ...baseConfig } = config;
    return {
      ...baseConfig,
      ...(opponentReply === undefined ? {} : { opponentReply })
    };
  }

  private puzzleFilterForCommand(command: StartSprintCommand, config: SprintConfig, rating: number): {
    mode: SprintMode;
    limit: number;
    rating?: number;
    minRating?: number;
    maxRating?: number;
    themes?: string[];
    includeIds?: string[];
    randomSeed?: string | number;
  } {
    const puzzleFilter: {
      mode: SprintMode;
      limit: number;
      rating?: number;
      minRating?: number;
      maxRating?: number;
      themes?: string[];
      includeIds?: string[];
      randomSeed?: string | number;
    } = {
      mode: config.mode,
      limit: Math.max(config.targetCorrect + config.maxMistakes, config.targetCorrect),
      rating
    };
    if (command.minRating !== undefined) {
      puzzleFilter.minRating = command.minRating;
    }
    if (command.maxRating !== undefined) {
      puzzleFilter.maxRating = command.maxRating;
    }
    if (config.themes !== undefined) {
      puzzleFilter.themes = [...config.themes];
    }
    if (this.puzzleSelectionScopeIds !== undefined) {
      puzzleFilter.includeIds = this.puzzleSelectionScopeIds;
    }
    if (command.puzzleSelectionSeed !== undefined) {
      puzzleFilter.randomSeed = command.puzzleSelectionSeed;
    }
    return puzzleFilter;
  }

  private persistCompletedSprint(state: SprintState): void {
    this.store.updateSprintSession(state);
    if (state.ratingAfter !== undefined) {
      const rating = this.store.getRating(state.config.ratingKey);
      this.store.saveRating(applySprintRatingChange(rating, {
        ratingBefore: state.ratingBefore,
        ratingAfter: state.ratingAfter,
        ratingChange: state.ratingAfter - state.ratingBefore,
        ratingDeviationBefore: state.ratingDeviationBefore ?? rating.ratingDeviation ?? DEFAULT_RATING_DEVIATION,
        ratingDeviationAfter: state.ratingDeviationAfter ?? rating.ratingDeviation ?? DEFAULT_RATING_DEVIATION,
        volatilityBefore: state.volatilityBefore ?? rating.volatility ?? DEFAULT_VOLATILITY,
        volatilityAfter: state.volatilityAfter ?? rating.volatility ?? DEFAULT_VOLATILITY
      }));
    }
  }

  private markTacticalProfileForCompletedSprint(state: SprintState): void {
    if (
      !this.tacticalProfile ||
      state.completedAt === undefined ||
      state.config.survival !== undefined ||
      state.config.userGamePuzzles !== undefined
    ) {
      return;
    }
    if (state.config.tacticalFocus !== undefined) {
      this.tacticalProfile.markFocusedRunCompleted(
        state.config.tacticalFocus.taskFamily,
        state.id,
        state.completedAt
      );
      return;
    }
    if (namedThemesForSelection(state.config.themes).length > 0) {
      return;
    }
    const attempts = this.store.listAttempts({
      source: "sprint",
      sessionId: state.id
    });
    for (const attempt of attempts) {
      this.tacticalProfile.markAttemptDayDirty(attempt.completedAt);
    }
  }

  private reconcilePersistedRatings(): number {
    const sprintSessionsByRatingKey = indexSprintSessionsByRatingKey(this.store.listSprintSessions());
    let repaired = 0;
    this.store.transaction(() => {
      for (const rating of this.store.listRatings()) {
        const next = reconcileRatingWithSprintSessions(
          rating,
          sprintSessionsByRatingKey.get(rating.key) ?? []
        );
        if (!sameRatingRecord(rating, next)) {
          this.store.saveRating(next);
          repaired += 1;
        }
      }
    });
    return repaired;
  }
}

function nextManualRating(current: RatingRecord, rating: number): RatingRecord {
  return {
    ...current,
    generation: current.generation + 1,
    games: 0,
    rating,
    ratingDeviation: Math.min(
      current.ratingDeviation ?? DEFAULT_RATING_DEVIATION,
      MANUAL_RATING_DEVIATION_CAP
    )
  };
}

export function sprintView(state: SprintState): unknown {
  return serializeSprintView(state);
}

function sameRatingRecord(left: RatingRecord, right: RatingRecord): boolean {
  return left.key === right.key &&
    left.generation === right.generation &&
    left.rating === right.rating &&
    left.games === right.games &&
    left.ratingDeviation === right.ratingDeviation &&
    left.volatility === right.volatility;
}

function defaultPerPuzzleSeconds(mode: SprintMode): number {
  if (mode === "blitz") {
    return 10;
  }
  if (mode === "arrow_duel") {
    return 30;
  }
  return 20;
}

function isOpenSprint(state: SprintState): boolean {
  return state.status === "active" || state.status === "paused";
}

function assertPreparedFocusedRun(prepared: PreparedFocusedRun): void {
  const focus = prepared.config.tacticalFocus;
  const plannedPuzzleCount = prepared.plan.reasons.reduce(
    (count, reason) => count + reason.count,
    prepared.plan.mixedControlCount
  );
  if (
    !focus ||
    prepared.config.ratingPolicy !== "unrated" ||
    prepared.plan.taskFamily !== focus.taskFamily ||
    plannedPuzzleCount !== prepared.puzzles.length ||
    prepared.config.targetCorrect !== prepared.puzzles.length ||
    prepared.config.maxMistakes !== prepared.puzzles.length ||
    prepared.config.maxAttempts !== prepared.puzzles.length ||
    new Set(prepared.puzzles.map((puzzle) => puzzle.id)).size !== prepared.puzzles.length
  ) {
    throw new Error("Prepared Focused Run is inconsistent");
  }
}

function isBuiltInPracticeRun(runId: string): boolean {
  return runId === "standard" || runId === "arrow-duel";
}

function buildCustomSprintConfigRecord(input: {
  config: SprintConfig;
  lastStartedAt: string;
  previous?: CustomSprintConfigRecord;
}): CustomSprintConfigRecord {
  return {
    id: customSprintConfigId(input.config),
    mode: input.config.mode,
    ratingKey: input.config.ratingKey,
    durationSeconds: input.config.durationSeconds,
    perPuzzleSeconds: input.config.perPuzzleSeconds,
    targetCorrect: input.config.targetCorrect,
    maxMistakes: input.config.maxMistakes,
    ...(input.config.themes === undefined ? {} : { themes: [...input.config.themes] }),
    lastStartedAt: input.lastStartedAt,
    playCount: (input.previous?.playCount ?? 0) + 1
  };
}

function customSprintConfigId(config: SprintConfig): string {
  const themes = normalizeThemeSelection(config.themes);
  return [
    "custom",
    config.mode,
    config.durationSeconds,
    config.perPuzzleSeconds,
    themes.length > 0 ? themes.join("+") : "mixed"
  ].join("-");
}

function generatePracticeRunId(): string {
  const runtime = globalThis as typeof globalThis & { crypto?: { randomUUID?: () => string } };
  const randomUuid = runtime.crypto?.randomUUID;
  if (typeof randomUuid === "function") {
    return randomUuid.call(runtime.crypto);
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export function fixtureNeedsAtLeast(config: SprintConfig): number {
  return Math.max(config.targetCorrect + config.maxMistakes, config.targetCorrect);
}

function reviewContextFromAttempt(attempt: AttemptEvent): ReviewContext {
  return {
    puzzleId: attempt.puzzleId,
    mode: attempt.mode,
    ratingKey: attempt.ratingKey
  };
}

function generateReviewAttemptId(puzzleId: string, completedAt: string): string {
  return `review-attempt:${puzzleId}:${completedAt}`;
}

function generateReviewSessionId(puzzleId: string, completedAt: string): string {
  return `review-session:${puzzleId}:${completedAt}`;
}
