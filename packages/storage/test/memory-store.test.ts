import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { MemoryStore, PracticeService } from "../src/index.ts";
import type { Puzzle } from "../../core/src/index.ts";

process.env.TZ = "UTC";

test("MemoryStore supports the practice service contract used by the mobile POC", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  assert.equal(store.countPuzzles(), 4);
  assert.equal(store.getPuzzle("00008")?.stockfishBestMove, "b2b1");
  assert.deepEqual(
    store.selectPuzzles({ mode: "standard", limit: 10, themes: ["hangingPiece"] }).map((puzzle) => puzzle.id),
    ["00008"]
  );
  assert.deepEqual(
    store.selectPuzzles({ mode: "standard", limit: 10, themes: ["mate", "hangingPiece"] }).map((puzzle) => puzzle.id),
    ["000hf", "00008"]
  );

  const sprint = service.startSprint(
    {
      mode: "standard",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 1,
      maxMistakes: 3,
      themes: ["hangingPiece"]
    },
    "2026-06-20T00:00:00.000Z"
  );
  assert.equal(service.getActiveSprint()?.id, sprint.id);
  service.submitMove("e6e7", "2026-06-20T00:00:05.000Z");
  service.submitMove("b3c1", "2026-06-20T00:00:10.000Z");
  const result = service.submitMove("h6c1", "2026-06-20T00:00:15.000Z");

  assert.equal(result.state.status, "won");
  assert.equal(service.getActiveSprint(), undefined);
  assert.equal(result.state.ratingAfter, 775);
  assert.equal(store.getRating("hangingPiece standard 5/20").games, 1);
  assert.ok((store.getRating("hangingPiece standard 5/20").ratingDeviation ?? 0) < 350);
  assert.equal(store.listAttempts({ result: "correct" }).length, 1);
});

test("MemoryStore records due reviews for wrong Arrow Duel choices", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  const sprint = service.startSprint(
    {
      mode: "arrow_duel",
      durationSeconds: 300,
      perPuzzleSeconds: 30,
      targetCorrect: 1,
      maxMistakes: 3,
      minRating: 1700,
      maxRating: 1800
    },
    "2026-06-20T12:00:00.000Z"
  );
  const currentPuzzle = sprint.currentPuzzle;
  assert.equal(currentPuzzle?.kind, "arrow_duel");
  const candidateOrder = currentPuzzle?.kind === "arrow_duel" ? currentPuzzle.candidates : [];
  const result = service.submitMove("f2g3", "2026-06-20T12:00:05.000Z");

  assert.deepEqual(result.attempt?.arrowDuelCandidateOrder, candidateOrder);
  assert.deepEqual(store.listAttempts({ result: "wrong" })[0]?.arrowDuelCandidateOrder, candidateOrder);
  const reviews = store.getDueReviews("2026-06-22T00:00:00.000Z");
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0]?.puzzleId, "00008");
  assert.equal(reviews[0]?.lastResult, "wrong");
  const fullQueue = service.listReviewQueue();
  assert.equal(fullQueue.length, 1);
  assert.equal(fullQueue[0]?.puzzleId, "00008");
  assert.equal(service.getDueReviews("2026-06-20T12:00:00.000Z").length, 0);
});

test("PracticeService records wrong and timed-out Arrow Duel replies in Review", async () => {
  const wrongStore = new MemoryStore();
  wrongStore.seedPuzzles(await loadFixturePuzzles());
  const wrongService = new PracticeService(wrongStore);
  const started = wrongService.startSprint({
    mode: "arrow_duel",
    durationSeconds: 300,
    perPuzzleSeconds: 30,
    targetCorrect: 1,
    maxMistakes: 3,
    minRating: 1700,
    maxRating: 1800
  }, "2026-06-20T12:00:00.000Z");
  assert.deepEqual(started.config.opponentReply, { enabled: true, seconds: 10 });

  const choice = wrongService.submitMove("b2b1", "2026-06-20T12:00:04.000Z");
  assert.equal(choice.attempt, undefined);
  assert.equal(choice.state.currentPuzzle?.kind, "arrow_duel");
  assert.equal(choice.state.currentPuzzle?.phase, "reply_handoff");
  wrongService.beginArrowDuelReply("2026-06-20T12:00:05.000Z");
  const wrong = wrongService.submitMove("e6d6", "2026-06-20T12:00:06.000Z");
  assert.equal(wrong.attempt?.result, "wrong");
  assert.equal(wrongStore.listAttempts().length, 1);
  assert.equal(wrongService.listReviewQueue().length, 1);

  const timeoutStore = new MemoryStore();
  timeoutStore.seedPuzzles(await loadFixturePuzzles());
  const timeoutService = new PracticeService(timeoutStore);
  timeoutService.startSprint({
    mode: "arrow_duel",
    durationSeconds: 300,
    perPuzzleSeconds: 30,
    targetCorrect: 1,
    maxMistakes: 3,
    minRating: 1700,
    maxRating: 1800,
    opponentReply: { enabled: true, seconds: 3 }
  }, "2026-06-20T13:00:00.000Z");
  timeoutService.submitMove("b2b1", "2026-06-20T13:00:04.000Z");
  timeoutService.beginArrowDuelReply("2026-06-20T13:00:05.000Z");
  const timedOut = timeoutService.advanceSprintTime("2026-06-20T13:00:08.000Z");

  assert.equal(timedOut.attempt?.result, "timed_out");
  assert.equal(timeoutStore.listAttempts().length, 1);
  assert.equal(timeoutService.listReviewQueue().length, 1);
});

