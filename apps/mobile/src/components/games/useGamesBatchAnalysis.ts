import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, type AppStateStatus } from "react-native";
import {
  DEFAULT_BOOK_MAX_PLY,
  EngineSearchAbortedError,
  normalizeGameRatingToPuzzleScale,
  runFullGameReviewPipeline,
  type CachedFenEval,
  type EvaluateGamePass1Options,
  type ExtractGamePuzzlesOptions,
  type FenEvalCache,
  type GamePlyEvaluation,
  type GameReviewEngine,
  type ManagedHumanPolicyModel,
  type PuzzleExtractionEngine
} from "../../../../../packages/core/src/index.ts";
import { createNativeHumanPolicyModel } from "../../platform/nativeHumanPolicy.ts";
import {
  createNativeBackgroundBatchAnalysisBridge,
  INACTIVE_BACKGROUND_BATCH_RESULT,
  type BackgroundBatchAnalysisBridge,
  type BackgroundBatchAnalysisMode
} from "../../platform/backgroundBatchAnalysis.ts";
import { getActiveLocale, translate } from "../../i18n/index.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";
import { autoEnrollRecommendedPuzzlesForGame } from "./autoEnrollRecommended.ts";
import {
  gamePlyEvaluationFromStored,
  inferUserGameMetaFromStoredGame,
  storedGamePlyEvalFromEvaluation,
  type GameReviewStore,
  type StoredImportedGame
} from "../../../../../packages/storage/src/game-review-store.ts";

export type GamesBatchAnalysisStatus = "idle" | "running" | "paused" | "completed" | "error";

export interface GamesBatchAnalysisState {
  status: GamesBatchAnalysisStatus;
  currentIndex: number;
  totalGames: number;
  currentGameId: string | null;
  currentPly: number;
  totalPlies: number;
  completedGames: number;
  generatedPuzzles: number;
  errorMessage: string | null;
  pausedByBackground: boolean;
  pausedByInteractiveEngine?: boolean;
}

export const INITIAL_GAMES_BATCH_STATE: GamesBatchAnalysisState = {
  status: "idle",
  currentIndex: 0,
  totalGames: 0,
  currentGameId: null,
  currentPly: 0,
  totalPlies: 0,
  completedGames: 0,
  generatedPuzzles: 0,
  errorMessage: null,
  pausedByBackground: false,
  pausedByInteractiveEngine: false
};

export interface UseGamesBatchAnalysisOptions {
  store: GameReviewStore;
  practiceService?: PracticeService;
  getEngine: () => (GameReviewEngine & PuzzleExtractionEngine) | null;
  /** Optional shared-NNUE multi-worker pool for parallel batch game analysis. */
  acquireBatchEngines?: () => Promise<readonly (GameReviewEngine & PuzzleExtractionEngine)[]>;
  /** Optional cleanup hook called when batch pauses, cancels, finishes, or unmounts. */
  releaseBatchEngines?: () => void;
  /** Optional live thermal/low-power concurrency limit (1..4). */
  getMaxActiveWorkers?: () => number;
  /** Optional live subscription for thermal/low-power concurrency changes. */
  subscribeMaxActiveWorkers?: (listener: (limit: number) => void) => () => void;
  humanPolicy?: ManagedHumanPolicyModel | null;
  onGameUpdated?: () => void;
  pass1Options?: Omit<EvaluateGamePass1Options, "initialEvaluations" | "onPlyEvaluated" | "signal">;
  extractionOptions?: Omit<ExtractGamePuzzlesOptions, "signal">;
  initialState?: GamesBatchAnalysisState;
  /** When true (e.g. interactive Stockfish analysis or single-game review is active), pauses batch and auto-resumes when false. */
  suspended?: boolean;
  /** Optional settle delay (ms) before auto-resuming after `suspended` clears so Back transitions stay smooth. */
  resumeAfterSuspendDelayMs?: number;
  /** When true, disables internal listeners (used when an external batch controller is injected). */
  disabled?: boolean;
  /** Optional platform bridge for Android Foreground Service / iOS BGContinuedProcessingTask & beginBackgroundTask. */
  backgroundBridge?: BackgroundBatchAnalysisBridge | null;
  /** Invoked before starting or resuming batch game analysis (e.g. to pause competing opening analysis). */
  onBeforeStartOrResume?: () => void;
  /** Invoked at safe checkpoints, pauses, and completion so completed analysis syncs to iCloud promptly. */
  onSyncOpportunity?: (reason: "batch-checkpoint" | "batch-paused" | "batch-completed") => void;
}

export interface GamesBatchAnalysisController {
  state: GamesBatchAnalysisState;
  startBatch: (games: readonly StoredImportedGame[]) => void;
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  dismiss: () => void;
}

const DEFAULT_MOBILE_BATCH_PASS1_LIMIT = {
  depth: 10,
  nodes: 40_000
} as const;

const DEFAULT_MOBILE_BATCH_PASS2_DEEP_LIMIT = {
  depth: 16,
  nodes: 250_000
} as const;

