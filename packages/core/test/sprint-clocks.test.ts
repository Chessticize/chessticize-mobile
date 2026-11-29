import assert from "node:assert/strict";
import test from "node:test";
import {
  beginArrowDuelReply,
  defaultSprintConfig,
  evaluateActiveSprintDeadlines,
  evaluateSprintClocks,
  isAwaitingArrowDuelReplyHandoff,
  pauseSprint,
  startSprint,
  startSurvival,
  submitSprintMove,
  survivalLevelForRating,
  type Puzzle
} from "../src/index.ts";

const START_ISO = "2026-11-28T12:00:00.000Z";
const START_MS = new Date(START_ISO).getTime();

const LINE_PUZZLE: Puzzle = {
  id: "clock-line-1",
  initialFen: "7k/8/5KQ1/8/8/8/8/8 w - - 0 1",
  rating: 900,
  solutionMoves: ["g6g7"],
  source: "synthetic",
  themes: ["mateIn1"]
};

const ARROW_DUEL_PUZZLE: Puzzle = {
  id: "clock-ad-1",
  initialFen: "7k/8/5KQ1/8/8/8/8/8 w - - 0 1",
  rating: 900,
  solutionMoves: ["g6e8", "h8h7"],
  source: "synthetic",
  stockfishBestMove: "g6g7",
  stockfishEval: 900,
  stockfishEvalAfterFirstMove: 120,
  themes: ["mateIn1"]
};

test("evaluateActiveSprintDeadlines checks exact boundary timestamps for puzzle and sprint deadlines", () => {
  const sprint = startSprint({
    id: "sprint-boundary",
    config: {
      ...defaultSprintConfig("standard"),
      durationSeconds: 180,
      perPuzzleSeconds: 30
    },
    puzzles: [LINE_PUZZLE],
    ratingBefore: 1000,
    now: START_ISO
  });

  const puzzleDeadlineMs = new Date(sprint.currentPuzzleDeadlineAt!).getTime();
  const sprintDeadlineMs = new Date(sprint.deadlineAt).getTime();

  // 1 ms before puzzle deadline: nothing reached
  assert.deepEqual(evaluateActiveSprintDeadlines(sprint, puzzleDeadlineMs - 1), {
    opponentReplyClocksPaused: false,
    sprintDeadlineReached: false,
    puzzleDeadlineReached: false,
    replyDeadlineReached: false,
    anyReached: false
  });

  // Exactly at puzzle deadline: puzzle deadline reached, sprint still active
  assert.deepEqual(evaluateActiveSprintDeadlines(sprint, puzzleDeadlineMs), {
    opponentReplyClocksPaused: false,
    sprintDeadlineReached: false,
    puzzleDeadlineReached: true,
    replyDeadlineReached: false,
    anyReached: true
  });

  // 1 ms before sprint deadline: puzzle deadline reached, sprint deadline not yet reached
  assert.deepEqual(evaluateActiveSprintDeadlines(sprint, sprintDeadlineMs - 1), {
    opponentReplyClocksPaused: false,
    sprintDeadlineReached: false,
    puzzleDeadlineReached: true,
    replyDeadlineReached: false,
    anyReached: true
  });

  // Exactly at sprint deadline: both puzzle and sprint deadlines reached
  assert.deepEqual(evaluateActiveSprintDeadlines(sprint, sprintDeadlineMs), {
    opponentReplyClocksPaused: false,
    sprintDeadlineReached: true,
    puzzleDeadlineReached: true,
    replyDeadlineReached: false,
    anyReached: true
  });
});

test("evaluateActiveSprintDeadlines pauses sprint/puzzle deadlines during Arrow Duel reply handoff and reply", () => {
  const started = startSprint({
    id: "ad-reply-deadlines",
    config: {
      ...defaultSprintConfig("arrow_duel"),
      durationSeconds: 120,
      perPuzzleSeconds: 30,
      opponentReply: { enabled: true, seconds: 10 }
    },
    puzzles: [ARROW_DUEL_PUZZLE],
    ratingBefore: 1000,
    now: START_ISO
  });

  // Submit the correct candidate to enter reply_handoff at t + 5s
  const handoff = submitSprintMove(
    started,
    "g6g7",
    new Date(START_MS + 5_000).toISOString()
  ).state;
  assert.equal(handoff.currentPuzzle?.kind, "arrow_duel");
  assert.equal(handoff.currentPuzzle.phase, "reply_handoff");

  // Even far past the original sprint/puzzle deadlines, handoff pauses all deadlines
  const farFutureMs = START_MS + 600_000;
  assert.deepEqual(evaluateActiveSprintDeadlines(handoff, farFutureMs), {
    opponentReplyClocksPaused: true,
    sprintDeadlineReached: false,
    puzzleDeadlineReached: false,
    replyDeadlineReached: false,
    anyReached: false
  });

  // Begin the reply phase at t + 7s -> replyDeadlineAt is t + 17s
  const replyState = beginArrowDuelReply(
    handoff,
    new Date(START_MS + 7_000).toISOString()
  );
  assert.equal(replyState.currentPuzzle?.kind, "arrow_duel");
  const replyDeadlineMs = new Date(replyState.currentPuzzle.replyDeadlineAt!).getTime();

  assert.deepEqual(evaluateActiveSprintDeadlines(replyState, replyDeadlineMs - 1), {
    opponentReplyClocksPaused: true,
    sprintDeadlineReached: false,
    puzzleDeadlineReached: false,
    replyDeadlineReached: false,
    anyReached: false
  });

  // Exactly at reply deadline: only replyDeadlineReached fires
  assert.deepEqual(evaluateActiveSprintDeadlines(replyState, replyDeadlineMs), {
    opponentReplyClocksPaused: true,
    sprintDeadlineReached: false,
    puzzleDeadlineReached: false,
    replyDeadlineReached: true,
    anyReached: true
  });
});

