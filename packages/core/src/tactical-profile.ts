import {
  effectivePuzzleRating,
  type AttemptEvent,
  type Puzzle,
  type SprintConfig
} from "./types.ts";
import {
  curatedPuzzleThemes,
  namedThemesForSelection
} from "./theme-catalog.ts";

export const TACTICAL_PROFILE_HOME_FOCUS_LIMIT = 1;
export const TACTICAL_PROFILE_VISIBLE_FOCUS_LIMIT = 3;
export const FOCUSED_RUN_THEME_LIMIT = 2;
export const TACTICAL_PROFILE_GLICKO_LOGIT_SCALE = 400 / Math.log(10);
export const TACTICAL_PROFILE_PACE_REFERENCE_SECONDS = 20;
export const TACTICAL_PROFILE_SLOW_REFERENCE_SECONDS = 40;
export const TACTICAL_PROFILE_TIMEOUT_REFERENCE_SECONDS = 60;

export type TacticalProfileTaskFamily = "line" | "arrow_duel";
const TACTICAL_PROFILE_TASK_FAMILIES = ["line", "arrow_duel"] as const;
const TACTICAL_PROFILE_SPEED_BASELINE_THEME =
  "~tactical-profile-personal-speed-baseline";
export const TACTICAL_PROFILE_SPEED_FEATURE_COUNT = 6;

export type TacticalFocusReason = "solve_rate" | "completed_speed" | "both";
export type TacticalFocusProvenance = "pack" | "games" | "pack_and_games";
export type TacticalFocusQuadrant =
  | "q1_confirmed_gap"
  | "q2_unprompted_blindspot"
  | "q3_pack_gap";

export type InGameBlindspotEvidenceSummary = {
  totalCount: number;
  gameCount: number;
  expectedExcessPer100: number;
  posteriorExcessConfidence: number;
};

export type RankedTacticalFocus = {
  theme: string;
  reason: TacticalFocusReason;
  provenance?: TacticalFocusProvenance;
  preferRecognitionMix?: boolean;
};

export type TaskFamilyRankedTacticalFocus = RankedTacticalFocus & {
  taskFamily: TacticalProfileTaskFamily;
};

export type TacticalFocus = {
  theme: string;
  reason: TacticalFocusReason;
  provenance?: TacticalFocusProvenance;
  preferRecognitionMix?: boolean;
};

export type TacticalFocusCutoffs = {
  home: readonly TacticalFocus[];
  profile: readonly TacticalFocus[];
  run: readonly TacticalFocus[];
  monitored: readonly TacticalFocus[];
};

export type FocusedRunRatingAnchor = {
  ratingKey: string;
  rating: number;
};

export type FocusedRunInventoryBand = {
  minRating: number;
  maxRating: number;
  availableByTheme: Readonly<Record<string, number>>;
  mixedAvailableCount: number;
};

export type FocusedRunThemeShortfallBackfill = {
  destination: "mixed_control";
  minimumPuzzlesPerTheme: number;
};

export type FocusedRunPlan = {
  taskFamily: TacticalProfileTaskFamily;
  ratingAnchor: FocusedRunRatingAnchor;
  reasons: ReadonlyArray<TacticalFocus & { count: number }>;
  mixedControlCount: number;
  minRating: number;
  maxRating: number;
  excludePuzzleIds: readonly string[];
};

export type FocusedRunPlanUnavailableReason =
  | "no_focus"
  | "invalid_input"
  | "insufficient_inventory";

export type FocusedRunPlanResult =
  | { status: "ready"; plan: FocusedRunPlan }
  | {
      status: "unavailable";
      reason: FocusedRunPlanUnavailableReason;
      shortages: readonly FocusedRunInventoryShortage[];
    };

export type FocusedRunInventoryShortage = {
  bucket: "theme" | "mixed";
  theme?: string;
  required: number;
  available: number;
};

export type TacticalProfileRefreshEvent =
  | "eligible_mixed_run_completed"
  | "focused_run_completed"
  | "scheduled_review_completed"
  | "canonical_import_changed"
  | "unclear_changed";

export type FocusedRunPlanRefreshDecision =
  | "keep_active_run"
  | "rebuild_before_start";

export function applyTacticalFocusCutoffs(
  ranked: readonly RankedTacticalFocus[]
): TacticalFocusCutoffs {
  const distinct = distinctTacticalFocuses(ranked);
  return {
    home: distinct.slice(0, TACTICAL_PROFILE_HOME_FOCUS_LIMIT),
    profile: distinct.slice(0, TACTICAL_PROFILE_VISIBLE_FOCUS_LIMIT),
    run: distinct.slice(0, FOCUSED_RUN_THEME_LIMIT),
    monitored: distinct.slice(TACTICAL_PROFILE_VISIBLE_FOCUS_LIMIT)
  };
}

export function applyTacticalFocusCutoffsByTaskFamily(
  ranked: readonly TaskFamilyRankedTacticalFocus[]
): Readonly<Record<TacticalProfileTaskFamily, TacticalFocusCutoffs>> {
  const stripTaskFamily = (
    focus: TaskFamilyRankedTacticalFocus
  ): RankedTacticalFocus => ({
    theme: focus.theme,
    reason: focus.reason,
    ...(focus.provenance !== undefined ? { provenance: focus.provenance } : {}),
    ...(focus.preferRecognitionMix !== undefined
      ? { preferRecognitionMix: focus.preferRecognitionMix }
      : {})
  });
  return {
    line: applyTacticalFocusCutoffs(
      ranked
        .filter((focus) => focus.taskFamily === "line")
        .map(stripTaskFamily)
    ),
    arrow_duel: applyTacticalFocusCutoffs(
      ranked
        .filter((focus) => focus.taskFamily === "arrow_duel")
        .map(stripTaskFamily)
    )
  };
}

export function buildFocusedRunPlan(input: {
  taskFamily: FocusedRunPlan["taskFamily"];
  ratingAnchor: FocusedRunRatingAnchor;
  rankedFocuses: readonly RankedTacticalFocus[];
  runSize: number;
  inventoryBands: readonly FocusedRunInventoryBand[];
  excludePuzzleIds?: readonly string[];
  themeShortfallBackfill?: FocusedRunThemeShortfallBackfill;
}): FocusedRunPlanResult {
  if (
    !validRatingAnchor(input.ratingAnchor) ||
    !Number.isInteger(input.runSize) ||
    input.runSize < 1 ||
    !validThemeShortfallBackfill(input.themeShortfallBackfill)
  ) {
    return unavailable("invalid_input");
  }

  const focuses = applyTacticalFocusCutoffs(input.rankedFocuses).run;
  if (focuses.length === 0) {
    return unavailable("no_focus");
  }

  const preferRecognitionMix = focuses.some(
    (focus) => focus.preferRecognitionMix === true || focus.provenance === "games"
  );
  const allocation = focusedRunAllocation(
    input.runSize,
    focuses.length,
    preferRecognitionMix
  );
  if (allocation === undefined) {
    return unavailable("invalid_input");
  }

  let lastShortages: readonly FocusedRunInventoryShortage[] = [];
  for (const inventory of input.inventoryBands) {
    if (!validInventoryBand(inventory, input.ratingAnchor.rating)) {
      continue;
    }
    const availableAllocation = inventoryAllocation(
      focuses,
      allocation.themeCounts,
      allocation.mixedCount,
      inventory,
      input.themeShortfallBackfill
    );
    if ("shortages" in availableAllocation) {
      lastShortages = availableAllocation.shortages;
      continue;
    }
    return {
      status: "ready",
      plan: {
        taskFamily: input.taskFamily,
        ratingAnchor: { ...input.ratingAnchor },
        reasons: focuses.map((focus, index) => ({
          ...focus,
          count: availableAllocation.themeCounts[index] as number
        })),
        mixedControlCount: availableAllocation.mixedCount,
        minRating: inventory.minRating,
        maxRating: inventory.maxRating,
        excludePuzzleIds: uniquePuzzleIds(input.excludePuzzleIds)
      }
    };
  }

  return {
    status: "unavailable",
    reason: "insufficient_inventory",
    shortages: lastShortages
  };
}

export function shouldReevaluateTacticalProfile(event: TacticalProfileRefreshEvent): boolean {
  return event === "eligible_mixed_run_completed" || event === "canonical_import_changed";
}

export function focusedRunPlanRefreshDecision(activeRun: boolean): FocusedRunPlanRefreshDecision {
  return activeRun ? "keep_active_run" : "rebuild_before_start";
}

export function canReofferFocusedRun(input: {
  completedFocusedRun: boolean;
  hasNewEligibleMixedSession: boolean;
}): boolean {
  return !input.completedFocusedRun || input.hasNewEligibleMixedSession;
}

function distinctTacticalFocuses(ranked: readonly RankedTacticalFocus[]): TacticalFocus[] {
  const distinct: TacticalFocus[] = [];
  const indexByTheme = new Map<string, number>();
  for (const candidate of ranked) {
    const theme = candidate.theme.trim();
    if (theme.length === 0) {
      continue;
    }
    const existingIndex = indexByTheme.get(theme);
    if (existingIndex === undefined) {
      indexByTheme.set(theme, distinct.length);
      distinct.push({
        theme,
        reason: candidate.reason,
        ...(candidate.provenance !== undefined ? { provenance: candidate.provenance } : {}),
        ...(candidate.preferRecognitionMix !== undefined
          ? { preferRecognitionMix: candidate.preferRecognitionMix }
          : {})
      });
      continue;
    }
    const existing = distinct[existingIndex] as TacticalFocus;
    const mergedProvenance =
      existing.provenance === "pack_and_games" || candidate.provenance === "pack_and_games"
        ? "pack_and_games"
        : existing.provenance && candidate.provenance && existing.provenance !== candidate.provenance
          ? "pack_and_games"
          : existing.provenance ?? candidate.provenance;
    const mergedRecognitionMix =
      existing.preferRecognitionMix || candidate.preferRecognitionMix ? true : undefined;
    distinct[existingIndex] = {
      ...existing,
      ...(existing.reason !== candidate.reason ? { reason: "both" as const } : {}),
      ...(mergedProvenance !== undefined ? { provenance: mergedProvenance } : {}),
      ...(mergedRecognitionMix !== undefined ? { preferRecognitionMix: mergedRecognitionMix } : {})
    };
  }
  return distinct;
}

function focusedRunAllocation(
  runSize: number,
  focusCount: number,
  preferRecognitionMix = false
): { themeCounts: readonly number[]; mixedCount: number } | undefined {
  const shares = preferRecognitionMix
    ? focusCount === 1
      ? [
          { id: "primary", share: 0.5, tiePriority: 1 },
          { id: "mixed", share: 0.5, tiePriority: 2 }
        ]
      : [
          { id: "primary", share: 0.4, tiePriority: 1 },
          { id: "secondary", share: 0.2, tiePriority: 2 },
          { id: "mixed", share: 0.4, tiePriority: 3 }
        ]
    : focusCount === 1
      ? [
          { id: "primary", share: 0.7, tiePriority: 1 },
          { id: "mixed", share: 0.3, tiePriority: 2 }
        ]
      : [
          { id: "primary", share: 0.6, tiePriority: 1 },
          { id: "secondary", share: 0.2, tiePriority: 2 },
          { id: "mixed", share: 0.2, tiePriority: 3 }
        ];
  const counts = largestRemainder(runSize, shares);
  const mixedCount = counts.get("mixed") ?? 0;
  const themeCounts = focusCount === 1
    ? [counts.get("primary") ?? 0]
    : [counts.get("primary") ?? 0, counts.get("secondary") ?? 0];
  if (mixedCount < 1 || themeCounts.some((count) => count < 1)) {
    return undefined;
  }
  return { themeCounts, mixedCount };
}

