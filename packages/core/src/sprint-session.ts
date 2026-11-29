import { effectivePuzzleRating } from "./types.ts";
import type {
  AttemptEvent,
  CurrentPuzzleState,
  Puzzle,
  PuzzleFeedback,
  RatingRecord,
  SprintCommandResult,
  SprintConfig,
  SprintEndReason,
  SprintState
} from "./types.ts";
import { calculateSprintRatingChange, DEFAULT_RATING_DEVIATION, DEFAULT_VOLATILITY } from "./ratings.ts";
import {
  beginArrowDuelPuzzle,
  beginLinePuzzle,
  submitArrowDuelChoice,
  submitArrowDuelReply,
  submitLineMove
} from "./puzzle-session.ts";
import {
  resolveOpponentReplyConfig,
  resolvePuzzleTimingPolicy,
  sprintHasRunDeadline
} from "./sprint-config.ts";
import { isUnclearAttemptEligible } from "./attempt-clarity.ts";

export function startSprint(input: {
  id?: string;
  config: SprintConfig;
  puzzles: Puzzle[];
  ratingBefore: number;
  ratingBeforeRecord?: RatingRecord;
  now: string;
}): SprintState {
  if (input.puzzles.length === 0) {
    throw new Error("Cannot start a sprint without puzzles");
  }
  const startedAt = new Date(input.now);
  const opponentReply = resolveOpponentReplyConfig(
    input.config.mode,
    input.config.opponentReply
  );
  const config: SprintConfig = {
    ...input.config,
    puzzleTiming: resolvePuzzleTimingPolicy(
      input.config.puzzleTiming,
      input.config.perPuzzleSeconds
    ),
    ...(opponentReply === undefined ? {} : { opponentReply })
  };
  const deadlineAt = new Date(startedAt.getTime() + config.durationSeconds * 1000).toISOString();
  const state: SprintState = {
    id: input.id ?? generateId(),
    config,
    ratingGeneration: input.ratingBeforeRecord?.generation ?? 0,
    status: "active",
    startedAt: startedAt.toISOString(),
    deadlineAt,
    correctCount: 0,
    mistakeCount: 0,
    currentStreak: 0,
    bestStreak: 0,
    hasUserSubmittedMove: false,
    currentPuzzleIndex: 0,
    puzzles: input.puzzles,
    ratingBefore: input.ratingBefore,
    ratingGamesBefore: input.ratingBeforeRecord?.games ?? 0,
    ratingDeviationBefore: input.ratingBeforeRecord?.ratingDeviation ?? DEFAULT_RATING_DEVIATION,
    volatilityBefore: input.ratingBeforeRecord?.volatility ?? DEFAULT_VOLATILITY
  };
  return beginCurrentPuzzle(state, 0, startedAt.toISOString());
}

export function submitSprintMove(state: SprintState, move: string, now: string): SprintCommandResult {
  const timeAdvance = advanceSprintTime(state, now);
  if (timeAdvance.attempt || timeAdvance.state.status !== "active") {
    return timeAdvance;
  }
  const timedState = timeAdvance.state;
  if (!timedState.currentPuzzle) {
    throw new Error("Sprint has no current puzzle");
  }
  if (timedState.currentPuzzle.kind === "arrow_duel") {
    if (timedState.currentPuzzle.phase === "reply_handoff") {
      throw new Error("Arrow Duel reply handoff is still in progress");
    }
    if (timedState.currentPuzzle.phase === "reply") {
      const { state: puzzleState, feedback } = submitArrowDuelReply(
        timedState.currentPuzzle,
        move
      );
      const clocksResumed = resumeOpponentReplyClocks(timedState, now);
      return applyPuzzleFeedback(
        {
          ...clocksResumed,
          currentPuzzle: puzzleState
        },
        feedback,
        now
      );
    }
    const { state: puzzleState, feedback } = submitArrowDuelChoice(
      timedState.currentPuzzle,
      move,
      { opponentReply: timedState.config.opponentReply?.enabled === true }
    );
    const nextPuzzleState = puzzleState.phase === "reply_handoff"
      ? { ...puzzleState, replyPauseStartedAt: new Date(now).toISOString() }
      : puzzleState;
    return applyPuzzleFeedback(
      {
        ...timedState,
        currentPuzzle: nextPuzzleState
      },
      feedback,
      now
    );
  }

  const { state: puzzleState, feedback } = submitLineMove(timedState.currentPuzzle, move);
  return applyPuzzleFeedback(
    {
      ...timedState,
      currentPuzzle: puzzleState
    },
    feedback,
    now
  );
}

