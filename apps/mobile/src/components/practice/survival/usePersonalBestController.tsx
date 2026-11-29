import {
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type MutableRefObject,
  type RefObject,
  type SetStateAction
} from "react";
import type { ScrollView } from "react-native";
import {
  pauseSprint as pauseSprintState,
  resumeSprint as resumeSprintState,
  type SprintMode,
  type SprintState,
  type SupportedLocale
} from "../../../../../../packages/core/src/index.ts";
import type { PracticeService } from "../../../../../../packages/storage/src/practice-service.ts";
import type { BoardInputLockMode } from "../../../backend/premove.ts";
import type {
  PersonalBestChallengeDesignPreview,
  PersonalBestChallengeSelection,
  PersonalBestPausedRunPresentation
} from "../../PersonalBestChallengeDesign.tsx";
import {
  buildSurvivalChallengePresentation,
  survivalSelectionLevel
} from "../../survivalChallengePresentation.tsx";
import { errorMessage, type SessionFeedback } from "../shared/practiceUtils.ts";

export type PersonalBestGuideIntent = "first-entry" | "learn-hub";

export interface UsePersonalBestControllerInput {
  aggregateRevision: number;
  arrowDuelOpponentReplyGlobalEnabled: boolean;
  cancelPendingBoardOperations: () => void;
  captureLiveNowIso: () => string;
  clearFeedbackSnapshot: () => void;
  commitBoardFen: (nextFen: string | null) => void;
  commitBoardInputLocked: (
    nextLocked: boolean,
    reason: string,
    puzzleId?: string | null,
    mode?: BoardInputLockMode
  ) => number;
  commitResumeBoardLock: (
    resumed: SprintState,
    awaitingHandoff: boolean,
    unlockedReason: string
  ) => number;
  commitState: (nextState: SprintState | null) => void;
  locale: SupportedLocale;
  nowMs: number;
  pauseActiveSprint: (reason: string) => void;
  personalBestChallengeDesignPreview?: PersonalBestChallengeDesignPreview;
  practiceMainScrollMetricsRef: MutableRefObject<{ offsetY: number }>;
  practiceMainScrollRef: RefObject<ScrollView | null>;
  refreshState: () => void;
  resetToIdle: () => void;
  resolveResumedArrowDuelReplyState: (
    resumed: SprintState,
    options: { allowInFlightHandoff: boolean; serviceBacked: boolean }
  ) => { awaitingHandoff: boolean; state: SprintState };
  service: PracticeService;
  setError: Dispatch<SetStateAction<string | null>>;
  setFeedback: Dispatch<SetStateAction<SessionFeedback>>;
  setFeedbackPuzzleId: Dispatch<SetStateAction<string | null>>;
  setMode: Dispatch<SetStateAction<SprintMode>>;
  setPracticeExitConfirmationVisible: Dispatch<SetStateAction<boolean>>;
  state: SprintState | null;
  stateRef: MutableRefObject<SprintState | null>;
}

