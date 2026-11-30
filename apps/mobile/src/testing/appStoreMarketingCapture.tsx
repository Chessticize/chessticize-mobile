import { Chess } from "chess.js";
import {
  addReviewDays,
  beginArrowDuelReply,
  createCustomPracticeRun,
  defaultPracticeRuns,
  defaultSprintConfig,
  reviewQueueForecast,
  startSprint,
  submitSprintMove,
  type AttemptEvent,
  type ExtractedGamePuzzle,
  type ImportedGameDraft,
  type MaiaGameState,
  type MoveClassification,
  type Puzzle,
  type RatingRecord,
  type ReviewQueueState,
  type SprintMode,
  type SprintState
} from "../../../../packages/core/src/index.ts";
import type { StoredGamePlyEval } from "../../../../packages/storage/src/game-review-store.ts";
import type { PracticeService } from "../../../../packages/storage/src/practice-service.ts";
import { reviewContextForUserPuzzle } from "../components/gameReview/gameReviewHelpers.ts";
import type { LanguagePreference } from "../i18n/index.ts";
import type { MobileBackPrimaryTab } from "../navigation/mobileBackContract.ts";
import type {
  ExportedSprintSession,
  LocalDataImport
} from "../../../../packages/storage/src/practice-store.ts";
import type { PreparedFocusedRun, TacticalProfileSnapshot } from "../../../../packages/storage/src/tactical-profile-service.ts";
import type { PersonalBestChallengeDesignPreview } from "../components/PersonalBestChallengeDesign.tsx";
import { buildSurvivalChallengePresentation } from "../components/survivalChallengePresentation.tsx";
import type {
  TacticalProfilePresentation,
  TacticalProfileScreen
} from "../components/tacticalProfilePresentation.ts";

const marketingStory = require(
  "../../../../config/app-store-marketing-story-v1.json"
) as AppStoreMarketingStory;
const bundledPuzzles = require(
  "../../../../fixtures/puzzles/bundled-core-pack.json"
) as Puzzle[];

type ActiveSnapshotContract = {
  correct: number;
  feedbackState: "neutral";
  maxMistakes: number;
  mistakes: number;
  puzzleElapsedSeconds: number;
  rating: number;
  runId: string;
  sprintRemainingSeconds: number;
  targetCorrect: number;
  candidateCount?: number;
};

type RecentAttemptContract = AttemptEvent & {
  runId: string;
  runName: string;
};

type AppStoreMarketingStory = {
  captureClock: {
    instant: string;
    timeZone: string;
  };
  contractStatus: "approved";
  fictionalUser: {
    activeSnapshots: {
      arrowDuel: ActiveSnapshotContract;
      standard: ActiveSnapshotContract;
    };
    customRun: {
      durationSeconds: number;
      id: string;
      maxMistakes: number;
      mode: "custom";
      modeLabel: string;
      name: string;
      perPuzzleSeconds: number;
      startingRating: number;
      targetCorrect: number;
      themeLabels: string[];
      themes: string[];
    };
    practiceActivity: {
      completedRunsLastEightWeeks: number;
      correctPreviousWeek: number;
      correctThisWeek: number;
    };
    ratingHistory: {
      latestRating: number;
      points: Array<{
        completedAt: string;
        rating: number;
      }>;
      ratingKey: string;
      recentAttempts: RecentAttemptContract[];
      runId: string;
      runLabel: string;
    };
    ratings: {
      arrowDuel: number;
      standard: number;
    };
    reviewQueue: {
      completedToday: number;
      nextSevenDays: number;
      overdue: number;
      remainingModes: {
        arrowDuel: number;
        standard: number;
      };
      remainingToday: number;
      scheduledToday: number;
      tomorrow: number;
      totalScheduled: number;
    };
  };
  frames: Array<{
    id: string;
    order: number;
  }>;
  releaseCampaign: ReleaseMarketingCampaign;
  locale: string;
  schemaVersion: 1;
  storyId: string;
};

type ReleaseMarketingCampaign = {
  id: "mobile-1.6-en-us";
  publicVersion: "1.6.0";
  status: "capture-plan";
  frames: Array<{
    appearance: "dark" | "light";
    id: string;
    order: number;
  }>;
};

export type AppStoreMarketingCaptureFixture = {
  appearance?: "dark" | "light";
  campaign?: {
    id: string;
    publicVersion: string;
    status: string;
  };
  captureInstantMs: number;
  frameId: string;
  initialActiveState?: SprintState;
  initialGameReview?: {
    gameId: string;
    initialPly?: number;
  };
  initialMaiaPlayOpen?: boolean;
  initialTab?: MobileBackPrimaryTab;
  personalBestChallengeDesignPreview?: PersonalBestChallengeDesignPreview;
  tacticalProfilePresentation?: TacticalProfilePresentation;
  themeCatalogPresentation?: {
    groups: ReadonlyArray<{
      label: string;
      themes: readonly string[];
    }>;
  };
};

const STANDARD_RUN_SNAPSHOT = {
  id: "standard",
  kind: "standard" as const,
  name: "Standard"
};
const ARROW_DUEL_RUN_SNAPSHOT = {
  id: "arrow-duel",
  kind: "arrow_duel" as const,
  name: "Arrow Duel"
};

export function appStoreMarketingCaptureFrameIds(): string[] {
  assertStoryContract();
  return marketingStory.frames
    .slice()
    .sort((left, right) => left.order - right.order)
    .map((frame) => frame.id);
}

export function appStoreMarketingReleaseCampaignFrameIds(): string[] {
  assertStoryContract();
  return marketingStory.releaseCampaign.frames
    .slice()
    .sort((left, right) => left.order - right.order)
    .map((frame) => frame.id);
}

