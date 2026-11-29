import { useEffect, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import {
  evaluateActiveSprintDeadlines,
  sprintSessionGuidePlanFor
} from "../../../../../../packages/core/src/index.ts";
import type {
  CurrentPuzzleState,
  PracticeRunRecord,
  SessionReplayItem,
  SprintMode,
  SprintState,
  TacticalProfileTaskFamily
} from "../../../../../../packages/core/src/index.ts";
import {
  ActiveSprintConflictError,
  FocusedRunUnavailableError,
  type PracticeService
} from "../../../../../../packages/storage/src/practice-service.ts";
import type { SimulatedHistoryScenarioId } from "../../../../../../packages/storage/src/simulation/scenarios.ts";
import type { BoardInputLockMode } from "../../../backend/premove.ts";
import type { MobileBackTab } from "../../../navigation/mobileBackContract.ts";
import {
  getBundledCorePackManifest,
  shouldRandomizePuzzleSelection,
  type MobilePuzzleSource
} from "../../../platform/mobilePractice.ts";
import type { MobilePlatformCapabilities } from "../../../platform/mobilePlatformCapabilities.ts";
import type { TranslateFn } from "../../../i18n/translate.ts";
import { SIMULATED_HISTORY_SCENARIOS } from "../home/TestPuzzleSourceControl.tsx";
import type { ArrowDuelReplyChallengeDesignPreview } from "../../arrowDuelReplyChallengePreview.ts";
import type { BoardMove } from "../shared/boardMove.ts";
import {
  errorMessage,
  formatDuration,
  formatSprintDurationLabel,
  sprintConfigFor,
  type SessionFeedback
} from "../shared/practiceUtils.ts";
import type {
  PendingGuidedStart,
  useSessionGuideController
} from "./useSessionGuideController.tsx";
import {
  incompleteUnclearPromptFor,
  previousAttemptNoticeFor,
  shouldShowTimeoutSnapshot,
  type PreviousAttemptNoticeState,
  type UnclearPromptState
} from "./useSessionBoardEngine.tsx";

type StartingFocusedRun = {
  taskFamily: TacticalProfileTaskFamily;
  onUnavailable: (error: unknown) => void;
};

export const SPRINT_RULES_PREVIEW_UNCLEAR_ATTEMPT_ID = "sprint-rules-preview-final-attempt";

interface UsePracticeSessionControllerInput {
  arrowDuelReplyChallengeDesign?: ArrowDuelReplyChallengeDesignPreview;
  arrowDuelReplySeconds: number;
  arrowDuelTargetCorrect?: number;
  beginFirstUseSessionGuides: ReturnType<typeof useSessionGuideController>["beginFirstUseSessionGuides"];
  cancelDeferredBackTransition: (key: string) => void;
  cancelPendingBoardOperations: () => void;
  captureLiveNowIso: () => string;
  clearFeedbackSnapshot: () => void;
  commitBoardFen: (fen: string | null) => void;
  commitBoardInputLocked: (
    nextLocked: boolean,
    reason: string,
    puzzleId?: string | null,
    mode?: BoardInputLockMode
  ) => number;
  commitState: (nextState: SprintState | null) => void;
  configurePuzzleSource: MobilePlatformCapabilities["storage"]["configurePuzzleSource"];
  currentTimeMs: () => number;
  customDurationSeconds: number;
  customInitialRating: number;
  customPerPuzzleSeconds: number;
  customTargetCorrect?: number;
  deferBackRelevantTransition: (key: string, resumeAfterCancel: () => void) => boolean;
  getCurrentBoardFen: () => string | null;
  injectMateIn2FocusedRun?: NonNullable<MobilePlatformCapabilities["testControls"]>["injectMateIn2FocusedRun"];
  isActive: boolean;
  isBoardSyncInProgress: () => boolean;
  isPuzzleTimeoutInFlight: (puzzleId: string) => boolean;
  markPuzzleTimeoutInFlight: (puzzleId: string) => void;
  clearPuzzleTimeoutInFlight: () => void;
  mode: SprintMode;
  navigateToTab: (nextTab: MobileBackTab) => void;
  nowIso: () => string;
  nowMs: number;
  practiceExitConfirmationVisible: boolean;
  puzzleSelectionId?: string;
  puzzleSelectionSeed?: string;
  puzzleSource: MobilePuzzleSource;
  refreshRunManagement: () => void;
  refreshState: () => void;
  seedTacticalHistory?: NonNullable<MobilePlatformCapabilities["testControls"]>["seedTacticalHistory"];
  selectedSprintThemes: string[];
  service: PracticeService;
  setError: Dispatch<SetStateAction<string | null>>;
  setFeedback: Dispatch<SetStateAction<SessionFeedback>>;
  setFeedbackPuzzleId: Dispatch<SetStateAction<string | null>>;
  setICloudSyncEnabled: Dispatch<SetStateAction<boolean>>;
  setICloudSyncStatus: Dispatch<SetStateAction<string>>;
  setLastBoardMove: Dispatch<SetStateAction<BoardMove | null>>;
  setMode: Dispatch<SetStateAction<SprintMode>>;
  setNowMs: Dispatch<SetStateAction<number>>;
  setPreviousAttemptNotice: Dispatch<SetStateAction<PreviousAttemptNoticeState | null>>;
  setPuzzleSource: Dispatch<SetStateAction<MobilePuzzleSource>>;
  setResumableSprint: Dispatch<SetStateAction<SprintState | null>>;
  setSessionReplayItems: Dispatch<SetStateAction<SessionReplayItem[]>>;
  setUnclearPrompt: Dispatch<SetStateAction<UnclearPromptState | null>>;
  showTimeoutSnapshot: (
    nextState: SprintState,
    puzzle: CurrentPuzzleState,
    boardFen: string,
    elapsedSeconds: number
  ) => void;
  simulationProfile?: NonNullable<MobilePlatformCapabilities["testControls"]>["simulationProfile"];
  sprintGuidanceEnabled: boolean;
  sprintStartDelayMs: number;
  standardTargetCorrect?: number;
  state: SprintState | null;
  stateRef: MutableRefObject<SprintState | null>;
  t: TranslateFn;
  unclearPrompt: UnclearPromptState | null;
}

// Owns live sprint lifecycle: start/delayed-start, unfinished-run conflict
// handling, active tick & deadline expiry, pause/resume/abandon/reset, unclear
// prompt toggling, and test puzzle-source/history-seeding helpers.
export function usePracticeSessionController({
  arrowDuelReplyChallengeDesign,
  arrowDuelReplySeconds,
  arrowDuelTargetCorrect,
  beginFirstUseSessionGuides,
  cancelDeferredBackTransition,
  cancelPendingBoardOperations,
  captureLiveNowIso,
  clearFeedbackSnapshot,
  clearPuzzleTimeoutInFlight,
  commitBoardFen,
  commitBoardInputLocked,
  commitState,
  configurePuzzleSource,
  currentTimeMs,
  customDurationSeconds,
  customInitialRating,
  customPerPuzzleSeconds,
  customTargetCorrect,
  deferBackRelevantTransition,
  getCurrentBoardFen,
  injectMateIn2FocusedRun,
  isActive,
  isBoardSyncInProgress,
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
  refreshRunManagement,
  refreshState,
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
}: UsePracticeSessionControllerInput) {
  const sprintStartTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startingModeRef = useRef<SprintMode | null>(null);
  const startingPracticeRunIdRef = useRef<string | null>(null);
  const startingFocusedRunRef = useRef<StartingFocusedRun | null>(null);
  const [startingMode, setStartingMode] = useState<SprintMode | null>(null);
  // A Run the user asked to start while another Run is waiting to resume.
  const [startConflict, setStartConflict] = useState<{
    sprint: SprintState;
    start: () => void;
  } | null>(null);
  const [seededHistoryStatus, setSeededHistoryStatus] = useState<string | null>(null);
  const seedingHistoryRef = useRef(false);
  useEffect(() => {
    if (!isActive) {
      return;
    }

    const timer = setInterval(() => {
      setNowMs(currentTimeMs());
    }, 500);

    return () => {
      clearInterval(timer);
    };
  }, [currentTimeMs, isActive, setNowMs]);

  useEffect(() => {
    if (!state) {
      return;
    }

    const {
      puzzleDeadlineReached,
      replyDeadlineReached,
      sprintDeadlineReached,
      anyReached
    } = evaluateActiveSprintDeadlines(state, nowMs);
    if (!anyReached) {
      return;
    }

    const settleExpiredTime = () => {
      const submittedPuzzle = state.currentPuzzle;
      const submittedPuzzleId = submittedPuzzle?.puzzle.id ?? null;
      const submittedFen = submittedPuzzle?.currentFen ?? getCurrentBoardFen() ?? null;
      if (
        (puzzleDeadlineReached || replyDeadlineReached) &&
        !sprintDeadlineReached &&
        submittedPuzzleId &&
        isPuzzleTimeoutInFlight(submittedPuzzleId)
      ) {
        return;
      }
      if ((puzzleDeadlineReached || replyDeadlineReached) && !sprintDeadlineReached && submittedPuzzleId) {
        markPuzzleTimeoutInFlight(submittedPuzzleId);
        commitBoardInputLocked(
          true,
          replyDeadlineReached ? "arrow-duel-reply-timeout" : "puzzle-timeout",
          submittedPuzzleId
        );
      }
      try {
        const advanced = service.advanceSprintTime(new Date(nowMs).toISOString());
        commitState(advanced.state);
        setFeedback(null);
        setFeedbackPuzzleId(null);
        setUnclearPrompt(incompleteUnclearPromptFor(advanced.attempt));
        setPreviousAttemptNotice(
          submittedPuzzle?.kind === "arrow_duel" &&
          state.config.opponentReply?.enabled
            ? null
            : previousAttemptNoticeFor(
                advanced.attempt,
                advanced.state.status
              )
        );
        // A terminal timeout has no next active puzzle, but it still owns the
        // same stable feedback snapshot before Sprint Result replaces the board.
        if (
          advanced.attempt?.timingStatus === "timed_out" &&
          submittedPuzzle &&
          submittedFen &&
          shouldShowTimeoutSnapshot(advanced.state, submittedPuzzleId)
        ) {
          showTimeoutSnapshot(
            advanced.state,
            submittedPuzzle,
            submittedFen,
            Math.floor((advanced.attempt.elapsedMs ?? 0) / 1000)
          );
        } else {
          clearPuzzleTimeoutInFlight();
          clearFeedbackSnapshot();
          commitBoardInputLocked(
            false,
            sprintDeadlineReached
              ? "sprint-expired"
              : replyDeadlineReached
                ? "arrow-duel-reply-timeout-complete"
                : "puzzle-timeout-complete",
            advanced.state.currentPuzzle?.puzzle.id ?? null
          );
          commitBoardFen(advanced.state.currentPuzzle?.currentFen ?? null);
        }
        if (advanced.state.status !== "active") {
          refreshState();
        }
      } catch (caught) {
        clearPuzzleTimeoutInFlight();
        commitBoardInputLocked(false, "time-advance-error", submittedPuzzleId);
        setError(errorMessage(caught));
      }
    };
    if (practiceExitConfirmationVisible) {
      return;
    }
    if (deferBackRelevantTransition("active-sprint-expiry", settleExpiredTime)) {
      return;
    }
    settleExpiredTime();
    // refreshState is deliberately omitted because its identity changes on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nowMs, practiceExitConfirmationVisible, service, state]);
  function startPracticeRun(runId: string): void {
    let run: PracticeRunRecord;
    try {
      run = service.getActivePracticeRun(runId);
    } catch {
      setError(t("practiceHome.runNotAvailableError"));
      refreshRunManagement();
      return;
    }
    startSprint(run.mode, run.kind === "custom", run.id);
  }
  function startSprint(
    nextMode: SprintMode = mode,
    useCustomTiming = nextMode === "custom",
    practiceRunId?: string
  ): void {
    if (startingModeRef.current !== null) {
      return;
    }
    if (holdStartForUnfinishedRun(() => startSprint(nextMode, useCustomTiming, practiceRunId))) {
      return;
    }
    if (beginFirstUseSessionGuides(nextMode, useCustomTiming, practiceRunId)) {
      return;
    }
    if (nextMode === "arrow_duel") {
      startingModeRef.current = nextMode;
      startingPracticeRunIdRef.current = practiceRunId ?? null;
      setStartingMode(nextMode);
      sprintStartTimerRef.current = setTimeout(() => {
        finishDelayedSprintStart(nextMode, useCustomTiming, practiceRunId);
      }, sprintStartDelayMs);
      return;
    }
    performStartSprint(nextMode, useCustomTiming, practiceRunId);
  }

  function requestFocusedRunStart(
    taskFamily: TacticalProfileTaskFamily,
    onUnavailable: (error: unknown) => void
  ): void {
    if (startingModeRef.current !== null) {
      return;
    }
    if (holdStartForUnfinishedRun(() => requestFocusedRunStart(taskFamily, onUnavailable))) {
      return;
    }
    const nextMode = taskFamily === "arrow_duel" ? "arrow_duel" : "standard";
    const pendingStart: PendingGuidedStart = {
      kind: "focused",
      taskFamily,
      onUnavailable
    };
    const hasFirstUseGuide = sprintGuidanceEnabled
      && sprintSessionGuidePlanFor(
        service.getSettings().sprintGuides,
        nextMode,
        { focusedRun: true, opponentReply: true }
      ).steps.length > 0;
    if (hasFirstUseGuide) {
      const prepared = service.prepareFocusedRun(taskFamily, captureLiveNowIso());
      if (prepared.status !== "ready") {
        onUnavailable(new FocusedRunUnavailableError(prepared.reason));
        return;
      }
      if (beginFirstUseSessionGuides(
        nextMode,
        false,
        undefined,
        pendingStart,
        {
          // A new Focused Run is untimed; its header clock counts up from zero.
          durationLabel: prepared.prepared.config.runClock === "untimed"
            ? formatDuration(0)
            : formatSprintDurationLabel(prepared.prepared.config.durationSeconds),
          focusedRun: true,
          maxAttempts: prepared.prepared.config.maxAttempts,
          maxMistakes: prepared.prepared.config.maxMistakes,
          targetCorrect: prepared.prepared.config.targetCorrect,
          ...(nextMode === "arrow_duel"
            && prepared.prepared.config.opponentReply?.enabled === true
            ? {
                arrowDuelReplyChallenge: true,
                arrowDuelReplyOnboarding: "choice_then_reply" as const,
                opponentReplySettingsHint: true
              }
            : {})
        }
      )) {
        return;
      }
    }
    if (nextMode === "arrow_duel") {
      startingModeRef.current = nextMode;
      startingPracticeRunIdRef.current = null;
      startingFocusedRunRef.current = { taskFamily, onUnavailable };
      setStartingMode(nextMode);
      sprintStartTimerRef.current = setTimeout(() => {
        finishDelayedFocusedRunStart(taskFamily, onUnavailable);
      }, sprintStartDelayMs);
      return;
    }
    performStartFocusedRun(taskFamily, onUnavailable);
  }

  // Starting beside an unfinished Run cannot succeed. Ask what to do with it
  // instead of letting the service invariant reach the user.
  function holdStartForUnfinishedRun(start: () => void): boolean {
    const open = service.getActiveSprint();
    if (
      !open
      || (open.status !== "active" && open.status !== "paused")
      || stateRef.current?.id === open.id
    ) {
      return false;
    }
    setError(null);
    setStartConflict({ sprint: open, start });
    return true;
  }

  function resumeUnfinishedRun(): void {
    if (!startConflict) {
      return;
    }
    const { sprint } = startConflict;
    setStartConflict(null);
    resumeSprint(sprint);
  }

  function discardUnfinishedRunAndStart(): void {
    if (!startConflict) {
      return;
    }
    const { start } = startConflict;
    setStartConflict(null);
    try {
      service.abandonSprint(captureLiveNowIso());
    } catch {
      // The Run could not be discarded; keep it resumable instead of starting.
      refreshState();
      return;
    }
    refreshState();
    start();
  }

  function finishDelayedFocusedRunStart(
    taskFamily: TacticalProfileTaskFamily,
    onUnavailable: (error: unknown) => void
  ): void {
    sprintStartTimerRef.current = null;
    const expectedMode = taskFamily === "arrow_duel" ? "arrow_duel" : "standard";
    const startingFocus = startingFocusedRunRef.current;
    if (
      startingModeRef.current !== expectedMode ||
      startingFocus?.taskFamily !== taskFamily ||
      startingFocus.onUnavailable !== onUnavailable
    ) {
      return;
    }
    if (deferBackRelevantTransition("delayed-sprint-start", () => {
      const resumedFocus = startingFocusedRunRef.current;
      if (
        startingModeRef.current === expectedMode &&
        resumedFocus?.taskFamily === taskFamily &&
        resumedFocus.onUnavailable === onUnavailable
      ) {
        performStartFocusedRun(taskFamily, onUnavailable);
      }
    })) {
      return;
    }
    performStartFocusedRun(taskFamily, onUnavailable);
  }

  function finishDelayedSprintStart(
    nextMode: SprintMode,
    useCustomTiming: boolean,
    practiceRunId?: string
  ): void {
    sprintStartTimerRef.current = null;
    if (
      startingModeRef.current !== nextMode
      || startingPracticeRunIdRef.current !== (practiceRunId ?? null)
    ) {
      return;
    }
    if (deferBackRelevantTransition("delayed-sprint-start", () => {
      if (
        startingModeRef.current === nextMode
        && startingPracticeRunIdRef.current === (practiceRunId ?? null)
      ) {
        performStartSprint(nextMode, useCustomTiming, practiceRunId);
      }
    })) {
      return;
    }
    performStartSprint(nextMode, useCustomTiming, practiceRunId);
  }

  function performStartFocusedRun(
    taskFamily: TacticalProfileTaskFamily,
    onUnavailable: (error: unknown) => void
  ): void {
    setError(null);
    try {
      adoptStartedSprint(service.startFocusedRun(
        taskFamily,
        captureLiveNowIso()
      ));
    } catch (caught) {
      if (caught instanceof ActiveSprintConflictError) {
        refreshState();
        holdStartForUnfinishedRun(() => requestFocusedRunStart(taskFamily, onUnavailable));
      } else {
        onUnavailable(caught);
      }
    } finally {
      startingModeRef.current = null;
      startingPracticeRunIdRef.current = null;
      startingFocusedRunRef.current = null;
      setStartingMode(null);
    }
  }
  function cancelStartingSprint(): void {
    if (sprintStartTimerRef.current) {
      clearTimeout(sprintStartTimerRef.current);
      sprintStartTimerRef.current = null;
    }
    cancelDeferredBackTransition("delayed-sprint-start");
    startingModeRef.current = null;
    startingPracticeRunIdRef.current = null;
    startingFocusedRunRef.current = null;
    setStartingMode(null);
  }

  function performStartSprint(
    nextMode: SprintMode,
    useCustomTiming: boolean,
    practiceRunId?: string
  ): void {
    setError(null);
    try {
      const customThemeValues = useCustomTiming ? selectedSprintThemes : [];
      const config = practiceRunId === undefined
        ? sprintConfigFor(nextMode, customDurationSeconds, customPerPuzzleSeconds, useCustomTiming, customThemeValues)
        : null;
      if (useCustomTiming && config) {
        const rating = service.getRating(config.ratingKey);
        if (rating.games === 0 && rating.rating !== customInitialRating) {
          service.setRating(config.ratingKey, customInitialRating);
        }
      }
      if (configurePuzzleSource) {
        configurePuzzleSource(puzzleSource, config?.mode ?? nextMode);
      }
      if (puzzleSelectionId) {
        service.setPuzzleSelectionScopeIds([puzzleSelectionId]);
      }
      const randomSelection = configurePuzzleSource && shouldRandomizePuzzleSelection(puzzleSource)
        ? { puzzleSelectionSeed: puzzleSelectionSeed ?? `${Date.now()}-${Math.random()}` }
        : {};
      const runTargetCorrect = useCustomTiming
        ? customTargetCorrect
        : nextMode === "standard"
          ? standardTargetCorrect
          : arrowDuelTargetCorrect;
      const started = service.startSprint(
        practiceRunId !== undefined
          ? {
              mode: nextMode,
              practiceRunId,
              ...(runTargetCorrect === undefined ? {} : { targetCorrect: runTargetCorrect }),
              ...randomSelection
            }
          : {
              mode: nextMode,
              durationSeconds: config!.durationSeconds,
              perPuzzleSeconds: config!.perPuzzleSeconds,
              ...(customThemeValues.length > 0
                ? { themes: customThemeValues, persistCustomConfig: true }
                : useCustomTiming ? { persistCustomConfig: true } : {}),
              ...(nextMode === "standard" && standardTargetCorrect !== undefined
                ? { targetCorrect: standardTargetCorrect }
                : {}),
              ...(nextMode === "arrow_duel" && arrowDuelTargetCorrect !== undefined
                ? { targetCorrect: arrowDuelTargetCorrect }
                : {}),
              ...(nextMode === "arrow_duel" && arrowDuelReplyChallengeDesign
                ? {
                    opponentReply: {
                      enabled: false,
                      seconds: arrowDuelReplySeconds
                    }
                  }
                : {}),
              ...(useCustomTiming && customTargetCorrect !== undefined
                ? { targetCorrect: customTargetCorrect }
                : {}),
              ...randomSelection
            },
        captureLiveNowIso()
      );
      adoptStartedSprint(started);
    } catch (caught) {
      if (caught instanceof ActiveSprintConflictError) {
        refreshState();
        holdStartForUnfinishedRun(() => startSprint(nextMode, useCustomTiming, practiceRunId));
      } else {
        setError(errorMessage(caught));
      }
    } finally {
      startingModeRef.current = null;
      startingPracticeRunIdRef.current = null;
      startingFocusedRunRef.current = null;
      setStartingMode(null);
    }
  }

  function adoptStartedSprint(started: SprintState): void {
    setMode(started.config.mode);
    setSessionReplayItems([]);
    commitState(started);
    setResumableSprint(null);
    commitBoardFen(started.currentPuzzle?.currentFen ?? null);
    setLastBoardMove(null);
    setFeedback(null);
    setFeedbackPuzzleId(null);
    setUnclearPrompt(null);
    setPreviousAttemptNotice(null);
    cancelPendingBoardOperations();
    commitBoardInputLocked(false, "start", started.currentPuzzle?.puzzle.id ?? null);
    clearFeedbackSnapshot();
    navigateToTab("practice");
    // Starting a run changes the managed-run presentation but not History or
    // Review aggregates. Avoid pulling every persisted attempt/session back
    // into the UI at this latency-sensitive boundary.
    refreshRunManagement();
  }

  function injectTestMateIn2FocusedRun(): void {
    if (!injectMateIn2FocusedRun) {
      return;
    }
    setError(null);
    try {
      adoptStartedSprint(injectMateIn2FocusedRun(captureLiveNowIso()));
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function seedTestTacticalHistory(scenario: SimulatedHistoryScenarioId): void {
    if (!seedTacticalHistory || isActive || seedingHistoryRef.current) {
      return;
    }
    if (simulationProfile?.active) {
      // Simulation data is disposable: a scenario replaces it without asking.
      // The platform reopens on a fresh simulation database, then seeds it.
      runSimulationProfileAction(() => simulationProfile.replaceWithSeed(scenario));
      return;
    }
    runTestTacticalHistorySeed(scenario);
  }

  function runSimulationProfileAction(action: () => void): void {
    setError(null);
    try {
      action();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  useEffect(() => {
    const pendingSeed = simulationProfile?.takePendingSeed();
    if (pendingSeed !== undefined) {
      runTestTacticalHistorySeed(pendingSeed);
    }
    // Once per mount: the request is consumed from device storage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function runTestTacticalHistorySeed(scenario: SimulatedHistoryScenarioId): void {
    if (!seedTacticalHistory || seedingHistoryRef.current) {
      return;
    }
    seedingHistoryRef.current = true;
    setError(null);
    const label = SIMULATED_HISTORY_SCENARIOS.find((option) => option.scenario === scenario)?.label
      ?? scenario;
    void seedTacticalHistory(scenario, captureLiveNowIso(), (completedRuns, totalRuns) => {
      setSeededHistoryStatus(`Seeding ${label}… ${completedRuns} / ${totalRuns} Runs`);
    })
      .then((seeded) => {
        setICloudSyncEnabled(false);
        setICloudSyncStatus("Off");
        refreshState();
        setSeededHistoryStatus(
          `Seeded ${seeded.runs} Runs in ${(seeded.durationMs / 1_000).toFixed(1)} s · Profile ${seeded.phase}`
        );
      })
      .catch((caught: unknown) => {
        refreshState();
        setSeededHistoryStatus(null);
        setError(errorMessage(caught));
      })
      .finally(() => {
        seedingHistoryRef.current = false;
      });
  }

  function changePuzzleSource(nextSource: MobilePuzzleSource): void {
    if (isActive || !configurePuzzleSource) {
      return;
    }
    if (nextSource === puzzleSource) {
      return;
    }
    configurePuzzleSource(nextSource);
    refreshState();
    setPuzzleSource(nextSource);
    setError(null);
  }

  function abandonSprint(): void {
    if (!state || (state.status !== "active" && state.status !== "paused")) {
      return;
    }
    try {
      const abandoned = service.abandonSprint(nowIso());
      commitState(abandoned.state);
      setUnclearPrompt(incompleteUnclearPromptFor(abandoned.attempt));
      setResumableSprint(null);
      setFeedback(null);
      setFeedbackPuzzleId(null);
      cancelPendingBoardOperations();
      clearFeedbackSnapshot();
      commitBoardInputLocked(false, "abandon", null);
      commitBoardFen(null);
      setLastBoardMove(null);
      refreshState();
    } catch {
      // no-op; abandon is safe fallback
    }
  }

  function pauseActiveSprint(reason: string): void {
    const activeState = stateRef.current;
    if (activeState?.status !== "active") {
      return;
    }
    try {
      const paused = service.pauseSprint(captureLiveNowIso());
      commitState(paused.state);
      setUnclearPrompt(incompleteUnclearPromptFor(paused.attempt));
      commitBoardInputLocked(
        true,
        `pause-${reason}`,
        paused.state.currentPuzzle?.puzzle.id ?? null
      );
      clearFeedbackSnapshot();
      setFeedback(null);
      setFeedbackPuzzleId(null);
      refreshState();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }


  function resetToIdle(): void {
    commitState(null);
    setResumableSprint(null);
    setSessionReplayItems([]);
    setFeedback(null);
    setFeedbackPuzzleId(null);
    setUnclearPrompt(null);
    setPreviousAttemptNotice(null);
    clearFeedbackSnapshot();
    setError(null);
    cancelPendingBoardOperations();
    commitBoardInputLocked(false, "reset", null);
    commitBoardFen(null);
    setLastBoardMove(null);
    refreshState();
  }

  function resumeSprint(nextSprint: SprintState): void {
    setError(null);
    try {
      let resumed = nextSprint.status === "paused" && service.getActiveSprint()?.id === nextSprint.id
        ? service.resumeSprint(captureLiveNowIso())
        : nextSprint;
      const arrowDuelReplyHandoffStillAnimating =
        resumed.status === "active" &&
        resumed.currentPuzzle?.kind === "arrow_duel" &&
        resumed.currentPuzzle.phase === "reply_handoff" &&
        isBoardSyncInProgress();
      if (
        resumed.status === "active" &&
        resumed.currentPuzzle?.kind === "arrow_duel" &&
        resumed.currentPuzzle.phase === "reply_handoff" &&
        !arrowDuelReplyHandoffStillAnimating
      ) {
        resumed = service.beginArrowDuelReply(captureLiveNowIso());
      }
      setMode(resumed.config.mode);
      setSessionReplayItems([]);
      commitState(resumed);
      setResumableSprint(null);
      commitBoardFen(resumed.currentPuzzle?.currentFen ?? null);
      setLastBoardMove(null);
      setFeedback(null);
      setFeedbackPuzzleId(null);
      setPreviousAttemptNotice(null);
      clearFeedbackSnapshot();
      commitBoardInputLocked(
        arrowDuelReplyHandoffStillAnimating,
        arrowDuelReplyHandoffStillAnimating
          ? "resume-awaiting-arrow-duel-reply-handoff"
          : "resume",
        resumed.currentPuzzle?.puzzle.id ?? null
      );
      navigateToTab("practice");
      refreshState();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }


  function toggleUnclearPrompt(): void {
    if (!unclearPrompt) {
      return;
    }
    if (unclearPrompt.attemptId === SPRINT_RULES_PREVIEW_UNCLEAR_ATTEMPT_ID) {
      setUnclearPrompt((current) => current
        ? { ...current, marked: !current.marked }
        : current);
      return;
    }
    try {
      const updated = service.setAttemptUnclear(
        unclearPrompt.attemptId,
        !unclearPrompt.marked,
        new Date(currentTimeMs()).toISOString()
      );
      setUnclearPrompt((current) => current?.attemptId === updated.id
        ? { ...current, marked: Boolean(updated.unclear) }
        : current);
      refreshState();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  useEffect(() => {
    return () => {
      if (sprintStartTimerRef.current) {
        clearTimeout(sprintStartTimerRef.current);
        sprintStartTimerRef.current = null;
      }
      startingModeRef.current = null;
      startingPracticeRunIdRef.current = null;
      startingFocusedRunRef.current = null;
    };
  }, []);

  return {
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
  };
}

export function bundledCoreCustomEligiblePuzzleCount(theme: string | undefined): number {
  const manifest = getBundledCorePackManifest();
  if (!theme) {
    return manifest.puzzleCount;
  }
  return manifest.themeCounts?.[theme] ?? 0;
}