test("PracticeService abandons during reply after the original Sprint deadline", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);
  service.startSprint({
    mode: "arrow_duel",
    durationSeconds: 60,
    perPuzzleSeconds: 30,
    targetCorrect: 2,
    maxMistakes: 3,
    minRating: 1700,
    maxRating: 1800
  }, "2026-06-20T12:00:00.000Z");
  service.submitMove("b2b1", "2026-06-20T12:00:59.000Z");
  service.beginArrowDuelReply("2026-06-20T12:01:00.000Z");

  const abandoned = service.abandonSprint("2026-06-20T12:01:01.000Z");

  assert.equal(abandoned.state.status, "failed");
  assert.equal(abandoned.state.endReason, "abandoned");
  assert.equal(service.getActiveSprint(), undefined);
});

test("MemoryStore sprint misses do not count as failed scheduled review lapses", () => {
  const store = new MemoryStore();
  const context = { puzzleId: "000hf", mode: "standard" as const, ratingKey: "standard 5/20" };

  const firstMiss = store.scheduleMistakeReview(context, "2026-06-20T00:00:00.000Z");
  const repeatedMiss = store.scheduleMistakeReview(context, "2026-06-20T12:00:00.000Z");
  const failedReview = store.recordReviewResult(context, "wrong", "2026-06-21T12:00:00.000Z");

  assert.equal(firstMiss.reviewCount, 0);
  assert.equal(firstMiss.lapseCount, 0);
  assert.equal(repeatedMiss.reviewCount, 0);
  assert.equal(repeatedMiss.lapseCount, 0);
  assert.equal(repeatedMiss.dueDay, "2026-06-21");
  assert.equal(failedReview.reviewCount, 1);
  assert.equal(failedReview.lapseCount, 1);
});

test("MemoryStore review result updates start at one day before expanding", () => {
  const store = new MemoryStore();
  const context = { puzzleId: "00008", mode: "standard" as const, ratingKey: "standard 5/20" };
  store.scheduleMistakeReview(context, "2026-06-20T12:00:00.000Z");

  const success = store.recordReviewResult(context, "correct", "2026-06-21T12:00:00.000Z");
  assert.equal(success.dueDay, "2026-06-22");
  assert.equal(success.intervalDays, 1);
  assert.equal(success.successStreak, 1);

  const secondSuccess = store.recordReviewResult(context, "correct", "2026-06-22T12:00:00.000Z");
  assert.equal(secondSuccess.dueDay, "2026-06-25");
  assert.equal(secondSuccess.intervalDays, 3);
  assert.equal(secondSuccess.successStreak, 2);
});

test("PracticeService prunes orphaned MemoryStore review queue rows", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  store.scheduleMistakeReview(
    { puzzleId: "000hf", mode: "standard", ratingKey: "standard 5/20" },
    "2026-06-20T00:00:00.000Z"
  );
  store.scheduleMistakeReview(
    { puzzleId: "missing-puzzle", mode: "standard", ratingKey: "standard 5/20" },
    "2026-06-20T00:00:00.000Z"
  );

  assert.equal(service.listReviewQueue().length, 2);
  assert.equal(service.getDueReviewItems("2026-06-22T00:00:00.000Z").length, 1);
  assert.equal(service.pruneOrphanedReviewQueue(), 1);
  assert.deepEqual(service.listReviewQueue().map((review) => review.puzzleId), ["000hf"]);
  assert.equal(service.pruneOrphanedReviewQueue(), 0);
});

test("PracticeService can promote the next future MemoryStore review date to due now", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  store.scheduleMistakeReview(
    { puzzleId: "next-morning", mode: "standard", ratingKey: "standard 5/20" },
    "2026-06-20T08:00:00.000Z"
  );
  store.scheduleMistakeReview(
    { puzzleId: "next-evening", mode: "standard", ratingKey: "standard 5/20" },
    "2026-06-20T18:00:00.000Z"
  );
  store.scheduleMistakeReview(
    { puzzleId: "later", mode: "standard", ratingKey: "standard 5/20" },
    "2026-06-21T12:00:00.000Z"
  );

  const result = service.promoteNextFutureReviewsToDue("2026-06-20T20:00:00.000Z");

  assert.deepEqual(result, {
    promotedCount: 2,
    promotedDate: "2026-06-21",
    dueDay: "2026-06-20"
  });
  assert.deepEqual(
    service.getDueReviews("2026-06-20T20:00:00.000Z").map((review) => review.puzzleId).sort(),
    ["next-evening", "next-morning"]
  );
  assert.equal(store.getReviewQueueState({ puzzleId: "later", mode: "standard", ratingKey: "standard 5/20" })?.dueDay, "2026-06-22");
});