export function advanceSprintTime(state: SprintState, now: string): SprintCommandResult {
  if (state.status !== "active") {
    return { state };
  }
  if (
    state.currentPuzzle?.kind === "arrow_duel" &&
    state.currentPuzzle.phase === "reply_handoff"
  ) {
    return { state };
  }
  if (
    state.currentPuzzle?.kind === "arrow_duel" &&
    state.currentPuzzle.phase === "reply"
  ) {
    if (state.config.survival) {
      return { state };
    }
    const replyDeadlineAt = state.currentPuzzle.replyDeadlineAt;
    if (!replyDeadlineAt) {
      throw new Error("Arrow Duel reply has no deadline");
    }
    if (new Date(now).getTime() < new Date(replyDeadlineAt).getTime()) {
      return { state };
    }
    return applyOpponentReplyTimeout(state, now);
  }
  if (
    sprintHasRunDeadline(state.config) &&
    new Date(now).getTime() >= new Date(state.deadlineAt).getTime()
  ) {
    return {
      state: completeSprintForPolicy(state, "failed", "time_expired", state.deadlineAt),
      attempt: buildIncompleteAttempt(state)
    };
  }
  if (
    !state.currentPuzzleDeadlineAt ||
    new Date(now).getTime() < new Date(state.currentPuzzleDeadlineAt).getTime()
  ) {
    return { state };
  }
  if (!state.currentPuzzle) {
    throw new Error("Sprint has no current puzzle");
  }

  const attempt = buildTimeoutAttempt(state, now);
  const nextPuzzleIndex = state.currentPuzzleIndex + 1;
  const afterTimeout: SprintState = {
    ...state,
    mistakeCount: state.mistakeCount + 1,
    currentStreak: 0
  };
  if (reachedAttemptLimit(afterTimeout)) {
    return {
      state: completeSprintForPolicy(afterTimeout, "won", "attempt_limit", now),
      attempt
    };
  }
  if (afterTimeout.mistakeCount >= afterTimeout.config.maxMistakes) {
    return {
      state: completeSprintForPolicy(afterTimeout, "failed", "max_mistakes", now),
      attempt
    };
  }
  if (nextPuzzleIndex >= state.puzzles.length) {
    return {
      state: completeSprintForPolicy(afterTimeout, "failed", "puzzles_exhausted", now),
      attempt
    };
  }
  return {
    state: beginCurrentPuzzle(afterTimeout, nextPuzzleIndex, new Date(now).toISOString()),
    attempt
  };
}

export function beginArrowDuelReply(state: SprintState, now: string): SprintState {
  if (state.status !== "active") {
    throw new Error("Arrow Duel reply requires an active Sprint");
  }
  if (
    state.currentPuzzle?.kind !== "arrow_duel" ||
    state.currentPuzzle.phase !== "reply_handoff" ||
    !state.currentPuzzle.replyPauseStartedAt
  ) {
    throw new Error("Arrow Duel is not waiting to begin an opponent reply");
  }
  const opponentReply = state.config.opponentReply;
  if (!opponentReply?.enabled) {
    throw new Error("Opponent reply is disabled for this Sprint");
  }
  const startedAtMs = Math.max(
    new Date(state.currentPuzzle.replyPauseStartedAt).getTime(),
    new Date(now).getTime()
  );
  const replyStartedAt = new Date(startedAtMs).toISOString();
  return {
    ...state,
    currentPuzzle: {
      ...state.currentPuzzle,
      phase: "reply",
      replyStartedAt,
      ...(state.config.survival
        ? {}
        : {
            replyDeadlineAt: new Date(
              startedAtMs + opponentReply.seconds * 1000
            ).toISOString()
          })
    }
  };
}

