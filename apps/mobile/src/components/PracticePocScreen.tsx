import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View
} from "react-native";
import {
  GestureHandlerRootView,
  LegacyScrollView
} from "react-native-gesture-handler";
import {
  canPresentWhatsNew,
  classifyMaiaTimeControl,
  arrowDuelReplyCuePresentationFor,
  buildSprintConfig,
  collectHistoryRatingKeys,
  DEFAULT_OPPONENT_REPLY_SECONDS,
  defaultOnboardingGuideProgress,
  defaultSprintConfig,
  evaluateSprintClocks,
  isReviewOverdue,
  OPPONENT_REPLY_MAX_SECONDS,
  RATING_FLOOR,
  resetContextualOnboardingGuides,
  resetSprintGuideProgress,
  SERVER_CURATED_THEME_PRESENTATION
} from "../../../../packages/core/src/index.ts";
import type {
  PremoveMode,
  PuzzleFeedback,
  SessionReplayItem,
  SprintMode,
  SprintResultSummary,
  TacticalProfileTaskFamily,
  SprintState
} from "../../../../packages/core/src/index.ts";
import {
  ActiveSprintConflictError,
  type PracticeService
} from "../../../../packages/storage/src/practice-service.ts";
import {
  DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES,
  type GameReviewAutoSyncCooldownMinutes
} from "../../../../packages/storage/src/practice-store.ts";
import {
  seededPuzzleCount,
  type MobilePuzzleSource
} from "../platform/mobilePractice.ts";
import type {
  MobilePlatformCapabilities
} from "../platform/mobilePlatformCapabilities.ts";
import { arePracticeTestControlsEnabled, isPracticeDebugEnabled } from "../releaseConfig.ts";
import { isStoreAssetCaptureEnabled } from "../platform/testLaunchConfig.ts";
import { usePracticeRunManagement } from "./usePracticeRunManagement.ts";
import {
  useThemeChoiceSelection
} from "./useThemeChoiceSelection.ts";
import type {
  ArrowDuelReplyChallengeDesignPreview
} from "./arrowDuelReplyChallengePreview.ts";
import type {
  MobileBackPrimaryTab,
  MobileBackTab
} from "../navigation/mobileBackContract.ts";
import type {
  MobileSystemBackSource
} from "../navigation/mobileSystemBack.ts";
import type {
  MoveFeedbackPreviewer
} from "./MoveFeedbackSettingsSection.tsx";
import {
  emitCommittedMoveFeedback,
  emitRunReorderPickupFeedback,
  moveFeedbackCueForMove,
  type MoveFeedbackActor
} from "../platform/moveFeedback.ts";
import { createUiHaptics, UiHapticsProvider } from "../platform/uiHaptics.ts";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
  PracticeRunManagementPresentation
} from "./practiceRunPresentation.ts";
import {
  buildPracticeAdaptiveLayout,
  PRACTICE_UI_PADDING as UI_PADDING
} from "./adaptivePracticeLayout.ts";
import { usePracticeViewport } from "./PracticeViewport.tsx";
import {
  NativeTabHost,
  TabContentInsetsReporter,
  type TabContentInsets
} from "../navigation/NativeTabHost.tsx";
import {
  isTopLevelChromeVisible,
  topLevelTabIntent,
  type TopLevelTab
} from "../navigation/topLevelNavigation.ts";
import { SessionGuideOverlay } from "./SessionGuideOverlay.tsx";
import { WhatsNewSheet } from "./WhatsNewSheet.tsx";
import { WelcomeOnboardingSheet } from "./WelcomeOnboardingSheet.tsx";
import { useWhatsNew } from "../whatsNew/useWhatsNew.ts";
import {
  sessionGuideContainerTestID,
  sessionGuideStartLabel,
  sessionGuideStepCopy
} from "./sessionGuideSteps.ts";
import {
  TacticalProfileFlow
} from "./TacticalProfileSection.tsx";
import type { TacticalProfilePresentation } from "./tacticalProfilePresentation.ts";
import { useTacticalProfilePresentation } from "./useTacticalProfilePresentation.ts";
import type {
  ICloudSyncErrorDetailsPresentation,
  ICloudSyncSupportBundlePresentation
} from "./ICloudSyncErrorDetails.tsx";
import {
  HistoryProgressScreen
} from "./HistoryProgressSection.tsx";
import type {
  HistoryProgressPresentation
} from "./historyProgressPresentation.ts";
import {
  useHistoryProgressPresentation
} from "./useHistoryProgressPresentation.ts";
import {
  PersonalBestChallengeHub,
  PersonalBestGuide,
  type PersonalBestChallengeDesignPreview
} from "./PersonalBestChallengeDesign.tsx";
import { SprintResultScreen } from "./SprintResultScreen.tsx";
import { sprintResultDataFromSession } from "./sprintResultPresentation.ts";
import { SurvivalResultScreen } from "./SurvivalResultScreen.tsx";
import { survivalResultDataFromSession } from "./survivalResultPresentation.ts";
import { usePersonalBestController } from "./practice/survival/usePersonalBestController.tsx";

export type {
  PracticeRunDraft,
  PracticeRunKind,
  PracticeRunManagementIntent,
  PracticeRunManagementPresentation,
  PracticeRunPresentation
} from "./practiceRunPresentation.ts";
export type {
  FocusedRunPreview,
  TacticalProfileIntent,
  TacticalProfilePresentation,
  TacticalProfileSignal
} from "./tacticalProfilePresentation.ts";
export type {
  HistoryProgressPoint,
  HistoryProgressPresentation,
  HistoryProgressWeakness,
  HistoryWeaknessEffect,
  HistoryStrengthSeries
} from "./historyProgressPresentation.ts";
export type {
  CustomThemeSelection,
  ThemeCatalogGroup,
  ThemeCatalogPresentation
} from "./practice/shared/themeCatalog.ts";
export type {
  RunReorderPickupFeedback,
  SprintRulesGuidePresentation
} from "./practice/home/PracticeHome.tsx";
export type {
  SprintSessionGuideDesignPreview,
  SprintSessionGuidePresentation
} from "./practice/session/sessionGuideStage.tsx";
export { isAppReviewRequestSurfaceBlocked } from "./practice/shared/useAppReviewPrompt.ts";
import { useAppReviewPrompt } from "./practice/shared/useAppReviewPrompt.ts";
import {
  PredictiveBackDestinationPreview,
  useMobileBackController
} from "./practice/shared/useMobileBackController.tsx";
import { usePracticeMainScrollController } from "./practice/shared/usePracticeMainScrollController.tsx";
import { makeStyles, useBoardAppearance, useTheme } from "../theme/index.ts";
import { LARGE_TITLE_MAX_FONT_SCALE } from "../theme/scales.ts";
import { chessPieceSpriteFor } from "./practice/shared/chessPieceSprite.ts";
import {
  type SupportedLocale,
  translate,
  useTranslation
} from "../i18n/index.ts";
import {
  CUSTOM_INITIAL_RATING_MIN,
  formatDuration,
  formatSprintDurationLabel,
  modeLabel,
  replyPreparationInstruction,
  sprintConfigFor
} from "./practice/shared/practiceUtils.ts";
import {
  ReviewReminderPermissionPrompt,
  scheduledReviewAttemptCount,
  SettingsPanel,
  StockfishDiagnosticsPanel
} from "./practice/settings/SettingsPanel.tsx";
import { useSettingsController } from "./practice/settings/useSettingsController.tsx";
import type {
  CustomThemeSelection,
  ThemeCatalogPresentation
} from "./practice/shared/themeCatalog.ts";
import {
  HistoryPanel
} from "./practice/history/HistoryPanel.tsx";
import { emptyHistoryPerformance } from "./practice/history/HistoryRatingChart.tsx";
import { useHistoryController } from "./practice/history/useHistoryController.ts";
import { CustomSprintSetup } from "./practice/customSetup/CustomSprintSetup.tsx";
import { PracticeRunEditor } from "./practice/runEditor/PracticeRunEditor.tsx";
import {
  PracticeHome,
  type PracticeModeSummary,
  type RunReorderDesignPreview,
  type RunReorderPickupFeedback,
  type SprintRulesGuidePresentation,
  StartConflictPrompt
} from "./practice/home/PracticeHome.tsx";
import { TestPuzzleSourceControl } from "./practice/home/TestPuzzleSourceControl.tsx";
import {
  sideToMoveAccessibilityLabel
} from "./practice/shared/moveSide.ts";
import {
  SessionAbandonConfirmation
} from "./practice/session/SessionStatusBar.tsx";
import {
  ErrorPanel
} from "./practice/session/PracticePrompt.tsx";
import type {
  SprintSessionGuideDesignPreview
} from "./practice/session/sessionGuideStage.tsx";
import {
  useSessionGuideController
} from "./practice/session/useSessionGuideController.tsx";
import {
  useSessionBoardEngine,
  type PreviousAttemptNoticeState,
  type UnclearPromptState
} from "./practice/session/useSessionBoardEngine.tsx";
import {
  bundledCoreCustomEligiblePuzzleCount,
  SPRINT_RULES_PREVIEW_UNCLEAR_ATTEMPT_ID,
  usePracticeSessionController
} from "./practice/session/usePracticeSessionController.tsx";
import { PracticeSessionStage } from "./practice/session/PracticeSessionStage.tsx";
import {
  HistoryAttemptReplayUnavailable,
  ReviewSession
} from "./practice/review/ReviewSession.tsx";
import { ReviewPanel } from "./practice/review/ReviewPanel.tsx";
import { useReviewNavigationController } from "./practice/review/useReviewNavigationController.tsx";
import { GamesHubScreen, type GamesHubView } from "./games/GamesHubScreen.tsx";
import { useBackgroundGamesAutoSync } from "./games/useBackgroundGamesAutoSync.ts";
import {
  OpeningAnalysisBanner,
  OpeningNodeScreen,
  useOpeningNodeAnalysis,
  useOpeningRepertoireController
} from "./openings/index.tsx";
import { BatchAnalysisBanner } from "./games/BatchAnalysisBanner.tsx";
import { ICloudSyncBanner } from "./sync/ICloudSyncBanner.tsx";
import {
  TAB_SWITCH_ICLOUD_SYNC_COOLDOWN_MS,
  type ICloudSyncActivityState
} from "./sync/iCloudSyncActivity.ts";
import { useGamesTabController } from "./games/useGamesTabController.tsx";
import { GameReviewScreen } from "./gameReview/index.tsx";
import { MaiaPlayScreen, type MaiaOpeningSeed } from "./maiaPlay/index.tsx";
import { pickPracticeStyles } from "./practice/shared/practiceStyles.tsx";

interface Props {
  platformCapabilities: MobilePlatformCapabilities;
  arrowDuelTargetCorrect?: number;
  customThemeSelection?: CustomThemeSelection;
  themeCatalogPresentation?: ThemeCatalogPresentation;
  customTargetCorrect?: number;
  debugTrace?: (event: PracticeDebugTraceEvent) => void;
  feedbackIssuesOpener?: (url: string) => Promise<void>;
  historyProgressPresentation?: HistoryProgressPresentation;
  iCloudSyncActivityOverride?: ICloudSyncActivityState;
  iCloudSyncErrorDetails?: ICloudSyncErrorDetailsPresentation;
  iCloudSyncSupportBundle?: ICloudSyncSupportBundlePresentation;
  currentTimeMs?: () => number;
  sprintGuidanceEnabled?: boolean;
  moveFeedbackSettings?: {
    preview?: MoveFeedbackPreviewer;
  };
  personalBestChallengeDesignPreview?: PersonalBestChallengeDesignPreview;
  puzzleSelectionId?: string;
  puzzleSelectionSeed?: string;
  runManagementEnabled?: boolean;
  runManagementPresentation?: PracticeRunManagementPresentation;
  runReorderDesignPreview?: RunReorderDesignPreview;
  runReorderFeedbackPreview?: (feedback: RunReorderPickupFeedback) => void;
  runEloEditingMovedToHome?: boolean;
  settingsCaptureBottomInset?: number;
  initialTab?: MobileBackPrimaryTab;
  initialMaiaPlayOpen?: boolean;
  initialGameReview?: {
    gameId: string;
    initialPly?: number;
  };
  onOpenGameReview?: (gameId: string) => void;
  sprintRulesDesignPreview?: SprintRulesDesignPreview;
  sprintStartDelayMs?: number;
  standardTargetCorrect?: number;
  systemBack?: MobileSystemBackSource;
  tacticalProfilePresentation?: TacticalProfilePresentation;
}

export type SprintResultUnclearSummaryPresentation = {
  slowMarkedCount: number;
  timedOutMarkedCount?: number;
  userMarkedCount: number;
};

export type SprintResultUnclearPromptPresentation = {
  marked: boolean;
  question: string;
};

export type SprintResultReplayDesignItem = SessionReplayItem;

export type SprintRulesDesignPreview = {
  arrowDuelReplyChallenge?: ArrowDuelReplyChallengeDesignPreview;
  arrowDuelOpponentReplyGlobalSetting?: {
    enabled: boolean;
  };
  firstRunGuide?: SprintRulesGuidePresentation;
  firstRunGuideInitiallyVisible?: boolean;
  initialActiveState?: SprintState;
  initialSessionGuide?: SprintSessionGuideDesignPreview;
  initialPreviousAttemptNotice?: "slow" | "timed_out" | "wrong";
  initialResultUnclearPrompt?: SprintResultUnclearPromptPresentation;
  initialResultState?: SprintState;
  resultReplayItems?: readonly SprintResultReplayDesignItem[];
  resultUnclearSummary?: SprintResultUnclearSummaryPresentation;
  /** Focused Run pace for a design-preview result, in seconds. */
  resultFocusedRunPace?: { averageSolveSeconds?: number; usualSolveSeconds?: number };
  showRunEditorSummary?: boolean;
  showSettingsReset?: boolean;
  timeoutCountsAsMistake?: boolean;
};

type Tab = MobileBackTab;


export type PracticeDebugTraceEvent = {
  type:
    | "board-lock"
    | "board-reset"
    | "feedback-snapshot"
    | "fen-mismatch"
    | "illegal-move"
    | "move-ignored"
    | "move-submitted"
    | "premove-queued"
    | "premove-replay";
  move?: string;
  reason?: string;
  puzzleId?: string | null;
  contextPuzzleId?: string | null;
  nextPuzzleId?: string | null;
  feedbackResult?: PuzzleFeedback["result"];
  puzzleSolved?: boolean;
  samePuzzle?: boolean;
  locked?: boolean;
  submittedFen?: string | null;
  resultFen?: string | null;
  expectedFen?: string | null;
};


const HISTORY_PAGE_LIMIT = 20;


const ARROW_DUEL_LOADING_TRANSITION_MS = 200;
function openFeedbackIssuesInBrowser(url: string): Promise<void> {
  return Linking.openURL(url);
}

// Space below the last tab content row, added to the tab chrome's bottom inset.
const CONTENT_BOTTOM_PADDING = 40;
const CONTENT_GAP = 12;

