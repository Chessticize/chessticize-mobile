import React, { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import {
  computeSubtreeFindingSummary,
  type ColorRepertoireAnalysis,
  type OpeningRepertoireTree,
  type RepertoireColor,
  type RepertoireEvalTarget,
  type RepertoireFinding,
  type RepertoireMainLineSummary
} from "../../../../../packages/core/src/index.ts";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles, useTheme } from "../../theme/index.ts";
import type { AdaptiveLayout } from "../adaptivePracticeLayout.ts";
import { CollapsibleRegion } from "../practice/shared/CollapsibleRegion.tsx";
import { AppText, Badge, Button, Icon, Section, SegmentedControl } from "../ui/index.tsx";
import { OpeningWinRateBar } from "./OpeningWinRateBar.tsx";
import type { OpeningNodeAnalysisState } from "./useOpeningNodeAnalysis.ts";

export interface OpeningNodeSelection {
  color: RepertoireColor;
  fenKey: string;
  finding?: RepertoireFinding;
}

export interface OpeningsHubViewProps {
  whiteAnalysis: ColorRepertoireAnalysis;
  blackAnalysis: ColorRepertoireAnalysis;
  whiteTree: OpeningRepertoireTree;
  blackTree: OpeningRepertoireTree;
  cachedEvalCount: number;
  color?: RepertoireColor;
  initialColor?: RepertoireColor;
  onColorChange?: (color: RepertoireColor) => void;
  adaptiveLayout?: AdaptiveLayout;
  analysisState?: OpeningNodeAnalysisState;
  canRunPhase2?: boolean;
  onStartPhase2?: (targets: readonly RepertoireEvalTarget[]) => void;
  onPausePhase2?: () => void;
  onResumePhase2?: () => void;
  onSelectNode: (selection: OpeningNodeSelection) => void;
}

function formatLineTitle(finding: RepertoireFinding): string {
  if (finding.openingName) {
    const shortName = finding.openingName.split(":")[0]?.trim() || finding.openingName;
    if (finding.playedSan) {
      return `${shortName} · ${finding.playedSan}`;
    }
    return shortName;
  }
  return finding.playedSan ? `${finding.canonicalLine} · ${finding.playedSan}` : finding.canonicalLine;
}

function formatMainLineTitle(line: RepertoireMainLineSummary): string {
  if (line.openingName) {
    return line.openingName.split(":")[0]?.trim() || line.openingName;
  }
  return line.canonicalLine;
}

function formatEvalDrop(finding: RepertoireFinding): string | null {
  if (finding.evalBeforeUserCp === undefined || finding.evalAfterUserCp === undefined) {
    return null;
  }
  const delta = (finding.evalAfterUserCp - finding.evalBeforeUserCp) / 100;
  return `${delta >= 0 ? "+" : ""}${delta.toFixed(1)}`;
}

