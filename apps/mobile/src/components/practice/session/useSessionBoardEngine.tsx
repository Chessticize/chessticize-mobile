import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction
} from "react";
import type { ChessboardRef, MoveResult } from "react-native-chessboard";
import type { Move, PieceSymbol, Square } from "chess.js";
import {
  arrowDuelReplyCuePresentationFor,
  DEFAULT_OPPONENT_REPLY_SECONDS,
  isAwaitingArrowDuelReplyHandoff,
  isPremoveEnabled,
  isUnclearAttemptEligible,
  OPPONENT_REPLY_MAX_SECONDS,
  OPPONENT_REPLY_MIN_SECONDS,
  supportsArrowDuelOpponentReply,
  type ArrowDuelState,
  type AttemptEvent,
  type CurrentPuzzleState,
  type PremoveMode,
  type PuzzleFeedback,
  type SprintState,
  type SupportedLocale
} from "../../../../../../packages/core/src/index.ts";
import type { PracticeService } from "../../../../../../packages/storage/src/practice-service.ts";
import {
  decidePremoveQueue,
  fenAfterMove,
  planPremoveReplay,
  type BoardInputLockMode
} from "../../../backend/premove.ts";
import { getActiveLocale, translate, type TranslateFn } from "../../../i18n/index.ts";
import type { MoveFeedbackActor } from "../../../platform/moveFeedback.ts";
import type { Theme } from "../../../theme/index.ts";
import type {
  ArrowDuelReplyChallengeDesignPreview,
  ArrowDuelReplyChallengePhase,
  ArrowDuelReplyChallengePreviewTransition
} from "../../arrowDuelReplyChallengePreview.ts";
import {
  consumeSuppressedBoardMove,
  runCancelableSuppressedBoardMove
} from "../../boardMoveSuppression.ts";
import { puzzleEntryPreviewPlan } from "../../puzzleEntryPreview.ts";
import { usePuzzleEntryPreview } from "../../usePuzzleEntryPreview.ts";
import type { PracticeDebugTraceEvent } from "../../PracticePocScreen.tsx";
import {
  arrowFromTo,
  formatUci,
  isArrowDuelCandidate,
  moveResultMatchesExpectedFen,
  type BoardMove
} from "../shared/boardMove.ts";
import { oppositeMoveSide, sideToMove } from "../shared/moveSide.ts";
import {
  errorMessage,
  sleep,
  type SessionFeedback
} from "../shared/practiceUtils.ts";
import {
  ARROW_DUEL_CORRECT_CHOICE_FEEDBACK_MS,
  ARROW_DUEL_REPLY_PREPARATION_MS,
  ARROW_DUEL_UNDO_ANIMATION_MS,
  FEEDBACK_SNAPSHOT_MS,
  USER_FEEDBACK_BEFORE_AUTO_MS
} from "../shared/sessionTiming.ts";
import {
  moveFeedbackTint,
  useBoardMoveSquareTints
} from "./boardOverlays.tsx";
import type { PreviousAttemptNoticeReason } from "./PracticePrompt.tsx";

type BoardResetSlide = BoardMove & {
  durationMs?: number;
};

type BoardMoveContext = {
  puzzleId: string | null;
};

type PendingPremove = {
  puzzleId: string;
  move: string;
  // Set when the board already validated and applied the move internally (it
  // arrived through onMove while locked). Replay must re-dispatch this stored
  // result instead of playing the move on the board a second time.
  result: MoveResult | null;
  context: BoardMoveContext;
};

type FeedbackBoardSnapshot = {
  boardFen: string;
  currentPuzzle: CurrentPuzzleState;
  elapsedSeconds?: number;
  feedback: PuzzleFeedback | null;
  kind: "feedback" | "timed_out";
  puzzleId: string;
};

const RESUME_AWAITING_ARROW_DUEL_REPLY_HANDOFF_REASON =
  "resume-awaiting-arrow-duel-reply-handoff";

export type UnclearPromptState = {
  attemptId: string;
  marked: boolean;
  puzzleId: string;
  question: string;
};

export type PreviousAttemptNoticeState = {
  attemptId: string;
  puzzleId: string;
  reason: PreviousAttemptNoticeReason;
};

export function previousAttemptNoticeFor(
  attempt: AttemptEvent | null | undefined,
  sprintStatus: SprintState["status"]
): PreviousAttemptNoticeState | null {
  if (!attempt || sprintStatus !== "active") {
    return null;
  }
  if (attempt.result === "timed_out" || attempt.result === "wrong") {
    return {
      attemptId: attempt.id,
      puzzleId: attempt.puzzleId,
      reason: attempt.result
    };
  }
  return attempt.result === "correct"
    && attempt.timingStatus === "slow"
    && attempt.unclear === true
    ? {
        attemptId: attempt.id,
        puzzleId: attempt.puzzleId,
        reason: "slow"
      }
    : null;
}

export function incompleteUnclearPromptFor(
  attempt: Pick<AttemptEvent, "id" | "puzzleId" | "result" | "unclear"> | null | undefined,
  locale: SupportedLocale = getActiveLocale()
): UnclearPromptState | null {
  return attempt?.result === "incomplete"
    ? {
        attemptId: attempt.id,
        marked: Boolean(attempt.unclear),
        puzzleId: attempt.puzzleId,
        question: translate(locale, "session.unclear.finalQuestion")
      }
    : null;
}

export function shouldShowTimeoutSnapshot(
  nextState: SprintState,
  submittedPuzzleId: string | null
): boolean {
  return nextState.status !== "active" ||
    nextState.currentPuzzle?.puzzle.id !== submittedPuzzleId;
}

interface UseSessionBoardEngineInput {
  appTheme: Theme;
  arrowDuelOpponentReplyGlobalEnabled: boolean;
  captureLiveNowIso: () => string;
  commitState: (nextState: SprintState | null) => void;
  currentTimeMs: () => number;
  emitTrace: (event: PracticeDebugTraceEvent) => void;
  playCommittedMoveFeedback: (
    actor: MoveFeedbackActor,
    move: string,
    preMoveFen: string | null
  ) => void;
  premoveModeRef: MutableRefObject<PremoveMode>;
  refreshState: () => void;
  service: PracticeService;
  setError: Dispatch<SetStateAction<string | null>>;
  setPreviousAttemptNotice: Dispatch<SetStateAction<PreviousAttemptNoticeState | null>>;
  setUnclearPrompt: Dispatch<SetStateAction<UnclearPromptState | null>>;
  sprintGuidanceEnabled: boolean;
  sprintRulesDesignPreview?: {
    arrowDuelReplyChallenge?: ArrowDuelReplyChallengeDesignPreview;
  };
  state: SprintState | null;
  stateRef: MutableRefObject<SprintState | null>;
  t: TranslateFn;
}