export function PracticePocScreen({
  platformCapabilities,
  arrowDuelTargetCorrect,
  customThemeSelection,
  themeCatalogPresentation = SERVER_CURATED_THEME_PRESENTATION,
  customTargetCorrect,
  debugTrace,
  feedbackIssuesOpener = openFeedbackIssuesInBrowser,
  historyProgressPresentation,
  iCloudSyncActivityOverride,
  iCloudSyncErrorDetails,
  iCloudSyncSupportBundle,
  currentTimeMs = Date.now,
  sprintGuidanceEnabled = false,
  moveFeedbackSettings,
  personalBestChallengeDesignPreview,
  puzzleSelectionId,
  puzzleSelectionSeed,
  runManagementEnabled = false,
  runManagementPresentation,
  runReorderDesignPreview,
  runReorderFeedbackPreview,
  runEloEditingMovedToHome = false,
  settingsCaptureBottomInset,
  initialTab = "practice",
  initialMaiaPlayOpen = false,
  initialGameReview,
  onOpenGameReview,
  sprintRulesDesignPreview,
  sprintStartDelayMs = ARROW_DUEL_LOADING_TRANSITION_MS,
  standardTargetCorrect,
  systemBack,
  tacticalProfilePresentation
}: Props): React.JSX.Element {
  const styles = useStyles();
  const appTheme = useTheme();
  const { locale, t } = useTranslation();
  const [puzzleSource, setPuzzleSource] = useState<MobilePuzzleSource>("bundledCore");
  const service = platformCapabilities.storage.practiceService;
  const configurePuzzleSource = platformCapabilities.storage.configurePuzzleSource;
  const injectMateIn2FocusedRun = platformCapabilities.testControls?.injectMateIn2FocusedRun;
  const seedTacticalHistory = platformCapabilities.testControls?.seedTacticalHistory;
  const simulationProfile = platformCapabilities.testControls?.simulationProfile;
  const stockfish = platformCapabilities.stockfish;
  const notificationClient = platformCapabilities.reminders.notificationClient;
  const reminderPlatform = platformCapabilities.reminders.platform;
  const moveFeedbackClient = platformCapabilities.moveFeedback.client;
  const uiHapticsClient = platformCapabilities.uiHaptics.client;
  // UI haptics (#609) share the single Haptic feedback setting with moves.
  const uiHaptics = useMemo(() => createUiHaptics({
    client: uiHapticsClient,
    isEnabled: () => service.getSettings().moveFeedback.hapticsEnabled
  }), [service, uiHapticsClient]);
  const appStoreReviewRequestClient = platformCapabilities.appReview.client;
  const progressProtection = platformCapabilities.progressProtection;
  const iCloudSyncClient = platformCapabilities.progressSync.client;
  const {
    nativeRunReorderScrollController,
    practiceMainScrollMetricsRef,
    practiceMainScrollRef,
    practiceScrollGestureRef,
    setPracticeMainScrollRef
  } = usePracticeMainScrollController();
  const sessionActionsRef = useRef<{
    pauseActiveSprint: (reason: string) => void;
    requestFocusedRunStart: (
      taskFamily: TacticalProfileTaskFamily,
      onUnavailable: (error: unknown) => void
    ) => void;
    resetToIdle: () => void;
    startPracticeRun: (runId: string) => void;
    startSprint: (nextMode?: SprintMode, useCustomTiming?: boolean, practiceRunId?: string) => void;
  } | null>(null);
  const backTransitionRef = useRef<{
    cancel: (key: string) => void;
    defer: (key: string, resumeAfterCancel: () => void) => boolean;
  } | null>(null);
  // Initialized once the service effect runs. Keeping this out of the useRef
  // argument matters because React evaluates that argument on every render.
  const scheduledReviewAttemptCountRef = useRef<number | null>(null);
  const stateRef = useRef<SprintState | null>(null);
  const nowMsRef = useRef<number>(currentTimeMs());
  const { fontScale, height, width } = usePracticeViewport();
  const insets = useSafeAreaInsets();

  const [mode, setMode] = useState<SprintMode>(
    () => sprintRulesDesignPreview?.initialResultState?.config.mode
      ?? sprintRulesDesignPreview?.initialActiveState?.config.mode
      ?? "standard"
  );
  const [tab, setTab] = useState<Tab>(initialTab);
  const [state, setState] = useState<SprintState | null>(
    () => sprintRulesDesignPreview?.initialResultState
      ?? sprintRulesDesignPreview?.initialActiveState
      ?? null
  );
  const [arrowDuelOpponentReplyGlobalEnabled, setArrowDuelOpponentReplyGlobalEnabled] =
    useState(
      () => sprintRulesDesignPreview?.arrowDuelOpponentReplyGlobalSetting?.enabled
        ?? service.getSettings().arrowDuel.opponentReplyEnabled
    );
  const [gameReviewAutoAddRecommendedEnabled, setGameReviewAutoAddRecommendedEnabled] =
    useState(
      () => service.getSettings().gameReview?.autoAddRecommendedToReview ?? false
    );
  const [gameReviewAutoSyncCooldownMinutes, setGameReviewAutoSyncCooldownMinutes] =
    useState<GameReviewAutoSyncCooldownMinutes>(
      () =>
        service.getSettings().gameReview?.autoSyncCooldownMinutes ??
        DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES
    );
  const [aggregateRevision, setAggregateRevision] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => currentTimeMs());
  const [resumableSprint, setResumableSprint] = useState<SprintState | null>(null);
  const [maiaPlayLaunch, setMaiaPlayLaunch] = useState<
    null | { kind: "standard" } | { kind: "opening_spar"; seed: MaiaOpeningSeed }
  >(() => (initialMaiaPlayOpen ? { kind: "standard" } : null));
  const maiaPlayOpen = maiaPlayLaunch !== null;
  const [unclearPrompt, setUnclearPrompt] = useState<UnclearPromptState | null>(() => (
    sprintRulesDesignPreview?.initialResultUnclearPrompt
      ? {
          attemptId: SPRINT_RULES_PREVIEW_UNCLEAR_ATTEMPT_ID,
          marked: sprintRulesDesignPreview.initialResultUnclearPrompt.marked,
          puzzleId: SPRINT_RULES_PREVIEW_UNCLEAR_ATTEMPT_ID,
          question: sprintRulesDesignPreview.initialResultUnclearPrompt.question
        }
      : null
  ));
  const [previousAttemptNotice, setPreviousAttemptNotice] =
    useState<PreviousAttemptNoticeState | null>(() => (
      sprintRulesDesignPreview?.initialPreviousAttemptNotice
        ? {
            attemptId: "sprint-rules-preview-previous-attempt",
            puzzleId: "sprint-rules-preview-previous-puzzle",
            reason: sprintRulesDesignPreview.initialPreviousAttemptNotice
          }
        : null
    ));
  const [chessboardDebugEvents, setChessboardDebugEvents] = useState<string[]>([]);
  const {
    applyHistoryThemeIntent,
    changeHistoryAttentionOnly,
    changeHistoryPuzzleOriginFilter,
    changeHistoryRatingKey,
    changeHistoryRatingRangeFilter,
    changeHistoryResultFilter,
    changeHistorySideFilter,
    changeHistorySourceFilter,
    changeHistoryTimeRange,
    historyAttentionReasons,
    historyFiltersExpanded,
    historyPageOffset,
    historyProgressOpen,
    historyPuzzleOriginFilter,
    historyQuery,
    historyRatingKey,
    historyRatingRangeFilter,
    historyResultFilter,
    historySideFilter,
    historySourceFilter,
    historyThemeChoices,
    historyTimeRange,
    openHistoryProgress,
    resetHistoryFilters,
    setHistoryFiltersExpanded,
    setHistoryPageOffset,
    setHistoryProgressOpen,
    toggleHistoryAttentionReason
  } = useHistoryController();
  const [customSprintMode, setCustomSprintMode] = useState<"custom" | "arrow_duel">("custom");
  const [customDurationSeconds, setCustomDurationSeconds] = useState(5 * 60);
  const [customPerPuzzleSeconds, setCustomPerPuzzleSeconds] = useState(20);
  const [customInitialRating, setCustomInitialRating] = useState(CUSTOM_INITIAL_RATING_MIN);
  const [practiceExitConfirmationVisible, setPracticeExitConfirmationVisible] = useState(
    () => personalBestChallengeDesignPreview?.exitConfirmationInitiallyVisible === true
  );
  const premoveModeRef = useRef<PremoveMode>("off");
  const {
    acknowledgeArrowDuelReplyPreparation,
    arrowDuelBoardRenderKey,
    arrowDuelPromptSide,
    arrowDuelReplyChallengeDesign,
    arrowDuelReplyChallengeDisplayPhase,
    arrowDuelReplyChallengeEnabled,
    arrowDuelReplyChallengePreviewVisible,
    arrowDuelReplyChallengeProductionVisible,
    arrowDuelReplyChallengeVisible,
    arrowDuelReplyPreparationAcknowledged,
    arrowDuelReplyReady,
    arrowDuelReplySeconds,
    arrowDuelReplySecondsInput,
    arrowDuelWhatIfVisible,
    boardFeedback,
    boardFlipped,
    boardGestureEnabled,
    boardRef,
    cancelPendingBoardOperations,
    clearFeedbackSnapshot,
    clearPuzzleTimeoutInFlight,
    commitBoardFen,
    commitBoardInputLocked,
    commitResumeBoardLock,
    displayedArrowDuelPuzzle,
    displayedBoardFen,
    displayedLastBoardMove,
    displayedPuzzle,
    displayedSideToMove,
    feedbackSnapshot,
    getCurrentBoardFen,
    isPuzzleTimeoutInFlight,
    isShowingFeedbackSnapshot,
    markArrowDuelBoardReady,
    markPuzzleTimeoutInFlight,
    readyArrowDuelBoardKey,
    resolveResumedArrowDuelReplyState,
    sessionBoardCallbacks,
    sessionBoardSquareTints,
    setArrowDuelReplyChallengeEnabled,
    setArrowDuelReplySeconds,
    setArrowDuelReplySecondsInput,
    setFeedback,
    setFeedbackPuzzleId,
    setLastBoardMove,
    showTimeoutSnapshot,
    submittedMoveForCurrentPuzzle
  } = useSessionBoardEngine({
    appTheme,
    arrowDuelOpponentReplyGlobalEnabled,
    captureLiveNowIso,
    commitState,
    currentTimeMs,
    emitTrace,
    playCommittedMoveFeedback,
    premoveModeRef,
    refreshState,
    service,
    setError,
    setPreviousAttemptNotice,
    setUnclearPrompt,
    sprintGuidanceEnabled,
    sprintRulesDesignPreview,
    state,
    stateRef,
    t
  });
  const {
    acknowledgePersonalBestGuide,
    closePersonalBestGuide,
    closePersonalBestHub,
    continuePersonalBestRunById,
    leavePersonalBestPaused,
    openPersonalBestGuideFromHub,
    openPersonalBestHub,
    pausePersonalBestChallenge,
    personalBestGuideIntent,
    personalBestGuidePresentation,
    personalBestGuideVisible,
    personalBestHubVisible,
    personalBestPresentation,
    personalBestRecordsVisible,
    personalBestSelectedSetup,
    personalBestSourcePickerVisible,
    resumePersonalBestChallenge,
    setPersonalBestHubVisible,
    setPersonalBestRecordsVisible,
    setPersonalBestSourcePickerVisible,
    startPersonalBestChallenge,
    startPersonalBestFromHub
  } = usePersonalBestController({
    aggregateRevision,
    arrowDuelOpponentReplyGlobalEnabled,
    cancelPendingBoardOperations,
    captureLiveNowIso,
    clearFeedbackSnapshot,
    commitBoardFen,
    commitBoardInputLocked,
    commitResumeBoardLock,
    commitState,
    locale,
    nowMs,
    pauseActiveSprint: (reason) => sessionActionsRef.current?.pauseActiveSprint(reason),
    personalBestChallengeDesignPreview,
    practiceMainScrollMetricsRef,
    practiceMainScrollRef,
    refreshState,
    resetToIdle: () => sessionActionsRef.current?.resetToIdle(),
    resolveResumedArrowDuelReplyState,
    service,
    setError,
    setFeedback,
    setFeedbackPuzzleId,
    setMode,
    setPracticeExitConfirmationVisible,
    state,
    stateRef
  });
  const sessionRailScrollRef = useRef<ScrollView>(null);
  const practiceRootRef = useRef<View>(null);
  const activeSessionMetricsRef = useRef<View>(null);
  const [activeAbandonAnchor, setActiveAbandonAnchor] = useState<{
    left: number; top: number; width: number; maxHeight: number;
  } | null>(null);
  const {
    clearHistoryAttemptUnclear,
    clearReviewSurfaces,
    clearSessionReplayUnclear,
    dispatchReviewBackCommand,
    dueReviewItems,
    exitSessionReview,
    historyReviewEntries,
    historyReviewInitialIndex,
    historyUnavailableAttempt,
    openHistoryReview,
    openReviewQueue,
    promoteNextFutureReviewsToDue,
    refreshReviewQueues,
    reviewAnalysisOpen,
    reviewBackCommand,
    reviewBoardTouchActive,
    reviewFiltersExpanded,
    reviewQueue,
    reviewScheduleChanged,
    reviewSessionSource,
    sessionReplayItems,
    setHistoryReviewEntries,
    setHistoryUnavailableAttempt,
    setReviewAnalysisOpen,
    setReviewBoardTouchActive,
    setReviewFiltersExpanded,
    setReviewSessionSource,
    setSessionReplayItems,
    showSessionReplay
  } = useReviewNavigationController({
    currentTimeMs,
    historyQuery,
    initialResultReplayItems: sprintRulesDesignPreview?.resultReplayItems,
    navigateToTab,
    nowIso,
    refreshReviewReminder: (reason, force) => refreshReviewReminder(reason, force),
    refreshState,
    resetToIdle: () => sessionActionsRef.current?.resetToIdle(),
    service,
    setError,
    stateRef
  });
  const openingAnalysisRunningRef = useRef(false);
  const {
    activeOpeningAnalysis,
    activeOpeningNode,
    activeOpeningTree,
    bumpOpeningRevision,
    closeOpeningInspector,
    handleOpeningCohortFilterChange,
    handleOpeningNodeChange,
    handleTriageOpeningFinding,
    isFindingInReview: isOpeningFindingInReview,
    openOpeningNode,
    openingCachedEvals,
    openingColor,
    openingsHubUiState,
    openingInspectorOpen,
    openingLoadError,
    openingLoadProgress,
    openingSnapshot,
    openingSnapshotLoading,
    openingTriageDecisions,
    persistOpeningSnapshotNow,
    resolveGamePuzzleForFinding,
    resolveOpeningSourceGame,
    retryOpeningLoad,
    setGamesHubView,
    setOpeningColor,
    setOpeningsHubUiState,
    toggleActiveFindingReview
  } = useOpeningRepertoireController({
    service,
    isGamesTab: tab === "games",
    currentTimeMs,
    onReviewMutated: refreshState,
    onSyncOpportunity: (reason) => {
      requestQuietICloudSyncRef.current?.(reason);
    },
    deferPersistentSnapshotRef: openingAnalysisRunningRef
  });

  // Preserve vertical scroll offset & loaded-games page size across OpeningNodeScreen / GameReviewScreen Back navigation
  const savedGamesScrollYRef = useRef<number | null>(null);
  const pendingRestoreGamesScrollYRef = useRef<number | null>(null);
  const gamesVisibleLimitRef = useRef<number>(20);
  const captureGamesScrollY = useCallback(() => {
    const offsetY = practiceMainScrollMetricsRef.current.offsetY;
    savedGamesScrollYRef.current = offsetY > 0 ? offsetY : 0;
  }, [practiceMainScrollMetricsRef]);
  const restoreGamesScrollIfNeeded = useCallback(
    (contentHeight?: number) => {
      const targetY = pendingRestoreGamesScrollYRef.current;
      if (targetY === null || targetY <= 0) {
        pendingRestoreGamesScrollYRef.current = null;
        return;
      }
      const scrollView = practiceMainScrollRef.current;
      if (!scrollView) {
        return;
      }
      scrollView.scrollTo({ y: targetY, animated: false });
      practiceMainScrollMetricsRef.current.offsetY = targetY;
      // Clear once contentHeight is tall enough to reach targetY (or when forced by fallback timer)
      if (contentHeight === undefined || contentHeight >= targetY) {
        pendingRestoreGamesScrollYRef.current = null;
      }
    },
    [practiceMainScrollMetricsRef, practiceMainScrollRef]
  );

  const pauseOpeningAnalysisRef = useRef<(() => void) | null>(null);
  const requestQuietICloudSyncRef = useRef<
    ((reason: string, options?: { minIntervalMs?: number }) => void) | null
  >(null);
  const {
    activeGameReviewId,
    activeGameReviewInitialPly,
    activeReviewGame,
    acquireOpeningEngines,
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
    openGamePracticeSourceGame,
    openGameReview: openInternalGameReview,
    openUserGameSourceInReview,
    releaseOpeningEngines,
    setActiveGameReviewId,
    setGamesImportModalOpen,
    startMyGamePuzzlesSessionForOptions,
    subscribeMaxActiveBatchWorkers
  } = useGamesTabController({
    captureLiveNowIso,
    initialGameReview,
    onBeforeStartOrResumeBatch: () => pauseOpeningAnalysisRef.current?.(),
    onBatchSyncOpportunity: (reason) => {
      requestQuietICloudSyncRef.current?.(reason);
    },
    openingInspectorOpen,
    openingSnapshotLoading,
    refreshState,
    reviewAnalysisOpen,
    service,
    setError,
    setState,
    setTab,
    state,
    stockfish,
    tab
  });
  const openingNodeAnalysis = useOpeningNodeAnalysis({
    service,
    getEngine: getSharedGameReviewArbiter,
    acquireBatchEngines: acquireOpeningEngines,
    releaseBatchEngines: releaseOpeningEngines,
    getMaxActiveWorkers: getMaxActiveBatchWorkers,
    subscribeMaxActiveWorkers: subscribeMaxActiveBatchWorkers,
    onBeforeStartOrResume: () => gamesBatchAnalysis.pause(),
    suspended: interactiveEngineActive || openingInspectorOpen,
    resumeAfterSuspendDelayMs: 350,
    onNodeEvaluated: bumpOpeningRevision,
    onSyncOpportunity: (reason) => {
      requestQuietICloudSyncRef.current?.(reason);
    }
  });
  pauseOpeningAnalysisRef.current = openingNodeAnalysis.pause;
  const openingAnalysisRunning = openingNodeAnalysis.state.status === "running";
  openingAnalysisRunningRef.current = openingAnalysisRunning;
  const prevOpeningAnalysisRunningRef = useRef(false);
  useEffect(() => {
    if (prevOpeningAnalysisRunningRef.current && !openingAnalysisRunning) {
      persistOpeningSnapshotNow();
    }
    prevOpeningAnalysisRunningRef.current = openingAnalysisRunning;
  }, [openingAnalysisRunning, persistOpeningSnapshotNow]);

  const handleOpenOpeningNodeWithScroll = useCallback(
    (selection: Parameters<typeof openOpeningNode>[0]) => {
      captureGamesScrollY();
      openOpeningNode(selection);
    },
    [captureGamesScrollY, openOpeningNode]
  );
  const handleCloseOpeningInspectorWithScroll = useCallback(() => {
    if (savedGamesScrollYRef.current !== null && savedGamesScrollYRef.current > 0) {
      pendingRestoreGamesScrollYRef.current = savedGamesScrollYRef.current;
    }
    closeOpeningInspector();
    if (service.gamesV1.getOutboxStats().pendingCount > 0) {
      requestQuietICloudSyncRef.current?.("opening-completed", { minIntervalMs: 15_000 });
    }
  }, [closeOpeningInspector, service]);
  const handleCloseGameReviewWithScroll = useCallback(() => {
    if (savedGamesScrollYRef.current !== null && savedGamesScrollYRef.current > 0) {
      pendingRestoreGamesScrollYRef.current = savedGamesScrollYRef.current;
    }
    closeGameReview();
    if (service.gamesV1.getOutboxStats().pendingCount > 0) {
      requestQuietICloudSyncRef.current?.("game-review-updated", { minIntervalMs: 15_000 });
    }
  }, [closeGameReview, service]);

  const gamesHubVisibleInMainScroll =
    tab === "games" &&
    gamePracticeEntries.length === 0 &&
    activeReviewGame === null &&
    activeOpeningNode === null;
  useEffect(() => {
    if (!gamesHubVisibleInMainScroll || pendingRestoreGamesScrollYRef.current === null) {
      return;
    }
    const timer = setTimeout(() => {
      restoreGamesScrollIfNeeded();
    }, 60);
    return () => {
      clearTimeout(timer);
    };
  }, [gamesHubVisibleInMainScroll, restoreGamesScrollIfNeeded]);

  useBackgroundGamesAutoSync({
    service,
    getNowMs: currentTimeMs,
    paused:
      state?.status === "active" ||
      gamesBatchAnalysis.state.status === "running" ||
      openingNodeAnalysis.state.status === "running" ||
      activeReviewGame !== null ||
      openingInspectorOpen,
    onGamesMutated: () => {
      bumpOpeningRevision();
      refreshState();
      if (service.gamesV1.getOutboxStats().pendingCount > 0) {
        requestQuietICloudSyncRef.current?.("games-imported", { minIntervalMs: 15_000 });
      }
    }
  });

  const handleGamesHubViewChange = useCallback(
    (view: GamesHubView) => {
      gamesHubViewRef.current = view;
      setGamesHubView(view);
    },
    [gamesHubViewRef, setGamesHubView]
  );
  const [customRatingEditorOpen, setCustomRatingEditorOpen] = useState(false);
  const [, setSettingsRevision] = useState(0);
  const internalRunManagement = usePracticeRunManagement({
    enabled: runManagementEnabled && runManagementPresentation === undefined,
    onStartRun: (runId) => sessionActionsRef.current?.startPracticeRun(runId),
    service
  });
  const activeRunManagementPresentation = runManagementPresentation ?? internalRunManagement.presentation;
  const activeRunManagementScreen = activeRunManagementPresentation?.screen;
  const ratingEditingMovedToHome = runEloEditingMovedToHome || activeRunManagementPresentation !== undefined;
  const customThemeChoices = useThemeChoiceSelection({
    controlledSelection: customThemeSelection?.selectedThemes,
    onControlledSelectionChange: customThemeSelection?.onChange
  });
  const {
    beginFirstUseSessionGuides,
    continueSessionGuide,
    dismissSessionGuide,
    isSessionGuideVisible,
    saveSprintGuideSeen,
    sessionGuide,
    sessionGuidePresentation,
    sessionGuideStep,
    sessionGuideTargetRef,
    sessionGuideTargetRevision,
    setSessionGuideTargetRevision,
    setSprintRulesGuideVisible,
    showPreviousSessionGuideStep,
    sprintRulesGuideVisible
  } = useSessionGuideController({
    arrowDuelTargetCorrect,
    customDurationSeconds,
    customPerPuzzleSeconds,
    customTargetCorrect,
    navigateToTab,
    requestFocusedRunStart: (taskFamily, onUnavailable) =>
      sessionActionsRef.current?.requestFocusedRunStart(taskFamily, onUnavailable),
    selectedSprintThemes: customThemeChoices.namedThemes,
    service,
    setSettingsRevision,
    sprintGuidanceEnabled,
    sprintRulesDesignPreview,
    standardTargetCorrect,
    startSprint: (nextMode, useCustomTiming, practiceRunId) =>
      sessionActionsRef.current?.startSprint(nextMode, useCustomTiming, practiceRunId),
    state
  });
  const resolvedHistoryProgressPresentation = useHistoryProgressPresentation({
    enabled: tab === "history" || historyProgressOpen,
    service,
    ...(historyProgressPresentation === undefined
      ? {}
      : { injectedPresentation: historyProgressPresentation }),
    refreshKey: aggregateRevision
  });
  const resolvedTacticalProfilePresentation = useTacticalProfilePresentation({
    service,
    ...(tacticalProfilePresentation === undefined
      ? {}
      : { injectedPresentation: tacticalProfilePresentation }),
    onStartRequested: (taskFamily, onUnavailable) =>
      sessionActionsRef.current?.requestFocusedRunStart(taskFamily, onUnavailable),
    refreshKey: aggregateRevision
  });

  // The Sprint Result and its Survival sibling (#609) replace the Practice tab
  // content as a full-screen destination.
  const sprintResultVisible = tab === "practice"
    && state !== null
    && state.status !== "active"
    && state.status !== "paused"
    && feedbackSnapshot === null;
  const survivalResult = sprintResultVisible
    && (state.config.survival !== undefined
      || personalBestChallengeDesignPreview?.showActivePresentation === true)
    ? personalBestPresentation?.result
    : undefined;

  // Top-level navigation (#612). Global navigation is hidden whenever a focused
  // surface owns the screen (an open Run, its feedback snapshot, guides,
  // Survival setup and records, an open review). The screen stays in the
  // selected tab (so stateful panels such as Review keep their session); the
  // host hides all its chrome and the surface is laid out with the window
  // insets. Otherwise tab content uses the insets the host reports for its
  // chrome (the bottom glass bar, the iPhone Duo column, the iPad top bar, the
  // Android rail).
  const reviewSurfaceOpen = reviewSessionSource !== null
    || historyReviewEntries.length > 0
    || historyUnavailableAttempt !== null
    || gamePracticeEntries.length > 0;
  const topLevelChromeVisible = isTopLevelChromeVisible({
    feedbackSnapshotVisible: feedbackSnapshot !== null,
    gameReviewOpen: activeGameReviewId !== null,
    maiaPlayOpen,
    openingInspectorOpen: activeOpeningNode !== null,
    openSession: state?.status === "active" || state?.status === "paused",
    personalBestGuideVisible,
    personalBestHubVisible,
    personalBestRecordsVisible,
    sprintResultVisible,
    reviewSurfaceOpen,
    sessionGuideVisible: state === null
      && sessionGuide?.plan.steps[sessionGuide.stepIndex] !== undefined
  });
  const [tabContentInsets, setTabContentInsets] = useState<TabContentInsets | null>(null);
  const layoutInsets = topLevelChromeVisible && tabContentInsets ? tabContentInsets : insets;
  // Only the native iPad top tab bar is a floating overlay. Other nested safe
  // areas may differ from the root window too, so rely on the host's explicit
  // chrome signal rather than comparing inset values.
  const iPadTopTabBarOverlayVisible = topLevelChromeVisible
    && tabContentInsets?.topTabBarOverlay === true;
  const adaptiveLayout = useMemo(
    () => {
      const layout = buildPracticeAdaptiveLayout({ fontScale, height, insets: layoutInsets, width });
      // At accessibility sizes a narrow rail cannot fit whole headline words
      // beside its leading tiles. Review keeps the same board and puzzle in a
      // full-width scrolling column instead. The live Run layout is unchanged.
      return reviewSurfaceOpen && fontScale >= 2 && layout.usesSessionRail && layout.sessionRailWidth < 360
        ? { ...layout, usesSessionRail: false }
        : layout;
    },
    [fontScale, height, layoutInsets, reviewSurfaceOpen, width]
  );
  const boardSize = adaptiveLayout.boardSize;

  const isActive = state?.status === "active";
  const isPaused = state?.status === "paused";
  const isOpenSession = isActive || isPaused;
  const measureActiveAbandonAnchor = useCallback(() => {
    if (!isActive) return;
    practiceRootRef.current?.measureInWindow((rootX, rootY, _rootWidth, rootHeight) => {
      activeSessionMetricsRef.current?.measureInWindow((x, y, metricsWidth, metricsHeight) => {
        if (rootHeight <= 0 || metricsWidth <= 0 || metricsHeight <= 0) return;
        const top = y + metricsHeight + 8 - rootY;
        const next = {
          left: x - rootX,
          top,
          width: metricsWidth,
          maxHeight: Math.max(1, Math.floor(rootHeight - layoutInsets.bottom - top))
        };
        setActiveAbandonAnchor((current) => current
          && current.left === next.left && current.top === next.top
          && current.width === next.width && current.maxHeight === next.maxHeight ? current : next);
      });
    });
  }, [isActive, layoutInsets.bottom]);
  useEffect(() => {
    measureActiveAbandonAnchor();
  }, [fontScale, height, measureActiveAbandonAnchor, practiceExitConfirmationVisible, width]);
  const isFinished = state !== null && !isOpenSession;
  const storedSprintResultSummary = useMemo<SprintResultSummary | undefined>(() => {
    void aggregateRevision;
    if (!isFinished || !state || sprintRulesDesignPreview?.initialResultState) {
      return undefined;
    }
    return service.getSprintResultSummary(state);
  }, [aggregateRevision, isFinished, service, sprintRulesDesignPreview?.initialResultState, state]);
  const focusedRunUsualSolveSeconds = useMemo<number | undefined>(() => {
    void aggregateRevision;
    if (!isFinished || !state?.config.tacticalFocus) {
      return undefined;
    }
    return service.getFocusedRunUsualSolveSeconds(state.config);
  }, [aggregateRevision, isFinished, service, state]);
  const storedSprintReplayItems = useMemo<SessionReplayItem[]>(() => {
    void aggregateRevision;
    if (
      !isFinished
      || !state
      || sprintRulesDesignPreview?.resultReplayItems
    ) {
      return [];
    }
    return service.getSessionReplay(state.id);
  }, [aggregateRevision, isFinished, service, sprintRulesDesignPreview?.resultReplayItems, state]);
  const sprintReplayItems = sprintRulesDesignPreview?.resultReplayItems
    ?? storedSprintReplayItems;
  const isSurvivalState = state?.config.survival !== undefined
    || personalBestChallengeDesignPreview?.showActivePresentation === true;
  const isSurvivalPauseVisible = isSurvivalState
    && personalBestPresentation?.showActivePresentation === true
    && isPaused;
  const shouldShowSessionBoard = (isActive || isShowingFeedbackSnapshot)
    && !isSurvivalPauseVisible;

  useEffect(() => {
    if (!isOpenSession && practiceExitConfirmationVisible) {
      setPracticeExitConfirmationVisible(false);
    }
  }, [isOpenSession, practiceExitConfirmationVisible]);
  const selectedCustomThemes = customThemeChoices.selection;
  const selectedSprintThemes = customThemeChoices.namedThemes;
  const selectedConfig = useMemo(
    () => sprintConfigFor(
      mode === "custom" ? customSprintMode : mode,
      customDurationSeconds,
      customPerPuzzleSeconds,
      mode === "custom",
      selectedSprintThemes
    ),
    [customDurationSeconds, customPerPuzzleSeconds, customSprintMode, mode, selectedSprintThemes]
  );
  const selectedRatingRecord = service.getRating(selectedConfig.ratingKey);
  const currentRating = selectedRatingRecord.rating;
  const customRatingPlayed = useMemo(() => {
    void aggregateRevision;
    return selectedRatingRecord.games > 0 || service.hasPlayedRatingKey(selectedConfig.ratingKey);
  }, [aggregateRevision, selectedConfig.ratingKey, selectedRatingRecord.games, service]);
  const displayedCustomInitialRating = customRatingPlayed ? selectedRatingRecord.rating : customInitialRating;
  stateRef.current = state;
  nowMsRef.current = nowMs;

  useEffect(() => {
    const rating = service.getRating(selectedConfig.ratingKey);
    if (selectedConfig.mode === "custom" || selectedConfig.mode === "arrow_duel") {
      setCustomInitialRating(rating.rating);
    }
  }, [selectedConfig.mode, selectedConfig.ratingKey, service]);

  useEffect(() => {
    if (configurePuzzleSource) {
      configurePuzzleSource(puzzleSource);
    }
    refreshState();
    // refreshState reads mutable service state; rerunning for its render-local identity would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configurePuzzleSource, puzzleSource, service]);

  // Called here so its iCloud startup effect keeps its place in the effect order.
  const { pieceSet: activePieceSet } = useBoardAppearance();
  const pieceSprite = chessPieceSpriteFor(activePieceSet);
  const {
    appearance,
    darkBoardTheme,
    dismissICloudSyncActivity,
    dismissReviewReminderPermissionPrompt,
    effectiveErrorDetails,
    effectiveSupportBundle,
    iCloudLastSyncedAtMs,
    iCloudPendingUploadCount,
    iCloudSyncActivity,
    iCloudSyncEnabled,
    iCloudSyncInProgress,
    iCloudSyncStatus,
    language,
    lightBoardTheme,
    maybeShowReviewReminderPermissionPrompt,
    moveFeedbackPreferences,
    notificationPermissionStatus,
    openReviewReminderSystemSettings,
    pieceSet,
    premoveMode,
    refreshReviewReminder,
    requestQuietICloudSync,
    requestReviewReminderPermission,
    reviewReminderPermissionPromptVisible,
    reviewReminderPreference,
    reviewReminderScheduleStatus,
    runICloudProgressSync,
    saveAppearance,
    saveDarkBoardTheme,
    saveICloudSyncEnabled,
    saveLanguage,
    saveLightBoardTheme,
    saveMoveFeedbackPreferences,
    savePieceSet,
    savePremoveMode,
    saveReviewReminderPreference,
    scheduleDevReviewReminderNotification,
    setICloudSyncEnabled,
    setICloudSyncStatus,
    setNotificationPermissionStatus,
    setReviewReminderPreference,
    setSettingsAdvancedRatingsOpen,
    settingsAdvancedRatingsOpen
  } = useSettingsController({
    currentTimeMs,
    deferBackRelevantTransition: (key, resumeAfterCancel) =>
      backTransitionRef.current?.defer(key, resumeAfterCancel) ?? false,
    emitTrace,
    iCloudSyncErrorDetails,
    iCloudSyncSupportBundle,
    nowIso,
    nowMsRef,
    onGamesV1RemoteApplied: () => {
      service.notifyGamesV1RemoteApplied();
      bumpOpeningRevision();
    },
    platformCapabilities,
    refreshState,
    setSettingsRevision
  });
  premoveModeRef.current = premoveMode;
  requestQuietICloudSyncRef.current = requestQuietICloudSync;
  const effectiveICloudSyncActivity = iCloudSyncActivityOverride ?? iCloudSyncActivity;

  const previousTabForSyncRef = useRef(tab);
  useEffect(() => {
    const previousTab = previousTabForSyncRef.current;
    previousTabForSyncRef.current = tab;
    if (previousTab !== "games" && tab === "games") {
      requestQuietICloudSyncRef.current?.("tab-games", {
        minIntervalMs: TAB_SWITCH_ICLOUD_SYNC_COOLDOWN_MS
      });
    }
  }, [tab]);

  useEffect(() => {
    let canceled = false;
    scheduledReviewAttemptCountRef.current = scheduledReviewAttemptCount(service);
    setReviewReminderPreference(service.getReviewReminderPreference());
    if (!notificationClient) {
      setNotificationPermissionStatus("unavailable");
      return undefined;
    }

    void notificationClient.getAuthorizationStatus().then((status) => {
      if (!canceled) {
        setNotificationPermissionStatus(status);
      }
    }).catch(() => {
      if (!canceled) {
        setNotificationPermissionStatus("unavailable");
      }
    });
    void notificationClient.consumeInitialRoute().then((route) => {
      if (!canceled && route === "review") {
        openReviewQueue();
      }
    }).catch(() => {});
    const unsubscribe = notificationClient.addNotificationResponseListener((route) => {
      if (route === "review") {
        openReviewQueue();
      }
    });

    return () => {
      canceled = true;
      unsubscribe();
    };
    // Notification callbacks intentionally use the current render-local queue opener.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notificationClient, service]);

  useEffect(() => {
    if (!isActive && !isShowingFeedbackSnapshot && tab !== "games") {
      refreshState();
    }
    // The tab transition is the trigger; status values and refreshState are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, service]);

  useEffect(() => {
    const appState = AppState as typeof AppState | undefined;
    if (!appState?.addEventListener) {
      return undefined;
    }
    const subscription = appState.addEventListener("change", (nextState) => {
      if ((nextState === "background" || nextState === "inactive") && stateRef.current?.status === "active") {
        sessionActionsRef.current?.pauseActiveSprint("app-state");
      }
      if (nextState === "background" || nextState === "inactive") {
        const currentSession = stateRef.current;
        cancelAppReviewSession(currentSession?.status === "won" ? currentSession.id : undefined);
        refreshReviewReminder("app-background", true);
        if (service.getSettings().sync.iCloudEnabled) {
          void runICloudProgressSync("app-background");
        }
      }
      if (nextState === "active") {
        if (service.getSettings().sync.iCloudEnabled) {
          requestQuietICloudSyncRef.current?.("app-active", { minIntervalMs: 30_000 });
        }
        if (notificationClient) {
          void notificationClient.getAuthorizationStatus().then((status) => {
            setNotificationPermissionStatus(status);
            if (status === "authorized") {
              refreshReviewReminder("app-active", true);
            }
          }).catch(() => {
            setNotificationPermissionStatus("unavailable");
          });
        }
      }
    });
    return () => {
      subscription.remove();
    };
    // The listener is rebound only when its native client or backing service changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iCloudSyncClient, notificationClient, service]);


  const {
    abandonSprint,
    adoptStartedSprint,
    cancelStartingSprint,
    changePuzzleSource,
    discardUnfinishedRunAndStart,
    holdStartForUnfinishedRun,
    injectTestMateIn2FocusedRun,
    pauseActiveSprint,
    requestFocusedRunStart,
    resetToIdle,
    resumeSprint,
    resumeUnfinishedRun,
    runSimulationProfileAction,
    seedTestTacticalHistory,
    seededHistoryStatus,
    setStartConflict,
    startConflict,
    startPracticeRun,
    startSprint,
    startingMode,
    toggleUnclearPrompt
  } = usePracticeSessionController({
    arrowDuelReplyChallengeDesign,
    arrowDuelReplySeconds,
    arrowDuelTargetCorrect,
    beginFirstUseSessionGuides,
    cancelDeferredBackTransition: (key) => {
      backTransitionRef.current?.cancel(key);
    },
    cancelPendingBoardOperations,
    captureLiveNowIso,
    clearFeedbackSnapshot,
    clearPuzzleTimeoutInFlight,
    commitBoardFen,
    commitBoardInputLocked,
    commitResumeBoardLock,
    commitState,
    configurePuzzleSource,
    currentTimeMs,
    customDurationSeconds,
    customInitialRating,
    customPerPuzzleSeconds,
    customTargetCorrect,
    deferBackRelevantTransition: (key, resumeAfterCancel) =>
      backTransitionRef.current?.defer(key, resumeAfterCancel) ?? false,
    getCurrentBoardFen,
    injectMateIn2FocusedRun,
    isActive,
    isPuzzleTimeoutInFlight,
    markPuzzleTimeoutInFlight,
    mode,
    navigateToTab,
    nowIso,
    nowMs,
    practiceExitConfirmationVisible,
    puzzleSelectionId,
    puzzleSelectionSeed,
    puzzleSource,
    refreshRunManagement: internalRunManagement.refresh,
    refreshState,
    resolveResumedArrowDuelReplyState,
    seedTacticalHistory,
    selectedSprintThemes,
    service,
    setError,
    setFeedback,
    setFeedbackPuzzleId,
    setICloudSyncEnabled,
    setICloudSyncStatus,
    setLastBoardMove,
    setMode,
    setNowMs,
    setPreviousAttemptNotice,
    setPuzzleSource,
    setResumableSprint,
    setSessionReplayItems,
    setUnclearPrompt,
    showTimeoutSnapshot,
    simulationProfile,
    sprintGuidanceEnabled,
    sprintStartDelayMs,
    standardTargetCorrect,
    state,
    stateRef,
    t,
    unclearPrompt
  });
  sessionActionsRef.current = {
    pauseActiveSprint,
    requestFocusedRunStart,
    resetToIdle,
    startPracticeRun,
    startSprint
  };

  useEffect(() => {
    const globals = globalThis as unknown as {
      __CHESSTICIZE_CHESSBOARD_DEBUG__?: boolean;
      __CHESSTICIZE_CHESSBOARD_DEBUG_SINK__?: (event: string, details: Record<string, unknown>) => void;
    };
    globals.__CHESSTICIZE_CHESSBOARD_DEBUG__ = isPracticeDebugEnabled();
    globals.__CHESSTICIZE_CHESSBOARD_DEBUG_SINK__ = (event, details) => {
      const message = `${event} ${JSON.stringify(details)}`;
      setChessboardDebugEvents((events) => [...events.slice(-7), message]);
    };
    return () => {
      globals.__CHESSTICIZE_CHESSBOARD_DEBUG__ = undefined;
      globals.__CHESSTICIZE_CHESSBOARD_DEBUG_SINK__ = undefined;
    };
  }, []);

  function nowIso(): string {
    return new Date(nowMsRef.current).toISOString();
  }

  function navigateToTab(nextTab: Tab): void {
    if (nextTab === "history") {
      captureLiveNowIso();
    }
    if (nextTab !== "history") {
      setHistoryFiltersExpanded(false);
      setHistoryProgressOpen(false);
    }
    if (nextTab !== "review") {
      setReviewFiltersExpanded(false);
    }
    if (nextTab !== "games") {
      setGamesImportModalOpen(false);
      setActiveGameReviewId(null);
    }
    if (nextTab !== "settings") {
      setSettingsAdvancedRatingsOpen(false);
    }
    if (nextTab !== "practice") {
      setCustomRatingEditorOpen(false);
    }
    setTab(nextTab);
  }

  function captureLiveNowIso(): string {
    const liveNowMs = currentTimeMs();
    nowMsRef.current = liveNowMs;
    setNowMs(liveNowMs);
    return new Date(liveNowMs).toISOString();
  }

  function refreshState(): void {
    service.pruneOrphanedReviewQueue();
    refreshReviewQueues();
    internalRunManagement.refresh();
    setAggregateRevision((current) => current + 1);
    const refreshedSettings = service.getSettings();
    setReviewReminderPreference(service.getReviewReminderPreference());
    if (!sprintRulesDesignPreview?.arrowDuelOpponentReplyGlobalSetting) {
      setArrowDuelOpponentReplyGlobalEnabled(refreshedSettings.arrowDuel.opponentReplyEnabled);
    }
    setGameReviewAutoAddRecommendedEnabled(
      refreshedSettings.gameReview?.autoAddRecommendedToReview ?? false
    );
    setGameReviewAutoSyncCooldownMinutes(
      refreshedSettings.gameReview?.autoSyncCooldownMinutes ??
        DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES
    );
    const activeSprint = service.getActiveSprint();
    setResumableSprint(
      activeSprint && (activeSprint.status === "active" || activeSprint.status === "paused") && stateRef.current?.id !== activeSprint.id
        ? activeSprint
        : null
    );
    refreshReviewReminder("queue-refresh");
  }

  function playCommittedMoveFeedback(
    actor: MoveFeedbackActor,
    move: string,
    preMoveFen: string | null
  ): void {
    if (!moveFeedbackClient || !preMoveFen) {
      return;
    }
    const cue = moveFeedbackCueForMove(preMoveFen, move);
    if (!cue) {
      return;
    }
    void emitCommittedMoveFeedback(
      moveFeedbackClient,
      { actor, cue },
      service.getSettings().moveFeedback
    ).catch(() => {
      // Feedback is nonessential and must never interrupt a chess move.
    });
  }

  function playRunReorderPickupFeedback(feedback: RunReorderPickupFeedback): void {
    runReorderFeedbackPreview?.(feedback);
    if (!moveFeedbackClient) {
      return;
    }
    void emitRunReorderPickupFeedback(
      moveFeedbackClient,
      service.getSettings().moveFeedback
    ).catch(() => {
      // Pickup feedback is nonessential and must never interrupt Run reordering.
    });
  }


  function commitState(nextState: SprintState | null): void {
    stateRef.current = nextState;
    setState(nextState);
  }


  function emitTrace(event: PracticeDebugTraceEvent): void {
    debugTrace?.(event);
    if (isPracticeDebugEnabled()) {
      console.info("[PracticePoc]", JSON.stringify(event));
    }
  }



  function saveArrowDuelOpponentReplyGlobalEnabled(enabled: boolean): void {
    setArrowDuelOpponentReplyGlobalEnabled(enabled);
    if (arrowDuelOpponentReplyGlobalSettingDesign) {
      return;
    }
    const settings = service.getSettings();
    service.saveSettings({
      ...settings,
      arrowDuel: { opponentReplyEnabled: enabled }
    });
    setSettingsRevision((current) => current + 1);
  }

  function saveGameReviewAutoAddRecommendedEnabled(enabled: boolean): void {
    setGameReviewAutoAddRecommendedEnabled(enabled);
    const settings = service.getSettings();
    service.saveSettings({
      ...settings,
      gameReview: {
        autoAddRecommendedToReview: enabled,
        autoSyncCooldownMinutes:
          settings.gameReview?.autoSyncCooldownMinutes ??
          DEFAULT_GAME_REVIEW_AUTO_SYNC_COOLDOWN_MINUTES
      }
    });
    setSettingsRevision((current) => current + 1);
  }

  function saveGameReviewAutoSyncCooldownMinutes(minutes: GameReviewAutoSyncCooldownMinutes): void {
    setGameReviewAutoSyncCooldownMinutes(minutes);
    const settings = service.getSettings();
    service.saveSettings({
      ...settings,
      gameReview: {
        autoAddRecommendedToReview: settings.gameReview?.autoAddRecommendedToReview ?? false,
        autoSyncCooldownMinutes: minutes
      }
    });
    setSettingsRevision((current) => current + 1);
  }







  const arrowDuelOpponentReplyGlobalSettingDesign =
    sprintRulesDesignPreview?.arrowDuelOpponentReplyGlobalSetting;
  const opponentReplySettingsHint = isSurvivalState
    ? undefined
    : t("session.prompt.optionalSettingsHint");
  const {
    effectiveSessionNowMs,
    isUntimedRun,
    remainingMs,
    sprintElapsedMs,
    untimedRunElapsedMs
  } = evaluateSprintClocks(state, nowMs, {
    opponentReplyPauseActive: arrowDuelReplyChallengeProductionVisible
  });
  const timerText = formatDuration(Math.max(0, Math.floor(
    (isUntimedRun ? untimedRunElapsedMs : remainingMs) / 1000
  )));
  const arrowDuelReplySecondsRemaining =
    arrowDuelReplyChallengePreviewVisible
      ? arrowDuelReplySeconds
      : displayedArrowDuelPuzzle?.phase === "reply" &&
          displayedArrowDuelPuzzle.replyDeadlineAt
        ? Math.max(
            0,
            Math.ceil((new Date(displayedArrowDuelPuzzle.replyDeadlineAt).getTime() - nowMs) / 1000)
          )
        : state?.config.opponentReply?.seconds ?? arrowDuelReplySeconds;
  const productionReplyCuePresentation = sprintGuidanceEnabled
    && arrowDuelReplyChallengeProductionVisible
    ? arrowDuelReplyCuePresentationFor(service.getSettings().sprintGuides)
    : null;
  const explicitReplySideCopy = sprintGuidanceEnabled
    || arrowDuelReplyChallengeDesign?.explicitReplySideCopy === true;
  const arrowDuelWhatIfDetail = isSurvivalState
    ? t("session.prompt.arrowDuelWhatIfSurvivalDetail")
    : explicitReplySideCopy
      ? replyPreparationInstruction(arrowDuelReplySecondsRemaining, locale)
      : t("session.prompt.arrowDuelWhatIfFallbackDetail", {
          count: arrowDuelReplySecondsRemaining
        });
  // Drags aimed at an active board must pan pieces, never the page. Freeze the
  // surrounding Sprint scroll for the whole session and the fixed Review board
  // in landscape. Review and replay keep their portrait actions scrollable, so
  // they freeze the page only while a touch that started on the board is active.
  // Edit Runs stays scrollable until a held card actually claims its drag, then
  // freezes through drop so the card moves without also panning the page.
  const reviewBoardVisible =
    reviewSessionSource !== null || historyReviewEntries.length > 0 || gamePracticeEntries.length > 0;
  const practiceScrollLocked = shouldShowSessionBoard
    || (adaptiveLayout.usesSessionRail && reviewBoardVisible)
    || reviewBoardTouchActive;
  const historyRatingKeys = useMemo(() => {
    void aggregateRevision;
    return activeRunManagementPresentation
      ? activeRunManagementPresentation.runs.flatMap((run) => run.ratingKey ? [run.ratingKey] : [])
      : collectHistoryRatingKeys(service.listPracticeRatingActivity().map((activity) => activity.ratingKey));
  }, [activeRunManagementPresentation, aggregateRevision, service]);
  const historyRunsByRatingKey = new Map(
    (activeRunManagementPresentation?.runs ?? service.listPracticeRuns()).flatMap((run) => run.ratingKey
      ? [[run.ratingKey, {
        name: run.name,
        perPuzzleSeconds: run.perPuzzleSeconds
      }] as const]
      : [])
  );
  const activeHistoryRatingKey = historyRatingKey;
  // History views scan the full attempt history, so they are computed only while
  // the history panel is on screen. Recomputing them on every render made active
  // sprints progressively laggy: the 500ms countdown tick re-rendered this screen
  // and re-scanned a history that grows with every solved puzzle.
  const historyPanelVisible =
    tab === "history" &&
    !historyProgressOpen &&
    historyReviewEntries.length === 0 &&
    historyUnavailableAttempt === null;
  const historyBaseView = historyPanelVisible
    ? service.getHistoryView(
        historyQuery(nowIso(), { limit: HISTORY_PAGE_LIMIT, offset: historyPageOffset })
      )
    : null;
  const historyView = historyBaseView;
  const historyPerformanceView = historyPanelVisible && activeHistoryRatingKey
    ? service.getHistoryView(historyQuery(nowIso()))
    : null;
  const visibleHistoryAttempts = historyView?.attempts ?? [];
  const visibleHistoryPage = historyView?.page;
  const contentOwnsHeader = tab === "review" || tab === "history" || tab === "games";
  const {
    cancelDeferredBackTransition,
    deferBackRelevantTransition,
    mobileBackPreview,
    topBackTransient
  } = useMobileBackController({
    activeGameReviewId,
    activeRunManagementPresentation,
    cancelStartingSprint,
    clearHistoryUnavailableAttempt: () => setHistoryUnavailableAttempt(null),
    clearReviewSurfaces,
    closeOpeningInspector: handleCloseOpeningInspectorWithScroll,
    closePersonalBestGuide,
    customRatingEditorOpen,
    dismissReviewReminderPermissionPrompt,
    dismissSessionGuide,
    dispatchReviewBackCommand,
    gamesImportModalOpen,
    hasHistoryUnavailableAttempt: historyUnavailableAttempt !== null,
    historyFiltersExpanded,
    historyProgressOpen,
    isFinished,
    isOpenSession,
    isSessionGuideVisible,
    isSurvivalPauseVisible,
    isSurvivalState,
    leavePersonalBestPaused,
    mode,
    navigateToTab,
    openingInspectorOpen,
    pausePersonalBestChallenge,
    personalBestGuideIntent,
    personalBestGuideVisible,
    personalBestHubVisible,
    personalBestRecordsVisible,
    personalBestSourcePickerVisible,
    practiceExitConfirmationVisible,
    resetToIdle,
    resolvedTacticalProfilePresentation,
    reviewAnalysisOpen,
    reviewFiltersExpanded,
    reviewReminderPermissionPromptVisible,
    reviewSessionSource,
    reviewSurfaceOpen,
    setActiveGameReviewId,
    setCustomRatingEditorOpen,
    setGamesImportModalOpen,
    setHistoryFiltersExpanded,
    setHistoryProgressOpen,
    setMode,
    setPersonalBestHubVisible,
    setPersonalBestRecordsVisible,
    setPersonalBestSourcePickerVisible,
    setPracticeExitConfirmationVisible,
    setReviewFiltersExpanded,
    setSettingsAdvancedRatingsOpen,
    settingsAdvancedRatingsOpen,
    startingMode,
    state,
    systemBack,
    tab
  });
  backTransitionRef.current = {
    cancel: cancelDeferredBackTransition,
    defer: deferBackRelevantTransition
  };
  const { cancelAppReviewSession, completeStudy } = useAppReviewPrompt({
    gamesHubVisible: gamesHubVisibleInMainScroll && !maiaPlayOpen,
    appStoreReviewRequestClient,
    appVersion: platformCapabilities.applicationMetadata.versionName,
    currentTimeMs,
    hasError: error !== null,
    hasModalOrGuide: topBackTransient !== null
      || personalBestGuideVisible
      || personalBestHubVisible
      || personalBestRecordsVisible,
    hasNavigationPreview: mobileBackPreview !== null,
    isAnalysisOpen: reviewAnalysisOpen,
    isFinished,
    isPracticeTab: tab === "practice",
    isShowingFeedbackSnapshot,
    service,
    state,
    stateRef
  });

  const appChromeVisible = topLevelChromeVisible;
  // Practice sub-pages draw their own back/close and title top bar, like
  // Survival and Sprint Result (#609), so the Practice large title is hidden
  // while one is open.
  const practiceSubPageAvailable = !isSessionGuideVisible && !isOpenSession && state === null;
  const tacticalProfileFlowVisible = practiceSubPageAvailable
    && resolvedTacticalProfilePresentation?.screen !== undefined
    && resolvedTacticalProfilePresentation.screen !== "home";
  const practiceRunEditorVisible = practiceSubPageAvailable
    && activeRunManagementPresentation !== undefined
    && activeRunManagementPresentation.screen !== "home";
  const customSprintSetupVisible = practiceSubPageAvailable
    && !activeRunManagementPresentation
    && mode === "custom";
  const practiceSubPageVisible = tab === "practice"
    && (tacticalProfileFlowVisible || practiceRunEditorVisible || customSprintSetupVisible);
  const appHeaderVisible = appChromeVisible && !contentOwnsHeader && !practiceSubPageVisible;
  // Practice home is one scrolling page on every platform, so its large title
  // travels with the page. Other app-shell headers keep their existing
  // placement unless the native iPad tab bar overlays the whole tab surface.
  const practiceHeaderScrolls = appHeaderVisible && tab === "practice";
  const appHeaderScrolls = iPadTopTabBarOverlayVisible || practiceHeaderScrolls;
  // Stockfish diagnostics (dev only) open from Settings, so they keep the
  // Settings tab selected.
  const hostTab: TopLevelTab = tab === "analysis" ? "settings" : tab;
  const sessionUsesRail = shouldShowSessionBoard && adaptiveLayout.usesSessionRail;
  // The first-use guide previews the session row at full session width; the
  // 1120-point wide-content cap would clip its board and rail (#602).
  const sessionGuideUsesRail = isSessionGuideVisible && adaptiveLayout.usesSessionRail;
  const sessionPackedRowWidth = adaptiveLayout.sessionPackedRowWidth;
  const screenTitle = (
    (tab === "review" && reviewSessionSource === "session")
    || (
      tab === "history"
      && (historyReviewEntries.length > 0 || historyUnavailableAttempt !== null)
    )
    || (tab === "games" && gamePracticeEntries.length > 0)
  )
    ? t("common.replay")
    : screenTitleFor(tab, locale);
  const screenSubtitle = tab === "practice"
    ? t("screen.subtitle.practice", { count: seededPuzzleCount(puzzleSource) })
    : screenSubtitleFor(tab, locale);
  const practiceModeSummaries: PracticeModeSummary[] = (["standard", "arrow_duel", "custom"] as const).map((nextMode) => {
    const config = sprintConfigFor(nextMode, customDurationSeconds, customPerPuzzleSeconds);
    return {
      mode: nextMode,
      config,
      ...(nextMode === "custom" ? {} : { rating: readRating(service, config.ratingKey) })
    };
  });
  // Quantized to the minute so the 500ms countdown tick does not rescan the
  // full attempt history on every render during an active sprint.
  const practiceProgressNowMs = Math.floor(nowMs / 60000) * 60000;
  const selectedManagedRun = activeRunManagementPresentation?.runs.find(
    (run) => run.id === activeRunManagementPresentation.selectedRunId
  );
  const selectedHomeConfig = selectedManagedRun
    ? buildSprintConfig({
        durationSeconds: selectedManagedRun.durationSeconds,
        mode: selectedManagedRun.mode,
        perPuzzleSeconds: selectedManagedRun.perPuzzleSeconds
      })
    : selectedConfig;
  const sprintRulesGuidePresentation = sprintRulesDesignPreview?.firstRunGuide
    ?? (sprintGuidanceEnabled
      ? {
          durationLabel: formatSprintDurationLabel(selectedHomeConfig.durationSeconds, locale),
          maxMistakes: selectedHomeConfig.maxMistakes,
          targetCorrect: selectedHomeConfig.targetCorrect
        }
      : undefined);
  const practiceProgressRatingKey = selectedManagedRun?.ratingKey ?? selectedConfig.ratingKey;
  const practiceProgress = useMemo(() => {
    void aggregateRevision;
    return service.getPracticeProgressSummary(practiceProgressNowMs, practiceProgressRatingKey);
  }, [aggregateRevision, practiceProgressNowMs, practiceProgressRatingKey, service]);
  const userPuzzleCount = useMemo(() => {
    void aggregateRevision;
    return service.countUserPuzzles();
  }, [aggregateRevision, service]);
  const dueTodayCount = dueReviewItems.length;
  const overdueCount = dueReviewItems.filter((item) => isReviewOverdue(item.review, nowMs)).length;
  const customEligiblePuzzleCount = useMemo(() => {
    if (!Number.isFinite(currentRating)) {
      return 0;
    }
    if (puzzleSource === "bundledCore" && selectedSprintThemes.length <= 1) {
      return bundledCoreCustomEligiblePuzzleCount(selectedSprintThemes[0]);
    }
    return service.countEligibleSprintPuzzles(
      {
        mode: customSprintMode,
        durationSeconds: customDurationSeconds,
        perPuzzleSeconds: customPerPuzzleSeconds,
        ...(selectedSprintThemes.length === 0 ? {} : { themes: selectedSprintThemes })
      },
      selectedConfig.targetCorrect + selectedConfig.maxMistakes
    );
  }, [
    customDurationSeconds,
    customPerPuzzleSeconds,
    customSprintMode,
    currentRating,
    puzzleSource,
    selectedSprintThemes,
    selectedConfig.maxMistakes,
    selectedConfig.targetCorrect,
    service
  ]);
  const personalBestActivePresentation = isSurvivalState
    && personalBestPresentation?.showActivePresentation === true
    ? state?.survival
      ? {
          ...personalBestPresentation,
          activeRecordMode: state.correctCount > (state.survival.bestBefore ?? 0),
          bestScore: state.survival.bestBefore
        }
      : personalBestPresentation
    : undefined;
  const errorNode = error ? <ErrorPanel error={error} /> : null;
  const sessionLayoutUsesRail = sessionUsesRail || sessionGuideUsesRail;
  const reviewUsesRail = adaptiveLayout.usesSessionRail && reviewBoardVisible;
  const practiceAnnouncement = error
    ? t("screen.announcement.error", { error })
    : personalBestGuideVisible
      ? t("survival.guide.announcement")
    : personalBestRecordsVisible
      ? t("survival.records.announcement")
    : personalBestHubVisible
      ? t("survival.hub.announcement")
    : isSessionGuideVisible
      ? t("screen.announcement.guide", {
          subject: sessionGuidePresentation?.focusedRun
            ? t("common.focusedRun")
            : sessionGuidePresentation?.mode === "arrow_duel"
              ? t("common.arrowDuel")
              : t("common.sprint")
        })
    : boardFeedback
      ? `${boardFeedback.result === "correct" ? t("session.announcement.correct") : t("session.announcement.wrong")}. ${boardFeedback.puzzleSolved ? t("session.announcement.puzzleComplete") : t("session.announcement.continuePuzzle")}`
      : isActive && displayedSideToMove
        ? state?.config.tacticalFocus
          ? t("session.announcement.focusedActive", {
              sideLabel: sideToMoveAccessibilityLabel(displayedSideToMove, locale),
              completed: state.correctCount + state.mistakeCount,
              mistakes: state.mistakeCount
            })
          : t("session.announcement.sprintActive", {
              subject: personalBestActivePresentation
                ? t("common.survival")
                : t("session.announcement.sprintSubject", { mode: modeLabel(mode, locale) }),
              sideLabel: sideToMoveAccessibilityLabel(displayedSideToMove, locale),
              solved: state?.correctCount ?? 0,
              mistakes: state?.mistakeCount ?? 0
            })
        : t("screen.announcement.screen", { title: screenTitle });

  function selectTopLevelTab(nextTab: TopLevelTab): void {
    const intent = topLevelTabIntent(nextTab);
    if (intent.kind === "open-review-queue") {
      openReviewQueue();
      return;
    }
    navigateToTab(intent.tab);
  }

  // The What's New notes wait for an idle Practice home: no Run on screen or
  // resumable, and no first-use guide, setup flow or loading screen in the way.
  const whatsNew = useWhatsNew({
    appVersion: platformCapabilities.applicationMetadata.versionName,
    platform: reminderPlatform,
    presentable: canPresentWhatsNew({
      practiceTabSelected: tab === "practice",
      openRun: state !== null,
      resumableRun: resumableSprint !== null,
      otherSurfaceActive: personalBestGuideVisible
        || personalBestHubVisible
        || personalBestRecordsVisible
        || isSessionGuideVisible
        || sprintRulesGuideVisible
        || startingMode !== null
        || (resolvedTacticalProfilePresentation?.screen ?? "home") !== "home"
        || (activeRunManagementScreen !== undefined && activeRunManagementScreen !== "home")
        || (activeRunManagementScreen === undefined && mode === "custom")
    }),
    service
  });

  const appShellHeader = appHeaderVisible ? (
    <View
      accessibilityLabel={screenSubtitle ? `${screenTitle}, ${screenSubtitle}` : screenTitle}
      style={[
        styles.header,
        iPadTopTabBarOverlayVisible
          ? styles.headerInTopTabScroll
          : practiceHeaderScrolls ? styles.headerInMainScroll : null,
        adaptiveLayout.usesWideContent && !sessionLayoutUsesRail && !appHeaderScrolls
          ? styles.contentWide
          : null
      ]}
      testID="app-shell-header"
    >
      <View>
        <Text
          maxFontSizeMultiplier={tab === "practice" || tab === "settings" ? LARGE_TITLE_MAX_FONT_SCALE : undefined}
          style={[styles.title, tab === "practice" || tab === "settings" ? styles.titleLarge : null]}
        >
          {screenTitle}
        </Text>
      </View>
      {simulationProfile?.active ? (
        <Text style={styles.simulationBadge} testID="simulation-profile-indicator">
          {t("screen.simulationBadge")}
        </Text>
      ) : null}
    </View>
  ) : null;

  const appShell = (
      <View
        testID="safe-area-shell"
        style={[
          styles.safeArea,
          {
            // iOS tab content scrolls beneath the floating glass bar; the
            // opaque Android bottom navigation ends the content above it.
            paddingBottom: appChromeVisible && Platform.OS === "ios" ? 0 : layoutInsets.bottom,
            paddingLeft: layoutInsets.left,
            paddingRight: layoutInsets.right,
            paddingTop: iPadTopTabBarOverlayVisible ? 0 : layoutInsets.top
          },
          mobileBackPreview
            ? {
              borderRadius: mobileBackPreview.progress * 20,
              overflow: "hidden",
              transform: [
                { translateX: (mobileBackPreview.edge === "left" ? 1 : -1) * mobileBackPreview.progress * 36 },
                { scale: 1 - mobileBackPreview.progress * 0.04 }
              ]
            }
            : null
        ]}
      >
      <StatusBar barStyle={appTheme.statusBarStyle} />
      <View
        accessibilityLabel={`Layout ${adaptiveLayout.className}`}
        style={styles.appRootShell}
        testID="adaptive-layout"
      >
        <View
          accessible
          accessibilityLabel={practiceAnnouncement}
          accessibilityLiveRegion="polite"
          style={styles.accessibilityAnnouncement}
          testID="practice-announcement"
        />
        {startConflict ? (
          <StartConflictPrompt
            canDiscard={startConflict.sprint.config.survival === undefined}
            onCancel={() => setStartConflict(null)}
            onDiscard={discardUnfinishedRunAndStart}
            onResume={resumeUnfinishedRun}
          />
        ) : null}
        <View style={styles.appContentShell}>
          {sprintResultVisible && state && survivalResult && personalBestPresentation ? (
            <SurvivalResultScreen
              data={survivalResultDataFromSession({
                state,
                challengeType: personalBestPresentation.challengeType ?? "puzzle",
                level: personalBestPresentation.band,
                result: survivalResult
              })}
              notice={errorNode}
              paddingInsets={{ bottom: 0, left: 0, right: 0, top: 0 }}
              onBack={resetToIdle}
              onDone={resetToIdle}
              onPlayAgain={() => {
                resetToIdle();
                startPersonalBestChallenge();
              }}
              onReplayMistakes={sprintReplayItems.length > 0 ? () => showSessionReplay() : undefined}
            />
          ) : sprintResultVisible && state ? (
            <SprintResultScreen
              data={sprintResultDataFromSession({
                state,
                elapsedMs: isUntimedRun
                  ? untimedRunElapsedMs
                  : Math.min(sprintElapsedMs, state.config.durationSeconds * 1000),
                replayItems: sprintReplayItems,
                ...(storedSprintResultSummary ? { resultSummary: storedSprintResultSummary } : {}),
                ...(sprintRulesDesignPreview?.resultUnclearSummary
                  ? { unclearSummary: sprintRulesDesignPreview.resultUnclearSummary }
                  : {}),
                ...((storedSprintResultSummary?.averageSolveSeconds
                  ?? sprintRulesDesignPreview?.resultFocusedRunPace?.averageSolveSeconds) === undefined
                  ? {}
                  : {
                      averageSolveSeconds: storedSprintResultSummary?.averageSolveSeconds
                        ?? sprintRulesDesignPreview?.resultFocusedRunPace?.averageSolveSeconds
                    }),
                ...((focusedRunUsualSolveSeconds
                  ?? sprintRulesDesignPreview?.resultFocusedRunPace?.usualSolveSeconds) === undefined
                  ? {}
                  : {
                      usualSolveSeconds: focusedRunUsualSolveSeconds
                        ?? sprintRulesDesignPreview?.resultFocusedRunPace?.usualSolveSeconds
                    }),
                unclearPrompt,
                includePromptInCounts: sprintRulesDesignPreview?.initialResultUnclearPrompt !== undefined
              })}
              notice={errorNode}
              paddingInsets={{ bottom: 0, left: 0, right: 0, top: 0 }}
              onBack={resetToIdle}
              onMarkUnclear={toggleUnclearPrompt}
              onOpenHistory={() => {
                changeHistoryRatingKey(state.config.ratingKey);
                navigateToTab("history");
              }}
              onPlayAgain={() => {
                if (state.config.tacticalFocus) {
                  resetToIdle();
                  return;
                }
                if (state.run) {
                  startPracticeRun(state.run.id);
                  return;
                }
                startSprint(state.config.mode);
              }}
              onReplay={() => showSessionReplay()}
              onReplayMistakes={() => showSessionReplay("mistakes")}
            />
          ) : maiaPlayOpen ? (
            <MaiaPlayScreen
              moveFeedbackClient={moveFeedbackClient}
              seedLaunch={maiaPlayLaunch?.kind === "opening_spar" ? maiaPlayLaunch.seed : null}
              service={service}
              onBack={() => {
                setMaiaPlayLaunch(null);
                refreshState();
              }}
              onOpenGameReview={(savedGameId) => {
                setMaiaPlayLaunch(null);
                openInternalGameReview(savedGameId, null);
                setTab("games");
                refreshState();
              }}
              onStoreMutated={() => {
                refreshState();
              }}
            />
          ) : tab === "games" && gamePracticeEntries.length === 0 && activeReviewGame !== null ? (
            <GameReviewScreen
              engine={getSharedGameReviewArbiter()}
              game={activeReviewGame}
              initialPly={activeGameReviewInitialPly ?? undefined}
              moveFeedbackClient={moveFeedbackClient}
              practiceService={service}
              store={service.gameReviewStore}
              onStudyFinished={count => completeStudy({ kind: "game", count })}
              onBack={handleCloseGameReviewWithScroll}
              onDeleteGame={(gameId) => {
                service.deleteImportedGame(gameId);
                bumpOpeningRevision();
                closeGameReview();
                refreshState();
                requestQuietICloudSyncRef.current?.("games-deleted");
              }}
              onPracticeGamePuzzles={(gameId, options) => {
                startMyGamePuzzlesSessionForOptions({
                  gameId,
                  ...(options?.puzzleIds ? { puzzleIds: options.puzzleIds } : {}),
                  ...(options?.initialIndex !== undefined
                    ? { initialIndex: options.initialIndex }
                    : {})
                });
              }}
            />
          ) : tab === "games" &&
            gamePracticeEntries.length === 0 &&
            activeOpeningNode !== null &&
            (activeOpeningTree === null || activeOpeningAnalysis === null) ? (
            <View
              style={{
                flex: 1,
                alignItems: "center",
                justifyContent: "center",
                gap: 12,
                padding: 24
              }}
              testID={openingLoadError ? "opening-node-load-error" : "opening-node-loading"}
            >
              {openingLoadError ? (
                <>
                  <Text
                    style={{
                      color: appTheme.colors.text.secondary,
                      fontSize: 15,
                      textAlign: "center"
                    }}
                  >
                    {t("openings.loadError")}
                  </Text>
                  <Pressable
                    accessibilityRole="button"
                    style={{ paddingHorizontal: 16, paddingVertical: 8 }}
                    testID="opening-node-load-retry"
                    onPress={retryOpeningLoad}
                  >
                    <Text
                      style={{
                        color: appTheme.colors.accent.s600,
                        fontSize: 15,
                        fontWeight: "600"
                      }}
                    >
                      {t("openings.action.retry")}
                    </Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <ActivityIndicator color={appTheme.colors.accent.s600} size="large" />
                  <Text style={{ color: appTheme.colors.text.secondary, fontSize: 15 }}>
                    {t("openings.loading")}
                  </Text>
                </>
              )}
              <Pressable
                accessibilityRole="button"
                style={{ paddingHorizontal: 16, paddingVertical: 8 }}
                testID="opening-node-loading-back"
                onPress={handleCloseOpeningInspectorWithScroll}
              >
                <Text
                  style={{
                    color: openingLoadError
                      ? appTheme.colors.text.secondary
                      : appTheme.colors.accent.s600,
                    fontSize: 15,
                    fontWeight: "600"
                  }}
                >
                  {t("common.back")}
                </Text>
              </Pressable>
            </View>
          ) : tab === "games" &&
            gamePracticeEntries.length === 0 &&
            activeOpeningNode !== null &&
            activeOpeningTree !== null &&
            activeOpeningAnalysis !== null ? (
            <OpeningNodeScreen
              analysis={activeOpeningAnalysis}
              color={activeOpeningNode.color}
              engine={getSharedGameReviewArbiter()}
              evalByFen={openingCachedEvals}
              finding={activeOpeningNode.finding}
              initialFenKey={activeOpeningNode.fenKey}
              isFindingInReview={isOpeningFindingInReview}
              resolveNodePuzzle={resolveGamePuzzleForFinding}
              resolveSourceGame={resolveOpeningSourceGame}
              tree={activeOpeningTree}
              onBack={handleCloseOpeningInspectorWithScroll}
              onLaunchArrowDuel={(targetFinding) => {
                const matched = resolveGamePuzzleForFinding(targetFinding);
                if (matched) {
                  startMyGamePuzzlesSessionForOptions({
                    puzzleIds: [matched.id],
                    initialIndex: 0
                  });
                }
              }}
              onLaunchLineDrill={(targetFinding) => {
                const matched = resolveGamePuzzleForFinding(targetFinding);
                if (matched) {
                  startMyGamePuzzlesSessionForOptions({
                    puzzleIds: [matched.id],
                    initialIndex: 0
                  });
                }
              }}
              onLiveEngineAnalyzed={({ fenKey, depth, multiPv, lines }) => {
                service.mergeOpeningNodeEvalPatches([
                  {
                    fenKey,
                    stockfish: {
                      depth,
                      requestedMultiPv: multiPv,
                      lines
                    },
                    updatedAt: new Date(currentTimeMs()).toISOString()
                  }
                ]);
              }}
              onNodeChange={handleOpeningNodeChange}
              onOpenGameReview={(gameId, ply) => {
                const exactPly = service.findOpeningPlyInGame(
                  gameId,
                  activeOpeningNode.fenKey,
                  activeOpeningNode.finding?.playedUci
                );
                openInternalGameReview(gameId, exactPly ?? ply ?? null);
              }}
              onSparWithMaia={(seed) => {
                setMaiaPlayLaunch({
                  kind: "opening_spar",
                  seed
                });
              }}
              onToggleReview={toggleActiveFindingReview}
              onTriageFinding={handleTriageOpeningFinding}
            />
          ) : (
          <>
          {!appHeaderScrolls ? appShellHeader : null}

          <LegacyScrollView
            ref={setPracticeMainScrollRef}
            keyboardShouldPersistTaps="handled"
            testID="practice-main-scroll"
            scrollEnabled={!practiceScrollLocked && !isSessionGuideVisible}
            scrollEventThrottle={16}
            showsHorizontalScrollIndicator={false}
            showsVerticalScrollIndicator={false}
            onContentSizeChange={(_contentWidth, contentHeight) => {
              practiceMainScrollMetricsRef.current.contentHeight = contentHeight;
              if (gamesHubVisibleInMainScroll && pendingRestoreGamesScrollYRef.current !== null) {
                restoreGamesScrollIfNeeded(contentHeight);
              }
            }}
            onLayout={(event) => {
              practiceMainScrollMetricsRef.current.viewportHeight = event.nativeEvent.layout.height;
              nativeRunReorderScrollController.refreshBounds();
            }}
            onScroll={(event) => {
              practiceMainScrollMetricsRef.current.offsetY = event.nativeEvent.contentOffset.y;
            }}
            contentContainerStyle={[
              styles.content,
              // Rail layouts (live session, guide, Review and Replay) pack a
              // row wider than the 1120-point cap on the 13-inch iPad.
              adaptiveLayout.usesWideContent && !sessionLayoutUsesRail && !reviewUsesRail
                ? styles.contentWide
                : null,
              appChromeVisible
                ? {
                  paddingBottom: (Platform.OS === "ios" ? layoutInsets.bottom : 0)
                    + CONTENT_BOTTOM_PADDING
                }
                : null,
              sessionLayoutUsesRail || reviewUsesRail ? styles.contentSessionRail : null,
              sessionLayoutUsesRail && adaptiveLayout.sessionCentersRow
                ? styles.contentSessionRailCentered
                : null,
              // On iPad the native top tab bar floats over the full tab
              // screen. Start the scroll content below it, while leaving the
              // scroll view itself at the top so the large page title and the
              // rest of the page can travel behind the glass.
              iPadTopTabBarOverlayVisible ? { paddingTop: layoutInsets.top } : null
            ]}
          >
            {appHeaderScrolls ? appShellHeader : null}
            {gamesBatchAnalysis.state.status !== "idle" &&
            !isOpenSession &&
            !(tab === "games" && gamePracticeEntries.length === 0 && activeReviewGame === null) ? (
              <BatchAnalysisBanner
                compact
                state={gamesBatchAnalysis.state}
                testID="global-games-batch-strip"
                onCancel={gamesBatchAnalysis.cancel}
                onDismiss={gamesBatchAnalysis.dismiss}
                onOpenGames={() => {
                  clearGamesActiveSurface();
                  gamesHubViewRef.current = "games";
                  setGamesHubView("games");
                  setTab("games");
                }}
                onPause={gamesBatchAnalysis.pause}
                onResume={gamesBatchAnalysis.resume}
              />
            ) : null}
            {(openingNodeAnalysis.state.status === "running" ||
              openingNodeAnalysis.state.status === "paused" ||
              openingNodeAnalysis.state.status === "error") &&
            !(
              openingNodeAnalysis.state.status === "paused" &&
              openingNodeAnalysis.state.completed === 0 &&
              gamesBatchAnalysis.state.status !== "idle"
            ) &&
            !isOpenSession &&
            !(tab === "games" && gamePracticeEntries.length === 0 && activeReviewGame === null) ? (
              <OpeningAnalysisBanner
                state={openingNodeAnalysis.state}
                testID="global-opening-analysis-strip"
                onOpenOpenings={() => {
                  clearGamesActiveSurface();
                  if (
                    openingNodeAnalysis.state.targetColor === "w" ||
                    openingNodeAnalysis.state.targetColor === "b"
                  ) {
                    setOpeningColor(openingNodeAnalysis.state.targetColor);
                  }
                  gamesHubViewRef.current = "openings";
                  setGamesHubView("openings");
                  setTab("games");
                }}
                onPause={openingNodeAnalysis.pause}
                onResume={openingNodeAnalysis.resume}
                onRetry={openingNodeAnalysis.retry}
              />
            ) : null}
            {!isOpenSession &&
            tab !== "settings" &&
            !(
              tab === "games" &&
              gamePracticeEntries.length === 0 &&
              activeReviewGame === null &&
              activeOpeningNode === null
            ) ? (
              <ICloudSyncBanner
                state={effectiveICloudSyncActivity}
                testID="global-icloud-sync-strip"
                onDismiss={dismissICloudSyncActivity}
                onOpenSettings={() => {
                  setTab("settings");
                }}
                onOpenTarget={(target) => {
                  clearGamesActiveSurface();
                  const nextView = target === "openings" ? "openings" : "games";
                  gamesHubViewRef.current = nextView;
                  setGamesHubView(nextView);
                  setTab("games");
                }}
                onRetry={
                  iCloudSyncEnabled && iCloudSyncClient
                    ? () => {
                        void runICloudProgressSync("manual");
                      }
                    : undefined
                }
              />
            ) : null}
            {reviewReminderPermissionPromptVisible ? (
              <ReviewReminderPermissionPrompt
                onDismiss={dismissReviewReminderPermissionPrompt}
                onEnable={() => {
                  void requestReviewReminderPermission();
                }}
              />
            ) : null}
            {tab === "practice" ? (
              <>
                {personalBestHubVisible && personalBestPresentation ? (
                  <PersonalBestChallengeHub
                    initialSelection={personalBestSelectedSetup}
                    presentation={personalBestPresentation}
                    sourcePickerVisible={personalBestSourcePickerVisible}
                    onClose={closePersonalBestHub}
                    onCloseRecords={() => setPersonalBestRecordsVisible(false)}
                    onContinue={continuePersonalBestRunById}
                    onHowItWorks={openPersonalBestGuideFromHub}
                    onOpenRecords={() => {
                      setPersonalBestRecordsVisible(true);
                    }}
                    onSourcePickerVisibilityChange={setPersonalBestSourcePickerVisible}
                    recordsVisible={personalBestRecordsVisible}
                    onStart={startPersonalBestFromHub}
                  />
                ) : null}
                {personalBestGuideVisible && personalBestGuidePresentation ? (
                  <PersonalBestGuide
                    backAccessibilityLabel={personalBestGuideIntent === "first-entry"
                      ? t("sprintResult.backToPractice")
                      : t("screen.backToSurvivalHub")}
                    presentation={personalBestGuidePresentation}
                    onAcknowledge={acknowledgePersonalBestGuide}
                    onClose={closePersonalBestGuide}
                  />
                ) : null}
                <PracticeSessionStage
                  abandonSprint={abandonSprint}
                  activeSessionMetricsRef={activeSessionMetricsRef}
                  adaptiveLayout={adaptiveLayout}
                  arrowDuelBoardRenderKey={arrowDuelBoardRenderKey}
                  arrowDuelPromptSide={arrowDuelPromptSide}
                  arrowDuelReplyChallengeDisplayPhase={arrowDuelReplyChallengeDisplayPhase}
                  arrowDuelReplyChallengePreviewVisible={arrowDuelReplyChallengePreviewVisible}
                  arrowDuelReplyChallengeVisible={arrowDuelReplyChallengeVisible}
                  arrowDuelReplyPreparationAcknowledged={arrowDuelReplyPreparationAcknowledged}
                  arrowDuelReplyReady={arrowDuelReplyReady}
                  arrowDuelReplySecondsRemaining={arrowDuelReplySecondsRemaining}
                  arrowDuelWhatIfDetail={arrowDuelWhatIfDetail}
                  arrowDuelWhatIfVisible={arrowDuelWhatIfVisible}
                  boardFeedback={boardFeedback}
                  boardFlipped={boardFlipped}
                  boardGestureEnabled={boardGestureEnabled}
                  boardRef={boardRef}
                  boardSize={boardSize}
                  chessboardDebugEvents={chessboardDebugEvents}
                  displayedBoardFen={displayedBoardFen}
                  displayedLastBoardMove={displayedLastBoardMove}
                  displayedPuzzle={displayedPuzzle}
                  displayedSideToMove={displayedSideToMove}
                  effectiveSessionNowMs={effectiveSessionNowMs}
                  errorNode={errorNode}
                  explicitReplySideCopy={explicitReplySideCopy}
                  feedbackSnapshot={feedbackSnapshot}
                  isActive={isActive}
                  isOpenSession={isOpenSession}
                  isPaused={isPaused}
                  isSessionGuideVisible={isSessionGuideVisible}
                  isShowingFeedbackSnapshot={isShowingFeedbackSnapshot}
                  isSurvivalPauseVisible={isSurvivalPauseVisible}
                  isSurvivalState={isSurvivalState}
                  leavePersonalBestPaused={leavePersonalBestPaused}
                  markArrowDuelBoardReady={markArrowDuelBoardReady}
                  measureActiveAbandonAnchor={measureActiveAbandonAnchor}
                  mode={mode}
                  onAcknowledgeArrowDuelReplyPreparation={() => {
                    if (productionReplyCuePresentation?.confirmationRequired === true) {
                      service.acknowledgeArrowDuelReplyCue();
                      setSettingsRevision((current) => current + 1);
                    }
                    acknowledgeArrowDuelReplyPreparation();
                  }}
                  onDismissSessionGuide={dismissSessionGuide}
                  onSessionGuideTargetLayout={() => {
                    setSessionGuideTargetRevision((current) => current + 1);
                  }}
                  openUserGameSourceInReview={openUserGameSourceInReview}
                  opponentReplySettingsHint={opponentReplySettingsHint}
                  pauseActiveSprint={pauseActiveSprint}
                  pausePersonalBestChallenge={pausePersonalBestChallenge}
                  personalBestActivePresentation={personalBestActivePresentation}
                  pieceSprite={pieceSprite}
                  practiceExitConfirmationVisible={practiceExitConfirmationVisible}
                  previousAttemptNotice={previousAttemptNotice}
                  productionReplyCueConfirmationRequired={
                    productionReplyCuePresentation?.confirmationRequired === true
                  }
                  readyArrowDuelBoardKey={readyArrowDuelBoardKey}
                  resumePersonalBestChallenge={resumePersonalBestChallenge}
                  resumeSprint={resumeSprint}
                  sessionBoardCallbacks={sessionBoardCallbacks}
                  sessionBoardSquareTints={sessionBoardSquareTints}
                  sessionGuidePresentation={sessionGuidePresentation}
                  sessionGuideStep={sessionGuideStep}
                  sessionGuideTargetRef={sessionGuideTargetRef}
                  sessionLayoutUsesRail={sessionLayoutUsesRail}
                  sessionPackedRowWidth={sessionPackedRowWidth}
                  sessionRailScrollRef={sessionRailScrollRef}
                  sessionUsesRail={sessionUsesRail}
                  setPracticeExitConfirmationVisible={setPracticeExitConfirmationVisible}
                  shouldShowSessionBoard={shouldShowSessionBoard}
                  sprintGuidanceEnabled={sprintGuidanceEnabled}
                  sprintRulesDesignPreview={sprintRulesDesignPreview}
                  state={state}
                  submittedMoveForCurrentPuzzle={submittedMoveForCurrentPuzzle}
                  timerText={timerText}
                  toggleUnclearPrompt={toggleUnclearPrompt}
                  unclearPrompt={unclearPrompt}
                />

                {tacticalProfileFlowVisible && resolvedTacticalProfilePresentation ? (
                  <TacticalProfileFlow presentation={resolvedTacticalProfilePresentation} />
                ) : null}

                {!personalBestGuideVisible && !personalBestHubVisible && !personalBestRecordsVisible
                && !isSessionGuideVisible && !isOpenSession && state === null
                && (resolvedTacticalProfilePresentation?.screen ?? "home") === "home" && (
                  activeRunManagementPresentation?.screen === "home"
                  || (!activeRunManagementPresentation && mode !== "custom")
                ) ? (
                  <PracticeHome
                    adaptiveLayout={adaptiveLayout}
                    mode={mode}
                    modes={practiceModeSummaries}
                    currentRating={activeRunManagementPresentation
                      ? selectedManagedRun?.elo ?? RATING_FLOOR
                      : currentRating}
                    maiaPlay={(() => {
                      const maiaPrefs = service.getMaiaSetupPreferences();
                      const maiaTimeClass = classifyMaiaTimeControl(maiaPrefs.timeControl);
                      return {
                        activeGame: service.getActiveMaiaGame() ?? null,
                        preferences: maiaPrefs,
                        rating: service.getMaiaRating(maiaTimeClass)
                      };
                    })()}
                    myGamePuzzlesCount={userPuzzleCount}
                    progress={practiceProgress}
                    personalBestChallenge={personalBestPresentation}
                    runManagement={activeRunManagementPresentation}
                    sprintRulesGuide={sprintRulesGuidePresentation}
                    sprintRulesGuideVisible={sprintRulesGuideVisible}
                    tacticalProfile={resolvedTacticalProfilePresentation}
                    onOpenMaiaPlay={() => setMaiaPlayLaunch({ kind: "standard" })}
                    onOpenMyGamePuzzles={() => startMyGamePuzzlesSessionForOptions()}
                    resumableSprint={resumableSprint}
                    onDismissSprintRulesGuide={() => {
                      setSprintRulesGuideVisible(false);
                      if (sprintGuidanceEnabled) {
                        saveSprintGuideSeen("rules");
                      }
                    }}
                    onOpenSprintRulesGuide={() => setSprintRulesGuideVisible(true)}
                    onOpenPersonalBestHub={openPersonalBestHub}
                    onSelectMode={setMode}
                    onStartMode={(nextMode) => startSprint(nextMode)}
                    onResumeSprint={resumeSprint}
                    nativeRunReorderScrollController={nativeRunReorderScrollController}
                    runReorderDesignPreview={runReorderDesignPreview}
                    onRunReorderFeedbackPreview={playRunReorderPickupFeedback}
                  />
                ) : null}

                {practiceRunEditorVisible && activeRunManagementPresentation ? (
                  <PracticeRunEditor
                    arrowDuelOpponentReplyGlobalEnabled={
                      arrowDuelOpponentReplyGlobalEnabled
                    }
                    arrowDuelReplyChallenge={
                      activeRunManagementPresentation.draft?.mode === "arrow_duel"
                        ? {
                            enabled: sprintRulesDesignPreview?.arrowDuelReplyChallenge
                              ? arrowDuelReplyChallengeEnabled
                              : activeRunManagementPresentation.draft.opponentReply?.enabled ?? true,
                            replySecondsError: sprintRulesDesignPreview?.arrowDuelReplyChallenge
                              ? !arrowDuelReplyChallengeEnabled
                                || (
                                  /^[1-9]\d*$/.test(arrowDuelReplySecondsInput)
                                  && Number.isSafeInteger(Number(arrowDuelReplySecondsInput))
                                  && Number(arrowDuelReplySecondsInput) <= OPPONENT_REPLY_MAX_SECONDS
                                )
                                ? null
                                : `Enter a positive whole number up to ${OPPONENT_REPLY_MAX_SECONDS} seconds.`
                              : activeRunManagementPresentation.opponentReplySecondsError ?? null,
                            replySecondsInput: sprintRulesDesignPreview?.arrowDuelReplyChallenge
                              ? arrowDuelReplySecondsInput
                              : activeRunManagementPresentation.opponentReplySecondsInput
                                ?? String(
                                  activeRunManagementPresentation.draft.opponentReply?.seconds
                                    ?? DEFAULT_OPPONENT_REPLY_SECONDS
                                ),
                            onReplySecondsInputChange: sprintRulesDesignPreview?.arrowDuelReplyChallenge
                              ? (value: string) => {
                                  if (!/^\d*$/.test(value)) {
                                    return;
                                  }
                                  setArrowDuelReplySecondsInput(value);
                                  const parsed = Number(value);
                                  if (
                                    /^[1-9]\d*$/.test(value)
                                    && Number.isSafeInteger(parsed)
                                    && parsed <= OPPONENT_REPLY_MAX_SECONDS
                                  ) {
                                    setArrowDuelReplySeconds(parsed);
                                  }
                                }
                              : (value: string) => activeRunManagementPresentation.onIntent({
                                  type: "change-opponent-reply-seconds-input",
                                  value
                                }),
                            onToggle: sprintRulesDesignPreview?.arrowDuelReplyChallenge
                              ? () => setArrowDuelReplyChallengeEnabled((current) => !current)
                              : () => activeRunManagementPresentation.onIntent({
                                  type: "toggle-opponent-reply"
                                })
                          }
                        : undefined
                    }
                    presentation={activeRunManagementPresentation}
                    showSprintRulesSummary={
                      sprintGuidanceEnabled
                      || sprintRulesDesignPreview?.showRunEditorSummary === true
                    }
                    themeCatalogPresentation={themeCatalogPresentation}
                    timeoutCountsAsMistake={
                      sprintGuidanceEnabled
                      || sprintRulesDesignPreview?.timeoutCountsAsMistake === true
                    }
                  />
                ) : null}

                {customSprintSetupVisible ? (
                  <CustomSprintSetup
                    durationSeconds={customDurationSeconds}
                    perPuzzleSeconds={customPerPuzzleSeconds}
                    selectedThemes={selectedCustomThemes}
                    themeCatalogPresentation={themeCatalogPresentation}
                    targetCorrect={selectedConfig.targetCorrect}
                    maxMistakes={selectedConfig.maxMistakes}
                    availablePuzzleCount={customEligiblePuzzleCount}
                    ratingKey={selectedConfig.ratingKey}
                    initialRating={displayedCustomInitialRating}
                    initialRatingEditorOpen={customRatingEditorOpen}
                    ratingPlayed={customRatingPlayed}
                    progress={practiceProgress}
                    onInitialRatingChange={(nextRating) => {
                      if (customRatingPlayed) {
                        const next = service.setRating(selectedConfig.ratingKey, nextRating);
                        setCustomInitialRating(next.rating);
                        setSettingsRevision((current) => current + 1);
                        return;
                      }
                      setCustomInitialRating(nextRating);
                    }}
                    onInitialRatingEditorOpenChange={setCustomRatingEditorOpen}
                    onDurationChange={setCustomDurationSeconds}
                    onClose={() => {
                      setCustomRatingEditorOpen(false);
                      setMode("standard");
                    }}
                    customMode={customSprintMode}
                    onCustomModeChange={setCustomSprintMode}
                    onPerPuzzleChange={setCustomPerPuzzleSeconds}
                    onThemeIntent={customThemeChoices.dispatch}
                    previousConfigs={service.listCustomSprintConfigs()}
                    ratingForKey={(key) => service.getRating(key).rating}
                    onStart={() => startSprint(customSprintMode, true)}
                  />
                ) : null}

                {!isSessionGuideVisible
                  && !isActive
                  && state === null
                  && arePracticeTestControlsEnabled()
                  && !isStoreAssetCaptureEnabled()
                  && configurePuzzleSource ? (
                  <TestPuzzleSourceControl
                    source={puzzleSource}
                    onChange={changePuzzleSource}
                    onInjectMateIn2FocusedRun={injectTestMateIn2FocusedRun}
                    {...(seedTacticalHistory && puzzleSource === "bundledCore"
                      ? { onSeedTacticalHistory: seedTestTacticalHistory }
                      : {})}
                    seededHistoryStatus={seededHistoryStatus}
                    onShowWhatsNew={whatsNew.open}
                    onSimulateWhatsNewUpdate={whatsNew.simulateUpdate}
                    onSimulateWhatsNewMajorUpdate={whatsNew.simulateMajorUpdate}
                    onShowWelcomeOnboarding={whatsNew.openOnboarding}
                    onSimulateFreshInstall={whatsNew.simulateFreshInstall}
                    {...(simulationProfile
                      ? {
                          simulationActive: simulationProfile.active,
                          onToggleSimulation: () => runSimulationProfileAction(
                            () => simulationProfile.setActive(!simulationProfile.active)
                          ),
                          onClearSimulation: () => runSimulationProfileAction(
                            () => simulationProfile.clear()
                          )
                        }
                      : {})}
                  />
                ) : null}
              </>
            ) : null}

            {tab === "history" ? (
              historyUnavailableAttempt ? (
                <HistoryAttemptReplayUnavailable
                  adaptiveLayout={adaptiveLayout}
                  attempt={historyUnavailableAttempt.attempt}
                  currentTimeMs={currentTimeMs}
                  replayAvailability={historyUnavailableAttempt.replayAvailability}
                  onClearUnclear={() => clearHistoryAttemptUnclear(historyUnavailableAttempt.attempt.id)}
                  onReviewChanged={reviewScheduleChanged}
                  onReturn={() => setHistoryUnavailableAttempt(null)}
                  service={service}
                />
              ) : historyReviewEntries.length > 0 ? (
                <ReviewSession
                  key={`history:${historyReviewEntries.map((entry) => entry.attempt?.id ?? entry.puzzle.id).join("|")}:${historyReviewInitialIndex}`}
                  adaptiveLayout={adaptiveLayout}
                  boardBlocksExternalGesture={practiceScrollGestureRef}
                  boardSize={boardSize}
                  currentTimeMs={currentTimeMs}
                  deferBackRelevantTransition={deferBackRelevantTransition}
                  entries={historyReviewEntries}
                  explicitReplySideCopy={explicitReplySideCopy}
                  opponentReplySettingsHint={opponentReplySettingsHint}
                  initialIndex={historyReviewInitialIndex}
                  moveFeedbackClient={moveFeedbackClient}
                  service={service}
                  systemBackCommand={reviewBackCommand}
                  onAnalysisActiveChange={setReviewAnalysisOpen}
                  onAttemptClearUnclear={clearHistoryAttemptUnclear}
                  onBoardTouchActiveChange={setReviewBoardTouchActive}
                  onComplete={() => setHistoryReviewEntries([])}
                  onReviewEnrollmentChanged={reviewScheduleChanged}
                  onReturnToOwner={() => setHistoryReviewEntries([])}
                  replayTerminology
                  reviewScheduleControlVisible
                  stockfish={stockfish}
                />
              ) : resolvedHistoryProgressPresentation && historyProgressOpen ? (
                <View
                  style={[
                    styles.historyPanel,
                    adaptiveLayout.usesWideContent ? styles.historyPanelWide : null
                  ]}
                >
                  <HistoryProgressScreen
                    presentation={resolvedHistoryProgressPresentation}
                    onBack={() => setHistoryProgressOpen(false)}
                  />
                </View>
              ) : historyView ? (
                <HistoryPanel
                  adaptiveLayout={adaptiveLayout}
                  attempts={visibleHistoryAttempts}
                  nowMs={nowMs}
                  performance={historyPerformanceView?.performance ?? emptyHistoryPerformance()}
                  ratingKeys={historyRatingKeys}
                  runsByRatingKey={historyRunsByRatingKey}
                  selectedRatingKey={activeHistoryRatingKey}
                  timeRange={historyTimeRange}
                  sourceFilter={historySourceFilter}
                  puzzleOriginFilter={historyPuzzleOriginFilter}
                  resultFilter={historyResultFilter}
                  ratingRangeFilter={historyRatingRangeFilter}
                  sideFilter={historySideFilter}
                  themeFilters={historyThemeChoices.selection}
                  namedThemeFilters={historyThemeChoices.namedThemes}
                  availableThemes={historyView.availableThemes}
                  page={visibleHistoryPage ?? historyView.page}
                  attentionReasons={historyAttentionReasons}
                  themeCatalogPresentation={themeCatalogPresentation}
                  filtersExpanded={historyFiltersExpanded}
                  onFiltersExpandedChange={setHistoryFiltersExpanded}
                  onRatingKeyChange={changeHistoryRatingKey}
                  onTimeRangeChange={changeHistoryTimeRange}
                  onSourceFilterChange={changeHistorySourceFilter}
                  onPuzzleOriginFilterChange={changeHistoryPuzzleOriginFilter}
                  onResultFilterChange={changeHistoryResultFilter}
                  onRatingRangeFilterChange={changeHistoryRatingRangeFilter}
                  onSideFilterChange={changeHistorySideFilter}
                  onThemeFilterIntent={applyHistoryThemeIntent}
                  onAttentionReasonChange={toggleHistoryAttentionReason}
                  onAttentionOnlyChange={changeHistoryAttentionOnly}
                  onPageOffsetChange={setHistoryPageOffset}
                  onOpenAttempt={openHistoryReview}
                  onOpenProgress={resolvedHistoryProgressPresentation ? openHistoryProgress : undefined}
                  onResetFilters={resetHistoryFilters}
                />
              ) : null
            ) : null}
            {tab === "review" ? (
              <ReviewPanel
                adaptiveLayout={adaptiveLayout}
                boardBlocksExternalGesture={practiceScrollGestureRef}
                boardSize={boardSize}
                dueReviewItems={dueReviewItems}
                explicitReplySideCopy={explicitReplySideCopy}
                opponentReplySettingsHint={opponentReplySettingsHint}
                nowMs={nowMs}
                reviewQueue={reviewQueue}
                currentTimeMs={currentTimeMs}
                deferBackRelevantTransition={deferBackRelevantTransition}
                moveFeedbackClient={moveFeedbackClient}
                service={service}
                sessionReplayItems={sessionReplayItems}
                onExitSessionReview={exitSessionReview}
                onReviewRecorded={(completedAt) => {
                  const completedAtMs = new Date(completedAt).getTime();
                  if (Number.isFinite(completedAtMs) && completedAtMs > nowMsRef.current) {
                    nowMsRef.current = completedAtMs;
                    setNowMs(completedAtMs);
                  }
                  const nextScheduledReviewAttemptCount = scheduledReviewAttemptCount(service);
                  if (
                    scheduledReviewAttemptCountRef.current !== null
                    && nextScheduledReviewAttemptCount > scheduledReviewAttemptCountRef.current
                  ) {
                    maybeShowReviewReminderPermissionPrompt();
                  }
                  scheduledReviewAttemptCountRef.current = nextScheduledReviewAttemptCount;
                  refreshState();
                }}
                onReviewScheduleChanged={reviewScheduleChanged}
                onSessionAttemptClearUnclear={clearSessionReplayUnclear}
                onPromoteNextFutureReviewsToDue={arePracticeTestControlsEnabled() ? promoteNextFutureReviewsToDue : undefined}
                onScheduleTestReviewReminder={arePracticeTestControlsEnabled() ? scheduleDevReviewReminderNotification : undefined}
                onSessionSourceChange={setReviewSessionSource}
                onAnalysisActiveChange={setReviewAnalysisOpen}
                onBoardTouchActiveChange={setReviewBoardTouchActive}
                filtersExpanded={reviewFiltersExpanded}
                onFiltersExpandedChange={setReviewFiltersExpanded}
                reviewReminderScheduleStatus={arePracticeTestControlsEnabled() ? reviewReminderScheduleStatus : undefined}
                stockfish={stockfish}
                systemBackCommand={reviewBackCommand}
              />
            ) : null}
            {tab === "games" ? (
              gamePracticeEntries.length > 0 ? (
                <ReviewSession
                  key={`games-replay:${gamePracticeInitialIndex}:${gamePracticeEntries.map((entry) => entry.puzzle.id).join("|")}`}
                  adaptiveLayout={adaptiveLayout}
                  boardBlocksExternalGesture={practiceScrollGestureRef}
                  boardSize={boardSize}
                  currentTimeMs={currentTimeMs}
                  deferBackRelevantTransition={deferBackRelevantTransition}
                  entries={gamePracticeEntries}
                  explicitReplySideCopy={explicitReplySideCopy}
                  opponentReplySettingsHint={opponentReplySettingsHint}
                  initialIndex={gamePracticeInitialIndex}
                  moveFeedbackClient={moveFeedbackClient}
                  service={service}
                  systemBackCommand={reviewBackCommand}
                  onAnalysisActiveChange={setReviewAnalysisOpen}
                  onBoardTouchActiveChange={setReviewBoardTouchActive}
                  onStudyFinished={count => completeStudy({ kind: "personal", count })}
                  onComplete={exitGamePractice}
                  onOpenSourceGame={openGamePracticeSourceGame}
                  onReviewEnrollmentChanged={reviewScheduleChanged}
                  onReturnToOwner={exitGamePractice}
                  replayTerminology
                  reviewScheduleControlVisible
                  stockfish={stockfish}
                />
              ) : (
                <GamesHubScreen
                  adaptiveLayout={adaptiveLayout}
                  // Handled quietly at app launch & foreground resume by useBackgroundGamesAutoSync
                  autoSyncOnMount={false}
                  batchController={gamesBatchAnalysis}
                  getNowMs={currentTimeMs}
                  initialHubView={gamesHubViewRef.current}
                  initialVisibleGamesLimit={gamesVisibleLimitRef.current}
                  importModalVisible={gamesImportModalOpen}
                  nowMs={nowMs}
                  openingColor={openingColor}
                  openingController={openingNodeAnalysis}
                  openingLoadError={openingLoadError}
                  openingLoadProgress={openingLoadProgress}
                  openingSnapshot={openingSnapshot}
                  openingTriageDecisions={openingTriageDecisions}
                  onRestoreOpeningTriage={(params) =>
                    handleTriageOpeningFinding({ ...params, status: "active" })
                  }
                  onRetryOpeningLoad={retryOpeningLoad}
                  openingsUiState={openingsHubUiState}
                  service={service}
                  stockfish={stockfish}
                  syncRevision={aggregateRevision}
                  iCloudSyncActivity={effectiveICloudSyncActivity}
                  iCloudSyncInProgress={iCloudSyncInProgress}
                  onDismissICloudSyncActivity={dismissICloudSyncActivity}
                  onOpenSettings={() => {
                    setTab("settings");
                  }}
                  onSyncICloud={
                    iCloudSyncEnabled && iCloudSyncClient
                      ? () => runICloudProgressSync("games-refresh")
                      : undefined
                  }
                  onHubViewChange={handleGamesHubViewChange}
                  onOpeningsUiStateChange={setOpeningsHubUiState}
                  onVisibleGamesLimitChange={(next) => {
                    gamesVisibleLimitRef.current = next;
                  }}
                  onStoreMutated={() => {
                    bumpOpeningRevision();
                    refreshState();
                  }}
                  onSyncOpportunity={(reason) => {
                    requestQuietICloudSyncRef.current?.(reason);
                  }}
                  onImportModalVisibleChange={setGamesImportModalOpen}
                  onOpeningCohortFilterChange={handleOpeningCohortFilterChange}
                  onOpeningColorChange={setOpeningColor}
                  onOpenGameReview={(gameId) => {
                    captureGamesScrollY();
                    if (onOpenGameReview) {
                      onOpenGameReview(gameId);
                    } else {
                      openInternalGameReview(gameId, null);
                    }
                  }}
                  onPracticeMyGamePuzzles={(options) => {
                    startMyGamePuzzlesSessionForOptions(options);
                  }}
                  onOpenOpeningNode={handleOpenOpeningNodeWithScroll}
                  onPracticeBlindspotFocusedRun={(request) => {
                    const startDrill = (): void => {
                      try {
                        const sprint = service.startBlindspotFocusedRun(
                          request,
                          captureLiveNowIso()
                        );
                        setTab("practice");
                        adoptStartedSprint(sprint);
                      } catch (caught) {
                        if (caught instanceof ActiveSprintConflictError) {
                          refreshState();
                          holdStartForUnfinishedRun(startDrill);
                          return;
                        }
                        startMyGamePuzzlesSessionForOptions({ themes: [request.theme] });
                      }
                    };
                    if (holdStartForUnfinishedRun(startDrill)) {
                      return;
                    }
                    startDrill();
                  }}
                  onPlayWithMaia={() => setMaiaPlayLaunch({ kind: "standard" })}
                />
              )
            ) : null}
            {tab === "settings" ? (
              <SettingsPanel
                adaptiveLayout={adaptiveLayout}
                applicationMetadata={platformCapabilities.applicationMetadata}
                arrowDuelOpponentReplyGlobalSetting={
                  {
                    enabled: arrowDuelOpponentReplyGlobalEnabled,
                    onChange: saveArrowDuelOpponentReplyGlobalEnabled
                  }
                }
                gameReviewAutoAddRecommendedSetting={
                  {
                    enabled: gameReviewAutoAddRecommendedEnabled,
                    onChange: saveGameReviewAutoAddRecommendedEnabled
                  }
                }
                gameReviewAutoSyncCooldownSetting={
                  {
                    minutes: gameReviewAutoSyncCooldownMinutes,
                    onChange: saveGameReviewAutoSyncCooldownMinutes
                  }
                }
                onRebuildOpeningIndex={() => {
                  service.rebuildOpeningIndex();
                  bumpOpeningRevision();
                }}
                feedbackIssuesOpener={feedbackIssuesOpener}
                progressProtection={progressProtection}
                standardRating={readRating(service, defaultSprintConfig("standard").ratingKey)}
                ratings={[
                  { label: t("common.standard"), record: service.getRating(defaultSprintConfig("standard").ratingKey) },
                  { label: t("common.arrowDuel"), record: service.getRating(defaultSprintConfig("arrow_duel").ratingKey) }
                ]}
                onOpenDiagnostics={arePracticeTestControlsEnabled() ? () => navigateToTab("analysis") : undefined}
                onOpenWhatsNew={whatsNew.open}
                onAdjustRating={(ratingKey, nextRating) => {
                  const next = service.setRating(ratingKey, nextRating);
                  setSettingsRevision((current) => current + 1);
                  return next;
                }}
                notificationPermissionStatus={notificationPermissionStatus}
                reminderPlatform={reminderPlatform}
                reviewReminderScheduleStatus={reviewReminderScheduleStatus}
                reviewReminderPreference={reviewReminderPreference}
                showRatingControls={!ratingEditingMovedToHome}
                captureBottomInset={settingsCaptureBottomInset}
                iCloudLastSyncedAtMs={iCloudLastSyncedAtMs}
                iCloudPendingUploadCount={iCloudPendingUploadCount}
                iCloudSyncEnabled={iCloudSyncEnabled}
                iCloudSyncErrorDetails={effectiveErrorDetails}
                iCloudSyncInProgress={iCloudSyncInProgress}
                iCloudSyncStatus={iCloudSyncErrorDetails ? t("screen.iCloudSyncFailed") : iCloudSyncStatus}
                iCloudSyncSupportBundle={effectiveSupportBundle}
                nowMs={nowMs}
                appearance={appearance}
                darkBoardTheme={darkBoardTheme}
                language={language}
                lightBoardTheme={lightBoardTheme}
                pieceSet={pieceSet}
                moveFeedbackPreferences={moveFeedbackPreferences}
                moveFeedbackPreviewer={moveFeedbackSettings?.preview}
                premoveSetting={{
                  mode: premoveMode,
                  onChange: savePremoveMode
                }}
                showSprintGuideReset={
                  sprintGuidanceEnabled
                  || sprintRulesDesignPreview?.showSettingsReset === true
                }
                advancedRatingsOpen={settingsAdvancedRatingsOpen}
                onAdvancedRatingsOpenChange={setSettingsAdvancedRatingsOpen}
                onAppearanceChange={saveAppearance}
                onDarkBoardThemeChange={saveDarkBoardTheme}
                onLanguageChange={saveLanguage}
                onLightBoardThemeChange={saveLightBoardTheme}
                onMoveFeedbackPreferencesChange={saveMoveFeedbackPreferences}
                onPieceSetChange={savePieceSet}
                onOpenNotificationSettings={openReviewReminderSystemSettings}
                onOpenWelcomeOnboarding={whatsNew.openOnboarding}
                onRequestReviewReminderPermission={() => requestReviewReminderPermission()}
                onSaveReviewReminderPreference={saveReviewReminderPreference}
                onSaveICloudSyncEnabled={saveICloudSyncEnabled}
                onResetSprintGuides={() => {
                  const settings = service.getSettings();
                  service.saveSettings({
                    ...settings,
                    sprintGuides: resetSprintGuideProgress(),
                    onboarding: resetContextualOnboardingGuides(
                      settings.onboarding ?? defaultOnboardingGuideProgress()
                    )
                  });
                  setSprintRulesGuideVisible(true);
                  setSettingsRevision((current) => current + 1);
                }}
                onSyncICloudNow={() => runICloudProgressSync("manual")}
              />
            ) : null}
            {tab === "analysis" && arePracticeTestControlsEnabled() ? (
              <StockfishDiagnosticsPanel stockfish={stockfish} />
            ) : null}
          </LegacyScrollView>
          </>
          )}
        </View>
        {startingMode ? (
          <View
            accessibilityLabel={t("session.loading.a11y", { mode: modeLabel(startingMode, locale) })}
            accessibilityRole="progressbar"
            accessibilityViewIsModal
            style={styles.sprintLoadingOverlay}
            testID="sprint-loading-overlay"
          >
            <View style={styles.sprintLoadingCard}>
              <ActivityIndicator color={appTheme.colors.accent.s600} size="large" testID="sprint-loading-spinner" />
              <Text style={styles.sprintLoadingTitle}>{t("session.loading.title", { mode: modeLabel(startingMode, locale) })}</Text>
              <Text style={styles.sprintLoadingDetail}>{t("session.loading.detail")}</Text>
            </View>
          </View>
        ) : null}
      </View>
      {isSessionGuideVisible && sessionGuide && sessionGuideStep ? (
        <SessionGuideOverlay
          {...sessionGuideStepCopy(sessionGuideStep, {
            focusedRun: sessionGuide.presentation.focusedRun === true,
            mode: sessionGuide.presentation.mode
          }, locale)}
          canGoBack={sessionGuide.stepIndex > 0}
          insets={insets}
          measureKey={[
            sessionGuideStep,
            sessionGuide.stepIndex,
            adaptiveLayout.className,
            boardSize,
            width,
            height,
            sessionGuideTargetRevision
          ].join(":")}
          nextLabel={sessionGuide.stepIndex < sessionGuide.plan.steps.length - 1
            ? t("common.next")
            : sessionGuideStartLabel({
                focusedRun: sessionGuide.presentation.focusedRun === true,
                mode: sessionGuide.presentation.mode
              }, locale)}
          note={sessionGuideStep === "arrow_duel_reply"
            && sessionGuide.presentation.opponentReplySettingsHint === true
            ? t("session.prompt.optionalSettingsCopy")
            : undefined}
          stepNumber={sessionGuide.stepIndex + 1}
          stepTestID={`practice-session-guide-step-${sessionGuideStep}`}
          targetRef={sessionGuideTargetRef}
          testID={sessionGuideContainerTestID(sessionGuideStep)}
          totalSteps={sessionGuide.plan.steps.length}
          onBack={showPreviousSessionGuideStep}
          onExit={dismissSessionGuide}
          onNext={continueSessionGuide}
          clipRef={sessionLayoutUsesRail && sessionGuideStep !== "arrow_duel_choice"
            && sessionGuideStep !== "arrow_duel_reply"
            ? sessionRailScrollRef
            : undefined}
          onRequestScroll={(deltaY, scope) => {
            if (scope === "clip") {
              const rail = sessionRailScrollRef.current;
              if (deltaY > 0) {
                rail?.scrollToEnd({ animated: true });
              } else {
                rail?.scrollTo({ animated: true, y: 0 });
              }
              return;
            }
            const scrollView = practiceMainScrollRef.current;
            if (!scrollView) {
              return;
            }
            scrollView.scrollTo({
              animated: true,
              y: Math.max(0, practiceMainScrollMetricsRef.current.offsetY + deltaY)
            });
          }}
        />
      ) : null}
      <WhatsNewSheet
        content={whatsNew.content}
        visible={whatsNew.visible}
        onContinue={whatsNew.dismiss}
        onOpenGames={() => {
          const target = whatsNew.content.primaryActionTarget;
          whatsNew.dismiss();
          if (target === "openings") {
            clearGamesActiveSurface();
            gamesHubViewRef.current = "openings";
            setGamesHubView("openings");
          }
          setTab("games");
        }}
      />
      <WelcomeOnboardingSheet
        content={whatsNew.onboardingContent}
        visible={whatsNew.onboardingVisible}
        onComplete={whatsNew.dismissOnboarding}
        onOpenGames={() => {
          whatsNew.dismissOnboarding();
          setTab("games");
        }}
      />
      </View>
  );

  return (
    <UiHapticsProvider value={uiHaptics}>
      <GestureHandlerRootView
        style={styles.predictiveBackStage}
        testID="practice-gesture-root"
      >
        <View ref={practiceRootRef} onLayout={measureActiveAbandonAnchor} style={styles.predictiveBackStage}>
          {mobileBackPreview ? (
            <PredictiveBackDestinationPreview preview={mobileBackPreview} />
          ) : null}
          <NativeTabHost
            chromeHidden={!appChromeVisible}
            colorScheme={appTheme.name}
            colors={{
              accent: appTheme.colors.accent.s600,
              androidBarBackground: appTheme.colors.surface,
              androidIndicator: appTheme.colors.accent.s100,
              androidInactive: appTheme.colors.text.secondary,
              background: appTheme.colors.surfaceRaised,
              badgeBackground: appTheme.colors.danger.s600,
              badgeDangerBackground: appTheme.colors.danger.s600,
              badgeText: appTheme.colors.text.onAccent
            }}
            dueReviewCount={dueTodayCount}
            overdueReviewCount={overdueCount}
            selectedTab={hostTab}
            onSelectionOutcome={(outcome) => selectTopLevelTab(outcome.tab)}
            renderTab={(candidate) => candidate === hostTab ? (
              <>
                {appChromeVisible ? <TabContentInsetsReporter onChange={setTabContentInsets} /> : null}
                {appShell}
              </>
            ) : null}
          />
          {practiceExitConfirmationVisible && isActive && state && !personalBestActivePresentation ? (
            <SessionAbandonConfirmation
              maxHeight={activeAbandonAnchor?.maxHeight ?? height}
              minHeight={adaptiveLayout.promptFrameHeight + 4}
              stack={adaptiveLayout.sessionColumnWidth < 320}
              state={state}
              style={[
                styles.activeAbandonOverlay,
                activeAbandonAnchor ?? { left: 0, top: 0, width: adaptiveLayout.sessionColumnWidth, opacity: 0 }
              ]}
              onCancel={() => setPracticeExitConfirmationVisible(false)}
              onAbandon={() => {
                setPracticeExitConfirmationVisible(false);
                abandonSprint();
              }}
            />
          ) : null}
        </View>
      </GestureHandlerRootView>
    </UiHapticsProvider>
  );
}


function screenTitleFor(tab: Tab, locale: SupportedLocale): string {
  if (tab === "analysis") {
    return translate(locale, "common.analysis");
  }
  if (tab === "review") {
    return translate(locale, "tabs.review");
  }
  if (tab === "games") {
    return translate(locale, "tabs.games");
  }
  if (tab === "history") {
    return translate(locale, "tabs.history");
  }
  if (tab === "settings") {
    return translate(locale, "tabs.settings");
  }
  return translate(locale, "tabs.practice");
}

function screenSubtitleFor(tab: Tab, locale: SupportedLocale): string | null {
  if (tab === "review") {
    return translate(locale, "screen.subtitle.review");
  }
  if (tab === "games") {
    return translate(locale, "screen.subtitle.games");
  }
  if (tab === "history") {
    return translate(locale, "screen.subtitle.history");
  }
  if (tab === "settings") {
    return translate(locale, "screen.subtitle.settings");
  }
  if (tab === "analysis") {
    return translate(locale, "screen.subtitle.analysis");
  }
  return null;
}

function readRating(service: PracticeService, ratingKey: string): number {
  return service.getRating(ratingKey).rating;
}


const useStyles = makeStyles((theme) => ({
  ...pickPracticeStyles(theme, ["historyPanel", "historyPanelWide"]),
  accessibilityAnnouncement: {
    height: 1,
    left: -10000,
    opacity: 0.01,
    position: "absolute",
    top: 0,
    width: 1
  },
  predictiveBackStage: {
    backgroundColor: theme.colors.backGesture.stage,
    flex: 1
  },
  safeArea: {
    backgroundColor: theme.colors.surfaceRaised,
    flex: 1
  },
  appRootShell: {
    backgroundColor: theme.colors.surfaceRaised,
    flex: 1,
    flexDirection: "row",
    minWidth: 0
  },
  appContentShell: {
    flex: 1,
    minWidth: 0
  },

  sprintLoadingOverlay: {
    alignItems: "center",
    backgroundColor: theme.colors.veil,
    bottom: 0,
    justifyContent: "center",
    left: 0,
    padding: 24,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 100
  },
  sprintLoadingCard: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.accent.s100,
    borderRadius: 14,
    borderWidth: 1,
    gap: 10,
    maxWidth: 320,
    paddingHorizontal: 28,
    paddingVertical: 24,
    width: "100%"
  },
  sprintLoadingTitle: {
    color: theme.colors.text.ink,
    fontSize: 18,
    fontWeight: "800"
  },
  sprintLoadingDetail: {
    color: theme.colors.text.tertiary,
    fontSize: 13,
    lineHeight: 18,
    textAlign: "center"
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: UI_PADDING,
    paddingTop: 12,
    paddingBottom: 10
  },
  // `styles.content` supplies the page gutter and inter-item gap. Cancel the
  // horizontal gutter for the header, then preserve the old 16-point distance
  // between the header and the first content item.
  headerInTopTabScroll: {
    marginBottom: UI_PADDING - CONTENT_GAP,
    marginHorizontal: -UI_PADDING
  },
  // The scrolling content already starts with the normal page gutter. Remove
  // that first gutter before laying out the Practice title so its initial
  // position remains unchanged while it becomes part of the main scroll view.
  headerInMainScroll: {
    marginBottom: UI_PADDING - CONTENT_GAP,
    marginHorizontal: -UI_PADDING,
    marginTop: -UI_PADDING
  },
  title: {
    color: theme.colors.text.ink,
    fontSize: 22,
    fontWeight: "700"
  },
  content: {
    gap: CONTENT_GAP,
    padding: UI_PADDING,
    paddingBottom: 40
  },
  contentWide: {
    alignSelf: "center",
    maxWidth: 1120,
    width: "100%"
  },
  contentSessionRail: {
    flexGrow: 1,
    justifyContent: "flex-start",
    paddingBottom: UI_PADDING
  },
  // The board lane holds only the board in rail layouts, so centring the row
  // centres the board; equal top and bottom padding keeps it exact.
  contentSessionRailCentered: {
    justifyContent: "center",
    paddingBottom: UI_PADDING
  },
  // Practice Home on the direction A primitives (#609).
  titleLarge: {
    ...theme.typography.largeTitle,
    color: theme.colors.text.primary
  },
  activeAbandonOverlay: {
    elevation: 12,
    position: "absolute",
    shadowColor: theme.colors.shadow,
    shadowOffset: { height: 3, width: 0 },
    shadowOpacity: theme.name === "dark" ? 0.4 : 0.14,
    shadowRadius: 8,
    zIndex: 50
  },
  simulationBadge: {
    backgroundColor: theme.colors.warning.s100,
    borderColor: theme.colors.warning.s500,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    color: theme.colors.warning.s600,
    fontSize: 12,
    fontWeight: "700",
    overflow: "hidden",
    paddingHorizontal: 10,
    paddingVertical: 4
  },
}));