function largestRemainder(
  total: number,
  shares: ReadonlyArray<{ id: string; share: number; tiePriority: number }>
): Map<string, number> {
  const allocations = shares.map((entry) => {
    const exact = total * entry.share;
    return {
      ...entry,
      count: Math.floor(exact),
      remainder: exact - Math.floor(exact)
    };
  });
  let remaining = total - allocations.reduce((sum, allocation) => sum + allocation.count, 0);
  const order = [...allocations].sort((left, right) =>
    right.remainder - left.remainder || right.tiePriority - left.tiePriority
  );
  for (let index = 0; remaining > 0; index = (index + 1) % order.length) {
    (order[index] as typeof order[number]).count += 1;
    remaining -= 1;
  }
  return new Map(allocations.map((allocation) => [allocation.id, allocation.count]));
}

function inventoryAllocation(
  focuses: readonly TacticalFocus[],
  themeCounts: readonly number[],
  mixedCount: number,
  inventory: FocusedRunInventoryBand,
  backfill: FocusedRunThemeShortfallBackfill | undefined
):
  | { themeCounts: readonly number[]; mixedCount: number }
  | { shortages: readonly FocusedRunInventoryShortage[] } {
  const shortages: FocusedRunInventoryShortage[] = [];
  const availableThemeCounts = [...themeCounts];
  let availableMixedCount = mixedCount;
  for (const [index, focus] of focuses.entries()) {
    const required = themeCounts[index] as number;
    const available = normalizedAvailability(inventory.availableByTheme[focus.theme]);
    if (available >= required) {
      continue;
    }
    const assigned = backfill ? Math.min(required, available) : required;
    if (
      !backfill ||
      assigned < backfill.minimumPuzzlesPerTheme
    ) {
      shortages.push({ bucket: "theme", theme: focus.theme, required, available });
      continue;
    }
    availableThemeCounts[index] = assigned;
    availableMixedCount += required - assigned;
  }
  const mixedAvailable = normalizedAvailability(inventory.mixedAvailableCount);
  if (mixedAvailable < availableMixedCount) {
    shortages.push({
      bucket: "mixed",
      required: availableMixedCount,
      available: mixedAvailable
    });
  }
  return shortages.length > 0
    ? { shortages }
    : {
        themeCounts: availableThemeCounts,
        mixedCount: availableMixedCount
      };
}

function validRatingAnchor(anchor: FocusedRunRatingAnchor): boolean {
  return anchor.ratingKey.trim().length > 0 && Number.isFinite(anchor.rating);
}

function validInventoryBand(inventory: FocusedRunInventoryBand, rating: number): boolean {
  return Number.isFinite(inventory.minRating)
    && Number.isFinite(inventory.maxRating)
    && inventory.minRating <= rating
    && rating <= inventory.maxRating;
}

function validThemeShortfallBackfill(
  backfill: FocusedRunThemeShortfallBackfill | undefined
): boolean {
  return backfill === undefined ||
    (
      backfill.destination === "mixed_control" &&
      Number.isInteger(backfill.minimumPuzzlesPerTheme) &&
      backfill.minimumPuzzlesPerTheme > 0
    );
}

function normalizedAvailability(value: number | undefined): number {
  return Number.isFinite(value) && (value as number) > 0 ? Math.floor(value as number) : 0;
}

function uniquePuzzleIds(ids: readonly string[] | undefined): string[] {
  return [...new Set((ids ?? []).map((id) => id.trim()).filter((id) => id.length > 0))];
}

function unavailable(reason: FocusedRunPlanUnavailableReason): FocusedRunPlanResult {
  return { status: "unavailable", reason, shortages: [] };
}

export type TacticalProfileCalibrationArtifact = {
  schemaVersion: 1;
  modelVersion: string;
  calibrationId: string;
  packFeatureHash: string;
  createdAt: string;
  provenance: {
    inputSchemaVersion: 1;
    policyId: string;
    policyHash: string;
    corpusHash: string | null;
    reportHash: string | null;
    decisionEvidenceId: string | null;
    representativeOwnerApproved: boolean;
    familyReadiness: Record<
      TacticalProfileTaskFamily,
      {
        ready: boolean;
        reasons: readonly string[];
      }
    >;
  };
  recencyHalfLifeDays: number;
  evidence: {
    watchProbability: number;
    recommendationExitProbability: number;
    recommendationProbability: number;
    strongProbability: number;
    minDistinctPuzzles: number;
    minDistinctSessions: number;
  };
  opportunity: {
    minimumWeight: number;
    exponent: number;
  };
  focusedRun?: {
    runSize: number;
    recentPuzzleDays: number;
    ratingBandHalfWidths: readonly number[];
    themeShortfallBackfill?: FocusedRunThemeShortfallBackfill;
  };
  families: Record<TacticalProfileTaskFamily, TacticalProfileFamilyCalibration>;
};

export type TacticalProfileFamilyCalibration =
  | {
      status: "unavailable";
      reason: string;
    }
  | TacticalProfileActiveFamilyCalibration;

export type TacticalProfileActiveFamilyCalibration = {
  status: "calibrated" | "provisional";
  solve: {
    intercept: number;
    ratingGapSlope: number;
    timeoutLogCoefficient: number;
    timeoutReferenceSeconds: number;
    themePriorSdRating: number;
    practicalDeficitRating: number;
    minExpectedFailuresPer100: number;
    /**
     * When present, each theme is measured against the user's own solve
     * level: a per-family logit offset fitted from leave-theme-out attempts
     * and added to the artifact baseline above. Without it the artifact
     * baseline is used directly.
     */
    personalBaseline?: {
      minimumControlWeight: number;
      offsetPriorSdLogit: number;
    };
  };
  speed?: {
    minimumControlWeight: number;
    slopePriorPrecision: number;
    minimumResidualSd: number;
    themePriorSdLogSeconds: number;
    practicalTimeMultiplier: number;
  };
};

export type TacticalProfileCalibrationAssurance =
  | "unavailable"
  | "provisional"
  | "validated";

export function tacticalProfileCalibrationAssurance(
  calibration: TacticalProfileCalibrationArtifact
): TacticalProfileCalibrationAssurance {
  const families = Object.values(calibration.families);
  if (families.some((family) => family.status === "provisional")) {
    return "provisional";
  }
  if (families.some((family) => family.status === "calibrated")) {
    return "validated";
  }
  return "unavailable";
}

function isActiveFamilyCalibration(
  calibration: TacticalProfileFamilyCalibration
): calibration is TacticalProfileActiveFamilyCalibration {
  return calibration.status === "calibrated" ||
    calibration.status === "provisional";
}

export type TacticalProfileAttemptInput = {
  attempt: Pick<
    AttemptEvent,
    | "id"
    | "source"
    | "sessionId"
    | "puzzleId"
    | "mode"
    | "ratingKey"
    | "result"
    | "startedAt"
    | "completedAt"
    | "elapsedMs"
    | "timingStatus"
    | "ratingBefore"
    | "unclear"
    | "unclearUpdatedAt"
  >;
  sessionConfig?: Pick<
    SprintConfig,
    | "mode"
    | "durationSeconds"
    | "perPuzzleSeconds"
    | "puzzleTiming"
    | "targetCorrect"
    | "maxMistakes"
    | "ratingKey"
    | "themes"
    | "tacticalFocus"
    | "survival"
  >;
  puzzle: Pick<
    Puzzle,
    "id" | "rating" | "ratingDeviation" | "themes" | "solutionMoves"
  >;
};

export type TacticalProfileAttemptClassification =
  | {
      status: "eligible";
      taskFamily: TacticalProfileTaskFamily;
    }
  | {
      status: "excluded";
      reason:
        | "scheduled_review"
        | "incomplete"
        | "focused_intervention"
        | "survival_challenge"
        | "unknown_session_config";
    };

export type TacticalProfileDailyCell = {
  modelVersion: string;
  packFeatureHash: string;
  calibrationId: string;
  completedDay: string;
  taskFamily: TacticalProfileTaskFamily;
  theme: string;
  accuracySuccessWeight: number;
  accuracyWeight: number;
  solveScore: number;
  solveInformation: number;
  solveExpectedSuccess: number;
  solveObservedSuccess: number;
  solveSensitivity: number;
  solveWeight: number;
  speedBaseline: TacticalProfileSpeedSufficientStatistics;
  speedTheme: TacticalProfileSpeedSufficientStatistics;
  speedControlExclusion: TacticalProfileSpeedSufficientStatistics;
  /** Personal solve baseline statistics; empty unless the family uses one. */
  solveBaseline: readonly TacticalProfileSolveBin[];
  solveTheme: readonly TacticalProfileSolveBin[];
  solveControlExclusion: readonly TacticalProfileSolveBin[];
  distinctPuzzleIds: readonly string[];
  distinctSessionIds: readonly string[];
};

/**
 * Solve attempts grouped by their artifact baseline logit, rounded to
 * TACTICAL_PROFILE_SOLVE_BIN_WIDTH_LOGIT:
 * [bin, weight, success weight, weighted logit sum, weighted sensitivity sum].
 * The bins re-evaluate the solve likelihood under any personal offset (to
 * within each bin's mean logit and sensitivity), so a theme posterior is
 * re-centred on the personal baseline instead of being approximated by one
 * score step around the artifact baseline.
 */
export type TacticalProfileSolveBin = readonly [
  bin: number,
  weight: number,
  successWeight: number,
  logitWeight: number,
  sensitivityWeight: number
];

export const TACTICAL_PROFILE_SOLVE_BIN_WIDTH_LOGIT = 0.05;

export type TacticalProfileSpeedSufficientStatistics = {
  weight: number;
  gramMatrix: readonly number[];
  responseFeatureSums: readonly number[];
  responseSquareSum: number;
};

export type TacticalProfileSignalStatus = "watch" | "recommended";

export type TacticalProfileModelSignal = {
  id: string;
  taskFamily: TacticalProfileTaskFamily;
  theme: string;
  reason: TacticalFocusReason;
  status: TacticalProfileSignalStatus;
  confidence: "developing" | "high" | "very_high";
  distinctPuzzleCount: number;
  distinctSessionCount: number;
  solveConfidence: number;
  speedConfidence: number;
  expectedFailuresPer100: number;
  completedTimeMultiplier: number;
  actionPriority: number;
  provenance?: TacticalFocusProvenance;
  quadrant?: TacticalFocusQuadrant;
  inGameEvidence?: InGameBlindspotEvidenceSummary;
};

export type TacticalProfileEvaluation = {
  phase: "collecting" | "balanced" | "ready";
  signals: readonly TacticalProfileModelSignal[];
  rankedFocuses: readonly TaskFamilyRankedTacticalFocus[];
  observedThemeCount: number;
};

export type TacticalProfileThemeEstimate = {
  taskFamily: TacticalProfileTaskFamily;
  theme: string;
  distinctPuzzleCount: number;
  distinctSessionCount: number;
  accuracyEvidenceWeight: number;
  solveEvidenceWeight: number;
  speedEvidenceWeight: number;
  solveConfidence: number;
  speedConfidence: number;
  observedSolveRate: number;
  expectedFailuresPer100: number;
  completedTimeMultiplier: number;
};

