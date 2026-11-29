import React, { useMemo } from "react";
import { Pressable, View } from "react-native";
import type {
  OpeningTreeMoveEdge,
  RepertoireSubtreeSummary
} from "../../../../../packages/core/src/index.ts";
import type { StoredOpeningNodeEval } from "../../../../../packages/storage/src/opening-repertoire-store.ts";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles, useTheme } from "../../theme/index.ts";
import { formatEvalLabel } from "../gameReview/gameReviewHelpers.ts";
import { CollapsibleRegion } from "../practice/shared/CollapsibleRegion.tsx";
import { AppText, Badge, Icon, Section } from "../ui/index.tsx";
import { OpeningWinRateBar } from "./OpeningWinRateBar.tsx";

export interface OpeningSourceGameMeta {
  label: string;
  result?: string;
}

export interface OpeningNodeContinuationsSectionProps {
  showingSibling: boolean;
  isExploring: boolean;
  continuationsHeader: string;
  transposedGames: number;
  totalMovesCount: number;
  visibleContinuations: readonly OpeningTreeMoveEdge[];
  totalBranchVisits: number;
  showAllContinuations: boolean;
  onShowAllContinuations: () => void;
  evalByFen?: ReadonlyMap<string, StoredOpeningNodeEval>;
  subtreeSummary: Readonly<Record<string, RepertoireSubtreeSummary>>;
  onSelectMove: (uci: string) => void;
  sampleGameIds: readonly string[];
  sourceGamesOpen: boolean;
  onToggleSourceGames: () => void;
  resolveSourceGame?: (gameId: string) => OpeningSourceGameMeta | undefined;
  targetPly?: number;
  onOpenGameReview?: (gameId: string, ply?: number) => void;
}

