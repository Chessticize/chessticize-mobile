import React, { useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View
} from "react-native";
import { makeStyles, useTheme } from "../theme/index.ts";
import { usePracticeViewport } from "./PracticeViewport.tsx";
import { AppText, Badge, Button, Icon, IconTile, SegmentedControl } from "./ui/index.tsx";
import type {
  TacticalFocusReason,
  TacticalProfileTaskFamily
} from "../../../../packages/core/src/index.ts";
import type {
  HistoryProgressPresentation,
  HistoryProgressWeakness,
  HistoryStrengthSeries
} from "./historyProgressPresentation.ts";
import { type SupportedLocale, translate, useTranslation } from "../i18n/index.ts";

export type {
  HistoryProgressPoint,
  HistoryProgressPresentation,
  HistoryProgressWeakness,
  HistoryStrengthSeries,
  HistoryWeaknessEffect
} from "./historyProgressPresentation.ts";

export function HistoryProgressEntryButton({
  onPress
}: {
  onPress: () => void;
}): React.JSX.Element {
  const { t } = useTranslation();
  return (
    <Button
      accessibilityLabel={t("history.progress.openA11y")}
      icon="profile"
      label={t("history.progress.button")}
      size="compact"
      testID="history-progress-button"
      variant="secondary"
      onPress={onPress}
    />
  );
}