// Owns live-session chessboard refs, move/illegal-move dispatch, input-lock
// revisions, premove queueing and replay, Arrow Duel reply handoff/preview
// state and timers, feedback/timeout snapshots, and derived board presentation.
export function useSessionBoardEngine({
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
}: UseSessionBoardEngineInput) {
  const isActive = state?.status === "active";
  const boardRef = useRef<ChessboardRef | null>(null);
  const sessionBoardHandlersRef = useRef<{
    onIllegalMove: (from: Square, to: Square) => void;
    onMove: (result: MoveResult) => void;
  } | null>(null);
  const sessionBoardCallbacks = useMemo(() => ({
    onIllegalMove(from: Square, to: Square): void {
      sessionBoardHandlersRef.current?.onIllegalMove(from, to);
    },
    onMove(result: MoveResult): void {
      sessionBoardHandlersRef.current?.onMove(result);
    }
  }), []);
  const suppressedBoardMovesRef = useRef<string[]>([]);
  const boardOperationGenerationRef = useRef(0);
  const boardSyncOwnerRef = useRef<number | null>(null);
  const nextBoardSyncOwnerRef = useRef(0);
  const boardInputLockedRef = useRef(false);
  const puzzleEntryPreviewLockedRef = useRef(false);
  const boardInputLockModeRef = useRef<BoardInputLockMode>("hard");
  const boardInputLockReasonRef = useRef<string | null>(null);
  const boardInputLockRevisionRef = useRef(0);
  const pendingPremoveRef = useRef<PendingPremove | null>(null);
  const boardVisualFenRef = useRef<string | null>(null);
  const feedbackSnapshotTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const puzzleTimeoutInFlightRef = useRef<string | null>(null);
  const boardFenRef = useRef<string | null>(null);
  const feedbackSnapshotRef = useRef<FeedbackBoardSnapshot | null>(null);
  const arrowDuelReplyPuzzleElapsedSecondsRef = useRef(0);
  const arrowDuelReplyChallengeTimeoutHandlerRef = useRef<() => void>(() => undefined);
  const arrowDuelReplyPreparationContinueRef = useRef<(() => void) | null>(null);
  const [feedback, setFeedback] = useState<SessionFeedback>(null);
  const [arrowDuelReplyChallengeEnabled, setArrowDuelReplyChallengeEnabled] = useState(
    () => sprintRulesDesignPreview?.arrowDuelReplyChallenge?.enabled ?? true
  );
  const initialArrowDuelReplySeconds = (() => {
    const configured = sprintRulesDesignPreview?.arrowDuelReplyChallenge?.replySeconds
      ?? DEFAULT_OPPONENT_REPLY_SECONDS;
    return Number.isSafeInteger(configured)
      && configured >= OPPONENT_REPLY_MIN_SECONDS
      && configured <= OPPONENT_REPLY_MAX_SECONDS
      ? configured
      : DEFAULT_OPPONENT_REPLY_SECONDS;
  })();
  const [arrowDuelReplySeconds, setArrowDuelReplySeconds] = useState(
    initialArrowDuelReplySeconds
  );
  const [arrowDuelReplySecondsInput, setArrowDuelReplySecondsInput] = useState(
    String(initialArrowDuelReplySeconds)
  );
  const [arrowDuelReplyChallengePhase, setArrowDuelReplyChallengePhase] =
    useState<ArrowDuelReplyChallengePhase>("choice");
  const [arrowDuelReplyPromptPhase, setArrowDuelReplyPromptPhase] =
    useState<ArrowDuelReplyChallengePhase>("choice");
  const [arrowDuelWhatIfVisible, setArrowDuelWhatIfVisible] = useState(false);
  const [arrowDuelReplyPreparationAcknowledged, setArrowDuelReplyPreparationAcknowledged] =
    useState(false);
  const [boardFen, setBoardFen] = useState<string | null>(null);
  const [lastBoardMove, setLastBoardMove] = useState<BoardMove | null>(null);
  const [feedbackPuzzleId, setFeedbackPuzzleId] = useState<string | null>(null);
  const [feedbackSnapshot, setFeedbackSnapshot] = useState<FeedbackBoardSnapshot | null>(null);
  const [boardInputLocked, setBoardInputLocked] = useState(false);
  const [boardInputLockMode, setBoardInputLockMode] = useState<BoardInputLockMode>("hard");
  const [queuedPuzzlePremoveMove, setQueuedPuzzlePremoveMove] = useState<BoardMove | null>(null);
  const [readyArrowDuelBoardKey, setReadyArrowDuelBoardKey] = useState<string | null>(null);
  const isShowingFeedbackSnapshot = feedbackSnapshot !== null;
  boardFenRef.current = boardFen;
  feedbackSnapshotRef.current = feedbackSnapshot;
  boardInputLockedRef.current = boardInputLocked;
  boardInputLockModeRef.current = boardInputLockMode;

  useEffect(() => () => {
    clearFeedbackSnapshotTimer();
    cancelPendingBoardOperations();
  }, []);
  function commitBoardFen(nextFen: string | null): void {
    boardFenRef.current = nextFen;
    boardVisualFenRef.current = nextFen;
    setBoardFen(nextFen);
  }

  function commitFeedbackSnapshot(nextSnapshot: FeedbackBoardSnapshot | null): void {
    feedbackSnapshotRef.current = nextSnapshot;
    setFeedbackSnapshot(nextSnapshot);
  }

  function commitBoardInputLocked(
    nextLocked: boolean,
    reason: string,
    puzzleId?: string | null,
    mode: BoardInputLockMode = "hard"
  ): number {
    const revision = boardInputLockRevisionRef.current + 1;
    boardInputLockRevisionRef.current = revision;
    const nextMode = nextLocked ? mode : "hard";
    if (nextLocked && mode === "hard") {
      // A hard lock (submit, pause, feedback snapshot) invalidates any premove
      // captured during a reply animation that never got replayed.
      pendingPremoveRef.current = null;
      setQueuedPuzzlePremoveMove(null);
    }
    boardInputLockedRef.current = nextLocked;
    boardInputLockModeRef.current = nextMode;
    boardInputLockReasonRef.current = nextLocked ? reason : null;
    setBoardInputLocked(nextLocked);
    setBoardInputLockMode(nextMode);
    emitTrace({
      type: "board-lock",
      reason,
      puzzleId,
      locked: nextLocked
    });
    return revision;
  }

  function resetBoardToFen(
    fen: string | null | undefined,
    reason: string,
    puzzleId?: string | null,
    move?: string,
    slide?: BoardResetSlide | null,
    targetFlipped?: boolean
  ): Promise<void> | null {
    if (!fen) {
      return null;
    }
    let completion: Promise<void> | undefined;
    if (slide) {
      completion = boardRef.current?.resetBoard(fen, {
        lastMove: null,
        slide: {
          ...(slide.durationMs === undefined ? {} : { durationMs: slide.durationMs }),
          from: slide.from as Square,
          to: slide.to as Square
        },
        ...(targetFlipped === undefined ? {} : { flipped: targetFlipped })
      });
    } else {
      completion = boardRef.current?.resetBoard(
        fen,
        targetFlipped === undefined ? undefined : { flipped: targetFlipped }
      );
    }
    emitTrace({
      type: "board-reset",
      reason,
      move,
      puzzleId,
      submittedFen: fen
    });
    return completion ?? null;
  }
  async function onBoardMove(result: MoveResult, context: BoardMoveContext): Promise<void> {
    const activeState = stateRef.current;
    const activeFeedbackSnapshot = feedbackSnapshotRef.current;
    if (activeState?.status !== "active") {
      emitTrace({
        type: "move-ignored",
        reason: "inactive",
        contextPuzzleId: context.puzzleId
      });
      return;
    }
    const move = formatUci(result.move);
    if (activeFeedbackSnapshot) {
      resetBoardToFen(activeFeedbackSnapshot.boardFen, "feedback-snapshot", activeFeedbackSnapshot.puzzleId, move);
      emitTrace({
        type: "move-ignored",
        reason: "feedback-snapshot",
        contextPuzzleId: context.puzzleId,
        puzzleId: activeState.currentPuzzle?.puzzle.id ?? null
      });
      return;
    }

    if (!move) {
      emitTrace({
        type: "move-ignored",
        reason: "empty-move",
        contextPuzzleId: context.puzzleId,
        puzzleId: activeState.currentPuzzle?.puzzle.id ?? null
      });
      return;
    }
    if (consumeSuppressedBoardMove(move, suppressedBoardMovesRef.current)) {
      emitTrace({
        type: "move-ignored",
        reason: "suppressed-auto-move",
        move,
        contextPuzzleId: context.puzzleId,
        puzzleId: activeState.currentPuzzle?.puzzle.id ?? null
      });
      return;
    }
    if (isBoardSyncInProgress() || boardInputLockedRef.current || puzzleEntryPreviewLockedRef.current) {
      if (queuePremoveIfOpen(move, result, context)) {
        return;
      }
      resetBoardToFen(
        boardVisualFenRef.current ?? activeState.currentPuzzle?.currentFen,
        "board-locked",
        activeState.currentPuzzle?.puzzle.id ?? null,
        move
      );
      emitTrace({
        type: "move-ignored",
        reason: "board-locked",
        move,
        contextPuzzleId: context.puzzleId,
        puzzleId: activeState.currentPuzzle?.puzzle.id ?? null
      });
      return;
    }
    setLastBoardMove(null);

    const submittedPuzzleId = activeState.currentPuzzle?.puzzle.id ?? null;
    if (context.puzzleId !== submittedPuzzleId) {
      emitTrace({
        type: "move-ignored",
        reason: "context-puzzle-mismatch",
        move,
        contextPuzzleId: context.puzzleId,
        puzzleId: submittedPuzzleId
      });
      return;
    }
    const submittedPuzzle = activeState.currentPuzzle;
    if (
      arrowDuelReplyChallengePreviewVisible
      && submittedPuzzle?.kind === "arrow_duel"
      && arrowDuelReplyChallengeDesign?.resolveMove
    ) {
      const previewGeneration = boardOperationGenerationRef.current;
      try {
        const transition = arrowDuelReplyChallengeDesign.resolveMove({
          boardFen: boardFenRef.current,
          move,
          phase: arrowDuelReplyChallengePhase,
          puzzle: submittedPuzzle,
          resultFen: result.state?.fen ?? null
        });
        if (arrowDuelReplyChallengePhase === "choice" && transition.phase === "reply") {
          await stageArrowDuelReplyPreviewHandoff(
            transition,
            submittedPuzzle,
            submittedPuzzle.puzzle.id,
            move
          );
          if (boardOperationGenerationRef.current !== previewGeneration) {
            return;
          }
          const replyStartedAtMs = currentTimeMs();
          const puzzleStartedAtMs = stateRef.current?.currentPuzzleStartedAt
            ? new Date(stateRef.current.currentPuzzleStartedAt).getTime()
            : replyStartedAtMs;
          arrowDuelReplyPuzzleElapsedSecondsRef.current = Math.max(
            0,
            Math.floor((replyStartedAtMs - puzzleStartedAtMs) / 1000)
          );
        } else {
          applyArrowDuelReplyPreviewTransition(
            transition,
            submittedPuzzle,
            submittedPuzzle.puzzle.id,
            move
          );
        }
      } catch (caught) {
        if (boardOperationGenerationRef.current !== previewGeneration) {
          return;
        }
        if (stateRef.current?.status === "active" && !isBoardSyncInProgress()) {
          commitBoardInputLocked(
            false,
            "arrow-duel-reply-preview-result-error",
            submittedPuzzleId
          );
        }
        setError(errorMessage(caught));
      }
      return;
    }
    const submittedFen = submittedPuzzle?.currentFen ?? boardFenRef.current ?? null;
    if (
      submittedPuzzle?.kind === "arrow_duel" &&
      submittedPuzzle.phase === "choice" &&
      !isArrowDuelCandidate(submittedPuzzle.candidates, move)
    ) {
      if (submittedFen) {
        boardRef.current?.resetBoard(submittedFen);
        commitBoardFen(submittedFen);
      }
      setFeedback(null);
      setFeedbackPuzzleId(null);
      emitTrace({
        type: "move-ignored",
        reason: "arrow-duel-non-candidate",
        move,
        contextPuzzleId: context.puzzleId,
        puzzleId: submittedPuzzleId,
        submittedFen
      });
      return;
    }
    const submittedMoveFen = submittedFen ? fenAfterMove(submittedFen, move) : null;
    if (submittedFen && !submittedMoveFen) {
      if (submittedFen) {
        boardRef.current?.resetBoard(submittedFen);
        commitBoardFen(submittedFen);
      }
      setFeedback(null);
      setFeedbackPuzzleId(null);
      emitTrace({
        type: "move-ignored",
        reason: "submitted-move-illegal-for-current-fen",
        move,
        puzzleId: submittedPuzzleId,
        submittedFen
      });
      return;
    }
    if (!moveResultMatchesExpectedFen(result, submittedMoveFen)) {
      emitTrace({
        type: "fen-mismatch",
        move,
        puzzleId: submittedPuzzleId,
        expectedFen: submittedMoveFen,
        resultFen: result.state?.fen ?? null,
        submittedFen
      });
      boardRef.current?.resetBoard(submittedMoveFen ?? submittedFen ?? undefined);
    }

    boardVisualFenRef.current = submittedMoveFen ?? result.state?.fen ?? submittedFen;
    const userMoveLockRevision = commitBoardInputLocked(true, "user-move", submittedPuzzleId);
    await submitAcceptedMove({
      move,
      nextVisualFen: submittedMoveFen,
      submittedFen,
      submittedPuzzle,
      submittedPuzzleId,
      userMoveLockRevision
    });
  }

  async function waitForArrowDuelReplyPreparation(cue: {
    confirmationRequired: boolean;
    holdMs: number | null;
  }): Promise<void> {
    setArrowDuelReplyPromptPhase("reply");
    setArrowDuelReplyPreparationAcknowledged(false);
    if (cue.confirmationRequired) {
      let resolver: (() => void) | null = null;
      try {
        await new Promise<void>((resolve) => {
          resolver = resolve;
          arrowDuelReplyPreparationContinueRef.current = resolve;
        });
      } finally {
        if (resolver && arrowDuelReplyPreparationContinueRef.current === resolver) {
          arrowDuelReplyPreparationContinueRef.current = null;
        }
      }
      return;
    }
    await sleep(cue.holdMs ?? ARROW_DUEL_REPLY_PREPARATION_MS);
  }

  async function stageArrowDuelReplyPreviewHandoff(
    transition: ArrowDuelReplyChallengePreviewTransition,
    submittedPuzzle: ArrowDuelState,
    submittedPuzzleId: string,
    submittedMove: string
  ): Promise<void> {
    const opponentMoves = (transition.feedbackMoves ?? [])
      .filter((feedbackMove) => feedbackMove.actor === "opponent")
      .map((feedbackMove) => feedbackMove.move);
    const submittedMoveFen = fenAfterMove(submittedPuzzle.currentFen, submittedMove);
    const opGeneration = boardOperationGenerationRef.current;
    const isOwned = (): boolean => boardOperationGenerationRef.current === opGeneration;
    const syncOwner = beginBoardSync();
    const handoffLockRevision = commitBoardInputLocked(
      true,
      "arrow-duel-reply-preview-handoff",
      submittedPuzzleId
    );
    playCommittedMoveFeedback("user", submittedMove, submittedPuzzle.currentFen);
    setFeedback({
      autoPlayedMoves: [],
      currentFen: submittedMoveFen ?? submittedPuzzle.currentFen,
      expectedMove: submittedPuzzle.correctMove,
      puzzleSolved: false,
      result: "correct",
      submittedMove
    });
    setFeedbackPuzzleId(submittedPuzzleId);
    try {
      await sleep(ARROW_DUEL_CORRECT_CHOICE_FEEDBACK_MS);
      if (!isOwned()) {
        return;
      }
      setFeedback(null);
      setFeedbackPuzzleId(null);
      setArrowDuelWhatIfVisible(true);
      const submittedChoice = arrowFromTo(submittedMove);
      resetBoardToFen(
        submittedPuzzle.currentFen,
        transition.resetReason ?? "arrow-duel-reply-preview-handoff",
        submittedPuzzleId,
        submittedMove,
        submittedChoice
          ? {
              durationMs: ARROW_DUEL_UNDO_ANIMATION_MS,
              from: submittedChoice.to,
              to: submittedChoice.from
            }
          : null
      );
      commitBoardFen(submittedPuzzle.currentFen);
      await waitForArrowDuelReplyPreparation({
        confirmationRequired: sprintRulesDesignPreview?.arrowDuelReplyChallenge
          ?.preparationConfirmationRequired === true,
        holdMs: sprintRulesDesignPreview?.arrowDuelReplyChallenge?.preparationHoldMs
          ?? ARROW_DUEL_REPLY_PREPARATION_MS
      });
      if (!isOwned()) {
        return;
      }
      await animateBoardMoves(opponentMoves, transition.boardFen ?? null, isOwned);
      if (!isOwned()) {
        return;
      }
      if (transition.lastMove !== undefined) {
        setLastBoardMove(transition.lastMove ? arrowFromTo(transition.lastMove) : null);
      }
      setArrowDuelReplyChallengePhase("reply");
      setArrowDuelWhatIfVisible(false);
    } catch (caught) {
      if (!isOwned() || boardInputLockRevisionRef.current !== handoffLockRevision) {
        return;
      }
      throw caught;
    } finally {
      endBoardSync(syncOwner);
      if (isOwned()) {
        setArrowDuelWhatIfVisible(false);
        if (boardInputLockRevisionRef.current === handoffLockRevision) {
          commitBoardInputLocked(
            false,
            "arrow-duel-reply-preview-handoff-complete",
            submittedPuzzleId
          );
        }
      }
    }
  }

  function applyArrowDuelReplyPreviewTransition(
    transition: ArrowDuelReplyChallengePreviewTransition,
    submittedPuzzle: ArrowDuelState,
    submittedPuzzleId: string,
    submittedMove: string
  ): void {
    for (const feedbackMove of transition.feedbackMoves ?? []) {
      playCommittedMoveFeedback(
        feedbackMove.actor,
        feedbackMove.move,
        feedbackMove.preMoveFen
      );
    }
    if (transition.boardAction === "reset") {
      resetBoardToFen(
        transition.boardFen,
        transition.resetReason ?? "arrow-duel-reply-preview",
        submittedPuzzleId,
        submittedMove
      );
      commitBoardFen(transition.boardFen ?? null);
    } else if (transition.boardAction === "commit") {
      commitBoardFen(transition.boardFen ?? null);
    }
    if (transition.lastMove !== undefined) {
      setLastBoardMove(transition.lastMove ? arrowFromTo(transition.lastMove) : null);
    }
    setArrowDuelReplyChallengePhase(transition.phase);
    setArrowDuelReplyPromptPhase(transition.phase);

    const completion = transition.completion;
    if (!completion) {
      return;
    }
    commitBoardInputLocked(true, "arrow-duel-reply-preview-result", submittedPuzzleId);
    commitState(completion.nextState);
    if (completion.result === "timed_out") {
      setFeedback(null);
      setFeedbackPuzzleId(null);
      showTimeoutSnapshot(
        completion.nextState,
        submittedPuzzle,
        completion.submittedFen,
        completion.puzzleElapsedSeconds ?? 0
      );
      return;
    }

    const previewFeedback = completion.feedback
      ? {
          ...completion.feedback,
          currentFen: completion.submittedMoveFen ?? completion.submittedFen,
          expectedMove: completion.expectedMove,
          puzzleSolved: completion.result === "correct",
          result: completion.result,
          submittedMove: completion.submittedMove ?? submittedPuzzle.wrongMove
        }
      : null;
    setFeedback(previewFeedback);
    setFeedbackPuzzleId(submittedPuzzleId);
    syncFeedbackSnapshot(
      completion.nextState,
      previewFeedback,
      submittedPuzzle,
      completion.submittedFen,
      submittedPuzzleId
    );
    boardVisualFenRef.current = completion.submittedMoveFen;
    syncBoardAfterMove(completion.nextState, previewFeedback, submittedPuzzleId);
  }

  async function submitAcceptedMove({
    move,
    nextVisualFen,
    submittedFen,
    submittedPuzzle,
    submittedPuzzleId,
    userMoveLockRevision
  }: {
    move: string;
    nextVisualFen: string | null;
    submittedFen: string | null;
    submittedPuzzle: CurrentPuzzleState | undefined;
    submittedPuzzleId: string | null;
    userMoveLockRevision: number;
  }): Promise<void> {
    const submitGeneration = boardOperationGenerationRef.current;
    try {
      const next = service.submitMove(move, captureLiveNowIso());
      playCommittedMoveFeedback("user", move, submittedFen);
      const nextFeedback = (next.feedback as SessionFeedback) ?? null;
      const nextPreviousAttemptNotice =
        submittedPuzzle?.kind === "arrow_duel" &&
        stateRef.current?.config.opponentReply?.enabled
          ? null
          : previousAttemptNoticeFor(
              next.attempt,
              next.state.status
            );
      setPreviousAttemptNotice(nextPreviousAttemptNotice);
      if (next.attempt) {
        setUnclearPrompt(incompleteUnclearPromptFor(next.attempt) ?? (
          !nextPreviousAttemptNotice
            && isUnclearAttemptEligible(next.attempt)
            && !next.attempt.unclear
            ? {
                attemptId: next.attempt.id,
                marked: Boolean(next.attempt.unclear),
                puzzleId: next.attempt.puzzleId,
                question: t("session.unclear.correctQuestion")
              }
            : null
        ));
      }
      commitState(next.state);
      setFeedback(nextFeedback);
      setFeedbackPuzzleId(submittedPuzzleId);
      emitTrace({
        type: "move-submitted",
        move,
        puzzleId: submittedPuzzleId,
        nextPuzzleId: next.state.currentPuzzle?.puzzle.id ?? null,
        feedbackResult: nextFeedback?.result,
        puzzleSolved: nextFeedback?.puzzleSolved,
        samePuzzle: next.state.currentPuzzle?.puzzle.id === submittedPuzzleId,
        submittedFen
      });
      if (
        next.attempt?.result === "timed_out" &&
        submittedPuzzle &&
        submittedFen &&
        shouldShowTimeoutSnapshot(next.state, submittedPuzzleId)
      ) {
        puzzleTimeoutInFlightRef.current = submittedPuzzleId;
        resetBoardToFen(
          submittedFen,
          "puzzle-timeout-late-move",
          submittedPuzzleId,
          move
        );
        commitBoardFen(submittedFen);
        boardVisualFenRef.current = submittedFen;
        setFeedback(null);
        setFeedbackPuzzleId(null);
        showTimeoutSnapshot(
          next.state,
          submittedPuzzle,
          submittedFen,
          Math.floor((next.attempt.elapsedMs ?? 0) / 1000)
        );
        if (next.state.status !== "active") {
          refreshState();
        }
        return;
      }
      if (shouldAnimateSamePuzzleReply(next.state, nextFeedback, submittedPuzzleId)) {
        commitBoardFen(nextVisualFen);
        await animateSamePuzzleReply(
          next.state,
          nextFeedback,
          submittedFen,
          nextFeedback?.submittedMove ?? null
        );
        return;
      }
      syncFeedbackSnapshot(next.state, nextFeedback, submittedPuzzle, submittedFen, submittedPuzzleId);
      boardVisualFenRef.current = nextVisualFen;
      syncBoardAfterMove(next.state, nextFeedback, submittedPuzzleId);
      // The submit result already contains every piece of live sprint UI state.
      // Rebuilding aggregate History/Review/Home snapshots after each move is
      // both redundant and O(total stored attempts); refresh them at the sprint
      // boundary instead.
      if (next.state.status !== "active") {
        refreshState();
      }
    } catch (caught) {
      if (boardOperationGenerationRef.current !== submitGeneration) {
        return;
      }
      setError(errorMessage(caught));
      if (boardInputLockRevisionRef.current === userMoveLockRevision) {
        commitBoardInputLocked(false, "submit-error", submittedPuzzleId);
      }
    }
  }

  function onIllegalMove(from: Square, to: Square, context: BoardMoveContext): void {
    const activeState = stateRef.current;
    const move = `${from}${to}`;
    if (isBoardSyncInProgress() || boardInputLockedRef.current || puzzleEntryPreviewLockedRef.current) {
      if (queuePremoveIfOpen(move, null, context)) {
        return;
      }
      const activePuzzle = activeState?.status === "active" ? activeState.currentPuzzle : undefined;
      resetBoardToFen(
        boardVisualFenRef.current ?? activePuzzle?.currentFen,
        "board-locked-illegal-move",
        activePuzzle?.puzzle.id ?? null,
        move
      );
      emitTrace({
        type: "move-ignored",
        reason: "board-locked-illegal-move",
        move,
        contextPuzzleId: context.puzzleId,
        puzzleId: activePuzzle?.puzzle.id ?? null,
        submittedFen: boardVisualFenRef.current ?? activePuzzle?.currentFen ?? null
      });
      return;
    }

    const activePuzzle = activeState?.currentPuzzle;
    if (!activePuzzle) {
      return;
    }
    if (context.puzzleId !== activePuzzle.puzzle.id) {
      emitTrace({
        type: "move-ignored",
        reason: "illegal-move-context-puzzle-mismatch",
        move,
        contextPuzzleId: context.puzzleId,
        puzzleId: activePuzzle.puzzle.id
      });
      return;
    }
    setLastBoardMove(null);
    setFeedback(null);
    setFeedbackPuzzleId(null);
    boardRef.current?.resetBoard(activePuzzle.currentFen);
    commitBoardFen(activePuzzle.currentFen);
    emitTrace({
      type: "illegal-move",
      move,
      puzzleId: activePuzzle.puzzle.id,
      submittedFen: activePuzzle.currentFen
    });
  }
  function syncBoardAfterMove(
    nextState: SprintState,
    nextFeedback: SessionFeedback,
    submittedPuzzleId: string | null,
    alreadyAnimated = false
  ): void {
    const nextPuzzle = nextState.currentPuzzle;
    const nextFen = nextPuzzle?.currentFen ?? null;
    const samePuzzle = nextPuzzle?.puzzle.id === submittedPuzzleId;
    const autoMoves = nextFeedback?.autoPlayedMoves ?? [];

    if (alreadyAnimated) {
      return;
    }

    if (nextState.status === "active" && samePuzzle && autoMoves.length > 0) {
      void animateBoardMoves(autoMoves, nextFen);
      return;
    }

    commitBoardFen(nextFen);
    setLastBoardMove(null);
  }

  function shouldAnimateSamePuzzleReply(
    nextState: SprintState,
    nextFeedback: SessionFeedback,
    submittedPuzzleId: string | null
  ): boolean {
    const nextPuzzle = nextState.currentPuzzle;
    const samePuzzle = nextState.status === "active" && nextPuzzle?.puzzle.id === submittedPuzzleId;
    const autoMoves = nextFeedback?.autoPlayedMoves ?? [];
    return samePuzzle && autoMoves.length > 0;
  }

  async function animateSamePuzzleReply(
    nextState: SprintState,
    nextFeedback: SessionFeedback,
    submittedFen: string | null,
    submittedMove: string | null
  ): Promise<void> {
    const nextFen = nextState.currentPuzzle?.currentFen ?? null;
    const autoMoves = nextFeedback?.autoPlayedMoves ?? [];
    const puzzleId = nextState.currentPuzzle?.puzzle.id ?? null;
    const isArrowDuelReplyHandoff =
      nextState.currentPuzzle?.kind === "arrow_duel" &&
      nextState.currentPuzzle.phase === "reply_handoff";
    const opGeneration = boardOperationGenerationRef.current;
    const isOwned = (): boolean =>
      boardOperationGenerationRef.current === opGeneration &&
      stateRef.current?.id === nextState.id &&
      (stateRef.current.currentPuzzle?.puzzle.id ?? null) === puzzleId;
    let arrowDuelReplyBegan = false;
    const syncOwner = beginBoardSync();
    const replyLockRevision = commitBoardInputLocked(
      true,
      "opponent-reply",
      puzzleId,
      isArrowDuelReplyHandoff || !isPremoveEnabled(premoveModeRef.current) ? "hard" : "premove"
    );
    try {
      try {
        await sleep(
          isArrowDuelReplyHandoff
            ? ARROW_DUEL_CORRECT_CHOICE_FEEDBACK_MS
            : USER_FEEDBACK_BEFORE_AUTO_MS
        );
        if (!isOwned()) {
          return;
        }
        setFeedback(null);
        setFeedbackPuzzleId(null);
        if (isArrowDuelReplyHandoff && submittedFen) {
          setArrowDuelWhatIfVisible(true);
          const submittedChoice = submittedMove ? arrowFromTo(submittedMove) : null;
          resetBoardToFen(
            submittedFen,
            "arrow-duel-reply-handoff",
            puzzleId,
            submittedMove ?? undefined,
            submittedChoice
              ? {
                  durationMs: ARROW_DUEL_UNDO_ANIMATION_MS,
                  from: submittedChoice.to,
                  to: submittedChoice.from
                }
              : null
          );
          commitBoardFen(submittedFen);
        }
        if (isArrowDuelReplyHandoff) {
          const cuePresentation = sprintGuidanceEnabled
            ? arrowDuelReplyCuePresentationFor(service.getSettings().sprintGuides)
            : {
                confirmationRequired: false,
                holdMs: ARROW_DUEL_REPLY_PREPARATION_MS
              };
          await waitForArrowDuelReplyPreparation(cuePresentation);
          if (!isOwned()) {
            return;
          }
        }
        await animateBoardMoves(autoMoves, nextFen, isOwned);
        if (!isOwned()) {
          return;
        }
        if (isArrowDuelReplyHandoff) {
          setArrowDuelWhatIfVisible(false);
        }
        const activeSprint = service.getActiveSprint();
        if (
          isArrowDuelReplyHandoff &&
          isAwaitingArrowDuelReplyHandoff(activeSprint) &&
          activeSprint?.id === nextState.id &&
          activeSprint.currentPuzzle?.puzzle.id === puzzleId
        ) {
          const replying = service.beginArrowDuelReply(captureLiveNowIso());
          arrowDuelReplyBegan = true;
          commitState(replying);
          setArrowDuelReplyChallengePhase("reply");
        }
      } catch (caught) {
        if (!isOwned()) {
          return;
        }
        const activeSprint = service.getActiveSprint();
        const activePuzzle = activeSprint?.currentPuzzle;
        if (
          isArrowDuelReplyHandoff &&
          boardInputLockedRef.current &&
          boardInputLockReasonRef.current === RESUME_AWAITING_ARROW_DUEL_REPLY_HANDOFF_REASON &&
          isAwaitingArrowDuelReplyHandoff(activeSprint) &&
          activeSprint?.id === nextState.id &&
          activePuzzle?.puzzle.id === puzzleId
        ) {
          const syncedFen = activePuzzle.currentFen;
          resetBoardToFen(syncedFen, "arrow-duel-reply-handoff-recovery", puzzleId);
          commitBoardFen(syncedFen);
          const replying = service.beginArrowDuelReply(captureLiveNowIso());
          arrowDuelReplyBegan = true;
          commitState(replying);
          setArrowDuelReplyChallengePhase("reply");
          return;
        }
        if (boardInputLockRevisionRef.current !== replyLockRevision) {
          return;
        }
        throw caught;
      } finally {
        endBoardSync(syncOwner);
        if (boardOperationGenerationRef.current === opGeneration) {
          setArrowDuelWhatIfVisible(false);
          // A newer lock taken mid-animation (pause, app background) owns the
          // board until the session is active again. If a mid-animation resume
          // let this handoff start the reply, it also owns the matching unlock.
          // Starting the reply clock and releasing the hard lock therefore form
          // the single boundary where the player can first move.
          if (
            boardInputLockRevisionRef.current === replyLockRevision ||
            (isArrowDuelReplyHandoff && arrowDuelReplyBegan)
          ) {
            commitBoardInputLocked(false, "opponent-reply-complete", puzzleId);
          }
        }
      }
      if (isOwned() && !boardInputLockedRef.current) {
        await replayQueuedPremove(puzzleId);
      }
    } finally {
      if (boardOperationGenerationRef.current === opGeneration) {
        // Whatever interrupted the window (animation error, hard lock), no
        // stale intent may survive to replay against a later position.
        pendingPremoveRef.current = null;
        setQueuedPuzzlePremoveMove(null);
      }
    }
  }

  // During the opponent-reply animation the board stays interactive. A move
  // the user makes in that window is queued here and replayed as soon as the
  // reply settles, so fast play never gets swallowed. Only the latest playable
  // intent is kept, mirroring premove semantics; junk drags are swallowed
  // without evicting a queued premove.
  function queuePremoveIfOpen(move: string, result: MoveResult | null, context: BoardMoveContext): boolean {
    const activeState = stateRef.current;
    const isActive = activeState?.status === "active";
    const activePuzzleId = isActive ? activeState.currentPuzzle?.puzzle.id ?? null : null;
    const decision = decidePremoveQueue({
      lockMode: boardInputLockModeRef.current,
      activePuzzleId,
      contextPuzzleId: context.puzzleId,
      replyFen: isActive ? activeState.currentPuzzle?.currentFen ?? null : null,
      move,
      boardApplied: result !== null
    });
    if (decision.action === "not-open") {
      return false;
    }
    if (decision.action === "ignore") {
      emitTrace({
        type: "move-ignored",
        reason: "premove-illegal-intent",
        move,
        contextPuzzleId: context.puzzleId,
        puzzleId: activePuzzleId
      });
      return true;
    }
    pendingPremoveRef.current = { puzzleId: activePuzzleId as string, move: decision.move, result, context };
    setQueuedPuzzlePremoveMove(arrowFromTo(decision.move));
    emitTrace({
      type: "premove-queued",
      reason: result ? "board-applied" : "pending-board",
      move: decision.move,
      contextPuzzleId: context.puzzleId,
      puzzleId: activePuzzleId
    });
    return true;
  }

  async function replayQueuedPremove(puzzleId: string | null): Promise<void> {
    // A premove played through the board fires onMove while this function
    // re-holds the premove lock; that echo re-queues as a board-applied
    // intent which the next pass dispatches. The cap guards against a user
    // replacing the intent on every pass.
    for (let pass = 0; pass < 4; pass += 1) {
      const pending = pendingPremoveRef.current;
      pendingPremoveRef.current = null;
      setQueuedPuzzlePremoveMove(null);
      const activeState = stateRef.current;
      const isActive = activeState?.status === "active";
      const replyFen = isActive ? activeState.currentPuzzle?.currentFen ?? null : null;
      const plan = planPremoveReplay({
        pending: pending
          ? { puzzleId: pending.puzzleId, move: pending.move, boardApplied: pending.result !== null }
          : null,
        activePuzzleId: isActive ? activeState.currentPuzzle?.puzzle.id ?? null : null,
        replyFen,
        boardFenNow: boardRef.current?.getState?.().fen ?? null
      });
      if (plan.action === "none") {
        return;
      }
      if (plan.action === "drop") {
        if (plan.reason === "not-legal" && plan.resetFen) {
          resetBoardToFen(plan.resetFen, "premove-not-legal", puzzleId, pending?.move);
          commitBoardFen(plan.resetFen);
        }
        emitTrace({
          type: "move-ignored",
          reason: plan.reason === "stale" ? "premove-stale" : "premove-not-legal",
          move: pending?.move,
          puzzleId
        });
        return;
      }
      emitTrace({
        type: "premove-replay",
        reason: plan.action === "dispatch-result" ? "board-applied" : "pending-board",
        move: pending?.move,
        puzzleId
      });
      if (plan.action === "dispatch-result" && pending?.result) {
        // The board accepted this move mid-animation, so its internal
        // position already includes it. The drop can race the reply
        // animation's square commits, so re-sync the sprites to the
        // post-premove position, and align the fen prop with it — the board
        // hard-resets whenever the fen prop changes, so leaving the reply
        // fen pending would rewind the premove at the next render. The
        // dispatch below re-enters the normal submit path synchronously, so
        // no gesture can slip in while the board is unlocked.
        resetBoardToFen(plan.appliedFen, "premove-replay", puzzleId, pending.move);
        commitBoardFen(plan.appliedFen);
        await onBoardMove(pending.result, pending.context);
        return;
      }
      if (plan.action !== "play") {
        return;
      }
      // The drop happened before the reply reached the board's internal
      // state, so the board never applied it. Play it through the board while
      // re-holding the premove lock — the replay animation must not leave the
      // board open to unlocked gesture handlers mid-flight.
      if (plan.resyncFen) {
        resetBoardToFen(plan.resyncFen, "premove-resync", puzzleId, plan.move);
      }
      if (plan.appliedFen) {
        // Align the fen prop with the post-premove position before the board
        // applies it, so the fen-change hard reset cannot rewind the replayed
        // move while its animation is still settling. appliedFen is null for
        // bare promotion intents, whose dialog collects the piece here.
        commitBoardFen(plan.appliedFen);
      }
      const boardMove = arrowFromTo(plan.move);
      let played: Move | undefined;
      const replayGeneration = boardOperationGenerationRef.current;
      const syncOwner = beginBoardSync();
      const replayLockRevision = commitBoardInputLocked(true, "premove-replay", puzzleId, "premove");
      let replayCompleted = false;
      try {
        played = boardMove
          ? await boardRef.current?.move({
            from: boardMove.from as Square,
            to: boardMove.to as Square,
            ...(boardMove.promotion ? { promotion: boardMove.promotion as PieceSymbol } : {})
          })
          : undefined;
      } catch (caught) {
        if (
          boardOperationGenerationRef.current !== replayGeneration ||
          boardInputLockRevisionRef.current !== replayLockRevision
        ) {
          // Another lock or run transition took ownership before this rejection;
          // ignore the stale board-move error rather than unwinding to submit-error.
          return;
        }
        throw caught;
      } finally {
        endBoardSync(syncOwner);
        if (
          boardOperationGenerationRef.current === replayGeneration &&
          boardInputLockRevisionRef.current === replayLockRevision
        ) {
          commitBoardInputLocked(false, "premove-replay-complete", puzzleId);
          replayCompleted = true;
        }
      }
      if (!replayCompleted) {
        // Another lock (hard or premove) or run transition took ownership
        // during the replay animation.
        return;
      }
      if (!played) {
        resetBoardToFen(replyFen, "premove-not-legal", puzzleId, plan.move);
        commitBoardFen(replyFen);
        emitTrace({
          type: "move-ignored",
          reason: "premove-not-legal",
          move: plan.move,
          puzzleId
        });
        return;
      }
      if (boardInputLockedRef.current) {
        // A hard lock landed during the replay animation; its owner controls
        // the board now.
        return;
      }
      // The board applied the replayed move and its onMove echo queued a
      // board-applied intent (or the user replaced it); dispatch on the next
      // pass.
    }
    if (pendingPremoveRef.current) {
      emitTrace({
        type: "move-ignored",
        reason: "premove-replay-limit",
        move: pendingPremoveRef.current.move,
        puzzleId
      });
      pendingPremoveRef.current = null;
      setQueuedPuzzlePremoveMove(null);
    }
  }

  function syncFeedbackSnapshot(
    nextState: SprintState,
    nextFeedback: SessionFeedback,
    submittedPuzzle: CurrentPuzzleState | undefined,
    submittedFen: string | null,
    submittedPuzzleId: string | null
  ): void {
    clearFeedbackSnapshotTimer();
    const nextPuzzle = nextState.currentPuzzle;
    const samePuzzle = nextPuzzle?.puzzle.id === submittedPuzzleId;
    if (!nextFeedback || !submittedPuzzle || !submittedFen || samePuzzle) {
      commitFeedbackSnapshot(null);
      commitBoardInputLocked(false, "feedback-snapshot-clear", nextPuzzle?.puzzle.id ?? null);
      emitTrace({
        type: "feedback-snapshot",
        reason: "clear",
        puzzleId: submittedPuzzleId,
        nextPuzzleId: nextPuzzle?.puzzle.id ?? null,
        samePuzzle
      });
      return;
    }

    commitFeedbackSnapshot({
      boardFen: submittedFen,
      currentPuzzle: submittedPuzzle,
      feedback: nextFeedback,
      kind: "feedback",
      puzzleId: submittedPuzzle.puzzle.id
    });
    emitTrace({
      type: "feedback-snapshot",
      reason: "show",
      move: nextFeedback.submittedMove,
      puzzleId: submittedPuzzle.puzzle.id,
      nextPuzzleId: nextPuzzle?.puzzle.id ?? null,
      feedbackResult: nextFeedback.result,
      puzzleSolved: nextFeedback.puzzleSolved,
      samePuzzle
    });
    feedbackSnapshotTimerRef.current = setTimeout(() => {
      const current = feedbackSnapshotRef.current;
      if (current?.puzzleId === submittedPuzzle.puzzle.id) {
        // The session board is keyed to the Sprint, not the puzzle, so it owns
        // one native chess instance across puzzle advances. Synchronize that
        // instance before revealing the next puzzle. Relying on the fen-prop
        // effect alone leaves the stable native board holding the submitted
        // position during the render that changes puzzle orientation/state.
        const completion = resetBoardToFen(
          puzzleEntryPreviewPlan(nextPuzzle)?.initialFen ?? nextPuzzle?.currentFen,
          "feedback-snapshot-complete",
          nextPuzzle?.puzzle.id ?? null,
          undefined,
          undefined,
          nextPuzzle ? shouldFlipBoard(nextPuzzle) : undefined
        );
        const revealNextPuzzle = (): void => {
          const activeSnapshot = feedbackSnapshotRef.current;
          if (activeSnapshot?.puzzleId !== submittedPuzzle.puzzle.id) {
            return;
          }
          commitFeedbackSnapshot(null);
          commitBoardInputLocked(false, "feedback-snapshot-complete", nextPuzzle?.puzzle.id ?? null);
        };
        if (completion) {
          void completion.then(revealNextPuzzle);
        } else {
          revealNextPuzzle();
        }
      }
      feedbackSnapshotTimerRef.current = null;
    }, FEEDBACK_SNAPSHOT_MS);
  }

  function showTimeoutSnapshot(
    nextState: SprintState,
    timedOutPuzzle: CurrentPuzzleState,
    timedOutFen: string,
    elapsedSeconds: number
  ): void {
    clearFeedbackSnapshotTimer();
    const nextPuzzle = nextState.currentPuzzle;
    commitFeedbackSnapshot({
      boardFen: timedOutFen,
      currentPuzzle: timedOutPuzzle,
      elapsedSeconds,
      feedback: null,
      kind: "timed_out",
      puzzleId: timedOutPuzzle.puzzle.id
    });
    emitTrace({
      type: "feedback-snapshot",
      reason: "puzzle-timeout-show",
      puzzleId: timedOutPuzzle.puzzle.id,
      nextPuzzleId: nextPuzzle?.puzzle.id ?? null
    });
    feedbackSnapshotTimerRef.current = setTimeout(() => {
      const current = feedbackSnapshotRef.current;
      if (current?.kind === "timed_out" && current.puzzleId === timedOutPuzzle.puzzle.id) {
        const completion = resetBoardToFen(
          puzzleEntryPreviewPlan(nextPuzzle)?.initialFen ?? nextPuzzle?.currentFen,
          "puzzle-timeout-complete",
          nextPuzzle?.puzzle.id ?? null,
          undefined,
          undefined,
          nextPuzzle ? shouldFlipBoard(nextPuzzle) : undefined
        );
        const revealNextPuzzle = (): void => {
          const activeSnapshot = feedbackSnapshotRef.current;
          if (
            activeSnapshot?.kind !== "timed_out"
            || activeSnapshot.puzzleId !== timedOutPuzzle.puzzle.id
          ) {
            return;
          }
          commitBoardFen(nextPuzzle?.currentFen ?? null);
          commitFeedbackSnapshot(null);
          puzzleTimeoutInFlightRef.current = null;
          commitBoardInputLocked(false, "puzzle-timeout-complete", nextPuzzle?.puzzle.id ?? null);
        };
        if (completion) {
          void completion.then(revealNextPuzzle);
        } else {
          revealNextPuzzle();
        }
      }
      feedbackSnapshotTimerRef.current = null;
    }, FEEDBACK_SNAPSHOT_MS);
  }

  function clearFeedbackSnapshot(): void {
    clearFeedbackSnapshotTimer();
    puzzleTimeoutInFlightRef.current = null;
    commitFeedbackSnapshot(null);
  }

  function clearFeedbackSnapshotTimer(): void {
    if (feedbackSnapshotTimerRef.current) {
      clearTimeout(feedbackSnapshotTimerRef.current);
      feedbackSnapshotTimerRef.current = null;
    }
  }

  async function animateBoardMoves(
    moves: string[],
    finalFen: string | null,
    shouldContinue?: () => boolean
  ): Promise<void> {
    if (shouldContinue && !shouldContinue()) {
      return;
    }
    const parsedMoves = moves.map(arrowFromTo).filter((move): move is BoardMove => Boolean(move));
    if (!boardRef.current || parsedMoves.length === 0) {
      commitBoardFen(finalFen);
      setLastBoardMove(parsedMoves[parsedMoves.length - 1] ?? null);
      return;
    }

    for (const move of parsedMoves) {
      if (shouldContinue && !shouldContinue()) {
        return;
      }
      const preMoveFen = boardRef.current!.getState().fen;
      const { played: playedMove, release, uci: suppressedMove } =
        await runCancelableSuppressedBoardMove(
          move,
          suppressedBoardMovesRef,
          () => boardRef.current!.move({
            from: move.from as Square,
            to: move.to as Square,
            ...(move.promotion ? { promotion: move.promotion as PieceSymbol } : {})
          })
        );
      if (shouldContinue && !shouldContinue()) {
        release();
        return;
      }
      if (!playedMove) {
        commitBoardFen(finalFen);
      } else {
        playCommittedMoveFeedback("opponent", suppressedMove, preMoveFen);
      }
      setLastBoardMove(move);
    }
    if (shouldContinue && !shouldContinue()) {
      return;
    }
    commitBoardFen(finalFen);
  }
  const currentPuzzle = state?.currentPuzzle;
  const arrowDuelReplyChallengeDesign =
    sprintRulesDesignPreview?.arrowDuelReplyChallenge;
  const arrowDuelReplyAutoTimeoutMs = arrowDuelReplyChallengeDesign?.autoTimeoutMs;
  const arrowDuelReplyChallengePreviewVisible = Boolean(
    arrowDuelReplyChallengeDesign?.enabled
      && arrowDuelReplyChallengeDesign.resolveMove
      && arrowDuelReplyChallengeEnabled
      && arrowDuelOpponentReplyGlobalEnabled
      && currentPuzzle?.kind === "arrow_duel"
  );
  const arrowDuelReplyChallengeProductionVisible = Boolean(
    !arrowDuelReplyChallengePreviewVisible &&
      state?.config.opponentReply?.enabled &&
      currentPuzzle?.kind === "arrow_duel" &&
      supportsArrowDuelOpponentReply(currentPuzzle.puzzle)
  );
  const displayedArrowDuelPuzzle =
    feedbackSnapshot?.currentPuzzle.kind === "arrow_duel"
      ? feedbackSnapshot.currentPuzzle
      : currentPuzzle?.kind === "arrow_duel"
        ? currentPuzzle
        : undefined;
  const arrowDuelReplyChallengeVisible =
    arrowDuelReplyChallengePreviewVisible ||
    arrowDuelReplyChallengeProductionVisible;
  const arrowDuelReplyChallengeDisplayPhase: ArrowDuelReplyChallengePhase =
    arrowDuelReplyChallengePreviewVisible
      ? arrowDuelReplyPromptPhase
      : displayedArrowDuelPuzzle?.phase === "reply" || (
          displayedArrowDuelPuzzle?.phase === "reply_handoff" &&
          arrowDuelReplyPromptPhase === "reply"
        )
        ? "reply"
        : "choice";
  const arrowDuelReplyReady = arrowDuelReplyChallengePreviewVisible
    ? arrowDuelReplyChallengePhase === "reply"
    : displayedArrowDuelPuzzle?.phase === "reply";
  useEffect(() => {
    arrowDuelReplyPuzzleElapsedSecondsRef.current = 0;
    setArrowDuelReplyChallengePhase("choice");
    setArrowDuelReplyPromptPhase("choice");
    setArrowDuelWhatIfVisible(false);
    setArrowDuelReplyPreparationAcknowledged(false);
  }, [currentPuzzle?.puzzle.id]);
  arrowDuelReplyChallengeTimeoutHandlerRef.current = () => {
    const timeoutPuzzle = stateRef.current?.currentPuzzle;
    const resolveTimeout = sprintRulesDesignPreview?.arrowDuelReplyChallenge?.resolveTimeout;
    if (timeoutPuzzle?.kind !== "arrow_duel" || !resolveTimeout) {
      return;
    }
    try {
      applyArrowDuelReplyPreviewTransition(
        resolveTimeout({
          boardFen: boardFenRef.current,
          phase: arrowDuelReplyChallengePhase,
          puzzle: timeoutPuzzle,
          puzzleElapsedSeconds: arrowDuelReplyPuzzleElapsedSecondsRef.current
        }),
        timeoutPuzzle,
        timeoutPuzzle.puzzle.id,
        ""
      );
    } catch (caught) {
      commitBoardInputLocked(
        false,
        "arrow-duel-reply-preview-result-error",
        timeoutPuzzle.puzzle.id
      );
      setError(errorMessage(caught));
    }
  };
  useEffect(() => {
    if (
      !arrowDuelReplyChallengePreviewVisible
      || arrowDuelReplyChallengePhase !== "reply"
      || arrowDuelReplyAutoTimeoutMs === undefined
    ) {
      return undefined;
    }
    const timer = setTimeout(() => {
      arrowDuelReplyChallengeTimeoutHandlerRef.current();
    }, arrowDuelReplyAutoTimeoutMs);
    return () => clearTimeout(timer);
  }, [
    arrowDuelReplyAutoTimeoutMs,
    arrowDuelReplyChallengePhase,
    arrowDuelReplyChallengePreviewVisible
  ]);
  const currentBoardFen = boardFen ?? currentPuzzle?.currentFen ?? null;
  const displayedPuzzle = feedbackSnapshot?.currentPuzzle ?? currentPuzzle;
  const sessionEntryPreview = usePuzzleEntryPreview({
    boardRef,
    currentPuzzle: feedbackSnapshot ? undefined : currentPuzzle,
    entryKey: !feedbackSnapshot && isActive && state && currentPuzzle
      ? `${state.id}:${state.currentPuzzleIndex}:${currentPuzzle.puzzle.id}`
      : null,
    onCommittedMove: (move, preMoveFen) => {
      playCommittedMoveFeedback("opponent", move, preMoveFen);
    },
    onLastMove: setLastBoardMove,
    suppressedMovesRef: suppressedBoardMovesRef
  });
  puzzleEntryPreviewLockedRef.current = sessionEntryPreview.locked;
  const displayedBoardFen = sessionEntryPreview.displayFen
    ?? feedbackSnapshot?.boardFen
    ?? currentBoardFen;
  sessionBoardHandlersRef.current = {
    onIllegalMove(from, to) {
      onIllegalMove(from, to, {
        puzzleId: displayedPuzzle?.puzzle.id ?? null
      });
    },
    onMove(result) {
      void onBoardMove(result, {
        puzzleId: displayedPuzzle?.puzzle.id ?? null
      });
    }
  };
  const boardFlipped = displayedPuzzle ? shouldFlipBoard(displayedPuzzle) : false;
  const feedbackForCurrentPuzzle = feedbackPuzzleId && currentPuzzle?.puzzle.id === feedbackPuzzleId ? feedback : null;
  const boardFeedback = feedbackSnapshot?.feedback ?? feedbackForCurrentPuzzle;
  const boardPremoveWindow = boardInputLocked && boardInputLockMode === "premove";
  const boardGestureEnabled = Boolean(
    isActive
      && !isShowingFeedbackSnapshot
      && !sessionEntryPreview.locked
      && (!boardInputLocked || boardPremoveWindow)
  );
  const displayedSideToMove = displayedBoardFen ? sideToMove(displayedBoardFen) : null;
  const arrowDuelPromptSide = displayedArrowDuelPuzzle
    ? arrowDuelReplyChallengeDisplayPhase === "reply"
      ? oppositeMoveSide(sideToMove(displayedArrowDuelPuzzle.puzzle.initialFen))
      : sideToMove(displayedArrowDuelPuzzle.puzzle.initialFen)
    : displayedSideToMove;
  const submittedMoveForCurrentPuzzle =
    boardFeedback?.submittedMove && boardFeedback.submittedMove !== "__illegal__"
      ? arrowFromTo(boardFeedback.submittedMove)
      : null;
  const displayedLastBoardMove = feedbackSnapshot || boardFeedback ? null : lastBoardMove;
  const sessionBoardSquareTints = useBoardMoveSquareTints(
    queuedPuzzlePremoveMove ?? submittedMoveForCurrentPuzzle ?? displayedLastBoardMove,
    queuedPuzzlePremoveMove
      ? appTheme.colors.board.premoveSquare
      : submittedMoveForCurrentPuzzle
        ? moveFeedbackTint(appTheme, boardFeedback?.result ?? "wrong")
        : appTheme.colors.board.lastMoveSquare
  );
  const arrowDuelBoardRenderKey =
    displayedPuzzle?.kind === "arrow_duel" && state && displayedBoardFen
      ? `${state.id}:${displayedPuzzle.puzzle.id}:${displayedBoardFen}`
      : null;
  const markArrowDuelBoardReady = useCallback(() => {
    if (arrowDuelBoardRenderKey) {
      setReadyArrowDuelBoardKey(arrowDuelBoardRenderKey);
    }
  }, [arrowDuelBoardRenderKey]);

  function beginBoardSync(): number {
    const owner = nextBoardSyncOwnerRef.current + 1;
    nextBoardSyncOwnerRef.current = owner;
    boardSyncOwnerRef.current = owner;
    return owner;
  }

  function endBoardSync(owner: number): void {
    if (boardSyncOwnerRef.current === owner) {
      boardSyncOwnerRef.current = null;
    }
  }

  // Invalidates any in-flight board animations, handoffs, or premove replays.
  // Callers must commit the next input-lock revision right afterwards.
  function cancelPendingBoardOperations(): void {
    boardOperationGenerationRef.current += 1;
    boardSyncOwnerRef.current = null;
    suppressedBoardMovesRef.current = [];
    pendingPremoveRef.current = null;
    setQueuedPuzzlePremoveMove(null);
    setArrowDuelWhatIfVisible(false);
    const pendingContinue = arrowDuelReplyPreparationContinueRef.current;
    arrowDuelReplyPreparationContinueRef.current = null;
    pendingContinue?.();
  }

  function acknowledgeArrowDuelReplyPreparation(): void {
    setArrowDuelReplyPreparationAcknowledged(true);
    const continueReply = arrowDuelReplyPreparationContinueRef.current;
    arrowDuelReplyPreparationContinueRef.current = null;
    continueReply?.();
  }

  function isBoardSyncInProgress(): boolean {
    return boardSyncOwnerRef.current !== null;
  }

  function resolveResumedArrowDuelReplyState(
    resumed: SprintState,
    options: {
      allowInFlightHandoff: boolean;
      serviceBacked: boolean;
    }
  ): {
    awaitingHandoff: boolean;
    state: SprintState;
  } {
    const awaitingHandoff =
      options.allowInFlightHandoff &&
      isAwaitingArrowDuelReplyHandoff(resumed) &&
      isBoardSyncInProgress();
    if (
      options.serviceBacked &&
      isAwaitingArrowDuelReplyHandoff(resumed) &&
      !awaitingHandoff
    ) {
      return {
        awaitingHandoff: false,
        state: service.beginArrowDuelReply(captureLiveNowIso())
      };
    }
    return { awaitingHandoff, state: resumed };
  }

  function commitResumeBoardLock(
    resumed: SprintState,
    awaitingHandoff: boolean,
    unlockedReason: string
  ): number {
    return commitBoardInputLocked(
      awaitingHandoff,
      awaitingHandoff ? RESUME_AWAITING_ARROW_DUEL_REPLY_HANDOFF_REASON : unlockedReason,
      resumed.currentPuzzle?.puzzle.id ?? null
    );
  }

  function getCurrentBoardFen(): string | null {
    return boardFenRef.current;
  }

  function isPuzzleTimeoutInFlight(puzzleId: string): boolean {
    return puzzleTimeoutInFlightRef.current === puzzleId;
  }

  function markPuzzleTimeoutInFlight(puzzleId: string): void {
    puzzleTimeoutInFlightRef.current = puzzleId;
  }

  function clearPuzzleTimeoutInFlight(): void {
    puzzleTimeoutInFlightRef.current = null;
  }

  return {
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
  };
}

function shouldFlipBoard(currentPuzzle: CurrentPuzzleState): boolean {
  const perspectiveFen = currentPuzzle.kind === "arrow_duel"
    ? currentPuzzle.puzzle.initialFen
    : currentPuzzle.currentFen;
  return sideToMove(perspectiveFen) === "b";
}