test("PracticeService future review promotion is a MemoryStore no-op without future rows", () => {
  const service = new PracticeService(new MemoryStore());

  assert.deepEqual(service.promoteNextFutureReviewsToDue("2026-06-20T20:00:00.000Z"), { promotedCount: 0 });
});

test("PracticeService keeps paused sprints open and resumes through the store boundary", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  const sprint = service.startSprint(
    { mode: "standard", durationSeconds: 60, perPuzzleSeconds: 20, targetCorrect: 1, maxMistakes: 3, themes: ["hangingPiece"] },
    "2026-06-20T00:00:00.000Z"
  );
  const paused = service.pauseSprint("2026-06-20T00:00:10.000Z");

  assert.equal(paused.state.status, "paused");
  assert.equal(paused.attempt, undefined);
  assert.equal(service.getActiveSprint()?.id, sprint.id);
  assert.equal(store.clearSyncedHistory("2026-06-20T00:00:41.000Z").sprintSessions, 0);
  assert.equal(service.getActiveSprint()?.status, "paused");

  const resumed = service.resumeSprint("2026-06-20T00:00:40.000Z");
  assert.equal(resumed.status, "active");
  assert.equal(resumed.deadlineAt, "2026-06-20T00:01:30.000Z");

  service.submitMove("e6e7", "2026-06-20T00:00:45.000Z");
  service.submitMove("b3c1", "2026-06-20T00:00:50.000Z");
  const solved = service.submitMove("h6c1", "2026-06-20T00:00:55.000Z");
  assert.equal(solved.state.status, "won");
});

test("MemoryStore does not select duplicate puzzle positions for one sprint", async () => {
  const store = new MemoryStore();
  const puzzles = await loadFixturePuzzles();
  store.seedPuzzles([
    puzzles[0] as Puzzle,
    {
      ...(puzzles[0] as Puzzle),
      id: "00008-copy",
      initialFen: "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 37 91"
    },
    puzzles[1] as Puzzle
  ]);

  const selected = store.selectPuzzles({ mode: "standard", limit: 3 });

  assert.deepEqual(selected.map((puzzle) => puzzle.id), ["000hf", "00008"]);
});

test("MemoryStore supports deterministic seeded random puzzle selection", () => {
  const store = new MemoryStore();
  store.seedPuzzles(Array.from({ length: 12 }, (_, index) => simplePuzzle(`random-${index.toString().padStart(2, "0")}`)));

  assert.deepEqual(
    store.selectPuzzles({ mode: "standard", limit: 5 }).map((puzzle) => puzzle.id),
    ["random-00", "random-01", "random-02", "random-03", "random-04"]
  );

  const firstSeed = store.selectPuzzles({ mode: "standard", limit: 5, randomSeed: "seed-a" }).map((puzzle) => puzzle.id);
  const sameSeed = store.selectPuzzles({ mode: "standard", limit: 5, randomSeed: "seed-a" }).map((puzzle) => puzzle.id);
  const differentSeed = store.selectPuzzles({ mode: "standard", limit: 5, randomSeed: "seed-b" }).map((puzzle) => puzzle.id);

  assert.deepEqual(firstSeed, sameSeed);
  assert.notDeepEqual(firstSeed, differentSeed);
});

test("MemoryStore can scope future puzzle selection without deleting seeded puzzles", async () => {
  const store = new MemoryStore();
  const puzzles = await loadFixturePuzzles();
  store.seedPuzzles(puzzles);

  const selected = store.selectPuzzles({
    mode: "standard",
    limit: 10,
    includeIds: ["000hf"],
    rating: 1500
  });

  assert.deepEqual(selected.map((puzzle) => puzzle.id), ["000hf"]);
  assert.equal(store.getPuzzle("00008")?.id, "00008");
});

test("PracticeService changes puzzle selection scope without losing local state", async () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  const puzzles = await loadFixturePuzzles();

  service.setPuzzleSelectionScope([puzzles.find((puzzle) => puzzle.id === "000hf") as Puzzle]);
  service.setRating("standard 5/20", 625);
  service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 1, maxMistakes: 1, minRating: 1400, maxRating: 1500 },
    "2026-06-20T00:00:00.000Z"
  );
  service.submitMove("c4b5", "2026-06-20T00:00:05.000Z");

  assert.equal(service.listHistory({ result: "wrong" }) instanceof Array, true);
  assert.equal((service.listHistory({ result: "wrong" }) as unknown[]).length, 1);
  assert.equal(service.getRating("standard 5/20").rating, 600);
  assert.equal(service.getRating("standard 5/20").games, 1);

  service.setPuzzleSelectionScope([puzzles.find((puzzle) => puzzle.id === "00008") as Puzzle]);
  const nextSprint = service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 1, maxMistakes: 1, minRating: 1700, maxRating: 1800 },
    "2026-06-20T00:01:00.000Z"
  );

  assert.equal(nextSprint.currentPuzzle?.puzzle.id, "00008");
  assert.equal((service.listHistory({ result: "wrong" }) as unknown[]).length, 1);
  assert.equal(service.getRating("standard 5/20").rating, 600);
});