export function HistoryProgressScreen({
  onBack,
  presentation
}: {
  onBack: () => void;
  presentation: HistoryProgressPresentation;
}): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { locale, t } = useTranslation();
  const [selectedSeriesId, setSelectedSeriesId] = useState(
    presentation.initialSeriesId
  );
  const selectedSeries =
    presentation.strengths.find((series) => series.id === selectedSeriesId)
    ?? presentation.strengths[0];
  const selectedThemeSeries = selectedSeries
    ? presentation.strengths.filter(
        (series) => series.themeId === selectedSeries.themeId
      )
    : [];
  const taskFamilies = [...new Set(
    presentation.strengths.map((series) => series.taskFamily)
  )];
  const themeOptions = presentation.strengths
    .filter((series) => series.taskFamily === selectedSeries?.taskFamily)
    .filter((series, index, strengths) =>
      strengths.findIndex(
        (candidate) => candidate.themeId === series.themeId
      ) === index
    );
  const balanced = presentation.noWeaknessTone === "balanced";

  return (
    <View style={styles.screen} testID="history-progress-screen">
      <View style={styles.screenHeader}>
        <Pressable
          accessibilityLabel={t("history.progress.backA11y")}
          accessibilityRole="button"
          hitSlop={4}
          onPress={onBack}
          style={({ pressed }) => [
            styles.backButton,
            pressed ? styles.pressed : null
          ]}
          testID="history-progress-back"
        >
          <Icon color={theme.colors.accent.s600} name="chevronLeft" size={20} weight="semibold" />
          <AppText tone="accent" variant="body">{t("tabs.history")}</AppText>
        </Pressable>
        <View style={styles.headerCopy}>
          <AppText accessibilityRole="header" variant="largeTitle">{t("history.progress.title")}</AppText>
          <AppText tone="secondary" variant="subheadline">
            {presentation.periodLabel} · {presentation.sampleLabel}
          </AppText>
          {presentation.assurance === "provisional" ? (
            <View style={styles.badgeRow}>
              <Badge label={t("history.progress.earlyEstimate")} testID="history-progress-early-estimate" tone="warning" />
            </View>
          ) : null}
        </View>
      </View>

      {themeOptions.length > 0 ? (
        <View
          style={styles.progressControls}
          testID="history-progress-controls"
        >
          {selectedSeries && taskFamilies.length > 1 ? (
            <View testID="history-progress-task-family-selector">
              <SegmentedControl
                accessibilityLabel={t("history.progress.chooseModeA11y")}
                options={taskFamilies.map((taskFamily) => ({
                  value: taskFamily,
                  label: taskFamilyLabel(taskFamily, locale),
                  testID: `history-progress-task-family-${taskFamily}`
                }))}
                value={selectedSeries.taskFamily}
                onChange={(taskFamily) => {
                  const firstSeries = presentation.strengths.find(
                    (series) => series.taskFamily === taskFamily
                  );
                  if (firstSeries) {
                    setSelectedSeriesId(firstSeries.id);
                  }
                }}
              />
            </View>
          ) : null}

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            testID="history-strength-selector"
          >
            <View style={styles.selectorRow}>
              {themeOptions.map((series) => {
                const selected = series.themeId === selectedSeries?.themeId;
                return (
                  <Pressable
                    accessibilityLabel={t("history.progress.showThemeA11y", { label: series.label })}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    hitSlop={4}
                    key={series.id}
                    onPress={() => setSelectedSeriesId(series.id)}
                    style={({ pressed }) => [
                      styles.selector,
                      selected ? styles.selectorSelected : null,
                      pressed ? styles.pressed : null
                    ]}
                    testID={`history-progress-strength-${series.id}`}
                  >
                    <Text
                      style={[
                        styles.selectorText,
                        selected ? styles.selectorTextSelected : null
                      ]}
                    >
                      {series.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </ScrollView>
        </View>
      ) : null}

      <View style={styles.card} testID="history-strength-over-time">
        <View style={styles.cardHeader}>
          <AppText style={styles.eyebrow} tone="accent" variant="footnote">{t("history.progress.overTimeEyebrow")}</AppText>
          <AppText variant="title">
            {selectedSeries?.label ?? t("history.progress.noDataYet")}
          </AppText>
        </View>

        {selectedSeries ? (
          <>
            <ProgressMetricSelector
              onSelect={setSelectedSeriesId}
              selectedSeriesId={selectedSeries.id}
              series={selectedThemeSeries}
            />
            <View style={styles.metricContextRow}>
              <AppText style={styles.metricLabel} tone="secondary" variant="footnote">{selectedSeries.metricLabel}</AppText>
              <View accessibilityLabel={selectedSeries.changeLabel}>
                <Badge
                  label={selectedSeries.changeLabel}
                  tone={selectedSeries.changeTone === "steady"
                    ? "neutral"
                    : selectedSeries.changeTone === "worsened"
                      ? "negative"
                      : "positive"}
                />
              </View>
            </View>
            <StrengthTrendChart
              sampleUnitLabel={presentation.sampleUnitLabel}
              series={selectedSeries}
            />
            <View
              style={styles.note}
              testID="history-progress-chart-note"
            >
              <AppText style={styles.noteTitle} variant="footnote">
                {progressMetricNoteTitle(selectedSeries.kind, locale)}
              </AppText>
              <AppText tone="secondary" variant="footnote">
                {selectedSeries.baselineLabel}. {selectedSeries.summary}
              </AppText>
            </View>
          </>
        ) : (
          <AppText tone="secondary" variant="subheadline">{t("history.progress.noDataBody")}</AppText>
        )}
      </View>

      {presentation.weakness ? (
        <WeaknessCard weakness={presentation.weakness} />
      ) : (
        <View
          accessibilityLabel={`${presentation.noWeaknessTitle}. ${presentation.noWeaknessLabel}`}
          style={[styles.card, styles.noWeaknessCard]}
          testID="history-no-clear-weakness"
        >
          <View
            accessibilityElementsHidden
            testID={balanced ? "history-balanced-check" : "history-collecting-icon"}
          >
            <IconTile name={balanced ? "check" : "remove"} tone={balanced ? "positive" : "neutral"} />
          </View>
          <View style={styles.copy}>
            <AppText variant="headline">
              {presentation.noWeaknessTitle}
            </AppText>
            <AppText tone="secondary" variant="subheadline">
              {presentation.noWeaknessLabel}
            </AppText>
          </View>
        </View>
      )}
    </View>
  );
}

function ProgressMetricSelector({
  onSelect,
  selectedSeriesId,
  series
}: {
  onSelect: (seriesId: string) => void;
  selectedSeriesId: string;
  series: readonly HistoryStrengthSeries[];
}): React.JSX.Element {
  const styles = useStyles();
  const { locale, t } = useTranslation();
  const { fontScale } = usePracticeViewport();
  const stacked = (fontScale ?? 1) >= 1.5;
  return (
    <View
      accessibilityLabel={t("history.progress.metricA11y")}
      style={[
        styles.progressMetricSelector,
        stacked ? styles.progressMetricSelectorStacked : null
      ]}
      testID="history-progress-metric-selector"
    >
      {series.map((candidate) => {
        const selected = candidate.id === selectedSeriesId;
        const latest = candidate.points.at(-1);
        const metricLabel = progressMetricLabel(candidate.kind, locale);
        return (
          <Pressable
            accessibilityLabel={t("history.progress.showMetricA11y", {
              label: metricLabel,
              value: latest?.valueLabel ?? t("history.progress.noDataLower")
            })}
            accessibilityRole="button"
            accessibilityState={{ selected }}
            key={candidate.id}
            onPress={() => onSelect(candidate.id)}
            style={({ pressed }) => [
              styles.progressMetricCard,
              stacked ? styles.progressMetricCardStacked : null,
              selected ? styles.progressMetricCardSelected : null,
              pressed ? styles.pressed : null
            ]}
            testID={`history-progress-metric-${candidate.kind}`}
          >
            <AppText maxFontSizeMultiplier={1.35} tone={selected ? "accent" : "secondary"} variant="footnote">
              {metricLabel}
            </AppText>
            <AppText maxFontSizeMultiplier={1.8} tone={selected ? "accent" : "primary"} variant="numeral">
              {latest?.valueLabel ?? "—"}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

function StrengthTrendChart({
  sampleUnitLabel,
  series
}: {
  sampleUnitLabel: string;
  series: HistoryStrengthSeries;
}): React.JSX.Element {
  const styles = useStyles();
  const { t } = useTranslation();
  const { fontScale } = usePracticeViewport();
  const useAccessibleRows = (fontScale ?? 1) >= 1.5;
  const chartAccessibilityLabel = `${series.label} ${series.metricLabel}. ${series.points
    .map((point) =>
      point.unavailable
        ? t("history.progress.pointUnavailable", { label: point.label })
        : t("history.progress.pointValue", {
            label: point.label,
            value: point.valueLabel,
            sampleSize: point.sampleSize,
            sampleUnit: sampleUnitLabel
          })
    )
    .join(". ")}`;

  if (useAccessibleRows) {
    return (
      <View
        accessibilityLabel={chartAccessibilityLabel}
        style={styles.chartAccessibleList}
        testID="history-strength-chart"
      >
        {series.points.map((point, index) => {
          const fillPercent = `${Math.max(
            8,
            Math.min(100, (point.value / series.scaleMax) * 100)
          )}%` as `${number}%`;
          return (
            <View key={`${point.label}-${index}`} style={styles.chartAccessibleRow}>
              <View style={styles.chartAccessibleHeader}>
                <AppText style={styles.chartAccessibleLabel} tone="secondary" variant="footnote">
                  {point.label}
                </AppText>
                <AppText style={styles.chartAccessibleValue} variant="headline">
                  {point.valueLabel}
                </AppText>
              </View>
              <View style={styles.chartAccessibleTrack}>
                <View
                  style={[
                    styles.chartAccessibleBar,
                    point.unavailable ? styles.chartBarUnavailable : null,
                    { width: fillPercent }
                  ]}
                  testID={`history-strength-bar-${index}`}
                />
              </View>
              <AppText
                accessibilityLabel={
                  point.unavailable
                    ? t("history.progress.unavailable")
                    : `${point.sampleSize} ${sampleUnitLabel}`
                }
                tone="secondary"
                variant="caption"
                testID={`history-strength-sample-${index}`}
              >
                {point.unavailable ? "n=—" : `n=${point.sampleSize}`}
              </AppText>
            </View>
          );
        })}
      </View>
    );
  }

  return (
    <View
      accessibilityLabel={chartAccessibilityLabel}
      style={styles.chart}
      testID="history-strength-chart"
    >
      <View style={styles.chartGuideTop} />
      <View style={styles.chartGuideMiddle} />
      <View style={styles.chartColumns}>
        {series.points.map((point, index) => (
          <View key={`${point.label}-${index}`} style={styles.chartColumn}>
            <Text adjustsFontSizeToFit maxFontSizeMultiplier={1.15} minimumFontScale={0.75} numberOfLines={1} style={styles.chartValue}>{point.valueLabel}</Text>
            <View style={styles.chartBarTrack}>
              <View
                style={[
                  styles.chartBar,
                  point.unavailable ? styles.chartBarUnavailable : null,
                  {
                    height: `${Math.max(
                      8,
                      Math.min(100, (point.value / series.scaleMax) * 100)
                    )}%`
                  }
                ]}
                testID={`history-strength-bar-${index}`}
              />
            </View>
            <Text maxFontSizeMultiplier={1.15} numberOfLines={1} style={styles.chartLabel}>
              {point.label}
            </Text>
            <Text
              accessibilityLabel={
                point.unavailable
                  ? t("history.progress.unavailable")
                  : `${point.sampleSize} ${sampleUnitLabel}`
              }
              maxFontSizeMultiplier={1.15}
              numberOfLines={1}
              style={styles.chartSample}
              testID={`history-strength-sample-${index}`}
            >
              {point.unavailable ? "n=—" : `n=${point.sampleSize}`}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function WeaknessCard({
  weakness
}: {
  weakness: HistoryProgressWeakness;
}): React.JSX.Element {
  const styles = useStyles();
  const { locale, t } = useTranslation();
  return (
    <View style={styles.card} testID="history-clear-weakness">
      <View style={styles.weaknessHeader}>
        <View style={styles.cardHeader}>
          <AppText style={styles.eyebrow} tone="negative" variant="footnote">{t("history.progress.clearWeaknessEyebrow")}</AppText>
          <AppText variant="title">{weakness.label}</AppText>
        </View>
        <Badge label={modelSignalLabel(weakness.reason, locale)} tone="negative" />
      </View>
      <View style={styles.weaknessEffects}>
        {weakness.effects.map((effect) => (
          <View
            key={effect.kind}
            style={styles.weaknessEffect}
            testID={`history-weakness-effect-${effect.kind}`}
          >
            <AppText tone="secondary" variant="footnote">
              {modelSignalLabel(effect.kind, locale)}
            </AppText>
            <View style={styles.weaknessMetricRow}>
              <AppText tone="negative" variant="numeral">{effect.valueLabel}</AppText>
              <AppText tone="secondary" variant="footnote">{effect.metricLabel}</AppText>
            </View>
            <AppText tone="secondary" variant="footnote">{effect.comparisonLabel}</AppText>
          </View>
        ))}
      </View>
      <View style={styles.note}>
        <AppText style={styles.noteTitle} variant="footnote">{t("history.progress.whyStandsOut")}</AppText>
        <AppText tone="secondary" variant="footnote">{weakness.explanation}</AppText>
        <AppText tone="secondary" variant="caption">{weakness.evidenceLabel}</AppText>
      </View>
      <View style={styles.note}>
        <AppText style={styles.noteTitle} variant="footnote">{t("history.progress.howMeasured")}</AppText>
        <AppText tone="secondary" variant="footnote">{weakness.eligibilityLabel}</AppText>
      </View>
    </View>
  );
}

function modelSignalLabel(kind: TacticalFocusReason, locale: SupportedLocale): string {
  if (kind === "completed_speed") {
    return translate(locale, "history.progress.signalSpeed");
  }
  if (kind === "both") {
    return translate(locale, "history.progress.signalBoth");
  }
  return translate(locale, "history.progress.signalSolveRate");
}

function progressMetricLabel(
  kind: Exclude<TacticalFocusReason, "both">,
  locale: SupportedLocale
): string {
  return kind === "completed_speed"
    ? translate(locale, "history.progress.metricSolveTime")
    : translate(locale, "history.progress.metricAccuracy");
}

function progressMetricNoteTitle(
  kind: Exclude<TacticalFocusReason, "both">,
  locale: SupportedLocale
): string {
  return kind === "completed_speed"
    ? translate(locale, "history.progress.noteTitleSpeed")
    : translate(locale, "history.progress.noteTitleAccuracy");
}

function taskFamilyLabel(
  taskFamily: TacticalProfileTaskFamily,
  locale: SupportedLocale
): string {
  return taskFamily === "arrow_duel"
    ? translate(locale, "common.arrowDuel")
    : translate(locale, "history.progress.taskFamilyLine");
}

const useStyles = makeStyles((theme) => ({
  screen: {
    gap: theme.spacing.screen,
    width: "100%"
  },
  screenHeader: {
    gap: theme.spacing.group
  },
  backButton: {
    alignItems: "center",
    alignSelf: "flex-start",
    flexDirection: "row",
    gap: 2,
    minHeight: theme.metrics.minTarget,
    paddingRight: 8
  },
  pressed: {
    opacity: 0.6
  },
  headerCopy: {
    gap: 4
  },
  badgeRow: {
    flexDirection: "row",
    paddingTop: 2
  },
  progressControls: {
    gap: theme.spacing.row
  },
  selectorRow: {
    flexDirection: "row",
    gap: theme.spacing.inline,
    paddingVertical: 4
  },
  selector: {
    alignItems: "center",
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: theme.shape.capsule,
    justifyContent: "center",
    minHeight: 36,
    paddingHorizontal: 14
  },
  selectorSelected: {
    backgroundColor: theme.colors.accent.s100
  },
  selectorText: {
    ...theme.typography.subheadline,
    color: theme.colors.text.primary
  },
  selectorTextSelected: {
    color: theme.colors.accent.s600,
    fontWeight: theme.typography.headline.fontWeight
  },
  card: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.shape.card,
    gap: theme.spacing.row,
    padding: 16
  },
  cardHeader: {
    flex: 1,
    gap: 2,
    minWidth: 0
  },
  eyebrow: {
    fontWeight: theme.typography.headline.fontWeight
  },
  copy: {
    flex: 1,
    gap: 2,
    minWidth: 0
  },
  progressMetricSelector: {
    flexDirection: "row",
    gap: theme.spacing.group
  },
  progressMetricSelectorStacked: {
    flexDirection: "column"
  },
  progressMetricCard: {
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: theme.shape.control,
    flex: 1,
    gap: 2,
    minHeight: theme.metrics.minTarget,
    paddingHorizontal: 12,
    paddingVertical: 10
  },
  progressMetricCardStacked: {
    flexBasis: "auto",
    flexGrow: 0,
    flexShrink: 0
  },
  progressMetricCardSelected: {
    backgroundColor: theme.colors.accent.s100
  },
  metricContextRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing.inline,
    justifyContent: "space-between"
  },
  metricLabel: {
    flexShrink: 1
  },
  chart: {
    height: 176,
    position: "relative"
  },
  chartAccessibleList: {
    gap: 12
  },
  chartAccessibleRow: {
    gap: 4
  },
  chartAccessibleHeader: {
    alignItems: "baseline",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-between"
  },
  chartAccessibleLabel: {
    flexShrink: 1
  },
  chartAccessibleValue: {
    fontVariant: ["tabular-nums"]
  },
  chartAccessibleTrack: {
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: 6,
    height: 12,
    overflow: "hidden",
    width: "100%"
  },
  chartAccessibleBar: {
    backgroundColor: theme.colors.accent.s500,
    borderRadius: 6,
    height: "100%"
  },
  chartGuideTop: {
    backgroundColor: theme.colors.border.default,
    height: StyleSheet.hairlineWidth,
    left: 0,
    position: "absolute",
    right: 0,
    top: 22
  },
  chartGuideMiddle: {
    backgroundColor: theme.colors.border.default,
    height: StyleSheet.hairlineWidth,
    left: 0,
    position: "absolute",
    right: 0,
    top: 78
  },
  chartColumns: {
    flex: 1,
    flexDirection: "row",
    gap: 6
  },
  chartColumn: {
    alignItems: "center",
    flex: 1,
    gap: 4,
    minWidth: 0
  },
  chartValue: {
    ...theme.typography.caption,
    color: theme.colors.text.secondary,
    fontVariant: ["tabular-nums"],
    fontWeight: theme.typography.headline.fontWeight
  },
  chartBarTrack: {
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: 6,
    flex: 1,
    justifyContent: "flex-end",
    overflow: "hidden",
    width: "72%"
  },
  chartBar: {
    backgroundColor: theme.colors.accent.s500,
    borderRadius: 6,
    width: "100%"
  },
  chartBarUnavailable: {
    backgroundColor: theme.colors.fillMuted
  },
  chartLabel: {
    ...theme.typography.caption,
    color: theme.colors.text.secondary,
    textAlign: "center"
  },
  chartSample: {
    ...theme.typography.caption,
    color: theme.colors.text.tertiary,
    fontVariant: ["tabular-nums"],
    textAlign: "center"
  },
  note: {
    gap: 2
  },
  noteTitle: {
    color: theme.colors.text.primary,
    fontWeight: theme.typography.headline.fontWeight
  },
  noWeaknessCard: {
    alignItems: "flex-start",
    flexDirection: "row"
  },
  weaknessHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing.inline,
    justifyContent: "space-between"
  },
  weaknessEffects: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing.group
  },
  weaknessEffect: {
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: theme.shape.control,
    flexBasis: 150,
    flexGrow: 1,
    gap: 2,
    padding: 12
  },
  weaknessMetricRow: {
    alignItems: "baseline",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6
  }
}));