const MAX_BATCH_FEN_CACHE_ENTRIES = 10_000;
const PROGRESS_UI_THROTTLE_MS = 200;
const SYNC_CHECKPOINT_MIN_GAMES = 5;
const SYNC_CHECKPOINT_FORCE_GAMES = 15;
const SYNC_CHECKPOINT_INTERVAL_MS = 45_000;

function createBoundedFenEvalCache(): FenEvalCache {
  const map = new Map<string, CachedFenEval>();
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      if (map.size >= MAX_BATCH_FEN_CACHE_ENTRIES && !map.has(key)) {
        map.clear();
      }
      map.set(key, value);
    }
  };
}

type PauseReason = "none" | "user" | "background" | "lock" | "interactive" | "cancel";

export function useGamesBatchAnalysis({
  store,
  practiceService,
  getEngine,
  acquireBatchEngines,
  releaseBatchEngines,
  getMaxActiveWorkers,
  subscribeMaxActiveWorkers,
  humanPolicy,
  onGameUpdated,
  pass1Options,
  extractionOptions,
  initialState = INITIAL_GAMES_BATCH_STATE,
  suspended = false,
  resumeAfterSuspendDelayMs = 0,
  disabled = false,
  backgroundBridge,
  onBeforeStartOrResume,
  onSyncOpportunity
}: UseGamesBatchAnalysisOptions): GamesBatchAnalysisController {
  const [state, setState] = useState<GamesBatchAnalysisState>(initialState);

  const queueRef = useRef<StoredImportedGame[]>([]);
  const completedGameIdsRef = useRef<Set<string>>(new Set());
  const nextClaimIndexRef = useRef(0);
  const completedGamesRef = useRef(0);
  const generatedPuzzlesRef = useRef(0);
  const runningRef = useRef(false);
  const abortControllersRef = useRef<Set<AbortController>>(new Set());
  const batchFenEvalCacheRef = useRef<FenEvalCache>(createBoundedFenEvalCache());
  const lastUiProgressAtMsRef = useRef(0);
  const pauseReasonRef = useRef<PauseReason>("none");
  const pausedByBackgroundRef = useRef(Boolean(initialState.pausedByBackground));
  const pausedByLockRef = useRef(false);
  const pausedByInteractiveRef = useRef(Boolean(initialState.pausedByInteractiveEngine));
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const mountedRef = useRef(true);
  const runGenerationRef = useRef(0);
  const defaultHumanPolicyRef = useRef<ManagedHumanPolicyModel | null | undefined>(undefined);
  const humanPolicyPropRef = useRef(humanPolicy);
  humanPolicyPropRef.current = humanPolicy;
  const getMaxActiveWorkersRef = useRef(getMaxActiveWorkers);
  getMaxActiveWorkersRef.current = getMaxActiveWorkers;
  const subscribeMaxActiveWorkersRef = useRef(subscribeMaxActiveWorkers);
  subscribeMaxActiveWorkersRef.current = subscribeMaxActiveWorkers;
  const defaultBackgroundBridgeRef = useRef<BackgroundBatchAnalysisBridge | null | undefined>(
    undefined
  );
  const backgroundBridgePropRef = useRef(backgroundBridge);
  backgroundBridgePropRef.current = backgroundBridge;
  const backgroundSessionActiveRef = useRef(false);
  const supportsContinuedBackgroundRef = useRef(false);
  const backgroundModeRef = useRef<BackgroundBatchAnalysisMode>("none");
  const lastProgressPushUnitsRef = useRef(-1);
  const lastProgressPushAtMsRef = useRef(0);

  const resolveBackgroundBridge = useCallback((): BackgroundBatchAnalysisBridge | null => {
    if (backgroundBridgePropRef.current !== undefined) {
      return backgroundBridgePropRef.current;
    }
    if (defaultBackgroundBridgeRef.current === undefined) {
      defaultBackgroundBridgeRef.current = createNativeBackgroundBatchAnalysisBridge();
    }
    return defaultBackgroundBridgeRef.current;
  }, []);

  const resetBackgroundSessionFlags = useCallback((): void => {
    backgroundSessionActiveRef.current = false;
    supportsContinuedBackgroundRef.current = false;
    backgroundModeRef.current = "none";
    lastProgressPushUnitsRef.current = -1;
    lastProgressPushAtMsRef.current = 0;
  }, []);

  const formatAnalyzingSubtitle = useCallback(
    (current: number, total: number, currentPly = 0, totalPlies = 0): string => {
      const locale = getActiveLocale();
      if (totalPlies > 0) {
        return translate(locale, "games.batch.analyzingWithMove", {
          current,
          total,
          ply: currentPly,
          totalPlies
        });
      }
      return translate(locale, "games.batch.analyzing", {
        current,
        total
      });
    },
    []
  );

  const startBackgroundSession = useCallback(
    (totalGames: number, currentIndex: number, generation: number): void => {
      const bridge = resolveBackgroundBridge();
      if (!bridge) {
        resetBackgroundSessionFlags();
        return;
      }
      const locale = getActiveLocale();
      lastProgressPushUnitsRef.current = -1;
      lastProgressPushAtMsRef.current = 0;
      void bridge
        .start({
          title: "Chessticize",
          subtitle: formatAnalyzingSubtitle(Math.max(1, currentIndex), Math.max(1, totalGames)),
          pausedSubtitle: translate(locale, "games.batch.pausedWhileLocked"),
          totalUnits: Math.max(1, totalGames) * 100,
          pauseLabel: translate(locale, "common.pause"),
          cancelLabel: translate(locale, "common.cancel")
        })
        .then((result) => {
          const normalized = result ?? INACTIVE_BACKGROUND_BATCH_RESULT;
          if (
            !mountedRef.current ||
            generation !== runGenerationRef.current ||
            (!runningRef.current && !pausedByLockRef.current)
          ) {
            if (normalized.active) {
              void bridge.stop();
            }
            return;
          }
          backgroundSessionActiveRef.current = normalized.active;
          supportsContinuedBackgroundRef.current = normalized.supportsContinuedBackground;
          backgroundModeRef.current = normalized.mode;
        })
        .catch(() => {
          resetBackgroundSessionFlags();
        });
    },
    [formatAnalyzingSubtitle, resetBackgroundSessionFlags, resolveBackgroundBridge]
  );

  const pushBackgroundProgress = useCallback(
    (
      currentIndex: number,
      totalGames: number,
      completedGames: number,
      currentPly: number,
      totalPlies: number,
      force = false
    ): void => {
      const bridge = resolveBackgroundBridge();
      if (!bridge || !backgroundSessionActiveRef.current) {
        return;
      }
      const safeTotalGames = Math.max(1, totalGames);
      const totalUnits = safeTotalGames * 100;
      const inGameUnits =
        totalPlies > 0 ? Math.min(99, Math.floor((currentPly / totalPlies) * 100)) : 0;
      const completedUnits = Math.min(totalUnits, completedGames * 100 + inGameUnits);
      const nowMs = Date.now();
      if (
        !force &&
        Math.abs(completedUnits - lastProgressPushUnitsRef.current) < 2 &&
        nowMs - lastProgressPushAtMsRef.current < 500
      ) {
        return;
      }
      lastProgressPushUnitsRef.current = completedUnits;
      lastProgressPushAtMsRef.current = nowMs;
      void bridge.updateProgress({
        title: "Chessticize",
        subtitle: formatAnalyzingSubtitle(currentIndex, safeTotalGames, currentPly, totalPlies),
        completedUnits,
        totalUnits
      });
    },
    [formatAnalyzingSubtitle, resolveBackgroundBridge]
  );

  const stopBackgroundSession = useCallback((): void => {
    const bridge = resolveBackgroundBridge();
    const wasActive = backgroundSessionActiveRef.current;
    resetBackgroundSessionFlags();
    if (bridge && wasActive) {
      void bridge.stop();
    }
  }, [resetBackgroundSessionFlags, resolveBackgroundBridge]);

  const finishBackgroundSession = useCallback(
    (completedGames: number, generatedPuzzles: number): void => {
      const bridge = resolveBackgroundBridge();
      const wasActive = backgroundSessionActiveRef.current;
      resetBackgroundSessionFlags();
      if (!bridge || !wasActive) {
        return;
      }
      const locale = getActiveLocale();
      const body = translate(locale, "games.batch.completed", {
        games: translate(locale, "games.batch.gamesCount", { count: completedGames }),
        puzzles: translate(locale, "common.puzzlesCount", { count: generatedPuzzles })
      });
      void bridge.finish({
        title: "Chessticize",
        body,
        notifyIfBackgrounded: true
      });
    },
    [resetBackgroundSessionFlags, resolveBackgroundBridge]
  );

  const resolveHumanPolicy = useCallback((): ManagedHumanPolicyModel | null => {
    if (humanPolicyPropRef.current !== undefined) {
      return humanPolicyPropRef.current;
    }
    if (defaultHumanPolicyRef.current === undefined) {
      defaultHumanPolicyRef.current = createNativeHumanPolicyModel();
    }
    return defaultHumanPolicyRef.current;
  }, []);

  const onGameUpdatedRef = useRef(onGameUpdated);
  onGameUpdatedRef.current = onGameUpdated;
  const onBeforeStartOrResumeRef = useRef(onBeforeStartOrResume);
  onBeforeStartOrResumeRef.current = onBeforeStartOrResume;
  const onSyncOpportunityRef = useRef(onSyncOpportunity);
  onSyncOpportunityRef.current = onSyncOpportunity;
  const gamesCompletedSinceSyncRef = useRef(0);
  const lastSyncOpportunityAtMsRef = useRef(0);

  const flushSyncOpportunity = useCallback(
    (reason: "batch-checkpoint" | "batch-paused" | "batch-completed"): void => {
      if (gamesCompletedSinceSyncRef.current <= 0) {
        return;
      }
      gamesCompletedSinceSyncRef.current = 0;
      lastSyncOpportunityAtMsRef.current = Date.now();
      onSyncOpportunityRef.current?.(reason);
    },
    []
  );
  const getEngineRef = useRef(getEngine);
  getEngineRef.current = getEngine;
  const acquireBatchEnginesRef = useRef(acquireBatchEngines);
  acquireBatchEnginesRef.current = acquireBatchEngines;
  const releaseBatchEnginesRef = useRef(releaseBatchEngines);
  releaseBatchEnginesRef.current = releaseBatchEngines;
  const pass1OptionsRef = useRef(pass1Options);
  pass1OptionsRef.current = pass1Options;
  const extractionOptionsRef = useRef(extractionOptions);
  extractionOptionsRef.current = extractionOptions;

  const abortAllActiveWorkers = useCallback((): void => {
    for (const controller of abortControllersRef.current) {
      controller.abort();
    }
    abortControllersRef.current.clear();
  }, []);

  const persistPartialCheckpoint = useCallback(
    (gameId: string, evaluations: readonly GamePlyEvaluation[]): void => {
      if (evaluations.length === 0) {
        return;
      }
      const sorted = [...evaluations].sort((left, right) => left.ply - right.ply);
      const checkpointPly = sorted[sorted.length - 1]?.ply ?? 0;
      store.saveGamePlyEvaluations(
        gameId,
        sorted.map((item) => storedGamePlyEvalFromEvaluation(gameId, item, false)),
        {
          analysisStatus: "partial",
          analysisCheckpointPly: checkpointPly
        }
      );
      onGameUpdatedRef.current?.();
    },
    [store]
  );

  const runQueue = useCallback(async (generation: number): Promise<void> => {
    let workers: readonly (GameReviewEngine & PuzzleExtractionEngine)[] = [];
    if (acquireBatchEnginesRef.current) {
      try {
        workers = await acquireBatchEnginesRef.current();
      } catch {
        workers = [];
      }
      if (!mountedRef.current || generation !== runGenerationRef.current) {
        releaseBatchEnginesRef.current?.();
        return;
      }
    }
    if (workers.length === 0) {
      const fallback = getEngineRef.current();
      if (fallback) {
        workers = [fallback];
      }
    }
    if (workers.length === 0) {
      runningRef.current = false;
      stopBackgroundSession();
      if (mountedRef.current) {
        setState((current) => ({
          ...current,
          status: "error",
          errorMessage: "engine_unavailable"
        }));
      }
      return;
    }

    if (pauseReasonRef.current !== "none") {
      runningRef.current = false;
      releaseBatchEnginesRef.current?.();
      return;
    }

    const totalGames = queueRef.current.length;
    if (!backgroundSessionActiveRef.current) {
      startBackgroundSession(
        totalGames,
        Math.min(totalGames, completedGamesRef.current + 1),
        generation
      );
    }

    nextClaimIndexRef.current = 0;
    const sharedFenEvalCache = pass1OptionsRef.current?.fenEvalCache ?? batchFenEvalCacheRef.current;
    const fatalErrorBox: {
      value: { gameId: string; index: number; ply: number; message: string } | null;
    } = { value: null };

    const claimNextGame = (): { game: StoredImportedGame; index: number } | null => {
      while (nextClaimIndexRef.current < queueRef.current.length) {
        const index = nextClaimIndexRef.current;
        nextClaimIndexRef.current += 1;
        const candidate = queueRef.current[index];
        if (!candidate || completedGameIdsRef.current.has(candidate.id)) {
          continue;
        }
        return { game: candidate, index };
      }
      return null;
    };

    const budgetWaiters = new Set<() => void>();
    const wakeBudgetWaiters = (): void => {
      for (const wake of [...budgetWaiters]) {
        wake();
      }
    };
    const unsubscribeBudget = subscribeMaxActiveWorkersRef.current?.(() => {
      wakeBudgetWaiters();
    });
    const waitForWorkerBudget = async (workerSlot: number): Promise<boolean> => {
      if (workerSlot === 0) {
        return true;
      }
      while (true) {
        if (
          !mountedRef.current ||
          generation !== runGenerationRef.current ||
          pauseReasonRef.current !== "none" ||
          fatalErrorBox.value !== null ||
          nextClaimIndexRef.current >= queueRef.current.length
        ) {
          return false;
        }
        const maxActive = Math.max(1, getMaxActiveWorkersRef.current?.() ?? workers.length);
        if (workerSlot < maxActive) {
          return true;
        }
        await new Promise<void>((resolve) => {
          const onWake = () => {
            clearTimeout(timer);
            budgetWaiters.delete(onWake);
            resolve();
          };
          const timer = setTimeout(onWake, 250);
          budgetWaiters.add(onWake);
        });
      }
    };

    const runWorker = async (
      engine: GameReviewEngine & PuzzleExtractionEngine,
      workerSlot: number
    ): Promise<void> => {
      while (true) {
        if (!mountedRef.current || generation !== runGenerationRef.current) {
          return;
        }
        if (pauseReasonRef.current !== "none" || fatalErrorBox.value !== null) {
          return;
        }
        if (!(await waitForWorkerBudget(workerSlot))) {
          return;
        }

        const claimed = claimNextGame();
        if (!claimed) {
          wakeBudgetWaiters();
          return;
        }

        const { game: queuedGame, index } = claimed;
        const latestGame = store.getImportedGame(queuedGame.id) ?? queuedGame;
        const existingStored = store.listGamePlyEvaluations(latestGame.id);
        const initialEvaluations = existingStored.map(gamePlyEvaluationFromStored);

        const evaluatedByPly = new Map<number, GamePlyEvaluation>();
        for (const item of initialEvaluations) {
          evaluatedByPly.set(item.ply, item);
        }

        const controller = new AbortController();
        abortControllersRef.current.add(controller);
        let pass1Persisted = false;
        let pass1CompletePersisted = latestGame.analysisStatus === "pass1_done";

        if (mountedRef.current && (workerSlot === 0 || workers.length === 1)) {
          const displayIndex = Math.min(totalGames, completedGamesRef.current + 1);
          lastUiProgressAtMsRef.current = Date.now();
          setState({
            status: "running",
            currentIndex: displayIndex,
            totalGames,
            currentGameId: latestGame.id,
            currentPly: initialEvaluations.length,
            totalPlies: 0,
            completedGames: completedGamesRef.current,
            generatedPuzzles: generatedPuzzlesRef.current,
            errorMessage: null,
            pausedByBackground: false
          });
          pushBackgroundProgress(
            displayIndex,
            totalGames,
            completedGamesRef.current,
            initialEvaluations.length,
            0,
            true
          );
        }

        try {
          const rawUserRating =
            latestGame.userColor === "w" ? latestGame.white.rating : latestGame.black.rating;
          const singleGameRating =
            rawUserRating !== undefined && Number.isFinite(rawUserRating)
              ? normalizeGameRatingToPuzzleScale(
                  rawUserRating,
                  latestGame.platform,
                  latestGame.timeClass
                )
              : undefined;
          const benchmarkRating = practiceService?.getEffectiveReviewBenchmarkRating(latestGame);
          const userRating =
            benchmarkRating !== undefined && Number.isFinite(benchmarkRating)
              ? benchmarkRating
              : singleGameRating;
          const result = await runFullGameReviewPipeline({
            gameId: latestGame.id,
            pgn: latestGame.pgn,
            userColor: latestGame.userColor,
            engine,
            timeControl: latestGame.timeControl,
            ...(userRating !== undefined && Number.isFinite(userRating) ? { userRating } : {}),
            pass1Options: {
              priority: "batch",
              depth: DEFAULT_MOBILE_BATCH_PASS1_LIMIT.depth,
              nodes: DEFAULT_MOBILE_BATCH_PASS1_LIMIT.nodes,
              bookMaxPly: DEFAULT_BOOK_MAX_PLY,
              ...pass1OptionsRef.current,
              fenEvalCache: sharedFenEvalCache,
              initialEvaluations,
              signal: controller.signal,
              onPlyEvaluated: (plyEval, progress) => {
                evaluatedByPly.set(plyEval.ply, plyEval);
                if (
                  mountedRef.current &&
                  generation === runGenerationRef.current &&
                  (workerSlot === 0 || workers.length === 1)
                ) {
                  const nowMs = Date.now();
                  const isEdge =
                    progress.completedPlies <= 1 || progress.completedPlies >= progress.totalPlies;
                  if (isEdge || nowMs - lastUiProgressAtMsRef.current >= PROGRESS_UI_THROTTLE_MS) {
                    lastUiProgressAtMsRef.current = nowMs;
                    const displayIndex = Math.min(totalGames, completedGamesRef.current + 1);
                    setState((current) => ({
                      ...current,
                      currentIndex: displayIndex,
                      currentGameId: latestGame.id,
                      currentPly: progress.completedPlies,
                      totalPlies: progress.totalPlies,
                      completedGames: completedGamesRef.current,
                      generatedPuzzles: generatedPuzzlesRef.current
                    }));
                  }
                  pushBackgroundProgress(
                    Math.min(totalGames, completedGamesRef.current + 1),
                    totalGames,
                    completedGamesRef.current,
                    progress.completedPlies,
                    progress.totalPlies,
                    false
                  );
                }
              }
            },
            extractionOptions: {
              deepLimit: DEFAULT_MOBILE_BATCH_PASS2_DEEP_LIMIT,
              ...extractionOptionsRef.current,
              ...(extractionOptionsRef.current?.humanPolicy === undefined && resolveHumanPolicy()
                ? { humanPolicy: resolveHumanPolicy()! }
                : {}),
              signal: controller.signal
            },
            onPass1Complete: (report) => {
              if (report.plies.length === 0) {
                return;
              }
              store.saveGamePlyEvaluations(
                latestGame.id,
                report.plies.map((item) => storedGamePlyEvalFromEvaluation(latestGame.id, item, false)),
                {
                  analysisStatus: report.isComplete ? "pass1_done" : "partial",
                  analysisCheckpointPly: report.checkpointPly,
                  ...(report.isComplete
                    ? {
                        whiteAccuracy: report.whiteAccuracy,
                        blackAccuracy: report.blackAccuracy
                      }
                    : {})
                }
              );
              pass1Persisted = true;
              if (report.isComplete) {
                pass1CompletePersisted = true;
              }
              onGameUpdatedRef.current?.();
            }
          });

          abortControllersRef.current.delete(controller);

          if (!mountedRef.current || generation !== runGenerationRef.current) {
            return;
          }

          if (
            pauseReasonRef.current !== "none" ||
            controller.signal.aborted ||
            !result.report.isComplete
          ) {
            if (!pass1CompletePersisted) {
              const toSave =
                result.report.plies.length > 0
                  ? result.report.plies
                  : [...evaluatedByPly.values()];
              persistPartialCheckpoint(latestGame.id, toSave);
            }
            return;
          }

          const deepVerifiedSet = new Set(result.deepVerifiedPlies);
          // Pass 1 already persisted all plies with `deepVerified = false`; upsert only the
          // Pass-2 verified plies (puzzles + caught-tactic `great` upgrades + missed replies)
          // when Pass 1 already persisted.
          const finalPliesToUpsert = pass1Persisted
            ? result.report.plies
                .filter((item) => deepVerifiedSet.has(item.ply))
                .map((item) => storedGamePlyEvalFromEvaluation(latestGame.id, item, true))
            : result.report.plies.map((item) =>
                storedGamePlyEvalFromEvaluation(
                  latestGame.id,
                  item,
                  deepVerifiedSet.has(item.ply)
                )
              );
          const storedPuzzles = store.completeGameAnalysis(latestGame.id, {
            plyEvals: finalPliesToUpsert,
            statusUpdate: {
              analysisCheckpointPly: result.report.checkpointPly,
              whiteAccuracy: result.report.whiteAccuracy,
              blackAccuracy: result.report.blackAccuracy
            },
            puzzles: result.puzzles,
            gameMeta: inferUserGameMetaFromStoredGame(latestGame, {})
          });
          autoEnrollRecommendedPuzzlesForGame(practiceService, latestGame.id);

          completedGameIdsRef.current.add(latestGame.id);
          completedGamesRef.current = completedGameIdsRef.current.size;
          gamesCompletedSinceSyncRef.current += 1;
          generatedPuzzlesRef.current += storedPuzzles.length;
          const displayIndex = Math.min(totalGames, completedGamesRef.current + 1);
          if (mountedRef.current) {
            lastUiProgressAtMsRef.current = Date.now();
            setState((current) => ({
              ...current,
              currentIndex: displayIndex,
              completedGames: completedGamesRef.current,
              generatedPuzzles: generatedPuzzlesRef.current
            }));
          }
          pushBackgroundProgress(
            displayIndex,
            totalGames,
            completedGamesRef.current,
            1,
            1,
            true
          );
          onGameUpdatedRef.current?.();
          const nowMs = Date.now();
          if (
            gamesCompletedSinceSyncRef.current >= SYNC_CHECKPOINT_FORCE_GAMES ||
            (gamesCompletedSinceSyncRef.current >= SYNC_CHECKPOINT_MIN_GAMES &&
              (lastSyncOpportunityAtMsRef.current === 0 ||
                nowMs - lastSyncOpportunityAtMsRef.current >= SYNC_CHECKPOINT_INTERVAL_MS))
          ) {
            flushSyncOpportunity("batch-checkpoint");
          }
        } catch (error) {
          abortControllersRef.current.delete(controller);
          if (!mountedRef.current || generation !== runGenerationRef.current) {
            return;
          }

          if (!pass1CompletePersisted) {
            persistPartialCheckpoint(latestGame.id, [...evaluatedByPly.values()]);
          }

          const isAbort =
            pauseReasonRef.current !== "none" ||
            controller.signal.aborted ||
            error instanceof EngineSearchAbortedError ||
            (error instanceof Error && error.name === "AbortError");
          if (isAbort) {
            return;
          }

          if (fatalErrorBox.value === null) {
            fatalErrorBox.value = {
              gameId: latestGame.id,
              index,
              ply: evaluatedByPly.size,
              message: error instanceof Error ? error.message : "engine_error"
            };
            abortAllActiveWorkers();
          }
          return;
        }
      }
    };

    const remainingCount = queueRef.current.reduce(
      (count, game) => count + (completedGameIdsRef.current.has(game.id) ? 0 : 1),
      0
    );
    const activeWorkerCount = Math.max(1, Math.min(workers.length, remainingCount));
    try {
      await Promise.all(
        workers.slice(0, activeWorkerCount).map((engine, slot) => runWorker(engine, slot))
      );
    } finally {
      unsubscribeBudget?.();
      wakeBudgetWaiters();
    }

    if (!mountedRef.current || generation !== runGenerationRef.current) {
      releaseBatchEnginesRef.current?.();
      return;
    }

    runningRef.current = false;
    abortControllersRef.current.clear();
    releaseBatchEnginesRef.current?.();
    void resolveHumanPolicy()?.unload();

    const fatalError = fatalErrorBox.value;
    if (fatalError !== null) {
      stopBackgroundSession();
      setState({
        status: "error",
        currentIndex: fatalError.index + 1,
        totalGames,
        currentGameId: fatalError.gameId,
        currentPly: fatalError.ply,
        totalPlies: 0,
        completedGames: completedGamesRef.current,
        generatedPuzzles: generatedPuzzlesRef.current,
        errorMessage: fatalError.message,
        pausedByBackground: false
      });
      return;
    }

    const finalPauseReason = pauseReasonRef.current as PauseReason;
    if (finalPauseReason === "cancel") {
      flushSyncOpportunity("batch-paused");
      stopBackgroundSession();
      queueRef.current = [];
      completedGameIdsRef.current.clear();
      nextClaimIndexRef.current = 0;
      pauseReasonRef.current = "none";
      pausedByBackgroundRef.current = false;
      pausedByInteractiveRef.current = false;
      setState(INITIAL_GAMES_BATCH_STATE);
      return;
    }

    if (finalPauseReason === "lock") {
      flushSyncOpportunity("batch-paused");
      // Keep the native BGContinuedProcessingTask alive (paused, NOT marked Done/failed)
      // so unlocking the device resumes analysis immediately even while staying in background.
      pausedByLockRef.current = true;
      pausedByBackgroundRef.current = true;
      pausedByInteractiveRef.current = false;
      pauseReasonRef.current = "none";
      setState((current) => ({
        ...current,
        status: "paused",
        completedGames: completedGamesRef.current,
        generatedPuzzles: generatedPuzzlesRef.current,
        pausedByBackground: true,
        pausedByInteractiveEngine: false
      }));
      return;
    }

    if (
      finalPauseReason === "user" ||
      finalPauseReason === "background" ||
      finalPauseReason === "interactive"
    ) {
      flushSyncOpportunity("batch-paused");
      stopBackgroundSession();
      const pausedByBackground = finalPauseReason === "background";
      const pausedByInteractiveEngine = finalPauseReason === "interactive";
      pausedByLockRef.current = false;
      pausedByBackgroundRef.current = pausedByBackground;
      pausedByInteractiveRef.current = pausedByInteractiveEngine;
      pauseReasonRef.current = "none";
      setState((current) => ({
        ...current,
        status: "paused",
        completedGames: completedGamesRef.current,
        generatedPuzzles: generatedPuzzlesRef.current,
        pausedByBackground,
        pausedByInteractiveEngine
      }));
      return;
    }

    pausedByLockRef.current = false;
    pausedByBackgroundRef.current = false;
    pausedByInteractiveRef.current = false;
    flushSyncOpportunity("batch-completed");
    finishBackgroundSession(completedGamesRef.current, generatedPuzzlesRef.current);
    setState({
      status: "completed",
      currentIndex: queueRef.current.length,
      totalGames: queueRef.current.length,
      currentGameId: null,
      currentPly: 0,
      totalPlies: 0,
      completedGames: completedGamesRef.current,
      generatedPuzzles: generatedPuzzlesRef.current,
      errorMessage: null,
      pausedByBackground: false,
      pausedByInteractiveEngine: false
    });
  }, [
    abortAllActiveWorkers,
    finishBackgroundSession,
    flushSyncOpportunity,
    persistPartialCheckpoint,
    practiceService,
    pushBackgroundProgress,
    resolveHumanPolicy,
    startBackgroundSession,
    stopBackgroundSession,
    store
  ]);

  const requestPause = useCallback(
    (reason: "user" | "background" | "lock" | "interactive"): void => {
      if (!runningRef.current) {
        return;
      }
      pauseReasonRef.current = reason;
      abortAllActiveWorkers();
    },
    [abortAllActiveWorkers]
  );

  const startBatch = useCallback(
    (games: readonly StoredImportedGame[]): void => {
      const targets = games.filter((game) => game.analysisStatus !== "complete");
      if (targets.length === 0) {
        return;
      }
      onBeforeStartOrResumeRef.current?.();
      abortAllActiveWorkers();
      stopBackgroundSession();
      runGenerationRef.current += 1;
      queueRef.current = [...targets];
      completedGameIdsRef.current.clear();
      nextClaimIndexRef.current = 0;
      completedGamesRef.current = 0;
      generatedPuzzlesRef.current = 0;
      pauseReasonRef.current = "none";
      pausedByLockRef.current = false;
      pausedByBackgroundRef.current = false;
      pausedByInteractiveRef.current = false;
      runningRef.current = true;
      void runQueue(runGenerationRef.current);
    },
    [abortAllActiveWorkers, runQueue, stopBackgroundSession]
  );

  const pause = useCallback((): void => {
    pausedByLockRef.current = false;
    pausedByBackgroundRef.current = false;
    pausedByInteractiveRef.current = false;
    if (runningRef.current) {
      requestPause("user");
      return;
    }
    stopBackgroundSession();
  }, [requestPause, stopBackgroundSession]);

  const resumeInternal = useCallback(
    (notifyPeer: boolean): void => {
      if (runningRef.current || completedGameIdsRef.current.size >= queueRef.current.length) {
        return;
      }
      if (notifyPeer) {
        onBeforeStartOrResumeRef.current?.();
      }
      runGenerationRef.current += 1;
      pauseReasonRef.current = "none";
      pausedByLockRef.current = false;
      pausedByBackgroundRef.current = false;
      pausedByInteractiveRef.current = false;
      runningRef.current = true;
      void runQueue(runGenerationRef.current);
    },
    [runQueue]
  );

  const resume = useCallback((): void => {
    resumeInternal(true);
  }, [resumeInternal]);

  const cancel = useCallback((): void => {
    pausedByLockRef.current = false;
    pausedByBackgroundRef.current = false;
    pausedByInteractiveRef.current = false;
    if (runningRef.current) {
      pauseReasonRef.current = "cancel";
      abortAllActiveWorkers();
      return;
    }
    stopBackgroundSession();
    releaseBatchEnginesRef.current?.();
    queueRef.current = [];
    completedGameIdsRef.current.clear();
    nextClaimIndexRef.current = 0;
    pauseReasonRef.current = "none";
    setState(INITIAL_GAMES_BATCH_STATE);
  }, [abortAllActiveWorkers, stopBackgroundSession]);

  const dismiss = useCallback((): void => {
    if (runningRef.current) {
      return;
    }
    stopBackgroundSession();
    queueRef.current = [];
    completedGameIdsRef.current.clear();
    nextClaimIndexRef.current = 0;
    pausedByLockRef.current = false;
    pausedByBackgroundRef.current = false;
    pausedByInteractiveRef.current = false;
    setState(INITIAL_GAMES_BATCH_STATE);
  }, [stopBackgroundSession]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const bridge = resolveBackgroundBridge();
    if (!bridge) {
      return;
    }
    return bridge.subscribe((event) => {
      const ownsWork =
        runningRef.current ||
        backgroundSessionActiveRef.current ||
        pausedByLockRef.current ||
        pausedByBackgroundRef.current;
      if (!ownsWork) {
        return;
      }
      if (event.type === "pause_requested") {
        pause();
      } else if (event.type === "cancel_requested") {
        cancel();
      } else if (event.type === "lock_paused") {
        pausedByLockRef.current = true;
        requestPause("lock");
      } else if (event.type === "unlock_resumed") {
        pausedByLockRef.current = false;
        if (pausedByBackgroundRef.current && !runningRef.current && !suspendedRef.current) {
          resumeInternal(false);
        }
      } else if (event.type === "expiration_warning") {
        pausedByLockRef.current = false;
        if (runningRef.current) {
          requestPause("background");
        } else {
          stopBackgroundSession();
        }
      }
    });
  }, [cancel, disabled, pause, requestPause, resolveBackgroundBridge, resumeInternal, stopBackgroundSession]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    if (suspended) {
      if (runningRef.current) {
        requestPause("interactive");
      }
      return;
    }
    if (pausedByInteractiveRef.current && !pausedByBackgroundRef.current) {
      if (resumeAfterSuspendDelayMs > 0) {
        const timer = setTimeout(() => {
          if (
            mountedRef.current &&
            pausedByInteractiveRef.current &&
            !pausedByBackgroundRef.current &&
            !suspendedRef.current
          ) {
            resumeInternal(false);
          }
        }, resumeAfterSuspendDelayMs);
        return () => {
          clearTimeout(timer);
        };
      }
      resumeInternal(false);
    }
  }, [disabled, requestPause, resumeAfterSuspendDelayMs, resumeInternal, suspended]);

  useEffect(() => {
    if (disabled) {
      return;
    }
    const handleAppStateChange = (nextAppState: AppStateStatus): void => {
      if (nextAppState === "background" && runningRef.current) {
        // Keep running when switching apps if Android Foreground Service, iOS 26+
        // BGContinuedProcessingTask, or iOS Tier-1 beginBackgroundTask is active.
        // Screen lock (iOS protectedDataWillBecomeUnavailable) or OS expiration emits
        // expiration_warning so the batch pauses cleanly and auto-resumes on return.
        if (!backgroundSessionActiveRef.current) {
          requestPause("background");
        }
      } else if (
        nextAppState === "active" &&
        pausedByBackgroundRef.current &&
        !suspendedRef.current
      ) {
        resumeInternal(false);
      }
    };
    const subscription = AppState.addEventListener("change", handleAppStateChange);
    return () => {
      subscription.remove();
    };
  }, [disabled, requestPause, resumeInternal]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      pauseReasonRef.current = "cancel";
      abortAllActiveWorkers();
      runningRef.current = false;
      releaseBatchEnginesRef.current?.();
      stopBackgroundSession();
      void defaultHumanPolicyRef.current?.unload();
    };
  }, [abortAllActiveWorkers, stopBackgroundSession]);

  return {
    state,
    startBatch,
    pause,
    resume,
    cancel,
    dismiss
  };
}
