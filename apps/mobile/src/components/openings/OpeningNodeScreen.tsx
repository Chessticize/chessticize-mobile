import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Chess } from "chess.js";
import Chessboard, { type MoveResult } from "react-native-chessboard";
import {
  buildRepertoireBreadcrumbs,
  computeSubtreeFindingSummary,
  normalizeRepertoireFenKey,
  winPercent,
  type AnalysisScore,
  type ColorRepertoireAnalysis,
  type EngineAnalysisLine,
  type GameReviewEngine,
  type OpeningRepertoireTree,
  type RepertoireBreadcrumbStep,
  type RepertoireColor,
  type RepertoireFinding,
  type RepertoireQuadrant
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
  onMove?: (result: MoveResult) => void;
  withLetters?: boolean;
  withNumbers?: boolean;
  colors?: Record<string, string | undefined>;
  spriteSource?: unknown;
};

export type OpeningNodeBoardComponent = React.ComponentType<OpeningNodeBoardProps>;

export interface OpeningSourceGameMeta {
  label: string;
  result?: string;
}

export interface OpeningNodeScreenProps {
  color: RepertoireColor;
  tree: OpeningRepertoireTree;
  analysis?: ColorRepertoireAnalysis;
  initialFenKey: string;
  finding?: RepertoireFinding;
  evalByFen?: ReadonlyMap<string, StoredOpeningNodeEval>;
  engine?: GameReviewEngine | null;
  initialEngineEnabled?: boolean;
  inReview?: boolean;
  /** Dynamic review-state check for whichever node the user browses to. */
  isFindingInReview?: (finding: RepertoireFinding) => boolean;
  /** Resolve a gameId into human-readable opponent/date/result metadata. */
  resolveSourceGame?: (gameId: string) => OpeningSourceGameMeta | undefined;
  /** Called whenever the user navigates to a different repertoire FEN so parent can persist state. */
  onNodeChange?: (fenKey: string, finding?: RepertoireFinding) => void;
  BoardComponent?: OpeningNodeBoardComponent;
  onLaunchArrowDuel?: (finding: RepertoireFinding) => void;
  onToggleReview?: (finding: RepertoireFinding) => void;
  onSparWithMaia?: (params: {
    initialFen: string;
    userColor: RepertoireColor;
    openingLabel?: string;
    targetPlies?: number;
  }) => void;
  onOpenGameReview?: (gameId: string, ply?: number) => void;
  onBack: () => void;
}

interface ExploreMoveStep {
  fenKey: string;
  fullFen: string;
  ply: number;
  label: string;
  moveSan: string;
  moveUci: string;
}

function uciEndpoints(uci?: string): { from: string; to: string } | null {
  if (!uci || uci.length < 4) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4) };
}

function formatEnginePvSan(fullFen: string, pv: readonly string[] | undefined, fallbackMove: string): string {
  const moves = pv && pv.length > 0 ? pv.slice(0, 6) : [fallbackMove];
  try {
    const chess = new Chess(fullFen);
    const out: string[] = [];
    for (const uci of moves) {
      if (uci.length < 4) break;
      const mv = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        ...(uci[4] ? { promotion: uci[4] } : {})
      });
      if (!mv) break;
      out.push(mv.san);
    }
    return out.join(" ") || fallbackMove;
  } catch {
    return moves.join(" ");
  }
}

function formatDiffPieceToken(token: string): string {
  // Converts "bPc6" -> "c6", "bNf6" -> "Nf6", "wBf4" -> "Bf4"
  if (token.length < 4) return token;
  const piece = token[1];
  const square = token.slice(2);
  return piece === "P" ? square : `${piece}${square}`;
}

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

