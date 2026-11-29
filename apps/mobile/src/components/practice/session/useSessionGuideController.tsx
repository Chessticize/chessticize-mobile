import { useRef, useState } from "react";
import type { View } from "react-native";
import {
  markSprintGuideSeen,
  markSprintSessionGuidePlanSeen,
  sprintSessionGuidePlanFor,
  type SprintGuideKey,
  type SprintMode,
  type SprintSessionGuidePlan,
  type SprintSessionGuideStep,
  type SprintState,
  type TacticalProfileTaskFamily
} from "../../../../../../packages/core/src/index.ts";
import type { PracticeService } from "../../../../../../packages/storage/src/practice-service.ts";
import type { MobileBackTab } from "../../../navigation/mobileBackContract.ts";
import type { SprintRulesGuidePresentation } from "../home/PracticeHome.tsx";
import { formatSprintDurationLabel, sprintConfigFor } from "../shared/practiceUtils.ts";
import type {
  ActiveSessionGuideState,
  SprintSessionGuideDesignPreview
} from "./sessionGuideStage.tsx";

export type PendingGuidedStart =
  | {
      kind: "sprint";
      nextMode: SprintMode;
      practiceRunId?: string;
      useCustomTiming: boolean;
    }
  | {
      kind: "focused";
      taskFamily: TacticalProfileTaskFamily;
      onUnavailable: (error: unknown) => void;
    };

export type SessionGuideDesignPreviewInput = {
  firstRunGuideInitiallyVisible?: boolean;
  initialSessionGuide?: SprintSessionGuideDesignPreview;
};

export interface UseSessionGuideControllerInput {
  arrowDuelTargetCorrect?: number;
  customDurationSeconds: number;
  customPerPuzzleSeconds: number;
  customTargetCorrect?: number;
  navigateToTab: (nextTab: MobileBackTab) => void;
  requestFocusedRunStart: (
    taskFamily: TacticalProfileTaskFamily,
    onUnavailable: (error: unknown) => void
  ) => void;
  selectedSprintThemes: readonly string[];
  service: PracticeService;
  setSettingsRevision: React.Dispatch<React.SetStateAction<number>>;
  sprintGuidanceEnabled: boolean;
  sprintRulesDesignPreview?: SessionGuideDesignPreviewInput;
  standardTargetCorrect?: number;
  startSprint: (
    nextMode?: SprintMode,
    useCustomTiming?: boolean,
    practiceRunId?: string
  ) => void;
  state: SprintState | null;
}