export type SolveThemeObservation = {
  baselineProbability: number;
  sensitivity: number;
  success: 0 | 1;
  weight: number;
};

export type NormalPosterior = {
  mean: number;
  standardDeviation: number;
};

export function tacticalProfileSolveBaselineFeatures(input: {
  puzzleRating: number;
  puzzleRatingDeviation: number;
  ratingBefore: number;
  timeoutAfterSeconds: number;
  timeoutReferenceSeconds: number;
}): {
  ratingGap: number;
  sensitivity: number;
  timeoutLogRatio: number;
} {
  assertPositiveFinite("puzzle Rating Deviation", input.puzzleRatingDeviation);
  assertPositiveFinite("timeout", input.timeoutAfterSeconds);
  assertPositiveFinite("timeout reference", input.timeoutReferenceSeconds);
  if (!Number.isFinite(input.puzzleRating) || !Number.isFinite(input.ratingBefore)) {
    throw new Error("Tactical Profile Ratings must be finite");
  }
  const sensitivity =
    glickoRatingDeviationAttenuation(input.puzzleRatingDeviation) /
    TACTICAL_PROFILE_GLICKO_LOGIT_SCALE;
  return {
    ratingGap: sensitivity * (input.ratingBefore - input.puzzleRating),
    sensitivity,
    timeoutLogRatio: Math.log(
      input.timeoutAfterSeconds / input.timeoutReferenceSeconds
    )
  };
}

export function tacticalProfileSpeedBaselineFeatures(input: {
  decisionCount: number;
  perPuzzleSeconds: number;
  puzzleRating: number;
  ratingBefore: number;
  slowAfterSeconds?: number | null;
  timeoutAfterSeconds: number;
}): {
  decisionCountLog: number;
  paceLogRatio: number;
  relativeDifficulty: number;
  slowPolicyLogRatio: number;
  timeoutPolicyLogRatio: number;
} {
  assertPositiveFinite("decision count", input.decisionCount);
  assertPositiveFinite("Run pace", input.perPuzzleSeconds);
  assertPositiveFinite("Timeout threshold", input.timeoutAfterSeconds);
  if (!Number.isFinite(input.puzzleRating) || !Number.isFinite(input.ratingBefore)) {
    throw new Error("Tactical Profile Ratings must be finite");
  }
  const slowAfterSeconds =
    input.slowAfterSeconds ?? input.perPuzzleSeconds * 2;
  assertPositiveFinite("Slow threshold", slowAfterSeconds);
  return {
    relativeDifficulty:
      (input.puzzleRating - input.ratingBefore) /
      TACTICAL_PROFILE_GLICKO_LOGIT_SCALE,
    decisionCountLog: Math.log1p(input.decisionCount),
    paceLogRatio: Math.log(
      input.perPuzzleSeconds / TACTICAL_PROFILE_PACE_REFERENCE_SECONDS
    ),
    slowPolicyLogRatio: Math.log(
      slowAfterSeconds / TACTICAL_PROFILE_SLOW_REFERENCE_SECONDS
    ),
    timeoutPolicyLogRatio: Math.log(
      input.timeoutAfterSeconds /
      TACTICAL_PROFILE_TIMEOUT_REFERENCE_SECONDS
    )
  };
}

export function classifyTacticalProfileAttempt(
  input: TacticalProfileAttemptInput
): TacticalProfileAttemptClassification {
  if (input.attempt.source === "scheduled_review") {
    return { status: "excluded", reason: "scheduled_review" };
  }
  if (input.attempt.result === "incomplete") {
    return { status: "excluded", reason: "incomplete" };
  }
  if (!input.sessionConfig) {
    return { status: "excluded", reason: "unknown_session_config" };
  }
  if (input.sessionConfig.tacticalFocus !== undefined) {
    return { status: "excluded", reason: "focused_intervention" };
  }
  if (input.sessionConfig.survival !== undefined) {
    return { status: "excluded", reason: "survival_challenge" };
  }
  if (namedThemesForSelection(input.sessionConfig.themes).length > 0) {
    return { status: "excluded", reason: "focused_intervention" };
  }
  return {
    status: "eligible",
    taskFamily: input.sessionConfig.mode === "arrow_duel" ? "arrow_duel" : "line"
  };
}

export function buildTacticalProfileDailyCells(
  inputs: readonly TacticalProfileAttemptInput[],
  calibration: TacticalProfileCalibrationArtifact
): TacticalProfileDailyCell[] {
  assertValidTacticalProfileCalibrationArtifact(calibration);
  const cells = new Map<string, MutableTacticalProfileDailyCell>();

  for (const input of inputs) {
    const classification = classifyTacticalProfileAttempt(input);
    if (classification.status !== "eligible") {
      continue;
    }
    const familyCalibration = calibration.families[classification.taskFamily];
    if (!isActiveFamilyCalibration(familyCalibration)) {
      continue;
    }
    const completedDay = utcCompletedDay(input.attempt.completedAt);
    if (!completedDay) {
      continue;
    }
    const themes = curatedPuzzleThemes(input.puzzle.themes);
    const solveObservation = solveObservationFor(input, familyCalibration);
    const speedObservation = speedObservationFor(
      input,
      classification.taskFamily,
      familyCalibration
    );
    // A personal solve baseline reuses the family baseline cell that the
    // speed head already keeps, so its controls follow the same
    // leave-theme-out subtraction.
    const personalSolveObservation =
      familyCalibration.solve.personalBaseline === undefined
        ? undefined
        : solveObservation;
    if (speedObservation || personalSolveObservation) {
      const baselineKey = dailyCellKey({
        calibration,
        completedDay,
        taskFamily: classification.taskFamily,
        theme: TACTICAL_PROFILE_SPEED_BASELINE_THEME
      });
      const baselineCell = cells.get(baselineKey) ?? mutableDailyCell({
        calibration,
        completedDay,
        taskFamily: classification.taskFamily,
        theme: TACTICAL_PROFILE_SPEED_BASELINE_THEME
      });
      if (speedObservation) {
        addSpeedObservation(
          baselineCell.speedBaseline,
          speedObservation,
          1
        );
      }
      if (personalSolveObservation) {
        addSolveBinObservation(
          baselineCell.solveBaseline,
          personalSolveObservation,
          1
        );
      }
      cells.set(baselineKey, baselineCell);
    }
    if (themes.length === 0) {
      continue;
    }
    const themeWeight = 1 / themes.length;
    const accuracySuccess = input.attempt.result === "correct" ? 1 : 0;

    for (const theme of themes) {
      const key = dailyCellKey({
        calibration,
        completedDay,
        taskFamily: classification.taskFamily,
        theme
      });
      const cell = cells.get(key) ?? mutableDailyCell({
        calibration,
        completedDay,
        taskFamily: classification.taskFamily,
        theme
      });
      cell.accuracySuccessWeight += themeWeight * accuracySuccess;
      cell.accuracyWeight += themeWeight;
      if (solveObservation) {
        const weight = themeWeight * solveObservation.weight;
        cell.solveScore += weight * solveObservation.sensitivity *
          (solveObservation.success - solveObservation.baselineProbability);
        cell.solveInformation += weight * solveObservation.sensitivity ** 2 *
          solveObservation.baselineProbability *
          (1 - solveObservation.baselineProbability);
        cell.solveExpectedSuccess += weight * solveObservation.baselineProbability;
        cell.solveObservedSuccess += weight * solveObservation.success;
        cell.solveSensitivity += weight * solveObservation.sensitivity;
        cell.solveWeight += weight;
      }
      if (personalSolveObservation) {
        addSolveBinObservation(
          cell.solveTheme,
          personalSolveObservation,
          themeWeight
        );
        addSolveBinObservation(
          cell.solveControlExclusion,
          personalSolveObservation,
          1
        );
      }
      if (speedObservation) {
        addSpeedObservation(
          cell.speedTheme,
          speedObservation,
          themeWeight
        );
        addSpeedObservation(
          cell.speedControlExclusion,
          speedObservation,
          1
        );
      }
      if (solveObservation || speedObservation) {
        cell.distinctPuzzleIds.add(input.puzzle.id);
        cell.distinctSessionIds.add(input.attempt.sessionId);
      }
      cells.set(key, cell);
    }
  }

  return [...cells.values()]
    .map((cell) => freezeDailyCell(cell, calibration))
    .sort(compareDailyCells);
}

export function evaluateTacticalProfile(input: {
  cells: readonly TacticalProfileDailyCell[];
  calibration: TacticalProfileCalibrationArtifact;
  naturalFrequency: Readonly<Record<
    TacticalProfileTaskFamily,
    Readonly<Record<string, number>>
  >>;
  now: string;
  previousRecommendedSignalIds?: readonly string[];
}): TacticalProfileEvaluation {
  assertValidTacticalProfileCalibrationArtifact(input.calibration);
  const signals: TacticalProfileModelSignal[] = [];
  const previousRecommendedSignalIds = new Set(input.previousRecommendedSignalIds ?? []);
  const analyses = tacticalProfileThemeAnalyses(
    input.cells,
    input.calibration,
    input.now
  );
  const modelAnalyses = analyses.filter(hasMatchedModelEvidence);
  for (const analysis of modelAnalyses) {
    const watchConfidence = Math.max(
      analysis.solveConfidence,
      analysis.speedConfidence
    );
    const signalId = `${analysis.taskFamily}:${analysis.theme}`;
    const wasRecommended = previousRecommendedSignalIds.has(signalId);
    const minimumVisibleConfidence = wasRecommended
      ? Math.min(
          input.calibration.evidence.watchProbability,
          input.calibration.evidence.recommendationExitProbability
        )
      : input.calibration.evidence.watchProbability;
    if (watchConfidence < minimumVisibleConfidence) {
      continue;
    }

    const solveRetained =
      wasRecommended &&
      analysis.solveConfidence >= input.calibration.evidence.recommendationExitProbability &&
      analysis.solveImpactPasses;
    const speedRetained =
      wasRecommended &&
      analysis.speedConfidence >= input.calibration.evidence.recommendationExitProbability &&
      analysis.completedTimeMultiplier >= analysis.practicalTimeMultiplier;
    const recommended = analysis.diversityPasses &&
      (
        analysis.solveRecommended ||
        analysis.speedRecommended ||
        solveRetained ||
        speedRetained
      );
    const solveWatch =
      analysis.solveConfidence >= input.calibration.evidence.watchProbability &&
      analysis.solveImpactPasses;
    const speedWatch =
      analysis.speedConfidence >= input.calibration.evidence.watchProbability &&
      analysis.completedTimeMultiplier > 1;
    const reason: TacticalFocusReason =
      (
        (analysis.solveRecommended || solveRetained) &&
        (analysis.speedRecommended || speedRetained)
      ) ||
        (solveWatch && speedWatch)
        ? "both"
        : analysis.speedRecommended || speedWatch
          ? "completed_speed"
          : "solve_rate";
    const naturalFrequency =
      normalizedNaturalFrequency(
        input.naturalFrequency[analysis.taskFamily]?.[analysis.theme]
      );
    const opportunityWeight = Math.max(
      input.calibration.opportunity.minimumWeight,
      naturalFrequency ** input.calibration.opportunity.exponent
    );
    const solveUtility = analysis.solveImpactPasses
      ? analysis.expectedFailuresPer100 /
        analysis.minExpectedFailuresPer100
      : 0;
    const speedUtility =
      analysis.hasSpeedCalibration && analysis.completedTimeMultiplier > 1
      ? (analysis.completedTimeMultiplier - 1) /
        (analysis.practicalTimeMultiplier - 1)
      : 0;
    const strongestConfidence = Math.max(
      analysis.solveConfidence,
      analysis.speedConfidence
    );
    signals.push({
      id: signalId,
      taskFamily: analysis.taskFamily,
      theme: analysis.theme,
      reason,
      status: recommended ? "recommended" : "watch",
      confidence:
        strongestConfidence >= input.calibration.evidence.strongProbability
          ? "very_high"
          : strongestConfidence >= input.calibration.evidence.recommendationProbability
            ? "high"
            : "developing",
      distinctPuzzleCount: analysis.distinctPuzzleCount,
      distinctSessionCount: analysis.distinctSessionCount,
      solveConfidence: analysis.solveConfidence,
      speedConfidence: analysis.speedConfidence,
      expectedFailuresPer100: analysis.expectedFailuresPer100,
      completedTimeMultiplier: analysis.completedTimeMultiplier,
      actionPriority: Math.max(solveUtility, speedUtility) * opportunityWeight
    });
  }

  signals.sort((left, right) =>
    Number(right.status === "recommended") - Number(left.status === "recommended") ||
    right.actionPriority - left.actionPriority ||
    left.taskFamily.localeCompare(right.taskFamily) ||
    left.theme.localeCompare(right.theme)
  );
  const rankedFocuses = signals
    .filter((signal) => signal.status === "recommended")
    .map((signal): TaskFamilyRankedTacticalFocus => ({
      taskFamily: signal.taskFamily,
      theme: signal.theme,
      reason: signal.reason
    }));
  const hasDiverseEvidence = modelAnalyses.some(
    (analysis) => analysis.diversityPasses
  );
  return {
    phase: rankedFocuses.length > 0
      ? "ready"
      : signals.length > 0 || !hasDiverseEvidence
        ? "collecting"
        : "balanced",
    signals,
    rankedFocuses,
    observedThemeCount: modelAnalyses.length
  };
}