export function loadAppStoreMarketingCaptureFixture(
  frameSpec: string,
  practiceService: PracticeService
): AppStoreMarketingCaptureFixture {
  assertStoryContract();
  if (frameSpec.startsWith("2.0:")) {
    return loadMarketing20Fixture(frameSpec.slice(4), practiceService);
  }
  const frameId = frameSpec;
  const releaseCampaignFrame = marketingStory.releaseCampaign.frames.find(
    (frame) => frame.id === frameId
  );
  if (!appStoreMarketingCaptureFrameIds().includes(frameId) && !releaseCampaignFrame) {
    throw new Error(`Unknown App Store marketing capture frame "${frameId}"`);
  }

  if (releaseCampaignFrame) {
    return loadReleaseCampaignFixture({
      frame: releaseCampaignFrame,
      frameId,
      practiceService
    });
  }

  practiceService.loadFixturePuzzles(bundledPuzzles);
  practiceService.importLocalData(marketingLocalData({
    includeSavedCustomRun: frameId !== "focus-your-practice"
  }));
  practiceService.saveSettings({
    appearance: "system",
    lightBoardTheme: "slate",
    darkBoardTheme: "graphite",
    pieceSet: "default",
    arrowDuel: {
      opponentReplyEnabled: true
    },
    sync: {
      iCloudEnabled: false
    },
    notifications: {
      reviewReminder: {
        mode: "off"
      }
    },
    moveFeedback: {
      soundEnabled: false,
      hapticsEnabled: false
    },
    sprintGuides: {
      rulesSeen: true,
      activeSessionSeen: true,
      arrowDuelSeen: true,
      focusedRunSeen: true
    }
  });

  const activeSnapshot = frameId === "build-tactical-intuition"
    ? marketingStory.fictionalUser.activeSnapshots.standard
    : frameId === "choose-the-best-move"
      ? marketingStory.fictionalUser.activeSnapshots.arrowDuel
      : undefined;

  return {
    captureInstantMs: Date.parse(marketingStory.captureClock.instant),
    frameId,
    ...(frameId === "focus-your-practice"
      ? {
          themeCatalogPresentation: {
            groups: [{
              label: "Piece tactics",
              themes: ["fork", "pin", "skewer", "discoveredAttack"]
            }]
          }
        }
      : {}),
    ...(activeSnapshot === undefined
      ? {}
      : {
          initialActiveState: buildActiveSnapshot(
            frameId === "choose-the-best-move" ? "arrow_duel" : "standard",
            activeSnapshot
          )
        })
  };
}

function loadReleaseCampaignFixture({
  frame,
  frameId,
  practiceService
}: {
  frame: ReleaseMarketingCampaign["frames"][number];
  frameId: string;
  practiceService: PracticeService;
}): AppStoreMarketingCaptureFixture {
  const captureInstant = marketingStory.captureClock.instant;
  practiceService.loadFixturePuzzles(bundledPuzzles);
  const history = require("../../../../fixtures/marketing-mobile-1.6-history.json") as { data: LocalDataImport };
  practiceService.importLocalData(history.data);
  practiceService.saveSettings({
    appearance: frame.appearance,
    lightBoardTheme: "slate",
    darkBoardTheme: "graphite",
    pieceSet: "default",
    arrowDuel: { opponentReplyEnabled: true },
    sync: { iCloudEnabled: false },
    notifications: { reviewReminder: { mode: "off" } },
    moveFeedback: { soundEnabled: false, hapticsEnabled: false },
    sprintGuides: {
      rulesSeen: true,
      activeSessionSeen: true,
      arrowDuelSeen: true,
      focusedRunSeen: true
    }
  });
  completeCampaignScheduledReviews(practiceService, captureInstant);
  const snapshot = practiceService.getTacticalProfileSnapshot(captureInstant);
  if (!snapshot) {
    throw new Error("1.6 marketing Tactical Profile fixture is unavailable");
  }
  const focused = practiceService.prepareFocusedRun("line", captureInstant);
  if (focused.status !== "ready") {
    throw new Error(`1.6 marketing Focused Run fixture is unavailable: ${focused.reason}`);
  }
  const tacticalProfilePresentation = tacticalProfileCapturePresentation(
    snapshot,
    focused.prepared,
    frameId === "focused-run" ? "focused_run" : "profile"
  );
  const activeSnapshot = frameId === "dark-arrow-duel"
    ? buildArrowDuelReplySnapshot(marketingStory.fictionalUser.activeSnapshots.arrowDuel)
    : undefined;
  const personalBestChallengeDesignPreview = frameId === "survival"
    ? {
        ...buildSurvivalChallengePresentation({
          currentState: null,
          nowMs: Date.parse(captureInstant),
          service: practiceService
        }),
        hubInitiallyVisible: true,
        homeGuideOnFirstEntry: false
      }
    : undefined;

  return {
    appearance: frame.appearance,
    campaign: {
      id: marketingStory.releaseCampaign.id,
      publicVersion: marketingStory.releaseCampaign.publicVersion,
      status: marketingStory.releaseCampaign.status
    },
    captureInstantMs: Date.parse(captureInstant),
    frameId,
    ...(activeSnapshot === undefined ? {} : {
      initialActiveState: activeSnapshot
    }),
    ...(personalBestChallengeDesignPreview === undefined ? {} : {
      personalBestChallengeDesignPreview
    }),
    ...(frameId === "tactical-profile" || frameId === "focused-run" ? {
      tacticalProfilePresentation
    } : {})
  };
}

function completeCampaignScheduledReviews(service: PracticeService, captureInstant: string): void {
  // Continue the same fictional user's real Review journey after their mixed
  // Runs: clear yesterday's queue, then complete two of today's reviews. The
  // scheduler owns every resulting due date; no capture-only queue is invented.
  const queue = service.listReviewQueue();
  const captureMs = Date.parse(captureInstant);
  const complete = (review: ReviewQueueState, completedAtMs: number) => {
    const puzzle = service.getPuzzle(review.puzzleId);
    const expectedMove = puzzle?.solutionMoves[1] ?? puzzle?.solutionMoves[0];
    if (!expectedMove) {
      throw new Error(`1.6 marketing Review puzzle is unavailable: ${review.puzzleId}`);
    }
    service.recordReviewAttempt({
      puzzleId: review.puzzleId,
      mode: review.mode,
      ratingKey: review.ratingKey,
      result: "correct",
      submittedMove: expectedMove,
      expectedMove,
      startedAt: new Date(completedAtMs - 10_000).toISOString()
    }, new Date(completedAtMs).toISOString());
  };
  queue.forEach((review, index) => complete(review, captureMs - 24 * 60 * 60 * 1_000 - index * 30_000));
  queue.slice(0, 2).forEach((review, index) => complete(review, captureMs - (index + 1) * 60_000));
}