export function OpeningsHubView({
  whiteAnalysis,
  blackAnalysis,
  whiteTree,
  blackTree,
  cachedEvalCount,
  color: controlledColor,
  initialColor = "w",
  onColorChange,
  adaptiveLayout,
  analysisState,
  canRunPhase2 = false,
  onStartPhase2,
  onPausePhase2,
  onResumePhase2,
  onSelectNode
}: OpeningsHubViewProps): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { t } = useTranslation();

  const [internalColor, setInternalColor] = useState<RepertoireColor>(initialColor);
  const [watchlistOpen, setWatchlistOpen] = useState(false);

  const activeColor = controlledColor ?? internalColor;
  const setActiveColor = (next: RepertoireColor) => {
    setInternalColor(next);
    onColorChange?.(next);
  };

  const analysis = activeColor === "w" ? whiteAnalysis : blackAnalysis;
  const tree = activeColor === "w" ? whiteTree : blackTree;
  const useTwoColumns = Boolean(adaptiveLayout?.usesHomeColumns);

  const subtreeSummary = useMemo(
    () => computeSubtreeFindingSummary(tree, analysis),
    [analysis, tree]
  );

  const colorLabel =
    activeColor === "w" ? t("openings.color.white") : t("openings.color.black");
  const isPhase2Running = analysisState?.status === "running";
  const isPhase2Paused = analysisState?.status === "paused";
  const showPhase2Trigger =
    canRunPhase2 &&
    !isPhase2Running &&
    !isPhase2Paused &&
    analysis.evalTargets.length > 0 &&
    cachedEvalCount < analysis.evalTargets.length;

  const primaryDrift = analysis.drift[0];

  const renderMainLineRow = (line: RepertoireMainLineSummary) => {
    const summary = subtreeSummary[line.fenKey];
    const gamesText = t("openings.metric.games", { count: line.visits });
    const shareText = `${Math.round(line.sharePct)}%`;
    const scoreText = `${Math.round(line.scorePct)}%`;
    const scoreTone: "positive" | "negative" | "neutral" =
      line.scorePct >= analysis.baselineScorePct + 4
        ? "positive"
        : line.scorePct <= analysis.baselineScorePct - 6
          ? "negative"
          : "neutral";

    return (
      <Pressable
        key={line.fenKey}
        accessibilityRole="button"
        style={({ pressed }) => [
          styles.row,
          line.isAbandoned ? styles.rowMuted : null,
          pressed ? styles.rowPressed : null
        ]}
        testID={`opening-mainline-${line.fenKey}`}
        onPress={() =>
          onSelectNode({
            color: activeColor,
            fenKey: line.fenKey,
            ...(summary?.directFinding ? { finding: summary.directFinding } : {})
          })
        }
      >
        <View style={styles.rowBody}>
          <View style={styles.titleLine}>
            <AppText numberOfLines={1} style={styles.rowTitle} variant="headline">
              {formatMainLineTitle(line)}
            </AppText>
            {line.isAbandoned ? (
              <Badge label={t("openings.badge.historical")} tone="neutral" />
            ) : null}
          </View>
          <AppText numberOfLines={1} style={styles.rowSubtitle} variant="caption">
            {line.canonicalLine}
          </AppText>
          <View style={styles.rowMeta}>
            <AppText style={styles.metaText} variant="caption">
              {`${shareText} · ${gamesText}`}
            </AppText>
            <OpeningWinRateBar draws={line.draws} losses={line.losses} wins={line.wins} />
          </View>
          <View style={styles.shareTrack}>
            <View
              style={[
                styles.shareFill,
                { width: `${Math.max(4, Math.min(100, Math.round(line.sharePct)))}%` }
              ]}
            />
          </View>
        </View>
        <View style={styles.rowTrailing}>
          {summary && summary.activeLeaks > 0 ? (
            <View style={[styles.dotIndicator, { backgroundColor: theme.colors.danger.s500 }]} />
          ) : summary && summary.blindSpots > 0 ? (
            <View style={[styles.dotIndicator, { backgroundColor: theme.colors.warning.s500 }]} />
          ) : null}
          <Badge label={scoreText} tone={scoreTone} />
          <Icon color={theme.colors.text.tertiary} name="chevronRight" size={16} />
        </View>
      </Pressable>
    );
  };

  const renderFindingRow = (
    finding: RepertoireFinding,
    tone: "negative" | "warning" | "positive" | "neutral"
  ) => {
    const node = tree.nodes[finding.fenKey];
    const evalDrop = formatEvalDrop(finding);
    const gamesText = t("openings.metric.games", { count: finding.moveCount });
    const scoreText = `${Math.round(finding.actualScorePct)}%`;
    const subtitleParts: string[] = [gamesText, scoreText];
    if (finding.bestSan) {
      subtitleParts.push(t("openings.metric.best", { move: finding.bestSan }));
    }

    return (
      <Pressable
        key={finding.id}
        accessibilityRole="button"
        style={({ pressed }) => [styles.row, pressed ? styles.rowPressed : null]}
        testID={`opening-finding-${finding.quadrant}-${finding.fenKey}`}
        onPress={() =>
          onSelectNode({
            color: activeColor,
            fenKey: finding.fenKey,
            finding
          })
        }
      >
        <View style={styles.rowBody}>
          <AppText numberOfLines={1} style={styles.rowTitle} variant="headline">
            {formatLineTitle(finding)}
          </AppText>
          <AppText numberOfLines={1} style={styles.rowSubtitle} variant="caption">
            {finding.canonicalLine}
          </AppText>
          <View style={styles.rowMeta}>
            <AppText style={styles.metaText} variant="caption">
              {subtitleParts.join(" · ")}
            </AppText>
            {node ? (
              <OpeningWinRateBar
                draws={node.draws}
                losses={node.losses}
                wins={node.wins}
              />
            ) : null}
          </View>
        </View>
        <View style={styles.rowTrailing}>
          {evalDrop ? (
            <Badge label={evalDrop} tone={tone} />
          ) : (
            <Badge label={scoreText} tone={tone} />
          )}
          <Icon color={theme.colors.text.tertiary} name="chevronRight" size={16} />
        </View>
      </Pressable>
    );
  };

  if (analysis.totalGames < 5) {
    return (
      <View style={styles.root} testID="openings-hub-view">
        <SegmentedControl
          accessibilityLabel={t("openings.color.a11y")}
          onChange={setActiveColor}
          options={[
            { label: t("openings.color.white"), testID: "openings-color-white", value: "w" },
            { label: t("openings.color.black"), testID: "openings-color-black", value: "b" }
          ]}
          semantics="radio"
          testID="openings-color-toggle"
          value={activeColor}
        />
        <Section testID="openings-low-sample">
          <View style={styles.emptyBox}>
            <AppText variant="headline">{t("openings.empty.title")}</AppText>
            <AppText style={styles.emptyBody} variant="caption">
              {t("openings.empty.body", { color: colorLabel })}
            </AppText>
          </View>
        </Section>
      </View>
    );
  }

  const repertoireSection = (
    <Section
      header={t("openings.section.repertoire")}
      headerAccessory={
        <Button
          label={t("openings.action.browseTree")}
          size="compact"
          testID="openings-browse-tree"
          variant="plain"
          onPress={() =>
            onSelectNode({
              color: activeColor,
              fenKey: tree.startFenKey
            })
          }
        />
      }
      rows
      testID="openings-repertoire-section"
    >
      {analysis.mainLines.slice(0, 6).map((line) => renderMainLineRow(line))}
    </Section>
  );

  const leftColumn = (
    <View style={styles.column}>
      {!useTwoColumns && analysis.mainLines.length > 0 ? repertoireSection : null}

      {analysis.activeLeaks.length > 0 ? (
        <Section
          header={t("openings.section.activeLeaks")}
          headerAccessory={
            <Badge
              label={String(analysis.activeLeaks.length)}
              testID="openings-active-leaks-count"
              tone="negative"
            />
          }
          rows
          testID="openings-active-leaks-section"
        >
          {analysis.activeLeaks.slice(0, 6).map((leak) => renderFindingRow(leak, "negative"))}
        </Section>
      ) : null}

      {analysis.practicalBlindSpots.length > 0 ? (
        <Section
          header={t("openings.section.blindSpots")}
          headerAccessory={
            <Badge
              label={String(analysis.practicalBlindSpots.length)}
              testID="openings-blind-spots-count"
              tone="warning"
            />
          }
          rows
          testID="openings-blind-spots-section"
        >
          {analysis.practicalBlindSpots.slice(0, 6).map((spot) => renderFindingRow(spot, "warning"))}
        </Section>
      ) : null}
    </View>
  );

  const rightColumn = (
    <View style={styles.column}>
      {useTwoColumns && analysis.mainLines.length > 0 ? repertoireSection : null}

      {analysis.coreStrengths.length > 0 ? (
        <Section
          header={t("openings.section.strengths")}
          headerAccessory={
            <Badge
              label={`${Math.round(analysis.baselineScorePct)}%`}
              tone="positive"
            />
          }
          rows
          testID="openings-strengths-section"
        >
          {analysis.coreStrengths.slice(0, 4).map((strength) => renderFindingRow(strength, "positive"))}
        </Section>
      ) : null}

      {analysis.workingTraps.length > 0 ? (
        <Section rows testID="openings-watchlist-section">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: watchlistOpen }}
            style={styles.watchlistHeader}
            testID="openings-watchlist-toggle"
            onPress={() => setWatchlistOpen((prev) => !prev)}
          >
            <AppText variant="headline">
              {t("openings.section.workingTraps", { count: analysis.workingTraps.length })}
            </AppText>
            <Icon
              color={theme.colors.text.tertiary}
              name={watchlistOpen ? "chevronUp" : "chevronDown"}
              size={16}
            />
          </Pressable>
          <CollapsibleRegion contentTestID="openings-watchlist-content" expanded={watchlistOpen}>
            {analysis.workingTraps.slice(0, 5).map((trap) => renderFindingRow(trap, "neutral"))}
          </CollapsibleRegion>
        </Section>
      ) : null}
    </View>
  );

  return (
    <View style={styles.root} testID="openings-hub-view">
      <View style={styles.topControls}>
        <SegmentedControl
          accessibilityLabel={t("openings.color.a11y")}
          onChange={setActiveColor}
          options={[
            { label: t("openings.color.white"), testID: "openings-color-white", value: "w" },
            { label: t("openings.color.black"), testID: "openings-color-black", value: "b" }
          ]}
          semantics="radio"
          testID="openings-color-toggle"
          value={activeColor}
        />

        {primaryDrift ? (
          <View style={styles.driftRow} testID="openings-drift-badge">
            <Badge
              label={t("openings.drift.label", {
                from: `${primaryDrift.canonicalLine} ${primaryDrift.previousTopMoveSan}`,
                to: primaryDrift.currentTopMoveSan
              })}
              tone="accent"
            />
          </View>
        ) : null}

        {isPhase2Running || isPhase2Paused ? (
          <Section testID="openings-phase2-progress">
            <View style={styles.progressRow}>
              <View style={styles.progressBody}>
                <AppText variant="caption">
                  {t("openings.progress.analyzing", {
                    completed: analysisState?.completed ?? 0,
                    total: analysisState?.total ?? 0
                  })}
                </AppText>
                <View style={styles.progressTrack}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        width: `${Math.min(
                          100,
                          Math.round(
                            ((analysisState?.completed ?? 0) /
                              Math.max(1, analysisState?.total ?? 1)) *
                              100
                          )
                        )}%`
                      }
                    ]}
                  />
                </View>
              </View>
              {isPhase2Running && onPausePhase2 ? (
                <Button
                  label={t("common.pause")}
                  size="compact"
                  testID="openings-phase2-pause"
                  variant="secondary"
                  onPress={onPausePhase2}
                />
              ) : isPhase2Paused && onResumePhase2 ? (
                <Button
                  label={t("common.resume")}
                  size="compact"
                  testID="openings-phase2-resume"
                  variant="primary"
                  onPress={onResumePhase2}
                />
              ) : null}
            </View>
          </Section>
        ) : showPhase2Trigger && onStartPhase2 ? (
          <Button
            icon="play"
            label={t("openings.action.analyzeNodes")}
            size="compact"
            testID="openings-start-phase2"
            variant="secondary"
            onPress={() => onStartPhase2(analysis.evalTargets)}
          />
        ) : null}
      </View>

      <View style={useTwoColumns ? styles.twoColumnGrid : styles.singleColumn}>
        {leftColumn}
        {rightColumn}
      </View>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  root: {
    gap: 16
  },
  topControls: {
    gap: 10
  },
  driftRow: {
    flexDirection: "row",
    alignItems: "center"
  },
  progressRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  progressBody: {
    flex: 1,
    gap: 6
  },
  progressTrack: {
    height: 6,
    borderRadius: theme.shape.capsule,
    backgroundColor: theme.colors.surfaceSunken,
    overflow: "hidden"
  },
  progressFill: {
    height: "100%",
    backgroundColor: theme.colors.accent.s500
  },
  singleColumn: {
    gap: 16
  },
  twoColumnGrid: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 16
  },
  column: {
    flex: 1,
    gap: 16
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 56,
    gap: 12
  },
  rowMuted: {
    opacity: 0.65
  },
  rowPressed: {
    backgroundColor: theme.colors.surfaceSunken
  },
  rowBody: {
    flex: 1,
    gap: 3
  },
  titleLine: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  rowTitle: {
    color: theme.colors.text.primary,
    flexShrink: 1
  },
  rowSubtitle: {
    color: theme.colors.text.secondary
  },
  rowMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginTop: 2
  },
  metaText: {
    color: theme.colors.text.tertiary
  },
  shareTrack: {
    height: 3,
    borderRadius: theme.shape.capsule,
    backgroundColor: theme.colors.surfaceSunken,
    overflow: "hidden",
    marginTop: 2
  },
  shareFill: {
    height: "100%",
    backgroundColor: theme.colors.accent.s400
  },
  rowTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  dotIndicator: {
    width: 7,
    height: 7,
    borderRadius: 4
  },
  watchlistHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 48
  },
  emptyBox: {
    gap: 6,
    alignItems: "flex-start"
  },
  emptyBody: {
    color: theme.colors.text.secondary
  }
}));
