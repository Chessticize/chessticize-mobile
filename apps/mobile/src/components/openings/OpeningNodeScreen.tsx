import React, { useMemo, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Chessboard from "react-native-chessboard";
import {
  winPercent,
  type AnalysisScore,
  type OpeningRepertoireTree,
  type RepertoireColor,
  type RepertoireFinding
} from "../../../../../packages/core/src/index.ts";
import type { StoredOpeningNodeEval } from "../../../../../packages/storage/src/opening-repertoire-store.ts";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles, useBoardAppearance, useTheme } from "../../theme/index.ts";
import { buildPracticeAdaptiveLayout } from "../adaptivePracticeLayout.ts";
import { usePracticeViewport } from "../PracticeViewport.tsx";
import { EvalBar } from "../gameReview/EvalBar.tsx";
import { formatEvalLabel } from "../gameReview/gameReviewHelpers.ts";
import { ArrowHint, BoardCoordinateOverlay } from "../practice/session/boardOverlays.tsx";
import { CollapsibleRegion } from "../practice/shared/CollapsibleRegion.tsx";
import { chessboardColorsFor } from "../practice/shared/chessboardColors.ts";
import { chessPieceSpriteFor } from "../practice/shared/chessPieceSprite.ts";
import { AppText, Badge, Button, Icon, Section, SegmentedControl } from "../ui/index.tsx";
import { OpeningWinRateBar } from "./OpeningWinRateBar.tsx";

export type OpeningNodeBoardProps = {
  fen: string;
  boardSize: number;
  flipped?: boolean;
  gestureEnabled?: boolean;
  withLetters?: boolean;
  withNumbers?: boolean;
  colors?: Record<string, string | undefined>;
  spriteSource?: unknown;
};

export type OpeningNodeBoardComponent = React.ComponentType<OpeningNodeBoardProps>;

export interface OpeningNodeScreenProps {
  color: RepertoireColor;
  tree: OpeningRepertoireTree;
  initialFenKey: string;
  finding?: RepertoireFinding;
  evalByFen?: ReadonlyMap<string, StoredOpeningNodeEval>;
  inReview?: boolean;
  BoardComponent?: OpeningNodeBoardComponent;
  onLaunchArrowDuel?: (finding: RepertoireFinding) => void;
  onToggleReview?: (finding: RepertoireFinding) => void;
  onSparWithMaia?: (params: {
    initialFen: string;
    userColor: RepertoireColor;
    openingLabel?: string;
  }) => void;
  onOpenGameReview?: (gameId: string) => void;
  onBack: () => void;
}

function uciEndpoints(uci?: string): { from: string; to: string } | null {
  if (!uci || uci.length < 4) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4) };
}

