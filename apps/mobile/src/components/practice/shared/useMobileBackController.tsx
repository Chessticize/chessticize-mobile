import React, { useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Text, View } from "react-native";
import type { SprintMode, SprintState } from "../../../../../../packages/core/src/index.ts";
import { useTranslation } from "../../../i18n/index.ts";
import {
  mobileBackDestination,
  resolveMobileBackIntent,
  type MobileBackDestination,
  type MobileBackDetail,
  type MobileBackIntent,
  type MobileBackState,
  type MobileBackTab,
  type MobileBackTransient
} from "../../../navigation/mobileBackContract.ts";
import type {
  MobileSystemBackEdge,
  MobileSystemBackSource
} from "../../../navigation/mobileSystemBack.ts";
import { makeStyles } from "../../../theme/index.ts";
import type { PracticeRunManagementPresentation } from "../../practiceRunPresentation.ts";
import type { TacticalProfilePresentation } from "../../tacticalProfilePresentation.ts";
import type { useReviewNavigationController } from "../review/useReviewNavigationController.tsx";
import { FABRIC_SAFE_HIDDEN_TEXT_STYLE } from "./practiceUtils.ts";

export type MobileBackPreview = MobileBackDestination & {
  edge: MobileSystemBackEdge;
  progress: number;
};

interface UseMobileBackControllerInput {
  activeGameReviewId: string | null;
  activeRunManagementPresentation?: PracticeRunManagementPresentation;
  cancelStartingSprint: () => void;
  clearReviewSurfaces: () => void;
  closeOpeningInspector?: () => void;
  closePersonalBestGuide: () => void;
  customRatingEditorOpen: boolean;
  dismissReviewReminderPermissionPrompt: () => void;
  dismissSessionGuide: () => void;
  dispatchReviewBackCommand: (kind: "close-analysis" | "return-to-owner") => void;
  gamesImportModalOpen: boolean;
  hasHistoryUnavailableAttempt: boolean;
  historyFiltersExpanded: boolean;
  historyProgressOpen: boolean;
  isFinished: boolean;
  isOpenSession: boolean;
  isSessionGuideVisible: boolean;
  isSurvivalPauseVisible: boolean;
  isSurvivalState: boolean;
  leavePersonalBestPaused: () => void;
  mode: SprintMode;
  navigateToTab: (nextTab: MobileBackTab) => void;
  openingInspectorOpen?: boolean;
  pausePersonalBestChallenge: () => void;
  personalBestGuideIntent: "first-entry" | "learn-hub" | null;
  personalBestGuideVisible: boolean;
  personalBestHubVisible: boolean;
  personalBestRecordsVisible: boolean;
  personalBestSourcePickerVisible: boolean;
  practiceExitConfirmationVisible: boolean;
  resetToIdle: () => void;
  resolvedTacticalProfilePresentation?: TacticalProfilePresentation;
  reviewAnalysisOpen: boolean;
  reviewFiltersExpanded: boolean;
  reviewReminderPermissionPromptVisible: boolean;
  reviewSessionSource: ReturnType<typeof useReviewNavigationController>["reviewSessionSource"];
  reviewSurfaceOpen: boolean;
  setActiveGameReviewId: Dispatch<SetStateAction<string | null>>;
  setCustomRatingEditorOpen: Dispatch<SetStateAction<boolean>>;
  setGamesImportModalOpen: Dispatch<SetStateAction<boolean>>;
  setHistoryFiltersExpanded: Dispatch<SetStateAction<boolean>>;
  setHistoryProgressOpen: Dispatch<SetStateAction<boolean>>;
  clearHistoryUnavailableAttempt: () => void;
  setMode: Dispatch<SetStateAction<SprintMode>>;
  setPersonalBestHubVisible: Dispatch<SetStateAction<boolean>>;
  setPersonalBestRecordsVisible: Dispatch<SetStateAction<boolean>>;
  setPersonalBestSourcePickerVisible: Dispatch<SetStateAction<boolean>>;
  setPracticeExitConfirmationVisible: Dispatch<SetStateAction<boolean>>;
  setReviewFiltersExpanded: Dispatch<SetStateAction<boolean>>;
  setSettingsAdvancedRatingsOpen: Dispatch<SetStateAction<boolean>>;
  settingsAdvancedRatingsOpen: boolean;
  startingMode: SprintMode | null;
  state: SprintState | null;
  systemBack?: MobileSystemBackSource;
  tab: MobileBackTab;
}