test("PracticeService persists settings through the store boundary", () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);

  const defaults = service.getSettings();
  assert.deepEqual(defaults, {
    appearance: "system",
    lightBoardTheme: "slate",
    darkBoardTheme: "graphite",
    pieceSet: "default",
    language: "system",
    arrowDuel: {
      opponentReplyEnabled: true
    },
    gameReview: {
      autoAddRecommendedToReview: false,
      autoSyncCooldownMinutes: 10
    },
    sync: {
      iCloudEnabled: true
    },
    notifications: {
      reviewReminder: {
        mode: "smart"
      }
    },
    moveFeedback: {
      soundEnabled: false,
      hapticsEnabled: true
    },
    premoveMode: "single",
    sprintGuides: {
      rulesSeen: false,
      activeSessionSeen: false,
      arrowDuelSeen: false,
      focusedRunSeen: false,
      arrowDuelReplyCueStage: 0
    },
    onboarding: {
      welcomeSeen: false,
      gamesGuideSeen: false,
      gameReviewGuideSeen: false
    }
  });

  const saved = service.saveSettings({
    appearance: "system",
    lightBoardTheme: "green",
    darkBoardTheme: "walnut",
    pieceSet: "cburnett",
    arrowDuel: {
      opponentReplyEnabled: true
    },
    sync: {
      iCloudEnabled: true
    },
    notifications: {
      reviewReminder: {
        mode: "fixed",
        fixedLocalTime: "20:30"
      }
    },
    moveFeedback: {
      soundEnabled: false,
      hapticsEnabled: true
    },
    premoveMode: "single",
    sprintGuides: {
      rulesSeen: true,
      activeSessionSeen: true,
      arrowDuelSeen: false,
      focusedRunSeen: true,
      arrowDuelReplyCueStage: 2
    }
  });

  saved.sync.iCloudEnabled = false;
  saved.notifications.reviewReminder = { mode: "off" };
  saved.moveFeedback.hapticsEnabled = false;
  assert.deepEqual(service.getSettings().sync, { iCloudEnabled: true });
  assert.deepEqual(service.getSettings().notifications.reviewReminder, { mode: "fixed", fixedLocalTime: "20:30" });
  assert.deepEqual(service.exportLocalData().settings, {
    appearance: "system",
    lightBoardTheme: "green",
    darkBoardTheme: "walnut",
    pieceSet: "cburnett",
    language: "system",
    arrowDuel: {
      opponentReplyEnabled: true
    },
    gameReview: {
      autoAddRecommendedToReview: false,
      autoSyncCooldownMinutes: 10
    },
    sync: {
      iCloudEnabled: true
    },
    notifications: {
      reviewReminder: {
        mode: "fixed",
        fixedLocalTime: "20:30"
      }
    },
    moveFeedback: {
      soundEnabled: false,
      hapticsEnabled: true
    },
    premoveMode: "single",
    sprintGuides: {
      rulesSeen: true,
      activeSessionSeen: true,
      arrowDuelSeen: false,
      focusedRunSeen: true,
      arrowDuelReplyCueStage: 2
    },
    onboarding: {
      welcomeSeen: false,
      gamesGuideSeen: false,
      gameReviewGuideSeen: false
    }
  });
});

test("PracticeService owns persisted Arrow Duel reply-cue transitions", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  service.acknowledgeArrowDuelReplyCue();
  assert.equal(service.getSettings().sprintGuides.arrowDuelReplyCueStage, 1);

  service.startSprint(
    {
      mode: "arrow_duel",
      durationSeconds: 300,
      perPuzzleSeconds: 30,
      targetCorrect: 1,
      maxMistakes: 3,
      minRating: 1700,
      maxRating: 1800,
      opponentReply: { enabled: true, seconds: 10 }
    },
    "2026-06-20T12:00:00.000Z"
  );

  assert.equal(service.getSettings().sprintGuides.arrowDuelReplyCueStage, 2);
});

test("PracticeService persists reminder preferences through the MemoryStore boundary", () => {
  const service = new PracticeService(new MemoryStore());

  assert.deepEqual(service.getReviewReminderPreference(), { mode: "smart" });
  assert.deepEqual(service.getReviewReminderSettings(), { kind: "smart" });

  const fixed = service.saveReviewReminderPreference({ mode: "fixed", fixedLocalTime: "08:15" });
  assert.deepEqual(fixed, { mode: "fixed", fixedLocalTime: "08:15" });
  assert.deepEqual(service.getSettings().notifications.reviewReminder, fixed);
  assert.deepEqual(service.getReviewReminderSettings(), { kind: "fixed", hour: 8, minute: 15 });

  fixed.fixedLocalTime = "23:59";
  assert.deepEqual(service.getReviewReminderPreference(), { mode: "fixed", fixedLocalTime: "08:15" });

  assert.deepEqual(service.saveReviewReminderPreference({ mode: "off" }), { mode: "off" });
  assert.deepEqual(service.getSettings().notifications.reviewReminder, { mode: "off" });
  assert.deepEqual(service.getReviewReminderSettings(), { kind: "off" });

  assert.throws(
    () => service.saveReviewReminderPreference({ mode: "fixed", fixedLocalTime: "8:15" }),
    /HH:mm/
  );
});

