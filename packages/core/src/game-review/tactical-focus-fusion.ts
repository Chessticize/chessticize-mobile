/**
 * Pure-core Four-Quadrant fusion combining `TacticalProfile` (prompted pack
 * accuracy/speed) with statistically significant `InGameBlindspot`s (unprompted
 * live-game excess) according to Issue #775:
 *
 * - Q1 (Confirmed Gap): weak in pack AND significant in games -> boost priority
 *   and attach `pack_and_games` provenance.
 * - Q2 (Unprompted Blindspot): strong/normal/insufficient in pack AND significant
 *   in games -> promote at most 1 in-game-only focus slot (preferring Arrow Duel
 *   / 50% theme + 50% mixed-control recognition drills), never evicting a Q1/Q3
 *   `solve_rate` weakness.
 * - Q3 (Calculation / Speed Gap): weak in pack, not significant in games ->
 *   preserve existing `TacticalProfile` behavior (`pack` provenance).
 * - Q4 (Noise / Healthy): non-significant in games -> excluded from Training Focus.
 */

import {
  TACTICAL_PROFILE_VISIBLE_FOCUS_LIMIT,
  type InGameBlindspotEvidenceSummary,
  type TacticalProfileEvaluation,
  type TacticalProfileModelSignal,
  type TacticalProfileTaskFamily,
  type TaskFamilyRankedTacticalFocus
} from "../tactical-profile.ts";
import type { InGameBlindspot } from "./diagnosis.ts";

export const MAX_IN_GAME_ONLY_FOCUS_SLOTS = 1;
export const Q1_CONFIRMED_GAP_PRIORITY_BOOST = 1.35;

export interface MergeInGameBlindspotsIntoFocusesInput {
  evaluation: TacticalProfileEvaluation;
  blindspots: readonly InGameBlindspot[];
  /** Preferred task family for Q2 unprompted blindspots (defaults to "arrow_duel"). */
  unpromptedTaskFamily?: TacticalProfileTaskFamily;
  /** Families disabled by calibration; Q2 falls back to an available family when possible. */
  unavailableFamilies?: Readonly<Partial<Record<TacticalProfileTaskFamily, string>>>;
  /** Visible focus slots per task family (defaults to TACTICAL_PROFILE_VISIBLE_FOCUS_LIMIT). */
  visibleFocusLimit?: number;
  /** Maximum in-game-only (Q2) slots promoted (defaults to 1). */
  maxInGameOnlySlots?: number;
}

function toInGameEvidence(spot: InGameBlindspot): InGameBlindspotEvidenceSummary {
  return {
    totalCount: spot.totalCount,
    gameCount: spot.gameCount,
    expectedExcessPer100: spot.expectedExcessPer100,
    posteriorExcessConfidence: spot.posteriorExcessConfidence
  };
}

function resolveUnpromptedTaskFamily(
  preferred: TacticalProfileTaskFamily,
  unavailableFamilies?: Readonly<Partial<Record<TacticalProfileTaskFamily, string>>>
): TacticalProfileTaskFamily | undefined {
  if (!unavailableFamilies?.[preferred]) {
    return preferred;
  }
  const fallback: TacticalProfileTaskFamily = preferred === "arrow_duel" ? "line" : "arrow_duel";
  if (!unavailableFamilies?.[fallback]) {
    return fallback;
  }
  return undefined;
}

/**
 * Pure four-quadrant ranking/recommendation fusion of `TacticalProfileEvaluation`
 * and calibrated `InGameBlindspot[]`.
 */