export function pauseSprint(state: SprintState, now: string): SprintCommandResult {
  const advanced = advanceSprintTime(state, now);
  if (advanced.state.status !== "active") {
    return advanced;
  }
  const pausedAt = new Date(now).toISOString();
  return {
    state: {
      ...advanced.state,
      status: "paused",
      pausedAt,
      ...(advanced.state.survival === undefined
        ? {}
        : {
            survival: {
              ...advanced.state.survival,
              pauseCount: advanced.state.survival.pauseCount + 1,
              lastTouchedAt: pausedAt
            }
          })
    },
    ...(advanced.attempt === undefined ? {} : { attempt: advanced.attempt })
  };
}

export function resumeSprint(state: SprintState, now: string): SprintState {
  if (state.status !== "paused") {
    return state;
  }
  const pausedAt = state.pausedAt ? new Date(state.pausedAt).getTime() : new Date(now).getTime();
  const resumedAt = new Date(now).getTime();
  const pausedMs = Math.max(0, resumedAt - pausedAt);
  const {
    pausedAt: _pausedAt,
    ...withoutPausedAt
  } = state;
  return {
    ...withoutPausedAt,
    status: "active",
    deadlineAt: state.config.survival
      ? state.deadlineAt
      : shiftIso(state.deadlineAt, pausedMs),
    ...(state.currentPuzzleStartedAt
      ? { currentPuzzleStartedAt: shiftIso(state.currentPuzzleStartedAt, pausedMs) }
      : {}),
    ...(state.currentPuzzleDeadlineAt ? { currentPuzzleDeadlineAt: shiftIso(state.currentPuzzleDeadlineAt, pausedMs) } : {}),
    ...(state.currentPuzzle?.kind === "arrow_duel"
      ? {
          currentPuzzle: {
            ...state.currentPuzzle,
            ...(state.currentPuzzle.replyPauseStartedAt
              ? { replyPauseStartedAt: shiftIso(state.currentPuzzle.replyPauseStartedAt, pausedMs) }
              : {}),
            ...(state.currentPuzzle.replyStartedAt
              ? { replyStartedAt: shiftIso(state.currentPuzzle.replyStartedAt, pausedMs) }
              : {}),
            ...(state.currentPuzzle.replyDeadlineAt
              ? { replyDeadlineAt: shiftIso(state.currentPuzzle.replyDeadlineAt, pausedMs) }
              : {})
          }
        }
      : {}),
    totalPausedMs: (state.totalPausedMs ?? 0) + pausedMs
  };
}

export function abandonSprint(state: SprintState, now: string): SprintState {
  if (!state.hasUserSubmittedMove && state.mistakeCount === 0) {
    return completeSprint(state, "abandoned", "abandoned", now);
  }
  return completeSprintForPolicy(state, "failed", "abandoned", now);
}

export function serializeSprintView(state: SprintState): unknown {
  return {
    id: state.id,
    mode: state.config.mode,
    status: state.status,
    startedAt: state.startedAt,
    deadlineAt: state.deadlineAt,
    pausedAt: state.pausedAt,
    totalPausedMs: state.totalPausedMs ?? 0,
    completedAt: state.completedAt,
    endReason: state.endReason,
    correctCount: state.correctCount,
    mistakeCount: state.mistakeCount,
    currentStreak: state.currentStreak,
    bestStreak: state.bestStreak,
    hasUserSubmittedMove: state.hasUserSubmittedMove,
    targetCorrect: state.config.targetCorrect,
    maxMistakes: state.config.maxMistakes,
    ratingKey: state.config.ratingKey,
    ratingBefore: state.ratingBefore,
    ratingAfter: state.ratingAfter,
    currentPuzzleStartedAt: state.currentPuzzleStartedAt,
    currentPuzzleDeadlineAt: state.currentPuzzleDeadlineAt,
    currentPuzzle: state.currentPuzzle ? serializeCurrentPuzzleView(state.currentPuzzle) : null
  };
}

