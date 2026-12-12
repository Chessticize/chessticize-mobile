import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MutableRefObject
} from "react";
import { qualifiesReviewStudy, type ReviewStudy, type SprintState } from "../../../../../../packages/core/src/index.ts";
import type { PracticeService } from "../../../../../../packages/storage/src/practice-service.ts";
import type { MobilePlatformCapabilities } from "../../../platform/mobilePlatformCapabilities.ts";

const APP_REVIEW_REQUEST_IDLE_MS = 1_000;

export function isAppReviewRequestSurfaceBlocked(input: {
  hasError: boolean;
  hasModalOrGuide: boolean;
  hasNavigationPreview: boolean;
  isAnalysisOpen: boolean;
  isPracticeTab: boolean;
}): boolean {
  return !input.isPracticeTab ||
    input.hasModalOrGuide ||
    input.isAnalysisOpen ||
    input.hasNavigationPreview ||
    input.hasError;
}

interface UseAppReviewPromptInput {
  appStoreReviewRequestClient: MobilePlatformCapabilities["appReview"]["client"];
  appVersion: string;
  currentTimeMs: () => number;
  hasError: boolean;
  hasModalOrGuide: boolean;
  hasNavigationPreview: boolean;
  isAnalysisOpen: boolean;
  isFinished: boolean;
  gamesHubVisible: boolean;
  isPracticeTab: boolean;
  isShowingFeedbackSnapshot: boolean;
  service: PracticeService;
  state: SprintState | null;
  stateRef: MutableRefObject<SprintState | null>;
}

// Schedules the native in-app review prompt after a short idle period on a
// successful result or after returning to Games from deliberate study.
export function useAppReviewPrompt({
  appStoreReviewRequestClient,
  appVersion,
  currentTimeMs,
  hasError,
  hasModalOrGuide,
  hasNavigationPreview,
  isAnalysisOpen,
  isFinished,
  gamesHubVisible,
  isPracticeTab,
  isShowingFeedbackSnapshot,
  service,
  state,
  stateRef
}: UseAppReviewPromptInput) {
  const [studyMs, setStudyMs] = useState<number | null>(null);
  const cancelled = useRef(new Set<string>());
  const cancelAppReviewSession = useCallback((id?: string) => {
    if (id) cancelled.current.add(id);
    setStudyMs(null);
    appStoreReviewRequestClient?.cancelReview?.();
  }, [appStoreReviewRequestClient]);

  function completeStudy(study: ReviewStudy) {
    if (!appStoreReviewRequestClient || !qualifiesReviewStudy(study)) return;
    const now = currentTimeMs();
    try {
      const previous = service.getAppReviewRequestAttempt();
      const anchor = appStoreReviewRequestClient.firstStudyMs ?? 0;
      if (!anchor || anchor > now || (previous && anchor <= Date.parse(previous.attemptedAt))) {
        appStoreReviewRequestClient.rememberStudy?.(now);
      }
      setStudyMs(now);
    } catch {
      // Optional review state must never interfere with leaving Games.
    }
  }

  const blocked = isAppReviewRequestSurfaceBlocked({
    hasError,
    hasModalOrGuide,
    hasNavigationPreview,
    isAnalysisOpen,
    isPracticeTab: studyMs === null ? isPracticeTab : gamesHubVisible
  });

  useEffect(() => {
    const client = appStoreReviewRequestClient;
    const id = studyMs === null ? state?.id : null;
    if (blocked || !client) {
      if (studyMs !== null) setStudyMs(null);
      return;
    }
    if (studyMs === null && (!state || state.status !== "won" || !isFinished ||
      isShowingFeedbackSnapshot || state.endReason === "max_mistakes" ||
      (state.mistakeCount > 0 && state.currentStreak === 0))) return;
    const key = id ?? `study:${studyMs}`;
    const cancelledIds = cancelled.current;
    if (cancelledIds.has(key)) return;

    function eligible(now: number) {
      try {
        return service.getAppReviewRequestEligibility(id ?? null, appVersion, now, undefined, {
          firstStudyMs: client?.firstStudyMs ?? 0,
          ...(studyMs === null ? {} : { currentStudyMs: studyMs })
        }).eligible;
      } catch {
        return false;
      }
    }
    if (!eligible(currentTimeMs())) {
      if (studyMs !== null) setStudyMs(null);
      return;
    }

    let pending = false;
    const timer = setTimeout(() => {
      if (cancelledIds.has(key) || (id && (stateRef.current?.id !== id ||
          stateRef.current.status !== "won"))) return;
      const now = currentTimeMs();
      if (!eligible(now)) return;
      cancelledIds.add(key);
      pending = true;
      void client.requestReview().then(requested => {
        if (requested) service.recordAppReviewRequestAttempt(appVersion, new Date(now).toISOString());
      }).catch(() => {
        // Platform and local storage failures must not block the next action.
      }).finally(() => {
        pending = false;
        if (studyMs !== null) setStudyMs(previous => previous === studyMs ? null : previous);
      });
    }, APP_REVIEW_REQUEST_IDLE_MS);
    return () => {
      clearTimeout(timer);
      cancelledIds.add(key);
      if (pending) client.cancelReview?.();
    };
  }, [appStoreReviewRequestClient, appVersion, blocked, currentTimeMs, isFinished,
    isShowingFeedbackSnapshot, service, state, stateRef, studyMs]);

  return { cancelAppReviewSession, completeStudy };
}