export function mergeInGameBlindspotsIntoFocuses(
  input: MergeInGameBlindspotsIntoFocusesInput
): TacticalProfileEvaluation {
  const {
    evaluation,
    blindspots,
    unpromptedTaskFamily = "arrow_duel",
    unavailableFamilies,
    visibleFocusLimit = TACTICAL_PROFILE_VISIBLE_FOCUS_LIMIT,
    maxInGameOnlySlots = MAX_IN_GAME_ONLY_FOCUS_SLOTS
  } = input;

  const significant = blindspots.filter((spot) => spot.statisticallySignificant);
  if (significant.length === 0) {
    return evaluation;
  }

  const significantByTheme = new Map<string, InGameBlindspot>();
  for (const spot of significant) {
    if (!significantByTheme.has(spot.theme)) {
      significantByTheme.set(spot.theme, spot);
    }
  }

  // Step 1: Annotate existing signals & boost Q1 (Confirmed Gap).
  const recommendedThemesInPack = new Set<string>();
  const updatedSignals: TacticalProfileModelSignal[] = evaluation.signals.map((signal) => {
    if (signal.status !== "recommended") {
      return signal;
    }
    recommendedThemesInPack.add(signal.theme);
    const matchedBlindspot = significantByTheme.get(signal.theme);
    if (!matchedBlindspot) {
      return {
        ...signal,
        provenance: signal.provenance ?? "pack",
        quadrant: signal.quadrant ?? "q3_pack_gap"
      };
    }
    const boostedPriority =
      Math.round(Math.max(signal.actionPriority, 0.01) * Q1_CONFIRMED_GAP_PRIORITY_BOOST * 10_000) /
      10_000;
    return {
      ...signal,
      actionPriority: boostedPriority,
      provenance: "pack_and_games",
      quadrant: "q1_confirmed_gap",
      inGameEvidence: toInGameEvidence(matchedBlindspot)
    };
  });

  // Step 2: Promote up to `maxInGameOnlySlots` Q2 (Unprompted Blindspot) focuses.
  const targetFamily = resolveUnpromptedTaskFamily(unpromptedTaskFamily, unavailableFamilies);
  const q2Candidates = significant.filter((spot) => !recommendedThemesInPack.has(spot.theme));

  if (targetFamily && q2Candidates.length > 0 && maxInGameOnlySlots > 0) {
    const existingTargetRecommended = updatedSignals.filter(
      (signal) => signal.taskFamily === targetFamily && signal.status === "recommended"
    );
    const solveRateOrBothWeaknesses = existingTargetRecommended.filter(
      (signal) => signal.reason !== "completed_speed"
    );
    const remainingSlotsWithoutEvictingSolveRate = Math.max(
      0,
      visibleFocusLimit - solveRateOrBothWeaknesses.length
    );
    const slotsToPromote = Math.min(
      maxInGameOnlySlots,
      remainingSlotsWithoutEvictingSolveRate,
      q2Candidates.length
    );

    const minSolveRatePriority =
      solveRateOrBothWeaknesses.length > 0
        ? Math.min(...solveRateOrBothWeaknesses.map((signal) => signal.actionPriority))
        : undefined;

    for (let i = 0; i < slotsToPromote; i += 1) {
      const spot = q2Candidates[i]!;
      const signalId = `${targetFamily}:${spot.theme}`;
      const rawPriority = Math.max(0.05, spot.priorityScore / 100);
      // Cap Q2 priority strictly below any Q1/Q3 solve-rate weakness in the same
      // family so Q2 never evicts or jumps ahead of a confirmed solve-rate gap.
      const q2Priority =
        minSolveRatePriority !== undefined
          ? Math.round(Math.min(rawPriority, minSolveRatePriority * 0.9) * 10_000) / 10_000
          : Math.round(rawPriority * 10_000) / 10_000;

      const promotedSignal: TacticalProfileModelSignal = {
        id: signalId,
        taskFamily: targetFamily,
        theme: spot.theme,
        reason: "solve_rate",
        status: "recommended",
        confidence: spot.posteriorExcessConfidence >= 0.95 ? "very_high" : "high",
        distinctPuzzleCount: spot.totalCount,
        distinctSessionCount: spot.gameCount,
        solveConfidence: spot.posteriorExcessConfidence,
        speedConfidence: 0,
        expectedFailuresPer100: Math.max(0, spot.expectedExcessPer100),
        completedTimeMultiplier: 1,
        actionPriority: q2Priority,
        provenance: "games",
        quadrant: "q2_unprompted_blindspot",
        inGameEvidence: toInGameEvidence(spot)
      };

      const existingWatchIndex = updatedSignals.findIndex((signal) => signal.id === signalId);
      if (existingWatchIndex >= 0) {
        updatedSignals[existingWatchIndex] = promotedSignal;
      } else {
        updatedSignals.push(promotedSignal);
      }
    }
  }

  updatedSignals.sort(
    (left, right) =>
      Number(right.status === "recommended") - Number(left.status === "recommended") ||
      right.actionPriority - left.actionPriority ||
      left.taskFamily.localeCompare(right.taskFamily) ||
      left.theme.localeCompare(right.theme)
  );

  const rankedFocuses: TaskFamilyRankedTacticalFocus[] = updatedSignals
    .filter((signal) => signal.status === "recommended")
    .map((signal) => ({
      taskFamily: signal.taskFamily,
      theme: signal.theme,
      reason: signal.reason,
      ...(signal.provenance !== undefined ? { provenance: signal.provenance } : {}),
      ...(signal.provenance === "games" ? { preferRecognitionMix: true } : {})
    }));

  const observedThemeCount = new Set([
    ...updatedSignals.map((signal) => signal.theme)
  ]).size;

  return {
    ...evaluation,
    phase: rankedFocuses.length > 0 ? "ready" : evaluation.phase,
    signals: updatedSignals,
    rankedFocuses,
    observedThemeCount: Math.max(evaluation.observedThemeCount, observedThemeCount)
  };
}
