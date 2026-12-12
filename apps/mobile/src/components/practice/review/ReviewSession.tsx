import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import type { GestureType } from "react-native-gesture-handler";
import type { ChessboardRef, MoveResult } from "react-native-chessboard";
import { Chess, type PieceSymbol, type Square } from "chess.js";
import {
  analyzeFenWithUciEngine,
  applyMovesToFen,
  type ArrowDuelState,
  type AttemptEvent,
  beginArrowDuelPuzzle,
  beginLinePuzzle,
  buildCurrentPositionEvaluationLine,
  buildPuzzleGuidedAnalysisLines,
  continueArrowDuelReplyLine,
  currentExpectedMove,
  type CurrentPuzzleState,
  DEFAULT_OPPONENT_REPLY_SECONDS,
  defaultSprintConfig,
  type EngineAnalysisLine,
  type HistoryAttemptReplayAvailability,
  type HistoryAttemptView,
  normalizeHistoryAttemptDetail,
  type Puzzle,
  type PuzzleFeedback,
  type PuzzleLineState,
  type ReviewAnalysisLine,
  reviewAnalysisStartingFen,
  type ReviewContext,
  type ReviewQueueState,
  submitArrowDuelChoice,
  submitArrowDuelFollowUpMove,
  submitArrowDuelReply,
  submitLineMove,
  supportsArrowDuelOpponentReply
} from "../../../../../../packages/core/src/index.ts";
import {
  formatReviewDueLabelForLocale,
  type SupportedLocale,
  translate,
  useTranslation
} from "../../../i18n/index.ts";
import { isOpeningPuzzleId } from "../../../../../../packages/storage/src/opening-repertoire-store.ts";
import type { PracticeService } from "../../../../../../packages/storage/src/practice-service.ts";
import { buildReviewEntry, type ReviewEntry } from "../../../backend/reviewEntry.ts";
import { type AdaptiveLayout, PRACTICE_UI_PADDING as UI_PADDING } from "../../adaptivePracticeLayout.ts";
import {
  emitCommittedMoveFeedback,
  type MoveFeedbackActor,
  type MoveFeedbackClient,
  moveFeedbackCueForMove
} from "../../../platform/moveFeedback.ts";
import type { MobileStockfishCapabilities } from "../../../platform/mobilePlatformCapabilities.ts";
import { makeStyles, useBoardAppearance, useTheme } from "../../../theme/index.ts";
import { typography as baseTypography } from "../../../theme/scales.ts";
import { usePracticeViewport } from "../../PracticeViewport.tsx";
import { AdaptiveBoardStageLayout } from "../shared/AdaptiveBoardStageLayout.tsx";
import {
  boardSurfaceFrameStyle,
  InteractiveBoardSurface
} from "../shared/InteractiveBoardSurface.tsx";
import {
  arrowFromTo,
  type BoardMove,
  formatUci,
  isArrowDuelCandidate,
  moveResultMatchesExpectedFen
} from "../shared/boardMove.ts";
import type { ArrowDuelReplyChallengePhase } from "../../arrowDuelReplyChallengePreview.ts";
import { usePuzzleEntryPreview } from "../../usePuzzleEntryPreview.ts";
import {
  moveSideDisplayName,
  oppositeMoveSide,
  sideToMove,
  sideToMoveAccessibilityLabel
} from "../shared/moveSide.ts";
import {
  ArrowCandidateOverlay,
  ArrowHint,
  kingGlyphSizeForBoard,
  moveFeedbackTint,
  sessionBoardAccessibilityLabel,
  useBoardMoveSquareTints
} from "../session/boardOverlays.tsx";
import {
  ANALYSIS_DEPTH,
  formatDuration,
  modeLabel,
  replyPreparationInstruction,
  type SessionFeedback,
  sleep
} from "../shared/practiceUtils.ts";
import { pickPracticeStyles } from "../shared/practiceStyles.tsx";
import {
  boardMoveToUci,
  consumeSuppressedBoardMove,
  runSuppressedBoardMove
} from "../../boardMoveSuppression.ts";
import { fenAfterMove, fenAfterMoves, normalizeUci } from "../../../backend/premove.ts";
import { ArrowDuelReplyChallengePrompt, PracticePrompt } from "../session/PracticePrompt.tsx";
import { arePracticeTestControlsEnabled } from "../../../releaseConfig.ts";
import { isStoreAssetCaptureEnabled } from "../../../platform/testLaunchConfig.ts";
import { chessPieceSpriteFor } from "../shared/chessPieceSprite.ts";
import { ThemeTagRail } from "../history/HistoryPanel.tsx";
import { SafeAreaModalBackdrop } from "../../SafeAreaModalBackdrop.tsx";
import { AppModal } from "../../AppModal.tsx";
import {
  ARROW_DUEL_CORRECT_CHOICE_FEEDBACK_MS,
  ARROW_DUEL_REPLY_PREPARATION_MS,
  ARROW_DUEL_UNDO_ANIMATION_MS,
  BOARD_MOVE_ANIMATION_MS,
  FEEDBACK_SNAPSHOT_MS,
  USER_FEEDBACK_BEFORE_AUTO_MS
} from "../shared/sessionTiming.ts";
import {
  AppText,
  Badge,
  Button,
  Icon,
  type IconName,
  IconTile,
  Section,
  useListRowStyle
} from "../../ui/index.tsx";

type AnalysisEngineStatus = "idle" | "thinking" | "stockfish" | "fallback" | "error";

// The top bar title, progress and countdown grow at most 1.5x with the text
// size, as the Sprint Result top bar does, so the board keeps its room at
// accessibility sizes.
const REVIEW_HEADER_MAX_TEXT_SCALE = 1.5;
// Top bar text at the capped text size. The size is computed from the base
// type roles and the system text scale (rather than maxFontSizeMultiplier) so
// the Interaction Lab's simulated text sizes honor the same cap.
function useReviewHeaderTextStyles(): {
  subtitle: { fontSize: number; lineHeight: number };
  timer: { fontSize: number; lineHeight: number };
  title: { fontSize: number; lineHeight: number };
} {
  const { fontScale } = usePracticeViewport();
  const scale = Math.min(Math.max(fontScale, 1), REVIEW_HEADER_MAX_TEXT_SCALE);
  const scaled = (role: { fontSize: number; lineHeight: number }) => ({
    fontSize: Math.round(role.fontSize * scale * 10) / 10,
    lineHeight: Math.ceil(role.lineHeight * scale)
  });
  return {
    subtitle: scaled(baseTypography.footnote),
    timer: scaled(baseTypography.numeral),
    title: scaled(baseTypography.headline)
  };
}

// Narrowest top bar whose title keeps about 140 pt between two paired button
// groups (2 x 96 pt plus gaps).
const REVIEW_HEADER_PAIRED_MIN_WIDTH = 348;
// Above this text scale a schedule or Unclear row puts its action below the
// copy instead of relying on a wrap that a live text-size change may not redo,
// as the run editor's rows do.
const REVIEW_ACTION_ROW_STACKED_TEXT_SCALE = 1.35;
export type ReviewBackCommand = {
  id: number;
  kind: "close-analysis" | "return-to-owner";
};

export type DeferBackRelevantTransition = (key: string, resumeAfterCancel: () => void) => boolean;

export type HistoryUnavailableAttempt = {
  attempt: HistoryAttemptView;
  replayAvailability: Extract<HistoryAttemptReplayAvailability, { status: "unavailable" }>;
};

export function withAttemptClarity<T extends AttemptEvent | HistoryAttemptView>(
  attempt: T,
  clarity: Pick<AttemptEvent, "unclear" | "unclearUpdatedAt">
): T {
  const base = { ...attempt };
  delete base.unclear;
  delete base.unclearUpdatedAt;
  return {
    ...base,
    unclear: Boolean(clarity.unclear),
    ...(clarity.unclearUpdatedAt ? { unclearUpdatedAt: clarity.unclearUpdatedAt } : {})
  } as T;
}

type ReviewPuzzleState =
  | {
      kind: "line";
      line: PuzzleLineState;
      arrowDuelLineKind?: "punishment" | "reply";
    }
  | { kind: "arrow_duel"; duel: ArrowDuelState };

export function buildServiceReviewEntry(
  service: PracticeService,
  input: Omit<ReviewEntry, "curatedThemes" | "opponentReply">
): ReviewEntry {
  const opponentReply = service.opponentReplyForReview({
    mode: input.mode,
    ratingKey: input.ratingKey,
    ...(input.attempt === undefined
      ? {}
      : {
          attempt: {
            source: input.attempt.source,
            sessionId: input.attempt.sessionId
          }
        })
  });
  return buildReviewEntry({
    ...input,
    ...(opponentReply === undefined ? {} : { opponentReply })
  });
}