test("evaluateActiveSprintDeadlines ignores deadlines for paused, survival, and untimed run clocks", () => {
  const untimed = startSprint({
    id: "untimed-run",
    config: {
      ...defaultSprintConfig("standard"),
      runClock: "untimed",
      durationSeconds: 60,
      perPuzzleSeconds: 30
    },
    puzzles: [LINE_PUZZLE],
    ratingBefore: 1000,
    now: START_ISO
  });
  const sprintDeadlineMs = new Date(untimed.deadlineAt).getTime();
  const untimedEval = evaluateActiveSprintDeadlines(untimed, sprintDeadlineMs);
  assert.equal(untimedEval.sprintDeadlineReached, false);
  assert.equal(untimedEval.puzzleDeadlineReached, true);

  const paused = pauseSprint(untimed, new Date(START_MS + 10_000).toISOString()).state;
  assert.equal(evaluateActiveSprintDeadlines(paused, sprintDeadlineMs + 60_000).anyReached, false);

  const survival = startSurvival({
    id: "survival-run",
    challengeType: "puzzle",
    level: survivalLevelForRating(900),
    ratingSourceRunId: "standard",
    ratingSource: { key: "standard", generation: 0, rating: 900, games: 10 },
    packVersion: 1,
    packHash: "hash-1",
    eligibleCount: 1,
    selectionSeed: "seed-1",
    initialPuzzles: [LINE_PUZZLE],
    selectionStartPuzzleId: LINE_PUZZLE.id,
    selectionCursorPuzzleId: LINE_PUZZLE.id,
    selectionWrapped: false,
    poolExhaustedAfterBuffer: false,
    opponentReplyEnabled: false,
    bestBefore: null,
    now: START_ISO
  });
  assert.equal(evaluateActiveSprintDeadlines(survival, sprintDeadlineMs + 60_000).anyReached, false);
});

test("evaluateSprintClocks freezes countdowns on pause and Arrow Duel reply while untimed runs keep counting", () => {
  assert.deepEqual(evaluateSprintClocks(null, START_MS), {
    effectiveSessionNowMs: START_MS,
    isUntimedRun: false,
    remainingMs: 0,
    sprintElapsedMs: 0,
    untimedRunElapsedMs: 0
  });

  const started = startSprint({
    id: "clocks-untimed-ad",
    config: {
      ...defaultSprintConfig("arrow_duel"),
      runClock: "untimed",
      durationSeconds: 180,
      perPuzzleSeconds: 30,
      opponentReply: { enabled: true, seconds: 10 }
    },
    puzzles: [ARROW_DUEL_PUZZLE],
    ratingBefore: 1000,
    now: START_ISO
  });

  // Enter reply handoff at t + 5s, check clocks at t + 12s
  const handoff = submitSprintMove(
    started,
    "g6g7",
    new Date(START_MS + 5_000).toISOString()
  ).state;
  const replyClocks = evaluateSprintClocks(handoff, START_MS + 12_000, {
    opponentReplyPauseActive: true
  });
  assert.equal(replyClocks.effectiveSessionNowMs, START_MS + 5_000);
  assert.equal(replyClocks.sprintElapsedMs, 5_000);
  assert.equal(replyClocks.remainingMs, 175_000);
  assert.equal(replyClocks.isUntimedRun, true);
  // Untimed run clock continues counting through the opponent reply challenge.
  assert.equal(replyClocks.untimedRunElapsedMs, 12_000);

  // Paused sprint freezes both elapsed and remaining clocks at pausedAt
  const paused = pauseSprint(started, new Date(START_MS + 10_000).toISOString()).state;
  const pausedClocks = evaluateSprintClocks(paused, START_MS + 25_000);
  assert.equal(pausedClocks.effectiveSessionNowMs, START_MS + 10_000);
  assert.equal(pausedClocks.sprintElapsedMs, 10_000);
  assert.equal(pausedClocks.untimedRunElapsedMs, 10_000);
  assert.equal(pausedClocks.remainingMs, 170_000);
});

test("isAwaitingArrowDuelReplyHandoff identifies only active Arrow Duel runs in reply_handoff", () => {
  assert.equal(isAwaitingArrowDuelReplyHandoff(null), false);
  assert.equal(isAwaitingArrowDuelReplyHandoff(undefined), false);

  const lineSprint = startSprint({
    id: "handoff-line",
    config: defaultSprintConfig("standard"),
    puzzles: [LINE_PUZZLE],
    ratingBefore: 1000,
    now: START_ISO
  });
  assert.equal(isAwaitingArrowDuelReplyHandoff(lineSprint), false);

  const adSprint = startSprint({
    id: "handoff-ad",
    config: {
      ...defaultSprintConfig("arrow_duel"),
      opponentReply: { enabled: true, seconds: 10 }
    },
    puzzles: [ARROW_DUEL_PUZZLE],
    ratingBefore: 1000,
    now: START_ISO
  });
  assert.equal(isAwaitingArrowDuelReplyHandoff(adSprint), false);

  const inHandoff = submitSprintMove(
    adSprint,
    "g6g7",
    new Date(START_MS + 5_000).toISOString()
  ).state;
  assert.equal(isAwaitingArrowDuelReplyHandoff(inHandoff), true);

  const pausedInHandoff = pauseSprint(inHandoff, new Date(START_MS + 6_000).toISOString()).state;
  assert.equal(isAwaitingArrowDuelReplyHandoff(pausedInHandoff), false);

  const inReply = beginArrowDuelReply(inHandoff, new Date(START_MS + 7_000).toISOString());
  assert.equal(isAwaitingArrowDuelReplyHandoff(inReply), false);
});
