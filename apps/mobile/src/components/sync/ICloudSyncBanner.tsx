import React from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles, useTheme } from "../../theme/index.ts";
import { usePracticeViewport } from "../PracticeViewport.tsx";
import { AppText, Button, Icon } from "../ui/index.tsx";
import {
  arrivalNavigationTarget,
  formatICloudSyncBannerHeadline,
  isICloudSyncBannerVisible,
  syncProgressFraction,
  type ICloudSyncActivityState
} from "./iCloudSyncActivity.ts";

export interface ICloudSyncBannerProps {
  state: ICloudSyncActivityState;
  onRetry?: () => void;
  onDismiss?: () => void;
  onOpenTarget?: (target: "games" | "openings") => void;
  onOpenSettings?: () => void;
  testID?: string;
}

/**
 * Quiet, transient iCloud sync status strip matching `BatchAnalysisBanner` (compact)
 * and `OpeningAnalysisBanner`. Stays completely hidden when idle/up-to-date and only
 * appears during visible multi-record transfers, meaningful remote arrivals, or sync errors.
 */
export function ICloudSyncBanner({
  state,
  onRetry,
  onDismiss,
  onOpenTarget,
  onOpenSettings,
  testID = "icloud-sync-banner"
}: ICloudSyncBannerProps): React.JSX.Element | null {
  const styles = useStyles();
  const theme = useTheme();
  const { locale, t } = useTranslation();
  const viewport = usePracticeViewport();

  if (!isICloudSyncBannerVisible(state)) {
    return null;
  }

  const headline = formatICloudSyncBannerHeadline(state, locale);
  const fraction = syncProgressFraction(state);
  const progressWidthPercent =
    fraction !== null ? (`${Math.round(fraction * 100)}%` as `${number}%`) : null;

  const arrivedTarget =
    state.status === "arrived" ? arrivalNavigationTarget(state.summary) : null;
  const pressHandler =
    state.status === "arrived" && arrivedTarget && onOpenTarget
      ? () => {
          onOpenTarget(arrivedTarget);
          onDismiss?.();
        }
      : state.status === "error" && onOpenSettings
        ? onOpenSettings
        : undefined;

  const hasDismissAction = state.status === "arrived" && Boolean(onDismiss);
  const hasErrorActions = state.status === "error" && Boolean(onRetry || onDismiss);
  const hasAnyAction = hasDismissAction || hasErrorActions;
  const hasMultipleActions = state.status === "error" && Boolean(onRetry && onDismiss);
  const fontScale = viewport.fontScale ?? 1;
  const isLargeText = fontScale >= 1.35;
  const stackActions =
    hasAnyAction &&
    (isLargeText || (hasMultipleActions && viewport.width < 460));

  return (
    <View
      accessibilityLiveRegion="polite"
      style={[
        styles.compactCard,
        state.status === "error" ? styles.compactCardError : null
      ]}
      testID={testID}
    >
      <View style={[styles.compactRow, stackActions ? styles.compactRowStacked : null]}>
        <Pressable
          accessibilityRole={pressHandler ? "button" : undefined}
          disabled={!pressHandler}
          style={({ pressed }) => [
            styles.compactMain,
            stackActions ? styles.compactMainStacked : styles.compactMainInline,
            pressHandler && pressed ? styles.pressed : null
          ]}
          testID={`${testID}-open`}
          onPress={pressHandler}
        >
          <View style={styles.leadingIndicator}>
            {state.status === "syncing" ? (
              <ActivityIndicator
                color={theme.colors.accent.s600}
                size="small"
                testID={`${testID}-spinner`}
              />
            ) : state.status === "arrived" ? (
              <Icon
                color={theme.colors.positive.s600}
                name="check"
                size={16}
                weight="semibold"
              />
            ) : (
              <Icon
                color={theme.colors.danger.s600}
                name="warning"
                size={16}
                weight="semibold"
              />
            )}
          </View>
          <AppText
            style={styles.headlineText}
            testID={`${testID}-status-text`}
            variant="footnote"
          >
            {headline}
          </AppText>
        </Pressable>

        {hasDismissAction && onDismiss ? (
          <View
            style={[
              styles.compactActions,
              stackActions
                ? isLargeText
                  ? styles.compactActionsStackedLargeText
                  : styles.compactActionsStacked
                : styles.compactActionsInline
            ]}
          >
            <Button
              label={t("games.action.dismiss")}
              size="compact"
              testID={`${testID}-dismiss`}
              variant="plain"
              onPress={onDismiss}
            />
          </View>
        ) : null}

        {hasErrorActions ? (
          <View
            style={[
              styles.compactActions,
              stackActions
                ? isLargeText
                  ? styles.compactActionsStackedLargeText
                  : styles.compactActionsStacked
                : styles.compactActionsInline
            ]}
          >
            {onRetry ? (
              <Button
                label={t("games.action.retry")}
                size="compact"
                testID={`${testID}-retry`}
                variant="plain"
                onPress={onRetry}
              />
            ) : null}
            {onDismiss ? (
              <Button
                label={t("games.action.dismiss")}
                size="compact"
                testID={`${testID}-dismiss`}
                variant="plain"
                onPress={onDismiss}
              />
            ) : null}
          </View>
        ) : null}
      </View>

      {state.status === "syncing" && progressWidthPercent !== null && fraction !== null ? (
        <View
          accessibilityRole="progressbar"
          accessibilityValue={{
            min: 0,
            max: 100,
            now: Math.round(fraction * 100)
          }}
          style={styles.compactProgressTrack}
          testID={`${testID}-progress`}
        >
          <View style={[styles.progressFill, { width: progressWidthPercent }]} />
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
  compactCardError: {
    borderColor: theme.colors.danger.s300
  },
  compactRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between"
  },
  compactRowStacked: {
    alignItems: "stretch",
    flexDirection: "column",
    gap: 0
  },
  compactMain: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    minWidth: 0
  },
  compactMainInline: {
    flex: 1
  },
  compactMainStacked: {
    width: "100%"
  },
  leadingIndicator: {
    alignItems: "center",
    height: 20,
    justifyContent: "center",
    width: 20
  },
  headlineText: {
    flex: 1,
    minWidth: 0
  },
  compactActions: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    flexWrap: "wrap",
    gap: 4
  },
  compactActionsInline: {
    marginRight: -8
  },
  compactActionsStacked: {
    justifyContent: "flex-end",
    marginBottom: -8,
    marginRight: -8,
    marginTop: -4
  },
  compactActionsStackedLargeText: {
    justifyContent: "flex-start",
    marginBottom: -6,
    marginLeft: -8,
    marginTop: 2
  },
  compactProgressTrack: {
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: theme.shape.capsule,
    height: 3,
    overflow: "hidden",
    width: "100%"
  },
  progressFill: {
    backgroundColor: theme.colors.accent.s600,
    borderRadius: theme.shape.capsule,
    height: "100%"
  },
  pressed: {
    opacity: 0.7
  }
}));