function tacticalProfileCapturePresentation(
  snapshot: TacticalProfileSnapshot,
  prepared: PreparedFocusedRun,
  screen: TacticalProfileScreen
): TacticalProfilePresentation {
  const signals = snapshot.evaluation.signals.map((signal) => ({
    id: signal.id,
    taskFamily: signal.taskFamily,
    themeKey: signal.theme,
    themeLabel: humanizeTheme(signal.theme),
    kind: signal.reason === "completed_speed" ? "speed" as const : signal.reason,
    distinctPuzzleCount: signal.distinctPuzzleCount,
    distinctSessionCount: signal.distinctSessionCount,
    priorityLabel: signal.status === "recommended"
      ? signal.confidence === "very_high"
        ? "Recommended · strong evidence"
        : "Recommended"
      : "Collecting evidence",
    status: signal.status
  }));
  const focusedRun = {
    taskFamily: prepared.plan.taskFamily,
    title: prepared.plan.reasons.length > 1
      ? "Tactical focus"
      : `${humanizeTheme(prepared.plan.reasons[0]?.theme ?? "Tactical")} focus`,
    ratingLabel: `Puzzle-solving Rating ${prepared.plan.ratingAnchor.rating}`,
    durationLabel: formatDuration(prepared.config.durationSeconds),
    totalPuzzleCount: prepared.puzzles.length,
    allocations: [
      ...prepared.plan.reasons.map((reason, index) => ({
        id: reason.theme,
        label: humanizeTheme(reason.theme),
        puzzleCount: reason.count,
        tone: index === 0 ? "primary" as const : "secondary" as const
      })),
      {
        id: "mixed",
        label: "Mixed practice",
        puzzleCount: prepared.plan.mixedControlCount,
        tone: "mixed" as const
      }
    ]
  };
  return {
    phase: snapshot.phase,
    assurance: snapshot.assurance,
    screen,
    activeTaskFamily: "line",
    signals,
    unavailableFamilies: snapshot.unavailableFamilies,
    ...(snapshot.homeLeadSignalId === undefined ? {} : { homeLeadSignalId: snapshot.homeLeadSignalId }),
    ...(screen === "focused_run" ? { focusedRun } : {}),
    onIntent: () => undefined
  };
}

function humanizeTheme(theme: string): string {
  const words = theme
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  return words.length === 0 ? "Tactical pattern" : words[0]!.toUpperCase() + words.slice(1);
}

