import React from "react";
import { Pressable, ScrollView, View } from "react-native";
import type {
  DiagnosisHeadlineKind,
  InGameBlindspot,
  InGameWeaknessDiagnosis
} from "../../../../../packages/core/src/index.ts";
import { customThemeLabel } from "../practice/shared/themeCatalog.ts";
import { useTranslation, type TranslateFn } from "../../i18n/index.ts";
import { makeStyles, useTheme } from "../../theme/index.ts";
import { AppText, Badge, Button, Section } from "../ui/index.tsx";

export interface InGameDiagnosisCardProps {
  diagnosis: InGameWeaknessDiagnosis;
  onPracticeBlindspotTheme?: (theme: string, blindspot?: InGameBlindspot) => void;
}

function headlinePresentation(
  diagnosis: InGameWeaknessDiagnosis,
  locale: Parameters<typeof customThemeLabel>[1],
  t: TranslateFn
): { title: string; tone: "accent" | "warning" | "positive" | "neutral" } {
  const { headlineKind, headlineStats } = diagnosis;
  switch (headlineKind as DiagnosisHeadlineKind) {
    case "time_trouble": {
      const percent = Math.round((headlineStats.dominantClockShare ?? 0) * 100);
      return { title: t("games.insights.headline.timeTrouble", { percent }), tone: "warning" };
    }
    case "impulsive": {
      const percent = Math.round((headlineStats.dominantClockShare ?? 0) * 100);
      return { title: t("games.insights.headline.impulsive", { percent }), tone: "warning" };
    }
    case "tactical_blindspot": {
      const themeName = headlineStats.primaryBlindspotTheme
        ? customThemeLabel(headlineStats.primaryBlindspotTheme, locale)
        : t("games.insights.tacticsFallback");
      return { title: t("games.insights.headline.blindspot", { theme: themeName }), tone: "accent" };
    }
    case "escaped_blunders": {
      const percent = Math.round(headlineStats.escapedPercent ?? 0);
      return { title: t("games.insights.headline.escaped", { percent }), tone: "warning" };
    }
    case "balanced": {
      if (headlineStats.overallAccuracy !== undefined) {
        return {
          title: t("games.insights.headline.balancedWithAccuracy", {
            percent: Math.round(headlineStats.overallAccuracy)
          }),
          tone: "positive"
        };
      }
      return { title: t("games.insights.headline.balanced"), tone: "positive" };
    }
    case "insufficient_data":
    default:
      return { title: t("games.insights.headline.insufficient"), tone: "neutral" };
  }
}