// Owns Android system/predictive Back state derivation, deferred back-relevant
// transition queuing, intent execution, and systemBack listener registration.
export function useMobileBackController({
  activeGameReviewId,
  activeRunManagementPresentation,
  cancelStartingSprint,
  clearHistoryUnavailableAttempt,
  clearReviewSurfaces,
  closeOpeningInspector,
  closePersonalBestGuide,
  customRatingEditorOpen,
  dismissReviewReminderPermissionPrompt,
  dismissSessionGuide,
  dispatchReviewBackCommand,
  gamesImportModalOpen,
  hasHistoryUnavailableAttempt,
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
  openingInspectorOpen = false,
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
}: UseMobileBackControllerInput) {
  const deferredBackTransitionsRef = useRef(new Map<string, () => void>());
  const resumeDeferredBackTransitionsRef = useRef<(() => void) | null>(null);
  const predictiveBackIntentRef = useRef<MobileBackIntent | null>(null);
  const predictiveBackStateRef = useRef<MobileBackState | null>(null);
  const mobileBackStateRef = useRef<MobileBackState | null>(null);
  const executeMobileBackIntentRef = useRef<(
    (intent: MobileBackIntent, resolvedState: MobileBackState) => boolean
  ) | null>(null);
  const [mobileBackPreview, setMobileBackPreview] = useState<MobileBackPreview | null>(null);
  function deferBackRelevantTransition(key: string, resumeAfterCancel: () => void): boolean {
    if (!predictiveBackIntentRef.current) {
      return false;
    }
    // Autonomous work may finish while Android is revealing a destination.
    // Keep that destination mounted until the gesture settles: cancel resumes
    // the work, while commit lets the frozen Back intent supersede it.
    deferredBackTransitionsRef.current.set(key, resumeAfterCancel);
    return true;
  }

  function resumeDeferredBackTransitions(): void {
    const transitions = [...deferredBackTransitionsRef.current.values()];
    deferredBackTransitionsRef.current.clear();
    for (const resume of transitions) {
      resume();
    }
  }

  resumeDeferredBackTransitionsRef.current = resumeDeferredBackTransitions;
  const survivalBackTransient: MobileBackTransient | null = personalBestRecordsVisible
    ? "survival-records"
    : personalBestGuideVisible
      ? personalBestGuideIntent === "first-entry"
        ? "survival-guide-to-practice"
        : "survival-guide-to-hub"
      : personalBestSourcePickerVisible
        ? "survival-source-picker"
        : personalBestHubVisible
          ? "survival-hub"
          : isSurvivalPauseVisible
            ? "survival-pause"
            : null;
  const topBackTransient: MobileBackTransient | null = isSessionGuideVisible
    ? "sprint-session-guide"
    : startingMode
      ? "starting-practice"
      : survivalBackTransient
        ? survivalBackTransient
        : practiceExitConfirmationVisible
          ? "practice-exit-confirmation"
          : reviewReminderPermissionPromptVisible
            ? "review-reminder-prompt"
            : tab === "history" && !reviewSurfaceOpen && historyFiltersExpanded
              ? "history-filters"
              : tab === "review" && !reviewSurfaceOpen && reviewFiltersExpanded
                ? "review-filters"
                : tab === "games" && gamesImportModalOpen
                  ? "games-import"
                  : tab === "settings" && settingsAdvancedRatingsOpen
                  ? "settings-advanced-ratings"
                  : tab === "practice" && mode === "custom" && customRatingEditorOpen
                    ? "custom-rating-editor"
                    : null;
  const activeRunManagementScreen = activeRunManagementPresentation?.screen;
  const backDetail = useMemo<MobileBackDetail | null>(
    () => reviewAnalysisOpen && (tab === "history" || tab === "review")
      ? { kind: "review-analysis", owner: tab }
      : reviewSurfaceOpen && (tab === "history" || tab === "review")
        ? {
            kind: "review-session",
            owner: tab === "review" && reviewSessionSource === "session" ? "practice" : tab
          }
        : tab === "games" && activeGameReviewId !== null
          ? { kind: "game-review", owner: "games" }
          : tab === "games" && openingInspectorOpen
            ? { kind: "opening-inspector", owner: "games" }
          : tab === "history" && historyProgressOpen
          ? { kind: "history-progress", owner: "history" }
          : tab === "analysis"
            ? { kind: "stockfish-diagnostics", owner: "settings" }
            : isFinished
              ? { kind: "sprint-result", owner: "practice" }
              : tab === "practice" && state === null
                && resolvedTacticalProfilePresentation?.screen !== undefined
                && resolvedTacticalProfilePresentation.screen !== "home"
                ? { kind: "tactical-profile", owner: "practice" }
              : tab === "practice" && state === null && activeRunManagementScreen !== undefined
                && activeRunManagementScreen !== "home"
                ? { kind: "practice-run-editor", owner: "practice" }
              : tab === "practice" && state === null && mode === "custom"
                ? { kind: "custom-practice", owner: "practice" }
                : null,
    [
      activeGameReviewId,
      activeRunManagementScreen,
      historyProgressOpen,
      isFinished,
      mode,
      openingInspectorOpen,
      resolvedTacticalProfilePresentation?.screen,
      reviewAnalysisOpen,
      reviewSessionSource,
      reviewSurfaceOpen,
      state,
      tab
    ]
  );
  const mobileBackState: MobileBackState = {
    activePractice: isOpenSession,
    activeSurvival: isOpenSession && isSurvivalState,
    detail: backDetail,
    tab,
    topTransient: topBackTransient
  };
  const predictiveBackEnabled = resolveMobileBackIntent(mobileBackState, "button").kind !== "delegate-platform";
  function executeMobileBackIntent(
    intent: MobileBackIntent,
    resolvedState: MobileBackState = mobileBackState
  ): boolean {
    switch (intent.kind) {
      case "dismiss-transient":
        if (intent.transient === "practice-exit-confirmation") {
          setPracticeExitConfirmationVisible(false);
        } else if (intent.transient === "review-reminder-prompt") {
          dismissReviewReminderPermissionPrompt();
        } else if (intent.transient === "history-filters") {
          setHistoryFiltersExpanded(false);
        } else if (intent.transient === "review-filters") {
          setReviewFiltersExpanded(false);
        } else if (intent.transient === "games-import") {
          setGamesImportModalOpen(false);
        } else if (intent.transient === "settings-advanced-ratings") {
          setSettingsAdvancedRatingsOpen(false);
        } else if (intent.transient === "custom-rating-editor") {
          setCustomRatingEditorOpen(false);
        } else if (intent.transient === "starting-practice") {
          cancelStartingSprint();
        } else if (intent.transient === "sprint-session-guide") {
          dismissSessionGuide();
        } else if (intent.transient === "survival-records") {
          setPersonalBestRecordsVisible(false);
        } else if (intent.transient === "survival-source-picker") {
          setPersonalBestSourcePickerVisible(false);
        } else if (
          intent.transient === "survival-guide-to-hub"
          || intent.transient === "survival-guide-to-practice"
        ) {
          closePersonalBestGuide();
        } else if (intent.transient === "survival-hub") {
          setPersonalBestHubVisible(false);
        } else if (intent.transient === "survival-pause") {
          leavePersonalBestPaused();
        }
        return true;
      case "close-analysis":
        dispatchReviewBackCommand(intent.kind);
        return true;
      case "return-to-owner":
        if (resolvedState.detail?.kind === "review-session") {
          if (hasHistoryUnavailableAttempt) {
            clearHistoryUnavailableAttempt();
          } else {
            dispatchReviewBackCommand(intent.kind);
          }
        } else if (resolvedState.detail?.kind === "stockfish-diagnostics") {
          navigateToTab("settings");
        } else if (resolvedState.detail?.kind === "game-review") {
          setActiveGameReviewId(null);
        } else if (resolvedState.detail?.kind === "opening-inspector") {
          closeOpeningInspector?.();
        } else if (resolvedState.detail?.kind === "history-progress") {
          setHistoryProgressOpen(false);
        } else if (resolvedState.detail?.kind === "practice-run-editor") {
          activeRunManagementPresentation?.onIntent({ type: "cancel-edit" });
        } else if (resolvedState.detail?.kind === "tactical-profile") {
          resolvedTacticalProfilePresentation?.onIntent({ type: "close-profile" });
        } else if (resolvedState.detail?.kind === "custom-practice") {
          setCustomRatingEditorOpen(false);
          setMode("standard");
        } else if (resolvedState.detail?.kind === "sprint-result") {
          resetToIdle();
        }
        return true;
      case "pause-survival":
        pausePersonalBestChallenge();
        return true;
      case "request-practice-exit":
        setPracticeExitConfirmationVisible(true);
        return true;
      case "return-to-practice":
        clearReviewSurfaces();
        navigateToTab("practice");
        return true;
      case "delegate-platform":
        return false;
    }
  }

  mobileBackStateRef.current = mobileBackState;
  executeMobileBackIntentRef.current = executeMobileBackIntent;

  useEffect(() => {
    if (systemBack?.platform !== "android") {
      return undefined;
    }

    if (!predictiveBackIntentRef.current) {
      systemBack.setPredictiveBackEnabled(predictiveBackEnabled);
    }
    // Product state may change during a live gesture. Availability is held
    // until cancel/commit so the native callback and frozen snapshot survive.
    return undefined;
  }, [predictiveBackEnabled, systemBack]);

  useEffect(() => {
    if (systemBack?.platform !== "android") {
      return undefined;
    }

    const deferredBackTransitions = deferredBackTransitionsRef.current;
    const unsubscribe = systemBack.subscribe({
      onStart(edge) {
        const currentState = mobileBackStateRef.current;
        if (!currentState) {
          return;
        }
        const intent = resolveMobileBackIntent(currentState, "predictive");
        const destination = mobileBackDestination(intent, currentState);
        if (!destination) {
          return;
        }
        predictiveBackIntentRef.current = intent;
        predictiveBackStateRef.current = currentState;
        setMobileBackPreview({ ...destination, edge, progress: 0 });
      },
      onProgress(progress, edge) {
        setMobileBackPreview((current) => current
          ? { ...current, edge, progress }
          : current);
      },
      onCancel() {
        predictiveBackIntentRef.current = null;
        predictiveBackStateRef.current = null;
        setMobileBackPreview(null);
        resumeDeferredBackTransitionsRef.current?.();
        const currentState = mobileBackStateRef.current;
        if (currentState) {
          const currentIntent = resolveMobileBackIntent(currentState, "button");
          systemBack.setPredictiveBackEnabled(currentIntent.kind !== "delegate-platform");
        }
      },
      onCommit(activation) {
        const frozenIntent = activation === "predictive"
          ? predictiveBackIntentRef.current
          : null;
        const frozenState = activation === "predictive"
          ? predictiveBackStateRef.current
          : null;
        const currentState = mobileBackStateRef.current;
        predictiveBackIntentRef.current = null;
        predictiveBackStateRef.current = null;
        deferredBackTransitionsRef.current.clear();
        setMobileBackPreview(null);
        if (!currentState) {
          return false;
        }
        const currentIntent = resolveMobileBackIntent(currentState, "button");
        systemBack.setPredictiveBackEnabled(currentIntent.kind !== "delegate-platform");
        const intent = frozenIntent ?? resolveMobileBackIntent(currentState, activation);
        return executeMobileBackIntentRef.current?.(intent, frozenState ?? currentState) ?? false;
      }
    });
    return () => {
      predictiveBackIntentRef.current = null;
      predictiveBackStateRef.current = null;
      deferredBackTransitions.clear();
      systemBack.setPredictiveBackEnabled(false);
      unsubscribe();
    };
  }, [systemBack]);

  useEffect(() => {
    const deferredBackTransitions = deferredBackTransitionsRef.current;
    return () => {
      deferredBackTransitions.clear();
    };
  }, []);

  function cancelDeferredBackTransition(key: string): void {
    deferredBackTransitionsRef.current.delete(key);
  }

  return {
    cancelDeferredBackTransition,
    deferBackRelevantTransition,
    mobileBackPreview,
    topBackTransient
  };
}