function formatDuration(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60} min` : `${Math.ceil(seconds / 60)} min`;
}

export function appStoreMarketingCaptureStory(): Readonly<AppStoreMarketingStory> {
  assertStoryContract();
  return marketingStory;
}

function marketingLocalData({
  includeSavedCustomRun
}: {
  includeSavedCustomRun: boolean;
}): LocalDataImport {
  const standardSessions = standardRatingSessions();
  const arrowDuelSessions = arrowDuelActivitySessions(
    marketingStory.fictionalUser.practiceActivity.completedRunsLastEightWeeks
      - standardSessions.length
  );
  const sessions = [...standardSessions, ...arrowDuelSessions];
  assertPracticeActivity(sessions);
  const recentAttempts = marketingStory.fictionalUser.ratingHistory.recentAttempts
    .map(({ runId: _runId, runName: _runName, ...attempt }) => ({ ...attempt }));
  const completedReviews = completedReviewAttempts();

  return {
    schemaVersion: 1,
    settings: {
      appearance: "system",
      lightBoardTheme: "slate",
      darkBoardTheme: "graphite",
      pieceSet: "default",
      arrowDuel: {
        opponentReplyEnabled: true
      },
      sync: {
        iCloudEnabled: false
      },
      notifications: {
        reviewReminder: {
          mode: "off"
        }
      },
      moveFeedback: {
        soundEnabled: false,
        hapticsEnabled: false
      },
      sprintGuides: {
        rulesSeen: true,
        activeSessionSeen: true,
        arrowDuelSeen: true,
        focusedRunSeen: true
      }
    },
    ratings: ratingRecords(
      standardSessions.length,
      arrowDuelSessions.length,
      includeSavedCustomRun
    ),
    attempts: [...recentAttempts, ...completedReviews],
    reviewQueue: reviewQueue(),
    reviewRemovals: [],
    sprintSessions: sessions,
    practiceRuns: marketingPracticeRuns(includeSavedCustomRun)
  };
}

function ratingRecords(
  standardGames: number,
  arrowDuelGames: number,
  includeSavedCustomRun: boolean
): RatingRecord[] {
  const ratings: RatingRecord[] = [
    {
      key: marketingStory.fictionalUser.ratingHistory.ratingKey,
      generation: 0,
      rating: marketingStory.fictionalUser.ratings.standard,
      ratingDeviation: 90,
      volatility: 0.06,
      games: standardGames
    },
    {
      key: defaultSprintConfig("arrow_duel").ratingKey,
      generation: 0,
      rating: marketingStory.fictionalUser.ratings.arrowDuel,
      ratingDeviation: 105,
      volatility: 0.06,
      games: arrowDuelGames
    }
  ];
  if (includeSavedCustomRun) {
    ratings.push({
      key: `run:${marketingStory.fictionalUser.customRun.id}`,
      generation: 0,
      rating: marketingStory.fictionalUser.customRun.startingRating,
      ratingDeviation: 350,
      volatility: 0.06,
      games: 0
    });
  }
  return ratings;
}

function marketingPracticeRuns(includeSavedCustomRun: boolean) {
  const builtIns = defaultPracticeRuns();
  if (!includeSavedCustomRun) {
    return builtIns;
  }
  const contract = marketingStory.fictionalUser.customRun;
  return [
    ...builtIns,
    createCustomPracticeRun({
      id: contract.id,
      name: contract.name,
      mode: contract.mode,
      durationSeconds: contract.durationSeconds,
      perPuzzleSeconds: contract.perPuzzleSeconds,
      targetCorrect: contract.targetCorrect,
      maxMistakes: contract.maxMistakes,
      themes: contract.themes,
      homeOrder: builtIns.length,
      updatedAt: marketingStory.captureClock.instant,
      existingRuns: builtIns
    })
  ];
}

function standardRatingSessions(): ExportedSprintSession[] {
  const points = marketingStory.fictionalUser.ratingHistory.points;
  const sessionNumbers = [1, 4, 8, 12, 17, 18];
  if (points.length !== sessionNumbers.length) {
    throw new Error("Marketing Rating history must define six Standard checkpoints");
  }
  let ratingBefore = 875;
  return points.map((point, index) => {
    const ratingAfter = point.rating;
    const id = `marketing-standard-run-${String(sessionNumbers[index]).padStart(2, "0")}`;
    const session: ExportedSprintSession = {
      id,
      mode: "standard",
      ratingKey: marketingStory.fictionalUser.ratingHistory.ratingKey,
      ratingGeneration: 0,
      startedAt: shiftIso(point.completedAt, -5 * 60 * 1000),
      completedAt: point.completedAt,
      status: "won",
      correctCount: index >= 4 ? 9 : 7 + (index % 3),
      mistakeCount: index % 2,
      ratingBefore,
      ratingAfter,
      run: STANDARD_RUN_SNAPSHOT,
      config: defaultSprintConfig("standard")
    };
    ratingBefore = ratingAfter;
    return session;
  });
}

function arrowDuelActivitySessions(count: number): ExportedSprintSession[] {
  const schedule = [
    ["2026-06-03T18:00:00.000Z", 7],
    ["2026-06-20T18:00:00.000Z", 7],
    ["2026-07-10T18:00:00.000Z", 7],
    ["2026-07-15T18:00:00.000Z", 8],
    ["2026-07-16T18:00:00.000Z", 8],
    ["2026-07-18T18:00:00.000Z", 8],
    ["2026-07-19T18:00:00.000Z", 8],
    ["2026-07-20T18:00:00.000Z", 9],
    ["2026-07-22T18:00:00.000Z", 8],
    ["2026-07-24T18:00:00.000Z", 8],
    ["2026-07-25T18:00:00.000Z", 9],
    ["2026-07-27T18:00:00.000Z", 9]
  ] as const;
  if (count !== schedule.length) {
    throw new Error("Marketing activity contract requires twelve Arrow Duel Runs");
  }
  let ratingBefore = 800;
  return schedule.map(([completedAt, correctCount], index) => {
    const isLast = index === count - 1;
    const ratingAfter = isLast
      ? marketingStory.fictionalUser.ratings.arrowDuel
      : 800 + Math.round(((index + 1) * 75) / Math.max(1, count));
    const session: ExportedSprintSession = {
      id: `marketing-arrow-duel-run-${String(index + 1).padStart(2, "0")}`,
      mode: "arrow_duel",
      ratingKey: defaultSprintConfig("arrow_duel").ratingKey,
      ratingGeneration: 0,
      startedAt: shiftIso(completedAt, -5 * 60 * 1000),
      completedAt,
      status: "won",
      correctCount,
      mistakeCount: index % 3 === 0 ? 1 : 0,
      ratingBefore,
      ratingAfter,
      run: ARROW_DUEL_RUN_SNAPSHOT,
      config: defaultSprintConfig("arrow_duel")
    };
    ratingBefore = ratingAfter;
    return session;
  });
}

function assertPracticeActivity(sessions: ExportedSprintSession[]): void {
  const activity = marketingStory.fictionalUser.practiceActivity;
  const nowMs = Date.parse(marketingStory.captureClock.instant);
  const weekMs = 7 * 24 * 60 * 60 * 1000;
  const correctBetween = (startMs: number, endMs: number) => sessions
    .filter((session) => {
      const completedAtMs = Date.parse(session.completedAt ?? "");
      return completedAtMs >= startMs && completedAtMs < endMs;
    })
    .reduce((total, session) => total + session.correctCount, 0);
  if (
    sessions.length !== activity.completedRunsLastEightWeeks
    || correctBetween(nowMs - weekMs, nowMs + 1) !== activity.correctThisWeek
    || correctBetween(nowMs - 2 * weekMs, nowMs - weekMs) !== activity.correctPreviousWeek
  ) {
    throw new Error("Marketing practice activity does not match the approved totals");
  }
}

function completedReviewAttempts(): AttemptEvent[] {
  const contracts = marketingStory.fictionalUser.reviewQueue;
  const puzzleIds = activeSnapshotPuzzles("arrow_duel", contracts.completedToday)
    .map((puzzle) => puzzle.id);
  return puzzleIds.map((puzzleId, index) => {
    const puzzle = puzzleById(puzzleId);
    const completedAt = new Date(
      Date.parse(marketingStory.captureClock.instant) - (index + 1) * 12 * 60 * 1000
    ).toISOString();
    const expectedMove = puzzle.solutionMoves[1] ?? puzzle.solutionMoves[0]!;
    return {
      id: `marketing-completed-review-${index + 1}`,
      source: "scheduled_review",
      sessionId: `marketing-review-session-${index + 1}`,
      puzzleId,
      mode: "arrow_duel",
      ratingKey: defaultSprintConfig("arrow_duel").ratingKey,
      result: "correct",
      submittedMove: expectedMove,
      expectedMove,
      startedAt: shiftIso(completedAt, -10_000),
      completedAt,
      elapsedMs: 10_000,
      ratingBefore: marketingStory.fictionalUser.ratings.arrowDuel
    };
  });
}

function reviewQueue(): ReviewQueueState[] {
  const contract = marketingStory.fictionalUser.reviewQueue;
  const puzzleIds = fixturePuzzleIds(contract.totalScheduled, 80);
  const today = "2026-07-28";
  const dueDays = [
    ...Array.from({ length: contract.remainingToday }, () => today),
    ...Array.from({ length: contract.tomorrow }, () => "2026-07-29"),
    ...Array.from(
      { length: contract.nextSevenDays - contract.tomorrow },
      (_, index) => addReviewDays(today, index + 2)
    )
  ];
  if (dueDays.length !== contract.totalScheduled) {
    throw new Error("Marketing Review workload does not add up to its total");
  }
  const queue = dueDays.map((dueDay, index): ReviewQueueState => {
    const isRemainingArrowDuel =
      index >= contract.remainingModes.standard
      && index < contract.remainingToday;
    return {
      puzzleId: puzzleIds[index]!,
      mode: isRemainingArrowDuel ? "arrow_duel" : "standard",
      ratingKey: isRemainingArrowDuel
        ? defaultSprintConfig("arrow_duel").ratingKey
        : marketingStory.fictionalUser.ratingHistory.ratingKey,
      dueDay,
      intervalDays: 1 + (index % 7),
      reviewCount: index % 3,
      successStreak: index % 2,
      lapseCount: 0,
      lastResult: index === 0 ? "wrong" : "correct",
      lastReviewedAt: "2026-07-20T18:00:00.000Z",
      enrolledAt: "2026-07-10T18:00:00.000Z"
    };
  });
  const forecast = reviewQueueForecast(
    queue,
    marketingStory.captureClock.instant,
    marketingStory.captureClock.timeZone
  );
  if (
    forecast.todayCount !== contract.remainingToday
    || forecast.tomorrowCount !== contract.tomorrow
    || forecast.nextSevenDaysCount !== contract.nextSevenDays
    || forecast.totalCount !== contract.totalScheduled
    || forecast.overdueCount !== contract.overdue
  ) {
    throw new Error("Marketing Review fixture does not match its approved forecast");
  }
  return queue;
}

function buildArrowDuelReplySnapshot(contract: ActiveSnapshotContract): SprintState {
  const choiceSnapshot = buildActiveSnapshot("arrow_duel", contract);
  const currentPuzzle = choiceSnapshot.currentPuzzle;
  if (currentPuzzle?.kind !== "arrow_duel" || currentPuzzle.phase !== "choice") {
    throw new Error("1.6 Arrow Duel capture must start from a choice state");
  }
  const captureMs = Date.parse(marketingStory.captureClock.instant);
  const handoff = submitSprintMove(
    choiceSnapshot,
    currentPuzzle.correctMove,
    new Date(captureMs - 2_000).toISOString()
  );
  if (handoff.state.currentPuzzle?.kind !== "arrow_duel" || handoff.state.currentPuzzle.phase !== "reply_handoff") {
    throw new Error("1.6 Arrow Duel capture could not reach the opponent reply handoff");
  }
  const replying = beginArrowDuelReply(handoff.state, new Date(captureMs - 1_000).toISOString());
  if (replying.currentPuzzle?.kind !== "arrow_duel" || replying.currentPuzzle.phase !== "reply") {
    throw new Error("1.6 Arrow Duel capture could not reach the opponent reply");
  }
  return replying;
}

function buildActiveSnapshot(
  mode: Extract<SprintMode, "arrow_duel" | "standard">,
  contract: ActiveSnapshotContract
): SprintState {
  const nowMs = Date.parse(marketingStory.captureClock.instant);
  const puzzles = activeSnapshotPuzzles(mode, contract.targetCorrect + contract.maxMistakes);
  const config = {
    ...defaultSprintConfig(mode),
    targetCorrect: contract.targetCorrect,
    maxMistakes: contract.maxMistakes
  };
  const startedAtMs =
    nowMs - (config.durationSeconds - contract.sprintRemainingSeconds) * 1000;
  const currentPuzzleStartedAtMs = nowMs - contract.puzzleElapsedSeconds * 1000;
  const started = startSprint({
    id: `marketing-${mode}-snapshot`,
    config,
    puzzles,
    ratingBefore: contract.rating,
    now: new Date(startedAtMs).toISOString()
  });
  const currentPuzzle = started.currentPuzzle;
  if (!currentPuzzle) {
    throw new Error(`Marketing ${mode} snapshot has no active puzzle`);
  }
  if (
    mode === "arrow_duel"
    && (
      currentPuzzle.kind !== "arrow_duel"
      || currentPuzzle.candidates.length !== contract.candidateCount
    )
  ) {
    throw new Error("Marketing Arrow Duel snapshot must expose two neutral candidates");
  }

  return {
    ...started,
    correctCount: contract.correct,
    mistakeCount: contract.mistakes,
    currentStreak: contract.correct,
    bestStreak: contract.correct,
    hasUserSubmittedMove: contract.correct > 0,
    currentPuzzleIndex: contract.correct + contract.mistakes,
    deadlineAt: new Date(nowMs + contract.sprintRemainingSeconds * 1000).toISOString(),
    currentPuzzleStartedAt: new Date(currentPuzzleStartedAtMs).toISOString(),
    currentPuzzleDeadlineAt: new Date(
      currentPuzzleStartedAtMs + config.perPuzzleSeconds * 1000
    ).toISOString(),
    run: mode === "arrow_duel" ? ARROW_DUEL_RUN_SNAPSHOT : STANDARD_RUN_SNAPSHOT
  };
}

function activeSnapshotPuzzles(
  mode: Extract<SprintMode, "arrow_duel" | "standard">,
  count: number
): Puzzle[] {
  const targetRating = mode === "arrow_duel"
    ? marketingStory.fictionalUser.ratings.arrowDuel
    : marketingStory.fictionalUser.ratings.standard;
  const eligible = bundledPuzzles
    .filter((puzzle) =>
      mode === "standard"
        ? puzzle.solutionMoves.length >= 2
        : isArrowDuelEligible(puzzle)
    )
    .sort((left, right) =>
      Math.abs(left.rating - targetRating) - Math.abs(right.rating - targetRating)
      || left.id.localeCompare(right.id)
    );
  if (eligible.length < count) {
    throw new Error(`Marketing ${mode} snapshot has too few bundled puzzles`);
  }
  return eligible.slice(0, count);
}

function isArrowDuelEligible(puzzle: Puzzle): boolean {
  const wrongMove = puzzle.solutionMoves[0]?.trim().toLowerCase();
  const bestMove = puzzle.stockfishBestMove?.trim().toLowerCase();
  return (
    typeof wrongMove === "string"
    && wrongMove.length >= 4
    && typeof bestMove === "string"
    && bestMove.length >= 4
    && wrongMove !== bestMove
  );
}

function fixturePuzzleIds(count: number, offset: number): string[] {
  const ids = bundledPuzzles
    .slice()
    .sort((left, right) => left.id.localeCompare(right.id))
    .slice(offset, offset + count)
    .map((puzzle) => puzzle.id);
  if (ids.length !== count) {
    throw new Error(`Marketing fixture requires ${count} bundled puzzle IDs`);
  }
  return ids;
}

function puzzleById(puzzleId: string): Puzzle {
  const puzzle = bundledPuzzles.find((candidate) => candidate.id === puzzleId);
  if (!puzzle) {
    throw new Error(`Marketing fixture puzzle ${puzzleId} is unavailable`);
  }
  return puzzle;
}

function shiftIso(value: string, deltaMs: number): string {
  return new Date(Date.parse(value) + deltaMs).toISOString();
}

function assertStoryContract(): void {
  const releaseFrames = marketingStory.releaseCampaign.frames
    .slice()
    .sort((left, right) => left.order - right.order)
    .map(({ appearance, id, order }) => ({ appearance, id, order }));
  if (
    marketingStory.schemaVersion !== 1
    || marketingStory.contractStatus !== "approved"
    || marketingStory.frames.length !== 6
    || !Number.isFinite(Date.parse(marketingStory.captureClock.instant))
  ) {
    throw new Error("App Store marketing capture requires the approved v1 story contract");
  }
  if (
    marketingStory.releaseCampaign.id !== "mobile-1.6-en-us"
    || marketingStory.releaseCampaign.publicVersion !== "1.6.0"
    || marketingStory.releaseCampaign.status !== "capture-plan"
    || JSON.stringify(releaseFrames) !== JSON.stringify([
      { appearance: "light", id: "practice-home", order: 1 },
      { appearance: "dark", id: "dark-arrow-duel", order: 2 },
      { appearance: "light", id: "tactical-profile", order: 3 },
      { appearance: "light", id: "focused-run", order: 4 },
      { appearance: "dark", id: "survival", order: 5 },
      { appearance: "light", id: "review", order: 6 }
    ])
  ) {
    throw new Error("App Store marketing capture requires the planned 1.6 campaign contract");
  }
}

const MARKETING_20_FRAMES: Record<
  string,
  { appearance: "light" | "dark"; initialTab?: MobileBackPrimaryTab }
> = {
  "game-review": { appearance: "light", initialTab: "games" },
  "games-hub": { appearance: "light", initialTab: "games" },
  "dark-arrow-duel": { appearance: "dark", initialTab: "practice" },
  "maia-play": { appearance: "dark", initialTab: "practice" },
  "practice-home": { appearance: "light", initialTab: "practice" },
  review: { appearance: "light", initialTab: "review" }
};

function loadMarketing20Fixture(
  rawSpec: string,
  practiceService: PracticeService
): AppStoreMarketingCaptureFixture {
  const [frameId, rawLocale] = rawSpec.split("@");
  const spec = frameId ? MARKETING_20_FRAMES[frameId] : undefined;
  if (!frameId || !spec) {
    throw new Error(`Unknown 2.0 marketing capture frame "${rawSpec}"`);
  }
  const language: LanguagePreference = (rawLocale?.trim() as LanguagePreference) || "en";
  const captureInstant = marketingStory.captureClock.instant;
  const captureMs = Date.parse(captureInstant);

  practiceService.loadFixturePuzzles(bundledPuzzles);
  if (practiceService.countHistory() === 0) {
    const history = require("../../../../fixtures/marketing-mobile-1.6-history.json") as {
      data: LocalDataImport;
    };
    practiceService.importLocalData(history.data);
  }
  practiceService.saveSettings({
    appearance: spec.appearance,
    language,
    lightBoardTheme: "slate",
    darkBoardTheme: "graphite",
    pieceSet: "default",
    whatsNewSeenVersion: "2.1.0",
    onboarding: {
      welcomeSeen: true,
      gamesGuideSeen: true,
      gameReviewGuideSeen: true
    },
    arrowDuel: { opponentReplyEnabled: true },
    sync: { iCloudEnabled: false },
    notifications: { reviewReminder: { mode: "off" } },
    moveFeedback: { soundEnabled: false, hapticsEnabled: false },
    sprintGuides: {
      rulesSeen: true,
      activeSessionSeen: true,
      arrowDuelSeen: true,
      focusedRunSeen: true
    }
  });
  if (practiceService.listCompletedReviewsForDay(captureInstant).length === 0) {
    completeCampaignScheduledReviews(practiceService, captureInstant);
  }

  // Seed coherent fictional 2.0 Games Hub, Game Review, My Game Puzzles, and Maia Play data.
  const featuredGame = seedMarketing20GamesAndPuzzles(practiceService, captureInstant);
  seedMarketing20MaiaPlay(practiceService, captureInstant, frameId === "maia-play");

  const activeSnapshot =
    frameId === "dark-arrow-duel"
      ? buildActiveSnapshot("arrow_duel", marketingStory.fictionalUser.activeSnapshots.arrowDuel)
      : undefined;

  return {
    appearance: spec.appearance,
    campaign: {
      id: "mobile-2.0-en-us",
      publicVersion: "2.0.0",
      status: "capture-plan"
    },
    captureInstantMs: captureMs,
    frameId,
    initialTab: spec.initialTab,
    ...(activeSnapshot ? { initialActiveState: activeSnapshot } : {}),
    ...(frameId === "game-review"
      ? {
          initialGameReview: {
            gameId: featuredGame.gameId,
            initialPly: featuredGame.blunderPly
          }
        }
      : {}),
    ...(frameId === "maia-play" ? { initialMaiaPlayOpen: true } : {})
  };
}

function buildFeaturedMarketingGameEvals(
  gameId: string,
  moves: readonly string[]
): {
  pgn: string;
  evals: StoredGamePlyEval[];
  blunderPly: number;
  blunderFenBefore: string;
} {
  const chess = new Chess();
  const evals: StoredGamePlyEval[] = [];
  // Realistic white cp curve across 36 plies with dramatic blunder at ply 33 (17. Nxe4?).
  const whiteCpByPly = [
    22, 18, 28, 20, 32, 24, 26, 22, 34, 28, 30, 26, 38, 30, 35, 32,
    42, 36, 48, 40, 52, 46, 58, 52, 65, 58, 82, 74, 95, 86, 125, 118,
    -245, -260, -295, -310
  ];
  const winPct = (cp: number) => Math.max(2, Math.min(98, 50 + 50 * (2 / (1 + Math.exp(-0.00368208 * cp)) - 1)));
  let prevWhiteCp = 20;
  let blunderFenBefore = "";
  const blunderPly = 33;

  moves.forEach((san, index) => {
    const ply = index + 1;
    const fenBefore = chess.fen();
    const move = chess.move(san);
    if (!move) {
      throw new Error(`Invalid marketing 2.0 game move ${san} at ply ${ply}`);
    }
    const fenAfter = chess.fen();
    const color = move.color;
    const uci = `${move.from}${move.to}${move.promotion ?? ""}`;
    const whiteCp = whiteCpByPly[index] ?? prevWhiteCp;
    const prevWhiteWin = winPct(prevWhiteCp);
    const curWhiteWin = winPct(whiteCp);
    const moverBefore = color === "w" ? prevWhiteWin : 100 - prevWhiteWin;
    const moverAfter = color === "w" ? curWhiteWin : 100 - curWhiteWin;
    const loss = Math.max(0, moverBefore - moverAfter);
    const isBlunder = ply === blunderPly;
    const isMistake = ply === 25;
    const classification: MoveClassification = isBlunder
      ? "blunder"
      : isMistake
        ? "mistake"
        : loss <= 2
          ? "best"
          : loss <= 5
            ? "great"
            : "good";
    if (isBlunder) {
      blunderFenBefore = fenBefore;
    }
    evals.push({
      gameId,
      ply,
      moveNumber: Math.floor(index / 2) + 1,
      color,
      uci,
      san: move.san,
      fenBefore,
      fenAfter,
      evalKind: "cp",
      whiteScore: whiteCp,
      sideToMoveScore: color === "w" ? -whiteCp : whiteCp,
      whiteWinPercent: curWhiteWin,
      moverWinPercentBefore: moverBefore,
      moverWinPercentAfter: moverAfter,
      winPercentLoss: isBlunder ? 34.2 : isMistake ? 11.4 : loss,
      bestMove: isBlunder ? "c1e3" : isMistake ? "d3d4" : uci,
      classification,
      clockRemainingSec: Math.max(120, 600 - index * 12),
      timeSpentSec: isBlunder ? 18 : 9,
      clockBucket: "deliberate",
      isKeyMomentCandidate: isBlunder || isMistake,
      fromPreExistingEval: false,
      deepVerified: isBlunder || isMistake
    });
    prevWhiteCp = whiteCp;
  });

  const moveText = moves
    .reduce<string[]>((acc, san, idx) => {
      if (idx % 2 === 0) {
        acc.push(`${Math.floor(idx / 2) + 1}. ${san}`);
      } else {
        acc[acc.length - 1] = `${acc[acc.length - 1]} ${san}`;
      }
      return acc;
    }, [])
    .join(" ");

  const pgn = [
    '[Event "Live Chess"]',
    '[Site "Chess.com"]',
    '[Date "2026.07.28"]',
    '[White "ChessLearner"]',
    '[Black "RivalKnight"]',
    '[Result "0-1"]',
    '[WhiteElo "1245"]',
    '[BlackElo "1262"]',
    '[TimeControl "600"]',
    '[ECO "C54"]',
    "",
    `${moveText} 0-1`
  ].join("\n");

  return { pgn, evals, blunderPly, blunderFenBefore };
}

function seedMarketing20GamesAndPuzzles(
  practiceService: PracticeService,
  captureInstant: string
): { gameId: string; blunderPly: number } {
  const store = practiceService.gameReviewStore;
  const featuredId = "marketing-20-game-01";
  const featuredMoves = [
    "e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "d3", "Bc5",
    "O-O", "d6", "c3", "a6", "Bb3", "Ba7", "Re1", "O-O",
    "Nbd2", "h6", "Nf1", "Re8", "Ng3", "Be6", "Bc2", "Qd7",
    "h3", "Rad8", "d4", "exd4", "cxd4", "d5", "e5", "Ne4",
    "Nxe4", "dxe4", "Rxe4", "Nxd4"
  ];
  const built = buildFeaturedMarketingGameEvals(featuredId, featuredMoves);

  store.upsertLinkedAccount({
    platform: "chess_com",
    username: "ChessLearner",
    lastSyncedAt: shiftIso(captureInstant, -60 * 1000),
    createdAt: shiftIso(captureInstant, -14 * 24 * 60 * 60 * 1000)
  });
  store.upsertLinkedAccount({
    platform: "lichess",
    username: "TacticTrail",
    lastSyncedAt: shiftIso(captureInstant, -90 * 1000),
    createdAt: shiftIso(captureInstant, -10 * 24 * 60 * 60 * 1000)
  });

  const shortPgn = (white: string, black: string, result: string) =>
    `[Event "Rated Rapid"]\n[White "${white}"]\n[Black "${black}"]\n[Result "${result}"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 ${result}`;

  const drafts: ImportedGameDraft[] = [
    {
      id: featuredId,
      platform: "chess_com",
      username: "ChessLearner",
      userColor: "w",
      playedAt: shiftIso(captureInstant, -2 * 60 * 60 * 1000),
      timeControl: "600",
      timeClass: "rapid",
      rated: true,
      white: { username: "ChessLearner", rating: 1245, isAi: false },
      black: { username: "RivalKnight", rating: 1262, isAi: false },
      winner: "b",
      termination: "resign",
      eco: "C54",
      opening: "Italian Game: Giuoco Pianissimo",
      pgn: built.pgn
    },
    {
      id: "marketing-20-game-02",
      platform: "maia",
      username: "You",
      userColor: "w",
      playedAt: shiftIso(captureInstant, -5 * 60 * 60 * 1000),
      timeControl: "600+0",
      timeClass: "rapid",
      rated: true,
      white: { username: "You", rating: 1240, isAi: false },
      black: { username: "Maia 1200", rating: 1200, isAi: true },
      winner: "w",
      termination: "mate",
      eco: "C65",
      opening: "Ruy Lopez: Berlin Defense",
      pgn: shortPgn("You", "Maia 1200", "1-0")
    },
    {
      id: "marketing-20-game-03",
      platform: "lichess",
      username: "TacticTrail",
      userColor: "b",
      playedAt: shiftIso(captureInstant, -19 * 60 * 60 * 1000),
      timeControl: "300+3",
      timeClass: "blitz",
      rated: true,
      white: { username: "ClubBishop", rating: 1310, isAi: false },
      black: { username: "TacticTrail", rating: 1298, isAi: false },
      winner: "b",
      termination: "resign",
      eco: "B20",
      opening: "Sicilian Defense",
      pgn: shortPgn("ClubBishop", "TacticTrail", "0-1")
    },
    {
      id: "marketing-20-game-04",
      platform: "chess_com",
      username: "ChessLearner",
      userColor: "w",
      playedAt: shiftIso(captureInstant, -28 * 60 * 60 * 1000),
      timeControl: "600",
      timeClass: "rapid",
      rated: true,
      white: { username: "ChessLearner", rating: 1238, isAi: false },
      black: { username: "EndgameRook", rating: 1229, isAi: false },
      winner: "none",
      termination: "draw",
      eco: "D30",
      opening: "Queen's Gambit Declined",
      pgn: shortPgn("ChessLearner", "EndgameRook", "1/2-1/2")
    },
    {
      id: "marketing-20-game-05",
      platform: "lichess",
      username: "TacticTrail",
      userColor: "w",
      playedAt: shiftIso(captureInstant, -44 * 60 * 60 * 1000),
      timeControl: "600+5",
      timeClass: "rapid",
      rated: true,
      white: { username: "TacticTrail", rating: 1290, isAi: false },
      black: { username: "TacticScout", rating: 1275, isAi: false },
      winner: "w",
      termination: "resign",
      eco: "C42",
      opening: "Petrov's Defense",
      pgn: shortPgn("TacticTrail", "TacticScout", "1-0")
    }
  ];
  store.upsertImportedGames(drafts, captureInstant);

  store.saveGamePlyEvaluations(featuredId, built.evals, {
    analysisStatus: "complete",
    analysisCheckpointPly: built.evals.length,
    whiteAccuracy: 79.4,
    blackAccuracy: 86.2,
    updatedAt: captureInstant
  });
  store.saveGamePlyEvaluations("marketing-20-game-02", [], {
    analysisStatus: "complete",
    analysisCheckpointPly: 10,
    whiteAccuracy: 88.6,
    blackAccuracy: 77.1,
    updatedAt: captureInstant
  });
  store.saveGamePlyEvaluations("marketing-20-game-03", [], {
    analysisStatus: "complete",
    analysisCheckpointPly: 10,
    whiteAccuracy: 74.5,
    blackAccuracy: 85.8,
    updatedAt: captureInstant
  });
  store.saveGamePlyEvaluations("marketing-20-game-04", [], {
    analysisStatus: "complete",
    analysisCheckpointPly: 10,
    whiteAccuracy: 91.2,
    blackAccuracy: 90.4,
    updatedAt: captureInstant
  });
  store.saveGamePlyEvaluations("marketing-20-game-05", [], {
    analysisStatus: "complete",
    analysisCheckpointPly: 10,
    whiteAccuracy: 84.0,
    blackAccuracy: 76.3,
    updatedAt: captureInstant
  });

  const featuredPuzzles: ExtractedGamePuzzle[] = [
    {
      idSeed: "ply-33-arrow-duel",
      ply: built.blunderPly,
      moveNumber: 17,
      puzzleKind: "arrow_duel",
      momentKind: "own_blunder_punished",
      userColor: "w",
      puzzleColor: "w",
      initialFen: built.blunderFenBefore,
      solutionMoves: ["g3e4", "d5e4", "e1e4", "c6d4"],
      prevCp: 118,
      cp: -245,
      winChanceSwing: 34.2,
      arrowDuel: {
        bestMove: "c1e3",
        blunderMove: "g3e4",
        bestEvalWhite: 118,
        blunderEvalWhite: -245,
        punishmentLine: ["d5e4", "e1e4", "c6d4"],
        decisionFen: built.blunderFenBefore
      },
      themes: ["hangingPiece", "fork", "middlegame"],
      lengthTag: "short",
      phaseTag: "middlegame",
      clockRemainingSec: 210,
      timeSpentSec: 18,
      caliberScore: 92,
      estimatedRating: 1215,
      ratingSource: "maia2_sf_v1"
    },
    {
      idSeed: "ply-25-line",
      ply: 25,
      moveNumber: 13,
      puzzleKind: "line",
      momentKind: "own_mistake_punished",
      userColor: "w",
      puzzleColor: "w",
      initialFen: built.evals[24]!.fenBefore,
      solutionMoves: ["d3d4", "e5d4", "c3d4"],
      prevCp: 65,
      cp: 15,
      winChanceSwing: 11.4,
      themes: ["pin", "middlegame"],
      lengthTag: "short",
      phaseTag: "middlegame",
      clockRemainingSec: 310,
      timeSpentSec: 11,
      caliberScore: 84,
      estimatedRating: 1180,
      ratingSource: "maia2_sf_v1"
    }
  ];
  const storedFeaturedPuzzles = store.replaceGameUserPuzzles(featuredId, featuredPuzzles, {
    opponentName: "RivalKnight",
    playedAt: shiftIso(captureInstant, -2 * 60 * 60 * 1000),
    timeClass: "rapid",
    ratingAnchor: 1245,
    nowIso: captureInstant
  });

  // Add a few more puzzles on the other analyzed games so Games Hub shows a lively puzzle count.
  const secondaryGames = [
    { id: "marketing-20-game-02", opp: "Maia 1200", themes: ["fork", "mateIn2"], rating: 1220 },
    { id: "marketing-20-game-03", opp: "ClubBishop", themes: ["skewer", "discoveredAttack"], rating: 1280 },
    { id: "marketing-20-game-05", opp: "TacticScout", themes: ["pin", "backRankMate"], rating: 1255 }
  ];
  secondaryGames.forEach((entry, idx) => {
    store.replaceGameUserPuzzles(
      entry.id,
      [
        {
          idSeed: `secondary-${idx}-a`,
          ply: 15,
          moveNumber: 8,
          puzzleKind: idx % 2 === 0 ? "line" : "arrow_duel",
          momentKind: "own_blunder_punished",
          userColor: "w",
          puzzleColor: "w",
          initialFen: built.blunderFenBefore,
          solutionMoves: ["c1e3", "d5e4"],
          prevCp: 90,
          cp: -140,
          winChanceSwing: 26,
          ...(idx % 2 === 1
            ? {
                arrowDuel: {
                  bestMove: "c1e3",
                  blunderMove: "g3e4",
                  bestEvalWhite: 90,
                  blunderEvalWhite: -140,
                  punishmentLine: ["d5e4", "e1e4"],
                  decisionFen: built.blunderFenBefore
                }
              }
            : {}),
          themes: entry.themes,
          lengthTag: "short",
          phaseTag: "middlegame",
          caliberScore: 86,
          estimatedRating: entry.rating,
          ratingSource: "maia2_sf_v1"
        }
      ],
      {
        opponentName: entry.opp,
        playedAt: shiftIso(captureInstant, -(idx + 5) * 60 * 60 * 1000),
        timeClass: "rapid",
        ratingAnchor: entry.rating,
        nowIso: captureInstant
      }
    );
  });

  // Enroll the featured personal game puzzle into Review so the 2.0 Review queue includes Games origin.
  const firstUserPuzzle = storedFeaturedPuzzles[0];
  if (firstUserPuzzle) {
    practiceService.enrollReview(
      reviewContextForUserPuzzle(firstUserPuzzle),
      shiftIso(captureInstant, -30 * 60 * 1000)
    );
  }

  return { gameId: featuredId, blunderPly: built.blunderPly };
}

function seedMarketing20MaiaPlay(
  practiceService: PracticeService,
  captureInstant: string,
  includeActiveGame: boolean
): void {
  practiceService.setInitialMaiaRating("blitz", 1185);
  practiceService.setInitialMaiaRating("rapid", 1240);
  practiceService.setInitialMaiaRating("classical", 1210);
  practiceService.saveMaiaSetupPreferences({
    timeControl: { initialMinutes: 10, incrementSeconds: 0, unlimited: false },
    rated: true,
    opponentRating: 1200,
    colorPreference: "w",
    thinkingPace: "human"
  });

  if (!includeActiveGame) {
    practiceService.clearActiveMaiaGame();
    return;
  }

  // Dynamic Sicilian Najdorf middlegame (20 plies, White to move).
  const chess = new Chess();
  const najdorfMoves = [
    "e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6",
    "Nc3", "a6", "Be3", "e5", "Nb3", "Be6", "f3", "Be7",
    "Qd2", "O-O", "O-O-O", "Nbd7"
  ];
  const initialFen = chess.fen();
  const baseMs = Date.parse(captureInstant) - 4 * 60 * 1000;
  let wClock = 600_000;
  let bClock = 600_000;
  const moveRecords: MaiaGameState["moves"] = najdorfMoves.map((san, idx) => {
    const move = chess.move(san);
    if (!move) {
      throw new Error(`Invalid Maia marketing move ${san}`);
    }
    const thinkMs = move.color === "w" ? 7_800 : 4_500;
    if (move.color === "w") {
      wClock -= thinkMs;
    } else {
      bClock -= thinkMs;
    }
    return {
      ply: idx + 1,
      color: move.color,
      uci: `${move.from}${move.to}${move.promotion ?? ""}`,
      san: move.san,
      fenAfter: chess.fen(),
      clockRemainingMs: move.color === "w" ? wClock : bClock,
      thinkTimeMs: thinkMs,
      playedAtIso: new Date(baseMs + idx * 6_000).toISOString()
    };
  });

  const activeGame: MaiaGameState = {
    id: "marketing-20-maia-rapid-01",
    startedAt: new Date(baseMs).toISOString(),
    timeControl: { initialMinutes: 10, incrementSeconds: 0, unlimited: false },
    timeClass: "rapid",
    rated: true,
    userColor: "w",
    userRatingBefore: 1240,
    maiaRating: 1200,
    thinkingPace: "human",
    initialFen,
    currentFen: chess.fen(),
    moves: moveRecords,
    clocksMs: { w: wClock, b: bClock },
    turnStartedAtMs: null,
    status: "playing",
    winner: "none"
  };
  practiceService.saveActiveMaiaGame(activeGame);
}