test("PracticeService selects standard sprint puzzles from the current run ELO window", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  store.saveRating({ key: "standard 5/20", generation: 0, rating: 1800, games: 3 });
  const service = new PracticeService(store);

  const sprint = service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 1, maxMistakes: 3 },
    "2026-06-20T00:00:00.000Z"
  );

  assert.equal(sprint.currentPuzzle?.puzzle.id, "00008");
});

test("PracticeService records an abandoned run after the first submitted move as a rated failure", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  store.saveRating({ key: "standard 5/20", generation: 0, rating: 800, games: 0 });
  const service = new PracticeService(store);

  const sprint = service.startSprint(
    {
      mode: "standard",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 2,
      maxMistakes: 3,
      minRating: 1400,
      maxRating: 1900
    },
    "2026-06-20T00:00:00.000Z"
  );
  assert.equal(sprint.currentPuzzle?.puzzle.id, "000hf");
  const firstMove = service.submitMove("e2e6", "2026-06-20T00:00:05.000Z");
  assert.equal((firstMove.feedback as { result?: string } | undefined)?.result, "correct");
  assert.equal(firstMove.state.status, "active");
  assert.equal(firstMove.state.correctCount, 0);
  assert.equal(firstMove.state.hasUserSubmittedMove, true);

  const abandoned = service.abandonSprint("2026-06-20T00:00:10.000Z");

  assert.equal(abandoned.state.status, "failed");
  assert.equal(abandoned.state.endReason, "abandoned");
  assert.equal(abandoned.state.correctCount, 0);
  assert.equal(abandoned.attempt, undefined);
  assert.ok(abandoned.state.ratingAfter !== undefined);
  assert.ok(abandoned.state.ratingAfter < 800);
  assert.equal(service.getRating("standard 5/20").rating, abandoned.state.ratingAfter);
  assert.equal(service.getRating("standard 5/20").games, 1);
  assert.equal(service.getActiveSprint(), undefined);
});

test("PracticeService exposes current-session mistake review items from MemoryStore", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  const sprint = service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 5, maxMistakes: 1 },
    "2026-06-20T00:00:00.000Z"
  );
  const result = service.submitMove("c4b5", "2026-06-20T00:00:05.000Z");

  assert.equal(result.state.status, "failed");
  assert.equal(store.listAttempts({ sessionId: sprint.id, result: "wrong" }).length, 1);
  const review = service.getSessionMistakeReview(sprint.id);
  assert.equal(review.length, 1);
  assert.equal(review[0]?.puzzle.id, "000hf");
  assert.equal(review[0]?.attempt.submittedMove, "c4b5");
});

test("PracticeService builds MemoryStore history view for a required time range and rating key", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  assert.deepEqual(service.listPlayedRatings(), []);

  service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 5, maxMistakes: 1 },
    "2026-06-20T12:00:00.000Z"
  );
  service.submitMove("c4b5", "2026-06-20T12:00:05.000Z");

  const view = service.getHistoryView({
    now: "2026-06-21T00:00:00.000Z",
    timeRange: "7d",
    ratingKey: "standard 5/20",
    result: "wrong",
    theme: "mate"
  });

  assert.equal(view.attempts.length, 1);
  assert.equal(view.attempts[0]?.ratingKey, "standard 5/20");
  assert.equal(view.attempts[0]?.puzzleId, "000hf");
  assert.equal(view.attempts[0]?.puzzleRating, 1485);
  assert.equal(service.getHistoryView({ ...view.query, maxRating: 1485 }).attempts.length, 1);
  assert.equal(service.getHistoryView({ ...view.query, minRating: 1486 }).attempts.length, 0);
  assert.deepEqual(view.query.themes, ["mate"]);
  assert.ok(view.availableThemes.includes("mateIn2"));
  assert.ok(!view.availableThemes.includes("mate"));
  assert.equal(view.elo.length, 1);
  assert.deepEqual(view.puzzleStats, [
    {
      puzzleId: "000hf",
      mode: "standard",
      ratingKey: "standard 5/20",
      correctCount: 0,
      wrongCount: 1,
      lastWrongAt: "2026-06-20T12:00:05.000Z",
      nextReviewDay: "2026-06-21"
    }
  ]);
  assert.equal(service.countHistory({ source: "sprint" }), 1);
  assert.equal(service.getHistoryAttempt(view.attempts[0]!.id)?.id, view.attempts[0]!.id);
  assert.equal(service.hasPlayedRatingKey("standard 5/20"), true);
  assert.deepEqual(service.listPracticeRatingActivity(), [{
    ratingKey: "standard 5/20",
    lastPlayedAt: "2026-06-20T12:00:05.000Z"
  }]);
  assert.deepEqual(
    service.getPracticeProgressSummary(
      new Date("2026-06-21T00:00:00.000Z").getTime(),
      "standard 5/20"
    ),
    {
      correctThisWeek: 0,
      accuracyThisWeek: 0,
      ratingDeltaThisWeek: view.elo[0]!.ratingAfter - view.elo[0]!.ratingBefore,
      wrongThisWeek: 1,
      netThisWeek: -1
    }
  );

  assert.deepEqual(
    service.listPlayedRatings().map((rating) => rating.key),
    ["standard 5/20"]
  );
  service.resetRating("standard 5/20");
  assert.deepEqual(
    service.listPlayedRatings().map((rating) => rating.key),
    ["standard 5/20"]
  );
  assert.equal(service.getHistoryView({ ...view.query, side: view.attempts[0]?.side === "white" ? "black" : "white" }).attempts.length, 0);
  assert.equal(service.getDueReviewItems("2026-06-21T12:00:05.000Z")[0]?.puzzle.id, "000hf");
  assert.deepEqual(
    service.getHistoryView({
      ...view.query,
      source: "sprint",
      minRating: 1485,
      maxRating: 1485,
      side: view.attempts[0]?.side,
      reviewStatus: "queued"
    }).attempts.map((attempt) => attempt.id),
    view.attempts.map((attempt) => attempt.id)
  );
  assert.deepEqual(
    service.getHistoryView({ ...view.query, reviewStatus: "queued" }).attempts.map((attempt) => attempt.id),
    view.attempts.map((attempt) => attempt.id)
  );
  assert.deepEqual(service.getHistoryView({ ...view.query, reviewStatus: "clear" }).attempts, []);
});

