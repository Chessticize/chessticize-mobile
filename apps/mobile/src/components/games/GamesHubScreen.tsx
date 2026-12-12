import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type AppStateStatus
} from "react-native";
import {
  DEFAULT_MAX_REVIEW_ABOVE_USER_RATING,
  curatedPuzzleThemes,
  defaultOnboardingGuideProgress,
  diagnoseInGameWeaknesses,
  fenSideToMove,
  importChessComGames,
  importLichessGames,
  importPgnBatch,
  isWithinReviewDifficultyBand,
  normalizeGameRatingToPuzzleScale,
  selectRecommendedGamePuzzleIds,
  UciEngineArbiter,
  type GameColor,
  type GameImportHttpClient,
  type GamePlatform,
  type GameReviewEngine,
  type PuzzleExtractionEngine,
  type RepertoireColor,
  type RepertoireEvalTarget,
  type TacticalProfileTaskFamily
} from "../../../../../packages/core/src/index.ts";
import {
  DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES
} from "../../../../../packages/storage/src/practice-store.ts";
import type {
  OpeningRepertoireBuildProgress,
  OpeningRepertoireCohortFilter,
  OpeningRepertoireSnapshot,
  PracticeService
} from "../../../../../packages/storage/src/practice-service.ts";
import {
  isOpeningPuzzleId,
  type OpeningPuzzlesColorSummary,
  type StoredOpeningTriageDecision
} from "../../../../../packages/storage/src/opening-repertoire-store.ts";
import {
  USER_GAME_RATING_KEY_PREFIX,
  isOpeningPhaseUserPuzzle,
  puzzleDecisionFen,
  type GameListFilter,
  type LinkedGameAccount,
  type LinkedGameAccountPlatform,
  type StoredImportedGame,
  type StoredUserPuzzle
} from "../../../../../packages/storage/src/game-review-store.ts";
import type { AdaptiveLayout } from "../adaptivePracticeLayout.ts";
import type { MobileStockfishCapabilities } from "../../platform/mobilePlatformCapabilities.ts";
import { createPublicGameImportClient } from "../../platform/publicGameImportClient.ts";
import { makeStyles, useTheme } from "../../theme/index.ts";
import { useTranslation } from "../../i18n/index.ts";
import { arePracticeTestControlsEnabled } from "../../releaseConfig.ts";
import {
  AppText,
  Badge,
  Button,
  Icon,
  IconTile,
  Section,
  SegmentedControl
} from "../ui/index.tsx";
import { AppModal } from "../AppModal.tsx";
import { ContextualGuideCard } from "../ContextualGuideCard.tsx";
import { usePracticeViewport } from "../PracticeViewport.tsx";
import { SafeAreaModalBackdrop } from "../SafeAreaModalBackdrop.tsx";
import { CollapsibleRegion } from "../practice/shared/CollapsibleRegion.tsx";
import { FilterButton } from "../practice/shared/FilterButton.tsx";
import { FilterGlyph } from "../practice/shared/Glyphs.tsx";
import { customThemeLabel } from "../practice/shared/themeCatalog.ts";
import { ToolbarIconButton } from "../practice/shared/ToolbarIconButton.tsx";
import { BatchAnalysisBanner } from "./BatchAnalysisBanner.tsx";
import { ICloudSyncBanner } from "../sync/ICloudSyncBanner.tsx";
import type { ICloudSyncActivityState } from "../sync/iCloudSyncActivity.ts";
import { GamesImportModal, type GamesImportTab } from "./GamesImportModal.tsx";
import { InGameDiagnosisCard } from "./InGameDiagnosisCard.tsx";
import {
  AUTO_SYNC_STALE_MS,
  linkedAccountsNeedingAutoSync
} from "./useBackgroundGamesAutoSync.ts";
import {
  OpeningAnalysisBanner,
  OpeningsHubView,
  useOpeningNodeAnalysis,
  type OpeningNodeAnalysisController,
  type OpeningNodeAnalysisState,
  type OpeningNodeSelection,
  type OpeningsHubUiState
} from "../openings/index.tsx";
import {
  GAMES_STATUS_FILTERS,
  GAMES_TIME_CLASS_FILTERS,
  gameImportErrorMessage,
  gameOpponentForUser,
  gameOutcomeForUser,
  gamePlatformLabel,
  gameRelativeDateLabel,
  gameResultLabel,
  gameResultShortLabel,
  gameTimeClassLabel,
  gameOpeningLabel,
  gameUserAccuracy,
  matchesGamesTimeClassFilter,
  type GamesStatusFilter,
  type GamesTimeClassFilter
} from "./gamesPresentation.ts";
import {
  useGamesBatchAnalysis,
  type GamesBatchAnalysisController,
  type GamesBatchAnalysisState
} from "./useGamesBatchAnalysis.ts";
import { useUserPuzzleDifficultyBackfill } from "./useUserPuzzleDifficultyBackfill.ts";

export interface MyGamePuzzlesLaunchOptions {
  mode?: "standard" | "arrow_duel";
  timeClass?: string;
  themes?: string[];
  gameId?: string;
  puzzleIds?: string[];
  initialIndex?: number;
}

function buildGamesSqlFilter(
  accountFilter: string,
  timeClassFilter: GamesTimeClassFilter,
  statusFilter: GamesStatusFilter
): Omit<GameListFilter, "limit" | "offset" | "omitPgn"> {
  const filter: Omit<GameListFilter, "limit" | "offset" | "omitPgn"> = {};
  if (accountFilter === "pgn") {
    filter.platform = "pgn";
  } else if (accountFilter === "maia") {
    filter.platform = "maia";
  } else if (accountFilter !== "all") {
    const colonIdx = accountFilter.indexOf(":");
    if (colonIdx > 0) {
      filter.platform = accountFilter.slice(0, colonIdx) as GamePlatform;
      filter.username = accountFilter.slice(colonIdx + 1);
    }
  }
  if (timeClassFilter === "bullet") {
    filter.timeClasses = ["bullet", "ultraBullet"];
  } else if (timeClassFilter === "classical") {
    filter.timeClasses = ["classical", "daily", "correspondence"];
  } else if (timeClassFilter !== "all") {
    filter.timeClass = timeClassFilter;
  }
  if (statusFilter !== "all") {
    filter.analysisStatus = statusFilter;
  }
  return filter;
}

export { AUTO_SYNC_STALE_MS, linkedAccountsNeedingAutoSync };

const GAMES_PAGE_SIZE = 20;
const PUZZLES_PAGE_SIZE = 20;

export type GamesHubView = "games" | "openings" | "puzzles";

export interface GamesHubScreenProps {
  service: PracticeService;
  adaptiveLayout?: AdaptiveLayout;
  httpClient?: GameImportHttpClient;
  analysisEngine?: (GameReviewEngine & PuzzleExtractionEngine) | null;
  stockfish?: MobileStockfishCapabilities;
  nowMs?: number;
  getNowMs?: () => number;
  onOpenGameReview: (gameId: string) => void;
  onPracticeMyGamePuzzles?: (options?: MyGamePuzzlesLaunchOptions) => void;
  onPracticeBlindspotFocusedRun?: (request: {
    theme: string;
    taskFamily: TacticalProfileTaskFamily;
    preferRecognitionMix: boolean;
  }) => void;
  onPlayWithMaia?: () => void;
  onOpenOpeningNode?: (selection: OpeningNodeSelection) => void;
  hubView?: GamesHubView;
  initialHubView?: GamesHubView;
  onHubViewChange?: (view: GamesHubView) => void;
  openingColor?: RepertoireColor;
  initialOpeningColor?: RepertoireColor;
  onOpeningColorChange?: (color: RepertoireColor) => void;
  openingsUiState?: OpeningsHubUiState;
  onOpeningsUiStateChange?: (next: OpeningsHubUiState) => void;
  initialVisibleGamesLimit?: number;
  onVisibleGamesLimitChange?: (next: number) => void;
  openingController?: OpeningNodeAnalysisController;
  openingLoadError?: string | null;
  openingLoadProgress?: OpeningRepertoireBuildProgress | null;
  openingSnapshot?: OpeningRepertoireSnapshot | null;
  openingTriageDecisions?: readonly StoredOpeningTriageDecision[];
  onRestoreOpeningTriage?: (params: {
    color: RepertoireColor;
    fenKey: string;
    moveUci?: string;
  }) => void;
  onRetryOpeningLoad?: () => void;
  onOpeningCohortFilterChange?: (filter: OpeningRepertoireCohortFilter) => void;
  openingAnalysisStateOverride?: OpeningNodeAnalysisState;
  importModalVisible?: boolean;
  onImportModalVisibleChange?: (visible: boolean) => void;
  initialImportTab?: GamesImportTab;
  initialError?: string | null;
  initialBatchState?: GamesBatchAnalysisState;
  batchController?: GamesBatchAnalysisController;
  autoSyncOnMount?: boolean;
  autoSyncStaleMs?: number;
  devToolsEnabled?: boolean;
  /** Optional external revision counter (e.g. bumped when iCloud sync finishes) that reloads GamesHub lists. */
  syncRevision?: number;
  /** True while an iCloud sync pass is actively running (used for empty-state loading hint). */
  iCloudSyncInProgress?: boolean;
  /** Transient iCloud sync banner state (syncing/arrived/error). Hidden when idle. */
  iCloudSyncActivity?: ICloudSyncActivityState;
  /** Triggers an immediate iCloud sync when the user taps Refresh or Retry in Games. */
  onSyncICloud?: () => void | Promise<unknown>;
  onDismissICloudSyncActivity?: () => void;
  onOpenSettings?: () => void;
  onStoreMutated?: () => void;
  /** Called after discrete user mutations (delete, unlink, import, review enrollment) so iCloud sync can push promptly. */
  onSyncOpportunity?: (
    reason: "games-imported" | "games-deleted" | "account-unlinked" | "review-updated"
  ) => void;
}