export function estimateTacticalProfileThemes(input: {
  cells: readonly TacticalProfileDailyCell[];
  calibration: TacticalProfileCalibrationArtifact;
  now: string;
}): TacticalProfileThemeEstimate[] {
  assertValidTacticalProfileCalibrationArtifact(input.calibration);
  return tacticalProfileThemeAnalyses(
    input.cells,
    input.calibration,
    input.now
  ).map((analysis) => ({
    taskFamily: analysis.taskFamily,
    theme: analysis.theme,
    distinctPuzzleCount: analysis.distinctPuzzleCount,
    distinctSessionCount: analysis.distinctSessionCount,
    accuracyEvidenceWeight: analysis.accuracyEvidenceWeight,
    solveEvidenceWeight: analysis.solveEvidenceWeight,
    speedEvidenceWeight: analysis.speedEvidenceWeight,
    solveConfidence: analysis.solveConfidence,
    speedConfidence: analysis.speedConfidence,
    observedSolveRate: analysis.observedSolveRate,
    expectedFailuresPer100: analysis.expectedFailuresPer100,
    completedTimeMultiplier: analysis.completedTimeMultiplier
  }));
}

/** Fewest recency-weighted completed solves that define a usual pace. */
export const TACTICAL_PROFILE_USUAL_PACE_MIN_SOLVES = 5;

/**
 * The player's usual completed-solve time on any of `themes` in ordinary
 * mixed Runs, as a recency-weighted geometric mean in seconds. It reads the
 * speed head's full-weight theme statistics, so Focused Runs never shape it.
 * Undefined when the Profile holds too few such solves.
 */
export function tacticalProfileUsualSolveSeconds(input: {
  cells: readonly TacticalProfileDailyCell[];
  calibration: TacticalProfileCalibrationArtifact;
  now: string;
  taskFamily: TacticalProfileTaskFamily;
  themes: readonly string[];
}): number | undefined {
  const nowMs = new Date(input.now).getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error("Tactical Profile evaluation time must be a valid ISO timestamp");
  }
  const nowDay = new Date(nowMs).toISOString().slice(0, 10);
  const themes = new Set(input.themes);
  let weight = 0;
  let logSecondsSum = 0;
  for (const cell of input.cells) {
    if (
      !sameCacheIdentity(cell, input.calibration) ||
      cell.taskFamily !== input.taskFamily ||
      !themes.has(cell.theme) ||
      cell.completedDay > nowDay
    ) {
      continue;
    }
    const decay = recencyWeight(
      cell.completedDay,
      nowMs,
      input.calibration.recencyHalfLifeDays
    );
    // The first speed feature is the constant 1, so its response sum is the
    // sum of log seconds.
    weight += decay * cell.speedControlExclusion.weight;
    logSecondsSum += decay * (cell.speedControlExclusion.responseFeatureSums[0] ?? 0);
  }
  return weight >= TACTICAL_PROFILE_USUAL_PACE_MIN_SOLVES
    ? Math.exp(logSecondsSum / weight)
    : undefined;
}

export function approximateSolveThemePosterior(
  observations: readonly SolveThemeObservation[],
  priorSd: number
): NormalPosterior {
  assertPositiveFinite("solve prior standard deviation", priorSd);
  let score = 0;
  let information = 0;
  for (const observation of observations) {
    if (!validSolveObservation(observation)) {
      throw new Error("Solve posterior observation is invalid");
    }
    score += observation.weight * observation.sensitivity *
      (observation.success - observation.baselineProbability);
    information += observation.weight * observation.sensitivity ** 2 *
      observation.baselineProbability * (1 - observation.baselineProbability);
  }
  return posteriorFromScoreInformation(score, information, priorSd);
}

export function exactSolveThemePosterior(
  observations: readonly SolveThemeObservation[],
  priorSd: number
): NormalPosterior {
  assertPositiveFinite("solve prior standard deviation", priorSd);
  observations.forEach((observation) => {
    if (!validSolveObservation(observation)) {
      throw new Error("Solve posterior observation is invalid");
    }
  });
  let mean = 0;
  const priorPrecision = 1 / priorSd ** 2;
  let curvature = priorPrecision;

  for (let iteration = 0; iteration < 50; iteration += 1) {
    let gradient = -mean * priorPrecision;
    curvature = priorPrecision;
    for (const observation of observations) {
      const probability = logistic(
        logit(observation.baselineProbability) +
        observation.sensitivity * mean
      );
      gradient += observation.weight * observation.sensitivity *
        (observation.success - probability);
      curvature += observation.weight * observation.sensitivity ** 2 *
        probability * (1 - probability);
    }
    const step = gradient / curvature;
    mean += step;
    if (Math.abs(step) < 1e-9) {
      break;
    }
  }
  return {
    mean,
    standardDeviation: Math.sqrt(1 / curvature)
  };
}

type MutableTacticalProfileDailyCell = Omit<
  TacticalProfileDailyCell,
  | "speedBaseline"
  | "speedTheme"
  | "speedControlExclusion"
  | "solveBaseline"
  | "solveTheme"
  | "solveControlExclusion"
  | "distinctPuzzleIds"
  | "distinctSessionIds"
> & {
  speedBaseline: MutableSpeedSufficientStatistics;
  speedTheme: MutableSpeedSufficientStatistics;
  speedControlExclusion: MutableSpeedSufficientStatistics;
  solveBaseline: MutableSolveBins;
  solveTheme: MutableSolveBins;
  solveControlExclusion: MutableSolveBins;
  distinctPuzzleIds: Set<string>;
  distinctSessionIds: Set<string>;
};

/** bin -> [weight, success weight, logit weight, sensitivity weight] */
type MutableSolveBins = Map<number, [number, number, number, number]>;

type MutableSpeedSufficientStatistics = {
  weight: number;
  gramMatrix: number[];
  responseFeatureSums: number[];
  responseSquareSum: number;
};

type MutableEvaluationAggregate = {
  taskFamily: TacticalProfileTaskFamily;
  theme: string;
  accuracySuccessWeight: number;
  accuracyWeight: number;
  solveScore: number;
  solveInformation: number;
  solveExpectedSuccess: number;
  solveObservedSuccess: number;
  solveSensitivity: number;
  solveWeight: number;
  speedTheme: MutableSpeedSufficientStatistics;
  speedControlExclusion: MutableSpeedSufficientStatistics;
  solveTheme: MutableSolveBins;
  solveControlExclusion: MutableSolveBins;
  distinctPuzzleIds: Set<string>;
  distinctSessionIds: Set<string>;
};

type PersonalSpeedBaseline = {
  coefficients: readonly number[];
  coefficientPrecision: readonly number[];
  residualVariance: number;
};

type TacticalProfileThemeAnalysis = TacticalProfileThemeEstimate & {
  diversityPasses: boolean;
  solveImpactPasses: boolean;
  solveRecommended: boolean;
  speedRecommended: boolean;
  hasSpeedCalibration: boolean;
  minExpectedFailuresPer100: number;
  practicalTimeMultiplier: number;
};

function hasMatchedModelEvidence(
  analysis: TacticalProfileThemeAnalysis
): boolean {
  return analysis.solveEvidenceWeight > 0 || analysis.speedEvidenceWeight > 0;
}

