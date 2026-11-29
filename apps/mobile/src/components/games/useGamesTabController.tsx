import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction
} from "react";
import {
  orderUserPuzzlesForPractice,
  UciEngineArbiter,
  type SprintState
} from "../../../../../packages/core/src/index.ts";
import {
  storedUserPuzzleToPuzzle,
  USER_GAME_RATING_KEY_PREFIX
} from "../../../../../packages/storage/src/game-review-store.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";
import type { ReviewEntry } from "../../backend/reviewEntry.ts";
import type { MobileBackTab } from "../../navigation/mobileBackContract.ts";
import type { MobilePlatformCapabilities } from "../../platform/mobilePlatformCapabilities.ts";
import { buildServiceReviewEntry } from "../practice/review/ReviewSession.tsx";
import type { GamesHubView, MyGamePuzzlesLaunchOptions } from "./GamesHubScreen.tsx";
import { useGamesBatchAnalysis } from "./useGamesBatchAnalysis.ts";

interface UseGamesTabControllerInput {
  captureLiveNowIso: () => string;
  initialGameReview?: {
    gameId: string;
    initialPly?: number;
  };
  openingInspectorOpen?: boolean;
  openingSnapshotLoading?: boolean;
  onBeforeStartOrResumeBatch?: () => void;
  onBatchSyncOpportunity?: (reason: "batch-checkpoint" | "batch-paused" | "batch-completed") => void;
  refreshState: () => void;
  reviewAnalysisOpen: boolean;
  service: PracticeService;
  setError: Dispatch<SetStateAction<string | null>>;
  setState: Dispatch<SetStateAction<SprintState | null>>;
  setTab: Dispatch<SetStateAction<MobileBackTab>>;
  state: SprintState | null;
  stockfish: MobilePlatformCapabilities["stockfish"];
  tab: MobileBackTab;
}