export function PredictiveBackDestinationPreview({
  preview
}: {
  preview: MobileBackPreview;
}): React.JSX.Element {
  const styles = useStyles();
  const { t } = useTranslation();

  return (
    <View
      accessible={false}
      style={styles.predictiveBackDestination}
      testID="mobile-back-destination-preview"
    >
      <Text style={styles.predictiveBackEyebrow}>{t("back.eyebrow")}</Text>
      <Text style={styles.predictiveBackDestinationLabel} testID="mobile-back-destination-preview-label">
        {preview.label}
      </Text>
      <Text style={FABRIC_SAFE_HIDDEN_TEXT_STYLE} testID="mobile-back-destination-preview-id">
        {preview.testID}
      </Text>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  predictiveBackDestination: {
    alignItems: "center",
    backgroundColor: theme.colors.backGesture.stage,
    bottom: 0,
    justifyContent: "center",
    left: 0,
    padding: 32,
    position: "absolute",
    right: 0,
    top: 0
  },
  predictiveBackEyebrow: {
    color: theme.colors.backGesture.eyebrow,
    fontSize: 13,
    fontWeight: "600",
    letterSpacing: 0.5,
    textTransform: "uppercase"
  },
  predictiveBackDestinationLabel: {
    color: theme.colors.backGesture.label,
    fontSize: 24,
    fontWeight: "700",
    marginTop: 8,
    textAlign: "center"
  }
}));