export function OpeningNodeScreen({
  color,
  tree,
  analysis,
  initialFenKey,
  finding,
  evalByFen,
  engine = null,
  initialEngineEnabled = false,
  inReview = false,
  isFindingInReview,
  resolveSourceGame,
  onNodeChange,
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

  const [breadcrumbs, setBreadcrumbs] = useState<RepertoireBreadcrumbStep[]>(() =>
    buildRepertoireBreadcrumbs(tree, initialFenKey, finding?.canonicalLine)
  );
  const [exploreSteps, setExploreSteps] = useState<ExploreMoveStep[]>([]);
  const [flipped, setFlipped] = useState<boolean>(color === "b");
  const [siblingMode, setSiblingMode] = useState<"current" | "sibling">("current");
  const [sourceGamesOpen, setSourceGamesOpen] = useState(false);
  const [showAllContinuations, setShowAllContinuations] = useState(false);
  const breadcrumbScrollRef = useRef<ScrollView>(null);
  const [engineEnabled, setEngineEnabled] = useState<boolean>(initialEngineEnabled);
  const [liveLines, setLiveLines] = useState<EngineAnalysisLine[]>([]);
  const [liveAnalyzing, setLiveAnalyzing] = useState(false);

  const subtreeSummary = useMemo(
    () => (analysis ? computeSubtreeFindingSummary(tree, analysis) : {}),
    [analysis, tree]
  );

  const currentTreeStep = breadcrumbs[breadcrumbs.length - 1] ?? breadcrumbs[0]!;
  const currentTreeFenKey = currentTreeStep.fenKey;
  const isExploring = exploreSteps.length > 0;
  const currentExploreStep = isExploring ? exploreSteps[exploreSteps.length - 1] : undefined;

  // Resolve finding dynamically for whichever repertoire node the user browses to!
  const resolvedNodeFinding: RepertoireFinding | undefined = isExploring
    ? undefined
    : currentTreeFenKey === initialFenKey && finding
      ? finding
      : subtreeSummary[currentTreeFenKey]?.directFinding;

  useEffect(() => {
    setShowAllContinuations(false);
    onNodeChange?.(currentTreeFenKey, resolvedNodeFinding);
  }, [currentTreeFenKey, onNodeChange, resolvedNodeFinding]);

  const hasSibling = !isExploring && Boolean(resolvedNodeFinding?.negativeTransferSibling);
  const showingSibling = hasSibling && siblingMode === "sibling";

  const node = isExploring ? undefined : tree.nodes[currentTreeFenKey];
  const displayFen = showingSibling
    ? resolvedNodeFinding!.negativeTransferSibling!.fullFen
    : (currentExploreStep?.fullFen ??
        node?.fullFen ??
        resolvedNodeFinding?.fullFen ??
        currentTreeStep.fullFen);
  const displayFenKey = showingSibling
    ? resolvedNodeFinding!.negativeTransferSibling!.fenKey
    : (currentExploreStep?.fenKey ?? currentTreeFenKey);
  const displayLine = showingSibling
    ? resolvedNodeFinding!.negativeTransferSibling!.canonicalLine
    : isExploring
      ? [...breadcrumbs.slice(1).map((b) => b.label), ...exploreSteps.map((e) => e.label)].join(" ")
      : (node?.canonicalLine ?? resolvedNodeFinding?.canonicalLine ?? t("openings.breadcrumb.start"));
  const headerTitle =
    resolvedNodeFinding?.openingName?.split(":")[0]?.trim() ||
    node?.topOpeningName?.split(":")[0]?.trim() ||
    (currentTreeFenKey === tree.startFenKey ? t("openings.section.repertoire") : displayLine);

  // Live Stockfish MultiPV study effect (runs only when user toggles Engine on)
  const analyzeReqRef = useRef(0);
  useEffect(() => {
    if (!engineEnabled || !engine) {
      setLiveLines([]);
      setLiveAnalyzing(false);
      return;
    }
    const reqId = analyzeReqRef.current + 1;
    analyzeReqRef.current = reqId;
    const controller = new AbortController();
    setLiveAnalyzing(true);
    setLiveLines([]);

    void engine
      .analyze({
        fen: displayFen,
        depth: 15,
        multiPv: 3,
        priority: "interactive",
        signal: controller.signal
      })
      .then((lines) => {
        if (controller.signal.aborted || analyzeReqRef.current !== reqId) return;
        setLiveLines(lines.slice(0, 3));
        setLiveAnalyzing(false);
      })
      .catch(() => {
        if (controller.signal.aborted || analyzeReqRef.current !== reqId) return;
        setLiveAnalyzing(false);
      });

    return () => {
      controller.abort();
    };
  }, [displayFen, engine, engineEnabled]);

  const cachedEval = evalByFen?.get(displayFenKey);
  const liveTopLine = engineEnabled ? liveLines[0] : undefined;
  const topScore: AnalysisScore | undefined = liveTopLine?.score ?? cachedEval?.lines[0]?.score;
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

  // Reserve a stable EvalBar gutter whenever evals or live engine can appear so board size never jumps!
  const useHorizontalEvalBar = layout.isLargeText || viewport.width < 360;
  const hasAnyEvalSurface = Boolean(topScore || engine || (evalByFen && evalByFen.size > 0));
  const evalBarGutter = hasAnyEvalSurface && !useHorizontalEvalBar ? 34 : 0;
  const boardSize = layout.usesSessionRail
    ? Math.max(
        240,
        Math.min(
          540,
          Math.floor(viewport.width * 0.48) - evalBarGutter,
          viewport.height - insets.top - insets.bottom - 96
        )
      )
    : Math.max(240, Math.min(520, Math.floor(viewport.width - 32 - evalBarGutter)));
  const squareSize = boardSize / 8;

  // Contrastive board arrows: habitual mistake (red) vs recommended move (green),
  // or engine-verified sibling shared move in Sibling Comparison mode.
  const habitualArrow =
    !showingSibling &&
    !isExploring &&
    resolvedNodeFinding &&
    (resolvedNodeFinding.quadrant === "active_leak" || resolvedNodeFinding.quadrant === "working_trap")
      ? uciEndpoints(resolvedNodeFinding.playedUci)
      : null;
  const recommendedArrow = showingSibling
    ? resolvedNodeFinding?.negativeTransferSibling?.engineVerified
      ? uciEndpoints(resolvedNodeFinding.negativeTransferSibling.sharedMoveUci)
      : null
    : uciEndpoints(
        liveTopLine?.move ?? resolvedNodeFinding?.bestUci ?? cachedEval?.lines[0]?.move
      );

  // Gate Arrow Duel strictly to Active Leaks (never Working Traps, Strengths, or Resolved Habits)
  const canArrowDuel = Boolean(
    resolvedNodeFinding &&
      resolvedNodeFinding.quadrant === "active_leak" &&
      resolvedNodeFinding.playedUci &&
      resolvedNodeFinding.bestUci &&
      resolvedNodeFinding.playedUci !== resolvedNodeFinding.bestUci &&
      onLaunchArrowDuel
  );
  // Gate Add to Review strictly to actionable findings with a known best move
  const canToggleReview = Boolean(
    resolvedNodeFinding &&
      resolvedNodeFinding.bestUci &&
      (resolvedNodeFinding.quadrant === "active_leak" ||
        resolvedNodeFinding.quadrant === "practical_blind_spot") &&
      onToggleReview
  );
  const currentInReview = resolvedNodeFinding
    ? isFindingInReview
      ? isFindingInReview(resolvedNodeFinding)
      : inReview
    : false;
  const canSparMaia = Boolean(onSparWithMaia);
  const sparTargetPlies = useMemo(() => {
    const matchedAction = analysis?.reinforcementActions.find(
      (action) =>
        action.kind === "maia_sparring" &&
        (action.fenKey === displayFenKey ||
          (resolvedNodeFinding !== undefined && action.sourceFindingId === resolvedNodeFinding.id))
    );
    return matchedAction?.targetPlies ?? 20;
  }, [analysis, displayFenKey, resolvedNodeFinding]);
  const handleSparWithMaiaPress = useCallback(() => {
    onSparWithMaia?.({
      initialFen: displayFen,
      userColor: color,
      openingLabel: headerTitle,
      targetPlies: sparTargetPlies
    });
  }, [color, displayFen, headerTitle, onSparWithMaia, sparTargetPlies]);

  const sampleGameIds = useMemo(() => {
    if (resolvedNodeFinding?.sampleGameIds?.length) {
      return resolvedNodeFinding.sampleGameIds;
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
  }, [node, resolvedNodeFinding]);

  // Play any UCI move interactively on the board (either stepping inside the repertoire tree or into What-If study)
  const playMoveOnBoard = useCallback(
    (uci: string) => {
      if (showingSibling || uci.length < 4) return;
      try {
        const chess = new Chess(displayFen);
        const mv = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          ...(uci[4] ? { promotion: uci[4] } : { promotion: "q" })
        });
        if (!mv) return;
        const nextFullFen = chess.fen();
        const nextFenKey = normalizeRepertoireFenKey(nextFullFen);
        const normalizedUci = `${mv.from}${mv.to}${mv.promotion ?? ""}`;

        if (!isExploring && node) {
          const matchingEdge = node.moves.find((e) => e.uci === normalizedUci);
          if (matchingEdge) {
            const nextPly = breadcrumbs.length;
            const moveNum = Math.floor((nextPly - 1) / 2) + 1;
            const label = (nextPly - 1) % 2 === 0 ? `${moveNum}. ${matchingEdge.san}` : matchingEdge.san;
            setBreadcrumbs((prev) => [
              ...prev,
              {
                fenKey: matchingEdge.toFenKey,
                fullFen: matchingEdge.toFullFen,
                ply: nextPly,
                label,
                moveSan: matchingEdge.san,
                moveUci: matchingEdge.uci
              }
            ]);
            setSiblingMode("current");
            return;
          }
        }

        const totalPriorMoves = breadcrumbs.length - 1 + exploreSteps.length;
        const moveNum = Math.floor(totalPriorMoves / 2) + 1;
        const label = totalPriorMoves % 2 === 0 ? `${moveNum}. ${mv.san}` : mv.san;
        setExploreSteps((prev) => [
          ...prev,
          {
            fenKey: nextFenKey,
            fullFen: nextFullFen,
            ply: totalPriorMoves + 1,
            label,
            moveSan: mv.san,
            moveUci: normalizedUci
          }
        ]);
      } catch {
        // Ignore illegal board drags
      }
    },
    [breadcrumbs.length, displayFen, exploreSteps.length, isExploring, node, showingSibling]
  );

  const handleBoardMove = useCallback(
    (result: MoveResult) => {
      if (showingSibling) return;
      const from = result.move?.from;
      const to = result.move?.to;
      const promo = result.move?.promotion;
      if (!from || !to) return;
      playMoveOnBoard(`${from}${to}${promo ?? ""}`);
    },
    [playMoveOnBoard, showingSibling]
  );

  const canStepBack = exploreSteps.length > 0 || breadcrumbs.length > 1;
  const handleStepBack = useCallback(() => {
    if (exploreSteps.length > 0) {
      setExploreSteps((prev) => prev.slice(0, -1));
      return;
    }
    if (breadcrumbs.length > 1) {
      setBreadcrumbs((prev) => prev.slice(0, -1));
      setSiblingMode("current");
    }
  }, [breadcrumbs.length, exploreSteps.length]);

  const incomingEdgeCount = useMemo(() => {
    if (isExploring || breadcrumbs.length < 2) {
      return undefined;
    }
    const parentStep = breadcrumbs[breadcrumbs.length - 2];
    if (!parentStep || !currentTreeStep.moveUci) {
      return undefined;
    }
    const parentNode = tree.nodes[parentStep.fenKey];
    return parentNode?.moves.find((edge) => edge.uci === currentTreeStep.moveUci)?.count;
  }, [breadcrumbs, currentTreeStep.moveUci, isExploring, tree.nodes]);

  const transposedGames =
    node && incomingEdgeCount !== undefined && node.visits > incomingEdgeCount
      ? node.visits - incomingEdgeCount
      : 0;

  const totalBranchVisits = useMemo(
    () => (node ? node.moves.reduce((sum, edge) => sum + edge.count, 0) : 0),
    [node]
  );

  const continuationsHeader = node
    ? `${node.isUserTurn ? t("openings.continuations.yourMoves") : t("openings.continuations.opponentReplies")} · ${t("openings.metric.games", { count: node.visits })}`
    : t("openings.section.continuations");

  const visibleContinuations = node
    ? showAllContinuations
      ? node.moves
      : node.moves.slice(0, 8)
    : [];
  const hasVisibleLeakDot = visibleContinuations.some(
    (edge) => (subtreeSummary[edge.toFenKey]?.activeLeaks ?? 0) > 0
  );
  const hasVisibleBlindSpotDot = visibleContinuations.some((edge) => {
    const summary = subtreeSummary[edge.toFenKey];
    return Boolean(summary && summary.activeLeaks === 0 && summary.blindSpots > 0);
  });

  const boardStage = (
    <View style={styles.boardStage}>
      {topScore && useHorizontalEvalBar ? (
        <View style={{ width: boardSize }}>
          <EvalBar
            flipped={flipped}
            length={boardSize}
            orientation="horizontal"
            score={topScore}
            testID="opening-node-eval-bar"
            whiteWinPercent={whiteWinPct}
          />
        </View>
      ) : null}

      <View style={styles.boardRow}>
        {!useHorizontalEvalBar && hasAnyEvalSurface ? (
          topScore ? (
            <EvalBar
              flipped={flipped}
              length={boardSize}
              orientation="vertical"
              score={topScore}
              testID="opening-node-eval-bar"
              whiteWinPercent={whiteWinPct}
            />
          ) : (
            <View style={{ width: 26, height: boardSize }} />
          )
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
            gestureEnabled={!showingSibling}
            onMove={handleBoardMove}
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
                move={resolvedNodeFinding?.playedUci ?? ""}
                opacity={0.82}
                selected={false}
                squareSize={squareSize}
                stroke={
                  resolvedNodeFinding?.quadrant === "working_trap"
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
                    ? (resolvedNodeFinding?.negativeTransferSibling?.sharedMoveUci ?? "")
                    : (liveTopLine?.move ?? resolvedNodeFinding?.bestUci ?? cachedEval?.lines[0]?.move ?? "")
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

  const quadrantBadge = resolvedNodeFinding
    ? (() => {
        const info = quadrantBadgeInfo(resolvedNodeFinding.quadrant);
        return { label: t(info.key), tone: info.tone };
      })()
    : null;

  const siblingDiffChips = useMemo(() => {
    const diff = resolvedNodeFinding?.negativeTransferSibling?.boardDiff;
    if (!showingSibling || !diff) return [];
    return [
      ...diff.addedPieces.slice(0, 3).map((tok) => `+ ${formatDiffPieceToken(tok)}`),
      ...diff.removedPieces.slice(0, 3).map((tok) => `- ${formatDiffPieceToken(tok)}`)
    ];
  }, [resolvedNodeFinding, showingSibling]);

  const detailRail = (
    <View style={styles.detailColumn}>
      {/* Interactive Move Breadcrumb Bar with pinned 1-tap Step Back button */}
      <View style={styles.breadcrumbBar}>
        <Pressable
          accessibilityLabel={t("openings.action.stepBack")}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canStepBack }}
          disabled={!canStepBack}
          hitSlop={4}
          style={({ pressed }) => [
            styles.stepBackBtn,
            !canStepBack ? styles.stepBackBtnDisabled : null,
            pressed && canStepBack ? styles.stepBackBtnPressed : null
          ]}
          testID="opening-step-back"
          onPress={handleStepBack}
        >
          <Icon
            color={canStepBack ? theme.colors.text.primary : theme.colors.text.tertiary}
            name="restore"
            size={18}
          />
        </Pressable>
        <ScrollView
          ref={breadcrumbScrollRef}
          contentContainerStyle={styles.breadcrumbRow}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.breadcrumbScroll}
          testID="opening-breadcrumb"
          onContentSizeChange={() => {
            breadcrumbScrollRef.current?.scrollToEnd({ animated: false });
          }}
        >
          {breadcrumbs.map((step, index) => {
            const isActive = !isExploring && index === breadcrumbs.length - 1;
            return (
              <Pressable
                key={`${step.fenKey}-${index}`}
                accessibilityRole="button"
                style={[styles.crumbPill, isActive ? styles.crumbPillActive : null]}
                testID={`opening-crumb-${index}`}
                onPress={() => {
                  setBreadcrumbs((prev) => prev.slice(0, index + 1));
                  setExploreSteps([]);
                  setSiblingMode("current");
                }}
              >
                <AppText
                  style={isActive ? styles.crumbTextActive : styles.crumbText}
                  variant="caption"
                >
                  {index === 0 ? t("openings.breadcrumb.start") : step.label}
                </AppText>
              </Pressable>
            );
          })}
          {exploreSteps.map((step, index) => {
            const isActive = index === exploreSteps.length - 1;
            return (
              <Pressable
                key={`exp-${step.fenKey}-${index}`}
                accessibilityRole="button"
                style={[styles.crumbPill, styles.crumbPillExplore, isActive ? styles.crumbPillActive : null]}
                testID={`opening-explore-crumb-${index}`}
                onPress={() => setExploreSteps((prev) => prev.slice(0, index + 1))}
              >
                <AppText
                  style={isActive ? styles.crumbTextActive : styles.crumbText}
                  variant="caption"
                >
                  {step.label}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {isExploring ? (
        <View style={styles.exploreStrip} testID="opening-explore-strip">
          <Badge label={t("openings.study.exploring")} tone="accent" />
          <Button
            label={t("openings.study.backToLine")}
            size="compact"
            testID="opening-reset-explore"
            variant="plain"
            onPress={() => setExploreSteps([])}
          />
        </View>
      ) : null}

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
        layout.isLargeText ? (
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
                onPress={handleSparWithMaiaPress}
              />
            ) : null}
          </View>
        ) : !layout.usesSessionRail && canArrowDuel && (canToggleReview || canSparMaia) ? (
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
                    onPress={handleSparWithMaiaPress}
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
                  onPress={handleSparWithMaiaPress}
                />
              </View>
            ) : null}
          </View>
        )
      ) : null}

      {/* Live Stockfish MultiPV Study Panel */}
      {engineEnabled && engine ? (
        <Section
          header={t("openings.study.engineTitle")}
          headerAccessory={
            liveAnalyzing ? (
              <Badge label={t("openings.study.engineThinking")} tone="accent" />
            ) : undefined
          }
          rows
          testID="opening-live-engine"
        >
          {liveLines.map((line, idx) => (
            <Pressable
              key={`${line.move}-${idx}`}
              accessibilityRole="button"
              style={({ pressed }) => [styles.engineRow, pressed ? styles.contRowPressed : null]}
              testID={`opening-engine-line-${idx}`}
              onPress={() => playMoveOnBoard(line.move)}
            >
              <Badge
                label={formatEvalLabel(line.score)}
                tone={idx === 0 ? "positive" : "neutral"}
              />
              <AppText numberOfLines={1} style={styles.enginePv} variant="caption">
                {formatEnginePvSan(displayFen, line.pv, line.move)}
              </AppText>
              <Icon color={theme.colors.text.tertiary} name="chevronRight" size={14} />
            </Pressable>
          ))}
        </Section>
      ) : null}

      {/* Branch Continuations with Distribution (% + count) + Win Rate (W/D/L + %) + Weakness Dots */}
      {!showingSibling ? (
        node && node.moves.length > 0 ? (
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
                  onPress={() => playMoveOnBoard(edge.uci)}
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
            {!showAllContinuations && node.moves.length > 8 ? (
              <Pressable
                accessibilityRole="button"
                style={styles.expandRow}
                testID="opening-continuations-show-all"
                onPress={() => setShowAllContinuations(true)}
              >
                <AppText style={styles.expandText} variant="caption">
                  {t("openings.action.showAll", { count: node.moves.length })}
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
            {sampleGameIds.map((gameId, idx) => {
              const meta = resolveSourceGame?.(gameId);
              const targetPly = resolvedNodeFinding?.ply ?? node?.minPly;
              return (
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
              );
            })}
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
        {layout.isLargeText ? (
          <Pressable
            accessibilityLabel={t("openings.back")}
            accessibilityRole="button"
            style={styles.flipBtn}
            testID="opening-node-back"
            onPress={onBack}
          >
            <Icon color={theme.colors.accent.s600} name="chevronLeft" size={22} />
          </Pressable>
        ) : (
          <Button
            icon="chevronLeft"
            label={t("openings.back")}
            size="compact"
            testID="opening-node-back"
            variant="plain"
            onPress={onBack}
          />
        )}
        {!layout.isLargeText ? (
          <AppText numberOfLines={1} style={styles.headerTitle} variant="headline">
            {headerTitle}
          </AppText>
        ) : (
          <View style={styles.headerSpacer} />
        )}
        <View style={styles.headerActions}>
          {engine ? (
            <Button
              label={t("openings.study.engineToggle")}
              size="compact"
              testID="opening-engine-toggle"
              variant={engineEnabled ? "primary" : "secondary"}
              onPress={() => setEngineEnabled((prev) => !prev)}
            />
          ) : null}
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
      </View>
      {layout.isLargeText ? (
        <AppText numberOfLines={2} style={styles.largeTextHeaderTitle} variant="headline">
          {headerTitle}
        </AppText>
      ) : null}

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
  headerSpacer: {
    flex: 1
  },
  largeTextHeaderTitle: {
    paddingHorizontal: 16,
    paddingBottom: 8,
    color: theme.colors.text.primary
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4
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
  breadcrumbBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8
  },
  stepBackBtn: {
    width: 44,
    height: 36,
    borderRadius: theme.shape.capsule,
    backgroundColor: theme.colors.surfaceRaised,
    alignItems: "center",
    justifyContent: "center"
  },
  stepBackBtnPressed: {
    backgroundColor: theme.colors.surfaceSunken
  },
  stepBackBtnDisabled: {
    opacity: 0.4
  },
  breadcrumbScroll: {
    flex: 1
  },
  breadcrumbRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 2
  },
  crumbPill: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: theme.shape.capsule,
    backgroundColor: theme.colors.surfaceRaised
  },
  crumbPillExplore: {
    borderWidth: 1,
    borderColor: theme.colors.accent.s400
  },
  crumbPillActive: {
    backgroundColor: theme.colors.accent.fill
  },
  crumbText: {
    color: theme.colors.text.secondary
  },
  crumbTextActive: {
    color: theme.colors.text.onAccent
  },
  exploreStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  diagnosticBlock: {
    gap: 6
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
  actionFlex: {
    flex: 1
  },
  actionBarStacked: {
    flexDirection: "column",
    gap: 8
  },
  engineRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 44,
    gap: 10
  },
  enginePv: {
    flex: 1,
    color: theme.colors.text.primary
  },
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