// Owns Games tab state, shared Stockfish engine arbiter lifecycle, batch
// analysis orchestration, Game Review routing, and My Game Puzzles sessions.
export function useGamesTabController({
  captureLiveNowIso,
  initialGameReview,
  openingInspectorOpen = false,
  openingSnapshotLoading = false,
  onBeforeStartOrResumeBatch,
  onBatchSyncOpportunity,
  refreshState,
  reviewAnalysisOpen,
  service,
  setError,
  setState,
  setTab,
  state,
  stockfish,
  tab
}: UseGamesTabControllerInput) {
  const [gamesImportModalOpen, setGamesImportModalOpen] = useState(false);
  const gamesHubViewRef = useRef<GamesHubView>("games");
  const [activeGameReviewId, setActiveGameReviewId] = useState<string | null>(
    initialGameReview?.gameId ?? null
  );
  const [activeGameReviewInitialPly, setActiveGameReviewInitialPly] = useState<number | null>(
    initialGameReview?.initialPly ?? null
  );
  const [gamePracticeEntries, setGamePracticeEntries] = useState<ReviewEntry[]>([]);
  const [gamePracticeInitialIndex, setGamePracticeInitialIndex] = useState<number>(0);
  const gamePracticeReturnTabRef = useRef<MobileBackTab>("games");
  const gameReviewArbiterRef = useRef<UciEngineArbiter | null>(null);
  const batchWorkerArbitersRef = useRef<UciEngineArbiter[]>([]);
  const batchWorkerOwnerRef = useRef<"games" | "openings" | null>(null);
  const maxActiveBatchWorkersRef = useRef<number>(4);
  const maxActiveBatchWorkerListenersRef = useRef<Set<(limit: number) => void>>(new Set());
  const getMaxActiveBatchWorkers = useCallback((): number => maxActiveBatchWorkersRef.current, []);
  const subscribeMaxActiveBatchWorkers = useCallback(
    (listener: (limit: number) => void): (() => void) => {
      maxActiveBatchWorkerListenersRef.current.add(listener);
      return () => {
        maxActiveBatchWorkerListenersRef.current.delete(listener);
      };
    },
    []
  );
  useEffect(() => {
    if (!stockfish.subscribeBatchLimit) {
      return;
    }
    return stockfish.subscribeBatchLimit((limit) => {
      const clamped = Math.max(1, Math.min(4, Math.floor(limit)));
      if (maxActiveBatchWorkersRef.current === clamped) {
        return;
      }
      maxActiveBatchWorkersRef.current = clamped;
      for (const listener of maxActiveBatchWorkerListenersRef.current) {
        listener(clamped);
      }
    });
  }, [stockfish]);
  const releaseBatchEnginesUnchecked = useCallback((): void => {
    const workers = batchWorkerArbitersRef.current;
    batchWorkerArbitersRef.current = [];
    batchWorkerOwnerRef.current = null;
    for (const worker of workers) {
      worker.terminate();
    }
  }, []);
  const releaseBatchEnginesFor = useCallback(
    (owner: "games" | "openings"): void => {
      if (batchWorkerOwnerRef.current !== owner) {
        return;
      }
      releaseBatchEnginesUnchecked();
    },
    [releaseBatchEnginesUnchecked]
  );
  useEffect(() => {
    return () => {
      releaseBatchEnginesUnchecked();
      gameReviewArbiterRef.current?.terminate();
      gameReviewArbiterRef.current = null;
    };
  }, [releaseBatchEnginesUnchecked]);
  const getSharedGameReviewArbiter = useCallback((): UciEngineArbiter | null => {
    if (gameReviewArbiterRef.current) {
      return gameReviewArbiterRef.current;
    }
    const transport = stockfish.createTransport();
    if (!transport) {
      return null;
    }
    gameReviewArbiterRef.current = new UciEngineArbiter(transport);
    return gameReviewArbiterRef.current;
  }, [stockfish]);
  const acquireBatchEnginesFor = useCallback(
    async (owner: "games" | "openings"): Promise<readonly UciEngineArbiter[]> => {
      if (!stockfish.createWorkerTransport || !stockfish.getRecommendedBatchWorkers) {
        const single = getSharedGameReviewArbiter();
        return single ? [single] : [];
      }
      const recommended = await stockfish.getRecommendedBatchWorkers().catch(() => 1);
      const workerCount = Math.max(1, Math.min(4, Math.floor(recommended)));
      maxActiveBatchWorkersRef.current = workerCount;
      if (workerCount <= 1) {
        const single = getSharedGameReviewArbiter();
        return single ? [single] : [];
      }
      batchWorkerOwnerRef.current = owner;
      if (batchWorkerArbitersRef.current.length === workerCount) {
        return batchWorkerArbitersRef.current;
      }
      releaseBatchEnginesUnchecked();
      batchWorkerOwnerRef.current = owner;
      const created: UciEngineArbiter[] = [];
      for (let workerId = 1; workerId <= workerCount; workerId += 1) {
        const workerTransport = stockfish.createWorkerTransport(workerId, {
          threads: 1,
          hashMb: 16
        });
        if (!workerTransport) {
          break;
        }
        created.push(
          new UciEngineArbiter(workerTransport, {
            defaultThreads: 1,
            initialThreads: 1
          })
        );
      }
      if (created.length === 0) {
        batchWorkerOwnerRef.current = null;
        const single = getSharedGameReviewArbiter();
        return single ? [single] : [];
      }
      batchWorkerArbitersRef.current = created;
      return created;
    },
    [getSharedGameReviewArbiter, releaseBatchEnginesUnchecked, stockfish]
  );
  const acquireBatchEngines = useCallback(
    () => acquireBatchEnginesFor("games"),
    [acquireBatchEnginesFor]
  );
  const releaseBatchEngines = useCallback(
    () => releaseBatchEnginesFor("games"),
    [releaseBatchEnginesFor]
  );
  const acquireOpeningEngines = useCallback(
    () => acquireBatchEnginesFor("openings"),
    [acquireBatchEnginesFor]
  );
  const releaseOpeningEngines = useCallback(
    () => releaseBatchEnginesFor("openings"),
    [releaseBatchEnginesFor]
  );
  const activeReviewGame = useMemo(
    () => (tab === "games" && activeGameReviewId !== null
      ? service.getImportedGame(activeGameReviewId) ?? null
      : null),
    [activeGameReviewId, service, tab]
  );
  function startMyGamePuzzlesSessionForOptions(
    options?: MyGamePuzzlesLaunchOptions
  ): void {
    setError(null);
    const kindFilter =
      options?.mode === "arrow_duel"
        ? "arrow_duel"
        : options?.mode === "standard"
          ? "line"
          : undefined;
    const rawStoredPuzzles = service.listDeduplicatedPracticePuzzles({
      ...(kindFilter ? { puzzleKind: kindFilter } : {}),
      ...(options?.gameId ? { gameId: options.gameId } : {}),
      ...(options?.timeClass ? { timeClass: options.timeClass } : {}),
      ...(options?.themes && options.themes.length > 0 ? { themes: options.themes } : {}),
      ...(options?.puzzleIds && options.puzzleIds.length > 0
        ? { puzzleIds: options.puzzleIds }
        : {})
    });
    const orderedPuzzles = orderUserPuzzlesForPractice(rawStoredPuzzles, {
      ...(options?.puzzleIds ? { puzzleIds: options.puzzleIds } : {}),
      gameOrderIds: options?.puzzleIds && options.puzzleIds.length > 0
        ? undefined
        : service.listImportedGames({ omitPgn: true }).map((game) => game.id)
    });
    if (orderedPuzzles.length === 0) {
      return;
    }
    const entries = orderedPuzzles.map((stored) => {
      const mode: "standard" | "arrow_duel" =
        stored.puzzleKind === "arrow_duel" ? "arrow_duel" : "standard";
      const puzzle = storedUserPuzzleToPuzzle(stored);
      return buildServiceReviewEntry(service, {
        puzzle,
        mode,
        ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:${mode}`,
        source: "history"
      });
    });
    const clampedIndex = Math.max(
      0,
      Math.min(options?.initialIndex ?? 0, entries.length - 1)
    );
    gamePracticeReturnTabRef.current = tab;
    setGamePracticeInitialIndex(clampedIndex);
    setGamePracticeEntries(entries);
    setTab("games");
  }
  function openUserGameSourceInReview(gameId: string): void {
    if (state?.status === "active") {
      try {
        service.pauseSprint(captureLiveNowIso());
      } catch {
        // Allow navigating back to the source game even if pause is unavailable.
      }
    }
    setState(null);
    setTab("games");
    setActiveGameReviewId(gameId);
  }
  const interactiveEngineActive =
    reviewAnalysisOpen ||
    (tab === "games" &&
      gamePracticeEntries.length === 0 &&
      (activeReviewGame !== null || openingInspectorOpen)) ||
    tab === "analysis";
  const interactiveStockfishActive =
    interactiveEngineActive ||
    (tab === "games" && gamePracticeEntries.length === 0 && openingSnapshotLoading);
  const gamesBatchAnalysis = useGamesBatchAnalysis({
    store: service.gameReviewStore,
    practiceService: service,
    getEngine: getSharedGameReviewArbiter,
    acquireBatchEngines,
    releaseBatchEngines,
    getMaxActiveWorkers: getMaxActiveBatchWorkers,
    subscribeMaxActiveWorkers: subscribeMaxActiveBatchWorkers,
    onGameUpdated: () => {
      refreshState();
    },
    ...(onBeforeStartOrResumeBatch ? { onBeforeStartOrResume: onBeforeStartOrResumeBatch } : {}),
    ...(onBatchSyncOpportunity ? { onSyncOpportunity: onBatchSyncOpportunity } : {}),
    suspended: interactiveStockfishActive,
    resumeAfterSuspendDelayMs: 350
  });

  function openGameReview(gameId: string, initialPly: number | null = null): void {
    setActiveGameReviewInitialPly(initialPly);
    setActiveGameReviewId(gameId);
  }

  function closeGameReview(): void {
    setActiveGameReviewId(null);
    setActiveGameReviewInitialPly(null);
  }

  function openGamePracticeSourceGame(gameId: string, gamePly?: number): void {
    setGamePracticeEntries([]);
    setActiveGameReviewInitialPly(gamePly ?? null);
    setActiveGameReviewId(gameId);
    setTab("games");
  }

  function exitGamePractice(): void {
    setGamePracticeEntries([]);
    setTab(gamePracticeReturnTabRef.current);
    refreshState();
  }

  function clearGamesActiveSurface(): void {
    setGamePracticeEntries([]);
    setActiveGameReviewId(null);
  }

  return {
    acquireOpeningEngines,
    activeGameReviewId,
    activeGameReviewInitialPly,
    activeReviewGame,
    clearGamesActiveSurface,
    closeGameReview,
    exitGamePractice,
    gamePracticeEntries,
    gamePracticeInitialIndex,
    gamesBatchAnalysis,
    gamesHubViewRef,
    gamesImportModalOpen,
    getMaxActiveBatchWorkers,
    getSharedGameReviewArbiter,
    interactiveEngineActive,
    interactiveStockfishActive,
    openGamePracticeSourceGame,
    openGameReview,
    openUserGameSourceInReview,
    releaseOpeningEngines,
    setActiveGameReviewId,
    setGamesImportModalOpen,
    startMyGamePuzzlesSessionForOptions,
    subscribeMaxActiveBatchWorkers
  };
}