function tacticalProfileThemeAnalyses(
  cells: readonly TacticalProfileDailyCell[],
  calibration: TacticalProfileCalibrationArtifact,
  now: string
): TacticalProfileThemeAnalysis[] {
  const nowMs = new Date(now).getTime();
  if (!Number.isFinite(nowMs)) {
    throw new Error("Tactical Profile evaluation time must be a valid ISO timestamp");
  }
  const nowDay = new Date(nowMs).toISOString().slice(0, 10);
  const aggregates = new Map<string, MutableEvaluationAggregate>();
  const speedBaselines = new Map<
    TacticalProfileTaskFamily,
    MutableSpeedSufficientStatistics
  >();
  const solveBaselines = new Map<TacticalProfileTaskFamily, MutableSolveBins>();

  for (const cell of cells) {
    if (
      !sameCacheIdentity(cell, calibration) ||
      cell.completedDay > nowDay
    ) {
      continue;
    }
    const familyCalibration = calibration.families[cell.taskFamily];
    if (!isActiveFamilyCalibration(familyCalibration)) {
      continue;
    }
    const decay = recencyWeight(
      cell.completedDay,
      nowMs,
      calibration.recencyHalfLifeDays
    );
    if (cell.theme === TACTICAL_PROFILE_SPEED_BASELINE_THEME) {
      const baseline = speedBaselines.get(cell.taskFamily) ??
        mutableSpeedStatistics();
      addSpeedStatistics(baseline, cell.speedBaseline, decay);
      speedBaselines.set(cell.taskFamily, baseline);
      const solveBaseline = solveBaselines.get(cell.taskFamily) ?? new Map();
      addSolveBins(solveBaseline, cell.solveBaseline, decay);
      solveBaselines.set(cell.taskFamily, solveBaseline);
      continue;
    }
    const key = `${cell.taskFamily}\u0000${cell.theme}`;
    const aggregate = aggregates.get(key) ?? mutableEvaluationAggregate(
      cell.taskFamily,
      cell.theme
    );
    aggregate.accuracySuccessWeight += decay * cell.accuracySuccessWeight;
    aggregate.accuracyWeight += decay * cell.accuracyWeight;
    aggregate.solveScore += decay * cell.solveScore;
    aggregate.solveInformation += decay * cell.solveInformation;
    aggregate.solveExpectedSuccess += decay * cell.solveExpectedSuccess;
    aggregate.solveObservedSuccess += decay * cell.solveObservedSuccess;
    aggregate.solveSensitivity += decay * cell.solveSensitivity;
    aggregate.solveWeight += decay * cell.solveWeight;
    addSpeedStatistics(aggregate.speedTheme, cell.speedTheme, decay);
    addSpeedStatistics(
      aggregate.speedControlExclusion,
      cell.speedControlExclusion,
      decay
    );
    addSolveBins(aggregate.solveTheme, cell.solveTheme, decay);
    addSolveBins(
      aggregate.solveControlExclusion,
      cell.solveControlExclusion,
      decay
    );
    cell.distinctPuzzleIds.forEach((id) => aggregate.distinctPuzzleIds.add(id));
    cell.distinctSessionIds.forEach((id) => aggregate.distinctSessionIds.add(id));
    aggregates.set(key, aggregate);
  }

  return [...aggregates.values()]
    .map((aggregate): TacticalProfileThemeAnalysis => {
      const familyCalibration = calibration.families[aggregate.taskFamily];
      if (!isActiveFamilyCalibration(familyCalibration)) {
        throw new Error("Tactical Profile active family changed during evaluation");
      }
      const solveHead = familyCalibration.solve.personalBaseline
        ? personalSolveHead(
            aggregate,
            solveBaselines.get(aggregate.taskFamily),
            familyCalibration.solve,
            familyCalibration.solve.personalBaseline
          )
        : artifactSolveHead(aggregate, familyCalibration.solve);
      const solveConfidence = solveHead.posterior
        ? normalCdf(
            (
              -familyCalibration.solve.practicalDeficitRating -
              solveHead.posterior.mean
            ) / solveHead.posterior.standardDeviation
          )
        : 0;
      const expectedFailuresPer100 = solveHead.posterior
        ? Math.max(
            0,
            100 * (
              solveHead.representativeProbability -
              logistic(
                logit(solveHead.representativeProbability) +
                solveHead.representativeSensitivity * solveHead.posterior.mean
              )
            )
          )
        : 0;
      const solveImpactPasses =
        expectedFailuresPer100 >=
        familyCalibration.solve.minExpectedFailuresPer100;
      const solveRecommended =
        solveConfidence >= calibration.evidence.recommendationProbability &&
        solveImpactPasses;
      const speedBaseline = familyCalibration.speed
        ? fitPersonalSpeedBaseline(
            subtractSpeedStatistics(
              speedBaselines.get(aggregate.taskFamily),
              aggregate.speedControlExclusion
            ),
            familyCalibration.speed
          )
        : undefined;
      const speedPosterior =
        familyCalibration.speed && speedBaseline &&
        aggregate.speedTheme.weight > 0
          ? personalSpeedThemePosterior(
              aggregate.speedTheme,
              speedBaseline,
              familyCalibration.speed.themePriorSdLogSeconds
            )
          : undefined;
      const practicalTimeMultiplier =
        familyCalibration.speed?.practicalTimeMultiplier ??
        Number.POSITIVE_INFINITY;
      const speedThreshold = Math.log(practicalTimeMultiplier);
      const speedConfidence = speedPosterior
        ? 1 - normalCdf(
            (speedThreshold - speedPosterior.mean) /
            speedPosterior.standardDeviation
          )
        : 0;
      const completedTimeMultiplier = speedPosterior
        ? Math.exp(speedPosterior.mean)
        : 1;
      return {
        taskFamily: aggregate.taskFamily,
        theme: aggregate.theme,
        distinctPuzzleCount: aggregate.distinctPuzzleIds.size,
        distinctSessionCount: aggregate.distinctSessionIds.size,
        accuracyEvidenceWeight: aggregate.accuracyWeight,
        solveEvidenceWeight: solveHead.evidenceWeight,
        speedEvidenceWeight: speedPosterior
          ? aggregate.speedTheme.weight
          : 0,
        solveConfidence,
        speedConfidence,
        observedSolveRate: aggregate.accuracyWeight > 0
          ? Math.max(
              0,
              Math.min(
                1,
                aggregate.accuracySuccessWeight / aggregate.accuracyWeight
              )
            )
          : 0,
        expectedFailuresPer100,
        completedTimeMultiplier,
        diversityPasses:
          aggregate.distinctPuzzleIds.size >=
            calibration.evidence.minDistinctPuzzles &&
          aggregate.distinctSessionIds.size >=
            calibration.evidence.minDistinctSessions,
        solveImpactPasses,
        solveRecommended,
        speedRecommended:
          speedConfidence >= calibration.evidence.recommendationProbability &&
          completedTimeMultiplier >= practicalTimeMultiplier,
        hasSpeedCalibration: familyCalibration.speed !== null,
        minExpectedFailuresPer100:
          familyCalibration.solve.minExpectedFailuresPer100,
        practicalTimeMultiplier
      };
    })
    .sort((left, right) =>
      left.taskFamily.localeCompare(right.taskFamily) ||
      left.theme.localeCompare(right.theme)
    );
}

function mutableDailyCell(input: {
  calibration: TacticalProfileCalibrationArtifact;
  completedDay: string;
  taskFamily: TacticalProfileTaskFamily;
  theme: string;
}): MutableTacticalProfileDailyCell {
  return {
    modelVersion: input.calibration.modelVersion,
    packFeatureHash: input.calibration.packFeatureHash,
    calibrationId: input.calibration.calibrationId,
    completedDay: input.completedDay,
    taskFamily: input.taskFamily,
    theme: input.theme,
    accuracySuccessWeight: 0,
    accuracyWeight: 0,
    solveScore: 0,
    solveInformation: 0,
    solveExpectedSuccess: 0,
    solveObservedSuccess: 0,
    solveSensitivity: 0,
    solveWeight: 0,
    speedBaseline: mutableSpeedStatistics(),
    speedTheme: mutableSpeedStatistics(),
    speedControlExclusion: mutableSpeedStatistics(),
    solveBaseline: new Map(),
    solveTheme: new Map(),
    solveControlExclusion: new Map(),
    distinctPuzzleIds: new Set<string>(),
    distinctSessionIds: new Set<string>()
  };
}

function freezeDailyCell(
  cell: MutableTacticalProfileDailyCell,
  calibration: TacticalProfileCalibrationArtifact
): TacticalProfileDailyCell {
  return {
    ...cell,
    speedBaseline: freezeSpeedStatistics(cell.speedBaseline),
    speedTheme: freezeSpeedStatistics(cell.speedTheme),
    speedControlExclusion: freezeSpeedStatistics(
      cell.speedControlExclusion
    ),
    solveBaseline: freezeSolveBins(cell.solveBaseline),
    solveTheme: freezeSolveBins(cell.solveTheme),
    solveControlExclusion: freezeSolveBins(cell.solveControlExclusion),
    distinctPuzzleIds: [...cell.distinctPuzzleIds]
      .sort()
      .slice(0, calibration.evidence.minDistinctPuzzles),
    distinctSessionIds: [...cell.distinctSessionIds]
      .sort()
      .slice(0, calibration.evidence.minDistinctSessions)
  };
}

function compareDailyCells(
  left: TacticalProfileDailyCell,
  right: TacticalProfileDailyCell
): number {
  return left.completedDay.localeCompare(right.completedDay) ||
    left.taskFamily.localeCompare(right.taskFamily) ||
    left.theme.localeCompare(right.theme);
}

function mutableEvaluationAggregate(
  taskFamily: TacticalProfileTaskFamily,
  theme: string
): MutableEvaluationAggregate {
  return {
    taskFamily,
    theme,
    accuracySuccessWeight: 0,
    accuracyWeight: 0,
    solveScore: 0,
    solveInformation: 0,
    solveExpectedSuccess: 0,
    solveObservedSuccess: 0,
    solveSensitivity: 0,
    solveWeight: 0,
    speedTheme: mutableSpeedStatistics(),
    speedControlExclusion: mutableSpeedStatistics(),
    solveTheme: new Map(),
    solveControlExclusion: new Map(),
    distinctPuzzleIds: new Set<string>(),
    distinctSessionIds: new Set<string>()
  };
}

type SolveHead = {
  /** Undefined when the head has too little evidence to judge the theme. */
  posterior: NormalPosterior | undefined;
  evidenceWeight: number;
  representativeProbability: number;
  representativeSensitivity: number;
};

function artifactSolveHead(
  aggregate: MutableEvaluationAggregate,
  calibration: TacticalProfileActiveFamilyCalibration["solve"]
): SolveHead {
  return {
    posterior: posteriorFromScoreInformation(
      aggregate.solveScore,
      aggregate.solveInformation,
      calibration.themePriorSdRating
    ),
    evidenceWeight: aggregate.solveWeight,
    representativeProbability: aggregate.solveWeight > 0
      ? clampProbability(aggregate.solveExpectedSuccess / aggregate.solveWeight)
      : 0.5,
    representativeSensitivity: aggregate.solveWeight > 0
      ? aggregate.solveSensitivity / aggregate.solveWeight
      : 0
  };
}

/**
 * Measures a theme against the user's own solve level. The family offset is
 * fitted from every eligible attempt except those carrying the theme, then
 * the theme's Rating deficit is fitted exactly around that personal
 * baseline. The Glicko-shaped Rating-gap term of the artifact baseline is
 * kept inside each bin's logit.
 */
function personalSolveHead(
  aggregate: MutableEvaluationAggregate,
  familyBaseline: MutableSolveBins | undefined,
  calibration: TacticalProfileActiveFamilyCalibration["solve"],
  personal: NonNullable<
    TacticalProfileActiveFamilyCalibration["solve"]["personalBaseline"]
  >
): SolveHead {
  const theme = freezeSolveBins(aggregate.solveTheme);
  const controls = subtractSolveBins(
    familyBaseline,
    aggregate.solveControlExclusion
  );
  const themeWeight = solveBinWeight(theme);
  const offset = solveBinWeight(controls) >= personal.minimumControlWeight
    ? fitPersonalSolveOffset(controls, personal.offsetPriorSdLogit)
    : undefined;
  if (offset === undefined || themeWeight <= 0) {
    return {
      posterior: undefined,
      evidenceWeight: 0,
      representativeProbability: 0.5,
      representativeSensitivity: 0
    };
  }
  let expected = 0;
  let sensitivity = 0;
  for (const [, weight, , logitWeight, sensitivityWeight] of theme) {
    expected += weight * logistic(logitWeight / weight + offset);
    sensitivity += sensitivityWeight;
  }
  return {
    posterior: personalSolveThemePosterior(
      theme,
      offset,
      calibration.themePriorSdRating
    ),
    evidenceWeight: themeWeight,
    representativeProbability: clampProbability(expected / themeWeight),
    representativeSensitivity: sensitivity / themeWeight
  };
}

/**
 * MAP logit offset of the user's solve rate from the artifact baseline,
 * fitted on control bins with a normal prior centred on zero. The
 * Glicko-shaped Rating-gap term stays inside each bin's artifact logit.
 */