// Owns Personal Best (Survival) hub, records, first-entry/learn guide state,
// presentation derivation, and survival pause/resume/start/leave actions.
export function usePersonalBestController({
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
  pauseActiveSprint,
  personalBestChallengeDesignPreview,
  practiceMainScrollMetricsRef,
  practiceMainScrollRef,
  refreshState,
  resetToIdle,
  resolveResumedArrowDuelReplyState,
  service,
  setError,
  setFeedback,
  setFeedbackPuzzleId,
  setMode,
  setPracticeExitConfirmationVisible,
  state,
  stateRef
}: UsePersonalBestControllerInput) {
  const [personalBestGuideIntent, setPersonalBestGuideIntent] = useState<PersonalBestGuideIntent | null>(null);
  const [personalBestFirstEntryGuideAcknowledged, setPersonalBestFirstEntryGuideAcknowledged] =
    useState(false);
  const [personalBestGuideOpponentReplyEnabled, setPersonalBestGuideOpponentReplyEnabled] =
    useState<boolean | null>(null);
  const personalBestGuideVisible = personalBestGuideIntent !== null;
  const [personalBestHubVisible, setPersonalBestHubVisible] = useState(
    () => personalBestChallengeDesignPreview?.hubInitiallyVisible === true
      || personalBestChallengeDesignPreview?.sourcePickerInitiallyVisible === true
      || personalBestChallengeDesignPreview?.recordsInitiallyVisible === true
  );
  const [personalBestRecordsVisible, setPersonalBestRecordsVisible] = useState(
    () => personalBestChallengeDesignPreview?.recordsInitiallyVisible === true
  );
  const [personalBestSourcePickerVisible, setPersonalBestSourcePickerVisible] = useState(
    () => personalBestChallengeDesignPreview?.sourcePickerInitiallyVisible === true
  );
  useEffect(() => {
    if (!personalBestGuideVisible && !personalBestHubVisible && !personalBestRecordsVisible) {
      return;
    }
    practiceMainScrollMetricsRef.current.offsetY = 0;
    practiceMainScrollRef.current?.scrollTo({ animated: false, y: 0 });
  }, [
    personalBestGuideVisible,
    personalBestHubVisible,
    personalBestRecordsVisible,
    practiceMainScrollMetricsRef,
    practiceMainScrollRef
  ]);
  const [personalBestSelectedSetup, setPersonalBestSelectedSetup] = useState<PersonalBestChallengeSelection | null>(null);
  const survivalPresentationNowMs = Math.floor(nowMs / 60_000) * 60_000;
  const livePersonalBestPresentation = useMemo<PersonalBestChallengeDesignPreview>(() => {
    void aggregateRevision;
    return buildSurvivalChallengePresentation({
      currentState: state,
      locale,
      nowMs: survivalPresentationNowMs,
      service
    });
  }, [aggregateRevision, locale, service, state, survivalPresentationNowMs]);
  const basePersonalBestPresentation = personalBestChallengeDesignPreview
    ?? livePersonalBestPresentation;
  const personalBestPresentation = useMemo<PersonalBestChallengeDesignPreview | undefined>(() => {
    if (!personalBestSelectedSetup) {
      return {
        ...basePersonalBestPresentation,
        opponentReplyEnabled: arrowDuelOpponentReplyGlobalEnabled
      };
    }
    return {
      ...basePersonalBestPresentation,
      band: {
        currentRating: personalBestSelectedSetup.sourceRating,
        minRating: personalBestSelectedSetup.band.minRating,
        maxRating: personalBestSelectedSetup.band.maxRating
      },
      bestScore: personalBestSelectedSetup.bestScore,
      challengeType: personalBestSelectedSetup.challengeType,
      opponentReplyEnabled: arrowDuelOpponentReplyGlobalEnabled,
      selectedReferenceRunIds: {
        ...basePersonalBestPresentation.selectedReferenceRunIds,
        [personalBestSelectedSetup.challengeType]: personalBestSelectedSetup.sourceId
      },
      startState: basePersonalBestPresentation.startStates?.[personalBestSelectedSetup.challengeType]
        ?? basePersonalBestPresentation.startState
    };
  }, [
    arrowDuelOpponentReplyGlobalEnabled,
    basePersonalBestPresentation,
    personalBestSelectedSetup
  ]);
  const personalBestGuidePresentation = useMemo<PersonalBestChallengeDesignPreview | undefined>(
    () => personalBestPresentation && personalBestGuideOpponentReplyEnabled !== null
      ? {
          ...personalBestPresentation,
          opponentReplyEnabled: personalBestGuideOpponentReplyEnabled
        }
      : personalBestPresentation,
    [personalBestGuideOpponentReplyEnabled, personalBestPresentation]
  );
  function pausePersonalBestChallenge(): void {
    const activeState = stateRef.current;
    if (activeState?.status === "active") {
      if (activeState.config.survival && !personalBestChallengeDesignPreview) {
        pauseActiveSprint("survival");
        return;
      }
      try {
        const paused = pauseSprintState(activeState, captureLiveNowIso()).state;
        commitState(paused);
        commitBoardInputLocked(
          true,
          "pause-survival",
          paused.currentPuzzle?.puzzle.id ?? null
        );
        clearFeedbackSnapshot();
        setFeedback(null);
        setFeedbackPuzzleId(null);
        refreshState();
      } catch (caught) {
        setError(errorMessage(caught));
        return;
      }
    }
  }

  function closePersonalBestGuide(): void {
    const returnsToHub = personalBestGuideIntent === "learn-hub";
    setPersonalBestGuideIntent(null);
    setPersonalBestGuideOpponentReplyEnabled(null);
    if (returnsToHub) {
      setPersonalBestHubVisible(true);
    }
  }

  function acknowledgePersonalBestGuide(): void {
    const opensHub = personalBestGuideIntent === "first-entry";
    try {
      if (!personalBestChallengeDesignPreview) {
        service.markSurvivalGuideSeen();
      } else if (opensHub) {
        setPersonalBestFirstEntryGuideAcknowledged(true);
      }
      closePersonalBestGuide();
      if (opensHub) {
        setPersonalBestHubVisible(true);
      }
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function resumePersonalBestChallenge(nextSprint: SprintState): void {
    if (nextSprint.status !== "paused") {
      setPracticeExitConfirmationVisible(false);
      return;
    }
    try {
      const serviceBacked = Boolean(
        nextSprint.config.survival && !personalBestChallengeDesignPreview
      );
      const rawResumed = serviceBacked
        ? service.resumeSprint(captureLiveNowIso())
        : resumeSprintState(nextSprint, captureLiveNowIso());
      const { awaitingHandoff, state: resumed } = resolveResumedArrowDuelReplyState(rawResumed, {
        allowInFlightHandoff: true,
        serviceBacked
      });
      commitState(resumed);
      commitBoardFen(resumed.currentPuzzle?.currentFen ?? null);
      commitResumeBoardLock(resumed, awaitingHandoff, "resume-survival");
      setPracticeExitConfirmationVisible(false);
      refreshState();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function leavePersonalBestPaused(): void {
    try {
      if (stateRef.current?.config.survival && !personalBestChallengeDesignPreview) {
        service.leavePausedSurvival();
      }
      setPracticeExitConfirmationVisible(false);
      resetToIdle();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function selectPersonalBestPausedRun(run: PersonalBestPausedRunPresentation): void {
    const sourceId = personalBestPresentation?.selectedReferenceRunIds?.[run.challengeType];
    const source = personalBestPresentation?.referenceRuns?.find((candidate) => (
      candidate.challengeType === run.challengeType && candidate.id === sourceId
    ));
    setPersonalBestSelectedSetup({
      band: { minRating: run.minRating, maxRating: run.maxRating },
      bestScore: Math.max(run.score, personalBestPresentation?.levelRecords?.find((record) => (
        record.challengeType === run.challengeType
        && record.minRating === run.minRating
        && record.maxRating === run.maxRating
      ))?.score ?? -1),
      challengeType: run.challengeType,
      sourceId: source?.id ?? sourceId ?? "standard",
      sourceRating: source?.rating ?? run.minRating
    });
  }

  function continuePersonalBestRun(run: PersonalBestPausedRunPresentation): void {
    try {
      const rawNextState = run.resumeState
        ?? service.resumeSurvival(run.id, captureLiveNowIso());
      selectPersonalBestPausedRun(run);
      setPersonalBestSourcePickerVisible(false);
      setPersonalBestHubVisible(false);
      cancelPendingBoardOperations();
      const { state: nextState } = resolveResumedArrowDuelReplyState(rawNextState, {
        allowInFlightHandoff: false,
        serviceBacked: !run.resumeState
      });
      setMode(nextState.config.mode);
      commitState(nextState);
      commitBoardFen(nextState.currentPuzzle?.currentFen ?? null);
      commitBoardInputLocked(false, "resume-survival-run", nextState.currentPuzzle?.puzzle.id ?? null);
      setFeedback(null);
      setFeedbackPuzzleId(null);
      clearFeedbackSnapshot();
      refreshState();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function startPersonalBestChallenge(
    selection?: PersonalBestChallengeSelection | null
  ): void {
    if (!personalBestPresentation) {
      return;
    }
    const challengeType = personalBestPresentation.challengeType ?? "puzzle";
    const selectedSourceId = personalBestPresentation.selectedReferenceRunIds?.[challengeType]
      ?? (challengeType === "arrow_duel" ? "arrow-duel" : "standard");
    const selectedSource = personalBestPresentation.referenceRuns?.find((source) => (
      source.challengeType === challengeType && source.id === selectedSourceId
    ));
    const effectiveSelection = selection ?? personalBestSelectedSetup ?? {
      band: {
        minRating: personalBestPresentation.band.minRating,
        maxRating: personalBestPresentation.band.maxRating
      },
      bestScore: personalBestPresentation.bestScore,
      challengeType,
      sourceId: selectedSourceId,
      sourceRating: selectedSource?.rating ?? personalBestPresentation.band.currentRating
    };
    try {
      if (!personalBestChallengeDesignPreview) {
        service.markSurvivalGuideSeen();
      }
      const rawStartState = personalBestChallengeDesignPreview
        ? basePersonalBestPresentation.startStates?.[effectiveSelection.challengeType]
          ?? basePersonalBestPresentation.startState
        : service.startSurvival({
            challengeType: effectiveSelection.challengeType,
            level: survivalSelectionLevel(effectiveSelection),
            ratingSourceRunId: effectiveSelection.sourceId
          }, captureLiveNowIso());
      if (!rawStartState) {
        return;
      }
      setPersonalBestSelectedSetup(effectiveSelection);
      setPersonalBestGuideIntent(null);
      setPersonalBestGuideOpponentReplyEnabled(null);
      setPersonalBestHubVisible(false);
      cancelPendingBoardOperations();
      const { state: startState } = resolveResumedArrowDuelReplyState(rawStartState, {
        allowInFlightHandoff: false,
        serviceBacked: !personalBestChallengeDesignPreview
      });
      setMode(startState.config.mode);
      commitState(startState);
      commitBoardFen(startState.currentPuzzle?.currentFen ?? null);
      commitBoardInputLocked(false, "start-survival", startState.currentPuzzle?.puzzle.id ?? null);
      setFeedback(null);
      setFeedbackPuzzleId(null);
      clearFeedbackSnapshot();
      refreshState();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function closePersonalBestHub(): void {
    setPersonalBestSourcePickerVisible(false);
    setPersonalBestHubVisible(false);
  }

  function continuePersonalBestRunById(runId: string): void {
    const pausedRun = personalBestPresentation?.pausedRuns?.find((run) => run.id === runId);
    if (!pausedRun) {
      return;
    }
    continuePersonalBestRun(pausedRun);
  }

  function openPersonalBestGuideFromHub(selection: PersonalBestChallengeSelection): void {
    const { opponentReplyEnabled, ...selectedSetup } = selection;
    setPersonalBestSelectedSetup(selectedSetup);
    setPersonalBestGuideOpponentReplyEnabled(
      opponentReplyEnabled ?? arrowDuelOpponentReplyGlobalEnabled
    );
    if (!personalBestChallengeDesignPreview) {
      service.saveSurvivalRatingSourcePreference(
        selection.challengeType,
        selection.sourceId
      );
    }
    setPersonalBestHubVisible(false);
    setPersonalBestGuideIntent("learn-hub");
  }

  function startPersonalBestFromHub(selection: PersonalBestChallengeSelection): void {
    const selectedSetup: PersonalBestChallengeSelection = {
      band: selection.band,
      bestScore: selection.bestScore,
      challengeType: selection.challengeType,
      sourceId: selection.sourceId,
      sourceRating: selection.sourceRating
    };
    setPersonalBestSelectedSetup(selectedSetup);
    if (!personalBestChallengeDesignPreview) {
      service.saveSurvivalRatingSourcePreference(
        selection.challengeType,
        selection.sourceId
      );
    }
    setPersonalBestHubVisible(false);
    startPersonalBestChallenge(selectedSetup);
  }

  function openPersonalBestHub(run?: PersonalBestPausedRunPresentation): void {
    if (run) {
      selectPersonalBestPausedRun(run);
    }
    const showFirstEntryGuide = personalBestChallengeDesignPreview
      ? personalBestChallengeDesignPreview.homeGuideOnFirstEntry === true
        && !personalBestFirstEntryGuideAcknowledged
      : !service.getSurvivalPreferences().guideSeen;
    if (showFirstEntryGuide) {
      setPersonalBestGuideOpponentReplyEnabled(
        run?.opponentReplyEnabled ?? arrowDuelOpponentReplyGlobalEnabled
      );
      setPersonalBestHubVisible(false);
      setPersonalBestGuideIntent("first-entry");
      return;
    }
    setPersonalBestHubVisible(true);
  }

  return {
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
  };
}