test("PracticeService builds MemoryStore history view across rating buckets when no rating key is selected", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  service.recordReviewAttempt({
    puzzleId: "000hf",
    mode: "standard",
    ratingKey: "standard 5/20",
    result: "wrong",
    submittedMove: "c4b5",
    expectedMove: "e2e6",
    startedAt: "2026-06-20T00:00:00.000Z"
  }, "2026-06-20T00:00:05.000Z");
  service.recordReviewAttempt({
    puzzleId: "00008",
    mode: "arrow_duel",
    ratingKey: "arrow duel 5/30",
    result: "correct",
    submittedMove: "b2b1",
    expectedMove: "b2b1",
    startedAt: "2026-06-20T00:01:00.000Z"
  }, "2026-06-20T00:01:05.000Z");

  const view = service.getHistoryView({
    now: "2026-06-21T00:00:00.000Z",
    timeRange: "max"
  });

  assert.deepEqual(
    view.attempts.map((attempt) => attempt.ratingKey).sort(),
    ["arrow duel 5/30", "standard 5/20"]
  );
  assert.deepEqual(view.performance.charts.rating, []);
});

test("PracticeService persists MemoryStore custom sprint configs after successful custom starts", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  service.startSprint(
    {
      mode: "custom",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 1,
      maxMistakes: 3,
      themes: ["hangingPiece"],
      persistCustomConfig: true
    },
    "2026-06-20T12:00:00.000Z"
  );
  service.submitMove("e6e7", "2026-06-20T00:00:05.000Z");
  service.submitMove("b3c1", "2026-06-20T00:00:10.000Z");
  service.submitMove("h6c1", "2026-06-20T00:00:15.000Z");
  service.startSprint(
    {
      mode: "custom",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 1,
      maxMistakes: 3,
      themes: ["hangingPiece"],
      persistCustomConfig: true
    },
    "2026-06-21T00:00:00.000Z"
  );

  assert.deepEqual(service.getActiveSprint()?.puzzles.map((puzzle) => puzzle.id), ["00008"]);
  assert.deepEqual(service.listCustomSprintConfigs(), [
    {
      id: "custom-custom-300-20-hangingPiece",
      mode: "custom",
      ratingKey: "hangingPiece custom 5/20",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 1,
      maxMistakes: 3,
      themes: ["hangingPiece"],
      lastStartedAt: "2026-06-21T00:00:00.000Z",
      playCount: 2
    }
  ]);
});

test("PracticeService selects and persists a canonical multiple-theme custom sprint", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  const sprint = service.startSprint(
    {
      mode: "custom",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 2,
      maxMistakes: 3,
      themes: ["mate", "hangingPiece", "mate"],
      persistCustomConfig: true
    },
    "2026-07-21T12:00:00.000Z"
  );

  assert.equal(sprint.config.ratingKey, "hangingPiece+mate custom 5/20");
  assert.deepEqual(sprint.config.themes, ["hangingPiece", "mate"]);
  assert.deepEqual(sprint.puzzles.map((puzzle) => puzzle.id), ["000hf", "00008"]);
  assert.deepEqual(service.listCustomSprintConfigs(), [
    {
      id: "custom-custom-300-20-hangingPiece+mate",
      mode: "custom",
      ratingKey: "hangingPiece+mate custom 5/20",
      durationSeconds: 300,
      perPuzzleSeconds: 20,
      targetCorrect: 2,
      maxMistakes: 3,
      themes: ["hangingPiece", "mate"],
      lastStartedAt: "2026-07-21T12:00:00.000Z",
      playCount: 1
    }
  ]);
});

