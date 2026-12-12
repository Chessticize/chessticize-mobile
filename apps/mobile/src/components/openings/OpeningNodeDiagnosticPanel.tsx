import React from "react";
import { ScrollView, View } from "react-native";
import type {
  OpeningTriageStatus,
  RepertoireFinding
} from "../../../../../packages/core/src/index.ts";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles } from "../../theme/index.ts";
import { AppText, Badge, Button, SegmentedControl } from "../ui/index.tsx";

function findingBadgeInfo(
  finding: RepertoireFinding
): {
  key:
    | "openings.quadrant.activeLeak"
    | "openings.quadrant.workingTrap"
    | "openings.quadrant.practicalWeapon"
    | "openings.quadrant.keptWeapon"
    | "openings.quadrant.dismissed"
    | "openings.quadrant.tacticalBlindSpot"
    | "openings.quadrant.positionalBlindSpot"
    | "openings.quadrant.coreStrength"
    | "openings.quadrant.resolved";
  tone: "negative" | "warning" | "positive" | "neutral" | "accent";
} {
  if (finding.dismissedFromQuadrant !== undefined) {
    return { key: "openings.quadrant.dismissed", tone: "neutral" };
  }
  switch (finding.quadrant) {
    case "active_leak":
      return { key: "openings.quadrant.activeLeak", tone: "negative" };
    case "working_trap":
      if (finding.keptAsWeapon) {
        return { key: "openings.quadrant.keptWeapon", tone: "accent" };
      }
      if (finding.weaponKind === "practical_weapon") {
        return { key: "openings.quadrant.practicalWeapon", tone: "positive" };
      }
      return { key: "openings.quadrant.workingTrap", tone: "neutral" };
    case "practical_blind_spot":
      return finding.blindSpotKind === "tactical"
        ? { key: "openings.quadrant.tacticalBlindSpot", tone: "warning" }
        : { key: "openings.quadrant.positionalBlindSpot", tone: "accent" };
    case "core_strength":
      return { key: "openings.quadrant.coreStrength", tone: "positive" };
    case "resolved_habit":
      return { key: "openings.quadrant.resolved", tone: "positive" };
  }
}

function studyTipKeyForFinding(
  finding: RepertoireFinding,
  actions: Pick<OpeningNodeDiagnosticPanelProps, "canArrowDuel" | "canLineDrill" | "canWatchRefutation" | "canSparMaia">
):
  | "openings.studyGuide.duel"
  | "openings.studyGuide.line"
  | "openings.studyGuide.refutation"
  | "openings.studyGuide.activeLeaks"
  | "openings.studyGuide.tacticalBlindSpots"
  | "openings.studyGuide.positionalBlindSpots"
  | "openings.studyGuide.alreadyPlaysBest"
  | "openings.studyGuide.strengths"
  | "openings.studyGuide.watchlist"
  | "openings.studyGuide.fixedHabits"
  | null {
  if (finding.dismissedFromQuadrant !== undefined) {
    return null;
  }
  if (actions.canArrowDuel) return "openings.studyGuide.duel";
  if (actions.canLineDrill) return "openings.studyGuide.line";
  switch (finding.quadrant) {
    case "active_leak":
      return actions.canWatchRefutation ? "openings.studyGuide.refutation" : "openings.studyGuide.activeLeaks";
    case "practical_blind_spot":
      if (finding.alreadyPlaysBestMove && actions.canSparMaia) {
        return "openings.studyGuide.alreadyPlaysBest";
      }
      return !actions.canSparMaia || finding.blindSpotKind === "tactical"
        ? "openings.studyGuide.tacticalBlindSpots"
        : "openings.studyGuide.positionalBlindSpots";
    case "core_strength":
      return "openings.studyGuide.strengths";
    case "working_trap":
      return actions.canWatchRefutation ? "openings.studyGuide.watchlist" : null;
    case "resolved_habit":
      return "openings.studyGuide.fixedHabits";
  }
}

export interface OpeningNodeDiagnosticPanelProps {
  resolvedNodeFinding?: RepertoireFinding;
  hasSibling: boolean;
  showingSibling: boolean;
  siblingMode: "current" | "sibling";
  onSiblingModeChange: (next: "current" | "sibling") => void;
  siblingDiffChips: readonly string[];
  isLargeText: boolean;
  usesSessionRail: boolean;
  canArrowDuel: boolean;
  canLineDrill: boolean;
  canWatchRefutation: boolean;
  canToggleReview: boolean;
  currentInReview: boolean;
  canSparMaia: boolean;
  sparButtonLabel: string;
  sparPrimary?: boolean;
  onLaunchArrowDuel?: (finding: RepertoireFinding) => void;
  onLaunchLineDrill?: (finding: RepertoireFinding) => void;
  onWatchRefutation?: () => void;
  onToggleReview?: (finding: RepertoireFinding) => void;
  onTriageFinding?: (finding: RepertoireFinding, status: OpeningTriageStatus) => void;
  onSparWithMaiaPress: () => void;
}

