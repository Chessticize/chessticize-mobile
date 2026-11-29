  const reviewBackCommandIdRef = useRef(0);
  const [reviewQueue, setReviewQueue] = useState<ReviewQueueState[]>([]);
  const [dueReviewItems, setDueReviewItems] = useState<ReviewQueueItem[]>([]);
  const [sessionReplayItems, setSessionReplayItems] =
    useState<SessionReplayItem[]>(() => [
      ...(sprintRulesDesignPreview?.resultReplayItems ?? [])
    ]);
  const [historyReviewEntries, setHistoryReviewEntries] = useState<ReviewEntry[]>([]);
  const [reviewBoardTouchActive, setReviewBoardTouchActive] = useState(false);
  const [historyUnavailableAttempt, setHistoryUnavailableAttempt] = useState<HistoryUnavailableAttempt | null>(null);
  const [historyReviewInitialIndex, setHistoryReviewInitialIndex] = useState(0);
  const [reviewSessionSource, setReviewSessionSource] = useState<ReviewEntry["source"] | null>(null);
  const [reviewFiltersExpanded, setReviewFiltersExpanded] = useState(false);
  const [reviewAnalysisOpen, setReviewAnalysisOpen] = useState(false);
  const [reviewBackCommand, setReviewBackCommand] = useState<ReviewBackCommand | null>(null);
  function promoteNextFutureReviewsToDue(): ReviewQueueDuePromotionResult {
    const result = service.promoteNextFutureReviewsToDue(nowIso());
    refreshState();
    refreshReviewReminder("dev-promote-next-due", true);
    return result;
  }
  function showSessionReplay(scope: "all" | "mistakes" = "all"): void {
    const sessionId = stateRef.current?.id;
    const allReplayItems: SessionReplayItem[] =
      sprintRulesDesignPreview?.resultReplayItems
        ? [...sprintRulesDesignPreview.resultReplayItems]
        : sessionId ? service.getSessionReplay(sessionId) : [];
    const replayItems = scope === "mistakes"
      ? selectMistakeReplayItems(allReplayItems)
      : allReplayItems;
    resetToIdle();
    setSessionReplayItems(replayItems);
    navigateToTab("review");
  }

  function clearSessionReplayUnclear(attemptId: string): AttemptEvent | null {
    const currentItem = sessionReplayItems.find((item) => item.attempt.id === attemptId);
    if (!currentItem) {
      return null;
    }
    const updatedAt = new Date(currentTimeMs()).toISOString();
    try {
      const storedAttempt = service.getHistoryAttempt(attemptId);
      const updatedAttempt = storedAttempt
        ? withAttemptClarity(
            currentItem.attempt,
            service.setAttemptUnclear(attemptId, false, updatedAt)
          )
        : withAttemptClarity(currentItem.attempt, {
            unclear: false,
            unclearUpdatedAt: updatedAt
          });
      setSessionReplayItems((items) => items.map((item) => (
        item.attempt.id === attemptId
          ? { ...item, attempt: updatedAttempt }
          : item
      )));
      if (storedAttempt) {
        refreshState();
      }
      return updatedAttempt;
    } catch (caught) {
      setError(errorMessage(caught));
      return null;
    }
  }

  function openReviewQueue(): void {
    setSessionReplayItems([]);
    navigateToTab("review");
  }

  function exitSessionReview(): void {
    setSessionReplayItems([]);
    navigateToTab("practice");
  }

  function openHistoryReview(attemptId: string): void {
    // Computed on demand: the unpaged review view scans the full attempt history,
    // which is too expensive to rebuild on every render.
    const historyReviewView = service.getHistoryView(historyQuery(nowIso()));
    const historyReviewAttempts = historyReviewView.attempts;
    const selectedAttempt = historyReviewAttempts.find((attempt) => attempt.id === attemptId);
    if (!selectedAttempt) {
      return;
    }
    const selectedPuzzle = service.getPuzzle(selectedAttempt.puzzleId);
    const selectedReplayAvailability = historyAttemptReplayAvailability({
      attempt: selectedAttempt,
      puzzle: selectedPuzzle
    });
    if (selectedReplayAvailability.status === "unavailable") {
      setHistoryReviewEntries([]);
      setHistoryUnavailableAttempt({
        attempt: selectedAttempt,
        replayAvailability: selectedReplayAvailability
      });
      return;
    }
    const entries = historyReviewAttempts
      .map((attempt): ReviewEntry | null => {
        const puzzle = service.getPuzzle(attempt.puzzleId);
        const replayAvailability = puzzle
          ? historyAttemptReplayAvailability({ attempt, puzzle })
          : { status: "unavailable" as const, reason: "puzzle-unavailable" as const };
        return puzzle && replayAvailability.status === "available"
          ? buildServiceReviewEntry(service, {
              puzzle,
              mode: replayAvailability.mode,
              ratingKey: replayAvailability.ratingKey,
              source: "history",
              attempt
            })
          : null;
      })
      .filter((entry): entry is ReviewEntry => Boolean(entry));
    const nextIndex = Math.max(0, entries.findIndex((entry) => entry.attempt?.id === attemptId));
    if (entries.length === 0) {
      return;
    }
    setHistoryUnavailableAttempt(null);
    setHistoryReviewEntries(entries);
    setHistoryReviewInitialIndex(nextIndex);
  }
  function clearHistoryAttemptUnclear(attemptId: string): void {
    try {
      const updated = service.setAttemptUnclear(attemptId, false, new Date(currentTimeMs()).toISOString());
      setHistoryReviewEntries((entries) => entries.map((entry) => entry.attempt?.id === attemptId
        ? { ...entry, attempt: withAttemptClarity(entry.attempt, updated) }
        : entry));
      setHistoryUnavailableAttempt((current) => current?.attempt.id === attemptId
        ? { ...current, attempt: withAttemptClarity(current.attempt, updated) }
        : current);
      refreshState();
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  function reviewScheduleChanged(clearedAttemptId?: string): void {
    if (clearedAttemptId) {
      const updated = service.getHistoryAttempt(clearedAttemptId);
      if (updated) {
        setHistoryReviewEntries((entries) => entries.map((entry) => entry.attempt?.id === clearedAttemptId
          ? { ...entry, attempt: withAttemptClarity(entry.attempt, updated) }
          : entry));
        setHistoryUnavailableAttempt((current) => current?.attempt.id === clearedAttemptId
          ? { ...current, attempt: withAttemptClarity(current.attempt, updated) }
          : current);
      }
    }
    refreshState();
  }