export function GamesHubScreen({
  service,
  adaptiveLayout,
  httpClient,
  analysisEngine,
  stockfish,
  nowMs: nowMsProp,
  getNowMs,
  onOpenGameReview,
  onPracticeMyGamePuzzles,
  onPracticeBlindspotFocusedRun,
  onPlayWithMaia,
  onOpenOpeningNode,
  hubView: controlledHubView,
  initialHubView = "games",
  onHubViewChange,
  openingColor,
  initialOpeningColor = "w",
  onOpeningColorChange,
  openingsUiState,
  onOpeningsUiStateChange,
  initialVisibleGamesLimit,
  onVisibleGamesLimitChange,
  openingController,
  openingLoadError = null,
  openingLoadProgress = null,
  openingSnapshot: externalOpeningSnapshot,
  openingTriageDecisions,
  onRestoreOpeningTriage,
  onRetryOpeningLoad,
  onOpeningCohortFilterChange,
  openingAnalysisStateOverride,
  importModalVisible,
  onImportModalVisibleChange,
  initialImportTab = "chess_com",
  initialError = null,
  initialBatchState,
  batchController,
  autoSyncOnMount = false,
  autoSyncStaleMs,
  devToolsEnabled = arePracticeTestControlsEnabled(),
  syncRevision,
  iCloudSyncInProgress = false,
  iCloudSyncActivity,
  onSyncICloud,
  onDismissICloudSyncActivity,
  onOpenSettings,
  onStoreMutated,
  onSyncOpportunity
}: GamesHubScreenProps): React.JSX.Element {
  const nowMs = nowMsProp ?? Date.now();
  const resolveNowMs = useCallback((): number => {
    if (getNowMs) {
      return getNowMs();
    }
    if (nowMsProp !== undefined) {
      return nowMsProp;
    }
    return Date.now();
  }, [getNowMs, nowMsProp]);
  const styles = useStyles();
  const theme = useTheme();
  const { locale, t } = useTranslation();
  const viewport = usePracticeViewport();
  const usesWideContent =
    adaptiveLayout?.usesWideContent ??
    (viewport.width >= 860 && (viewport.fontScale ?? 1) < 1.5);

  const [revision, setRevision] = useState(0);
  const lastSyncRevisionRef = useRef(syncRevision);
  useEffect(() => {
    if (syncRevision !== undefined && syncRevision !== lastSyncRevisionRef.current) {
      lastSyncRevisionRef.current = syncRevision;
      setRevision((current) => current + 1);
    }
  }, [syncRevision]);
  const [internalHubView, setInternalHubView] = useState<GamesHubView>(initialHubView);
  const hubView = controlledHubView ?? internalHubView;
  const setHubView = useCallback(
    (next: GamesHubView): void => {
      if (controlledHubView === undefined) {
        setInternalHubView(next);
      }
      onHubViewChange?.(next);
    },
    [controlledHubView, onHubViewChange]
  );
  const [filtersExpandedByView, setFiltersExpandedByView] = useState<
    Record<GamesHubView, boolean>
  >({
    games: false,
    openings: false,
    puzzles: false
  });
  const [accountFilterByView, setAccountFilterByView] = useState<
    Record<GamesHubView, string>
  >({
    games: "all",
    openings: "all",
    puzzles: "all"
  });
  const [statusFilter, setStatusFilter] = useState<GamesStatusFilter>("all");
  const [timeClassFilterByView, setTimeClassFilterByView] = useState<
    Record<GamesHubView, GamesTimeClassFilter>
  >({
    games: "all",
    openings: "all",
    puzzles: "all"
  });
  const [puzzlePhaseFilter, setPuzzlePhaseFilter] = useState<"all" | "opening">("all");
  const [puzzleColorFilter, setPuzzleColorFilter] = useState<"all" | RepertoireColor>("all");
  const [puzzleKindFilter, setPuzzleKindFilter] = useState<"all" | "arrow_duel" | "line">("all");
  const [puzzleDifficultyFilter, setPuzzleDifficultyFilter] = useState<
    "all" | "at_level" | "stretch"
  >("all");
  const [puzzleThemeFilter, setPuzzleThemeFilter] = useState<string>("all");
  const [visibleGamesLimit, setVisibleGamesLimitState] = useState<number>(
    Math.max(GAMES_PAGE_SIZE, initialVisibleGamesLimit ?? GAMES_PAGE_SIZE)
  );
  const setVisibleGamesLimit = useCallback(
    (updater: number | ((prev: number) => number)): void => {
      setVisibleGamesLimitState((prev) => {
        const next = typeof updater === "function" ? updater(prev) : updater;
        onVisibleGamesLimitChange?.(next);
        return next;
      });
    },
    [onVisibleGamesLimitChange]
  );
  const [visiblePuzzlesLimit, setVisiblePuzzlesLimit] = useState<number>(PUZZLES_PAGE_SIZE);
  const [internalModalOpen, setInternalModalOpen] = useState(false);
  const [olderPickerOpen, setOlderPickerOpen] = useState(false);
  const [modalInitialTab, setModalInitialTab] = useState<GamesImportTab>(initialImportTab);
  const [syncing, setSyncing] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hubError, setHubError] = useState<string | null>(initialError);
  const [modalError, setModalError] = useState<string | null>(null);
  const [modalStatus, setModalStatus] = useState<string | null>(null);
  const [recommendedInfoOpen, setRecommendedInfoOpen] = useState(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedGameIds, setSelectedGameIds] = useState<ReadonlySet<string>>(() => new Set());
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);

  const modalOpen = importModalVisible ?? internalModalOpen;
  const setModalOpen = useCallback(
    (next: boolean): void => {
      if (onImportModalVisibleChange) {
        onImportModalVisibleChange(next);
      } else {
        setInternalModalOpen(next);
      }
    },
    [onImportModalVisibleChange]
  );

  const refreshPuzzlesOnly = useCallback((): void => {
    setRevision((current) => current + 1);
  }, []);

  const refreshHub = useCallback((): void => {
    setRevision((current) => current + 1);
    onStoreMutated?.();
  }, [onStoreMutated]);

  const arbiterRef = useRef<UciEngineArbiter | null>(null);
  const defaultHttpClientRef = useRef<GameImportHttpClient | null>(null);

  const resolveHttpClient = useCallback((): GameImportHttpClient => {
    if (httpClient) {
      return httpClient;
    }
    defaultHttpClientRef.current ??= createPublicGameImportClient();
    return defaultHttpClientRef.current;
  }, [httpClient]);

  const resolveAnalysisEngine = useCallback((): (GameReviewEngine & PuzzleExtractionEngine) | null => {
    if (analysisEngine !== undefined) {
      return analysisEngine;
    }
    if (arbiterRef.current) {
      return arbiterRef.current;
    }
    const transport = stockfish?.createTransport() ?? null;
    if (!transport) {
      return null;
    }
    arbiterRef.current = new UciEngineArbiter(transport);
    return arbiterRef.current;
  }, [analysisEngine, stockfish]);

  useEffect(() => {
    return () => {
      arbiterRef.current?.terminate();
      arbiterRef.current = null;
    };
  }, []);

  const pauseLocalOpeningAnalysisRef = useRef<(() => void) | null>(null);
  const localBatch = useGamesBatchAnalysis({
    store: service.gameReviewStore,
    practiceService: service,
    getEngine: resolveAnalysisEngine,
    onGameUpdated: refreshHub,
    onBeforeStartOrResume: () => pauseLocalOpeningAnalysisRef.current?.(),
    disabled: Boolean(batchController),
    ...(initialBatchState ? { initialState: initialBatchState } : {})
  });
  const batch = batchController ?? localBatch;

  const batchCompleted = batch.state.status === "completed";
  // Decouple Games/Puzzles SQLite refreshes from background batch checkpoints while viewing
  // Openings so tapping or browsing Openings while Games Batch Analysis runs causes 0 re-scans!
  // Freeze the previous tick rather than resetting to 0 so the transition into Openings itself
  // does not invalidate `hubSummary` and execute synchronous SQLite queries during tab switch.
  const frozenBatchTickRef = useRef(batch.state.completedGames);
  const frozenBatchCompletedRef = useRef(batchCompleted);
  if (hubView !== "openings") {
    frozenBatchTickRef.current = batch.state.completedGames;
    frozenBatchCompletedRef.current = batchCompleted;
  }
  const gamesBatchTick = frozenBatchTickRef.current;
  const gamesBatchCompletedTick = frozenBatchCompletedRef.current;

  const hubSummary = useMemo(() => {
    void revision;
    void gamesBatchTick;
    void gamesBatchCompletedTick;
    const gamesSummary = service.getImportedGamesSummary();
    const linkedAccounts = service.listLinkedAccounts();
    const userPuzzleCount =
      service.countUserPuzzles() + service.countOpeningPuzzles();
    return { gamesSummary, linkedAccounts, userPuzzleCount };
  }, [gamesBatchCompletedTick, gamesBatchTick, revision, service]);

  const effectiveHubView: GamesHubView =
    hubView === "puzzles" && hubSummary.userPuzzleCount === 0
      ? "games"
      : hubSummary.gamesSummary.totalCount === 0
        ? "games"
        : hubView;

  const filtersExpanded = filtersExpandedByView[effectiveHubView];
  const setFiltersExpanded = useCallback(
    (updater: boolean | ((prev: boolean) => boolean)): void => {
      setFiltersExpandedByView((current) => {
        const prev = current[effectiveHubView];
        const next = typeof updater === "function" ? updater(prev) : updater;
        if (next === prev) {
          return current;
        }
        return { ...current, [effectiveHubView]: next };
      });
    },
    [effectiveHubView]
  );
  const setAccountFilter = useCallback(
    (next: string): void => {
      setAccountFilterByView((current) =>
        current[effectiveHubView] === next
          ? current
          : { ...current, [effectiveHubView]: next }
      );
    },
    [effectiveHubView]
  );
  const setTimeClassFilter = useCallback(
    (next: GamesTimeClassFilter): void => {
      setTimeClassFilterByView((current) =>
        current[effectiveHubView] === next
          ? current
          : { ...current, [effectiveHubView]: next }
      );
    },
    [effectiveHubView]
  );

  const snapshot = useMemo(() => {
    void revision;
    void gamesBatchTick;
    void gamesBatchCompletedTick;
    // Only the Puzzles sub-view needs the full analyzedGames + userPuzzles scan during render.
    // Both Games (paginated 20 rows + deferred diagnosis) and Openings skip these full-corpus reads!
    if (effectiveHubView !== "puzzles" || hubSummary.gamesSummary.totalCount === 0) {
      return {
        gamesSummary: hubSummary.gamesSummary,
        analyzedGames: [] as StoredImportedGame[],
        gameById: new Map<string, StoredImportedGame>(),
        linkedAccounts: hubSummary.linkedAccounts,
        orderedUserPuzzles: [] as StoredUserPuzzle[],
        effectiveBenchmarkRating: undefined as number | undefined,
        userPuzzleCount: hubSummary.userPuzzleCount
      };
    }
    const analyzedGames = service.listImportedGames({ analysisStatus: "analyzed", omitPgn: true });
    const userPuzzles = service.listDeduplicatedPracticePuzzles();
    const gameById = new Map<string, StoredImportedGame>();
    const gameOrderById = new Map<string, number>();
    analyzedGames.forEach((game, index) => {
      gameById.set(game.id, game);
      gameOrderById.set(game.id, index);
    });
    // Fallback lookup only for any puzzle referencing a non-analyzed game (rare).
    for (const puzzle of userPuzzles) {
      if (!isOpeningPuzzleId(puzzle.id) && !gameById.has(puzzle.gameId)) {
        const fetched = service.getImportedGame(puzzle.gameId);
        if (fetched) {
          gameById.set(fetched.id, fetched);
          gameOrderById.set(fetched.id, gameOrderById.size);
        }
      }
    }
    const orderedUserPuzzles = [...userPuzzles].sort((left, right) => {
      const leftOrder = gameOrderById.get(left.gameId) ?? Number.MAX_SAFE_INTEGER;
      const rightOrder = gameOrderById.get(right.gameId) ?? Number.MAX_SAFE_INTEGER;
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
      return left.gamePly - right.gamePly || left.id.localeCompare(right.id);
    });
    const effectiveBenchmarkRating = service.getEffectiveReviewBenchmarkRating();
    return {
      gamesSummary: hubSummary.gamesSummary,
      analyzedGames,
      gameById,
      linkedAccounts: hubSummary.linkedAccounts,
      orderedUserPuzzles,
      effectiveBenchmarkRating,
      userPuzzleCount: userPuzzles.length
    };
  }, [
    effectiveHubView,
    gamesBatchCompletedTick,
    gamesBatchTick,
    hubSummary,
    revision,
    service
  ]);

  const availableAccountFilters = useMemo(() => {
    const byKey = new Map<string, { key: string; label: string }>();
    for (const account of snapshot.linkedAccounts) {
      const key = `${account.platform}:${account.username.toLowerCase()}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          key,
          label: `${gamePlatformLabel(account.platform, locale)} · ${account.username}`
        });
      }
    }
    for (const entry of snapshot.gamesSummary.distinctAccounts) {
      if (entry.platform === "pgn") {
        if (!byKey.has("pgn")) {
          byKey.set("pgn", { key: "pgn", label: "PGN" });
        }
      } else if (entry.platform === "maia") {
        if (!byKey.has("maia")) {
          byKey.set("maia", { key: "maia", label: "Maia" });
        }
      } else if (entry.username) {
        const key = `${entry.platform}:${entry.username.toLowerCase()}`;
        if (!byKey.has(key)) {
          byKey.set(key, {
            key,
            label: `${gamePlatformLabel(entry.platform, locale)} · ${entry.username}`
          });
        }
      }
    }
    return [...byKey.values()];
  }, [locale, snapshot.gamesSummary.distinctAccounts, snapshot.linkedAccounts]);

  const resolveAccountFilter = useCallback(
    (raw: string): string =>
      raw === "all" || availableAccountFilters.some((item) => item.key === raw)
        ? raw
        : "all",
    [availableAccountFilters]
  );

  const effectiveGamesAccountFilter = resolveAccountFilter(accountFilterByView.games);
  const effectiveOpeningsAccountFilter = resolveAccountFilter(accountFilterByView.openings);
  const effectivePuzzlesAccountFilter = resolveAccountFilter(accountFilterByView.puzzles);
  const effectiveAccountFilter = resolveAccountFilter(accountFilterByView[effectiveHubView]);

  const availableTimeClassFilters = useMemo(() => {
    const present = new Set(snapshot.gamesSummary.distinctTimeClasses);
    return GAMES_TIME_CLASS_FILTERS.filter((filter) => {
      if (filter === "all") return true;
      if (filter === "bullet") {
        return present.has("bullet") || present.has("ultrabullet");
      }
      if (filter === "classical") {
        return (
          present.has("classical") ||
          present.has("daily") ||
          present.has("correspondence")
        );
      }
      return present.has(filter);
    });
  }, [snapshot.gamesSummary.distinctTimeClasses]);

  const resolveTimeClassFilter = useCallback(
    (raw: GamesTimeClassFilter): GamesTimeClassFilter =>
      availableTimeClassFilters.includes(raw) ? raw : "all",
    [availableTimeClassFilters]
  );

  const effectiveGamesTimeClassFilter = resolveTimeClassFilter(timeClassFilterByView.games);
  const effectiveOpeningsTimeClassFilter = resolveTimeClassFilter(timeClassFilterByView.openings);
  const effectivePuzzlesTimeClassFilter = resolveTimeClassFilter(timeClassFilterByView.puzzles);
  const effectiveTimeClassFilter = resolveTimeClassFilter(timeClassFilterByView[effectiveHubView]);

  const matchesPuzzleAccountFilter = useCallback(
    (game: StoredImportedGame | undefined): boolean => {
      if (effectivePuzzlesAccountFilter === "all") {
        return true;
      }
      if (!game) {
        return false;
      }
      if (effectivePuzzlesAccountFilter === "pgn") {
        return game.platform === "pgn";
      }
      if (effectivePuzzlesAccountFilter === "maia") {
        return game.platform === "maia";
      }
      const key = `${game.platform}:${(game.username ?? "").toLowerCase()}`;
      return key === effectivePuzzlesAccountFilter;
    },
    [effectivePuzzlesAccountFilter]
  );

  const activeGamesSqlFilter = useMemo(
    () =>
      buildGamesSqlFilter(
        effectiveGamesAccountFilter,
        effectiveGamesTimeClassFilter,
        statusFilter
      ),
    [effectiveGamesAccountFilter, effectiveGamesTimeClassFilter, statusFilter]
  );

  const puzzlesInGameScope = useMemo(
    () =>
      snapshot.orderedUserPuzzles.filter((puzzle) => {
        if (isOpeningPuzzleId(puzzle.id)) {
          if (effectivePuzzlesTimeClassFilter !== "all") {
            return false;
          }
          if (effectivePuzzlesAccountFilter === "all") {
            return true;
          }
          const sourceGame = snapshot.gameById.get(puzzle.gameId);
          return sourceGame ? matchesPuzzleAccountFilter(sourceGame) : false;
        }
        const sourceGame = snapshot.gameById.get(puzzle.gameId);
        if (!matchesPuzzleAccountFilter(sourceGame)) {
          return false;
        }
        const puzzleTimeClass = puzzle.timeClass ?? sourceGame?.timeClass ?? "other";
        return matchesGamesTimeClassFilter(puzzleTimeClass, effectivePuzzlesTimeClassFilter);
      }),
    [
      effectivePuzzlesAccountFilter,
      effectivePuzzlesTimeClassFilter,
      matchesPuzzleAccountFilter,
      snapshot.gameById,
      snapshot.orderedUserPuzzles
    ]
  );

  const hasOpeningPuzzlesInScope = useMemo(() => {
    if (effectiveHubView !== "puzzles") {
      return false;
    }
    return puzzlesInGameScope.some(
      (puzzle) => isOpeningPuzzleId(puzzle.id) || isOpeningPhaseUserPuzzle(puzzle)
    );
  }, [effectiveHubView, puzzlesInGameScope]);

  const effectivePuzzlePhaseFilter: "all" | "opening" =
    hasOpeningPuzzlesInScope ? puzzlePhaseFilter : "all";

  const hasBothPuzzleColorsInScope = useMemo(() => {
    if (effectiveHubView !== "puzzles") {
      return false;
    }
    let hasWhite = false;
    let hasBlack = false;
    for (const puzzle of puzzlesInGameScope) {
      const color = fenSideToMove(puzzleDecisionFen(puzzle));
      if (color === "w") {
        hasWhite = true;
      } else {
        hasBlack = true;
      }
      if (hasWhite && hasBlack) {
        return true;
      }
    }
    return false;
  }, [effectiveHubView, puzzlesInGameScope]);

  const effectivePuzzleColorFilter: "all" | RepertoireColor =
    hasBothPuzzleColorsInScope || puzzleColorFilter !== "all" ? puzzleColorFilter : "all";

  const hasBothPuzzleKindsInScope = useMemo(() => {
    if (effectiveHubView !== "puzzles") {
      return false;
    }
    let hasArrow = false;
    let hasLine = false;
    for (const puzzle of puzzlesInGameScope) {
      if (puzzle.puzzleKind === "arrow_duel") {
        hasArrow = true;
      } else {
        hasLine = true;
      }
      if (hasArrow && hasLine) {
        return true;
      }
    }
    return false;
  }, [effectiveHubView, puzzlesInGameScope]);

  const effectivePuzzleKindFilter: "all" | "arrow_duel" | "line" =
    hasBothPuzzleKindsInScope ? puzzleKindFilter : "all";

  const availablePuzzleThemes = useMemo(() => {
    if (effectiveHubView !== "puzzles") {
      return [] as Array<{ themeId: string; count: number }>;
    }
    const counts = new Map<string, number>();
    for (const puzzle of puzzlesInGameScope) {
      if (
        effectivePuzzlePhaseFilter === "opening" &&
        !isOpeningPuzzleId(puzzle.id) &&
        !isOpeningPhaseUserPuzzle(puzzle)
      ) {
        continue;
      }
      if (
        effectivePuzzleColorFilter !== "all" &&
        fenSideToMove(puzzleDecisionFen(puzzle)) !== effectivePuzzleColorFilter
      ) {
        continue;
      }
      if (
        effectivePuzzleKindFilter !== "all" &&
        puzzle.puzzleKind !== effectivePuzzleKindFilter
      ) {
        continue;
      }
      for (const themeId of curatedPuzzleThemes(puzzle.themes)) {
        counts.set(themeId, (counts.get(themeId) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([themeId, count]) => ({ themeId, count }))
      .sort((left, right) => right.count - left.count || left.themeId.localeCompare(right.themeId));
  }, [
    effectiveHubView,
    effectivePuzzleColorFilter,
    effectivePuzzleKindFilter,
    effectivePuzzlePhaseFilter,
    puzzlesInGameScope
  ]);

  const effectivePuzzleThemeFilter =
    puzzleThemeFilter === "all" ||
    availablePuzzleThemes.some((item) => item.themeId === puzzleThemeFilter)
      ? puzzleThemeFilter
      : "all";

  const resolvePuzzleBenchmarkRating = useCallback(
    (gameId: string): number | undefined => {
      const sourceGame = snapshot.gameById.get(gameId);
      const rawGameRating = sourceGame
        ? sourceGame.userColor === "w"
          ? sourceGame.white.rating
          : sourceGame.black.rating
        : undefined;
      const calibratedGameRating =
        sourceGame && typeof rawGameRating === "number" && Number.isFinite(rawGameRating)
          ? normalizeGameRatingToPuzzleScale(rawGameRating, sourceGame.platform, sourceGame.timeClass)
          : undefined;
      if (calibratedGameRating === undefined) {
        return snapshot.effectiveBenchmarkRating;
      }
      if (snapshot.effectiveBenchmarkRating === undefined) {
        return calibratedGameRating;
      }
      return Math.max(snapshot.effectiveBenchmarkRating, calibratedGameRating);
    },
    [snapshot.effectiveBenchmarkRating, snapshot.gameById]
  );

  const isPuzzleWithinReviewBand = useCallback(
    (puzzle: StoredUserPuzzle): boolean => {
      if (!puzzle.ratingSource || puzzle.ratingSource === "game_anchor") {
        return true;
      }
      return isWithinReviewDifficultyBand(
        puzzle.rating,
        resolvePuzzleBenchmarkRating(puzzle.gameId),
        undefined,
        puzzle.ratingSource
      );
    },
    [resolvePuzzleBenchmarkRating]
  );

  const hasDifficultySplitInScope = useMemo(() => {
    if (effectiveHubView !== "puzzles") {
      return false;
    }
    let hasWithin = false;
    let hasStretch = false;
    for (const puzzle of puzzlesInGameScope) {
      if (isPuzzleWithinReviewBand(puzzle)) {
        hasWithin = true;
      } else {
        hasStretch = true;
      }
      if (hasWithin && hasStretch) {
        return true;
      }
    }
    return false;
  }, [effectiveHubView, isPuzzleWithinReviewBand, puzzlesInGameScope]);

  const effectivePuzzleDifficultyFilter: "all" | "at_level" | "stretch" =
    hasDifficultySplitInScope ? puzzleDifficultyFilter : "all";

  const filteredOrderedUserPuzzles = useMemo(() => {
    if (effectiveHubView !== "puzzles") {
      return [] as StoredUserPuzzle[];
    }
    return puzzlesInGameScope.filter((puzzle) => {
      if (
        effectivePuzzlePhaseFilter === "opening" &&
        !isOpeningPuzzleId(puzzle.id) &&
        !isOpeningPhaseUserPuzzle(puzzle)
      ) {
        return false;
      }
      if (
        effectivePuzzleColorFilter !== "all" &&
        fenSideToMove(puzzleDecisionFen(puzzle)) !== effectivePuzzleColorFilter
      ) {
        return false;
      }
      if (
        effectivePuzzleKindFilter !== "all" &&
        puzzle.puzzleKind !== effectivePuzzleKindFilter
      ) {
        return false;
      }
      if (
        effectivePuzzleDifficultyFilter === "at_level" &&
        !isPuzzleWithinReviewBand(puzzle)
      ) {
        return false;
      }
      if (
        effectivePuzzleDifficultyFilter === "stretch" &&
        isPuzzleWithinReviewBand(puzzle)
      ) {
        return false;
      }
      if (
        effectivePuzzleThemeFilter !== "all" &&
        !curatedPuzzleThemes(puzzle.themes).includes(effectivePuzzleThemeFilter)
      ) {
        return false;
      }
      return true;
    });
  }, [
    effectiveHubView,
    effectivePuzzleColorFilter,
    effectivePuzzleDifficultyFilter,
    effectivePuzzleKindFilter,
    effectivePuzzlePhaseFilter,
    effectivePuzzleThemeFilter,
    isPuzzleWithinReviewBand,
    puzzlesInGameScope
  ]);

  // Defer review_queue + removal lookups until the Puzzles sub-view is actually active.
  const puzzlesReviewState = useMemo(() => {
    void revision;
    void batch.state.completedGames;
    void batchCompleted;
    if (effectiveHubView !== "puzzles") {
      return {
        enrolledPuzzleIds: new Set<string>(),
        removedPuzzleIds: new Set<string>()
      };
    }
    const enrolledKeySet = new Set<string>();
    for (const review of service.listReviewQueue()) {
      enrolledKeySet.add(`${review.puzzleId}|${review.mode}|${review.ratingKey}`);
    }
    const enrolledPuzzleIds = new Set<string>();
    for (const puzzle of snapshot.orderedUserPuzzles) {
      const mode = puzzle.puzzleKind === "arrow_duel" ? "arrow_duel" : "standard";
      const key = `${puzzle.id}|${mode}|${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:${mode}`;
      if (enrolledKeySet.has(key)) {
        enrolledPuzzleIds.add(puzzle.id);
      }
    }
    const removedPuzzleIds = service.listRemovedReviewPuzzleIds();
    return { enrolledPuzzleIds, removedPuzzleIds };
  }, [
    batch.state.completedGames,
    batchCompleted,
    effectiveHubView,
    revision,
    service,
    snapshot.orderedUserPuzzles
  ]);

  // Defer weakness diagnosis & puzzle difficulty backfill off the initial Games render path so
  // the 20-row list paints on frame 1 without scanning analyzed games + puzzles synchronously.
  const [filteredDiagnosis, setFilteredDiagnosis] = useState<ReturnType<
    typeof diagnoseInGameWeaknesses
  > | null>(null);
  const [deferredGamesPuzzles, setDeferredGamesPuzzles] = useState<StoredUserPuzzle[]>([]);
  useEffect(() => {
    if (effectiveHubView !== "games" || hubSummary.gamesSummary.totalCount === 0) {
      setFilteredDiagnosis(null);
      setDeferredGamesPuzzles([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      const scopedFilter = buildGamesSqlFilter(
        effectiveGamesAccountFilter,
        effectiveGamesTimeClassFilter,
        "analyzed"
      );
      const gamesInScope = service.listImportedGames({
        ...scopedFilter,
        omitPgn: true,
        limit: 150
      });
      const allUserPuzzles = hubSummary.userPuzzleCount > 0 ? service.listUserPuzzles() : [];
      if (cancelled) return;
      setDeferredGamesPuzzles(allUserPuzzles);
      if (gamesInScope.length === 0) {
        setFilteredDiagnosis(null);
        return;
      }
      const scopedGameIdSet = new Set(gamesInScope.map((game) => game.id));
      const puzzlesInScope = allUserPuzzles.filter((puzzle) => scopedGameIdSet.has(puzzle.gameId));
      const clockTimingAggregates = service.summarizeGamePlyClockErrors?.(
        gamesInScope.map((game) => game.id)
      );
      const benchmarkRating = service.getEffectiveReviewBenchmarkRating();
      if (cancelled) return;
      setFilteredDiagnosis(
        diagnoseInGameWeaknesses({
          games: gamesInScope,
          puzzles: puzzlesInScope,
          ...(clockTimingAggregates && clockTimingAggregates.length > 0
            ? { clockTimingAggregates }
            : {}),
          ...(benchmarkRating !== undefined ? { userRating: benchmarkRating } : {})
        })
      );
    }, 16);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    effectiveGamesAccountFilter,
    effectiveGamesTimeClassFilter,
    effectiveHubView,
    gamesBatchCompletedTick,
    gamesBatchTick,
    hubSummary.gamesSummary.totalCount,
    hubSummary.userPuzzleCount,
    revision,
    service
  ]);

  // Paginated SQL fetch: only reads `visibleGamesLimit` rows (default 50) instead of 1,000+ rows!
  const gamesPage = useMemo(() => {
    void revision;
    void batch.state.completedGames;
    void batchCompleted;
    if (effectiveHubView !== "games" || snapshot.gamesSummary.totalCount === 0) {
      return {
        visibleGames: [] as StoredImportedGame[],
        totalCount: 0
      };
    }
    const visibleGames = service.listImportedGames({
      ...activeGamesSqlFilter,
      omitPgn: false,
      limit: visibleGamesLimit
    });
    const totalCount =
      visibleGames.length < visibleGamesLimit
        ? visibleGames.length
        : service.countImportedGames(activeGamesSqlFilter);
    return { visibleGames, totalCount };
  }, [
    activeGamesSqlFilter,
    batch.state.completedGames,
    batchCompleted,
    effectiveHubView,
    revision,
    service,
    snapshot.gamesSummary.totalCount,
    visibleGamesLimit
  ]);
  const visibleGames = gamesPage.visibleGames;
  const filteredGamesTotalCount = gamesPage.totalCount;

  const visiblePuzzles = useMemo(
    () => filteredOrderedUserPuzzles.slice(0, visiblePuzzlesLimit),
    [filteredOrderedUserPuzzles, visiblePuzzlesLimit]
  );

  const prevGamesFilterKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const key = `${effectiveGamesAccountFilter}|${effectiveGamesTimeClassFilter}|${statusFilter}`;
    if (prevGamesFilterKeyRef.current !== null && prevGamesFilterKeyRef.current !== key) {
      setVisibleGamesLimit(GAMES_PAGE_SIZE);
    }
    prevGamesFilterKeyRef.current = key;
  }, [
    effectiveGamesAccountFilter,
    effectiveGamesTimeClassFilter,
    setVisibleGamesLimit,
    statusFilter
  ]);

  useEffect(() => {
    setVisiblePuzzlesLimit(PUZZLES_PAGE_SIZE);
  }, [
    effectivePuzzlesAccountFilter,
    effectivePuzzleColorFilter,
    effectivePuzzleDifficultyFilter,
    effectivePuzzleKindFilter,
    effectivePuzzlePhaseFilter,
    effectivePuzzleThemeFilter,
    effectivePuzzlesTimeClassFilter
  ]);

  const hasActiveFilters =
    effectiveAccountFilter !== "all" ||
    effectiveTimeClassFilter !== "all" ||
    (effectiveHubView === "games" && statusFilter !== "all") ||
    (effectiveHubView === "puzzles" &&
      (effectivePuzzlePhaseFilter !== "all" ||
        effectivePuzzleColorFilter !== "all" ||
        effectivePuzzleKindFilter !== "all" ||
        effectivePuzzleDifficultyFilter !== "all" ||
        effectivePuzzleThemeFilter !== "all"));

  const activeFilterPills = useMemo(() => {
    if (!hasActiveFilters) {
      return [] as Array<{ key: string; label: string }>;
    }
    const pills: Array<{ key: string; label: string }> = [];
    if (effectiveAccountFilter !== "all") {
      const match = availableAccountFilters.find((item) => item.key === effectiveAccountFilter);
      if (match) {
        pills.push({ key: `account:${match.key}`, label: match.label });
      }
    }
    if (effectiveHubView === "games" && statusFilter !== "all") {
      pills.push({ key: `status:${statusFilter}`, label: t(`games.filter.${statusFilter}`) });
    }
    if (effectiveTimeClassFilter !== "all") {
      pills.push({
        key: `time:${effectiveTimeClassFilter}`,
        label: gameTimeClassLabel(effectiveTimeClassFilter, locale)
      });
    }
    if (effectiveHubView === "puzzles") {
      if (effectivePuzzlePhaseFilter === "opening") {
        pills.push({ key: "phase:opening", label: customThemeLabel("opening", locale) });
      }
      if (effectivePuzzleColorFilter === "w") {
        pills.push({ key: "color:w", label: t("common.white") });
      } else if (effectivePuzzleColorFilter === "b") {
        pills.push({ key: "color:b", label: t("common.black") });
      }
      if (effectivePuzzleKindFilter === "arrow_duel") {
        pills.push({ key: "kind:arrow_duel", label: t("common.arrowDuel") });
      } else if (effectivePuzzleKindFilter === "line") {
        pills.push({ key: "kind:line", label: t("common.standard") });
      }
      if (effectivePuzzleDifficultyFilter === "at_level") {
        pills.push({ key: "difficulty:at_level", label: t("games.filter.atMyLevel") });
      } else if (effectivePuzzleDifficultyFilter === "stretch") {
        pills.push({ key: "difficulty:stretch", label: t("games.filter.stretch") });
      }
      if (effectivePuzzleThemeFilter !== "all") {
        pills.push({
          key: `theme:${effectivePuzzleThemeFilter}`,
          label: customThemeLabel(effectivePuzzleThemeFilter, locale)
        });
      }
    }
    return pills;
  }, [
    availableAccountFilters,
    effectiveAccountFilter,
    effectiveHubView,
    effectivePuzzleColorFilter,
    effectivePuzzleDifficultyFilter,
    effectivePuzzleKindFilter,
    effectivePuzzlePhaseFilter,
    effectivePuzzleThemeFilter,
    effectiveTimeClassFilter,
    hasActiveFilters,
    locale,
    statusFilter,
    t
  ]);

  const resetAllFilters = useCallback((): void => {
    setAccountFilterByView((current) =>
      current[effectiveHubView] === "all"
        ? current
        : { ...current, [effectiveHubView]: "all" }
    );
    setTimeClassFilterByView((current) =>
      current[effectiveHubView] === "all"
        ? current
        : { ...current, [effectiveHubView]: "all" }
    );
    if (effectiveHubView === "games") {
      setStatusFilter("all");
      setVisibleGamesLimit(GAMES_PAGE_SIZE);
    } else if (effectiveHubView === "puzzles") {
      setPuzzlePhaseFilter("all");
      setPuzzleColorFilter("all");
      setPuzzleKindFilter("all");
      setPuzzleDifficultyFilter("all");
      setPuzzleThemeFilter("all");
      setVisiblePuzzlesLimit(PUZZLES_PAGE_SIZE);
    }
  }, [effectiveHubView, setVisibleGamesLimit]);

  const unanalyzedCount = snapshot.gamesSummary.unanalyzedCount;
  const loadUnanalyzedGames = useCallback((): StoredImportedGame[] => {
    const notStartedOrPartial = service.listImportedGames({
      analysisStatus: "unanalyzed",
      omitPgn: true
    });
    const pass1Only = service.listImportedGames({
      analysisStatus: "pass1_done",
      omitPgn: true
    });
    if (pass1Only.length === 0) {
      return notStartedOrPartial;
    }
    return [...notStartedOrPartial, ...pass1Only].sort(
      (left, right) =>
        right.playedAt.localeCompare(left.playedAt) || right.id.localeCompare(left.id)
    );
  }, [service]);

  const openModal = useCallback(
    (tab: GamesImportTab): void => {
      setModalInitialTab(tab);
      setModalError(null);
      setModalStatus(null);
      setModalOpen(true);
    },
    [setModalOpen]
  );

  const syncAccount = useCallback(
    async (
      account: { platform: LinkedGameAccountPlatform; username: string; since?: string },
      maxGames: number
    ): Promise<{ inserted: number; skipped: number }> => {
      const client = resolveHttpClient();
      const drafts =
        account.platform === "chess_com"
          ? await importChessComGames(client, {
              username: account.username,
              maxGames,
              ...(account.since ? { since: account.since } : {})
            })
          : await importLichessGames(client, {
              username: account.username,
              maxGames,
              ...(account.since ? { since: account.since } : {})
            });
      const syncedAt = new Date(resolveNowMs()).toISOString();
      const upsertResult = service.upsertImportedGames(drafts, syncedAt);
      service.upsertLinkedAccount({
        platform: account.platform,
        username: account.username,
        lastSyncedAt: syncedAt
      });
      refreshHub();
      onSyncOpportunity?.("games-imported");
      return { inserted: upsertResult.inserted, skipped: upsertResult.skipped };
    },
    [onSyncOpportunity, refreshHub, resolveHttpClient, resolveNowMs, service]
  );

  const handleLinkAndSync = useCallback(
    async ({
      platform,
      username,
      maxGames
    }: {
      platform: LinkedGameAccountPlatform;
      username: string;
      maxGames: number;
    }): Promise<boolean> => {
      setSyncing(true);
      setModalError(null);
      setModalStatus(null);
      setHubError(null);
      try {
        const result = await syncAccount({ platform, username }, maxGames);
        setModalStatus(
          result.skipped > 0
            ? t("games.import.summaryWithSkipped", {
                imported: result.inserted,
                skipped: result.skipped
              })
            : t("games.import.summary", { count: result.inserted })
        );
        return true;
      } catch (error) {
        const message = gameImportErrorMessage(error, locale);
        setModalError(message);
        return false;
      } finally {
        setSyncing(false);
      }
    },
    [locale, syncAccount, t]
  );

  const syncLinkedAccountsList = useCallback(
    async (accounts: readonly LinkedGameAccount[]): Promise<void> => {
      if (syncing || loadingOlder || accounts.length === 0) {
        return;
      }
      setSyncing(true);
      setHubError(null);
      try {
        for (const account of accounts) {
          await syncAccount(
            {
              platform: account.platform,
              username: account.username,
              ...(account.lastSyncedAt ? { since: account.lastSyncedAt } : {})
            },
            50
          );
        }
      } catch (error) {
        setHubError(gameImportErrorMessage(error, locale));
      } finally {
        setSyncing(false);
      }
    },
    [loadingOlder, locale, syncAccount, syncing]
  );

  const handleSyncAllLinked = useCallback(async (): Promise<void> => {
    await syncLinkedAccountsList(snapshot.linkedAccounts);
  }, [snapshot.linkedAccounts, syncLinkedAccountsList]);

  const handleHeaderRefresh = useCallback(async (): Promise<void> => {
    if (syncing || loadingOlder) {
      return;
    }
    if (snapshot.linkedAccounts.length > 0) {
      await syncLinkedAccountsList(snapshot.linkedAccounts);
    }
    if (onSyncICloud) {
      setSyncing(true);
      try {
        await onSyncICloud();
      } finally {
        setSyncing(false);
      }
    }
  }, [loadingOlder, onSyncICloud, snapshot.linkedAccounts, syncLinkedAccountsList, syncing]);

  const handleAutoSyncStaleLinked = useCallback(async (): Promise<void> => {
    const effectiveStaleMs =
      autoSyncStaleMs !== undefined
        ? autoSyncStaleMs
        : (() => {
            const configuredMinutes =
              service.getSettings().gameReview?.autoSyncCooldownMinutes ??
              DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES;
            return configuredMinutes <= 0 ? null : configuredMinutes * 60 * 1000;
          })();
    if (effectiveStaleMs === null) {
      return;
    }
    const staleAccounts = linkedAccountsNeedingAutoSync(
      service.listLinkedAccounts(),
      resolveNowMs(),
      effectiveStaleMs
    );
    if (staleAccounts.length === 0) {
      return;
    }
    await syncLinkedAccountsList(staleAccounts);
  }, [autoSyncStaleMs, resolveNowMs, service, syncLinkedAccountsList]);

  const handleImportOlderGames = useCallback(
    async (
      targetAccount: LinkedGameAccount,
      options?: { fromImportModal?: boolean }
    ): Promise<void> => {
      if (syncing || loadingOlder) {
        return;
      }
      setLoadingOlder(true);
      setHubError(null);
      if (options?.fromImportModal) {
        setModalError(null);
        setModalStatus(null);
      }
      try {
        const client = resolveHttpClient();
        const syncedAt = new Date(nowMs).toISOString();
        let oldestMs: number | undefined;
        const accountGames = service.listImportedGames({
          platform: targetAccount.platform,
          username: targetAccount.username,
          omitPgn: true
        });
        for (const game of accountGames) {
          const playedAtMs = Date.parse(game.playedAt);
          if (Number.isFinite(playedAtMs) && (oldestMs === undefined || playedAtMs < oldestMs)) {
            oldestMs = playedAtMs;
          }
        }
        const drafts =
          targetAccount.platform === "chess_com"
            ? await importChessComGames(client, {
                username: targetAccount.username,
                maxGames: 50,
                ...(oldestMs !== undefined ? { until: oldestMs } : {})
              })
            : await importLichessGames(client, {
                username: targetAccount.username,
                maxGames: 50,
                ...(oldestMs !== undefined ? { until: oldestMs } : {})
              });
        const upsert = service.upsertImportedGames(drafts, syncedAt);
        refreshHub();
        if (upsert.inserted > 0) {
          onSyncOpportunity?.("games-imported");
        }
        if (options?.fromImportModal) {
          setModalStatus(
            upsert.inserted > 0
              ? t("games.sync.added", { count: upsert.inserted })
              : t("games.sync.noOlderGames")
          );
        }
      } catch (error) {
        const message = gameImportErrorMessage(error, locale);
        if (options?.fromImportModal) {
          setModalError(message);
        } else {
          setHubError(message);
        }
      } finally {
        setLoadingOlder(false);
      }
    },
    [
      loadingOlder,
      locale,
      nowMs,
      onSyncOpportunity,
      refreshHub,
      resolveHttpClient,
      service,
      syncing,
      t
    ]
  );

  const handlePressImportMore = useCallback((): void => {
    if (syncing || loadingOlder || snapshot.linkedAccounts.length === 0) {
      return;
    }
    if (effectiveAccountFilter !== "all" && effectiveAccountFilter !== "pgn") {
      const matched = snapshot.linkedAccounts.find(
        (account) =>
          `${account.platform}:${account.username.toLowerCase()}` === effectiveAccountFilter
      );
      if (matched) {
        void handleImportOlderGames(matched);
        return;
      }
    }
    if (snapshot.linkedAccounts.length === 1) {
      void handleImportOlderGames(snapshot.linkedAccounts[0]!);
      return;
    }
    setOlderPickerOpen(true);
  }, [effectiveAccountFilter, handleImportOlderGames, loadingOlder, snapshot.linkedAccounts, syncing]);

  const autoSyncedOnMountRef = useRef(false);
  useEffect(() => {
    if (!autoSyncOnMount || autoSyncedOnMountRef.current || snapshot.linkedAccounts.length === 0) {
      return;
    }
    autoSyncedOnMountRef.current = true;
    void handleAutoSyncStaleLinked();
  }, [autoSyncOnMount, handleAutoSyncStaleLinked, snapshot.linkedAccounts.length]);

  const appStateRef = useRef<AppStateStatus>(AppState.currentState ?? "active");
  useEffect(() => {
    if (!autoSyncOnMount) {
      return;
    }
    const subscription = AppState.addEventListener("change", (nextState: AppStateStatus) => {
      const prevState = appStateRef.current;
      appStateRef.current = nextState;
      if ((prevState === "background" || prevState === "inactive") && nextState === "active") {
        void handleAutoSyncStaleLinked();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [autoSyncOnMount, handleAutoSyncStaleLinked]);

  const handleRemoveAccount = useCallback(
    (
      platform: LinkedGameAccountPlatform,
      username: string,
      options?: { deleteData?: boolean }
    ): void => {
      service.removeLinkedAccount(platform, username);
      if (options?.deleteData) {
        const targetLower = username.trim().toLowerCase();
        const matchingGames = service
          .listImportedGames()
          .filter(
            (game) =>
              game.platform === platform &&
              (game.username ?? "").trim().toLowerCase() === targetLower
          );
        for (const game of matchingGames) {
          service.deleteImportedGame(game.id);
        }
      }
      refreshHub();
      onSyncOpportunity?.("account-unlinked");
    },
    [onSyncOpportunity, refreshHub, service]
  );

  const handleImportPgn = useCallback(
    ({ pgnText, defaultUserColor }: { pgnText: string; defaultUserColor: GameColor }): void => {
      setModalError(null);
      setModalStatus(null);
      setHubError(null);
      const preferredUsernames = snapshot.linkedAccounts.map((account) => account.username);
      const parsed = importPgnBatch(pgnText, {
        preferredUsernames,
        defaultUserColor,
        fallbackPlayedAt: new Date(nowMs).toISOString()
      });
      if (parsed.games.length === 0) {
        setModalError(t("games.error.invalidPgn"));
        return;
      }
      const upsert = service.upsertImportedGames(parsed.games, new Date(nowMs).toISOString());
      const totalSkipped = parsed.skippedCount + upsert.skipped;
      const summary =
        totalSkipped > 0
          ? t("games.import.summaryWithSkipped", {
              imported: upsert.inserted,
              skipped: totalSkipped
            })
          : t("games.import.summary", { count: upsert.inserted });
      setModalStatus(summary);
      refreshHub();
      if (upsert.inserted > 0) {
        onSyncOpportunity?.("games-imported");
      }
    },
    [nowMs, onSyncOpportunity, refreshHub, service, snapshot.linkedAccounts, t]
  );

  const handleAnalyzeAll = useCallback((): void => {
    const pending = loadUnanalyzedGames();
    if (pending.length === 0) {
      return;
    }
    batch.startBatch(pending);
  }, [batch, loadUnanalyzedGames]);

  const handleToggleUserPuzzleReview = useCallback(
    (puzzle: StoredUserPuzzle): void => {
      const mode = puzzle.puzzleKind === "arrow_duel" ? "arrow_duel" : "standard";
      const ctx = {
        puzzleId: puzzle.id,
        mode,
        ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:${mode}`
      } as const;
      if (service.getReviewQueueState(ctx)) {
        service.removeReview(ctx);
      } else {
        service.enrollReview(ctx);
      }
      refreshHub();
      onSyncOpportunity?.("review-updated");
    },
    [onSyncOpportunity, refreshHub, service]
  );

  const handleAddUserPuzzlesToReview = useCallback(
    (puzzles: readonly StoredUserPuzzle[]): void => {
      let changed = false;
      for (const puzzle of puzzles) {
        const mode = puzzle.puzzleKind === "arrow_duel" ? "arrow_duel" : "standard";
        const ctx = {
          puzzleId: puzzle.id,
          mode,
          ratingKey: `${USER_GAME_RATING_KEY_PREFIX}my_game_puzzles:${mode}`
        } as const;
        if (!service.getReviewQueueState(ctx)) {
          service.enrollReview(ctx);
          changed = true;
        }
      }
      if (changed) {
        refreshHub();
        onSyncOpportunity?.("review-updated");
      }
    },
    [onSyncOpportunity, refreshHub, service]
  );

  const isEmpty = snapshot.gamesSummary.totalCount === 0;
  const batchBusy = batch.state.status === "running";

  const localOpeningNodeAnalysis = useOpeningNodeAnalysis({
    service,
    engine: openingController ? null : (analysisEngine ?? null),
    disabled: Boolean(openingController),
    onBeforeStartOrResume: () => batch.pause(),
    onNodeEvaluated: refreshHub,
    ...(openingAnalysisStateOverride ? { initialState: openingAnalysisStateOverride } : {})
  });
  pauseLocalOpeningAnalysisRef.current = localOpeningNodeAnalysis.pause;
  const openingNodeAnalysis = openingController ?? localOpeningNodeAnalysis;
  const openingAnalysisBusy = openingNodeAnalysis.state.status === "running";

  useUserPuzzleDifficultyBackfill({
    store: service.gameReviewStore,
    practiceService: service,
    puzzles: effectiveHubView === "puzzles" ? snapshot.orderedUserPuzzles : deferredGamesPuzzles,
    getEngine: resolveAnalysisEngine,
    paused: batchBusy || openingAnalysisBusy || effectiveHubView === "openings",
    onPuzzleRated: refreshPuzzlesOnly
  });

  const openingCohortFilter = useMemo<OpeningRepertoireCohortFilter>(() => {
    const filter: OpeningRepertoireCohortFilter = { excludeBotGames: true };
    if (effectiveOpeningsAccountFilter === "pgn") {
      filter.platform = "pgn";
    } else if (effectiveOpeningsAccountFilter === "maia") {
      filter.platform = "maia";
      filter.excludeBotGames = false;
    } else if (effectiveOpeningsAccountFilter !== "all") {
      const colonIdx = effectiveOpeningsAccountFilter.indexOf(":");
      if (colonIdx > 0) {
        filter.platform = effectiveOpeningsAccountFilter.slice(0, colonIdx) as GamePlatform;
        filter.username = effectiveOpeningsAccountFilter.slice(colonIdx + 1);
      }
    }
    if (effectiveOpeningsTimeClassFilter === "bullet") {
      filter.timeClasses = ["bullet", "ultraBullet"];
    } else if (effectiveOpeningsTimeClassFilter === "classical") {
      filter.timeClasses = ["classical", "daily", "correspondence"];
    } else if (effectiveOpeningsTimeClassFilter !== "all") {
      filter.timeClasses = [effectiveOpeningsTimeClassFilter];
    }
    return filter;
  }, [effectiveOpeningsAccountFilter, effectiveOpeningsTimeClassFilter]);

  useEffect(() => {
    onOpeningCohortFilterChange?.(openingCohortFilter);
  }, [onOpeningCohortFilterChange, openingCohortFilter]);

  const openingSnapshot = useMemo(() => {
    void revision;
    if (effectiveHubView !== "openings" || snapshot.gamesSummary.totalCount === 0) {
      return null;
    }
    if (externalOpeningSnapshot !== undefined) {
      return externalOpeningSnapshot;
    }
    return service.getOpeningRepertoireSnapshot(openingCohortFilter);
  }, [
    effectiveHubView,
    externalOpeningSnapshot,
    openingCohortFilter,
    revision,
    service,
    snapshot.gamesSummary.totalCount
  ]);

  const handleSelectOpeningNode = useCallback(
    (selection: Parameters<NonNullable<typeof onOpenOpeningNode>>[0]) => {
      onOpenOpeningNode?.(selection);
    },
    [onOpenOpeningNode]
  );
  const openingEstimatedRating = openingSnapshot?.estimatedUserRating;
  const startOpeningNodeAnalysisFn = openingNodeAnalysis.start;
  const handleStartOpeningPhase2 = useCallback(
    (targets: readonly RepertoireEvalTarget[]) => {
      startOpeningNodeAnalysisFn(targets, openingEstimatedRating);
    },
    [openingEstimatedRating, startOpeningNodeAnalysisFn]
  );
  const handleStartOpeningDeepScan = useCallback(
    (color: RepertoireColor) => {
      if (!openingSnapshot) return;
      const launchForSnapshot = (snap: OpeningRepertoireSnapshot): void => {
        const targetTree = color === "w" ? snap.trees.white : snap.trees.black;
        const targets = service.listUncoveredDeepOpeningTargets(targetTree, 13, 300);
        if (targets.length > 0) {
          startOpeningNodeAnalysisFn(targets, snap.estimatedUserRating, color);
        }
      };
      if (openingSnapshot.treesLoaded === false) {
        void service
          .getOpeningRepertoireSnapshotAsync(
            openingCohortFilter,
            undefined,
            13,
            undefined,
            undefined,
            true,
            { requireFullTrees: true }
          )
          .then(launchForSnapshot)
          .catch(() => undefined);
        return;
      }
      launchForSnapshot(openingSnapshot);
    },
    [openingCohortFilter, openingSnapshot, service, startOpeningNodeAnalysisFn]
  );

  const [openingPuzzlesByColor, setOpeningPuzzlesByColor] = useState<{
    white: OpeningPuzzlesColorSummary;
    black: OpeningPuzzlesColorSummary;
  } | null>(null);

  useEffect(() => {
    if (effectiveHubView !== "openings" || !openingSnapshot) {
      return;
    }
    let cancelled = false;
    const runSync = () => {
      if (cancelled) return;
      const synced = service.syncOpeningPuzzlesFromSnapshot(
        openingSnapshot,
        new Date(nowMs ?? Date.now()).toISOString(),
        openingCohortFilter
      );
      if (cancelled) return;
      setOpeningPuzzlesByColor({ white: synced.white, black: synced.black });
      if (synced.upserted > 0 || synced.pruned > 0) {
        setRevision((value) => value + 1);
      }
    };
    if (batchBusy) {
      const timer = setTimeout(runSync, 16);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }
    runSync();
    return () => {
      cancelled = true;
    };
  }, [batchBusy, effectiveHubView, nowMs, openingCohortFilter, openingSnapshot, revision, service]);

  const handleBrowseOpeningPuzzles = useCallback(
    (color: RepertoireColor) => {
      setAccountFilterByView((current) => ({
        ...current,
        puzzles: current.openings
      }));
      setTimeClassFilterByView((current) => ({
        ...current,
        puzzles: current.openings
      }));
      setPuzzlePhaseFilter("opening");
      setPuzzleColorFilter(color);
      setPuzzleKindFilter("all");
      setPuzzleDifficultyFilter("all");
      setPuzzleThemeFilter("all");
      setFiltersExpandedByView((current) => ({
        ...current,
        puzzles: false
      }));
      setHubView("puzzles");
    },
    [setHubView]
  );

  const handlePracticeOpeningPuzzles = useCallback(
    (color: RepertoireColor) => {
      if (!onPracticeMyGamePuzzles || !openingSnapshot) {
        return;
      }
      const synced = service.syncOpeningPuzzlesFromSnapshot(
        openingSnapshot,
        new Date(nowMs ?? Date.now()).toISOString(),
        openingCohortFilter
      );
      setOpeningPuzzlesByColor({ white: synced.white, black: synced.black });
      if (synced.upserted > 0 || synced.pruned > 0) {
        setRevision((value) => value + 1);
      }
      const puzzleIds = color === "w" ? synced.white.puzzleIds : synced.black.puzzleIds;
      if (puzzleIds.length > 0) {
        onPracticeMyGamePuzzles({ puzzleIds });
      }
    },
    [nowMs, onPracticeMyGamePuzzles, openingCohortFilter, openingSnapshot, service]
  );

  // Gently auto-start Phase 2 background analysis once when user enters Openings tab with pending targets
  const autoStartedOpeningKeyRef = useRef<string | null>(null);
  const openingNodeAnalysisStatus = openingNodeAnalysis.state.status;
  const canRunOpeningAnalysis = Boolean(
    analysisEngine || (openingController && stockfish)
  );
  const effectiveOpeningAnalysisState = openingAnalysisStateOverride ?? openingNodeAnalysis.state;
  const startOpeningNodeAnalysis = openingNodeAnalysis.start;
  useEffect(() => {
    if (
      effectiveHubView !== "openings" ||
      !openingSnapshot ||
      openingAnalysisStateOverride ||
      !canRunOpeningAnalysis ||
      batchBusy
    ) {
      return;
    }
    if (openingNodeAnalysisStatus !== "idle" && openingNodeAnalysisStatus !== "done") {
      return;
    }
    const activeCol = openingColor ?? initialOpeningColor;
    const primary = activeCol === "w" ? openingSnapshot.evalCoverage.white : openingSnapshot.evalCoverage.black;
    const secondary = activeCol === "w" ? openingSnapshot.evalCoverage.black : openingSnapshot.evalCoverage.white;
    const combined = [
      ...primary.pendingTargets,
      ...secondary.pendingTargets,
      ...primary.missingMaiaTargets,
      ...secondary.missingMaiaTargets
    ];
    if (combined.length === 0) return;
    const key = `${openingSnapshot.analyzedGames}:${combined.length}:${combined[0]?.fenKey ?? ""}`;
    if (autoStartedOpeningKeyRef.current === key) return;
    autoStartedOpeningKeyRef.current = key;
    startOpeningNodeAnalysis(combined, openingSnapshot.estimatedUserRating);
  }, [
    batchBusy,
    canRunOpeningAnalysis,
    effectiveHubView,
    initialOpeningColor,
    openingAnalysisStateOverride,
    openingColor,
    openingNodeAnalysisStatus,
    openingSnapshot,
    startOpeningNodeAnalysis
  ]);
  const recommendedPuzzleIds = useMemo(() => {
    if (effectiveHubView !== "puzzles") {
      return new Set<string>();
    }
    return selectRecommendedGamePuzzleIds(snapshot.orderedUserPuzzles, {
      getUserRating: resolvePuzzleBenchmarkRating,
      excludedPuzzleIds: puzzlesReviewState.removedPuzzleIds
    });
  }, [
    effectiveHubView,
    puzzlesReviewState.removedPuzzleIds,
    resolvePuzzleBenchmarkRating,
    snapshot.orderedUserPuzzles
  ]);
  const visibleRecommendedPuzzles = useMemo(
    () => filteredOrderedUserPuzzles.filter((puzzle) => recommendedPuzzleIds.has(puzzle.id)),
    [filteredOrderedUserPuzzles, recommendedPuzzleIds]
  );
  const allVisibleRecommendedEnrolled =
    visibleRecommendedPuzzles.length > 0 &&
    visibleRecommendedPuzzles.every((puzzle) =>
      puzzlesReviewState.enrolledPuzzleIds.has(puzzle.id)
    );
  const allVisiblePuzzlesEnrolled =
    filteredOrderedUserPuzzles.length > 0 &&
    filteredOrderedUserPuzzles.every((puzzle) =>
      puzzlesReviewState.enrolledPuzzleIds.has(puzzle.id)
    );

  const exitSelectMode = useCallback((): void => {
    setSelectMode(false);
    setSelectedGameIds(new Set());
    setBulkDeleteConfirmOpen(false);
  }, []);

  const toggleGameSelection = useCallback((gameId: string): void => {
    setBulkDeleteConfirmOpen(false);
    setSelectedGameIds((previous) => {
      const next = new Set(previous);
      if (next.has(gameId)) {
        next.delete(gameId);
      } else {
        next.add(gameId);
      }
      return next;
    });
  }, []);

  // Only materialize full filtered ID set when Select mode is actually active.
  const filteredGameIdSet = useMemo(() => {
    void revision;
    if (!selectMode) {
      return null;
    }
    return new Set(
      service
        .listImportedGames({ ...activeGamesSqlFilter, omitPgn: true })
        .map((game) => game.id)
    );
  }, [activeGamesSqlFilter, revision, selectMode, service]);

  const activeSelectedGameIds = useMemo(() => {
    if (selectedGameIds.size === 0 || !filteredGameIdSet) {
      return [] as string[];
    }
    return [...selectedGameIds].filter((id) => filteredGameIdSet.has(id));
  }, [filteredGameIdSet, selectedGameIds]);

  const allFilteredGamesSelected =
    filteredGamesTotalCount > 0 && activeSelectedGameIds.length === filteredGamesTotalCount;

  const handleToggleSelectAllFiltered = useCallback((): void => {
    setBulkDeleteConfirmOpen(false);
    if (allFilteredGamesSelected) {
      setSelectedGameIds(new Set());
    } else if (filteredGameIdSet) {
      setSelectedGameIds(new Set(filteredGameIdSet));
    }
  }, [allFilteredGamesSelected, filteredGameIdSet]);

  const handleConfirmBulkDelete = useCallback((): void => {
    if (activeSelectedGameIds.length === 0) {
      return;
    }
    for (const gameId of activeSelectedGameIds) {
      service.deleteImportedGame(gameId);
    }
    exitSelectMode();
    refreshHub();
    onSyncOpportunity?.("games-deleted");
  }, [activeSelectedGameIds, exitSelectMode, onSyncOpportunity, refreshHub, service]);

  const handleReanalyzeSelected = useCallback((): void => {
    if (activeSelectedGameIds.length === 0) {
      return;
    }
    const nowIso = new Date(resolveNowMs()).toISOString();
    const gamesToReanalyze: StoredImportedGame[] = [];
    for (const gameId of activeSelectedGameIds) {
      service.resetGameAnalysis(gameId, nowIso);
      const refreshed = service.getImportedGame(gameId);
      if (refreshed) {
        gamesToReanalyze.push(refreshed);
      }
    }
    exitSelectMode();
    refreshHub();
    if (gamesToReanalyze.length > 0) {
      batch.startBatch(gamesToReanalyze);
    }
  }, [
    activeSelectedGameIds,
    batch,
    exitSelectMode,
    refreshHub,
    resolveNowMs,
    service
  ]);

  useEffect(() => {
    if (effectiveHubView !== "games" || filteredGamesTotalCount === 0) {
      exitSelectMode();
    }
  }, [effectiveHubView, exitSelectMode, filteredGamesTotalCount]);

  return (
    <View
      style={[
        styles.container,
        usesWideContent ? styles.containerWide : null
      ]}
      testID="games-hub-screen"
    >
      <View style={styles.headerRow} testID="games-header">
        <AppText accessibilityRole="header" style={styles.headerTitle} variant="largeTitle">
          {t("tabs.games")}
        </AppText>
        {!isEmpty ? (
          <View style={styles.headerActions}>
            {snapshot.linkedAccounts.length > 0 || onSyncICloud ? (
              <Pressable
                accessibilityLabel={
                  syncing
                    ? t("games.action.syncing")
                    : snapshot.linkedAccounts.length > 0
                      ? t("games.action.sync")
                      : t("games.action.syncWithICloud")
                }
                accessibilityRole="button"
                accessibilityState={{ busy: syncing || loadingOlder, disabled: syncing || loadingOlder }}
                disabled={syncing || loadingOlder}
                onPress={() => {
                  void handleHeaderRefresh();
                }}
                style={({ pressed }) => [
                  styles.syncIconButton,
                  pressed && !syncing && !loadingOlder ? styles.pressed : null
                ]}
                testID="games-sync-button"
              >
                {syncing ? (
                  <ActivityIndicator
                    color={theme.colors.accent.s600}
                    size="small"
                    testID="games-sync-spinner"
                  />
                ) : (
                  <Icon
                    color={theme.colors.text.primary}
                    name="reset"
                    size={16}
                    weight="semibold"
                  />
                )}
              </Pressable>
            ) : null}
            <ToolbarIconButton
              accessibilityLabel={filtersExpanded ? t("history.hideFiltersA11y") : t("history.showFiltersA11y")}
              accessibilityState={{ expanded: filtersExpanded }}
              active={filtersExpanded || hasActiveFilters}
              testID="games-filter-toggle"
              onPress={() => setFiltersExpanded((current) => !current)}
            >
              <FilterGlyph active={filtersExpanded || hasActiveFilters} />
            </ToolbarIconButton>
            <Button
              icon="add"
              label={t("games.action.import")}
              size="compact"
              testID="games-header-import"
              variant="secondary"
              onPress={() => openModal("chess_com")}
            />
          </View>
        ) : null}
      </View>

      {hubError ? (
        <View style={styles.errorBanner} testID="games-hub-error">
          <AppText style={styles.errorText} variant="subheadline">
            {hubError}
          </AppText>
          <View style={styles.errorActions}>
            {snapshot.linkedAccounts.length > 0 ? (
              <Button
                label={t("games.action.retry")}
                size="compact"
                testID="games-hub-error-retry"
                variant="secondary"
                onPress={() => {
                  void handleSyncAllLinked();
                }}
              />
            ) : null}
            <Button
              label={t("games.action.dismiss")}
              size="compact"
              testID="games-hub-error-dismiss"
              variant="plain"
              onPress={() => setHubError(null)}
            />
          </View>
        </View>
      ) : null}

      {iCloudSyncActivity && !(isEmpty && iCloudSyncActivity.status === "syncing") ? (
        <ICloudSyncBanner
          state={iCloudSyncActivity}
          testID="games-icloud-sync-banner"
          onDismiss={onDismissICloudSyncActivity}
          onOpenSettings={onOpenSettings}
          onOpenTarget={(target) => {
            setHubView(target === "openings" ? "openings" : "games");
          }}
          onRetry={
            onSyncICloud
              ? () => {
                  void onSyncICloud();
                }
              : undefined
          }
        />
      ) : null}

      {isEmpty ? (
        <Section style={styles.emptySection} testID="games-empty-state">
          <View style={styles.emptyContent}>
            <IconTile name="tabGames" tone="accent" />
            <AppText style={styles.emptyTitle} variant="title">
              {t("games.empty.title")}
            </AppText>
            <AppText style={styles.emptySubtitle} tone="secondary" variant="subheadline">
              {t("games.empty.subtitle")}
            </AppText>
            {iCloudSyncInProgress ? (
              <View style={styles.emptyICloudRow} testID="games-empty-icloud-checking">
                <ActivityIndicator color={theme.colors.accent.s600} size="small" />
                <AppText style={styles.emptyICloudText} tone="secondary" variant="footnote">
                  {t("games.empty.checkingICloud")}
                </AppText>
              </View>
            ) : null}
            {snapshot.linkedAccounts.length > 0 ? (
              <View style={styles.linkedPillsRow}>
                {snapshot.linkedAccounts.map((account) => (
                  <LinkedAccountPill
                    key={`${account.platform}:${account.username}`}
                    account={account}
                    onPress={() => openModal(account.platform)}
                  />
                ))}
              </View>
            ) : null}
            <View style={styles.emptyActions}>
              {snapshot.linkedAccounts.length > 0 ? (
                <Button
                  disabled={syncing}
                  label={syncing ? t("games.action.syncing") : t("games.action.sync")}
                  stretch
                  testID="games-empty-sync"
                  onPress={() => {
                    void handleSyncAllLinked();
                  }}
                />
              ) : (
                <Button
                  label={t("games.empty.linkAccount")}
                  stretch
                  testID="games-empty-link-account"
                  onPress={() => openModal("chess_com")}
                />
              )}
              <Button
                label={t("games.empty.importPgn")}
                stretch
                testID="games-empty-import-pgn"
                variant="secondary"
                onPress={() => openModal("pgn")}
              />
              {onPlayWithMaia ? (
                <Button
                  label={t("maiaPlay.title")}
                  stretch
                  testID="games-empty-play-maia"
                  variant="secondary"
                  onPress={onPlayWithMaia}
                />
              ) : null}
            </View>
          </View>
        </Section>
      ) : (
        <>
          {snapshot.gamesSummary.totalCount > 0 ? (
            <SegmentedControl
              accessibilityLabel={t("games.view.a11y")}
              onChange={setHubView}
              options={[
                {
                  label: t("tabs.games"),
                  testID: "games-hub-view-games",
                  value: "games"
                },
                {
                  label: t("games.view.openingsTab"),
                  testID: "games-hub-view-openings",
                  value: "openings"
                },
                ...(snapshot.userPuzzleCount > 0
                  ? [
                      {
                        label: t("games.view.puzzlesTab", { count: snapshot.userPuzzleCount }),
                        testID: "games-hub-view-puzzles",
                        value: "puzzles" as const
                      }
                    ]
                  : [])
              ]}
              testID="games-hub-view-toggle"
              value={effectiveHubView}
            />
          ) : null}

          <CollapsibleRegion
            contentStyle={styles.filtersDrawer}
            contentTestID="games-filters"
            expanded={filtersExpanded}
          >
            {availableAccountFilters.length > 1 ? (
              <ScrollView
                accessibilityLabel={t("games.filter.accountA11y")}
                horizontal
                showsHorizontalScrollIndicator={false}
                testID="games-account-filters"
              >
                <View style={styles.filterRow}>
                  <FilterButton
                    active={effectiveAccountFilter === "all"}
                    label={t("games.filter.all")}
                    testID="games-filter-account-all"
                    onPress={() => setAccountFilter("all")}
                  />
                  {availableAccountFilters.map((account) => (
                    <FilterButton
                      key={account.key}
                      active={effectiveAccountFilter === account.key}
                      label={account.label}
                      testID={`games-filter-account-${account.key}`}
                      onPress={() => setAccountFilter(account.key)}
                    />
                  ))}
                </View>
              </ScrollView>
            ) : null}
            {effectiveHubView === "games" ? (
              <View
                accessibilityLabel={t("games.filter.statusA11y")}
                style={styles.filterRow}
                testID="games-status-filters"
              >
                {GAMES_STATUS_FILTERS.map((filter) => (
                  <FilterButton
                    key={filter}
                    active={statusFilter === filter}
                    label={t(`games.filter.${filter}`)}
                    testID={`games-filter-status-${filter}`}
                    onPress={() => setStatusFilter(filter)}
                  />
                ))}
              </View>
            ) : null}
            {availableTimeClassFilters.length > 2 ? (
              <ScrollView
                accessibilityLabel={t("games.filter.timeClassA11y")}
                horizontal
                showsHorizontalScrollIndicator={false}
                testID="games-time-class-filters"
              >
                <View style={styles.filterRow}>
                  {availableTimeClassFilters.map((filter) => (
                    <FilterButton
                      key={filter}
                      active={effectiveTimeClassFilter === filter}
                      label={
                        filter === "all"
                          ? t("games.filter.all")
                          : gameTimeClassLabel(filter, locale)
                      }
                      testID={`games-filter-time-${filter}`}
                      onPress={() => setTimeClassFilter(filter)}
                    />
                  ))}
                </View>
              </ScrollView>
            ) : null}
            {effectiveHubView === "puzzles" && hasOpeningPuzzlesInScope ? (
              <View
                accessibilityLabel={t("games.filter.phaseA11y")}
                style={styles.filterRow}
                testID="games-puzzle-phase-filters"
              >
                <FilterButton
                  active={effectivePuzzlePhaseFilter === "all"}
                  label={t("games.filter.all")}
                  testID="games-filter-puzzle-phase-all"
                  onPress={() => setPuzzlePhaseFilter("all")}
                />
                <FilterButton
                  active={effectivePuzzlePhaseFilter === "opening"}
                  label={customThemeLabel("opening", locale)}
                  testID="games-filter-puzzle-phase-opening"
                  onPress={() => setPuzzlePhaseFilter("opening")}
                />
              </View>
            ) : null}
            {effectiveHubView === "puzzles" &&
            (hasBothPuzzleColorsInScope || effectivePuzzleColorFilter !== "all") ? (
              <View
                accessibilityLabel={t("games.filter.colorA11y")}
                style={styles.filterRow}
                testID="games-puzzle-color-filters"
              >
                <FilterButton
                  active={effectivePuzzleColorFilter === "all"}
                  label={t("games.filter.all")}
                  testID="games-filter-puzzle-color-all"
                  onPress={() => setPuzzleColorFilter("all")}
                />
                <FilterButton
                  active={effectivePuzzleColorFilter === "w"}
                  label={t("common.white")}
                  testID="games-filter-puzzle-color-w"
                  onPress={() => setPuzzleColorFilter("w")}
                />
                <FilterButton
                  active={effectivePuzzleColorFilter === "b"}
                  label={t("common.black")}
                  testID="games-filter-puzzle-color-b"
                  onPress={() => setPuzzleColorFilter("b")}
                />
              </View>
            ) : null}
            {effectiveHubView === "puzzles" && hasBothPuzzleKindsInScope ? (
              <View
                accessibilityLabel={t("games.filter.modeA11y")}
                style={styles.filterRow}
                testID="games-puzzle-kind-filters"
              >
                <FilterButton
                  active={effectivePuzzleKindFilter === "all"}
                  label={t("games.filter.all")}
                  testID="games-filter-puzzle-kind-all"
                  onPress={() => setPuzzleKindFilter("all")}
                />
                <FilterButton
                  active={effectivePuzzleKindFilter === "arrow_duel"}
                  label={t("common.arrowDuel")}
                  testID="games-filter-puzzle-kind-arrow_duel"
                  onPress={() => setPuzzleKindFilter("arrow_duel")}
                />
                <FilterButton
                  active={effectivePuzzleKindFilter === "line"}
                  label={t("common.standard")}
                  testID="games-filter-puzzle-kind-line"
                  onPress={() => setPuzzleKindFilter("line")}
                />
              </View>
            ) : null}
            {effectiveHubView === "puzzles" && hasDifficultySplitInScope ? (
              <View
                accessibilityLabel={t("games.filter.difficultyA11y")}
                style={styles.filterRow}
                testID="games-puzzle-difficulty-filters"
              >
                <FilterButton
                  active={effectivePuzzleDifficultyFilter === "all"}
                  label={t("games.filter.all")}
                  testID="games-filter-puzzle-difficulty-all"
                  onPress={() => setPuzzleDifficultyFilter("all")}
                />
                <FilterButton
                  active={effectivePuzzleDifficultyFilter === "at_level"}
                  label={t("games.filter.atMyLevel")}
                  testID="games-filter-puzzle-difficulty-at_level"
                  onPress={() => setPuzzleDifficultyFilter("at_level")}
                />
                <FilterButton
                  active={effectivePuzzleDifficultyFilter === "stretch"}
                  label={t("games.filter.stretch")}
                  testID="games-filter-puzzle-difficulty-stretch"
                  onPress={() => setPuzzleDifficultyFilter("stretch")}
                />
              </View>
            ) : null}
            {effectiveHubView === "puzzles" && availablePuzzleThemes.length > 0 ? (
              <ScrollView
                accessibilityLabel={t("games.filter.themeA11y")}
                horizontal
                showsHorizontalScrollIndicator={false}
                testID="games-puzzle-theme-filters"
              >
                <View style={styles.filterRow}>
                  <FilterButton
                    active={effectivePuzzleThemeFilter === "all"}
                    label={t("games.filter.all")}
                    testID="games-filter-puzzle-theme-all"
                    onPress={() => setPuzzleThemeFilter("all")}
                  />
                  {availablePuzzleThemes.map((item) => (
                    <FilterButton
                      key={item.themeId}
                      active={effectivePuzzleThemeFilter === item.themeId}
                      label={`${customThemeLabel(item.themeId, locale)} (${item.count})`}
                      testID={`games-filter-puzzle-theme-${item.themeId}`}
                      onPress={() => setPuzzleThemeFilter(item.themeId)}
                    />
                  ))}
                </View>
              </ScrollView>
            ) : null}
            {hasActiveFilters ? (
              <View style={styles.filterResetRow}>
                <Button
                  label={t("games.action.resetFilters")}
                  size="compact"
                  testID="games-filter-drawer-reset"
                  variant="plain"
                  onPress={resetAllFilters}
                />
              </View>
            ) : null}
          </CollapsibleRegion>

          {hasActiveFilters && !filtersExpanded ? (
            <View style={styles.collapsedFilterBar} testID="games-filter-collapsed-bar">
              <Pressable
                accessibilityLabel={activeFilterPills.map((pill) => pill.label).join(" · ")}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.collapsedFilterSummary,
                  pressed ? styles.pressed : null
                ]}
                testID="games-filter-collapsed-summary"
                onPress={() => setFiltersExpanded(true)}
              >
                {activeFilterPills.map((pill) => (
                  <Badge key={pill.key} label={pill.label} tone="accent" />
                ))}
              </Pressable>
              <Button
                label={t("games.action.resetFilters")}
                size="compact"
                testID="games-filter-collapsed-reset"
                variant="plain"
                onPress={resetAllFilters}
              />
            </View>
          ) : null}

          {effectiveHubView === "games" &&
          service.getSettings().onboarding?.gamesGuideSeen !== true ? (
            <ContextualGuideCard
              body={t("onboarding.gamesTip.body")}
              dismissLabel={t("onboarding.gotIt")}
              dismissTestID="games-guide-dismiss"
              icon="whatsNew"
              testID="games-first-use-guide"
              title={t("onboarding.gamesTip.title")}
              tone="accent"
              onDismiss={() => {
                const settings = service.getSettings();
                service.saveSettings({
                  ...settings,
                  onboarding: {
                    ...(settings.onboarding ?? defaultOnboardingGuideProgress()),
                    gamesGuideSeen: true
                  }
                });
                setRevision((current) => current + 1);
              }}
            />
          ) : null}

          {effectiveHubView !== "games" && batch.state.status !== "idle" ? (
            <BatchAnalysisBanner
              compact
              state={batch.state}
              testID="games-subtab-batch-strip"
              onCancel={batch.cancel}
              onDismiss={batch.dismiss}
              onOpenGames={() => setHubView("games")}
              onPause={batch.pause}
              onResume={batch.resume}
            />
          ) : null}

          {effectiveHubView !== "openings" &&
          (effectiveOpeningAnalysisState.status === "running" ||
            effectiveOpeningAnalysisState.status === "paused" ||
            effectiveOpeningAnalysisState.status === "error") &&
          !(
            effectiveOpeningAnalysisState.status === "paused" &&
            effectiveOpeningAnalysisState.completed === 0 &&
            batch.state.status !== "idle"
          ) ? (
            <OpeningAnalysisBanner
              state={effectiveOpeningAnalysisState}
              testID="games-subtab-opening-strip"
              onOpenOpenings={() => {
                if (
                  effectiveOpeningAnalysisState.targetColor === "w" ||
                  effectiveOpeningAnalysisState.targetColor === "b"
                ) {
                  onOpeningColorChange?.(effectiveOpeningAnalysisState.targetColor);
                }
                setHubView("openings");
              }}
              onPause={openingNodeAnalysis.pause}
              onResume={openingNodeAnalysis.resume}
              onRetry={openingNodeAnalysis.retry}
            />
          ) : null}

          {effectiveHubView === "openings" ? (
            <>
              {openingLoadError ? (
                <Section testID="openings-load-error">
                  <View style={styles.openingsLoadingBox}>
                    <AppText style={styles.openingsLoadingTitle} variant="caption">
                      {t("openings.loadError")}
                    </AppText>
                    {onRetryOpeningLoad ? (
                      <Button
                        label={t("openings.action.retry")}
                        size="compact"
                        testID="openings-load-retry"
                        variant="secondary"
                        onPress={onRetryOpeningLoad}
                      />
                    ) : null}
                  </View>
                </Section>
              ) : null}
              {openingSnapshot ? (
                <OpeningsHubView
                  adaptiveLayout={adaptiveLayout}
                  analysisState={effectiveOpeningAnalysisState}
                  blackAnalysis={openingSnapshot.analysis.black}
                  blackTree={openingSnapshot.trees.black}
                  cachedEvalCount={openingSnapshot.cachedEvalCount}
                  canBackfillMaia={openingNodeAnalysis.hasPolicyModel}
                  canRunPhase2={canRunOpeningAnalysis}
                  {...(openingColor !== undefined ? { color: openingColor } : {})}
                  evalCoverage={openingSnapshot.evalCoverage}
                  initialColor={initialOpeningColor}
                  {...(openingsUiState ? { persistedUiState: openingsUiState } : {})}
                  {...(onOpeningsUiStateChange
                    ? { onPersistedUiStateChange: onOpeningsUiStateChange }
                    : {})}
                  whiteAnalysis={openingSnapshot.analysis.white}
                  whiteTree={openingSnapshot.trees.white}
                  {...(onOpeningColorChange ? { onColorChange: onOpeningColorChange } : {})}
                  {...(openingPuzzlesByColor ? { openingPuzzles: openingPuzzlesByColor } : {})}
                  onBrowseOpeningPuzzles={handleBrowseOpeningPuzzles}
                  {...(onPracticeMyGamePuzzles
                    ? { onPracticeOpeningPuzzles: handlePracticeOpeningPuzzles }
                    : {})}
                  onPausePhase2={openingNodeAnalysis.pause}
                  onResumePhase2={openingNodeAnalysis.resume}
                  onRetryPhase2={openingNodeAnalysis.retry}
                  {...(openingTriageDecisions
                    ? { triageDecisions: openingTriageDecisions }
                    : {})}
                  {...(onRestoreOpeningTriage
                    ? { onRestoreTriage: onRestoreOpeningTriage }
                    : {})}
                  onSelectNode={handleSelectOpeningNode}
                  onStartDeepScan={handleStartOpeningDeepScan}
                  onStartPhase2={handleStartOpeningPhase2}
                />
              ) : !openingLoadError ? (
                <Section testID="openings-loading-card">
                  <View style={styles.openingsLoadingBox}>
                    <View style={styles.openingsLoadingHeader}>
                      <ActivityIndicator color={theme.colors.accent.s600} size="small" />
                      <AppText style={styles.openingsLoadingTitle} variant="caption">
                        {openingLoadProgress && openingLoadProgress.total > 0
                          ? `${t("openings.loading")} (${openingLoadProgress.completed}/${openingLoadProgress.total})`
                          : t("openings.loading")}
                      </AppText>
                    </View>
                    {openingLoadProgress && openingLoadProgress.total > 0 ? (
                      <View style={styles.openingsLoadingTrack} testID="openings-loading-bar">
                        <View
                          style={[
                            styles.openingsLoadingFill,
                            {
                              width: `${Math.max(
                                4,
                                Math.min(
                                  100,
                                  Math.round(
                                    (openingLoadProgress.completed / openingLoadProgress.total) * 100
                                  )
                                )
                              )}%`
                            }
                          ]}
                        />
                      </View>
                    ) : null}
                  </View>
                </Section>
              ) : null}
            </>
          ) : effectiveHubView === "puzzles" ? (
            <View style={styles.puzzlesTabSection} testID="games-puzzles-view">
              {filteredOrderedUserPuzzles.length > 0 ? (
                <View style={styles.quickActionRow}>
                  {onPracticeMyGamePuzzles ? (
                    <Button
                      icon="play"
                      label={t(
                        effectivePuzzlePhaseFilter === "opening"
                          ? "games.action.practiceOpeningPuzzles"
                          : hasActiveFilters
                            ? "games.action.practiceFilteredPuzzles"
                            : "games.action.practicePuzzles",
                        {
                          count: filteredOrderedUserPuzzles.length
                        }
                      )}
                      stretch
                      testID="games-practice-puzzles-cta"
                      onPress={() => {
                        if (
                          effectiveAccountFilter !== "all" ||
                          effectivePuzzlePhaseFilter !== "all" ||
                          effectivePuzzleColorFilter !== "all" ||
                          effectivePuzzleKindFilter !== "all" ||
                          effectivePuzzleDifficultyFilter !== "all" ||
                          effectivePuzzleThemeFilter !== "all"
                        ) {
                          onPracticeMyGamePuzzles({
                            puzzleIds: filteredOrderedUserPuzzles.map((p) => p.id),
                            initialIndex: 0
                          });
                        } else {
                          onPracticeMyGamePuzzles({
                            ...(effectiveTimeClassFilter !== "all"
                              ? { timeClass: effectiveTimeClassFilter }
                              : {})
                          });
                        }
                      }}
                    />
                  ) : null}
                  <View style={styles.puzzlesTabActions}>
                    {visibleRecommendedPuzzles.length > 0 ? (
                      <View style={styles.recommendedActionGroup}>
                        <Button
                          disabled={allVisibleRecommendedEnrolled}
                          label={
                            allVisibleRecommendedEnrolled
                              ? t("games.puzzles.recommendedInReview")
                              : t("games.puzzles.addRecommendedToReview", {
                                  count: visibleRecommendedPuzzles.length
                                })
                          }
                          size="compact"
                          testID="games-puzzles-add-recommended-review"
                          variant={allVisibleRecommendedEnrolled ? "plain" : "secondary"}
                          onPress={() => handleAddUserPuzzlesToReview(visibleRecommendedPuzzles)}
                        />
                        <Pressable
                          accessibilityLabel={t("games.puzzles.recommendedInfoA11y")}
                          accessibilityRole="button"
                          accessibilityState={{ expanded: recommendedInfoOpen }}
                          style={({ pressed }) => [
                            styles.infoButton,
                            recommendedInfoOpen ? styles.infoButtonActive : null,
                            pressed ? styles.pressed : null
                          ]}
                          testID="games-puzzles-recommended-info"
                          onPress={() => setRecommendedInfoOpen((current) => !current)}
                        >
                          <AppText
                            style={
                              recommendedInfoOpen
                                ? styles.infoButtonTextActive
                                : styles.infoButtonText
                            }
                            variant="caption"
                          >
                            ?
                          </AppText>
                        </Pressable>
                      </View>
                    ) : null}
                    <Button
                      disabled={allVisiblePuzzlesEnrolled}
                      label={
                        allVisiblePuzzlesEnrolled
                          ? t("games.puzzles.allInReview")
                          : t("games.puzzles.addAllToReview")
                      }
                      size="compact"
                      testID="games-puzzles-add-all-review"
                      variant={allVisiblePuzzlesEnrolled ? "plain" : "secondary"}
                      onPress={() => handleAddUserPuzzlesToReview(filteredOrderedUserPuzzles)}
                    />
                  </View>
                  {recommendedInfoOpen ? (
                    <View
                      style={styles.recommendedCriteriaCard}
                      testID="games-puzzles-recommended-criteria"
                    >
                      <AppText variant="footnote">
                        {t("games.puzzles.recommendedCriteriaTitle")}
                      </AppText>
                      <AppText tone="secondary" variant="caption">
                        {t("games.puzzles.recommendedCriteriaBody")}
                      </AppText>
                      {snapshot.effectiveBenchmarkRating !== undefined ? (
                        <AppText
                          testID="games-puzzles-recommended-rating-cap"
                          tone="accent"
                          variant="caption"
                        >
                          {t("games.puzzles.recommendedCriteriaCurrentCap", {
                            level: Math.round(snapshot.effectiveBenchmarkRating),
                            maxRating:
                              Math.round(snapshot.effectiveBenchmarkRating) +
                              DEFAULT_MAX_REVIEW_ABOVE_USER_RATING
                          })}
                        </AppText>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : null}

              {filteredOrderedUserPuzzles.length === 0 ? (
                <Section testID="games-filtered-empty">
                  <View style={styles.filteredEmptyContent}>
                    <AppText tone="secondary" variant="body">
                      {t("games.filter.filteredEmpty")}
                    </AppText>
                    <Button
                      label={t("games.action.resetFilters")}
                      size="compact"
                      testID="games-reset-filters"
                      variant="secondary"
                      onPress={resetAllFilters}
                    />
                  </View>
                </Section>
              ) : (
                <>
                  <Section rows testID="games-puzzles-list">
                    {visiblePuzzles.map((puzzle, index) => {
                    const isOpeningPuzzle = isOpeningPuzzleId(puzzle.id);
                    const openingRecord = isOpeningPuzzle
                      ? service.getOpeningPuzzle(puzzle.id)
                      : undefined;
                    const sourceGame = snapshot.gameById.get(puzzle.gameId);
                    const openingLabel = customThemeLabel("opening", locale);
                    const openingTitle = sourceGame ? gameOpeningLabel(sourceGame)?.split(":")[0]?.trim() : undefined;
                    const openingLine = openingRecord?.canonicalLine ?? puzzle.opponentName;
                    const opponentName =
                      puzzle.opponentName ??
                      (sourceGame ? gameOpponentForUser(sourceGame).username : undefined);
                    const timeClass = puzzle.timeClass
                      ? gameTimeClassLabel(puzzle.timeClass, locale)
                      : sourceGame?.timeClass
                        ? gameTimeClassLabel(sourceGame.timeClass, locale)
                        : "";
                    const dateLabel = puzzle.playedAt
                      ? gameRelativeDateLabel(puzzle.playedAt, nowMs, locale)
                      : sourceGame?.playedAt
                        ? gameRelativeDateLabel(sourceGame.playedAt, nowMs, locale)
                        : "";
                    const moveLabel = t("games.puzzles.moveOnly", { move: puzzle.gameMoveNumber });
                    const headerLine = isOpeningPuzzle
                      ? openingTitle
                        ? `${openingTitle} · ${moveLabel}`
                        : openingLine
                          ? openingLine
                          : moveLabel
                      : opponentName
                        ? t("games.puzzles.vsMove", {
                            opponent: opponentName,
                            move: puzzle.gameMoveNumber
                          })
                        : moveLabel;
                    const metaLine = isOpeningPuzzle
                      ? openingTitle && openingLine
                        ? `${openingLabel} · ${openingLine}`
                        : `${openingLabel} · ${moveLabel}`
                      : [timeClass, dateLabel].filter(Boolean).join(" · ");
                    const inReview = puzzlesReviewState.enrolledPuzzleIds.has(puzzle.id);
                    const curatedThemes = curatedPuzzleThemes(puzzle.themes);
                    const kindLabel =
                      puzzle.puzzleKind === "arrow_duel"
                        ? t("common.arrowDuel")
                        : t("common.standard");
                    const overReviewBand = !isPuzzleWithinReviewBand(puzzle);
                    const hasEstimatedRating =
                      puzzle.ratingSource !== undefined && puzzle.ratingSource !== "game_anchor";
                    const isRecommended = recommendedPuzzleIds.has(puzzle.id);

                    return (
                      <View
                        key={puzzle.id}
                        style={styles.puzzleListRow}
                        testID={`games-puzzle-row-${puzzle.id}`}
                      >
                        <Pressable
                          accessibilityRole="button"
                          disabled={!onPracticeMyGamePuzzles}
                          onPress={() =>
                            onPracticeMyGamePuzzles?.({
                              puzzleIds: filteredOrderedUserPuzzles.map((p) => p.id),
                              initialIndex: index
                            })
                          }
                          style={({ pressed }) => [
                            styles.puzzleListMain,
                            pressed && onPracticeMyGamePuzzles ? styles.pressed : null
                          ]}
                          testID={`games-puzzle-play-${puzzle.id}`}
                        >
                          <AppText numberOfLines={1} variant="subheadline">
                            {headerLine}
                          </AppText>
                          {metaLine ? (
                            <AppText numberOfLines={1} tone="secondary" variant="caption">
                              {metaLine}
                            </AppText>
                          ) : null}
                          <View style={styles.puzzleListBadges}>
                            <Badge label={kindLabel} tone="accent" />
                            {isRecommended ? (
                              <Badge
                                label={t("games.puzzles.recommendedBadge")}
                                testID={`games-puzzle-recommended-${puzzle.id}`}
                                tone="positive"
                              />
                            ) : null}
                            {hasEstimatedRating ? (
                              <Badge
                                label={`~${puzzle.rating}`}
                                tone={overReviewBand ? "warning" : "neutral"}
                              />
                            ) : null}
                            {curatedThemes.slice(0, 2).map((themeId) => (
                              <Badge
                                key={themeId}
                                label={customThemeLabel(themeId, locale)}
                                tone="neutral"
                              />
                            ))}
                          </View>
                        </Pressable>

                        <View style={styles.puzzleListTrailing}>
                          <Button
                            label={
                              inReview
                                ? t("games.puzzles.inReview")
                                : t("games.puzzles.addToReview")
                            }
                            size="compact"
                            style={[
                              styles.puzzleListTrailingButton,
                              inReview ? styles.puzzleListPlainButton : null
                            ]}
                            testID={`games-puzzle-review-toggle-${puzzle.id}`}
                            variant={inReview ? "plain" : "secondary"}
                            onPress={() => handleToggleUserPuzzleReview(puzzle)}
                          />
                          <Button
                            label={
                              isOpeningPuzzle && openingRecord && onOpenOpeningNode
                                ? `${openingLabel} ›`
                                : t("games.puzzles.openGame")
                            }
                            size="compact"
                            style={[
                              styles.puzzleListTrailingButton,
                              styles.puzzleListPlainButton
                            ]}
                            testID={`games-puzzle-open-game-${puzzle.id}`}
                            variant="plain"
                            onPress={() => {
                              if (isOpeningPuzzle && openingRecord && onOpenOpeningNode) {
                                onOpenOpeningNode({
                                  color: openingRecord.color,
                                  fenKey: openingRecord.fenKey
                                });
                              } else {
                                onOpenGameReview(puzzle.gameId);
                              }
                            }}
                          />
                        </View>
                      </View>
                    );
                  })}
                  </Section>
                  {filteredOrderedUserPuzzles.length > visiblePuzzles.length ? (
                    <View style={styles.loadOlderFooter}>
                      <Button
                        label={t("games.action.showMore", {
                          shown: visiblePuzzles.length,
                          total: filteredOrderedUserPuzzles.length
                        })}
                        stretch
                        testID="games-puzzles-show-more"
                        variant="secondary"
                        onPress={() =>
                          setVisiblePuzzlesLimit((limit) => limit + PUZZLES_PAGE_SIZE)
                        }
                      />
                    </View>
                  ) : null}
                </>
              )}
            </View>
          ) : (
            <>
              {filteredDiagnosis ? (
                <InGameDiagnosisCard
                  diagnosis={filteredDiagnosis}
                onPracticeBlindspotTheme={
                  onPracticeBlindspotFocusedRun || onPracticeMyGamePuzzles
                    ? (theme, blindspot) => {
                        if (blindspot?.statisticallySignificant && onPracticeBlindspotFocusedRun) {
                          const profileSnapshot = service.getTacticalProfileSnapshot?.();
                          const matchedQ1Signal = profileSnapshot?.evaluation.signals.find(
                            (signal) =>
                              signal.status === "recommended" &&
                              signal.theme === theme &&
                              signal.provenance === "pack_and_games"
                          );
                          onPracticeBlindspotFocusedRun({
                            theme,
                            taskFamily: matchedQ1Signal?.taskFamily ?? "arrow_duel",
                            preferRecognitionMix: matchedQ1Signal === undefined
                          });
                          return;
                        }
                        if (!onPracticeMyGamePuzzles) {
                          return;
                        }
                        if (effectiveAccountFilter !== "all") {
                          const scopedGames = service.listImportedGames({
                            ...buildGamesSqlFilter(
                              effectiveAccountFilter,
                              effectiveTimeClassFilter,
                              "analyzed"
                            ),
                            omitPgn: true
                          });
                          const scopedIds = new Set(scopedGames.map((g) => g.id));
                          const matchingIds = service
                            .listUserPuzzles({ themes: [theme] })
                            .filter((puzzle) => scopedIds.has(puzzle.gameId))
                            .map((puzzle) => puzzle.id);
                          if (matchingIds.length > 0) {
                            onPracticeMyGamePuzzles({ puzzleIds: matchingIds, initialIndex: 0 });
                            return;
                          }
                        }
                        onPracticeMyGamePuzzles({
                          themes: [theme],
                          ...(effectiveTimeClassFilter !== "all"
                            ? { timeClass: effectiveTimeClassFilter }
                            : {})
                        });
                      }
                    : undefined
                }
                />
              ) : null}

              <BatchAnalysisBanner
                state={batch.state}
                onCancel={batch.cancel}
                onDismiss={batch.dismiss}
                onPause={batch.pause}
                onResume={batch.resume}
              />

              {!batchBusy &&
              batch.state.status === "idle" &&
              !selectMode &&
              unanalyzedCount > 0 &&
              snapshot.userPuzzleCount === 0 ? (
                <View style={styles.analyzePromptCard} testID="games-analyze-prompt-card">
                  <AppText variant="headline">{t("games.analyzePrompt.title")}</AppText>
                  <Button
                    label={t("games.analyzePrompt.action", { count: unanalyzedCount })}
                    size="compact"
                    testID="games-analyze-recent"
                    variant="primary"
                    onPress={handleAnalyzeAll}
                  />
                </View>
              ) : null}

              {!batchBusy && (unanalyzedCount > 0 || filteredGamesTotalCount > 0) ? (
                <View style={styles.controlsStrip} testID="games-top-bar">
                  {selectMode ? (
                    <View style={styles.selectionBar} testID="games-selection-bar">
                      <Button
                        label={
                          allFilteredGamesSelected
                            ? t("games.selection.deselectAll")
                            : t("games.selection.selectAllFiltered", {
                                count: filteredGamesTotalCount
                              })
                        }
                        size="compact"
                        testID="games-select-all-filtered"
                        variant="secondary"
                        onPress={handleToggleSelectAllFiltered}
                      />
                      {devToolsEnabled ? (
                        <Button
                          disabled={activeSelectedGameIds.length === 0}
                          label={t("games.dev.reanalyzeSelected", {
                            count: activeSelectedGameIds.length
                          })}
                          size="compact"
                          testID="games-dev-reanalyze-selected"
                          variant="secondary"
                          onPress={handleReanalyzeSelected}
                        />
                      ) : null}
                      <Button
                        disabled={activeSelectedGameIds.length === 0}
                        label={t("games.selection.deleteSelected", {
                          count: activeSelectedGameIds.length
                        })}
                        size="compact"
                        testID="games-delete-selected"
                        variant="destructive"
                        onPress={() => setBulkDeleteConfirmOpen(true)}
                      />
                      <Button
                        label={t("common.done")}
                        size="compact"
                        testID="games-select-done"
                        variant="plain"
                        onPress={exitSelectMode}
                      />
                    </View>
                  ) : (
                    <View style={styles.secondaryActionRow}>
                      {unanalyzedCount > 0 &&
                      !(batch.state.status === "idle" && snapshot.userPuzzleCount === 0) ? (
                        <Button
                          label={t("games.action.analyzeAll", { count: unanalyzedCount })}
                          size="compact"
                          testID="games-analyze-recent"
                          variant="secondary"
                          onPress={handleAnalyzeAll}
                        />
                      ) : null}
                      {filteredGamesTotalCount > 0 ? (
                        <Button
                          label={t("games.action.select")}
                          size="compact"
                          testID="games-select-toggle"
                          variant="secondary"
                          onPress={() => {
                            setSelectedGameIds(new Set());
                            setBulkDeleteConfirmOpen(false);
                            setSelectMode(true);
                          }}
                        />
                      ) : null}
                    </View>
                  )}
                  {selectMode && bulkDeleteConfirmOpen && activeSelectedGameIds.length > 0 ? (
                    <View style={styles.bulkDeleteConfirmCard} testID="games-bulk-delete-confirm">
                      <AppText tone="secondary" variant="footnote">
                        {t("games.delete.bulkConfirmBody", {
                          count: activeSelectedGameIds.length
                        })}
                      </AppText>
                      <View style={styles.secondaryActionRow}>
                        <Button
                          label={t("games.delete.bulkConfirmAction", {
                            count: activeSelectedGameIds.length
                          })}
                          size="compact"
                          testID="games-bulk-delete-confirm-submit"
                          variant="destructive"
                          onPress={handleConfirmBulkDelete}
                        />
                        <Button
                          label={t("common.cancel")}
                          size="compact"
                          testID="games-bulk-delete-confirm-cancel"
                          variant="secondary"
                          onPress={() => setBulkDeleteConfirmOpen(false)}
                        />
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}

              {filteredGamesTotalCount === 0 ? (
                <Section testID="games-filtered-empty">
                  <View style={styles.filteredEmptyContent}>
                    <AppText tone="secondary" variant="body">
                      {t("games.filter.filteredEmpty")}
                    </AppText>
                    <Button
                      label={t("games.action.resetFilters")}
                      size="compact"
                      testID="games-reset-filters"
                      variant="secondary"
                      onPress={resetAllFilters}
                    />
                  </View>
                </Section>
              ) : (
                <Section rows testID="games-list">
                  {visibleGames.some((game) => game.analysisStatus === "complete") ? (
                    <View style={styles.gamesListHeader} testID="games-list-column-header">
                      <AppText tone="secondary" variant="caption">
                        {t("games.list.headerGame")}
                      </AppText>
                      <AppText tone="secondary" variant="caption">
                        {t("games.list.headerAccuracyPuzzles")}
                      </AppText>
                    </View>
                  ) : null}
                  {visibleGames.map((game) => (
                    <GameRow
                      key={game.id}
                      game={game}
                      nowMs={nowMs}
                      selectMode={selectMode}
                      selected={selectMode && selectedGameIds.has(game.id)}
                      onPress={() => {
                        if (selectMode) {
                          toggleGameSelection(game.id);
                        } else {
                          onOpenGameReview(game.id);
                        }
                      }}
                    />
                  ))}
                </Section>
              )}

              {filteredGamesTotalCount > visibleGames.length ? (
                <View style={styles.loadOlderFooter}>
                  <Button
                    label={t("games.action.showMore", {
                      shown: visibleGames.length,
                      total: filteredGamesTotalCount
                    })}
                    stretch
                    testID="games-show-more"
                    variant="secondary"
                    onPress={() => setVisibleGamesLimit((limit) => limit + GAMES_PAGE_SIZE)}
                  />
                </View>
              ) : null}

              {snapshot.linkedAccounts.length > 0 && effectiveAccountFilter !== "pgn" ? (
                <View style={styles.loadOlderFooter}>
                  <Button
                    disabled={syncing || loadingOlder}
                    label={
                      loadingOlder
                        ? t("games.action.importingOlder")
                        : t("games.action.importOlder")
                    }
                    stretch
                    testID="games-load-older"
                    variant="secondary"
                    onPress={handlePressImportMore}
                  />
                </View>
              ) : null}
            </>
          )}
        </>
      )}

      {olderPickerOpen ? (
        <AppModal
          animationType="fade"
          transparent
          visible
          onRequestClose={() => setOlderPickerOpen(false)}
        >
          <SafeAreaModalBackdrop style={styles.pickerBackdrop}>
            <View
              accessibilityViewIsModal
              style={styles.pickerSheet}
              testID="games-import-older-picker"
            >
              <View style={styles.pickerHeader}>
                <AppText accessibilityRole="header" style={styles.pickerTitle} variant="headline">
                  {t("games.olderPicker.title")}
                </AppText>
                <Button
                  accessibilityLabel={t("common.close")}
                  label={t("common.close")}
                  size="compact"
                  testID="games-older-picker-close"
                  variant="plain"
                  onPress={() => setOlderPickerOpen(false)}
                />
              </View>
              <View style={styles.pickerList}>
                {snapshot.linkedAccounts.map((account) => {
                  const platformLabel = gamePlatformLabel(account.platform, locale);
                  const count = service.countImportedGames({
                    platform: account.platform,
                    username: account.username
                  });
                  return (
                    <Pressable
                      key={`${account.platform}:${account.username}`}
                      accessibilityRole="button"
                      style={({ pressed }) => [
                        styles.pickerAccountRow,
                        pressed ? styles.gameRowPressed : null
                      ]}
                      testID={`games-older-picker-${account.platform}-${account.username}`}
                      onPress={() => {
                        setOlderPickerOpen(false);
                        void handleImportOlderGames(account);
                      }}
                    >
                      <View style={styles.pickerAccountCopy}>
                        <AppText variant="headline">{account.username}</AppText>
                        <AppText tone="secondary" variant="footnote">
                          {`${platformLabel} · ${t("games.batch.gamesCount", { count })}`}
                        </AppText>
                      </View>
                      <View style={styles.gameRowLeading}>
                        <Badge label={t("games.action.importOlderShort")} tone="accent" />
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </SafeAreaModalBackdrop>
        </AppModal>
      ) : null}

      <GamesImportModal
        busy={syncing || loadingOlder}
        errorMessage={modalError}
        initialTab={modalInitialTab}
        linkedAccounts={snapshot.linkedAccounts}
        statusMessage={modalStatus}
        unanalyzedCount={unanalyzedCount}
        visible={modalOpen}
        onClearFeedback={() => {
          setModalError(null);
          setModalStatus(null);
        }}
        onClose={() => setModalOpen(false)}
        onImportOlderForAccount={(account) =>
          handleImportOlderGames(account, { fromImportModal: true })
        }
        onImportPgn={handleImportPgn}
        onLinkAndSync={handleLinkAndSync}
        onRemoveAccount={handleRemoveAccount}
        onStartAnalyzing={
          !batchBusy && unanalyzedCount > 0
            ? () => {
                setModalOpen(false);
                const pending = loadUnanalyzedGames();
                if (pending.length > 0) {
                  batch.startBatch(pending);
                }
              }
            : undefined
        }
      />
    </View>
  );
}

function LinkedAccountPill({
  account,
  onPress
}: {
  account: LinkedGameAccount;
  onPress: () => void;
}): React.JSX.Element {
  const styles = useStyles();
  const { locale } = useTranslation();
  const platformLabel = gamePlatformLabel(account.platform, locale);
  return (
    <Pressable
      accessibilityLabel={`${platformLabel}: ${account.username}`}
      accessibilityRole="button"
      style={({ pressed }) => [styles.accountPill, pressed ? styles.pressed : null]}
      testID={`games-account-pill-${account.platform}-${account.username}`}
      onPress={onPress}
    >
      <AppText style={styles.accountPillText} variant="footnote">
        {`${platformLabel} · ${account.username}`}
      </AppText>
    </Pressable>
  );
}

function GameRow({
  game,
  nowMs,
  selectMode = false,
  selected = false,
  onPress
}: {
  game: StoredImportedGame;
  nowMs: number;
  selectMode?: boolean;
  selected?: boolean;
  onPress: () => void;
}): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { locale, t } = useTranslation();

  const outcome = gameOutcomeForUser(game);
  const opponent = gameOpponentForUser(game);
  const accuracy = gameUserAccuracy(game);
  const timeClass = gameTimeClassLabel(game.timeClass, locale);
  const colorLabel = game.userColor === "w" ? t("common.white") : t("common.black");
  const dateLabel = gameRelativeDateLabel(game.playedAt, nowMs, locale);

  const isUnnamedPgn =
    game.platform === "pgn" &&
    game.white.username === "White" &&
    game.black.username === "Black";
  const opponentDisplayName = isUnnamedPgn
    ? t("games.row.pgnFallbackTitle")
    : game.platform === "pgn" && opponent.username === "White"
      ? t("common.white")
      : game.platform === "pgn" && opponent.username === "Black"
        ? t("common.black")
        : opponent.username;
  const opponentLine = opponent.rating !== undefined
    ? `${opponentDisplayName} (${opponent.rating})`
    : opponentDisplayName;
  const opening = useMemo(() => gameOpeningLabel({ pgn: game.pgn })?.split(":")[0], [game.pgn]);
  const metaLine = [colorLabel, timeClass, dateLabel].filter(Boolean).join(" · ");

  const badgeTone =
    outcome === "win"
      ? "positive"
      : outcome === "loss"
        ? "negative"
        : "neutral";

  const statusSlot = (() => {
    if (game.analysisStatus === "complete") {
      const label =
        accuracy !== undefined
          ? game.puzzleCount > 0
            ? t("games.row.accuracyWithPuzzles", {
                percent: accuracy,
                puzzles: t("common.puzzlesCount", { count: game.puzzleCount })
              })
            : t("games.row.accuracy", { percent: accuracy })
          : game.puzzleCount > 0
            ? t("common.puzzlesCount", { count: game.puzzleCount })
            : t("games.action.review");
      return (
        <View style={styles.completeStatus}>
          <AppText testID={`game-row-status-${game.id}`} tone="accent" variant="footnote">
            {label}
          </AppText>
          <Icon color={theme.colors.text.tertiary} name="chevronRight" size={15} weight="semibold" />
        </View>
      );
    }
    if (game.analysisStatus === "partial" || game.analysisStatus === "pass1_done") {
      return (
        <Badge
          label={t("games.action.resume")}
          testID={`game-row-status-${game.id}`}
          tone="warning"
        />
      );
    }
    return (
      <Badge
        label={t("games.action.review")}
        testID={`game-row-status-${game.id}`}
        tone="accent"
      />
    );
  })();

  return (
    <Pressable
      accessibilityLabel={t("games.row.openA11y", {
        result: gameResultLabel(outcome, locale),
        opponent: opponentLine,
        meta: [metaLine, opening].filter(Boolean).join(" · ")
      })}
      accessibilityRole={selectMode ? "checkbox" : "button"}
      accessibilityState={selectMode ? { checked: selected } : undefined}
      style={({ pressed }) => [styles.gameRow, pressed ? styles.gameRowPressed : null]}
      testID={`game-row-${game.id}`}
      onPress={onPress}
    >
      {selectMode ? (
        <View
          style={[
            styles.selectCheckCircle,
            selected ? styles.selectCheckCircleSelected : null
          ]}
          testID={`game-row-check-${game.id}`}
        >
          {selected ? (
            <Icon color={theme.colors.text.onAccent} name="check" size={13} weight="bold" />
          ) : null}
        </View>
      ) : null}
      <View style={styles.gameRowLeading}>
        <Badge
          label={gameResultShortLabel(outcome, locale)}
          testID={`game-row-result-${game.id}`}
          tone={badgeTone}
        />
      </View>
      <View style={styles.gameRowCopy}>
        <AppText ellipsizeMode="tail" numberOfLines={1} variant="headline">
          {opponentLine}
        </AppText>
        <View style={styles.gameRowMeta}>
          <View
            style={[
              styles.colorSwatch,
              game.userColor === "w" ? styles.colorSwatchWhite : styles.colorSwatchBlack
            ]}
          />
          <AppText ellipsizeMode="tail" numberOfLines={1} style={styles.gameRowMetaText} tone="secondary" variant="footnote">
            {metaLine}
          </AppText>
        </View>
        {opening ? (
          <AppText numberOfLines={1} tone="secondary" variant="caption" testID={`game-opening-${game.id}`}>
            {opening}
          </AppText>
        ) : null}
      </View>
      <View style={styles.gameRowTrailing}>{statusSlot}</View>
    </Pressable>
  );
}

const useStyles = makeStyles((theme) => ({
  container: {
    gap: theme.spacing.group,
    width: "100%"
  },
  containerWide: {
    alignSelf: "center",
    maxWidth: 760
  },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 8,
    justifyContent: "space-between",
    minHeight: theme.metrics.minTarget
  },
  headerTitle: {
    flexShrink: 1
  },
  emptySection: {
    marginTop: 8
  },
  emptyContent: {
    alignItems: "center",
    gap: 16,
    paddingVertical: 16
  },
  emptyTitle: {
    textAlign: "center"
  },
  emptySubtitle: {
    textAlign: "center"
  },
  emptyICloudRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "center",
    maxWidth: "100%",
    paddingVertical: 4
  },
  emptyICloudText: {
    flexShrink: 1,
    textAlign: "center"
  },
  emptyActions: {
    alignSelf: "stretch",
    gap: 10
  },
  linkedPillsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "center"
  },
  controlsStrip: {
    gap: 10
  },
  accountRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  accountPill: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.capsule,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 12,
    paddingVertical: 6
  },
  accountPillText: {
    backgroundColor: theme.colors.surface,
    color: theme.colors.text.primary
  },
  pressed: {
    opacity: 0.7
  },
  quickActionRow: {
    gap: 10
  },
  secondaryActionRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  selectionBar: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  bulkDeleteConfirmCard: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.control,
    borderWidth: 1,
    gap: 8,
    padding: 12
  },
  selectCheckCircle: {
    alignItems: "center",
    borderColor: theme.colors.border.strong,
    borderRadius: 11,
    borderWidth: 1.5,
    height: 22,
    justifyContent: "center",
    width: 22
  },
  selectCheckCircleSelected: {
    backgroundColor: theme.colors.accent.fill,
    borderColor: theme.colors.accent.fill
  },
  filtersBlock: {
    gap: 8
  },
  filterRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  syncIconButton: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.radius.pill,
    borderWidth: 1,
    height: 36,
    justifyContent: "center",
    width: 36
  },
  headerActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8
  },
  filtersDrawer: {
    gap: 8,
    paddingBottom: 4
  },
  filterResetRow: {
    alignItems: "flex-start"
  },
  collapsedFilterBar: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    minHeight: 32
  },
  collapsedFilterSummary: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    minHeight: 32
  },
  puzzlesTabSection: {
    gap: 10
  },
  puzzlesTabActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  recommendedActionGroup: {
    alignItems: "center",
    flexDirection: "row",
    gap: 4
  },
  infoButton: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    height: 28,
    justifyContent: "center",
    width: 28
  },
  infoButtonActive: {
    backgroundColor: theme.colors.accent.fill,
    borderColor: theme.colors.accent.fill
  },
  infoButtonText: {
    color: theme.colors.text.secondary,
    fontWeight: theme.fontWeight.bold
  },
  infoButtonTextActive: {
    color: theme.colors.text.onAccent,
    fontWeight: theme.fontWeight.bold
  },
  recommendedCriteriaCard: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.control,
    borderWidth: 1,
    gap: 4,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  loadOlderFooter: {
    paddingTop: 2,
    width: "100%"
  },
  pickerBackdrop: {
    backgroundColor: theme.colors.scrim,
    flex: 1,
    justifyContent: "flex-end",
    padding: 16
  },
  pickerSheet: {
    alignSelf: "center",
    backgroundColor: theme.colors.surfaceRaised,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.sheet,
    borderWidth: 1,
    gap: 12,
    maxWidth: 480,
    padding: 16,
    width: "100%"
  },
  pickerHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between"
  },
  pickerTitle: {
    flex: 1
  },
  pickerList: {
    gap: 8
  },
  pickerAccountRow: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.control,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 12
  },
  pickerAccountCopy: {
    flex: 1,
    gap: 2,
    minWidth: 0
  },
  puzzleListRow: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  puzzleListMain: {
    flex: 1,
    gap: 4,
    minWidth: 0
  },
  puzzleListBadges: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 4,
    marginTop: 2
  },
  puzzleListTrailing: {
    alignItems: "flex-end",
    flexShrink: 0,
    gap: 4
  },
  puzzleListTrailingButton: {
    alignSelf: "flex-end"
  },
  puzzleListPlainButton: {
    paddingRight: 0
  },
  errorBanner: {
    backgroundColor: theme.colors.danger.s100,
    borderRadius: theme.shape.card,
    gap: 8,
    padding: 12
  },
  errorText: {
    backgroundColor: theme.colors.danger.s100,
    color: theme.colors.danger.s600
  },
  errorActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  filteredEmptyContent: {
    alignItems: "center",
    gap: 12,
    paddingVertical: 12
  },
  gamesListHeader: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    flexDirection: "row",
    justifyContent: "space-between",
    paddingLeft: 12,
    paddingRight: 33,
    paddingVertical: 7
  },
  gameRow: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    flexDirection: "row",
    gap: 10,
    minHeight: theme.metrics.rowMinHeight + 6,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  gameRowPressed: {
    backgroundColor: theme.colors.surfaceStrong
  },
  gameRowLeading: {
    alignItems: "center",
    flexShrink: 0,
    justifyContent: "center"
  },
  gameRowCopy: {
    flex: 1,
    flexShrink: 1,
    gap: 2,
    minWidth: 0
  },
  gameRowMeta: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6
  },
  gameRowMetaText: {
    flex: 1
  },
  colorSwatch: {
    borderColor: theme.colors.border.strong,
    borderRadius: 2,
    borderWidth: 1,
    height: 9,
    width: 9
  },
  colorSwatchWhite: {
    backgroundColor: theme.name === "dark" ? theme.colors.surfaceInverse : theme.colors.surface
  },
  colorSwatchBlack: {
    backgroundColor: theme.name === "dark" ? theme.colors.surfaceSunken : theme.colors.surfaceInverse
  },
  gameRowTrailing: {
    alignItems: "flex-end",
    flexShrink: 0
  },
  completeStatus: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6
  },
  analyzePromptCard: {
    alignItems: "flex-start",
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.card,
    borderWidth: 1,
    gap: 10,
    padding: 12
  },
  openingsLoadingBox: {
    gap: 10,
    paddingVertical: 8
  },
  openingsLoadingHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10
  },
  openingsLoadingTitle: {
    color: theme.colors.text.secondary,
    flex: 1
  },
  openingsLoadingTrack: {
    backgroundColor: theme.colors.surfaceSunken,
    borderRadius: theme.shape.capsule,
    height: 6,
    overflow: "hidden"
  },
  openingsLoadingFill: {
    backgroundColor: theme.colors.accent.s500,
    height: "100%"
  }
}));