export function ReviewSession({
  adaptiveLayout,
  boardBlocksExternalGesture,
  boardSize,
  currentTimeMs,
  deferBackRelevantTransition,
  entries,
  explicitReplySideCopy = false,
  opponentReplySettingsHint,
  initialIndex = 0,
  moveFeedbackClient,
  onAnalysisActiveChange,
  onAttemptClearUnclear,
  onBoardTouchActiveChange,
  onComplete,
  onOpenSourceGame,
  onReviewEnrollmentChanged,
  onReturnToOwner,
  onStudyFinished,
  replayControlsOnly = false,
  replayTerminology = false,
  reviewScheduleControlVisible = false,
  scheduledReviewCompletedCount = 0,
  scheduledReviewTotal = entries.length,
  service,
  onReviewRecorded,
  stockfish,
  systemBackCommand,
}: {
  adaptiveLayout: AdaptiveLayout;
  boardBlocksExternalGesture: React.RefObject<GestureType | undefined>;
  boardSize: number;
  currentTimeMs: () => number;
  deferBackRelevantTransition: DeferBackRelevantTransition;
  entries: ReviewEntry[];
  explicitReplySideCopy?: boolean;
  opponentReplySettingsHint?: string;
  initialIndex?: number;
  moveFeedbackClient: MoveFeedbackClient | null;
  onAnalysisActiveChange?: (active: boolean) => void;
  onAttemptClearUnclear?: (attemptId: string) => void;
  onBoardTouchActiveChange?: (active: boolean) => void;
  onComplete: (source: ReviewEntry["source"]) => void;
  onOpenSourceGame?: (gameId: string, gamePly?: number) => void;
  onReviewEnrollmentChanged?: (clearedAttemptId?: string) => void;
  onStudyFinished?: (count: number) => void;
  onReturnToOwner: (source: ReviewEntry["source"]) => void;
  replayControlsOnly?: boolean;
  replayTerminology?: boolean;
  reviewScheduleControlVisible?: boolean;
  scheduledReviewCompletedCount?: number;
  scheduledReviewTotal?: number;
  service: PracticeService;
  onReviewRecorded?: (completedAt: string) => void;
  stockfish: MobileStockfishCapabilities;
  systemBackCommand: ReviewBackCommand | null;
}): React.JSX.Element {
  const styles = useStyles();
  const appTheme = useTheme();
  const { pieceSet } = useBoardAppearance();
  const pieceSprite = chessPieceSpriteFor(pieceSet);
  const { locale, t } = useTranslation();
  const headerTextStyles = useReviewHeaderTextStyles();
  const boardRef = useRef<ChessboardRef | null>(null);
  const reviewSuppressedBoardMovesRef = useRef<string[]>([]);
  const reviewResultRecordedRef = useRef(false);
  const handledBackCommandIdRef = useRef(systemBackCommand?.id ?? 0);
  const [entryIndex, setEntryIndex] = useState(initialIndex);
  const [reviewState, setReviewState] = useState<ReviewPuzzleState>(() => startReviewPuzzle(entries[initialIndex] ?? entries[0]));
  const [feedback, setFeedback] = useState<SessionFeedback>(null);
  const [lastMove, setLastMove] = useState<BoardMove | null>(null);
  const [boardLocked, setBoardLocked] = useState(false);
  const [wrongSeen, setWrongSeen] = useState(false);
  const [analysisEnabled, setAnalysisEnabled] = useState(false);
  const [analysisFen, setAnalysisFen] = useState<string | null>(null);
  const [engineAnalysisLines, setEngineAnalysisLines] = useState<EngineAnalysisLine[]>([]);
  const [analysisEngineStatus, setAnalysisEngineStatus] = useState<AnalysisEngineStatus>("idle");
  const [analysisIsRunning, setAnalysisIsRunning] = useState(false);
  const [analysisRetryCount, setAnalysisRetryCount] = useState(0);
  const [analysisBackStack, setAnalysisBackStack] = useState<string[]>([]);
  const [analysisForwardStack, setAnalysisForwardStack] = useState<string[]>([]);
  const [manualBoardFlip, setManualBoardFlip] = useState(false);
  const [reviewResultRecorded, setReviewResultRecorded] = useState(false);
  const [reviewStartedAtMs, setReviewStartedAtMs] = useState(() => currentTimeMs());
  const [reviewNowMs, setReviewNowMs] = useState(() => currentTimeMs());
  const [reviewTimedOut, setReviewTimedOut] = useState(false);
  const [reviewReplyPromptPhase, setReviewReplyPromptPhase] = useState<ArrowDuelReplyChallengePhase>("choice");
  const [reviewReplyStartedAtMs, setReviewReplyStartedAtMs] = useState<number | null>(null);
  const [reviewWhatIfVisible, setReviewWhatIfVisible] = useState(false);
  const [scheduledReviewProgress] = useState(() => {
    const firstEntry = entries[initialIndex] ?? entries[0];
    return firstEntry?.source === "due"
      ? {
          completedBeforeStart: scheduledReviewCompletedCount,
          total: Math.max(1, scheduledReviewTotal)
        }
      : null;
  });

  useEffect(() => {
    onAnalysisActiveChange?.(analysisEnabled);
  }, [analysisEnabled, onAnalysisActiveChange]);

  useEffect(() => {
    return () => onAnalysisActiveChange?.(false);
  }, [onAnalysisActiveChange]);

  useEffect(() => {
    return () => onBoardTouchActiveChange?.(false);
  }, [onBoardTouchActiveChange]);

  const solvedPersonal = useRef(new Set<string>());
  function returnToOwner() {
    if (!wrongSeen && !analysisEnabled && !boardLocked && feedback?.result === "correct" && feedback.puzzleSolved) {
      onStudyFinished?.(solvedPersonal.current.size);
    }
    onReturnToOwner(currentEntry.source);
  }

  function playReviewMoveFeedback(
    actor: MoveFeedbackActor,
    move: string,
    preMoveFen: string
  ): void {
    if (!moveFeedbackClient) {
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
      // Feedback is nonessential and must never interrupt review progress.
    });
  }

  useEffect(() => {
    if (!systemBackCommand || handledBackCommandIdRef.current === systemBackCommand.id) {
      return;
    }
    handledBackCommandIdRef.current = systemBackCommand.id;
    if (systemBackCommand.kind === "close-analysis") {
      closeAnalysis();
      return;
    }
    returnToOwner();
    // closeAnalysis and onReturnToOwner are render-local commands intentionally selected
    // by the shell's typed Back resolver for this exact command id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [systemBackCommand?.id]);
  const currentEntry = entries[entryIndex];
  const isReplay = replayTerminology && currentEntry.source !== "due";
  const reviewOpponentReply = currentEntry.mode === "arrow_duel"
    ? currentEntry.opponentReply
    : undefined;
  const reviewReplyChallengeEnabled =
    reviewOpponentReply?.enabled === true &&
    supportsArrowDuelOpponentReply(currentEntry.puzzle);
  const hasNextScheduledReview = entryIndex + 1 < entries.length;
  const currentPuzzle = currentReviewPuzzleState(reviewState);
  const currentFen = currentPuzzle.currentFen;
  const reviewEntryPreview = usePuzzleEntryPreview({
    boardRef,
    currentPuzzle: analysisEnabled ? undefined : currentPuzzle,
    entryKey: analysisEnabled
      ? null
      : `${currentEntry.source}:${entryIndex}:${currentEntry.puzzle.id}`,
    onCommittedMove: (move, preMoveFen) => {
      playReviewMoveFeedback("opponent", move, preMoveFen);
    },
    onLastMove: setLastMove,
    suppressedMovesRef: reviewSuppressedBoardMovesRef
  });
  const displayFen = analysisEnabled
    ? (analysisFen ?? currentFen)
    : (reviewEntryPreview.displayFen ?? currentFen);
  const reviewPerspectiveSide = sideToMove(reviewStartingFen(currentEntry));
  const reviewPromptSide = currentEntry.mode === "arrow_duel"
    && reviewReplyChallengeEnabled
    && currentPuzzle.kind === "arrow_duel"
    && reviewReplyPromptPhase === "reply"
    ? oppositeMoveSide(sideToMove(currentEntry.puzzle.initialFen))
    : currentEntry.mode === "arrow_duel"
      && isReplay
      && reviewState.kind === "line"
      && reviewState.arrowDuelLineKind === "reply"
      ? feedback?.puzzleSolved
        ? oppositeMoveSide(sideToMove(currentFen))
        : sideToMove(currentFen)
      : reviewPerspectiveSide;
  const baseBoardFlipped = reviewPerspectiveSide === "b";
  const boardFlipped = manualBoardFlip ? !baseBoardFlipped : baseBoardFlipped;
  const feedbackMove = feedback?.submittedMove && feedback.submittedMove !== "__illegal__" ? arrowFromTo(feedback.submittedMove) : null;
  const reviewBoardSquareTints = useBoardMoveSquareTints(
    feedbackMove ?? (feedback ? null : lastMove),
    feedbackMove
      ? moveFeedbackTint(appTheme, feedback?.result ?? "wrong")
      : appTheme.colors.board.lastMoveSquare
  );
  const isArrowDuelPunishmentLine = currentEntry.mode === "arrow_duel"
    && (
      reviewState.kind === "line"
        ? reviewState.arrowDuelLineKind === "punishment"
        : reviewState.duel.phase === "choice"
          && currentEntry.source !== "due"
          && feedback?.result === "wrong"
    );
  const shouldShowGuidedCurrentEval = !analysisEnabled
    && currentEntry.mode === "arrow_duel"
    && reviewState.kind === "line"
    && isArrowDuelPunishmentLine;
  const shouldRunGuidedCurrentEval = shouldShowGuidedCurrentEval && !isTerminalPosition(currentFen);
  const stockfishTargetFen = analysisEnabled
    ? displayFen
    : shouldRunGuidedCurrentEval
      ? currentFen
      : null;
  const analysisLines = analysisEnabled
      ? buildPuzzleGuidedAnalysisLines({
        fen: displayFen,
        puzzle: currentEntry.puzzle,
        currentPuzzle,
        engineLines: engineAnalysisLines,
        includeUnscoredLegalMoves: false
      })
    : [];
  const guidedEvalLines =
    shouldShowGuidedCurrentEval
      ? [formatGuidedCurrentEvalLine(
          buildCurrentPositionEvaluationLine({
            fen: currentFen,
            engineLines: shouldRunGuidedCurrentEval ? engineAnalysisLines : []
          }),
          shouldRunGuidedCurrentEval,
          analysisEngineStatus,
          locale
        )]
      : [];
  const analysisBlunderMove =
    analysisEnabled && reviewState.kind === "arrow_duel" && displayFen === currentEntry.puzzle.initialFen
      ? reviewState.duel.wrongMove
      : undefined;
  const guidedReviewMove =
    !analysisEnabled
      && !feedback
      && currentEntry.mode === "arrow_duel"
      && reviewState.kind === "line"
      && isArrowDuelPunishmentLine
      ? currentExpectedMove(reviewState.line)
      : undefined;
  const isArrowDuelFollowUpReview = isArrowDuelPunishmentLine;
  const hasArrowDuelPunishmentFollowUp = isArrowDuelFollowUpReview && (
    reviewState.kind === "line"
      ? !reviewState.line.solved
      : currentEntry.puzzle.solutionMoves.length > 2
  );
  const reviewBoardLocked = boardLocked || reviewEntryPreview.locked;
  const reviewPuzzleFinished = reviewState.kind === "line"
    ? reviewState.line.solved
    : reviewState.duel.solved;
  const boardGestureEnabled = !reviewBoardLocked && (analysisEnabled || !reviewPuzzleFinished);
  const boardDraggableColor = boardGestureEnabled ? sideToMove(displayFen) : null;
  const reviewSideToMove = sideToMove(displayFen);
  const canNavigateReview = (currentEntry.source === "session" || currentEntry.source === "history") && !boardLocked;
  const canReviewPrevious = canNavigateReview && entryIndex > 0;
  const canReviewNext = canNavigateReview && entryIndex < entries.length - 1;
  const canAnalysisBack = analysisEnabled && analysisBackStack.length > 0;
  const canAnalysisForward = analysisEnabled && analysisForwardStack.length > 0;
  const analysisDepth = engineAnalysisLines.reduce((maxDepth, line) => Math.max(maxDepth, line.depth), 0);
  const reviewProgressPosition = scheduledReviewProgress
    ? Math.min(scheduledReviewProgress.total, scheduledReviewProgress.completedBeforeStart + entryIndex + 1)
    : entryIndex + 1;
  const reviewProgressTotal = scheduledReviewProgress?.total ?? entries.length;
  const reviewPerPuzzleSeconds = perPuzzleSecondsForReviewEntry(currentEntry);
  const reviewCuratedThemes = currentEntry.curatedThemes;
  const reviewReplySeconds = reviewOpponentReply?.seconds ?? DEFAULT_OPPONENT_REPLY_SECONDS;
  const reviewReplyPromptActive = reviewReplyChallengeEnabled
    && reviewReplyPromptPhase === "reply";
  const reviewReplyRemainingSeconds = reviewReplyPromptActive
    ? reviewReplyStartedAtMs === null
      ? reviewReplySeconds
      : Math.max(0, reviewReplySeconds - Math.floor((reviewNowMs - reviewReplyStartedAtMs) / 1000))
    : null;
  const reviewRemainingSeconds =
    currentEntry.source === "due"
      ? reviewReplyRemainingSeconds
        ?? Math.max(0, reviewPerPuzzleSeconds - Math.floor((reviewNowMs - reviewStartedAtMs) / 1000))
      : null;
  const reviewWhatIfDetail = explicitReplySideCopy
    ? replyPreparationInstruction(reviewReplySeconds, locale)
    : t("session.prompt.arrowDuelWhatIfFallbackDetail", { count: reviewReplySeconds });
  const analysisEngineLabel =
    analysisEngineStatus === "stockfish"
      ? t("review.session.engineStockfish", {
          depthSuffix: analysisDepth > 0
            ? t("review.session.engineDepthSuffix", {
                depth: analysisDepth,
                runningSuffix: analysisIsRunning ? `/${ANALYSIS_DEPTH}` : ""
              })
            : ""
        })
      : analysisEngineStatus === "thinking"
        ? t("review.session.engineAnalyzing")
        : analysisEngineStatus === "fallback" || analysisEngineStatus === "error"
          ? t("review.session.engineLocalHint")
          : "";

  useEffect(() => {
    if (!stockfishTargetFen) {
      setEngineAnalysisLines([]);
      setAnalysisEngineStatus("idle");
      setAnalysisIsRunning(false);
      return;
    }

    const transport = stockfish.createTransport();
    if (!transport) {
      setEngineAnalysisLines([]);
      setAnalysisEngineStatus("fallback");
      setAnalysisIsRunning(false);
      return;
    }

    let cancelled = false;
    const analysisController = new AbortController();
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("thinking");
    setAnalysisIsRunning(true);
    void stockfish.prewarm().then((prewarmed) => analyzeFenWithUciEngine(transport, stockfishTargetFen, {
      depth: ANALYSIS_DEPTH,
      multiPv: 3,
      initialize: !prewarmed,
      newGame: !prewarmed,
      signal: analysisController.signal,
      onUpdate: (lines) => {
        if (!cancelled) {
          setEngineAnalysisLines(lines);
          setAnalysisEngineStatus(lines.length > 0 ? "stockfish" : "thinking");
          setAnalysisIsRunning(true);
        }
      }
    })).then(
      (lines) => {
        if (!cancelled) {
          setEngineAnalysisLines(lines);
          setAnalysisEngineStatus(lines.length > 0 ? "stockfish" : "fallback");
          setAnalysisIsRunning(false);
        }
      },
      () => {
        if (!cancelled) {
          setEngineAnalysisLines([]);
          setAnalysisEngineStatus("error");
          setAnalysisIsRunning(false);
        }
      }
    );

    return () => {
      cancelled = true;
      analysisController.abort();
    };
  }, [analysisEnabled, analysisRetryCount, stockfish, stockfishTargetFen]);

  useEffect(() => {
    if (currentEntry.source !== "due" || reviewResultRecorded) {
      return;
    }
    const timer = setInterval(() => {
      setReviewNowMs(currentTimeMs());
    }, 500);
    return () => {
      clearInterval(timer);
    };
  }, [currentEntry.source, currentTimeMs, entryIndex, reviewResultRecorded]);

  useEffect(() => {
    if (currentEntry.source !== "due" || reviewResultRecorded || reviewTimedOut || reviewRemainingSeconds !== 0) {
      return;
    }
    setReviewTimedOut(true);
    setWrongSeen(true);
    setBoardLocked(true);
    recordCurrentReviewResult("wrong", {
      submittedMove: "__timeout__",
      expectedMove: expectedReviewMove(currentPuzzle)
    });
    // The timer state is the trigger; the render-local recorder must not restart the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentEntry.source, currentPuzzle, reviewRemainingSeconds, reviewResultRecorded, reviewTimedOut]);

  useEffect(() => {
    if (!reviewTimedOut) {
      return;
    }
    const timer = setTimeout(() => {
      if (!hasNextScheduledReview) {
        finishReviewSession();
        return;
      }
      goToNextDueReview();
    }, FEEDBACK_SNAPSHOT_MS);
    return () => {
      clearTimeout(timer);
    };
    // Timeout feedback owns one stable snapshot before the Review advances.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryIndex, hasNextScheduledReview, reviewTimedOut]);

  function resetCurrentReview(nextIndex = entryIndex): void {
    const nextState = startReviewPuzzle(entries[nextIndex]);
    setEntryIndex(nextIndex);
    setReviewState(nextState);
    setFeedback(null);
    setLastMove(null);
    setBoardLocked(false);
    setWrongSeen(false);
    setAnalysisEnabled(false);
    setAnalysisFen(null);
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("idle");
    setAnalysisIsRunning(false);
    setAnalysisBackStack([]);
    setAnalysisForwardStack([]);
    setManualBoardFlip(false);
    setReviewResultRecorded(false);
    const now = currentTimeMs();
    setReviewStartedAtMs(now);
    setReviewNowMs(now);
    setReviewTimedOut(false);
    setReviewReplyPromptPhase("choice");
    setReviewReplyStartedAtMs(null);
    setReviewWhatIfVisible(false);
    reviewResultRecordedRef.current = false;
    reviewSuppressedBoardMovesRef.current = [];
  }

  function advanceReview(result: "correct" | "wrong", reviewMove?: { submittedMove: string; expectedMove: string }): void {
    if (onStudyFinished && result === "correct" && !wrongSeen) {
      solvedPersonal.current.add(currentEntry.puzzle.id);
    }
    recordCurrentReviewResult(result, reviewMove);
    if (currentEntry.source !== "due") {
      setBoardLocked(false);
      return;
    }
    goToNextDueReview();
  }

  function goToNextDueReview(): void {
    const nextIndex = entryIndex + 1;
    if (nextIndex >= entries.length) {
      finishReviewSession();
      return;
    }
    resetCurrentReview(nextIndex);
  }

  function finishReviewSession(): void {
    const complete = () => onComplete(currentEntry.source);
    if (!deferBackRelevantTransition("review-session-exit", complete)) {
      complete();
    }
  }

  function recordCurrentReviewResult(result: "correct" | "wrong", reviewMove?: { submittedMove: string; expectedMove: string }): void {
    if (currentEntry.source !== "due") {
      return;
    }
    if (reviewResultRecordedRef.current || reviewResultRecorded) {
      return;
    }
    const completedAt = new Date(currentTimeMs()).toISOString();
    service.recordReviewAttempt({
      puzzleId: currentEntry.puzzle.id,
      mode: currentEntry.mode,
      ratingKey: currentEntry.ratingKey,
      result,
      submittedMove: reviewMove?.submittedMove ?? "__analysis__",
      expectedMove: reviewMove?.expectedMove ?? expectedReviewMove(currentPuzzle),
      startedAt: new Date(reviewStartedAtMs).toISOString(),
      ...(currentPuzzle.kind === "arrow_duel" ? { arrowDuelCandidateOrder: [...currentPuzzle.candidates] } : {})
    }, completedAt);
    reviewResultRecordedRef.current = true;
    onReviewRecorded?.(completedAt);
    setReviewResultRecorded(true);
  }

  function navigateReview(nextIndex: number): void {
    if (!canNavigateReview || nextIndex < 0 || nextIndex >= entries.length) {
      return;
    }
    resetCurrentReview(nextIndex);
  }

  function resetReviewPuzzle(): void {
    if (reviewBoardLocked) {
      return;
    }
    const startingFen = reviewStartingFen(currentEntry);
    resetCurrentReview(entryIndex);
    boardRef.current?.resetBoard(startingFen);
    reviewEntryPreview.replay();
  }

  async function onReviewBoardMove(result: MoveResult): Promise<void> {
    const move = formatUci(result.move);
    if (consumeSuppressedBoardMove(move, reviewSuppressedBoardMovesRef.current)) {
      return;
    }

    if (analysisEnabled) {
      onAnalysisBoardMove(move, result);
      return;
    }

    if (reviewBoardLocked) {
      boardRef.current?.resetBoard(currentFen);
      return;
    }
    const submittedFen = currentFen;
    const submittedMoveFen = fenAfterMove(submittedFen, move);
    if (!submittedMoveFen) {
      boardRef.current?.resetBoard(submittedFen);
      return;
    }
    if (!moveResultMatchesExpectedFen(result, submittedMoveFen)) {
      boardRef.current?.resetBoard(submittedMoveFen);
    }

    if (reviewState.kind === "arrow_duel") {
      await submitReviewArrowMove(move, submittedFen);
      return;
    }
    if (currentEntry.mode === "arrow_duel" && reviewState.kind === "line") {
      await submitReviewArrowFollowUpMove(move, submittedFen);
      return;
    }
    await submitReviewLineMove(move, submittedFen);
  }

  async function submitReviewLineMove(move: string, submittedFen: string): Promise<void> {
    setBoardLocked(true);
    try {
      const result = submitLineMove(reviewState.kind === "line" ? reviewState.line : beginLinePuzzle(currentEntry.puzzle), move);
      if (result.feedback.result === "wrong" || result.feedback.puzzleSolved) {
        recordCurrentReviewResult(
          result.feedback.result === "wrong" || wrongSeen ? "wrong" : "correct",
          {
            submittedMove: result.feedback.submittedMove,
            expectedMove: result.feedback.expectedMove
          }
        );
      }
      playReviewMoveFeedback("user", move, submittedFen);
      setFeedback(result.feedback);
      if (result.feedback.result === "wrong") {
        setWrongSeen(true);
        await sleep(FEEDBACK_SNAPSHOT_MS);
        boardRef.current?.resetBoard(submittedFen);
        setFeedback(null);
        if (currentEntry.source === "due") {
          goToNextDueReview();
          return;
        }
        setBoardLocked(false);
        return;
      }

      if (result.feedback.autoPlayedMoves.length > 0) {
        await sleep(USER_FEEDBACK_BEFORE_AUTO_MS);
        setFeedback(null);
        await animateReviewBoardMoves(result.feedback.autoPlayedMoves, result.state.currentFen);
      }
      setReviewState({ kind: "line", line: result.state });
      if (result.feedback.puzzleSolved) {
        setFeedback(result.feedback);
        await sleep(FEEDBACK_SNAPSHOT_MS);
        advanceReview(wrongSeen ? "wrong" : "correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        return;
      }
      setBoardLocked(false);
    } catch {
      boardRef.current?.resetBoard(submittedFen);
      setBoardLocked(false);
    }
  }

  function applyAnalysisMove(move: string, result?: MoveResult): void {
    const baseFen = analysisFen ?? currentFen;
    const nextFen = fenAfterMove(baseFen, move);
    if (!nextFen) {
      boardRef.current?.resetBoard(baseFen);
      return;
    }
    if (result && !moveResultMatchesExpectedFen(result, nextFen)) {
      boardRef.current?.resetBoard(nextFen);
    }
    setAnalysisBackStack((stack) => [...stack, baseFen]);
    setAnalysisForwardStack([]);
    setAnalysisFen(nextFen);
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("thinking");
    setLastMove(arrowFromTo(move));
  }

  function onAnalysisBoardMove(move: string, result: MoveResult): void {
    applyAnalysisMove(move, result);
  }

  async function playAnalysisCandidateMove(move: string): Promise<void> {
    if (!analysisEnabled || boardLocked) {
      return;
    }
    const parsed = arrowFromTo(move);
    if (!parsed) {
      return;
    }
    const baseFen = analysisFen ?? currentFen;
    if (!fenAfterMove(baseFen, move)) {
      return;
    }

    const board = boardRef.current;
    if (board) {
      await runSuppressedBoardMove(parsed, reviewSuppressedBoardMovesRef, () => board.move({
        from: parsed.from as Square,
        to: parsed.to as Square,
        ...(parsed.promotion ? { promotion: parsed.promotion as PieceSymbol } : {})
      }));
    }

    applyAnalysisMove(move);
  }

  async function submitReviewArrowMove(move: string, submittedFen: string): Promise<void> {
    if (reviewState.kind !== "arrow_duel") {
      boardRef.current?.resetBoard(submittedFen);
      return;
    }
    if (reviewState.duel.phase === "reply") {
      await submitReviewArrowReplyMove(move, submittedFen);
      return;
    }
    if (!isArrowDuelCandidate(reviewState.duel.candidates, move)) {
      boardRef.current?.resetBoard(submittedFen);
      return;
    }
    setBoardLocked(true);
    try {
      const result = submitArrowDuelChoice(reviewState.duel, move, {
        opponentReply: reviewReplyChallengeEnabled
      });
      playReviewMoveFeedback("user", move, submittedFen);
      setFeedback(result.feedback);
      if (result.feedback.result === "correct") {
        if (reviewReplyChallengeEnabled && result.state.phase === "reply_handoff") {
          await stageReviewArrowReplyHandoff(result.state, result.feedback, move, submittedFen);
          return;
        }
        recordCurrentReviewResult("correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        await sleep(FEEDBACK_SNAPSHOT_MS);
        advanceReview("correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        return;
      }

      setWrongSeen(true);
      recordCurrentReviewResult("wrong", {
        submittedMove: result.feedback.submittedMove,
        expectedMove: result.feedback.expectedMove
      });
      await sleep(FEEDBACK_SNAPSHOT_MS);
      if (currentEntry.source === "due") {
        goToNextDueReview();
        return;
      }
      const replyMoves = result.feedback.autoPlayedMoves.slice(1);
      const finalFen = fenAfterMoves(submittedFen, result.feedback.autoPlayedMoves) ?? submittedFen;
      if (replyMoves.length > 0) {
        await animateReviewBoardMoves(replyMoves, finalFen);
        await sleep(FEEDBACK_SNAPSHOT_MS);
      }
      const nextLine = lineStateAfterMoves(currentEntry.puzzle, result.feedback.autoPlayedMoves);
      setReviewState({
        kind: "line",
        line: nextLine,
        arrowDuelLineKind: "punishment"
      });
      if (nextLine.solved) {
        setFeedback({
          ...result.feedback,
          autoPlayedMoves: [],
          currentFen: nextLine.currentFen,
          puzzleSolved: true
        });
        advanceReview("wrong", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        return;
      }
      setFeedback(null);
      setBoardLocked(false);
    } catch {
      boardRef.current?.resetBoard(submittedFen);
      setBoardLocked(false);
    }
  }

  async function stageReviewArrowReplyHandoff(
    handoffState: ArrowDuelState,
    handoffFeedback: PuzzleFeedback,
    submittedMove: string,
    submittedFen: string
  ): Promise<void> {
    await sleep(ARROW_DUEL_CORRECT_CHOICE_FEEDBACK_MS);
    setFeedback(null);
    setReviewWhatIfVisible(true);
    setReviewReplyPromptPhase("reply");
    try {
      const submittedChoice = arrowFromTo(submittedMove);
      boardRef.current?.resetBoard(
        submittedFen,
        submittedChoice
          ? {
              lastMove: null,
              slide: {
                durationMs: ARROW_DUEL_UNDO_ANIMATION_MS,
                from: submittedChoice.to as Square,
                to: submittedChoice.from as Square
              }
            }
          : undefined
      );
      setLastMove(null);
      await sleep(ARROW_DUEL_REPLY_PREPARATION_MS);
      await animateReviewBoardMoves(handoffFeedback.autoPlayedMoves, handoffState.currentFen);
      const replyStartedAt = currentTimeMs();
      setReviewState({
        kind: "arrow_duel",
        duel: { ...handoffState, phase: "reply" }
      });
      setReviewReplyStartedAtMs(replyStartedAt);
      setReviewNowMs(replyStartedAt);
      setBoardLocked(false);
    } finally {
      setReviewWhatIfVisible(false);
    }
  }

  async function submitReviewArrowReplyMove(move: string, submittedFen: string): Promise<void> {
    if (reviewState.kind !== "arrow_duel" || reviewState.duel.phase !== "reply") {
      boardRef.current?.resetBoard(submittedFen);
      return;
    }
    setBoardLocked(true);
    try {
      const result = submitArrowDuelReply(reviewState.duel, move);
      playReviewMoveFeedback("user", move, submittedFen);
      if (result.feedback.result === "wrong") {
        setWrongSeen(true);
        setFeedback(result.feedback);
        recordCurrentReviewResult("wrong", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        await sleep(FEEDBACK_SNAPSHOT_MS);
        if (currentEntry.source === "due") {
          goToNextDueReview();
          return;
        }
        boardRef.current?.resetBoard(submittedFen);
        setFeedback(null);
        setBoardLocked(false);
        return;
      }

      if (currentEntry.source === "due" || currentEntry.puzzle.source === "user_game") {
        setReviewState({
          kind: "arrow_duel",
          duel: result.state
        });
        setFeedback(result.feedback);
        recordCurrentReviewResult("correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        await sleep(FEEDBACK_SNAPSHOT_MS);
        advanceReview("correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        return;
      }

      const continuation = continueArrowDuelReplyLine(currentEntry.puzzle, move);
      const replyEndsBeforeAutoPlay = continuation.feedback.puzzleSolved
        && continuation.feedback.autoPlayedMoves.length === 0;
      setFeedback({
        ...result.feedback,
        puzzleSolved: replyEndsBeforeAutoPlay
      });
      await sleep(FEEDBACK_SNAPSHOT_MS);
      if (replyEndsBeforeAutoPlay) {
        advanceReview("correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        return;
      }

      if (continuation.feedback.autoPlayedMoves.length > 0) {
        setFeedback(null);
        await animateReviewBoardMoves(
          continuation.feedback.autoPlayedMoves,
          continuation.state.currentFen
        );
      }
      setReviewState({
        kind: "line",
        line: continuation.state,
        arrowDuelLineKind: "reply"
      });
      if (continuation.feedback.puzzleSolved) {
        setFeedback({
          ...result.feedback,
          autoPlayedMoves: [],
          currentFen: continuation.state.currentFen,
          puzzleSolved: true
        });
        await sleep(FEEDBACK_SNAPSHOT_MS);
        advanceReview("correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        return;
      }
      setFeedback(null);
      setBoardLocked(false);
    } catch {
      boardRef.current?.resetBoard(submittedFen);
      setBoardLocked(false);
    }
  }

  async function submitReviewArrowFollowUpMove(move: string, submittedFen: string): Promise<void> {
    if (reviewState.kind !== "line") {
      boardRef.current?.resetBoard(submittedFen);
      return;
    }
    setBoardLocked(true);
    try {
      const result = submitArrowDuelFollowUpMove(reviewState.line, move);
      if (result.feedback.result === "wrong" || result.feedback.puzzleSolved) {
        recordCurrentReviewResult("wrong", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
      }
      playReviewMoveFeedback("user", move, submittedFen);
      setFeedback(
        result.feedback.puzzleSolved && result.feedback.autoPlayedMoves.length > 0
          ? { ...result.feedback, puzzleSolved: false }
          : result.feedback
      );
      if (result.feedback.result === "wrong") {
        await sleep(FEEDBACK_SNAPSHOT_MS);
        boardRef.current?.resetBoard(submittedFen);
        setFeedback(null);
        setBoardLocked(false);
        return;
      }

      if (result.feedback.autoPlayedMoves.length > 0) {
        await sleep(USER_FEEDBACK_BEFORE_AUTO_MS);
        setFeedback(null);
        await animateReviewBoardMoves(result.feedback.autoPlayedMoves, result.state.currentFen);
      }
      setReviewState({
        kind: "line",
        line: result.state,
        arrowDuelLineKind: reviewState.arrowDuelLineKind
      });
      if (result.feedback.puzzleSolved) {
        setFeedback(result.feedback);
        await sleep(FEEDBACK_SNAPSHOT_MS);
        advanceReview(wrongSeen ? "wrong" : "correct", {
          submittedMove: result.feedback.submittedMove,
          expectedMove: result.feedback.expectedMove
        });
        return;
      }
      setBoardLocked(false);
    } catch {
      boardRef.current?.resetBoard(submittedFen);
      setBoardLocked(false);
    }
  }

  async function animateReviewBoardMoves(moves: string[], finalFen: string): Promise<void> {
    const parsedMoves = moves.map(arrowFromTo).filter((move): move is BoardMove => Boolean(move));
    if (!boardRef.current || parsedMoves.length === 0) {
      setLastMove(parsedMoves[parsedMoves.length - 1] ?? null);
      boardRef.current?.resetBoard(finalFen);
      return;
    }

    for (const move of parsedMoves) {
      const suppressedMove = boardMoveToUci(move);
      const preMoveFen = boardRef.current!.getState().fen;
      const playedMove = await runSuppressedBoardMove(move, reviewSuppressedBoardMovesRef, () => boardRef.current!.move({
        from: move.from as Square,
        to: move.to as Square,
        ...(move.promotion ? { promotion: move.promotion as PieceSymbol } : {})
      }));
      if (!playedMove) {
        boardRef.current?.resetBoard(finalFen);
      } else {
        playReviewMoveFeedback("opponent", suppressedMove, preMoveFen);
      }
      setLastMove(move);
    }
    // Imperative reply animations can leave the native board's tap-selection
    // state attached to the user's previous destination square. Re-sync only
    // after every reply has settled so the next move starts from a clean input
    // state without interrupting the animation.
    boardRef.current.resetBoard(finalFen);
  }

  function openAnalysis(): void {
    const startingFen = reviewAnalysisStartingFen({ currentPuzzle, feedback });
    recordCurrentReviewResult("wrong");
    setWrongSeen(true);
    setFeedback(null);
    setBoardLocked(false);
    setAnalysisEnabled(true);
    setAnalysisFen(startingFen);
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("thinking");
    setAnalysisBackStack([]);
    setAnalysisForwardStack([]);
    boardRef.current?.resetBoard(startingFen);
  }

  function closeAnalysis(): void {
    setAnalysisEnabled(false);
    setAnalysisFen(null);
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("idle");
    setAnalysisIsRunning(false);
    setAnalysisBackStack([]);
    setAnalysisForwardStack([]);
    boardRef.current?.resetBoard(currentFen);
  }

  function resetAnalysisPosition(): void {
    const startingFen = reviewStartingFen(currentEntry);
    setAnalysisFen(startingFen);
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("thinking");
    setAnalysisBackStack([]);
    setAnalysisForwardStack([]);
    boardRef.current?.resetBoard(startingFen);
  }

  function stepAnalysisForward(): void {
    const nextFen = analysisForwardStack[analysisForwardStack.length - 1];
    if (!nextFen) {
      return;
    }
    const baseFen = analysisFen ?? currentFen;
    setAnalysisForwardStack((stack) => stack.slice(0, -1));
    setAnalysisBackStack((stack) => [...stack, baseFen]);
    setAnalysisFen(nextFen);
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("thinking");
    boardRef.current?.resetBoard(nextFen);
  }

  function stepAnalysisBack(): void {
    const previous = analysisBackStack[analysisBackStack.length - 1];
    if (!previous) {
      return;
    }
    setAnalysisBackStack((stack) => stack.slice(0, -1));
    setAnalysisForwardStack((stack) => [...stack, analysisFen ?? currentFen]);
    setAnalysisFen(previous);
    setEngineAnalysisLines([]);
    setAnalysisEngineStatus("thinking");
    boardRef.current?.resetBoard(previous);
  }

  const reviewContext = currentEntry.source !== "due"
    ? {
        puzzleId: currentEntry.puzzle.id,
        mode: currentEntry.mode,
        ratingKey: currentEntry.ratingKey
      }
    : null;
  const reviewScheduleControlNode = reviewScheduleControlVisible
    && reviewContext
    && (!replayControlsOnly || service.getReviewQueueState(reviewContext)) ? (
    <ReviewScheduleControl
      key={`${currentEntry.puzzle.id}:${currentEntry.mode}:${currentEntry.ratingKey}`}
      actionVisible
      context={reviewContext}
      currentTimeMs={currentTimeMs}
      initiatingAttemptId={currentEntry.source === "history" && currentEntry.attempt?.unclear
        ? currentEntry.attempt.id
        : undefined}
      service={service}
      onReviewChanged={onReviewEnrollmentChanged}
      refreshToken={reviewResultRecorded}
    />
  ) : null;
  const historyUnclearActionNode = (currentEntry.source === "history"
    || (isReplay && currentEntry.source === "session"))
    && currentEntry.attempt?.unclear
    && onAttemptClearUnclear ? (
      <HistoryUnclearAction
        actionKind={isReplay ? "mark_clear" : "clear"}
        onClear={() => onAttemptClearUnclear(currentEntry.attempt!.id)}
      />
    ) : null;
  const hasReviewContextActions = reviewScheduleControlNode !== null || historyUnclearActionNode !== null;
  const hasAnalysisPanelContent = guidedEvalLines.length > 0
    || analysisEnabled
    || currentEntry.source !== "due"
    || reviewResultRecorded;
  const reviewPromptNode = (
    <View
      key="review-prompt"
      style={[
        styles.practicePromptStack,
        {
          width: adaptiveLayout.sessionColumnWidth
        }
      ]}
    >
      {reviewReplyChallengeEnabled
        && currentPuzzle.kind === "arrow_duel"
        && feedback?.puzzleSolved !== true
        && feedback?.result !== "wrong" ? (
        <ArrowDuelReplyChallengePrompt
          currentPuzzle={currentPuzzle}
          explicitReplySideCopy={explicitReplySideCopy}
          frameHeight={adaptiveLayout.promptFrameHeight}
          hideSideGlyph={explicitReplySideCopy && adaptiveLayout.sessionColumnWidth < 240}
          kingPieceSize={kingGlyphSizeForBoard(boardSize)}
          legacyPracticePromptTestIDs
          phase={reviewReplyPromptPhase}
          promptSide={reviewPromptSide}
          replyReady={reviewReplyStartedAtMs !== null}
          replySeconds={reviewReplyRemainingSeconds ?? reviewReplySeconds}
          rootTestID="practice-prompt"
          settingsHint={opponentReplySettingsHint}
          showReplyTimer={currentEntry.source === "due"}
          testIDPrefix="review-arrow-duel"
        />
      ) : (
        <PracticePrompt
          currentPuzzle={currentPuzzle}
          frameHeight={adaptiveLayout.promptFrameHeight}
          kingPieceSize={kingGlyphSizeForBoard(boardSize)}
          mode={currentEntry.mode}
          promptSide={reviewPromptSide}
          solved={feedback?.puzzleSolved === true}
          promptText={
            isArrowDuelFollowUpReview
              ? null
              : undefined
          }
          promptHint={
            hasArrowDuelPunishmentFollowUp
              ? t("review.session.followBlueLine")
              : undefined
          }
          promptHintNumberOfLines={isArrowDuelFollowUpReview ? 2 : undefined}
          reserveDefaultLayout={isArrowDuelFollowUpReview}
        />
      )}
    </View>
  );
  // Session and History Replay page between puzzles from the trailing side of
  // the top bar. The leading side matches its width so the title stays
  // centered, unless that would squeeze the title in a narrow landscape rail.
  const reviewHasPuzzleNavigation = currentEntry.source === "session" || currentEntry.source === "history";
  const reviewHeaderWidth = adaptiveLayout.usesSessionRail
    ? adaptiveLayout.sessionRailWidth
    : adaptiveLayout.contentWidth - UI_PADDING * 2;
  const reviewPairsHeaderSides = reviewHasPuzzleNavigation
    && reviewHeaderWidth >= REVIEW_HEADER_PAIRED_MIN_WIDTH;
  const reviewTimerExpired = reviewRemainingSeconds === 0;
  const reviewHeaderNode = (
    <View key="review-header" style={styles.reviewHeaderRow} testID="review-header">
      <View style={styles.reviewTopNav}>
        <View
          style={[styles.reviewTopNavSide, reviewPairsHeaderSides ? styles.reviewTopNavSidePaired : null]}
          testID="review-header-leading"
        >
          <ReviewCircleButton
            accessibilityLabel={analysisEnabled
              ? t("review.session.closeAnalysisA11y")
              : isReplay ? t("review.session.exitReplayA11y") : t("review.session.exitReviewA11y")}
            icon="close"
            testID="review-exit"
            onPress={analysisEnabled
              ? closeAnalysis
              : () => returnToOwner()}
          />
        </View>
        <View style={styles.editorRowLabel}>
          <AppText
            accessibilityRole="header"
            allowFontScaling={false}
            numberOfLines={1}
            style={[styles.centeredText, headerTextStyles.title]}
            testID="review-title"
            variant="headline"
          >
            {isReplay ? t("common.replay") : t("tabs.review")}
          </AppText>
          <AppText
            allowFontScaling={false}
            numberOfLines={2}
            style={[styles.centeredText, styles.tabularText, headerTextStyles.subtitle]}
            testID="review-progress"
            tone="secondary"
            variant="footnote"
          >
            {reviewProgressPosition} / {reviewProgressTotal} · {modeLabel(currentEntry.mode, locale)}
          </AppText>
          {arePracticeTestControlsEnabled() || isStoreAssetCaptureEnabled() ? (
            <>
              <Text testID="review-current-puzzle-id" style={styles.reviewDueHiddenMetric}>
                {currentEntry.puzzle.id}
              </Text>
              <Text testID="review-current-expected-move" style={styles.reviewDueHiddenMetric}>
                {expectedReviewMove(currentPuzzle)}
              </Text>
              <Text testID="review-board-flipped" style={styles.reviewDueHiddenMetric}>
                {boardFlipped ? "flipped" : "normal"}
              </Text>
              <Text testID="review-board-state" style={styles.reviewDueHiddenMetric}>
                {reviewBoardLocked ? "locked" : "ready"}
              </Text>
            </>
          ) : null}
        </View>
        <View
          style={[
            styles.reviewTopNavSide,
            styles.reviewTopNavSideTrailing,
            reviewHasPuzzleNavigation ? styles.reviewTopNavSidePaired : null
          ]}
          testID="review-header-actions"
        >
          {reviewHasPuzzleNavigation ? (
            <>
              <ReviewCircleButton
                accessibilityLabel={isReplay ? t("review.session.prevReplayA11y") : t("review.session.prevReviewA11y")}
                disabled={!canReviewPrevious}
                icon="chevronLeft"
                testID="review-previous"
                onPress={() => navigateReview(entryIndex - 1)}
              />
              <ReviewCircleButton
                accessibilityLabel={isReplay ? t("review.session.nextReplayA11y") : t("review.session.nextReviewA11y")}
                disabled={!canReviewNext}
                icon="chevronRight"
                testID="review-next"
                onPress={() => navigateReview(entryIndex + 1)}
              />
            </>
          ) : null}
        </View>
      </View>
      <View style={styles.reviewContextStrip} testID="review-context-strip">
        {currentEntry.source === "session" && !isReplay ? (
          <Badge label={t("review.session.sprintReviewBadge")} testID="review-source-pill" tone="neutral" />
        ) : null}
        {currentEntry.puzzle.userGameMeta ? (
          <Pressable
            accessibilityRole={onOpenSourceGame ? "button" : undefined}
            disabled={!onOpenSourceGame}
            onPress={() => {
              const meta = currentEntry.puzzle.userGameMeta;
              if (meta && onOpenSourceGame) {
                onOpenSourceGame(meta.gameId, meta.gamePly);
              }
            }}
            style={({ pressed }) => [
              styles.sourceGameChip,
              pressed && onOpenSourceGame ? styles.sourceGameChipPressed : null
            ]}
            testID="review-open-source-game"
          >
            <AppText tone="accent" variant="caption">
              {isOpeningPuzzleId(currentEntry.puzzle.id)
                ? currentEntry.puzzle.userGameMeta.opponentName
                  ? onOpenSourceGame
                    ? `${currentEntry.puzzle.userGameMeta.opponentName} · ${t("games.puzzles.provenanceMoveOnly", {
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })}`
                    : `${currentEntry.puzzle.userGameMeta.opponentName} · ${t("games.puzzles.moveOnly", {
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })}`
                  : onOpenSourceGame
                    ? t("games.puzzles.provenanceMoveOnly", {
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })
                    : t("games.puzzles.moveOnly", {
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })
                : currentEntry.puzzle.userGameMeta.opponentName
                  ? onOpenSourceGame
                    ? t("games.puzzles.provenanceWithOpponent", {
                        opponent: currentEntry.puzzle.userGameMeta.opponentName,
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })
                    : t("games.puzzles.vsMove", {
                        opponent: currentEntry.puzzle.userGameMeta.opponentName,
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })
                  : onOpenSourceGame
                    ? t("games.puzzles.provenanceMoveOnly", {
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })
                    : t("games.puzzles.moveOnly", {
                        move: currentEntry.puzzle.userGameMeta.gameMoveNumber
                      })}
            </AppText>
          </Pressable>
        ) : null}
        {reviewRemainingSeconds !== null && !reviewReplyPromptActive ? (
          <View style={styles.reviewTimerSlot} testID="review-timer-slot">
            <Text
              allowFontScaling={false}
              numberOfLines={1}
              testID="review-timer"
              style={[
                styles.reviewTimerText,
                headerTextStyles.timer,
                reviewTimerExpired ? styles.reviewTimerTextExpired : null
              ]}
            >
              {reviewTimerExpired ? t("review.session.timeExpired") : formatDuration(reviewRemainingSeconds)}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
  const reviewAnalysisColumnNode = hasAnalysisPanelContent
    || (adaptiveLayout.usesSessionRail && hasReviewContextActions) ? (
      <View
        key="review-analysis-column"
        style={[
          styles.historyPanel,
          adaptiveLayout.usesSessionRail ? styles.reviewAnalysisPanelWide : null,
          adaptiveLayout.usesSessionRail ? { width: adaptiveLayout.sessionRailWidth } : null
        ]}
        testID="review-analysis-column"
      >
        {hasAnalysisPanelContent ? (
          <View style={styles.historyPanel} testID="review-analysis-panel">
            {!analysisEnabled && guidedEvalLines.length > 0 ? (
              <Section rows testID="review-guided-eval-list">
                {guidedEvalLines.map((line, index) => (
                  <View
                    key={`${line.move}-${index}`}
                    style={styles.analysisLineRow}
                    testID={`review-guided-eval-line-${index}`}
                  >
                    <AnalysisLineContent
                      label={localizeAnalysisLineLabel(line.label, locale)}
                      move={formatAnalysisLineMoveLabel(line, index, locale)}
                      score={line.score}
                    />
                  </View>
                ))}
              </Section>
            ) : null}
            {analysisEnabled || currentEntry.source !== "due" || reviewResultRecorded ? (
              <View style={styles.analysisToolbar} testID="review-analysis-toolbar">
                {analysisEnabled ? (
                  <>
                    <View style={styles.analysisToolbarButtons}>
                      <ReviewCircleButton accessibilityLabel={t("review.session.closeAnalysisA11y")} icon="close" testID="review-close-analysis" onPress={closeAnalysis} />
                      <ReviewCircleButton
                        accessibilityLabel={t("review.session.analysisBackA11y")}
                        disabled={!canAnalysisBack}
                        icon="chevronLeft"
                        testID="review-analysis-back"
                        onPress={stepAnalysisBack}
                      />
                      <ReviewCircleButton
                        accessibilityLabel={t("review.session.analysisForwardA11y")}
                        disabled={!canAnalysisForward}
                        icon="chevronRight"
                        testID="review-analysis-forward"
                        onPress={stepAnalysisForward}
                      />
                      <ReviewCircleButton accessibilityLabel={t("review.session.resetAnalysisA11y")} icon="reset" testID="review-analysis-reset" onPress={resetAnalysisPosition} />
                      <ReviewCircleButton accessibilityLabel={t("review.session.flipBoardA11y")} icon="flip" testID="review-analysis-flip" onPress={() => setManualBoardFlip((current) => !current)} />
                    </View>
                    <AppText
                      numberOfLines={1}
                      style={[styles.customConfigValue, styles.tabularText]}
                      testID="review-analysis-engine-status"
                      tone="secondary"
                      variant="footnote"
                    >
                      {analysisEngineLabel}
                    </AppText>
                  </>
                ) : (
                  <>
                    <Button
                      accessibilityLabel={t("review.session.analyzePositionA11y")}
                      icon="search"
                      label={t("common.analysis")}
                      size="compact"
                      testID="review-analysis-button"
                      variant="secondary"
                      onPress={openAnalysis}
                    />
                    {currentEntry.source !== "due" ? (
                      <ReviewCircleButton
                        accessibilityLabel={t("review.session.resetPuzzleA11y")}
                        disabled={reviewBoardLocked}
                        icon="reset"
                        testID="review-reset-puzzle"
                        onPress={resetReviewPuzzle}
                      />
                    ) : null}
                  </>
                )}
              </View>
            ) : null}
            {analysisEnabled ? (
              <>
                {analysisEngineStatus === "error" ? (
                  <Section testID="review-analysis-error">
                    <AppText tone="negative" variant="subheadline">
                      {t("review.session.engineStartError")}
                    </AppText>
                    <Button
                      accessibilityLabel={t("review.session.retryAnalysisA11y")}
                      label={t("review.session.retryAnalysis")}
                      size="compact"
                      testID="review-analysis-retry"
                      variant="secondary"
                      onPress={() => {
                        setAnalysisEngineStatus("thinking");
                        setAnalysisRetryCount((count) => count + 1);
                      }}
                    />
                  </Section>
                ) : null}
                {analysisLines.length > 0 ? (
                  <Section rows testID="review-analysis-lines">
                    {analysisLines.map((line, index) => {
                      const displayLabel = localizeAnalysisLineLabel(line.label, locale);
                      const displayMove = formatAnalysisLineMoveLabel(line, index, locale);
                      return (
                        <Pressable
                          key={`${line.move}-${index}`}
                          accessibilityRole="button"
                          accessibilityLabel={[line.score, displayMove, displayLabel]
                            .filter((part, partIndex, parts) => partIndex < 2 || part !== parts[1])
                            .join(" ")}
                          accessibilityState={{ disabled: !line.move }}
                          disabled={!line.move}
                          style={({ pressed }) => [styles.analysisLineRow, pressed && line.move ? styles.settingsRowPressed : null]}
                          testID={`review-analysis-line-${index}`}
                          onPress={() => {
                            if (line.move) {
                              void playAnalysisCandidateMove(line.move);
                            }
                          }}
                        >
                          <AnalysisLineContent
                            label={displayLabel}
                            move={displayMove}
                            score={line.score}
                          />
                        </Pressable>
                      );
                    })}
                  </Section>
                ) : null}
              </>
            ) : null}
          </View>
        ) : null}
        {adaptiveLayout.usesSessionRail && hasReviewContextActions ? (
          <Section rows testID="review-context-actions-rail">
            {reviewScheduleControlNode}
            {historyUnclearActionNode}
          </Section>
        ) : null}
      </View>
    ) : null;
  const reviewCentersRow = adaptiveLayout.usesSessionRail && adaptiveLayout.sessionCentersRow;

  return (
    <View
      style={[
        styles.historyPanel,
        adaptiveLayout.usesWideContent ? styles.reviewSessionPanelWide : null,
        // Regular landscape Review and Replay centre their board and rail row
        // in the content height, as the live session does. The panel spans
        // the height between the content padding; the row is its only
        // in-flow child in the rail layout.
        reviewCentersRow
          ? {
              justifyContent: "center",
              minHeight: Math.max(0, adaptiveLayout.contentHeight - UI_PADDING * 2)
            }
          : null
      ]}
      testID="review-session"
    >
      <View
        accessible
        accessibilityLabel={feedback
          ? `${feedback.result === "correct" ? t("session.announcement.correct") : t("session.announcement.wrong")}. ${feedback.puzzleSolved
              ? t("session.announcement.puzzleComplete")
              : isReplay ? t("review.session.continueReplay") : t("review.session.continueReview")}`
          : analysisEnabled
            ? t("review.session.announcementAnalysis", {
                status: analysisEngineLabel || t("review.session.announcementReadyLower"),
                sideLabel: sideToMoveAccessibilityLabel(reviewSideToMove, locale),
                lastMoveSuffix: lastMove
                  ? t("review.session.announcementLastMoveSuffix", {
                      from: lastMove.from,
                      to: lastMove.to
                    })
                  : ""
              })
            : t("review.session.announcementPuzzle", {
                title: isReplay ? t("common.replay") : t("tabs.review"),
                current: reviewProgressPosition,
                total: reviewProgressTotal,
                sideLabel: sideToMoveAccessibilityLabel(reviewSideToMove, locale)
              })}
        accessibilityLiveRegion="polite"
        style={styles.accessibilityAnnouncement}
        testID="review-announcement"
      />
      {!adaptiveLayout.usesSessionRail ? reviewHeaderNode : null}

      <AdaptiveBoardStageLayout
        key="review-session-layout"
        board={(
          <View
            key="review-board"
            accessible
            accessibilityLabel={sessionBoardAccessibilityLabel(reviewSideToMove, lastMove)}
            accessibilityRole="image"
            onTouchCancel={() => onBoardTouchActiveChange?.(false)}
            onTouchEnd={() => onBoardTouchActiveChange?.(false)}
            onTouchStart={() => onBoardTouchActiveChange?.(true)}
            testID="review-board"
            style={boardSurfaceFrameStyle(appTheme, boardSize)}
          >
            <InteractiveBoardSurface
              arrowDuelWhatIf={reviewWhatIfVisible
                ? {
                    detail: reviewWhatIfDetail,
                    optionalSettingsHint: opponentReplySettingsHint,
                    testIDPrefix: "review-arrow-duel",
                    title: explicitReplySideCopy
                      ? t("session.prompt.arrowDuelReplyTitle", { side: moveSideDisplayName(reviewPromptSide, locale) })
                      : undefined,
                    titleSide: explicitReplySideCopy ? reviewPromptSide : undefined
                  }
                : undefined}
              blocksExternalGesture={boardBlocksExternalGesture}
              boardRef={boardRef}
              boardSize={boardSize}
              chessboardKey={`${currentEntry.puzzle.id}-${entryIndex}`}
              draggableColor={boardDraggableColor}
              durations={{ move: BOARD_MOVE_ANIMATION_MS }}
              fen={displayFen}
              flipped={boardFlipped}
              gestureEnabled={boardGestureEnabled}
              inputBlocked={!boardGestureEnabled}
              lastMove={lastMove && !feedback
                ? {
                    move: lastMove,
                    testID: "review-last-move-overlay"
                  }
                : undefined}
              onIllegalMove={() => {
                boardRef.current?.resetBoard(displayFen);
              }}
              onMove={(result) => {
                void onReviewBoardMove(result);
              }}
              showMoveFeedback={Boolean(feedbackMove)}
              spriteSource={pieceSprite}
              squareHighlights={reviewBoardSquareTints}
              timeoutOverlay={reviewTimedOut
                ? {
                    accessible: true,
                    accessibilityLabel: t("session.timedOut"),
                    testID: "review-puzzle-timeout-overlay",
                    title: t("session.timedOut"),
                    titleVariant: "review"
                  }
                : undefined}
            >
              {reviewState.kind === "arrow_duel"
                && reviewState.duel.phase === "choice"
                && reviewReplyPromptPhase === "choice"
                && !feedback
                && !analysisEnabled ? (
                <ArrowCandidateOverlay
                  boardSize={boardSize}
                  flipped={boardFlipped}
                  candidates={reviewState.duel.candidates}
                  testID="review-arrow-duel-candidate-overlay"
                />
              ) : null}
              {analysisEnabled ? (
                <AnalysisArrowOverlay
                  boardSize={boardSize}
                  flipped={boardFlipped}
                  lines={analysisLines}
                  blunderMove={analysisBlunderMove}
                />
              ) : null}
              {guidedReviewMove ? (
                <GuidedMoveOverlay
                  boardSize={boardSize}
                  flipped={boardFlipped}
                  move={guidedReviewMove}
                />
              ) : null}
            </InteractiveBoardSurface>
          </View>
        )}
        boardSize={boardSize}
        centerRailContent={reviewCentersRow}
        packedRowWidth={adaptiveLayout.sessionPackedRowWidth}
        railBoardLaneTestID="review-session-board-lane"
        railContent={(
          <>
            {reviewHeaderNode}
            {reviewPromptNode}
            {analysisEnabled && reviewCuratedThemes.length > 0 ? (
              <View
                key="review-theme-catalog"
                style={[
                  styles.reviewThemeCatalogRail,
                  { width: adaptiveLayout.sessionRailWidth }
                ]}
                testID="review-theme-catalog"
              >
                <ThemeTagRail centered testID="review-theme-rail" themes={reviewCuratedThemes} />
              </View>
            ) : null}
            {reviewAnalysisColumnNode}
          </>
        )}
        railContentCompact
        railContentTestID="review-session-control-rail-content"
        railGap={adaptiveLayout.sessionRailGap}
        railLayoutTestID="review-session-adaptive-layout"
        railScrollTestID="review-session-control-rail"
        railWidth={adaptiveLayout.sessionRailWidth}
        stackedAboveBoard={reviewPromptNode}
        stackedBelowBoard={analysisEnabled && reviewCuratedThemes.length > 0 ? (
          <View
            key="review-theme-catalog"
            style={[styles.reviewThemeCatalogRail, { width: boardSize }]}
            testID="review-theme-catalog"
          >
            <ThemeTagRail centered testID="review-theme-rail" themes={reviewCuratedThemes} />
          </View>
        ) : null}
        stackedBoardLaneStyle={styles.reviewBoardLane}
        stackedBoardLaneTestID="review-board-lane"
        stackedLayoutStyle={styles.historyPanel}
        stackedLayoutTestID="review-session-stacked-layout"
        stackedSiblingAfterBoardLane={
          adaptiveLayout.isRegularWidth && reviewAnalysisColumnNode ? (
            <View style={{ alignSelf: "center", maxWidth: "100%", width: boardSize }}>
              {reviewAnalysisColumnNode}
            </View>
          ) : (
            reviewAnalysisColumnNode
          )
        }
        usesRail={adaptiveLayout.usesSessionRail}
      />
      {!adaptiveLayout.usesSessionRail && hasReviewContextActions ? (
        <View
          style={
            adaptiveLayout.isRegularWidth
              ? { alignSelf: "center", maxWidth: "100%", width: boardSize }
              : undefined
          }
        >
          <Section rows testID="review-context-actions-bottom">
            {reviewScheduleControlNode}
            {historyUnclearActionNode}
          </Section>
        </View>
      ) : null}
    </View>
  );
}

// A 44-pt circular navigation or board-tool button with a symbol glyph, as in
// the Sprint Result and Survival top bars. Glyphs keep their size so they stay
// inside the circle at every text size.
function ReviewCircleButton({
  accessibilityLabel,
  disabled = false,
  icon,
  testID,
  onPress
}: {
  accessibilityLabel: string;
  disabled?: boolean;
  icon: IconName;
  testID: string;
  onPress: () => void;
}): React.JSX.Element {
  const styles = useStyles();
  const appTheme = useTheme();
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      hitSlop={4}
      style={({ pressed }) => [
        styles.circleButton,
        pressed && !disabled ? styles.pressed : null,
        disabled ? styles.disabledButton : null
      ]}
      testID={testID}
      onPress={onPress}
    >
      <Icon color={appTheme.colors.accent.s600} name={icon} size={17} weight="semibold" />
    </Pressable>
  );
}

// One engine line: the evaluation first, then the numbered move, then its
// label. A current-position line already names the position in the move slot,
// so its matching label is not repeated; a terminal result (such as Checkmate)
// keeps the label.
function AnalysisLineContent({
  label,
  move,
  score
}: {
  label: string;
  move: string;
  score: string;
}): React.JSX.Element {
  const styles = useStyles();
  const { fontScale } = usePracticeViewport();
  const stacked = (fontScale ?? 1) >= 1.5;
  if (stacked) {
    return (
      <View style={styles.analysisLineStacked}>
        <View style={styles.analysisLineStackedPrimary}>
          <AppText style={[styles.analysisEvalTextStacked, styles.tabularText]} variant="headline">{score}</AppText>
          <AppText style={styles.analysisMoveTextStacked} variant="headline">{move}</AppText>
        </View>
        {label === move ? null : (
          <AppText tone="secondary" variant="footnote">{label}</AppText>
        )}
      </View>
    );
  }
  return (
    <>
      <AppText numberOfLines={1} style={[styles.analysisEvalText, styles.tabularText]} variant="headline">{score}</AppText>
      <AppText numberOfLines={1} style={styles.analysisMoveText} variant="headline">{move}</AppText>
      {label === move ? null : (
        <AppText numberOfLines={1} style={styles.customConfigValue} tone="secondary" variant="footnote">{label}</AppText>
      )}
    </>
  );
}

// A grouped row: a leading tile, the row's copy, and a trailing text action
// that moves below the copy when both do not fit on one line, and always at
// large text sizes.
const ActionRowStackedContext = createContext(false);

// The copy column of a ReviewActionRow; it spans the row when the row stacks.
function ActionRowCopy({ children }: React.PropsWithChildren): React.JSX.Element {
  const styles = useStyles();
  const stacked = useContext(ActionRowStackedContext);
  return <View style={[styles.actionRowCopy, stacked ? styles.actionRowCopyStacked : null]}>{children}</View>;
}

function ReviewActionRow({
  accessibilityLabel,
  children,
  icon,
  iconTone,
  testID
}: React.PropsWithChildren<{
  accessibilityLabel?: string;
  icon: IconName;
  iconTone: "accent" | "warning";
  testID: string;
}>): React.JSX.Element {
  const styles = useStyles();
  const rowStyle = useListRowStyle();
  const { fontScale } = usePracticeViewport();
  const stacked = fontScale >= REVIEW_ACTION_ROW_STACKED_TEXT_SCALE;
  return (
    <View accessibilityLabel={accessibilityLabel} style={rowStyle} testID={testID}>
      <IconTile name={icon} tone={iconTone} />
      <View
        style={[styles.actionRowContent, stacked ? styles.actionRowContentStacked : null]}
        testID={`${testID}-content`}
      >
        <ActionRowStackedContext.Provider value={stacked}>{children}</ActionRowStackedContext.Provider>
      </View>
    </View>
  );
}

function RowTextAction({
  accessibilityLabel,
  destructive = false,
  label,
  testID,
  onPress
}: {
  accessibilityLabel: string;
  destructive?: boolean;
  label: string;
  testID: string;
  onPress: () => void;
}): React.JSX.Element {
  return (
    <Button
      accessibilityLabel={accessibilityLabel}
      label={label}
      size="compact"
      testID={testID}
      variant={destructive ? "destructive" : "secondary"}
      onPress={onPress}
    />
  );
}

function ReviewScheduleControl({
  actionVisible = true,
  context,
  currentTimeMs,
  initiatingAttemptId,
  onReviewChanged,
  onRemoved,
  refreshToken,
  service
}: {
  actionVisible?: boolean;
  context: ReviewContext;
  currentTimeMs: () => number;
  initiatingAttemptId?: string;
  onReviewChanged?: (clearedAttemptId?: string) => void;
  onRemoved?: () => void;
  refreshToken?: unknown;
  service: PracticeService;
}): React.JSX.Element {
  const styles = useStyles();
  const { locale, t } = useTranslation();
  const contextKey = `${context.puzzleId}\u0000${context.mode}\u0000${context.ratingKey}`;
  const [review, setReview] = useState<ReviewQueueState | undefined>(() => service.getReviewQueueState(context));
  const [confirmationVisible, setConfirmationVisible] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    setReview(service.getReviewQueueState(context));
    setConfirmationVisible(false);
    setFailure(null);
    // contextKey is the stable exact-context identity for this control.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextKey, refreshToken, service]);

  function addToReview(): void {
    setFailure(null);
    try {
      const enrolled = service.enrollReview(
        context,
        new Date(currentTimeMs()).toISOString(),
        initiatingAttemptId
      );
      setReview(enrolled);
      onReviewChanged?.(initiatingAttemptId);
    } catch {
      setFailure(t("review.addError"));
    }
  }

  function confirmRemoval(): void {
    setFailure(null);
    try {
      service.removeReview(context, new Date(currentTimeMs()).toISOString());
      setReview(undefined);
      setConfirmationVisible(false);
      onReviewChanged?.();
      onRemoved?.();
    } catch {
      setFailure(t("review.removeError"));
    }
  }

  return (
    <ReviewActionRow icon="clock" iconTone="accent" testID="review-schedule-control">
      <ActionRowCopy>
        <AppText testID="review-schedule-state" variant="headline">
          {review ? formatReviewDueLabelForLocale(review, currentTimeMs(), locale) : t("review.notScheduled")}
        </AppText>
        {failure ? (
          <AppText testID="review-schedule-error" tone="negative" variant="footnote">{failure}</AppText>
        ) : null}
      </ActionRowCopy>
      {actionVisible ? (
        <>
          <RowTextAction
            accessibilityLabel={review ? t("review.removeFromReviewA11y") : t("review.addToReviewA11y")}
            destructive={review !== undefined}
            label={review ? t("review.removeFromReview") : t("review.addToReview")}
            testID={review ? "review-schedule-remove" : "review-schedule-add"}
            onPress={review ? () => setConfirmationVisible(true) : addToReview}
          />
          <AppModal
            animationType="fade"
            onRequestClose={() => setConfirmationVisible(false)}
            transparent
            visible={confirmationVisible}
          >
            <SafeAreaModalBackdrop style={styles.accessibleMoveModalBackdrop}>
              <ScrollView
                accessibilityViewIsModal
                contentContainerStyle={styles.reviewScheduleConfirmationContent}
                style={styles.reviewScheduleConfirmation}
                testID="review-schedule-removal-confirmation"
              >
                <AppText accessibilityRole="header" variant="title">{t("review.removeModalTitle")}</AppText>
                <AppText tone="secondary" variant="body">
                  {t("review.removeModalBody")}
                </AppText>
                {failure ? <AppText tone="negative" variant="footnote">{failure}</AppText> : null}
                <View style={styles.feedbackHandoffActions}>
                  <Button
                    accessibilityLabel={t("review.removeConfirmA11y")}
                    label={t("review.removeFromReview")}
                    stretch
                    testID="review-schedule-removal-confirm"
                    variant="destructive"
                    onPress={confirmRemoval}
                  />
                  <Button
                    accessibilityLabel={t("review.removeCancelA11y")}
                    label={t("common.cancel")}
                    stretch
                    testID="review-schedule-removal-cancel"
                    variant="secondary"
                    onPress={() => {
                      setConfirmationVisible(false);
                      setFailure(null);
                    }}
                  />
                </View>
              </ScrollView>
            </SafeAreaModalBackdrop>
          </AppModal>
        </>
      ) : null}
    </ReviewActionRow>
  );
}

export function HistoryAttemptReplayUnavailable({
  adaptiveLayout,
  attempt,
  currentTimeMs,
  onClearUnclear,
  onReviewChanged,
  onReturn,
  replayAvailability,
  service
}: {
  adaptiveLayout: AdaptiveLayout;
  attempt: HistoryAttemptView;
  currentTimeMs: () => number;
  onClearUnclear: () => void;
  onReviewChanged: (clearedAttemptId?: string) => void;
  onReturn: () => void;
  replayAvailability: Extract<HistoryAttemptReplayAvailability, { status: "unavailable" }>;
  service: PracticeService;
}): React.JSX.Element {
  const styles = useStyles();
  const { locale, t } = useTranslation();
  const headerTextStyles = useReviewHeaderTextStyles();
  const reviewContext = reviewContextForHistoryAttempt(attempt);
  return (
    <View
      style={[styles.historyPanel, adaptiveLayout.usesWideContent ? styles.reviewSessionPanelWide : null]}
      testID="review-session"
    >
      <View style={styles.reviewHeaderRow}>
        <View style={styles.reviewTopNav}>
          <View style={styles.reviewTopNavSide}>
            <ReviewCircleButton accessibilityLabel={t("review.session.exitReplayA11y")} icon="close" testID="review-exit" onPress={onReturn} />
          </View>
          <View style={styles.editorRowLabel}>
            <AppText
              accessibilityRole="header"
              allowFontScaling={false}
              numberOfLines={1}
              style={[styles.centeredText, headerTextStyles.title]}
              testID="review-title"
              variant="headline"
            >
              {t("common.replay")}
            </AppText>
            <AppText
              allowFontScaling={false}
              style={[styles.centeredText, headerTextStyles.subtitle]}
              tone="secondary"
              variant="footnote"
            >
              {t("review.session.replayUnavailable")}
            </AppText>
          </View>
          <View style={[styles.reviewTopNavSide, styles.reviewTopNavSideTrailing]} />
        </View>
      </View>
      <Section>
        <View style={styles.unavailableMessage}>
          <IconTile name="warning" tone="warning" />
          <AppText style={styles.unavailableMessageText} testID="history-replay-unavailable" variant="body">
            {historyReplayUnavailableMessage(replayAvailability, locale)}
          </AppText>
        </View>
      </Section>
      {reviewContext || attempt.unclear ? (
        <Section rows>
          {reviewContext ? (
            <ReviewScheduleControl
              context={reviewContext}
              currentTimeMs={currentTimeMs}
              initiatingAttemptId={attempt.unclear ? attempt.id : undefined}
              onReviewChanged={onReviewChanged}
              service={service}
            />
          ) : null}
          {attempt.unclear ? <HistoryUnclearAction onClear={onClearUnclear} /> : null}
        </Section>
      ) : null}
    </View>
  );
}

function HistoryUnclearAction({
  actionKind = "clear",
  onClear
}: {
  actionKind?: "clear" | "mark_clear";
  onClear: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <ReviewActionRow
      accessibilityLabel={t("review.session.unclearA11y")}
      icon="help"
      iconTone="warning"
      testID="history-attempt-unclear"
    >
      <ActionRowCopy>
        <AppText variant="headline">{t("review.session.unclearTitle")}</AppText>
      </ActionRowCopy>
      <RowTextAction
        accessibilityLabel={actionKind === "mark_clear"
          ? t("review.session.markClearA11y")
          : t("review.session.clearUnclearA11y")}
        label={actionKind === "mark_clear" ? t("review.session.markClear") : t("common.clear")}
        testID="history-attempt-clear-unclear"
        onPress={onClear}
      />
    </ReviewActionRow>
  );
}

function reviewContextForHistoryAttempt(attempt: AttemptEvent | HistoryAttemptView): ReviewContext | null {
  const detail = normalizeHistoryAttemptDetail(attempt);
  return detail.mode && detail.ratingKey && attempt.puzzleId
    ? { puzzleId: attempt.puzzleId, mode: detail.mode, ratingKey: detail.ratingKey }
    : null;
}

function historyReplayUnavailableMessage(
  replayAvailability: Extract<HistoryAttemptReplayAvailability, { status: "unavailable" }>,
  locale: SupportedLocale
): string {
  return replayAvailability.reason === "arrow-candidates-unavailable"
    ? translate(locale, "review.session.unavailable.arrowCandidates")
    : replayAvailability.reason === "puzzle-unavailable"
      ? translate(locale, "review.session.unavailable.puzzleMissing")
      : translate(locale, "review.session.unavailable.invalidContext");
}

function localizeAnalysisLineLabel(
  label: ReviewAnalysisLine["label"],
  locale: SupportedLocale
): string {
  if (label === "Current position") {
    return translate(locale, "review.session.currentPosition");
  }
  if (label === "Top move") {
    return translate(locale, "review.session.topMove");
  }
  if (label === "Candidate") {
    return translate(locale, "review.session.candidate");
  }
  return label;
}

function formatAnalysisLineMoveLabel(
  line: ReviewAnalysisLine,
  index: number,
  locale: SupportedLocale
): string {
  if (line.label === "Current position") {
    return line.san === "Current position"
      ? translate(locale, "review.session.currentPosition")
      : line.san;
  }
  return `${index + 1}. ${line.san}`;
}

function formatGuidedCurrentEvalLine(
  line: ReviewAnalysisLine,
  isWaitingForStockfish: boolean,
  status: AnalysisEngineStatus,
  locale: SupportedLocale
): ReviewAnalysisLine {
  if (!isWaitingForStockfish || line.score !== "eval --") {
    return line;
  }
  if (status === "fallback") {
    return { ...line, score: translate(locale, "review.session.noStockfishShort") };
  }
  if (status === "error") {
    return { ...line, score: translate(locale, "review.session.stockfishErrorShort") };
  }
  return { ...line, score: "..." };
}

function isTerminalPosition(fen: string): boolean {
  try {
    return new Chess(fen).isGameOver();
  } catch {
    return false;
  }
}

function AnalysisArrowOverlay({
  boardSize,
  flipped,
  lines,
  blunderMove
}: {
  boardSize: number;
  flipped: boolean;
  lines: ReviewAnalysisLine[];
  blunderMove?: string;
}): React.JSX.Element {
  const styles = useStyles();
  const appTheme = useTheme();
  const squareSize = boardSize / 8;
  const arrows = [
    ...lines.slice(0, 1).map((line) => ({ move: line.move, stroke: appTheme.colors.positive.s600, opacity: 0.72, selected: true })),
    ...(blunderMove ? [{ move: blunderMove, stroke: appTheme.colors.danger.s600, opacity: 0.68, selected: false }] : [])
  ];

  return (
    <View style={[styles.arrowLayer, { width: boardSize, height: boardSize }]} pointerEvents="none" testID="analysis-arrow-overlay">
      {arrows.map((arrow) => {
        const from = arrowFromTo(arrow.move);
        if (!from) {
          return null;
        }
        return (
          <ArrowHint
            key={`${arrow.move}-${arrow.stroke}`}
            boardSize={boardSize}
            squareSize={squareSize}
            flipped={flipped}
            move={arrow.move}
            stroke={arrow.stroke}
            opacity={arrow.opacity}
            selected={arrow.selected}
            from={from}
          />
        );
      })}
    </View>
  );
}

function GuidedMoveOverlay({
  boardSize,
  flipped,
  move
}: {
  boardSize: number;
  flipped: boolean;
  move: string;
}): React.JSX.Element {
  const styles = useStyles();
  const appTheme = useTheme();
  const squareSize = boardSize / 8;
  const from = arrowFromTo(move);
  return (
    <View style={[styles.arrowLayer, { width: boardSize, height: boardSize }]} pointerEvents="none" testID="review-guided-move-overlay">
      {from ? (
        <ArrowHint
          boardSize={boardSize}
          squareSize={squareSize}
          flipped={flipped}
          move={move}
          stroke={appTheme.colors.accent.s600}
          opacity={0.7}
          selected
          from={from}
        />
      ) : null}
    </View>
  );
}

function startReviewPuzzle(entry: ReviewEntry | undefined): ReviewPuzzleState {
  if (!entry) {
    throw new Error("Cannot start an empty review session");
  }
  if (entry.mode === "arrow_duel") {
    const candidateOrder = reviewEntryArrowDuelCandidateOrder(entry);
    return {
      kind: "arrow_duel",
      duel: beginArrowDuelPuzzle(
        entry.puzzle,
        candidateOrder === undefined ? 0 : { candidateOrder }
      )
    };
  }
  return { kind: "line", line: beginLinePuzzle(entry.puzzle) };
}

function reviewEntryArrowDuelCandidateOrder(entry: ReviewEntry): string[] | undefined {
  return entry.attempt?.arrowDuelCandidateOrder;
}

function lineStateAfterMoves(puzzle: Puzzle, moves: string[]): PuzzleLineState {
  const playedMoves = moves.map(normalizeUci);
  return {
    kind: "line",
    puzzle,
    currentFen: applyMovesToFen(puzzle.initialFen, playedMoves),
    playedMoves,
    cursor: playedMoves.length,
    autoPlayedMoves: [],
    solved: playedMoves.length >= puzzle.solutionMoves.length
  };
}

function reviewStartingFen(entry: ReviewEntry): string {
  return currentReviewPuzzleState(startReviewPuzzle(entry)).currentFen;
}

function currentReviewPuzzleState(state: ReviewPuzzleState): CurrentPuzzleState {
  if (state.kind === "arrow_duel") {
    return state.duel;
  }
  return state.line;
}

function expectedReviewMove(state: CurrentPuzzleState): string {
  if (state.kind === "arrow_duel") {
    return state.phase === "reply"
      ? state.puzzle.solutionMoves[1] ?? state.correctMove
      : state.correctMove;
  }
  return currentExpectedMove(state) ?? "";
}

function perPuzzleSecondsForReviewEntry(entry: ReviewEntry): number {
  const fromRatingKey = entry.ratingKey.match(/\/(\d+)$/)?.[1];
  if (fromRatingKey) {
    return Number(fromRatingKey) * 2;
  }
  return defaultSprintConfig(entry.mode).perPuzzleSeconds * 2;
}

const useStyles = makeStyles((theme) => ({
  ...pickPracticeStyles(theme, ["accessibleMoveModalBackdrop", "customConfigValue", "editorRowLabel", "feedbackHandoffActions", "historyPanel", "reviewDueHiddenMetric", "settingsRowPressed"]),
  accessibilityAnnouncement: {
    height: 1,
    left: -10000,
    opacity: 0.01,
    position: "absolute",
    top: 0,
    width: 1
  },
  practicePromptStack: {
    alignSelf: "center",
    gap: 6
  },
  circleButton: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderRadius: theme.shape.capsule,
    height: theme.metrics.minTarget,
    justifyContent: "center",
    width: theme.metrics.minTarget
  },
  pressed: {
    opacity: 0.7
  },
  disabledButton: {
    opacity: 0.4
  },
  centeredText: {
    textAlign: "center"
  },
  tabularText: {
    fontVariant: ["tabular-nums"]
  },
  reviewSessionPanelWide: {
    alignSelf: "center",
    width: "100%"
  },
  reviewHeaderRow: {
    gap: theme.spacing.group
  },
  reviewTopNav: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing.inline
  },
  // The leading and trailing groups share one width so the title stays
  // centered: one button wide, or two when Replay pages between puzzles.
  reviewTopNavSide: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing.inline,
    width: theme.metrics.minTarget
  },
  reviewTopNavSidePaired: {
    width: theme.metrics.minTarget * 2 + theme.spacing.inline
  },
  reviewTopNavSideTrailing: {
    justifyContent: "flex-end"
  },
  reviewContextStrip: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing.group,
    justifyContent: "center"
  },
  sourceGameChip: {
    backgroundColor: theme.colors.accent.s50,
    borderColor: theme.colors.accent.s200,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4
  },
  sourceGameChipPressed: {
    opacity: 0.72
  },
  // The countdown keeps one width as its digits change, so the strip and
  // the board below never shift.
  reviewTimerSlot: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: 78
  },
  reviewTimerText: {
    ...theme.typography.numeral,
    color: theme.colors.text.primary,
    textAlign: "center"
  },
  reviewTimerTextExpired: {
    color: theme.colors.danger.s600
  },
  reviewThemeCatalogRail: {
    alignItems: "center",
    marginTop: 8,
    maxWidth: "100%",
    minWidth: 0,
  },
  reviewBoardLane: {
    alignItems: "center",
    flex: 1,
    gap: theme.spacing.row,
    justifyContent: "center",
    minWidth: 0
  },
  reviewAnalysisPanelWide: {
    flexGrow: 0,
    flexShrink: 0
  },
  analysisToolbar: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing.inline
  },
  analysisToolbarButtons: {
    flexDirection: "row",
    gap: theme.spacing.inline
  },
  // Engine lines are compact single-line rows that still meet the 44 pt
  // target.
  analysisLineRow: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    flexDirection: "row",
    gap: theme.spacing.row,
    minHeight: theme.metrics.minTarget,
    paddingHorizontal: 16,
    paddingVertical: 8
  },
  analysisEvalText: {
    minWidth: 52
  },
  analysisMoveText: {
    flexShrink: 1
  },
  analysisLineStacked: {
    flex: 1,
    gap: 2,
    minWidth: 0
  },
  analysisLineStackedPrimary: {
    alignItems: "baseline",
    columnGap: theme.spacing.row,
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 2
  },
  analysisEvalTextStacked: {
    flexShrink: 0
  },
  analysisMoveTextStacked: {
    flexShrink: 1
  },
  actionRowContent: {
    alignItems: "center",
    columnGap: theme.spacing.row,
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    minWidth: 0
  },
  actionRowContentStacked: {
    alignItems: "flex-start",
    flexDirection: "column",
    flexWrap: "nowrap"
  },
  actionRowCopyStacked: {
    alignSelf: "stretch",
    flexBasis: "auto",
    flexGrow: 0,
    minWidth: 0
  },
  // The copy never narrows below a short word, so a row that cannot fit both
  // wraps its action instead of breaking the copy letter by letter.
  actionRowCopy: {
    flexBasis: 100,
    flexGrow: 1,
    flexShrink: 1,
    gap: 2,
    minWidth: 96
  },
  unavailableMessage: {
    alignItems: "center",
    flexDirection: "row",
    gap: theme.spacing.row
  },
  unavailableMessageText: {
    flex: 1,
    flexShrink: 1
  },
  reviewScheduleConfirmation: {
    // The floating sheet surface, as in the What's New sheet: white in light,
    // #2C2C2E in dark, so it separates from the dimmed screen without an edge.
    backgroundColor: theme.colors.surfaceFloating,
    borderRadius: theme.shape.sheet,
    flexGrow: 0,
    flexShrink: 1,
    maxWidth: 430,
    width: "100%"
  },
  reviewScheduleConfirmationContent: {
    gap: theme.spacing.row,
    padding: 24
  },
  arrowLayer: {
    position: "absolute",
    top: 0,
    left: 0
  },
}));
