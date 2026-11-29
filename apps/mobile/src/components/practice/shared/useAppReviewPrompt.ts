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

  const appReviewCancelledSessionIdsRef = useRef(new Set<string>());
  const appReviewRequestBlocked = isAppReviewRequestSurfaceBlocked({
    hasError: error !== null,
    hasModalOrGuide: topBackTransient !== null
      || personalBestGuideVisible
      || personalBestHubVisible
      || personalBestRecordsVisible,
    hasNavigationPreview: mobileBackPreview !== null,
    isAnalysisOpen: reviewAnalysisOpen,
    isPracticeTab: tab === "practice"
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

    const appVersion =
      platformCapabilities.applicationMetadata.versionName;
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
    currentTimeMs,
    isFinished,
    isShowingFeedbackSnapshot,
    platformCapabilities.applicationMetadata.versionName,
    service,
    state
  ]);

