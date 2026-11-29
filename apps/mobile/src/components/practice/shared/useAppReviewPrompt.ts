import {
  useCallback,
  useEffect,
  useRef,
  type MutableRefObject
} from "react";
import type { SprintState } from "../../../../../../packages/core/src/index.ts";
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
  isPracticeTab: boolean;
  isShowingFeedbackSnapshot: boolean;
  service: PracticeService;
  state: SprintState | null;
  stateRef: MutableRefObject<SprintState | null>;
}

// Schedules the native in-app review prompt after a short idle period on a
// completed won sprint result when no competing surface blocks it.
export function useAppReviewPrompt({
  appStoreReviewRequestClient,
  appVersion,
  currentTimeMs,
  hasError,
  hasModalOrGuide,
  hasNavigationPreview,
  isAnalysisOpen,
  isFinished,
  isPracticeTab,
  isShowingFeedbackSnapshot,
  service,
  state,
  stateRef
}: UseAppReviewPromptInput) {
  const appReviewCancelledSessionIdsRef = useRef(new Set<string>());
  const cancelAppReviewSession = useCallback((sessionId: string) => {
    appReviewCancelledSessionIdsRef.current.add(sessionId);
  }, []);
  const appReviewRequestBlocked = isAppReviewRequestSurfaceBlocked({
    hasError,
    hasModalOrGuide,
    hasNavigationPreview,
    isAnalysisOpen,
    isPracticeTab
  });

  useEffect(() => {
    const current = state;
    const cancelledSessionIds = appReviewCancelledSessionIdsRef.current;
    if (
      !appStoreReviewRequestClient ||
      !current ||
      current.status !== "won" ||
      !isFinished ||
      isShowingFeedbackSnapshot ||
      appReviewRequestBlocked ||
      cancelledSessionIds.has(current.id)
    ) {
      return undefined;
    }

    if (!service.getAppReviewRequestEligibility(
      current.id,
      appVersion,
      currentTimeMs()
    ).eligible) {
      return undefined;
    }

    let requestStarted = false;
    const sessionId = current.id;
    const timer = setTimeout(() => {
      const currentState = stateRef.current;
      if (
        cancelledSessionIds.has(sessionId) ||
        currentState?.id !== sessionId ||
        currentState.status !== "won"
      ) {
        return;
      }
      const attemptedAtMs = currentTimeMs();
      if (!service.getAppReviewRequestEligibility(
        sessionId,
        appVersion,
        attemptedAtMs
      ).eligible) {
        return;
      }

      requestStarted = true;
      void appStoreReviewRequestClient.requestReview().then((requested) => {
        if (!requested) {
          return;
        }
        try {
          service.recordAppReviewRequestAttempt(
            appVersion,
            new Date(attemptedAtMs).toISOString()
          );
        } catch {
          // The native request already happened. Local suppression failure must
          // not alter or block the completed puzzle result.
        }
      }).catch(() => {});
    }, APP_REVIEW_REQUEST_IDLE_MS);

    return () => {
      clearTimeout(timer);
      if (!requestStarted) {
        cancelledSessionIds.add(sessionId);
      }
    };
  }, [
    appReviewRequestBlocked,
    appStoreReviewRequestClient,
    appVersion,
    currentTimeMs,
    isFinished,
    isShowingFeedbackSnapshot,
    service,
    state,
    stateRef
  ]);

  return {
    cancelAppReviewSession
  };
}