// First-use session guide and rules-guide controller for PracticePocScreen
// (#685 phase 2): owns the guide state, pending guided start, and step
// navigation while delegating actual sprint launches back to the screen.
export function useSessionGuideController({
  arrowDuelTargetCorrect,
  customDurationSeconds,
  customPerPuzzleSeconds,
  customTargetCorrect,
  navigateToTab,
  requestFocusedRunStart,
  selectedSprintThemes,
  service,
  setSettingsRevision,
  sprintGuidanceEnabled,
  sprintRulesDesignPreview,
  standardTargetCorrect,
  startSprint,
  state
}: UseSessionGuideControllerInput) {
  const pendingGuidedStartRef = useRef<PendingGuidedStart | null>(null);
  const [sprintRulesGuideVisible, setSprintRulesGuideVisible] = useState(
    () => sprintRulesDesignPreview?.firstRunGuideInitiallyVisible === true
      || (sprintGuidanceEnabled && !service.getSettings().sprintGuides.rulesSeen)
  );
  const [sessionGuide, setSessionGuide] = useState<ActiveSessionGuideState | null>(() => {
    const preview = sprintRulesDesignPreview?.initialSessionGuide;
    return preview && preview.plan.steps.length > 0
      ? { ...preview, stepIndex: preview.stepIndex ?? 0 }
      : null;
  });
  const [sessionGuideTargetRevision, setSessionGuideTargetRevision] = useState(0);
  const sessionGuideTargetRef = useRef<View>(null);
  const sessionGuideStep: SprintSessionGuideStep | undefined = sessionGuide
    ?.plan.steps[sessionGuide.stepIndex];
  const sessionGuidePresentation = sessionGuide?.presentation;
  const isSessionGuideVisible = state === null && sessionGuideStep !== undefined;
  function sprintGuidePresentationFor(
    nextMode: SprintMode,
    useCustomTiming: boolean,
    practiceRunId?: string
  ): SprintRulesGuidePresentation & {
    arrowDuelReplyChallenge?: boolean;
    arrowDuelReplyOnboarding?: "choice_then_reply";
    opponentReplySettingsHint?: boolean;
  } {
    const config = practiceRunId === undefined
      ? sprintConfigFor(
          nextMode,
          customDurationSeconds,
          customPerPuzzleSeconds,
          useCustomTiming,
          useCustomTiming ? selectedSprintThemes : []
        )
      : service.getActivePracticeRun(practiceRunId);
    const targetOverride = useCustomTiming
      ? customTargetCorrect
      : nextMode === "standard"
        ? standardTargetCorrect
        : arrowDuelTargetCorrect;
    const hasOpponentReply = service.effectiveOpponentReplyConfig(
      nextMode,
      config.opponentReply
    )?.enabled === true;
    return {
      durationLabel: formatSprintDurationLabel(config.durationSeconds),
      maxMistakes: config.maxMistakes,
      targetCorrect: targetOverride ?? config.targetCorrect,
      ...(hasOpponentReply
        ? {
            arrowDuelReplyChallenge: true,
            arrowDuelReplyOnboarding: "choice_then_reply" as const,
            opponentReplySettingsHint: true
          }
        : {})
    };
  }
  function saveSprintGuideSeen(guide: SprintGuideKey): void {
    const settings = service.getSettings();
    service.saveSettings({
      ...settings,
      sprintGuides: markSprintGuideSeen(settings.sprintGuides, guide)
    });
    setSettingsRevision((current) => current + 1);
  }

  function saveSessionGuidePlanSeen(plan: SprintSessionGuidePlan): void {
    const settings = service.getSettings();
    service.saveSettings({
      ...settings,
      sprintGuides: markSprintSessionGuidePlanSeen(settings.sprintGuides, plan)
    });
    setSettingsRevision((current) => current + 1);
  }

  function beginFirstUseSessionGuides(
    nextMode: SprintMode,
    useCustomTiming: boolean,
    practiceRunId?: string,
    pendingStart?: PendingGuidedStart,
    presentationOverride?: SprintRulesGuidePresentation & {
      arrowDuelReplyChallenge?: boolean;
      arrowDuelReplyOnboarding?: "choice_then_reply";
      focusedRun?: boolean;
      maxAttempts?: number;
      opponentReplySettingsHint?: boolean;
    }
  ): boolean {
    if (!sprintGuidanceEnabled || pendingGuidedStartRef.current) {
      return false;
    }
    const progress = service.getSettings().sprintGuides;
    const focusedRun = presentationOverride?.focusedRun === true;
    if (sprintSessionGuidePlanFor(progress, nextMode, {
      focusedRun,
      opponentReply: true
    }).steps.length === 0) {
      return false;
    }
    const presentation = presentationOverride ?? sprintGuidePresentationFor(
      nextMode,
      useCustomTiming,
      practiceRunId
    );
    const plan = sprintSessionGuidePlanFor(progress, nextMode, {
      focusedRun,
      opponentReply: presentation.arrowDuelReplyOnboarding === "choice_then_reply"
    });
    if (plan.steps.length === 0) {
      return false;
    }
    pendingGuidedStartRef.current = pendingStart ?? {
      kind: "sprint",
      nextMode,
      useCustomTiming,
      ...(practiceRunId === undefined ? {} : { practiceRunId })
    };
    setSessionGuide({
      plan,
      presentation: {
        ...presentation,
        mode: nextMode === "arrow_duel" ? "arrow_duel" : "standard"
      },
      stepIndex: 0
    });
    navigateToTab("practice");
    return true;
  }
  function dismissSessionGuide(): void {
    pendingGuidedStartRef.current = null;
    setSessionGuide(null);
  }

  function showPreviousSessionGuideStep(): void {
    setSessionGuide((current) => current && current.stepIndex > 0
      ? { ...current, stepIndex: current.stepIndex - 1 }
      : current);
  }

  function continueSessionGuide(): void {
    if (!sessionGuide) {
      return;
    }
    if (sessionGuide.stepIndex < sessionGuide.plan.steps.length - 1) {
      setSessionGuide({ ...sessionGuide, stepIndex: sessionGuide.stepIndex + 1 });
      return;
    }
    if (sprintGuidanceEnabled) {
      saveSessionGuidePlanSeen(sessionGuide.plan);
    }
    setSessionGuide(null);
    const pendingStart = pendingGuidedStartRef.current;
    pendingGuidedStartRef.current = null;
    if (pendingStart) {
      if (pendingStart.kind === "focused") {
        requestFocusedRunStart(pendingStart.taskFamily, pendingStart.onUnavailable);
        return;
      }
      startSprint(
        pendingStart.nextMode,
        pendingStart.useCustomTiming,
        pendingStart.practiceRunId
      );
      return;
    }
    if (sessionGuide.presentation.focusedRun) {
      return;
    }
    startSprint(sessionGuide.presentation.mode);
  }

  return {
    beginFirstUseSessionGuides,
    continueSessionGuide,
    dismissSessionGuide,
    isSessionGuideVisible,
    saveSessionGuidePlanSeen,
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
  };
}