export function serializeCurrentPuzzleView(currentPuzzle: CurrentPuzzleState): unknown {
  if (currentPuzzle.kind === "arrow_duel") {
    return {
      kind: currentPuzzle.kind,
      puzzleId: currentPuzzle.puzzle.id,
      currentFen: currentPuzzle.currentFen,
      rating: effectivePuzzleRating(currentPuzzle.puzzle, "arrow_duel"),
      themes: currentPuzzle.puzzle.themes,
      candidates: currentPuzzle.candidates,
      selectedMove: currentPuzzle.selectedMove,
      phase: currentPuzzle.phase,
      replyStartedAt: currentPuzzle.replyStartedAt,
      replyDeadlineAt: currentPuzzle.replyDeadlineAt,
      solved: currentPuzzle.solved
    };
  }
  return {
    kind: currentPuzzle.kind,
    puzzleId: currentPuzzle.puzzle.id,
    currentFen: currentPuzzle.currentFen,
    rating: currentPuzzle.puzzle.rating,
    themes: currentPuzzle.puzzle.themes,
    playedMoves: currentPuzzle.playedMoves,
    userMoveNumber: Math.ceil(currentPuzzle.cursor / 2),
    solved: currentPuzzle.solved
  };
}

function applyOpponentReplyTimeout(
  state: SprintState,
  now: string
): SprintCommandResult {
  if (
    state.currentPuzzle?.kind !== "arrow_duel" ||
    state.currentPuzzle.phase !== "reply" ||
    !state.currentPuzzle.replyDeadlineAt
  ) {
    throw new Error("Cannot time out an inactive Arrow Duel reply");
  }
  const timedOutAt = state.currentPuzzle.replyDeadlineAt;
  const resumed = resumeOpponentReplyClocks(state, timedOutAt);
  const attempt = buildOpponentReplyTimeoutAttempt(resumed, timedOutAt);
  const nextPuzzleIndex = state.currentPuzzleIndex + 1;
  const afterTimeout: SprintState = {
    ...resumed,
    mistakeCount: resumed.mistakeCount + 1,
    currentStreak: 0
  };
  if (reachedAttemptLimit(afterTimeout)) {
    return {
      state: completeSprintForPolicy(afterTimeout, "won", "attempt_limit", timedOutAt),
      attempt
    };
  }
  if (afterTimeout.mistakeCount >= afterTimeout.config.maxMistakes) {
    return {
      state: completeSprintForPolicy(afterTimeout, "failed", "max_mistakes", timedOutAt),
      attempt
    };
  }
  if (nextPuzzleIndex >= state.puzzles.length) {
    return {
      state: completeSprintForPolicy(afterTimeout, "failed", "puzzles_exhausted", timedOutAt),
      attempt
    };
  }
  return {
    state: beginCurrentPuzzle(afterTimeout, nextPuzzleIndex, new Date(now).toISOString()),
    attempt
  };
}

function resumeOpponentReplyClocks(state: SprintState, completedAt: string): SprintState {
  if (
    state.currentPuzzle?.kind !== "arrow_duel" ||
    !state.currentPuzzle.replyPauseStartedAt
  ) {
    return state;
  }
  const pausedMs = Math.max(
    0,
    new Date(completedAt).getTime() -
      new Date(state.currentPuzzle.replyPauseStartedAt).getTime()
  );
  return {
    ...state,
    deadlineAt: shiftIso(state.deadlineAt, pausedMs),
    ...(state.currentPuzzleStartedAt
      ? { currentPuzzleStartedAt: shiftIso(state.currentPuzzleStartedAt, pausedMs) }
      : {}),
    ...(state.currentPuzzleDeadlineAt
      ? { currentPuzzleDeadlineAt: shiftIso(state.currentPuzzleDeadlineAt, pausedMs) }
      : {}),
    totalPausedMs: (state.totalPausedMs ?? 0) + pausedMs
  };
}