test("PracticeService accepts a legacy singular theme command without broadening selection", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  const sprint = service.startSprint({
    mode: "custom",
    durationSeconds: 300,
    perPuzzleSeconds: 20,
    targetCorrect: 1,
    maxMistakes: 3,
    theme: "mate"
  }, "2026-07-21T12:00:00.000Z");

  assert.deepEqual(sprint.config.themes, ["mate"]);
  assert.equal(sprint.config.ratingKey, "mate custom 5/20");
  assert.deepEqual(sprint.puzzles.map((puzzle) => puzzle.id), ["000hf"]);
});

test("PracticeService clears synced MemoryStore history without resetting ratings or puzzles", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 5, maxMistakes: 1 },
    "2026-06-20T00:00:00.000Z"
  );
  service.submitMove("c4b5", "2026-06-20T00:00:05.000Z");

  assert.equal(store.countPuzzles(), 4);
  assert.equal((service.listHistory({ result: "wrong" }) as unknown[]).length, 1);
  assert.equal(service.getDueReviewItems("2026-06-21T00:00:05.000Z").length, 1);
  const exported = service.exportLocalData();
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.attempts.length, 1);
  assert.equal(exported.reviewQueue.length, 1);
  assert.equal(exported.sprintSessions.length, 1);
  assert.deepEqual(exported.ratings.map((rating) => rating.key), ["standard 5/20"]);
  const ratingBefore = service.getRating("standard 5/20");

  const result = service.clearSyncedHistory("2026-06-21T00:00:00.000Z");

  assert.deepEqual(result, {
    attempts: 1,
    reviewEvents: 0,
    reviewQueue: 1,
    sprintSessions: 1
  });
  assert.equal(store.countPuzzles(), 4);
  assert.deepEqual(service.listHistory(), []);
  assert.deepEqual(service.getDueReviewItems("2026-06-21T00:00:05.000Z"), []);
  assert.deepEqual(service.getHistoryView({
    now: "2026-06-21T00:00:00.000Z",
    timeRange: "max",
    ratingKey: "standard 5/20"
  }).attempts, []);
  assert.deepEqual(service.getRating("standard 5/20"), ratingBefore);
});

test("PracticeService manually adjusts MemoryStore ratings behind the service boundary", async () => {
  const store = new MemoryStore();
  const service = new PracticeService(store);
  store.saveRating({
    key: "standard 5/20",
    generation: 2,
    rating: 900,
    ratingDeviation: 180,
    volatility: 0.05,
    games: 4
  });

  const adjusted = service.setRating("standard 5/20", 725);

  assert.equal(adjusted.rating, 725);
  assert.equal(adjusted.generation, 3);
  assert.equal(adjusted.games, 0);
  assert.equal(adjusted.ratingDeviation, 100);
  assert.equal(adjusted.volatility, 0.05);
  assert.equal(service.getRating("standard 5/20").rating, 725);
  assert.equal(new PracticeService(store).getRating("standard 5/20").rating, 725);
  assert.throws(() => service.setRating("standard 5/20", 599), /at least 600/);
  assert.throws(() => service.setRating("standard 5/20", 700.5), /integer/);
});

test("PracticeService records official MemoryStore reviews in history without mixing queue contexts", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 5, maxMistakes: 1 },
    "2026-06-20T12:00:00.000Z"
  );
  service.submitMove("c4b5", "2026-06-20T12:00:05.000Z");

  service.recordReviewAttempt({
    puzzleId: "000hf",
    mode: "standard",
    ratingKey: "standard 5/20",
    result: "correct",
    submittedMove: "c4b5",
    expectedMove: "c4b5",
    startedAt: "2026-06-21T12:00:00.000Z"
  }, "2026-06-21T12:00:05.000Z");

  const all = service.getHistoryView({
    now: "2026-06-22T00:00:00.000Z",
    timeRange: "7d",
    ratingKey: "standard 5/20"
  });
  assert.deepEqual(all.attempts.map((attempt) => attempt.source), ["scheduled_review", "sprint"]);
  assert.deepEqual(
    service.getHistoryView({ ...all.query, source: "scheduled_review" }).attempts.map((attempt) => attempt.result),
    ["correct"]
  );
  assert.deepEqual(
    service.getHistoryView({ ...all.query, source: "scheduled_review" }).attempts.map((attempt) => ({
      startedAt: attempt.startedAt,
      completedAt: attempt.completedAt
    })),
    [{ startedAt: "2026-06-21T12:00:00.000Z", completedAt: "2026-06-21T12:00:05.000Z" }]
  );
  assert.deepEqual(
    service.getHistoryView({ ...all.query, source: "sprint" }).attempts.map((attempt) => attempt.result),
    ["wrong"]
  );
  assert.deepEqual(all.puzzleStats, [
    {
      puzzleId: "000hf",
      mode: "standard",
      ratingKey: "standard 5/20",
      correctCount: 1,
      wrongCount: 1,
      lastWrongAt: "2026-06-20T12:00:05.000Z",
      nextReviewDay: "2026-06-22"
    }
  ]);

  store.recordReviewResult({ puzzleId: "000hf", mode: "arrow_duel", ratingKey: "arrow duel 5/30" }, "wrong", "2026-06-21T00:01:00.000Z");
  assert.deepEqual(
    store.getDueReviews("2026-06-25T00:00:00.000Z").map((review) => `${review.puzzleId}:${review.mode}:${review.ratingKey}`).sort(),
    ["000hf:arrow_duel:arrow duel 5/30", "000hf:standard:standard 5/20"]
  );
});

