import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_IN_GAME_ONLY_FOCUS_SLOTS,
  Q1_CONFIRMED_GAP_PRIORITY_BOOST,
  applyTacticalFocusCutoffsByTaskFamily,
  buildFocusedRunPlan,
  mergeInGameBlindspotsIntoFocuses,
  type InGameBlindspot,
  type TacticalProfileEvaluation,
  type TacticalProfileModelSignal
} from "../src/index.ts";

function packSignal(
  overrides: Partial<TacticalProfileModelSignal> & {
    theme: string;
    taskFamily?: "line" | "arrow_duel";
  }
): TacticalProfileModelSignal {
  const taskFamily = overrides.taskFamily ?? "line";
  return {
    id: `${taskFamily}:${overrides.theme}`,
    taskFamily,
    reason: "solve_rate",
    status: "recommended",
    confidence: "high",
    distinctPuzzleCount: 24,
    distinctSessionCount: 6,
    solveConfidence: 0.94,
    speedConfidence: 0.2,
    expectedFailuresPer100: 12,
    completedTimeMultiplier: 1.04,
    actionPriority: 1.2,
    ...overrides
  };
}

function gameBlindspot(
  overrides: Partial<InGameBlindspot> & { theme: string }
): InGameBlindspot {
  const significant = overrides.statisticallySignificant ?? true;
  return {
    totalCount: 9,
    ownMistakeCount: 6,
    missedOpportunityCount: 3,
    gameCount: 7,
    effectiveCount: 7.8,
    effectiveGameCount: 6.1,
    rawRate: 0.22,
    smoothedRate: 0.19,
    baselineRate: 0.0788,
    posteriorExcessConfidence: significant ? 0.97 : 0.42,
    expectedExcessPer100: significant ? 11.1 : 0.8,
    statisticallySignificant: significant,
    priorityScore: significant ? 10.5 : 0.3,
    confidence: significant ? "established" : "emerging",
    ...overrides
  };
}

test("Q1 confirmed gap boosts priority above equal Q3 and attaches pack_and_games provenance", () => {
  const evaluation: TacticalProfileEvaluation = {
    phase: "ready",
    signals: [
      packSignal({ theme: "skewer", actionPriority: 1.2 }),
      packSignal({ theme: "pin", actionPriority: 1.1 })
    ],
    rankedFocuses: [
      { taskFamily: "line", theme: "skewer", reason: "solve_rate" },
      { taskFamily: "line", theme: "pin", reason: "solve_rate" }
    ],
    observedThemeCount: 2
  };

  const merged = mergeInGameBlindspotsIntoFocuses({
    evaluation,
    blindspots: [gameBlindspot({ theme: "pin", statisticallySignificant: true })]
  });

  assert.equal(merged.phase, "ready");
  assert.equal(merged.rankedFocuses[0]?.theme, "pin");
  assert.equal(merged.rankedFocuses[0]?.provenance, "pack_and_games");
  assert.equal(merged.rankedFocuses[1]?.theme, "skewer");
  assert.equal(merged.rankedFocuses[1]?.provenance, "pack");

  const pinSignal = merged.signals.find((s) => s.theme === "pin");
  assert.ok(pinSignal);
  assert.equal(pinSignal.quadrant, "q1_confirmed_gap");
  assert.equal(pinSignal.provenance, "pack_and_games");
  assert.equal(pinSignal.actionPriority, Number((1.1 * Q1_CONFIRMED_GAP_PRIORITY_BOOST).toFixed(4)));
  assert.equal(pinSignal.inGameEvidence?.gameCount, 7);
});

test("Q2 unprompted blindspot promotes at most 1 slot to Arrow Duel with 50/50 mixed-control plan", () => {
  const evaluation: TacticalProfileEvaluation = {
    phase: "balanced",
    signals: [],
    rankedFocuses: [],
    observedThemeCount: 0
  };

  const merged = mergeInGameBlindspotsIntoFocuses({
    evaluation,
    blindspots: [
      gameBlindspot({ theme: "pin", priorityScore: 14, statisticallySignificant: true }),
      gameBlindspot({ theme: "hangingPiece", priorityScore: 10, statisticallySignificant: true }),
      gameBlindspot({ theme: "fork", statisticallySignificant: false })
    ]
  });

  assert.equal(merged.phase, "ready");
  assert.equal(merged.rankedFocuses.length, MAX_IN_GAME_ONLY_FOCUS_SLOTS);
  const promoted = merged.rankedFocuses[0]!;
  assert.equal(promoted.theme, "pin");
  assert.equal(promoted.taskFamily, "arrow_duel");
  assert.equal(promoted.provenance, "games");
  assert.equal(promoted.preferRecognitionMix, true);

  // Verify 50% theme / 50% mixed recognition mix in buildFocusedRunPlan
  const planResult = buildFocusedRunPlan({
    taskFamily: "arrow_duel",
    ratingAnchor: { ratingKey: "arrow_duel", rating: 1500 },
    rankedFocuses: [promoted],
    runSize: 10,
    inventoryBands: [{
      minRating: 1300,
      maxRating: 1700,
      availableByTheme: { pin: 20 },
      mixedAvailableCount: 20
    }]
  });
  assert.equal(planResult.status, "ready");
  if (planResult.status === "ready") {
    assert.equal(planResult.plan.reasons[0]?.count, 5);
    assert.equal(planResult.plan.mixedControlCount, 5);
  }
});

test("Q2 unprompted blindspot never evicts 3 existing Q1/Q3 solve_rate weaknesses in the same family", () => {
  const evaluation: TacticalProfileEvaluation = {
    phase: "ready",
    signals: [
      packSignal({ taskFamily: "arrow_duel", theme: "fork", actionPriority: 1.5 }),
      packSignal({ taskFamily: "arrow_duel", theme: "skewer", actionPriority: 1.3 }),
      packSignal({ taskFamily: "arrow_duel", theme: "deflection", actionPriority: 1.1 })
    ],
    rankedFocuses: [
      { taskFamily: "arrow_duel", theme: "fork", reason: "solve_rate" },
      { taskFamily: "arrow_duel", theme: "skewer", reason: "solve_rate" },
      { taskFamily: "arrow_duel", theme: "deflection", reason: "solve_rate" }
    ],
    observedThemeCount: 3
  };

  const merged = mergeInGameBlindspotsIntoFocuses({
    evaluation,
    blindspots: [gameBlindspot({ theme: "pin", priorityScore: 90, statisticallySignificant: true })]
  });

  const cutoffs = applyTacticalFocusCutoffsByTaskFamily(merged.rankedFocuses);
  assert.deepEqual(
    cutoffs.arrow_duel.profile.map((focus) => focus.theme),
    ["fork", "skewer", "deflection"]
  );
  assert.equal(merged.signals.some((signal) => signal.theme === "pin"), false);
});

test("Q4 non-significant emerging blindspots never enter Training Focus", () => {
  const evaluation: TacticalProfileEvaluation = {
    phase: "collecting",
    signals: [],
    rankedFocuses: [],
    observedThemeCount: 0
  };

  const merged = mergeInGameBlindspotsIntoFocuses({
    evaluation,
    blindspots: [
      gameBlindspot({ theme: "fork", statisticallySignificant: false }),
      gameBlindspot({ theme: "pin", statisticallySignificant: false })
    ]
  });

  assert.equal(merged.phase, "collecting");
  assert.deepEqual(merged.rankedFocuses, []);
  assert.deepEqual(merged.signals, []);
});