export function fitPersonalSolveOffset(
  controls: readonly TacticalProfileSolveBin[],
  priorSdLogit: number
): number {
  assertPositiveFinite("personal solve offset prior", priorSdLogit);
  const priorPrecision = 1 / priorSdLogit ** 2;
  let offset = 0;
  for (let iteration = 0; iteration < 50; iteration += 1) {
    let gradient = -offset * priorPrecision;
    let curvature = priorPrecision;
    for (const [, weight, successWeight, logitWeight] of controls) {
      const probability = logistic(logitWeight / weight + offset);
      gradient += successWeight - weight * probability;
      curvature += weight * probability * (1 - probability);
    }
    const step = gradient / curvature;
    offset += step;
    if (Math.abs(step) < 1e-10) {
      break;
    }
  }
  return offset;
}

/**
 * Laplace posterior of a theme's Rating deficit around a personal baseline,
 * matching exactSolveThemePosterior on the same attempts to within each bin's
 * mean logit and sensitivity.
 */
export function personalSolveThemePosterior(
  theme: readonly TacticalProfileSolveBin[],
  offset: number,
  priorSdRating: number
): NormalPosterior {
  assertPositiveFinite("solve prior standard deviation", priorSdRating);
  if (!Number.isFinite(offset)) {
    throw new Error("Personal solve offset must be finite");
  }
  const priorPrecision = 1 / priorSdRating ** 2;
  let mean = 0;
  let curvature = priorPrecision;
  for (let iteration = 0; iteration < 50; iteration += 1) {
    let gradient = -mean * priorPrecision;
    curvature = priorPrecision;
    for (const [, weight, successWeight, logitWeight, sensitivityWeight] of theme) {
      const sensitivity = sensitivityWeight / weight;
      const probability = logistic(
        logitWeight / weight + offset + sensitivity * mean
      );
      gradient += sensitivity * (successWeight - weight * probability);
      curvature += weight * sensitivity ** 2 * probability * (1 - probability);
    }
    const step = gradient / curvature;
    mean += step;
    if (Math.abs(step) < 1e-9) {
      break;
    }
  }
  return { mean, standardDeviation: Math.sqrt(1 / curvature) };
}

/** Bins raw solve observations; exported for exact-equivalence tests. */
export function tacticalProfileSolveBins(
  observations: readonly (SolveThemeObservation & { baselineLogit: number })[]
): TacticalProfileSolveBin[] {
  const bins: MutableSolveBins = new Map();
  for (const observation of observations) {
    addSolveBinObservation(bins, observation, observation.weight);
  }
  return freezeSolveBins(bins);
}

function addSolveBinObservation(
  bins: MutableSolveBins,
  observation: BaselineSolveObservation,
  weight: number
): void {
  if (
    !validSolveObservation(observation) ||
    !Number.isFinite(observation.baselineLogit) ||
    !Number.isFinite(weight) ||
    weight <= 0
  ) {
    throw new Error("Tactical Profile solve observation is invalid");
  }
  const bin = Math.round(
    observation.baselineLogit / TACTICAL_PROFILE_SOLVE_BIN_WIDTH_LOGIT
  );
  const current = bins.get(bin) ?? [0, 0, 0, 0];
  current[0] += weight;
  current[1] += weight * observation.success;
  current[2] += weight * observation.baselineLogit;
  current[3] += weight * observation.sensitivity;
  bins.set(bin, current);
}

function addSolveBins(
  target: MutableSolveBins,
  source: readonly TacticalProfileSolveBin[],
  scale: number
): void {
  if (!Number.isFinite(scale) || scale < 0) {
    throw new Error("Tactical Profile solve statistics are invalid");
  }
  for (const entry of source) {
    if (!validSolveBin(entry)) {
      throw new Error("Tactical Profile solve statistics are invalid");
    }
    const [bin, weight, successWeight, logitWeight, sensitivityWeight] = entry;
    const current = target.get(bin) ?? [0, 0, 0, 0];
    current[0] += scale * weight;
    current[1] += scale * successWeight;
    current[2] += scale * logitWeight;
    current[3] += scale * sensitivityWeight;
    target.set(bin, current);
  }
}

function subtractSolveBins(
  total: MutableSolveBins | undefined,
  excluded: MutableSolveBins
): TacticalProfileSolveBin[] {
  const difference: MutableSolveBins = new Map();
  for (const [bin, values] of total ?? []) {
    const removed = excluded.get(bin) ?? [0, 0, 0, 0];
    const weight = cleanSubtraction(values[0] - removed[0]);
    if (weight <= 1e-9) {
      continue;
    }
    difference.set(bin, [
      weight,
      Math.min(weight, Math.max(0, cleanSubtraction(values[1] - removed[1]))),
      values[2] - removed[2],
      Math.max(0, values[3] - removed[3])
    ]);
  }
  return freezeSolveBins(difference);
}

function freezeSolveBins(bins: MutableSolveBins): TacticalProfileSolveBin[] {
  return [...bins.entries()]
    .filter(([, values]) => values[0] > 0)
    .sort(([left], [right]) => left - right)
    .map(([bin, values]) => [bin, values[0], values[1], values[2], values[3]]);
}

function solveBinWeight(bins: readonly TacticalProfileSolveBin[]): number {
  return bins.reduce((sum, [, weight]) => sum + weight, 0);
}

export function validSolveBin(value: unknown): value is TacticalProfileSolveBin {
  if (!Array.isArray(value) || value.length !== 5) {
    return false;
  }
  const [bin, weight, successWeight, logitWeight, sensitivityWeight] = value as unknown[];
  return Number.isSafeInteger(bin) &&
    typeof weight === "number" && Number.isFinite(weight) && weight > 0 &&
    typeof successWeight === "number" && Number.isFinite(successWeight) &&
    successWeight >= 0 && successWeight <= weight + 1e-9 &&
    typeof logitWeight === "number" && Number.isFinite(logitWeight) &&
    typeof sensitivityWeight === "number" && Number.isFinite(sensitivityWeight) &&
    sensitivityWeight >= 0;
}

type BaselineSolveObservation = SolveThemeObservation & {
  baselineLogit: number;
};

function solveObservationFor(
  input: TacticalProfileAttemptInput,
  calibration: TacticalProfileActiveFamilyCalibration
): BaselineSolveObservation | undefined {
  const ratingDeviation = input.puzzle.ratingDeviation;
  const timeoutAfterSeconds = input.sessionConfig?.puzzleTiming?.timeoutAfterSeconds;
  const puzzleRating = effectivePuzzleRating(
    input.puzzle,
    input.attempt.mode === "arrow_duel" ? "arrow_duel" : "line"
  );
  if (
    !Number.isFinite(input.attempt.ratingBefore) ||
    !Number.isFinite(puzzleRating) ||
    !Number.isFinite(ratingDeviation) ||
    (ratingDeviation as number) <= 0 ||
    timeoutAfterSeconds === null ||
    !Number.isFinite(timeoutAfterSeconds) ||
    (timeoutAfterSeconds as number) <= 0
  ) {
    return undefined;
  }
  const features = tacticalProfileSolveBaselineFeatures({
    puzzleRating,
    puzzleRatingDeviation: ratingDeviation as number,
    ratingBefore: input.attempt.ratingBefore,
    timeoutAfterSeconds: timeoutAfterSeconds as number,
    timeoutReferenceSeconds: calibration.solve.timeoutReferenceSeconds
  });
  const eta =
    calibration.solve.intercept +
    calibration.solve.ratingGapSlope * features.ratingGap +
    calibration.solve.timeoutLogCoefficient *
      features.timeoutLogRatio;
  return {
    baselineLogit: eta,
    baselineProbability: logistic(eta),
    sensitivity: features.sensitivity,
    success: input.attempt.result === "correct" ? 1 : 0,
    weight: 1
  };
}

function speedObservationFor(
  input: TacticalProfileAttemptInput,
  taskFamily: TacticalProfileTaskFamily,
  calibration: TacticalProfileActiveFamilyCalibration
): { features: readonly number[]; response: number } | undefined {
  const speed = calibration.speed;
  const elapsedMs = input.attempt.elapsedMs;
  const sessionConfig = input.sessionConfig;
  const puzzleTiming = sessionConfig?.puzzleTiming;
  const puzzleRating = effectivePuzzleRating(input.puzzle, taskFamily);
  if (
    !speed ||
    input.attempt.result !== "correct" ||
    !Number.isFinite(elapsedMs) ||
    (elapsedMs as number) <= 0 ||
    !puzzleTiming ||
    puzzleTiming.timeoutAfterSeconds === null ||
    !Number.isFinite(puzzleTiming.timeoutAfterSeconds) ||
    (puzzleTiming.timeoutAfterSeconds as number) <= 0 ||
    (elapsedMs as number) >= (puzzleTiming.timeoutAfterSeconds as number) * 1000 ||
    !Number.isFinite(sessionConfig.perPuzzleSeconds) ||
    sessionConfig.perPuzzleSeconds <= 0 ||
    !Number.isFinite(puzzleRating) ||
    !Number.isFinite(input.attempt.ratingBefore)
  ) {
    return undefined;
  }
  const decisionCount = taskFamily === "arrow_duel"
    ? 1
    : Math.max(1, Math.ceil(input.puzzle.solutionMoves.length / 2));
  const features = tacticalProfileSpeedBaselineFeatures({
    decisionCount,
    perPuzzleSeconds: sessionConfig.perPuzzleSeconds,
    puzzleRating,
    ratingBefore: input.attempt.ratingBefore,
    slowAfterSeconds: puzzleTiming.slowAfterSeconds,
    timeoutAfterSeconds: puzzleTiming.timeoutAfterSeconds as number
  });
  return {
    features: [
      1,
      features.relativeDifficulty,
      features.decisionCountLog,
      features.paceLogRatio,
      features.slowPolicyLogRatio,
      features.timeoutPolicyLogRatio
    ],
    response: Math.log((elapsedMs as number) / 1000)
  };
}

function dailyCellKey(input: {
  calibration: TacticalProfileCalibrationArtifact;
  completedDay: string;
  taskFamily: TacticalProfileTaskFamily;
  theme: string;
}): string {
  return [
    input.calibration.modelVersion,
    input.calibration.packFeatureHash,
    input.calibration.calibrationId,
    input.completedDay,
    input.taskFamily,
    input.theme
  ].join("\u0000");
}

function mutableSpeedStatistics(): MutableSpeedSufficientStatistics {
  return {
    weight: 0,
    gramMatrix: Array(TACTICAL_PROFILE_SPEED_FEATURE_COUNT ** 2).fill(0),
    responseFeatureSums: Array(TACTICAL_PROFILE_SPEED_FEATURE_COUNT).fill(0),
    responseSquareSum: 0
  };
}

function freezeSpeedStatistics(
  statistics: TacticalProfileSpeedSufficientStatistics
): TacticalProfileSpeedSufficientStatistics {
  return {
    weight: statistics.weight,
    gramMatrix: [...statistics.gramMatrix],
    responseFeatureSums: [...statistics.responseFeatureSums],
    responseSquareSum: statistics.responseSquareSum
  };
}