function buildOpponentReplyTimeoutAttempt(
  state: SprintState,
  timedOutAt: string
): AttemptEvent {
  if (state.currentPuzzle?.kind !== "arrow_duel") {
    throw new Error("Cannot build Arrow Duel reply timeout without its puzzle");
  }
  const expectedMove = state.currentPuzzle.puzzle.solutionMoves[1];
  if (!expectedMove) {
    throw new Error("Arrow Duel reply timeout has no expected move");
  }
  return {
    id: generateId(),
    source: "sprint",
    sessionId: state.id,
    puzzleId: state.currentPuzzle.puzzle.id,
    mode: state.config.mode,
    ratingKey: state.config.ratingKey,
    result: "timed_out",
    expectedMove,
    startedAt: state.currentPuzzleStartedAt ?? state.startedAt,
    completedAt: timedOutAt,
    elapsedMs: currentPuzzleElapsedMs(state, timedOutAt),
    timingStatus: "timed_out",
    ratingBefore: state.ratingBefore,
    arrowDuelCandidateOrder: [...state.currentPuzzle.candidates]
  };
}

function applyPuzzleFeedback(state: SprintState, feedback: PuzzleFeedback, now: string): SprintCommandResult {
  if (!state.currentPuzzle) {
    throw new Error("Sprint has no current puzzle");
  }
  const stateWithSubmittedMove: SprintState = {
    ...state,
    hasUserSubmittedMove: true
  };

  if (feedback.result === "correct" && !feedback.puzzleSolved) {
    return { state: stateWithSubmittedMove, feedback };
  }

  const attempt = buildAttemptEvent(stateWithSubmittedMove, feedback, now);
  const nextCorrectCount = state.correctCount + (feedback.result === "correct" ? 1 : 0);
  const nextMistakeCount = state.mistakeCount + (feedback.result === "wrong" ? 1 : 0);
  const nextCurrentStreak = feedback.result === "correct" ? state.currentStreak + 1 : 0;
  const nextBestStreak = Math.max(state.bestStreak, nextCurrentStreak);
  const updated: SprintState = {
    ...stateWithSubmittedMove,
    correctCount: nextCorrectCount,
    mistakeCount: nextMistakeCount,
    currentStreak: nextCurrentStreak,
    bestStreak: nextBestStreak
  };

  if (reachedAttemptLimit(updated)) {
    return {
      state: completeSprintForPolicy(updated, "won", "attempt_limit", now),
      feedback,
      attempt
    };
  }

  if (nextCorrectCount >= state.config.targetCorrect) {
    return {
      state: completeSprintForPolicy(
        updated,
        "won",
        state.config.survival ? "pool_cleared" : "target_reached",
        now
      ),
      feedback,
      attempt
    };
  }

  if (nextMistakeCount >= state.config.maxMistakes) {
    return {
      state: completeSprintForPolicy(
        updated,
        state.config.survival ? "won" : "failed",
        "max_mistakes",
        now
      ),
      feedback,
      attempt
    };
  }

  const nextPuzzleIndex = state.currentPuzzleIndex + 1;
  if (nextPuzzleIndex >= state.puzzles.length) {
    return {
      state: completeSprintForPolicy(
        updated,
        "won",
        state.config.survival ? "pool_cleared" : "puzzles_exhausted",
        now
      ),
      feedback,
      attempt
    };
  }

  return {
    state: beginCurrentPuzzle(updated, nextPuzzleIndex, new Date(now).toISOString()),
    feedback,
    attempt
  };
}

function buildAttemptEvent(state: SprintState, feedback: PuzzleFeedback, now: string): AttemptEvent {
  if (!state.currentPuzzle) {
    throw new Error("Cannot build attempt without current puzzle");
  }
  const attempt: AttemptEvent = {
    id: generateId(),
    source: "sprint",
    sessionId: state.id,
    puzzleId: state.currentPuzzle.puzzle.id,
    mode: state.config.mode,
    ratingKey: state.config.ratingKey,
    result: feedback.result,
    submittedMove: feedback.submittedMove,
    expectedMove: feedback.expectedMove,
    startedAt: state.currentPuzzleStartedAt ?? state.startedAt,
    completedAt: new Date(now).toISOString(),
    elapsedMs: currentPuzzleElapsedMs(state, now),
    ratingBefore: state.ratingBefore
  };
  const slowAfterSeconds = state.config.puzzleTiming?.slowAfterSeconds;
  if (
    slowAfterSeconds !== null &&
    slowAfterSeconds !== undefined &&
    attempt.elapsedMs! >= slowAfterSeconds * 1000
  ) {
    attempt.timingStatus = "slow";
    if (isUnclearAttemptEligible(attempt)) {
      attempt.unclear = true;
      attempt.unclearUpdatedAt = attempt.completedAt;
    }
  }
  if (state.currentPuzzle.kind === "arrow_duel") {
    attempt.arrowDuelCandidateOrder = [...state.currentPuzzle.candidates];
  }
  return attempt;
}