test("PracticeService pages MemoryStore history over all available sprint attempts", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);

  service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 5, maxMistakes: 1 },
    "2026-05-20T00:00:00.000Z"
  );
  service.submitMove("c4b5", "2026-05-20T00:00:05.000Z");
  service.startSprint(
    { mode: "standard", durationSeconds: 300, perPuzzleSeconds: 20, targetCorrect: 5, maxMistakes: 1 },
    "2026-06-20T00:00:00.000Z"
  );
  service.submitMove("c4b5", "2026-06-20T00:00:05.000Z");

  const firstPage = service.getHistoryView({
    now: "2026-06-21T00:00:00.000Z",
    timeRange: "max",
    ratingKey: "standard 5/20",
    page: { limit: 1 }
  });
  assert.deepEqual(firstPage.page, {
    limit: 1,
    offset: 0,
    total: 2,
    hasMore: true
  });
  assert.equal(firstPage.attempts.length, 1);
  assert.equal(firstPage.attempts[0]?.completedAt, "2026-06-20T00:00:05.000Z");

  const secondPage = service.getHistoryView({
    ...firstPage.query,
    page: { limit: 1, offset: 1 }
  });
  assert.deepEqual(secondPage.page, {
    limit: 1,
    offset: 1,
    total: 2,
    hasMore: false
  });
  assert.equal(secondPage.attempts[0]?.completedAt, "2026-05-20T00:00:05.000Z");
});

test("PracticeService restores completed reviews for the current 4 AM review day", async () => {
  const store = new MemoryStore();
  store.seedPuzzles(await loadFixturePuzzles());
  const service = new PracticeService(store);
  const beforeRollover = new Date(2026, 5, 21, 3, 59, 0, 0).toISOString();
  const afterRollover = new Date(2026, 5, 21, 4, 1, 0, 0).toISOString();
  const currentReviewDay = new Date(2026, 5, 21, 12, 0, 0, 0).toISOString();

  service.recordReviewAttempt({
    puzzleId: "00008",
    mode: "standard",
    ratingKey: "standard 5/20",
    result: "wrong",
    submittedMove: "f2g3",
    expectedMove: "b2b1"
  }, beforeRollover);
  service.recordReviewAttempt({
    puzzleId: "000hf",
    mode: "standard",
    ratingKey: "standard 5/20",
    result: "correct",
    submittedMove: "e6f7",
    expectedMove: "e6f7"
  }, afterRollover);

  assert.deepEqual(
    service.listCompletedReviewsForDay(currentReviewDay).map((item) => ({
      puzzleId: item.puzzle.id,
      result: item.attempt.result
    })),
    [{ puzzleId: "000hf", result: "correct" }]
  );
});

async function loadFixturePuzzles(): Promise<Puzzle[]> {
  const contents = await readFile(resolve("fixtures/puzzles/presolved-sample.json"), "utf8");
  return JSON.parse(contents) as Puzzle[];
}

function simplePuzzle(id: string): Puzzle {
  const index = Number(id.slice(-2));
  const file = index % 8;
  const rank = index < 8 ? 2 : 3;
  return {
    id,
    initialFen: fenWithWhitePawn(file, rank),
    solutionMoves: ["e2e4"],
    rating: 600,
    themes: ["test"],
    source: "lichess",
    stockfishBestMove: "e2e4"
  };
}

function fenWithWhitePawn(file: number, rank: number): string {
  const rows = Array.from({ length: 8 }, () => Array.from({ length: 8 }, () => "1"));
  rows[0]![4] = "k";
  rows[7]![4] = "K";
  rows[8 - rank]![file] = "P";
  return `${rows.map(compactFenRow).join("/")} w - - 0 1`;
}

function compactFenRow(row: string[]): string {
  let output = "";
  let empty = 0;
  for (const cell of row) {
    if (cell === "1") {
      empty += 1;
      continue;
    }
    if (empty > 0) {
      output += String(empty);
      empty = 0;
    }
    output += cell;
  }
  return output + (empty > 0 ? String(empty) : "");
}

test("PracticeService saves the appearance override without touching other settings", () => {
  const service = new PracticeService(new MemoryStore());
  const before = service.getSettings();

  const saved = service.saveSettings({ ...before, appearance: "dark" });

  assert.equal(saved.appearance, "dark");
  assert.deepEqual({ ...service.getSettings(), appearance: "system" }, before);
  assert.equal(service.getSettings().appearance, "dark");
  assert.equal(service.exportLocalData().settings.appearance, "dark");
});