function addSpeedObservation(
  statistics: MutableSpeedSufficientStatistics,
  observation: { features: readonly number[]; response: number },
  weight: number
): void {
  if (
    observation.features.length !== TACTICAL_PROFILE_SPEED_FEATURE_COUNT ||
    observation.features.some((feature) => !Number.isFinite(feature)) ||
    !Number.isFinite(observation.response) ||
    !Number.isFinite(weight) ||
    weight <= 0
  ) {
    throw new Error("Tactical Profile speed observation is invalid");
  }
  statistics.weight += weight;
  statistics.responseSquareSum +=
    weight * observation.response * observation.response;
  for (
    let row = 0;
    row < TACTICAL_PROFILE_SPEED_FEATURE_COUNT;
    row += 1
  ) {
    const rowFeature = observation.features[row] as number;
    statistics.responseFeatureSums[row] =
      (statistics.responseFeatureSums[row] as number) +
      weight * rowFeature * observation.response;
    for (
      let column = 0;
      column < TACTICAL_PROFILE_SPEED_FEATURE_COUNT;
      column += 1
    ) {
      const index = row * TACTICAL_PROFILE_SPEED_FEATURE_COUNT + column;
      statistics.gramMatrix[index] =
        (statistics.gramMatrix[index] as number) +
        weight * rowFeature * (observation.features[column] as number);
    }
  }
}

function addSpeedStatistics(
  target: MutableSpeedSufficientStatistics,
  source: TacticalProfileSpeedSufficientStatistics,
  scale: number
): void {
  if (!validSpeedStatistics(source) || !Number.isFinite(scale) || scale < 0) {
    throw new Error("Tactical Profile speed statistics are invalid");
  }
  target.weight += scale * source.weight;
  target.responseSquareSum += scale * source.responseSquareSum;
  for (let index = 0; index < target.gramMatrix.length; index += 1) {
    target.gramMatrix[index] =
      (target.gramMatrix[index] as number) +
      scale * (source.gramMatrix[index] as number);
  }
  for (
    let index = 0;
    index < target.responseFeatureSums.length;
    index += 1
  ) {
    target.responseFeatureSums[index] =
      (target.responseFeatureSums[index] as number) +
      scale * (source.responseFeatureSums[index] as number);
  }
}

function subtractSpeedStatistics(
  total: TacticalProfileSpeedSufficientStatistics | undefined,
  excluded: TacticalProfileSpeedSufficientStatistics
): TacticalProfileSpeedSufficientStatistics | undefined {
  if (!total) {
    return undefined;
  }
  if (!validSpeedStatistics(total) || !validSpeedStatistics(excluded)) {
    throw new Error("Tactical Profile speed statistics are invalid");
  }
  const difference = mutableSpeedStatistics();
  difference.weight = cleanSubtraction(total.weight - excluded.weight);
  difference.responseSquareSum = cleanSubtraction(
    total.responseSquareSum - excluded.responseSquareSum
  );
  for (let index = 0; index < difference.gramMatrix.length; index += 1) {
    difference.gramMatrix[index] = cleanSubtraction(
      (total.gramMatrix[index] as number) -
      (excluded.gramMatrix[index] as number)
    );
  }
  for (
    let index = 0;
    index < difference.responseFeatureSums.length;
    index += 1
  ) {
    difference.responseFeatureSums[index] = cleanSubtraction(
      (total.responseFeatureSums[index] as number) -
      (excluded.responseFeatureSums[index] as number)
    );
  }
  return freezeSpeedStatistics(difference);
}

function cleanSubtraction(value: number): number {
  return Math.abs(value) < 1e-10 ? 0 : value;
}

function fitPersonalSpeedBaseline(
  controls: TacticalProfileSpeedSufficientStatistics | undefined,
  calibration: NonNullable<TacticalProfileActiveFamilyCalibration["speed"]>
): PersonalSpeedBaseline | undefined {
  if (
    !controls ||
    controls.weight + 1e-10 < calibration.minimumControlWeight
  ) {
    return undefined;
  }
  const matrix = [...controls.gramMatrix];
  for (
    let index = 1;
    index < TACTICAL_PROFILE_SPEED_FEATURE_COUNT;
    index += 1
  ) {
    const diagonal = index * TACTICAL_PROFILE_SPEED_FEATURE_COUNT + index;
    matrix[diagonal] =
      (matrix[diagonal] as number) + calibration.slopePriorPrecision;
  }
  const coefficients = solveLinearSystem(
    matrix,
    controls.responseFeatureSums,
    TACTICAL_PROFILE_SPEED_FEATURE_COUNT
  );
  if (!coefficients) {
    return undefined;
  }
  const fittedCrossProduct = dot(
    coefficients,
    controls.responseFeatureSums
  );
  const fittedSquare = quadraticForm(
    coefficients,
    controls.gramMatrix,
    TACTICAL_PROFILE_SPEED_FEATURE_COUNT
  );
  const residualSquareSum = Math.max(
    0,
    controls.responseSquareSum - 2 * fittedCrossProduct + fittedSquare
  );
  const residualVariance = Math.max(
    calibration.minimumResidualSd ** 2,
    residualSquareSum / Math.max(1, controls.weight - 1)
  );
  return {
    coefficients,
    coefficientPrecision: matrix,
    residualVariance
  };
}

function personalSpeedThemePosterior(
  theme: TacticalProfileSpeedSufficientStatistics,
  baseline: PersonalSpeedBaseline,
  priorSd: number
): NormalPosterior {
  const featureSums = theme.gramMatrix.slice(
    0,
    TACTICAL_PROFILE_SPEED_FEATURE_COUNT
  );
  const residualSum =
    (theme.responseFeatureSums[0] as number) -
    dot(baseline.coefficients, featureSums);
  const meanFeatures = featureSums.map(
    (sum) => sum / theme.weight
  );
  const predictionDirection = solveLinearSystem(
    baseline.coefficientPrecision,
    meanFeatures,
    TACTICAL_PROFILE_SPEED_FEATURE_COUNT
  );
  const baselineLeverage = Math.max(
    0,
    predictionDirection
      ? dot(meanFeatures, predictionDirection)
      : Number.POSITIVE_INFINITY
  );
  const meanResidual = residualSum / theme.weight;
  const residualMeanVariance =
    baseline.residualVariance *
    (1 / theme.weight + baselineLeverage);
  const likelihoodPrecision = Number.isFinite(residualMeanVariance) &&
      residualMeanVariance > 0
    ? 1 / residualMeanVariance
    : 0;
  return posteriorFromWeightedNormal(
    meanResidual * likelihoodPrecision,
    likelihoodPrecision,
    priorSd
  );
}

function solveLinearSystem(
  sourceMatrix: readonly number[],
  sourceVector: readonly number[],
  size: number
): number[] | undefined {
  const matrix = Array.from({ length: size }, (_, row) => [
    ...sourceMatrix.slice(row * size, (row + 1) * size),
    sourceVector[row] as number
  ]);
  for (let pivot = 0; pivot < size; pivot += 1) {
    let bestRow = pivot;
    for (let row = pivot + 1; row < size; row += 1) {
      if (
        Math.abs(matrix[row]?.[pivot] as number) >
        Math.abs(matrix[bestRow]?.[pivot] as number)
      ) {
        bestRow = row;
      }
    }
    if (Math.abs(matrix[bestRow]?.[pivot] as number) < 1e-12) {
      return undefined;
    }
    [matrix[pivot], matrix[bestRow]] = [
      matrix[bestRow] as number[],
      matrix[pivot] as number[]
    ];
    const pivotValue = matrix[pivot]?.[pivot] as number;
    for (let column = pivot; column <= size; column += 1) {
      (matrix[pivot] as number[])[column] =
        (matrix[pivot]?.[column] as number) / pivotValue;
    }
    for (let row = 0; row < size; row += 1) {
      if (row === pivot) {
        continue;
      }
      const factor = matrix[row]?.[pivot] as number;
      for (let column = pivot; column <= size; column += 1) {
        (matrix[row] as number[])[column] =
          (matrix[row]?.[column] as number) -
          factor * (matrix[pivot]?.[column] as number);
      }
    }
  }
  return matrix.map((row) => row[size] as number);
}

function dot(left: readonly number[], right: readonly number[]): number {
  return left.reduce(
    (sum, value, index) => sum + value * (right[index] as number),
    0
  );
}

function quadraticForm(
  vector: readonly number[],
  matrix: readonly number[],
  size: number
): number {
  let value = 0;
  for (let row = 0; row < size; row += 1) {
    for (let column = 0; column < size; column += 1) {
      value +=
        (vector[row] as number) *
        (matrix[row * size + column] as number) *
        (vector[column] as number);
    }
  }
  return value;
}

function validSpeedStatistics(
  statistics: TacticalProfileSpeedSufficientStatistics
): boolean {
  return Number.isFinite(statistics.weight) &&
    statistics.weight >= 0 &&
    statistics.gramMatrix.length ===
      TACTICAL_PROFILE_SPEED_FEATURE_COUNT ** 2 &&
    statistics.gramMatrix.every(Number.isFinite) &&
    statistics.responseFeatureSums.length ===
      TACTICAL_PROFILE_SPEED_FEATURE_COUNT &&
    statistics.responseFeatureSums.every(Number.isFinite) &&
    Number.isFinite(statistics.responseSquareSum) &&
    statistics.responseSquareSum >= 0;
}

function glickoRatingDeviationAttenuation(ratingDeviation: number): number {
  const q = Math.log(10) / 400;
  return 1 / Math.sqrt(1 + 3 * q ** 2 * ratingDeviation ** 2 / Math.PI ** 2);
}

function posteriorFromScoreInformation(
  score: number,
  information: number,
  priorSd: number
): NormalPosterior {
  const precision = information + 1 / priorSd ** 2;
  return {
    mean: score / precision,
    standardDeviation: Math.sqrt(1 / precision)
  };
}

function posteriorFromWeightedNormal(
  weightedResidual: number,
  likelihoodPrecision: number,
  priorSd: number
): NormalPosterior {
  const precision = likelihoodPrecision + 1 / priorSd ** 2;
  return {
    mean: weightedResidual / precision,
    standardDeviation: Math.sqrt(1 / precision)
  };
}

function utcCompletedDay(completedAt: string): string | undefined {
  const timestamp = new Date(completedAt);
  return Number.isFinite(timestamp.getTime())
    ? timestamp.toISOString().slice(0, 10)
    : undefined;
}

function recencyWeight(
  completedDay: string,
  nowMs: number,
  halfLifeDays: number
): number {
  const dayMs = new Date(`${completedDay}T12:00:00.000Z`).getTime();
  const ageDays = Math.max(0, (nowMs - dayMs) / (24 * 60 * 60 * 1000));
  return 2 ** (-ageDays / halfLifeDays);
}

function sameCacheIdentity(
  cell: TacticalProfileDailyCell,
  calibration: TacticalProfileCalibrationArtifact
): boolean {
  return cell.modelVersion === calibration.modelVersion &&
    cell.packFeatureHash === calibration.packFeatureHash &&
    cell.calibrationId === calibration.calibrationId;
}

function normalizedNaturalFrequency(value: number | undefined): number {
  return Number.isFinite(value)
    ? Math.min(1, Math.max(0, value as number))
    : 0;
}

function validSolveObservation(observation: SolveThemeObservation): boolean {
  return Number.isFinite(observation.baselineProbability) &&
    observation.baselineProbability > 0 &&
    observation.baselineProbability < 1 &&
    Number.isFinite(observation.sensitivity) &&
    observation.sensitivity > 0 &&
    (observation.success === 0 || observation.success === 1) &&
    Number.isFinite(observation.weight) &&
    observation.weight > 0;
}