function buildTimeoutAttempt(state: SprintState, now: string): AttemptEvent {
  if (!state.currentPuzzle) {
    throw new Error("Cannot build timeout attempt without current puzzle");
  }
  const timedOutAt = state.currentPuzzleDeadlineAt ?? new Date(now).toISOString();
  const attempt: AttemptEvent = {
    id: generateId(),
    source: "sprint",
    sessionId: state.id,
    puzzleId: state.currentPuzzle.puzzle.id,
    mode: state.config.mode,
    ratingKey: state.config.ratingKey,
    result: "timed_out",
    expectedMove: expectedMoveForCurrentPuzzle(state.currentPuzzle),
    startedAt: state.currentPuzzleStartedAt ?? state.startedAt,
    completedAt: timedOutAt,
    elapsedMs: currentPuzzleElapsedMs(state, timedOutAt),
    timingStatus: "timed_out",
    ratingBefore: state.ratingBefore
  };
  if (state.currentPuzzle.kind === "arrow_duel") {
    attempt.arrowDuelCandidateOrder = [...state.currentPuzzle.candidates];
  }
  return attempt;
}

function beginCurrentPuzzle(
  state: SprintState,
  puzzleIndex: number,
  startedAt: string
): SprintState {
  const timeoutAfterSeconds = state.config.puzzleTiming?.timeoutAfterSeconds;
  const {
    currentPuzzleDeadlineAt: _currentPuzzleDeadlineAt,
    ...withoutCurrentPuzzleDeadline
  } = state;
  return {
    ...withoutCurrentPuzzleDeadline,
    currentPuzzleIndex: puzzleIndex,
    currentPuzzleStartedAt: startedAt,
    ...(timeoutAfterSeconds === null || timeoutAfterSeconds === undefined
      ? {}
      : {
          currentPuzzleDeadlineAt: new Date(
            new Date(startedAt).getTime() + timeoutAfterSeconds * 1000
          ).toISOString()
        }),
    currentPuzzle: buildCurrentPuzzle(
      state.config.mode,
      state.puzzles[puzzleIndex],
      candidateSeed(state, puzzleIndex)
    )
  };
}

function buildIncompleteAttempt(state: SprintState): AttemptEvent {
  if (!state.currentPuzzle) {
    throw new Error("Cannot build incomplete attempt without current puzzle");
  }
  const attempt: AttemptEvent = {
    id: generateId(),
    source: "sprint",
    sessionId: state.id,
    puzzleId: state.currentPuzzle.puzzle.id,
    mode: state.config.mode,
    ratingKey: state.config.ratingKey,
    result: "incomplete",
    expectedMove: expectedMoveForCurrentPuzzle(state.currentPuzzle),
    startedAt: state.currentPuzzleStartedAt ?? state.startedAt,
    completedAt: state.deadlineAt,
    elapsedMs: currentPuzzleElapsedMs(state, state.deadlineAt),
    ratingBefore: state.ratingBefore
  };
  const slowAfterSeconds = state.config.puzzleTiming?.slowAfterSeconds;
  if (
    slowAfterSeconds !== null &&
    slowAfterSeconds !== undefined &&
    attempt.elapsedMs! >= slowAfterSeconds * 1000
  ) {
    attempt.timingStatus = "slow";
    attempt.unclear = true;
    attempt.unclearUpdatedAt = attempt.completedAt;
  }
  if (state.currentPuzzle.kind === "arrow_duel") {
    attempt.arrowDuelCandidateOrder = [...state.currentPuzzle.candidates];
  }
  return attempt;
}