export function OpeningNodeScreen({
  color,
  tree,
  initialFenKey,
  finding,
  evalByFen,
  inReview = false,
  BoardComponent = Chessboard as unknown as OpeningNodeBoardComponent,
  onLaunchArrowDuel,
  onToggleReview,
  onSparWithMaia,
  onOpenGameReview,
  onBack
}: OpeningNodeScreenProps): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const viewport = usePracticeViewport();
  const { pieceSet } = useBoardAppearance();
  const boardColors = useMemo(() => chessboardColorsFor(theme), [theme]);
  const pieceSprite = useMemo(() => chessPieceSpriteFor(pieceSet), [pieceSet]);

  const [fenStack, setFenStack] = useState<string[]>([initialFenKey]);
  const [flipped, setFlipped] = useState<boolean>(color === "b");
  const [siblingMode, setSiblingMode] = useState<"current" | "sibling">("current");
  const [sourceGamesOpen, setSourceGamesOpen] = useState(false);

  const currentFenKey = fenStack[fenStack.length - 1] ?? initialFenKey;
  const isAtRootFinding = currentFenKey === initialFenKey;
  const activeFinding = isAtRootFinding ? finding : undefined;
  const hasSibling = Boolean(activeFinding?.negativeTransferSibling);
  const showingSibling = hasSibling && siblingMode === "sibling";

  const node = tree.nodes[currentFenKey];
  const displayFen = showingSibling
    ? activeFinding!.negativeTransferSibling!.fullFen
    : (node?.fullFen ?? activeFinding?.fullFen ?? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  const displayFenKey = showingSibling
    ? activeFinding!.negativeTransferSibling!.fenKey
    : currentFenKey;
  const displayLine = showingSibling
    ? activeFinding!.negativeTransferSibling!.canonicalLine
    : (node?.canonicalLine ?? activeFinding?.canonicalLine ?? "");
  const headerTitle =
    activeFinding?.openingName?.split(":")[0]?.trim() ||
    node?.topOpeningName?.split(":")[0]?.trim() ||
    displayLine;

  const cachedEval = evalByFen?.get(displayFenKey);
  const topScore: AnalysisScore | undefined = cachedEval?.lines[0]?.score;
  const whiteWinPct = topScore ? winPercent(topScore, "white") : 50;

  const layout = useMemo(
    () =>
      buildPracticeAdaptiveLayout({
        fontScale: viewport.fontScale ?? 1,
        height: viewport.height,
        width: viewport.width,
        insets: { top: insets.top, right: insets.right, bottom: insets.bottom, left: insets.left }
      }),
    [insets.bottom, insets.left, insets.right, insets.top, viewport.fontScale, viewport.height, viewport.width]
  );

  const useHorizontalEvalBar = layout.isLargeText || viewport.width < 360;
  const evalBarGutter = topScore && !useHorizontalEvalBar ? 34 : 0;
  const boardSize = layout.usesSessionRail
    ? Math.max(240, Math.min(540, Math.floor(viewport.width * 0.48) - evalBarGutter, viewport.height - insets.top - insets.bottom - 96))
    : Math.max(240, Math.min(520, Math.floor(viewport.width - 32 - evalBarGutter)));
  const squareSize = boardSize / 8;

  // Contrastive board arrows: habitual mistake (red) vs recommended move (green),
  // or shared move in green when viewing the winning sibling position.
  const habitualArrow = !showingSibling && activeFinding?.quadrant !== "core_strength"
    ? uciEndpoints(activeFinding?.playedUci)
    : null;
  const recommendedArrow = showingSibling
    ? uciEndpoints(activeFinding?.negativeTransferSibling?.sharedMoveUci)
    : uciEndpoints(activeFinding?.bestUci ?? cachedEval?.lines[0]?.move);

  const canArrowDuel = Boolean(
    activeFinding &&
      activeFinding.playedUci &&
      activeFinding.bestUci &&
      activeFinding.playedUci !== activeFinding.bestUci &&
      onLaunchArrowDuel
  );
  const canToggleReview = Boolean(activeFinding && onToggleReview);
  const canSparMaia = Boolean(onSparWithMaia);

  const sampleGameIds = useMemo(() => {
    if (activeFinding?.sampleGameIds?.length) {
      return activeFinding.sampleGameIds;
    }
    const ids = new Set<string>();
    for (const edge of node?.moves ?? []) {
      for (const id of edge.sampleGameIds) {
        ids.add(id);
        if (ids.size >= 6) break;
      }
      if (ids.size >= 6) break;
    }
    return [...ids];
  }, [activeFinding, node]);

  const handleBack = () => {
    if (fenStack.length > 1) {
      setFenStack((prev) => prev.slice(0, -1));
      setSiblingMode("current");
      return;
    }
    onBack();
  };

  const boardStage = (
    <View style={styles.boardStage}>
      {topScore && useHorizontalEvalBar ? (
        <EvalBar
          flipped={flipped}
          length={boardSize}
          orientation="horizontal"
          score={topScore}
          testID="opening-node-eval-bar"
          whiteWinPercent={whiteWinPct}
        />
      ) : null}

      <View style={styles.boardRow}>
        {topScore && !useHorizontalEvalBar ? (
          <EvalBar
            flipped={flipped}
            length={boardSize}
            orientation="vertical"
            score={topScore}
            testID="opening-node-eval-bar"
            whiteWinPercent={whiteWinPct}
          />
        ) : null}

        <View
          style={[styles.boardFrame, { width: boardSize, height: boardSize }]}
          testID="opening-node-board-frame"
        >
          <BoardComponent
            boardSize={boardSize}
            colors={boardColors as Record<string, string | undefined>}
            fen={displayFen}
            flipped={flipped}
            gestureEnabled={false}
            spriteSource={pieceSprite}
            withLetters={false}
            withNumbers={false}
          />
          <BoardCoordinateOverlay boardSize={boardSize} flipped={flipped} />
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            {habitualArrow ? (
              <ArrowHint
                boardSize={boardSize}
                flipped={flipped}
                from={habitualArrow}
                move={activeFinding?.playedUci ?? ""}
                opacity={0.82}
                selected={false}
                squareSize={squareSize}
                stroke={
                  activeFinding?.quadrant === "working_trap"
                    ? theme.colors.warning.s500
                    : theme.colors.danger.s500
                }
              />
            ) : null}
            {recommendedArrow ? (
              <ArrowHint
                boardSize={boardSize}
                flipped={flipped}
                from={recommendedArrow}
                move={
                  showingSibling
                    ? (activeFinding?.negativeTransferSibling?.sharedMoveUci ?? "")
                    : (activeFinding?.bestUci ?? cachedEval?.lines[0]?.move ?? "")
                }
                opacity={0.9}
                selected={false}
                squareSize={squareSize}
                stroke={theme.colors.positive.s600}
              />
            ) : null}
          </View>
        </View>
      </View>
    </View>
  );

  const detailRail = (
    <View style={styles.detailColumn}>
      <View style={styles.lineSummaryRow}>
        <AppText numberOfLines={2} style={styles.lineText} variant="caption">
          {displayLine}
        </AppText>
        {activeFinding ? (
          <View style={styles.pillRow}>
            {activeFinding.playedSan ? (
              <Badge
                label={t("openings.metric.played", { move: activeFinding.playedSan })}
                tone={
                  activeFinding.quadrant === "active_leak"
                    ? "negative"
                    : activeFinding.quadrant === "working_trap"
                      ? "neutral"
                      : "positive"
                }
              />
            ) : null}
            {activeFinding.bestSan ? (
              <Badge
                label={t("openings.metric.best", { move: activeFinding.bestSan })}
                tone="positive"
              />
            ) : null}
            <Badge
              label={`${Math.round(
                showingSibling
                  ? (activeFinding.negativeTransferSibling?.siblingScorePct ?? 50)
                  : activeFinding.actualScorePct
              )}%`}
              tone="neutral"
            />
          </View>
        ) : null}
      </View>

      {hasSibling ? (
        <SegmentedControl
          accessibilityLabel={t("openings.sibling.compare")}
          onChange={setSiblingMode}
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
        <View style={styles.actionBar} testID="opening-reinforcement-bar">
          {canArrowDuel ? (
            <Button
              icon="arrowDuel"
              label={t("openings.action.arrowDuel")}
              size="compact"
              stretch
              testID="opening-action-arrow-duel"
              variant="primary"
              onPress={() => onLaunchArrowDuel!(activeFinding!)}
            />
          ) : null}
          {canToggleReview ? (
            <Button
              icon="review"
              label={inReview ? t("openings.action.inReview") : t("openings.action.addToReview")}
              size="compact"
              stretch
              testID="opening-action-review"
              variant={inReview ? "plain" : "secondary"}
              onPress={() => onToggleReview!(activeFinding!)}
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
              onPress={() =>
                onSparWithMaia!({
                  initialFen: displayFen,
                  userColor: color,
                  openingLabel: headerTitle
                })
              }
            />
          ) : null}
        </View>
      ) : null}

      {node && node.moves.length > 0 && !showingSibling ? (
        <Section header={t("openings.section.continuations")} rows testID="opening-continuations">
          {node.moves.slice(0, 6).map((edge) => {
            const childEval = evalByFen?.get(edge.toFenKey)?.lines[0]?.score;
            return (
              <Pressable
                key={edge.uci}
                accessibilityRole="button"
                style={({ pressed }) => [styles.contRow, pressed ? styles.contRowPressed : null]}
                testID={`opening-cont-${edge.uci}`}
                onPress={() => {
                  setFenStack((prev) => [...prev, edge.toFenKey]);
                  setSiblingMode("current");
                }}
              >
                <View style={styles.contLeft}>
                  <AppText variant="headline">{edge.san}</AppText>
                  <AppText style={styles.contCount} variant="caption">
                    {t("openings.metric.games", { count: edge.count })}
                  </AppText>
                </View>
                <View style={styles.contRight}>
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
        </Section>
      ) : null}

      {sampleGameIds.length > 0 && onOpenGameReview ? (
        <Section rows testID="opening-source-games">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: sourceGamesOpen }}
            style={styles.sourceHeader}
            testID="opening-source-games-toggle"
            onPress={() => setSourceGamesOpen((prev) => !prev)}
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
            {sampleGameIds.map((gameId, idx) => (
              <Pressable
                key={gameId}
                accessibilityRole="button"
                style={({ pressed }) => [styles.contRow, pressed ? styles.contRowPressed : null]}
                testID={`opening-source-game-${idx}`}
                onPress={() => onOpenGameReview(gameId)}
              >
                <AppText numberOfLines={1} style={styles.sourceId} variant="caption">
                  {gameId}
                </AppText>
                <Icon color={theme.colors.text.tertiary} name="chevronRight" size={16} />
              </Pressable>
            ))}
          </CollapsibleRegion>
        </Section>
      ) : null}
    </View>
  );

  return (
    <View
      style={[
        styles.screen,
        { paddingTop: Math.max(insets.top, 12), paddingBottom: Math.max(insets.bottom, 12) }
      ]}
      testID="opening-node-screen"
    >
      <View style={styles.header}>
        <Button
          icon="chevronLeft"
          label={t("openings.back")}
          size="compact"
          testID="opening-node-back"
          variant="plain"
          onPress={handleBack}
        />
        <AppText numberOfLines={1} style={styles.headerTitle} variant="headline">
          {headerTitle}
        </AppText>
        <Pressable
          accessibilityLabel={t("gameReview.header.flipBoard")}
          accessibilityRole="button"
          style={styles.flipBtn}
          testID="opening-node-flip"
          onPress={() => setFlipped((prev) => !prev)}
        >
          <Icon color={theme.colors.text.primary} name="flip" size={20} />
        </Pressable>
      </View>

      {layout.usesSessionRail ? (
        <View style={styles.landscapeBody}>
          <View style={styles.landscapeBoardPane}>{boardStage}</View>
          <ScrollView
            contentContainerStyle={styles.landscapeRailContent}
            style={styles.landscapeRail}
          >
            {detailRail}
          </ScrollView>
        </View>
      ) : (
        <ScrollView contentContainerStyle={styles.portraitContent}>
          {boardStage}
          {detailRail}
        </ScrollView>
      )}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.surface
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingBottom: 8,
    gap: 8
  },
  headerTitle: {
    flex: 1,
    textAlign: "center",
    color: theme.colors.text.primary
  },
  flipBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center"
  },
  portraitContent: {
    paddingHorizontal: 16,
    paddingBottom: 32,
    gap: 16,
    alignItems: "center"
  },
  landscapeBody: {
    flex: 1,
    flexDirection: "row",
    paddingHorizontal: 16,
    gap: 20
  },
  landscapeBoardPane: {
    justifyContent: "center",
    alignItems: "center"
  },
  landscapeRail: {
    flex: 1
  },
  landscapeRailContent: {
    paddingBottom: 32
  },
  boardStage: {
    alignItems: "center",
    gap: 8
  },
  boardRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  boardFrame: {
    position: "relative",
    overflow: "hidden",
    borderRadius: 6
  },
  detailColumn: {
    width: "100%",
    maxWidth: 760,
    gap: 14
  },
  lineSummaryRow: {
    gap: 8
  },
  lineText: {
    color: theme.colors.text.secondary
  },
  pillRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6
  },
  actionBar: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  contRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 48,
    gap: 10
  },
  contRowPressed: {
    backgroundColor: theme.colors.surfaceSunken
  },
  contLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  contCount: {
    color: theme.colors.text.tertiary
  },
  contRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  contScore: {
    minWidth: 34,
    textAlign: "right",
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
