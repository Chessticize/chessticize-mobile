import React from "react";
import { ScrollView, View } from "react-native";
import type {
  RepertoireFinding,
  RepertoireQuadrant
} from "../../../../../packages/core/src/index.ts";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles } from "../../theme/index.ts";
import { AppText, Badge, Button, SegmentedControl } from "../ui/index.tsx";

function quadrantBadgeInfo(
  quadrant: RepertoireQuadrant
): {
  key:
    | "openings.quadrant.activeLeak"
    | "openings.quadrant.workingTrap"
    | "openings.quadrant.blindSpot"
    | "openings.quadrant.coreStrength"
    | "openings.quadrant.resolved";
  tone: "negative" | "warning" | "positive" | "neutral" | "accent";
} {
  switch (quadrant) {
    case "active_leak":
      return { key: "openings.quadrant.activeLeak", tone: "negative" };
    case "working_trap":
      return { key: "openings.quadrant.workingTrap", tone: "neutral" };
    case "practical_blind_spot":
      return { key: "openings.quadrant.blindSpot", tone: "warning" };
    case "core_strength":
      return { key: "openings.quadrant.coreStrength", tone: "positive" };
    case "resolved_habit":
      return { key: "openings.quadrant.resolved", tone: "accent" };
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
  canToggleReview: boolean;
  currentInReview: boolean;
  canSparMaia: boolean;
  onLaunchArrowDuel?: (finding: RepertoireFinding) => void;
  onToggleReview?: (finding: RepertoireFinding) => void;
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
  canToggleReview,
  currentInReview,
  canSparMaia,
  onLaunchArrowDuel,
  onToggleReview,
  onSparWithMaiaPress
}: OpeningNodeDiagnosticPanelProps): React.JSX.Element {
  const styles = useStyles();
  const { t } = useTranslation();

  const quadrantBadge = resolvedNodeFinding
    ? (() => {
        const info = quadrantBadgeInfo(resolvedNodeFinding.quadrant);
        return { label: t(info.key), tone: info.tone };
      })()
    : null;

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
            {resolvedNodeFinding.bestSan && !showingSibling ? (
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
            {!showingSibling && resolvedNodeFinding.effectivePunishProb !== undefined ? (
              <Badge
                label={t("openings.metric.punished", {
                  pct: Math.round(resolvedNodeFinding.effectivePunishProb * 100)
                })}
                tone={resolvedNodeFinding.effectivePunishProb >= 0.35 ? "negative" : "neutral"}
              />
            ) : null}
          </ScrollView>

          {!showingSibling && resolvedNodeFinding.refutationPvSan ? (
            <AppText numberOfLines={2} style={styles.refutationLine} variant="caption">
              {t("openings.metric.refutation", { line: resolvedNodeFinding.refutationPvSan })}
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

      {canArrowDuel || canToggleReview || canSparMaia ? (
        isLargeText ? (
          <View style={styles.actionBarStacked} testID="opening-reinforcement-bar">
            {canArrowDuel ? (
              <Button
                icon="arrowDuel"
                label={t("openings.action.arrowDuel")}
                size="compact"
                stretch
                testID="opening-action-arrow-duel"
                variant="primary"
                onPress={() => onLaunchArrowDuel!(resolvedNodeFinding!)}
              />
            ) : null}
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
                label={t("openings.action.sparMaia")}
                size="compact"
                stretch
                testID="opening-action-spar-maia"
                variant="secondary"
                onPress={onSparWithMaiaPress}
              />
            ) : null}
          </View>
        ) : !usesSessionRail && canArrowDuel && (canToggleReview || canSparMaia) ? (
          <View style={styles.actionBarStacked} testID="opening-reinforcement-bar">
            <Button
              icon="arrowDuel"
              label={t("openings.action.arrowDuel")}
              size="compact"
              stretch
              testID="opening-action-arrow-duel"
              variant="primary"
              onPress={() => onLaunchArrowDuel!(resolvedNodeFinding!)}
            />
            <View style={styles.actionBarRow}>
              {canToggleReview ? (
                <View style={styles.actionFlex}>
                  <Button
                    icon="review"
                    label={currentInReview ? t("openings.action.inReview") : t("openings.action.addToReview")}
                    size="compact"
                    stretch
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
                    label={t("openings.action.sparMaia")}
                    size="compact"
                    stretch
                    testID="opening-action-spar-maia"
                    variant="secondary"
                    onPress={onSparWithMaiaPress}
                  />
                </View>
              ) : null}
            </View>
          </View>
        ) : (
          <View style={styles.actionBarRow} testID="opening-reinforcement-bar">
            {canArrowDuel ? (
              <View style={styles.actionFlex}>
                <Button
                  icon="arrowDuel"
                  label={t("openings.action.arrowDuel")}
                  size="compact"
                  stretch
                  testID="opening-action-arrow-duel"
                  variant="primary"
                  onPress={() => onLaunchArrowDuel!(resolvedNodeFinding!)}
                />
              </View>
            ) : null}
            {canToggleReview ? (
              <View style={styles.actionFlex}>
                <Button
                  icon="review"
                  label={currentInReview ? t("openings.action.inReview") : t("openings.action.addToReview")}
                  size="compact"
                  stretch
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
                  label={t("openings.action.sparMaia")}
                  size="compact"
                  stretch
                  testID="opening-action-spar-maia"
                  variant="secondary"
                  onPress={onSparWithMaiaPress}
                />
              </View>
            ) : null}
          </View>
        )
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
  refutationLine: {
    color: theme.colors.text.secondary
  },
  actionBarRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  actionBarStacked: {
    gap: 8
  },
  actionFlex: {
    flex: 1
  }
}));
