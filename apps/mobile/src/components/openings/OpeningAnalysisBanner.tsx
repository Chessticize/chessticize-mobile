import React from "react";
import { Pressable, View } from "react-native";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles } from "../../theme/index.ts";
import { AppText, Button } from "../ui/index.tsx";
import type { OpeningNodeAnalysisState } from "./useOpeningNodeAnalysis.ts";

export interface OpeningAnalysisBannerProps {
  state: OpeningNodeAnalysisState;
  onPause?: () => void;
  onResume?: () => void;
  onRetry?: () => void;
  onOpenOpenings?: () => void;
  testID?: string;
}

/**
 * Compact cross-tab status strip matching `BatchAnalysisBanner` so background Opening
 * Analysis / Deep Scan remains visible and controllable from Practice, Review, History,
 * Settings, and the Games / Puzzles sub-tabs.
 */
export function OpeningAnalysisBanner({
  state,
  onPause,
  onResume,
  onRetry,
  onOpenOpenings,
  testID = "opening-analysis-strip"
}: OpeningAnalysisBannerProps): React.JSX.Element | null {
  const styles = useStyles();
  const { t } = useTranslation();

  if (state.status !== "running" && state.status !== "paused" && state.status !== "error") {
    return null;
  }

  const total = Math.max(1, state.total);
  const completed = Math.min(total, Math.max(0, state.completed));
  const fraction = Math.min(1, completed / total);
  const progressWidthPercent = `${Math.round(fraction * 100)}%` as `${number}%`;

  const colorPrefix =
    state.targetColor === "w"
      ? `${t("openings.color.white")} · `
      : state.targetColor === "b"
        ? `${t("openings.color.black")} · `
        : "";

  const headline =
    state.status === "error"
      ? `${colorPrefix}${t("openings.progress.error")}`
      : state.status === "paused"
        ? `${colorPrefix}${t("openings.progress.paused", { completed, total })}`
        : `${colorPrefix}${t("openings.progress.analyzing", { completed, total })}`;

  return (
    <View
      accessibilityLiveRegion="polite"
      style={styles.compactCard}
      testID={testID}
    >
      <View style={styles.compactRow}>
        <Pressable
          accessibilityRole={onOpenOpenings ? "button" : undefined}
          disabled={!onOpenOpenings}
          style={styles.compactCopy}
          testID={`${testID}-open`}
          onPress={onOpenOpenings}
        >
          <AppText numberOfLines={2} testID={`${testID}-status-text`} variant="footnote">
            {headline}
          </AppText>
        </Pressable>
        <View style={styles.compactActions}>
          {state.status === "running" && onPause ? (
            <Button
              label={t("common.pause")}
              size="compact"
              testID={`${testID}-pause`}
              variant="plain"
              onPress={onPause}
            />
          ) : null}
          {state.status === "paused" && onResume ? (
            <Button
              label={t("common.resume")}
              size="compact"
              testID={`${testID}-resume`}
              variant="plain"
              onPress={onResume}
            />
          ) : null}
          {state.status === "error" && onRetry ? (
            <Button
              label={t("openings.action.retry")}
              size="compact"
              testID={`${testID}-retry`}
              variant="plain"
              onPress={onRetry}
            />
          ) : null}
        </View>
      </View>
      {state.status === "running" || state.status === "paused" ? (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{
            min: 0,
            max: 100,
            now: Math.round(fraction * 100)
          }}
          style={styles.compactProgressTrack}
        >
          <View
            style={[
              styles.progressFill,
              state.status === "paused" ? styles.progressFillPaused : null,
              { width: progressWidthPercent }
            ]}
          />
        </View>
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  compactCard: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.control,
    borderWidth: 1,
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8
  },
  compactRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between"
  },
  compactCopy: {
    flex: 1,
    gap: 1,
    minWidth: 0
  },
  compactActions: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    gap: 4
  },
  compactProgressTrack: {
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: theme.shape.capsule,
    height: 3,
    overflow: "hidden",
    width: "100%"
  },
  progressFill: {
    backgroundColor: theme.colors.accent.fill,
    borderRadius: theme.shape.capsule,
    height: "100%"
  },
  progressFillPaused: {
    backgroundColor: theme.colors.warning.s500
  }
}));