export function InGameDiagnosisCard({
  diagnosis,
  onPracticeBlindspotTheme
}: InGameDiagnosisCardProps): React.JSX.Element | null {
  const styles = useStyles();
  const theme = useTheme();
  const { locale, t } = useTranslation();

  if (!diagnosis.sufficientData) {
    return null;
  }

  const headline = headlinePresentation(diagnosis, locale, t);
  const clock = diagnosis.clockTimingBreakdown;
  const showClock = clock.knownClockOwnMistakes > 0;
  const timeTroublePct = Math.round(clock.knownShares.time_trouble * 100);
  const impulsivePct = Math.round(clock.knownShares.impulsive * 100);
  const deliberatePct = Math.round(clock.knownShares.deliberate * 100);

  return (
    <Section surfaceStyle={styles.card} testID="games-diagnosis-card">
      <View style={styles.headerRow}>
        <AppText style={styles.heading} variant="headline">
          {t("games.insights.title")}
        </AppText>
        <View>
          <Badge
            label={headline.title}
            testID="games-diagnosis-headline"
            tone={headline.tone}
          />
        </View>
      </View>

      {showClock ? (
        <View style={styles.clockSection} testID="games-diagnosis-clock">
          <View style={styles.clockBar}>
            {timeTroublePct > 0 ? (
              <View
                style={[
                  styles.clockSegment,
                  { flex: timeTroublePct, backgroundColor: theme.colors.danger.s500 }
                ]}
              />
            ) : null}
            {impulsivePct > 0 ? (
              <View
                style={[
                  styles.clockSegment,
                  { flex: impulsivePct, backgroundColor: theme.colors.warning.s500 }
                ]}
              />
            ) : null}
            {deliberatePct > 0 ? (
              <View
                style={[
                  styles.clockSegment,
                  { flex: deliberatePct, backgroundColor: theme.colors.accent.fill }
                ]}
              />
            ) : null}
          </View>
          <AppText tone="secondary" variant="caption">
            {t("games.insights.clockSummary", {
              timeTrouble: timeTroublePct,
              impulsive: impulsivePct,
              deliberate: deliberatePct
            })}
          </AppText>
        </View>
      ) : null}

      {diagnosis.topBlindspots.length > 0 ? (
        <ScrollView
          contentContainerStyle={styles.blindspotsRow}
          horizontal
          showsHorizontalScrollIndicator={false}
          testID="games-diagnosis-blindspots"
        >
          {diagnosis.topBlindspots
            .slice(0, 6)
            .map((spot) => {
              const isSignificant = spot.statisticallySignificant;
              return (
                <Pressable
                  key={spot.theme}
                  accessibilityRole={onPracticeBlindspotTheme ? "button" : "text"}
                  disabled={!onPracticeBlindspotTheme}
                  style={({ pressed }) => [
                    styles.blindspotChip,
                    isSignificant ? styles.blindspotChipSignificant : styles.blindspotChipObserving,
                    pressed && onPracticeBlindspotTheme ? styles.blindspotChipPressed : null
                  ]}
                  testID={`games-diagnosis-blindspot-${spot.theme}`}
                  onPress={() => onPracticeBlindspotTheme?.(spot.theme, spot)}
                >
                  <AppText
                    style={
                      isSignificant
                        ? styles.blindspotChipText
                        : styles.blindspotChipObservingText
                    }
                    variant="caption"
                  >
                    {`${customThemeLabel(spot.theme, locale)} (${spot.totalCount})`}
                  </AppText>
                </Pressable>
              );
            })}
        </ScrollView>
      ) : null}

      {onPracticeBlindspotTheme && diagnosis.significantBlindspots.length > 0 ? (
        <View style={styles.ctaRow}>
          <Badge
            label={t("tacticalProfile.provenance.fromGames")}
            testID="games-diagnosis-provenance-badge"
            tone="accent"
          />
          <Button
            label={t("games.insights.practiceBlindspot")}
            size="compact"
            testID="games-diagnosis-practice-blindspot"
            variant="secondary"
            onPress={() => {
              const lead = diagnosis.significantBlindspots[0]!;
              onPracticeBlindspotTheme(lead.theme, lead);
            }}
          />
        </View>
      ) : null}
    </Section>
  );
}

const useStyles = makeStyles((theme) => ({
  card: {
    gap: 10
  },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-between"
  },
  heading: {
    color: theme.colors.text.primary
  },
  clockSection: {
    gap: 4
  },
  clockBar: {
    backgroundColor: theme.colors.surfaceStrong,
    borderRadius: theme.shape.capsule,
    flexDirection: "row",
    height: 6,
    overflow: "hidden"
  },
  clockSegment: {
    height: 6
  },
  blindspotsRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6
  },
  blindspotChip: {
    backgroundColor: theme.colors.surfaceSunken,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 5
  },
  blindspotChipSignificant: {
    borderColor: theme.colors.accent.s400
  },
  blindspotChipObserving: {
    borderColor: theme.colors.border.default
  },
  blindspotChipPressed: {
    opacity: 0.78
  },
  blindspotChipText: {
    color: theme.colors.text.primary,
    fontWeight: "600"
  },
  blindspotChipObservingText: {
    color: theme.colors.text.secondary,
    fontWeight: "500"
  },
  ctaRow: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-between"
  }
}));