function currentPuzzleElapsedMs(state: SprintState, now: string): number {
  const startedAt = state.currentPuzzleStartedAt ?? state.startedAt;
  return Math.max(0, new Date(now).getTime() - new Date(startedAt).getTime());
}

function expectedMoveForCurrentPuzzle(currentPuzzle: CurrentPuzzleState): string {
  if (currentPuzzle.kind === "arrow_duel") {
    return currentPuzzle.correctMove;
  }
  const expectedMove = currentPuzzle.puzzle.solutionMoves[currentPuzzle.cursor];
  if (!expectedMove) {
    throw new Error("Timed out puzzle has no expected move");
  }
  return expectedMove;
}

function completeSprintWithRating(
  state: SprintState,
  status: "won" | "failed",
  reason: SprintEndReason,
  now: string
): SprintState {
  const ratingChange = calculateSprintRatingChange({
    rating: {
      rating: state.ratingBefore,
      ratingDeviation: state.ratingDeviationBefore,
      volatility: state.volatilityBefore,
      games: state.ratingGamesBefore ?? 0
    },
    won: status === "won"
  });
  return completeSprint({
    ...state,
    ratingAfter: ratingChange.ratingAfter,
    ratingDeviationAfter: ratingChange.ratingDeviationAfter,
    volatilityAfter: ratingChange.volatilityAfter
  }, status, reason, now);
}

function completeSprintForPolicy(
  state: SprintState,
  status: "won" | "failed",
  reason: SprintEndReason,
  now: string
): SprintState {
  return state.config.ratingPolicy === "unrated"
    ? completeSprint(state, status, reason, now)
    : completeSprintWithRating(state, status, reason, now);
}

function reachedAttemptLimit(state: SprintState): boolean {
  return state.config.maxAttempts !== undefined &&
    state.correctCount + state.mistakeCount >= state.config.maxAttempts;
}

function completeSprint(
  state: SprintState,
  status: "won" | "failed" | "abandoned",
  reason: SprintEndReason,
  now: string
): SprintState {
  const {
    currentPuzzle: _currentPuzzle,
    currentPuzzleStartedAt: _currentPuzzleStartedAt,
    currentPuzzleDeadlineAt: _currentPuzzleDeadlineAt,
    ...withoutActivePuzzle
  } = state;
  return {
    ...withoutActivePuzzle,
    status,
    endReason: reason,
    completedAt: new Date(now).toISOString()
  };
}

function buildCurrentPuzzle(mode: SprintConfig["mode"], puzzle: Puzzle | undefined, seed: string): CurrentPuzzleState {
  if (!puzzle) {
    throw new Error("No puzzle available");
  }
  if (mode === "arrow_duel") {
    return beginArrowDuelPuzzle(puzzle, seed);
  }
  return beginLinePuzzle(puzzle);
}

function candidateSeed(state: SprintState, puzzleIndex: number): string {
  const puzzle = state.puzzles[puzzleIndex];
  return `${state.id}:${puzzle?.id ?? "missing"}:${puzzleIndex}`;
}

function shiftIso(iso: string, deltaMs: number): string {
  return new Date(new Date(iso).getTime() + deltaMs).toISOString();
}