export function OpeningNodeDiagnosticPanel({
  resolvedNodeFinding,
  hasSibling,
  showingSibling,
  siblingMode,
  onSiblingModeChange,
  siblingDiffChips,
  isLargeText,
  usesSessionRail,
  canArrowDuel,
  canLineDrill,
  canWatchRefutation,
  canToggleReview,
  currentInReview,
  canSparMaia,
  sparButtonLabel,
  sparPrimary = false,
  onLaunchArrowDuel,
  onLaunchLineDrill,
  onWatchRefutation,
  onToggleReview,
  onTriageFinding,
  onSparWithMaiaPress
}: OpeningNodeDiagnosticPanelProps): React.JSX.Element {
  const styles = useStyles();
  const { t } = useTranslation();

  const quadrantBadge = resolvedNodeFinding
    ? (() => {
        const info = findingBadgeInfo(resolvedNodeFinding);
        return { label: t(info.key), tone: info.tone };
      })()
    : null;
  const studyTipKey = resolvedNodeFinding ? studyTipKeyForFinding(resolvedNodeFinding, {
    canArrowDuel, canLineDrill, canWatchRefutation, canSparMaia
  }) : null;
  const studyTipText = studyTipKey ? t(studyTipKey) : null;
  const isDismissed = resolvedNodeFinding?.dismissedFromQuadrant !== undefined;
  const isKeptWeapon = Boolean(resolvedNodeFinding?.keptAsWeapon && !isDismissed);
  const canKeepAsWeapon = Boolean(
    !showingSibling &&
      onTriageFinding &&
      resolvedNodeFinding &&
      !isDismissed &&
      !isKeptWeapon &&
      resolvedNodeFinding.quadrant === "active_leak" &&
      resolvedNodeFinding.playedUci
  );
  const canDismiss = Boolean(
    !showingSibling &&
      onTriageFinding &&
      resolvedNodeFinding &&
      !isDismissed &&
      (resolvedNodeFinding.quadrant === "active_leak" ||
        resolvedNodeFinding.quadrant === "working_trap" ||
        resolvedNodeFinding.quadrant === "practical_blind_spot")
  );
  const canRestoreTriage = Boolean(
    !showingSibling && onTriageFinding && resolvedNodeFinding && (isDismissed || isKeptWeapon)
  );
  const hasTriageActions = canKeepAsWeapon || canDismiss || canRestoreTriage;

  const obsTotal = resolvedNodeFinding?.observedEvaluatedReplyCount ?? 0;
  const obsPunished = resolvedNodeFinding?.observedPunishedCount ?? 0;
  const obsRate = obsTotal > 0 ? obsPunished / obsTotal : undefined;
  // Derive observed badge tone strictly from observed replies (thin samples < 4 stay neutral).
  const obsTone: "negative" | "neutral" =
    obsTotal >= 4 && (obsRate ?? 0) >= 0.35 ? "negative" : "neutral";
  const maiaEstProb = resolvedNodeFinding?.maiaPunishProb;
  const fallbackEstProb =
    obsTotal === 0 ? (maiaEstProb ?? resolvedNodeFinding?.effectivePunishProb) : undefined;
  const hasPrimaryDrill = canArrowDuel || canLineDrill;
  const renderPrimaryDrillButton = (fillHeight = false) => {
    if (canArrowDuel) {
      return (
        <Button
          icon="arrowDuel"
          label={t("openings.action.arrowDuel")}
          size="compact"
          stretch
          style={fillHeight ? styles.actionButtonFill : undefined}
          testID="opening-action-arrow-duel"
          variant="primary"
          onPress={() => onLaunchArrowDuel!(resolvedNodeFinding!)}
        />
      );
    }
    if (canLineDrill) {
      return (
        <Button
          icon="standard"
          label={t("openings.action.lineDrill")}
          size="compact"
          stretch
          style={fillHeight ? styles.actionButtonFill : undefined}
          testID="opening-action-line-drill"
          variant="primary"
          onPress={() => onLaunchLineDrill!(resolvedNodeFinding!)}
        />
      );
    }
    return null;
  };

  return (
    <>
      {resolvedNodeFinding ? (
        <View style={styles.diagnosticBlock} testID="opening-diagnostic-summary">
          <ScrollView
            contentContainerStyle={styles.pillRow}
            horizontal
            showsHorizontalScrollIndicator={false}
          >
            {quadrantBadge ? (
              <Badge label={quadrantBadge.label} tone={quadrantBadge.tone} />
            ) : null}
            {resolvedNodeFinding.playedSan ? (
              <Badge
                label={t("openings.metric.played", { move: resolvedNodeFinding.playedSan })}
                tone={
                  resolvedNodeFinding.quadrant === "active_leak"
                    ? "negative"
                    : resolvedNodeFinding.quadrant === "working_trap"
                      ? "neutral"
                      : "positive"
                }
              />
            ) : null}
            {resolvedNodeFinding.bestSan &&
            !showingSibling &&
            !resolvedNodeFinding.alreadyPlaysBestMove ? (
              <Badge
                label={t("openings.metric.best", { move: resolvedNodeFinding.bestSan })}
                tone="positive"
              />
            ) : null}
            <Badge
              label={`${Math.round(
                showingSibling
                  ? (resolvedNodeFinding.negativeTransferSibling?.siblingScorePct ?? 50)
                  : resolvedNodeFinding.actualScorePct
              )}% · ${t("openings.metric.games", {
                count: showingSibling
                  ? (resolvedNodeFinding.negativeTransferSibling?.siblingMoveCount ?? 0)
                  : resolvedNodeFinding.moveCount
              })}`}
              tone="neutral"
            />
            {!showingSibling && obsTotal > 0 ? (
              <Badge
                label={t("openings.metric.punishedObserved", {
                  punished: obsPunished,
                  total: obsTotal
                })}
                testID="opening-punish-observed"
                tone={obsTone}
              />
            ) : null}
            {!showingSibling && obsTotal > 0 && obsTotal < 4 && maiaEstProb !== undefined ? (
              <Badge
                label={t("openings.metric.punishedEstShort", {
                  pct: Math.round(maiaEstProb * 100)
                })}
                testID="opening-punish-est-short"
                tone="neutral"
              />
            ) : null}
            {!showingSibling && obsTotal === 0 && fallbackEstProb !== undefined ? (
              <Badge
                label={t("openings.metric.punishedEst", {
                  pct: Math.round(fallbackEstProb * 100)
                })}
                testID="opening-punish-est"
                tone={fallbackEstProb >= 0.35 ? "negative" : "neutral"}
              />
            ) : null}
          </ScrollView>

          {!showingSibling && resolvedNodeFinding.refutationPvSan ? (
            <View style={styles.refutationRow}>
              <AppText numberOfLines={2} style={styles.refutationLine} variant="caption">
                {t("openings.metric.refutation", { line: resolvedNodeFinding.refutationPvSan })}
              </AppText>
              {canWatchRefutation && onWatchRefutation ? (
                <Button
                  icon="play"
                  label={t("openings.action.watchRefutation")}
                  size="compact"
                  testID="opening-action-watch-refutation"
                  variant="secondary"
                  onPress={onWatchRefutation}
                />
              ) : null}
            </View>
          ) : null}

          {!showingSibling && studyTipText ? (
            <AppText style={styles.studyTipText} tone="secondary" testID="opening-node-study-tip" variant="caption">
              <AppText style={styles.studyTipLabel} variant="caption">
                {`${t("openings.studyGuide.label")}: `}
              </AppText>
              {studyTipText}
            </AppText>
          ) : null}

          {showingSibling && siblingDiffChips.length > 0 ? (
            <ScrollView
              contentContainerStyle={styles.pillRow}
              horizontal
              showsHorizontalScrollIndicator={false}
              testID="opening-sibling-diff"
            >
              {siblingDiffChips.map((chip) => (
                <Badge key={chip} label={chip} tone="accent" />
              ))}
            </ScrollView>
          ) : null}
        </View>
      ) : null}

      {hasSibling ? (
        <SegmentedControl
          accessibilityLabel={t("openings.sibling.compare")}
          onChange={onSiblingModeChange}
          options={[
            { label: t("openings.sibling.thisLine"), testID: "opening-sibling-current", value: "current" },
            { label: t("openings.sibling.compare"), testID: "opening-sibling-winning", value: "sibling" }
          ]}
          semantics="radio"
          testID="opening-sibling-toggle"
          value={siblingMode}
        />
      ) : null}

      {hasPrimaryDrill || canToggleReview || canSparMaia ? (
        isLargeText ? (
          <View style={styles.actionBarStacked} testID="opening-reinforcement-bar">
            {renderPrimaryDrillButton()}
            {canToggleReview ? (
              <Button
                icon="review"
                label={currentInReview ? t("openings.action.inReview") : t("openings.action.addToReview")}
                size="compact"
                stretch
                testID="opening-action-review"
                variant={currentInReview ? "plain" : "secondary"}
                onPress={() => onToggleReview!(resolvedNodeFinding!)}
              />
            ) : null}
            {canSparMaia ? (
              <Button
                icon="play"
                label={sparButtonLabel}
                size="compact"
                stretch
                testID="opening-action-spar-maia"
                variant={sparPrimary ? "primary" : "secondary"}
                onPress={onSparWithMaiaPress}
              />
            ) : null}
          </View>
        ) : !usesSessionRail && hasPrimaryDrill && (canToggleReview || canSparMaia) ? (
          <View style={styles.actionBarStacked} testID="opening-reinforcement-bar">
            {renderPrimaryDrillButton()}
            <View style={styles.actionBarRow}>
              {canToggleReview ? (
                <View style={styles.actionFlex}>
                  <Button
                    icon="review"
                    label={currentInReview ? t("openings.action.inReview") : t("openings.action.addToReview")}
                    size="compact"
                    stretch
                    style={styles.actionButtonFill}
                    testID="opening-action-review"
                    variant={currentInReview ? "plain" : "secondary"}
                    onPress={() => onToggleReview!(resolvedNodeFinding!)}
                  />
                </View>
              ) : null}
              {canSparMaia ? (
                <View style={styles.actionFlex}>
                  <Button
                    icon="play"
                    label={sparButtonLabel}
                    size="compact"
                    stretch
                    style={styles.actionButtonFill}
                    testID="opening-action-spar-maia"
                    variant={sparPrimary ? "primary" : "secondary"}
                    onPress={onSparWithMaiaPress}
                  />
                </View>
              ) : null}
            </View>
          </View>
        ) : (
          <View style={styles.actionBarRow} testID="opening-reinforcement-bar">
            {hasPrimaryDrill ? (
              <View style={styles.actionFlex}>
                {renderPrimaryDrillButton(true)}
              </View>
            ) : null}
            {canToggleReview ? (
              <View style={styles.actionFlex}>
                <Button
                  icon="review"
                  label={currentInReview ? t("openings.action.inReview") : t("openings.action.addToReview")}
                  size="compact"
                  stretch
                  style={styles.actionButtonFill}
                  testID="opening-action-review"
                  variant={currentInReview ? "plain" : "secondary"}
                  onPress={() => onToggleReview!(resolvedNodeFinding!)}
                />
              </View>
            ) : null}
            {canSparMaia ? (
              <View style={styles.actionFlex}>
                <Button
                  icon="play"
                  label={sparButtonLabel}
                  size="compact"
                  stretch
                  style={styles.actionButtonFill}
                  testID="opening-action-spar-maia"
                  variant={sparPrimary ? "primary" : "secondary"}
                  onPress={onSparWithMaiaPress}
                />
              </View>
            ) : null}
          </View>
        )
      ) : null}

      {hasTriageActions && resolvedNodeFinding ? (
        <View style={styles.triageRow} testID="opening-triage-bar">
          {canKeepAsWeapon ? (
            <Button
              label={t("openings.action.keepWeapon")}
              size="compact"
              testID="opening-action-keep-weapon"
              variant="plain"
              onPress={() => onTriageFinding!(resolvedNodeFinding, "keep_weapon")}
            />
          ) : null}
          {canRestoreTriage ? (
            <Button
              label={t("openings.action.restore")}
              size="compact"
              testID="opening-action-restore-triage"
              variant="secondary"
              onPress={() => onTriageFinding!(resolvedNodeFinding, "active")}
            />
          ) : null}
          {canDismiss ? (
            <Button
              label={t("openings.action.dismiss")}
              size="compact"
              testID="opening-action-dismiss"
              variant="plain"
              onPress={() => onTriageFinding!(resolvedNodeFinding, "dismissed")}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
}

const useStyles = makeStyles((theme) => ({
  diagnosticBlock: {
    gap: 8
  },
  pillRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  refutationRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8
  },
  refutationLine: {
    flex: 1,
    minWidth: 160,
    color: theme.colors.text.secondary
  },
  studyTipText: {
    lineHeight: 18
  },
  studyTipLabel: {
    color: theme.colors.text.primary,
    fontWeight: theme.fontWeight.semibold
  },
  actionBarRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 8
  },
  actionBarStacked: {
    gap: 8
  },
  actionFlex: {
    flex: 1
  },
  actionButtonFill: {
    flex: 1
  },
  triageRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 8
  }
}));