export function OpeningNodeContinuationsSection({
  showingSibling,
  isExploring,
  continuationsHeader,
  transposedGames,
  totalMovesCount,
  visibleContinuations,
  totalBranchVisits,
  showAllContinuations,
  onShowAllContinuations,
  evalByFen,
  subtreeSummary,
  onSelectMove,
  sampleGameIds,
  sourceGamesOpen,
  onToggleSourceGames,
  resolveSourceGame,
  targetPly,
  onOpenGameReview
}: OpeningNodeContinuationsSectionProps): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { t } = useTranslation();

  const hasVisibleLeakDot = visibleContinuations.some(
    (edge) => (subtreeSummary[edge.toFenKey]?.activeLeaks ?? 0) > 0
  );
  const hasVisibleBlindSpotDot = visibleContinuations.some((edge) => {
    const summary = subtreeSummary[edge.toFenKey];
    return Boolean(summary && summary.activeLeaks === 0 && summary.blindSpots > 0);
  });

  // Defer SQLite `getImportedGame` lookups until the user actually opens the Recent Games
  // accordion — avoids reading 6 full PGN + analysis_json rows synchronously on node tap.
  const resolvedSourceGames = useMemo(() => {
    if (!sourceGamesOpen) {
      return [];
    }
    return sampleGameIds.map((gameId) => ({
      gameId,
      meta: resolveSourceGame?.(gameId)
    }));
  }, [resolveSourceGame, sampleGameIds, sourceGamesOpen]);

  return (
    <>
      {!showingSibling ? (
        totalMovesCount > 0 ? (
          <Section
            header={continuationsHeader}
            headerAccessory={
              transposedGames > 0 ? (
                <Badge
                  label={t("openings.badge.transposed", { count: transposedGames })}
                  testID="opening-transposition-badge"
                  tone="accent"
                />
              ) : undefined
            }
            rows
            testID="opening-continuations"
          >
            <View style={styles.contHeaderBand} testID="opening-continuations-column-header">
              <View style={styles.contColumnHeaderRow}>
                <AppText numberOfLines={1} style={styles.contColumnHeaderLeft} variant="caption">
                  {t("openings.column.move")}
                </AppText>
                <AppText numberOfLines={1} style={styles.contColumnHeaderRight} variant="caption">
                  {visibleContinuations.some((edge) => Boolean(evalByFen?.get(edge.toFenKey)?.lines[0]?.score))
                    ? t("openings.column.scoreEval")
                    : t("openings.column.score")}
                </AppText>
              </View>
              {hasVisibleLeakDot || hasVisibleBlindSpotDot ? (
                <View style={styles.dotLegendRow} testID="opening-continuations-dot-legend">
                  {hasVisibleLeakDot ? (
                    <View style={styles.dotLegendItem}>
                      <View
                        style={[styles.dotIndicator, { backgroundColor: theme.colors.danger.s500 }]}
                      />
                      <AppText style={styles.dotLegendLabel} variant="caption">
                        {t("openings.quadrant.activeLeak")}
                      </AppText>
                    </View>
                  ) : null}
                  {hasVisibleBlindSpotDot ? (
                    <View style={styles.dotLegendItem}>
                      <View
                        style={[styles.dotIndicator, { backgroundColor: theme.colors.warning.s500 }]}
                      />
                      <AppText style={styles.dotLegendLabel} variant="caption">
                        {t("openings.quadrant.blindSpot")}
                      </AppText>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
            {visibleContinuations.map((edge) => {
              const sharePct =
                totalBranchVisits > 0 ? Math.round((100 * edge.count) / totalBranchVisits) : 0;
              const childEval = evalByFen?.get(edge.toFenKey)?.lines[0]?.score;
              const childSubtree = subtreeSummary[edge.toFenKey];
              return (
                <Pressable
                  key={edge.uci}
                  accessibilityRole="button"
                  style={({ pressed }) => [styles.contRow, pressed ? styles.contRowPressed : null]}
                  testID={`opening-cont-${edge.uci}`}
                  onPress={() => onSelectMove(edge.uci)}
                >
                  <View style={styles.contLeftBlock}>
                    <View style={styles.contLeftTop}>
                      <AppText variant="headline">{edge.san}</AppText>
                      <AppText style={styles.contShare} variant="caption">
                        {`${sharePct}%`}
                      </AppText>
                      <AppText style={styles.contCount} variant="caption">
                        {t("openings.metric.games", { count: edge.count })}
                      </AppText>
                    </View>
                    <View style={styles.branchShareTrack}>
                      <View
                        style={[
                          styles.branchShareFill,
                          { width: `${Math.max(4, Math.min(100, sharePct))}%` }
                        ]}
                      />
                    </View>
                  </View>
                  <View style={styles.contRight}>
                    {childSubtree && childSubtree.activeLeaks > 0 ? (
                      <View
                        style={[styles.dotIndicator, { backgroundColor: theme.colors.danger.s500 }]}
                        testID={`opening-cont-leak-dot-${edge.uci}`}
                      />
                    ) : childSubtree && childSubtree.blindSpots > 0 ? (
                      <View
                        style={[styles.dotIndicator, { backgroundColor: theme.colors.warning.s500 }]}
                        testID={`opening-cont-blindspot-dot-${edge.uci}`}
                      />
                    ) : null}
                    <OpeningWinRateBar draws={edge.draws} losses={edge.losses} wins={edge.wins} />
                    <AppText style={styles.contScore} variant="caption">
                      {`${Math.round(edge.scorePct)}%`}
                    </AppText>
                    {childEval ? <Badge label={formatEvalLabel(childEval)} tone="neutral" /> : null}
                    <Icon color={theme.colors.text.tertiary} name="chevronRight" size={16} />
                  </View>
                </Pressable>
              );
            })}
            {!showAllContinuations && totalMovesCount > 8 ? (
              <Pressable
                accessibilityRole="button"
                style={styles.expandRow}
                testID="opening-continuations-show-all"
                onPress={onShowAllContinuations}
              >
                <AppText style={styles.expandText} variant="caption">
                  {t("openings.action.showAll", { count: totalMovesCount })}
                </AppText>
              </Pressable>
            ) : null}
          </Section>
        ) : (
          <Section testID="opening-continuations-empty">
            <AppText style={styles.emptyStudyHint} variant="caption">
              {t("openings.continuations.empty")}
            </AppText>
          </Section>
        )
      ) : null}

      {sampleGameIds.length > 0 && onOpenGameReview && !isExploring ? (
        <Section rows testID="opening-source-games">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: sourceGamesOpen }}
            style={styles.sourceHeader}
            testID="opening-source-games-toggle"
            onPress={onToggleSourceGames}
          >
            <AppText variant="headline">
              {t("openings.section.sourceGames", { count: sampleGameIds.length })}
            </AppText>
            <Icon
              color={theme.colors.text.tertiary}
              name={sourceGamesOpen ? "chevronUp" : "chevronDown"}
              size={16}
            />
          </Pressable>
          <CollapsibleRegion contentTestID="opening-source-games-content" expanded={sourceGamesOpen}>
            {resolvedSourceGames.map(({ gameId, meta }, idx) => (
              <Pressable
                key={gameId}
                accessibilityRole="button"
                style={({ pressed }) => [styles.contRow, pressed ? styles.contRowPressed : null]}
                testID={`opening-source-game-${idx}`}
                onPress={() => onOpenGameReview(gameId, targetPly)}
              >
                <AppText numberOfLines={1} style={styles.sourceId} variant="caption">
                  {meta?.label ?? gameId}
                </AppText>
                <View style={styles.contRight}>
                  {meta?.result ? <Badge label={meta.result} tone="neutral" /> : null}
                  <Icon color={theme.colors.text.tertiary} name="chevronRight" size={16} />
                </View>
              </Pressable>
            ))}
          </CollapsibleRegion>
        </Section>
      ) : null}
    </>
  );
}

const useStyles = makeStyles((theme) => ({
  contRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 52,
    gap: 10
  },
  contHeaderBand: {
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 5
  },
  contColumnHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10
  },
  contColumnHeaderLeft: {
    flex: 1,
    color: theme.colors.text.secondary,
    fontWeight: "600"
  },
  contColumnHeaderRight: {
    color: theme.colors.text.secondary,
    fontWeight: "600",
    paddingRight: 24
  },
  contRowPressed: {
    backgroundColor: theme.colors.surfaceSunken
  },
  contLeftBlock: {
    flex: 1,
    gap: 4
  },
  contLeftTop: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  contShare: {
    color: theme.colors.text.secondary
  },
  contCount: {
    color: theme.colors.text.tertiary
  },
  branchShareTrack: {
    height: 3,
    borderRadius: theme.shape.capsule,
    backgroundColor: theme.colors.surfaceSunken,
    overflow: "hidden",
    maxWidth: 120
  },
  branchShareFill: {
    height: "100%",
    backgroundColor: theme.colors.accent.s400
  },
  contRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  dotIndicator: {
    width: 7,
    height: 7,
    borderRadius: 4
  },
  dotLegendRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 12
  },
  dotLegendItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  dotLegendLabel: {
    color: theme.colors.text.tertiary
  },
  contScore: {
    minWidth: 34,
    textAlign: "right",
    color: theme.colors.text.secondary
  },
  expandRow: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    minHeight: 44
  },
  expandText: {
    color: theme.colors.accent.s600,
    fontWeight: "600"
  },
  emptyStudyHint: {
    color: theme.colors.text.secondary
  },
  sourceHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 14,
    minHeight: 48
  },
  sourceId: {
    flex: 1,
    color: theme.colors.text.secondary
  }
}));