function generateId(): string {
  const cryptoLike = (globalThis as unknown as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoLike?.randomUUID) {
    return cryptoLike.randomUUID();
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export interface ActiveSprintDeadlines {
  opponentReplyClocksPaused: boolean;
  sprintDeadlineReached: boolean;
  puzzleDeadlineReached: boolean;
  replyDeadlineReached: boolean;
  anyReached: boolean;
}

/**
 * Returns true when an active sprint is waiting in Arrow Duel `reply_handoff`
 * and requires either an in-flight handoff animation or recovery via
 * `beginArrowDuelReply` before the player can submit a reply move.
 */
export function isAwaitingArrowDuelReplyHandoff(
  state: SprintState | null | undefined
): boolean {
  return (
    state?.status === "active" &&
    state.currentPuzzle?.kind === "arrow_duel" &&
    state.currentPuzzle.phase === "reply_handoff"
  );
}

/**
 * Evaluates whether an active non-survival sprint has reached its run, puzzle,
 * or Arrow Duel opponent-reply deadline at an explicit `nowMs` timestamp.
 */
export function evaluateActiveSprintDeadlines(
  state: SprintState,
  nowMs: number
): ActiveSprintDeadlines {
  if (state.status !== "active" || state.config.survival !== undefined) {
    return {
      opponentReplyClocksPaused: false,
      sprintDeadlineReached: false,
      puzzleDeadlineReached: false,
      replyDeadlineReached: false,
      anyReached: false
    };
  }
  const sprintDeadlineMs = new Date(state.deadlineAt).getTime();
  const puzzleDeadlineMs = state.currentPuzzleDeadlineAt
    ? new Date(state.currentPuzzleDeadlineAt).getTime()
    : null;
  const opponentReplyClocksPaused =
    state.currentPuzzle?.kind === "arrow_duel" &&
    state.currentPuzzle.phase !== "choice";
  const replyDeadlineMs =
    state.currentPuzzle?.kind === "arrow_duel" &&
    state.currentPuzzle.phase === "reply" &&
    state.currentPuzzle.replyDeadlineAt
      ? new Date(state.currentPuzzle.replyDeadlineAt).getTime()
      : null;
  const replyDeadlineReached = replyDeadlineMs !== null && nowMs >= replyDeadlineMs;
  const sprintDeadlineReached =
    !opponentReplyClocksPaused &&
    sprintHasRunDeadline(state.config) &&
    nowMs >= sprintDeadlineMs;
  const puzzleDeadlineReached =
    !opponentReplyClocksPaused &&
    puzzleDeadlineMs !== null &&
    nowMs >= puzzleDeadlineMs;
  return {
    opponentReplyClocksPaused,
    sprintDeadlineReached,
    puzzleDeadlineReached,
    replyDeadlineReached,
    anyReached: sprintDeadlineReached || puzzleDeadlineReached || replyDeadlineReached
  };
}

export interface SprintClockSnapshot {
  effectiveSessionNowMs: number;
  isUntimedRun: boolean;
  remainingMs: number;
  sprintElapsedMs: number;
  untimedRunElapsedMs: number;
}

/**
 * Computes the effective session timestamp, remaining countdown, and elapsed
 * run clocks for a sprint at an explicit `nowMs` timestamp.
 *
 * Untimed runs keep counting through Arrow Duel opponent-reply challenges,
 * which only pause countdowns.
 */
export function evaluateSprintClocks(
  state: SprintState | null,
  nowMs: number,
  options: { opponentReplyPauseActive?: boolean } = {}
): SprintClockSnapshot {
  const currentPuzzle = state?.currentPuzzle;
  const opponentReplyPauseStartedAt =
    options.opponentReplyPauseActive &&
    currentPuzzle?.kind === "arrow_duel" &&
    currentPuzzle.phase !== "choice"
      ? currentPuzzle.replyPauseStartedAt
      : undefined;
  const effectiveSessionNowMs = opponentReplyPauseStartedAt
    ? new Date(opponentReplyPauseStartedAt).getTime()
    : state?.status === "paused" && state.pausedAt
      ? new Date(state.pausedAt).getTime()
      : nowMs;
  const sprintElapsedMs = state
    ? Math.max(
        0,
        effectiveSessionNowMs -
          new Date(state.startedAt).getTime() -
          (state.totalPausedMs ?? 0)
      )
    : 0;
  const remainingMs = state
    ? Math.max(0, new Date(state.deadlineAt).getTime() - effectiveSessionNowMs)
    : 0;
  const isUntimedRun = state?.config.runClock === "untimed";
  const untimedRunElapsedMs = state && isUntimedRun
    ? Math.max(
        0,
        (state.completedAt
          ? new Date(state.completedAt).getTime()
          : state.status === "paused" && state.pausedAt
            ? new Date(state.pausedAt).getTime()
            : nowMs) -
          new Date(state.startedAt).getTime() -
          (state.totalPausedMs ?? 0)
      )
    : 0;
  return {
    effectiveSessionNowMs,
    isUntimedRun,
    remainingMs,
    sprintElapsedMs,
    untimedRunElapsedMs
  };
}