export function assertValidTacticalProfileCalibrationArtifact(
  candidate: unknown
): asserts candidate is TacticalProfileCalibrationArtifact {
  if (!isRecord(candidate)) {
    throw new Error("Tactical Profile calibration identity is invalid");
  }
  const calibration = candidate;
  if (
    calibration.schemaVersion !== 1 ||
    nonEmptyString(calibration.modelVersion) === undefined ||
    nonEmptyString(calibration.calibrationId) === undefined ||
    nonEmptyString(calibration.packFeatureHash) === undefined ||
    nonEmptyString(calibration.createdAt) === undefined ||
    !Number.isFinite(Date.parse(calibration.createdAt as string))
  ) {
    throw new Error("Tactical Profile calibration identity is invalid");
  }
  const provenance = calibration.provenance;
  if (
    !isRecord(provenance) ||
    provenance.inputSchemaVersion !== 1 ||
    nonEmptyString(provenance.policyId) === undefined ||
    !validSha256(provenance.policyHash) ||
    typeof provenance.representativeOwnerApproved !== "boolean" ||
    !isRecord(provenance.familyReadiness)
  ) {
    throw new Error("Tactical Profile calibration provenance is invalid");
  }
  const familyReadiness = provenance.familyReadiness;
  for (const taskFamily of TACTICAL_PROFILE_TASK_FAMILIES) {
    const readiness = familyReadiness[taskFamily];
    if (
      !isRecord(readiness) ||
      typeof readiness.ready !== "boolean" ||
      !Array.isArray(readiness.reasons) ||
      readiness.reasons.some(
        (reason) => nonEmptyString(reason) === undefined
      ) ||
      (readiness.ready && readiness.reasons.length > 0) ||
      (!readiness.ready && readiness.reasons.length === 0)
    ) {
      throw new Error(
        `Tactical Profile ${taskFamily} readiness provenance is invalid`
      );
    }
  }
  if (!isRecord(calibration.evidence)) {
    throw new Error("Tactical Profile evidence policy is invalid");
  }
  assertProbability(
    "watch probability",
    finiteNumber("watch probability", calibration.evidence.watchProbability)
  );
  assertProbability(
    "recommendation exit probability",
    finiteNumber(
      "recommendation exit probability",
      calibration.evidence.recommendationExitProbability
    )
  );
  assertProbability(
    "recommendation probability",
    finiteNumber(
      "recommendation probability",
      calibration.evidence.recommendationProbability
    )
  );
  assertProbability(
    "strong probability",
    finiteNumber("strong probability", calibration.evidence.strongProbability)
  );
  if (
    (calibration.evidence.watchProbability as number) >
      (calibration.evidence.recommendationExitProbability as number) ||
    (calibration.evidence.recommendationExitProbability as number) >
      (calibration.evidence.recommendationProbability as number) ||
    (calibration.evidence.recommendationProbability as number) >
      (calibration.evidence.strongProbability as number)
  ) {
    throw new Error("Tactical Profile evidence probabilities must be ordered");
  }
  assertPositiveInteger(
    "minimum distinct puzzles",
    calibration.evidence.minDistinctPuzzles
  );
  assertPositiveInteger(
    "minimum distinct sessions",
    calibration.evidence.minDistinctSessions
  );
  assertPositiveFinite(
    "recency half-life",
    finiteNumber("recency half-life", calibration.recencyHalfLifeDays)
  );
  if (!isRecord(calibration.opportunity)) {
    throw new Error("Tactical Profile opportunity policy is invalid");
  }
  assertPositiveFinite(
    "minimum opportunity weight",
    finiteNumber(
      "minimum opportunity weight",
      calibration.opportunity.minimumWeight
    )
  );
  assertPositiveFinite(
    "opportunity exponent",
    finiteNumber("opportunity exponent", calibration.opportunity.exponent)
  );
  if (calibration.focusedRun !== undefined) {
    if (!isRecord(calibration.focusedRun)) {
      throw new Error("Tactical Profile Focused Run policy is invalid");
    }
    const ratingBandHalfWidths = calibration.focusedRun.ratingBandHalfWidths;
    const backfill = calibration.focusedRun.themeShortfallBackfill;
    if (
      !Number.isInteger(calibration.focusedRun.runSize) ||
      (calibration.focusedRun.runSize as number) < 1 ||
      !Number.isInteger(calibration.focusedRun.recentPuzzleDays) ||
      (calibration.focusedRun.recentPuzzleDays as number) < 0 ||
      !Array.isArray(ratingBandHalfWidths) ||
      ratingBandHalfWidths.length < 1 ||
      ratingBandHalfWidths.some(
        (halfWidth) =>
          !Number.isInteger(halfWidth) || (halfWidth as number) < 1
      ) ||
      ratingBandHalfWidths.some(
        (halfWidth, index, widths) => index > 0 && halfWidth <= (widths[index - 1] as number)
      ) ||
      !validUnknownThemeShortfallBackfill(backfill)
    ) {
      throw new Error("Tactical Profile Focused Run policy is invalid");
    }
  }
  if (!isRecord(calibration.families)) {
    throw new Error("Tactical Profile family calibration is invalid");
  }
  for (const taskFamily of TACTICAL_PROFILE_TASK_FAMILIES) {
    const family = calibration.families[taskFamily];
    const readiness = familyReadiness[taskFamily] as {
      ready: boolean;
      reasons: readonly string[];
    };
    if (!isRecord(family)) {
      throw new Error(`Tactical Profile ${taskFamily} calibration is invalid`);
    }
    if (family.status === "unavailable") {
      if (readiness.ready) {
        throw new Error(
          `Tactical Profile ${taskFamily} availability contradicts its readiness`
        );
      }
      if (nonEmptyString(family.reason) === undefined) {
        throw new Error(
          `Tactical Profile ${taskFamily} unavailable reason is invalid`
        );
      }
      continue;
    }
    if (
      (family.status !== "calibrated" && family.status !== "provisional") ||
      !isRecord(family.solve)
    ) {
      throw new Error(`Tactical Profile ${taskFamily} calibration is invalid`);
    }
    if (family.status === "calibrated") {
      if (
        !readiness.ready ||
        provenance.representativeOwnerApproved !== true ||
        !validSha256(provenance.corpusHash) ||
        !validSha256(provenance.reportHash) ||
        nonEmptyString(provenance.decisionEvidenceId) === undefined
      ) {
        throw new Error(
          `Tactical Profile ${taskFamily} has no authenticated calibration readiness`
        );
      }
    } else if (
      !readiness.ready ||
      provenance.representativeOwnerApproved !== false ||
      provenance.corpusHash !== null ||
      provenance.reportHash !== null ||
      nonEmptyString(provenance.decisionEvidenceId) === undefined
    ) {
      throw new Error(
        `Tactical Profile ${taskFamily} has no owner-approved provisional trial`
      );
    }
    finiteNumber("solve intercept", family.solve.intercept);
    assertPositiveFinite(
      "solve Rating-gap slope",
      finiteNumber("solve Rating-gap slope", family.solve.ratingGapSlope)
    );
    finiteNumber(
      "solve Timeout coefficient",
      family.solve.timeoutLogCoefficient
    );
    assertPositiveFinite(
      "solve prior standard deviation",
      finiteNumber(
        "solve prior standard deviation",
        family.solve.themePriorSdRating
      )
    );
    assertPositiveFinite(
      "solve timeout reference",
      finiteNumber(
        "solve timeout reference",
        family.solve.timeoutReferenceSeconds
      )
    );
    assertPositiveFinite(
      "solve practical deficit",
      finiteNumber(
        "solve practical deficit",
        family.solve.practicalDeficitRating
      )
    );
    assertPositiveFinite(
      "solve practical impact",
      finiteNumber(
        "solve practical impact",
        family.solve.minExpectedFailuresPer100
      )
    );
    if (family.solve.personalBaseline !== undefined) {
      const personal = family.solve.personalBaseline as unknown;
      if (!isRecord(personal)) {
        throw new Error("Tactical Profile personal solve baseline is invalid");
      }
      assertPositiveFinite(
        "personal solve minimum control weight",
        finiteNumber(
          "personal solve minimum control weight",
          personal.minimumControlWeight
        )
      );
      assertPositiveFinite(
        "personal solve offset prior",
        finiteNumber("personal solve offset prior", personal.offsetPriorSdLogit)
      );
    }
    if (family.speed !== undefined) {
      if (!isRecord(family.speed)) {
        throw new Error("Tactical Profile speed calibration is invalid");
      }
      assertPositiveFinite(
        "speed minimum control weight",
        finiteNumber(
          "speed minimum control weight",
          family.speed.minimumControlWeight
        )
      );
      assertPositiveFinite(
        "speed slope prior precision",
        finiteNumber(
          "speed slope prior precision",
          family.speed.slopePriorPrecision
        )
      );
      assertPositiveFinite(
        "speed minimum residual deviation",
        finiteNumber(
          "speed minimum residual deviation",
          family.speed.minimumResidualSd
        )
      );
      assertPositiveFinite(
        "speed prior standard deviation",
        finiteNumber(
          "speed prior standard deviation",
          family.speed.themePriorSdLogSeconds
        )
      );
      const practicalTimeMultiplier = finiteNumber(
        "speed practical multiplier",
        family.speed.practicalTimeMultiplier
      );
      if (practicalTimeMultiplier <= 1) {
        throw new Error("Speed practical multiplier must exceed one");
      }
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value
    : undefined;
}

function finiteNumber(label: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${label} must be finite`);
  }
  return value;
}

function validSha256(value: unknown): value is string {
  return typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
}

function assertPositiveInteger(label: string, value: unknown): void {
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new Error(`${label} must be a positive integer`);
  }
}

function validUnknownThemeShortfallBackfill(value: unknown): boolean {
  return value === undefined ||
    (
      isRecord(value) &&
      value.destination === "mixed_control" &&
      Number.isInteger(value.minimumPuzzlesPerTheme) &&
      (value.minimumPuzzlesPerTheme as number) > 0
    );
}

function assertProbability(label: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0 || value >= 1) {
    throw new Error(`${label} must be between zero and one`);
  }
}

function assertPositiveFinite(label: string, value: number): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} must be positive and finite`);
  }
}

function logistic(value: number): number {
  if (value >= 0) {
    const exponential = Math.exp(-value);
    return 1 / (1 + exponential);
  }
  const exponential = Math.exp(value);
  return exponential / (1 + exponential);
}

function logit(probability: number): number {
  const clamped = clampProbability(probability);
  return Math.log(clamped / (1 - clamped));
}

function clampProbability(value: number): number {
  return Math.min(1 - 1e-9, Math.max(1e-9, value));
}

function normalCdf(value: number): number {
  const absolute = Math.abs(value);
  const t = 1 / (1 + 0.2316419 * absolute);
  const density = 0.3989422804014327 * Math.exp(-absolute * absolute / 2);
  const polynomial = t * (
    0.319381530 +
    t * (
      -0.356563782 +
      t * (
        1.781477937 +
        t * (-1.821255978 + t * 1.330274429)
      )
    )
  );
  const positiveCdf = 1 - density * polynomial;
  return value >= 0 ? positiveCdf : 1 - positiveCdf;
}
