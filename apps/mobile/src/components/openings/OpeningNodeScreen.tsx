import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Chess } from "chess.js";
import Chessboard, { type MoveResult } from "react-native-chessboard";
import {
  buildRepertoireBreadcrumbs,
  computeSubtreeFindingSummary,
  isLegalUci,
  normalizeOpeningName,
  normalizeRepertoireFenKey,
  winPercent,
  type AnalysisScore,
  type ColorRepertoireAnalysis,
  type EngineAnalysisLine,
  type GameReviewEngine,
  type OpeningRepertoireTree,
  type OpeningTriageStatus,
  type RepertoireBreadcrumbStep,
  type RepertoireColor,
  type RepertoireEngineLine,
  type RepertoireFinding
} from "../../../../../packages/core/src/index.ts";
import type { StoredUserPuzzle } from "../../../../../packages/storage/src/game-review-store.ts";
import type { StoredOpeningNodeEval } from "../../../../../packages/storage/src/opening-repertoire-store.ts";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles, useBoardAppearance, useTheme } from "../../theme/index.ts";
import { buildPracticeAdaptiveLayout } from "../adaptivePracticeLayout.ts";
import { usePracticeViewport } from "../PracticeViewport.tsx";
import { EvalBar } from "../gameReview/EvalBar.tsx";
import { formatEvalLabel } from "../gameReview/gameReviewHelpers.ts";
import { ArrowHint, BoardCoordinateOverlay } from "../practice/session/boardOverlays.tsx";
import { boardSurfaceFrameStyle } from "../practice/shared/InteractiveBoardSurface.tsx";
import { chessboardColorsFor } from "../practice/shared/chessboardColors.ts";
import { chessPieceSpriteFor } from "../practice/shared/chessPieceSprite.ts";
import { AppText, Badge, Button, Icon, Section } from "../ui/index.tsx";
import {
  OpeningNodeContinuationsSection,
  type OpeningSourceGameMeta
} from "./OpeningNodeContinuationsSection.tsx";
import { OpeningNodeDiagnosticPanel } from "./OpeningNodeDiagnosticPanel.tsx";

export type { OpeningSourceGameMeta };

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
  /** Resolve the ordinary game-extracted puzzle (`ug_*`) for the current opening node, if one exists. */
  resolveNodePuzzle?: (finding: RepertoireFinding) => StoredUserPuzzle | undefined;
  /** Resolve a gameId into human-readable opponent/date/result metadata. */
  resolveSourceGame?: (gameId: string) => OpeningSourceGameMeta | undefined;
  /** Called whenever the user navigates to a different repertoire FEN so parent can persist state. */
  onNodeChange?: (fenKey: string, finding?: RepertoireFinding) => void;
  BoardComponent?: OpeningNodeBoardComponent;
  onLaunchArrowDuel?: (finding: RepertoireFinding) => void;
  onLaunchLineDrill?: (finding: RepertoireFinding) => void;
  onToggleReview?: (finding: RepertoireFinding) => void;
  onTriageFinding?: (params: {
    color: RepertoireColor;
    fenKey: string;
    moveUci?: string;
    status: OpeningTriageStatus;
  }) => void;
  onSparWithMaia?: (params: {
    initialFen: string;
    userColor: RepertoireColor;
    openingLabel?: string;
    targetPlies?: number;
  }) => void;
  onOpenGameReview?: (gameId: string, ply?: number) => void;
  /** Optional callback to persist completed in-tree depth-15 live engine lines back to eval cache. */
  onLiveEngineAnalyzed?: (result: {
    fenKey: string;
    depth: number;
    multiPv: number;
    lines: readonly RepertoireEngineLine[];
  }) => void;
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

interface OpeningBreadcrumbEntry extends RepertoireBreadcrumbStep {
  isOffTree?: boolean;
}

function uciEndpoints(uci?: string): { from: string; to: string } | null {
  if (!uci || uci.length < 4) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4) };
}

function formatEnginePvSan(
  fullFen: string,
  pv: readonly string[] | undefined,
  fallbackMove: string
): string {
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

function resolveLiveFindingFromAnalysis(
  analysis: ColorRepertoireAnalysis,
  fenKey: string,
  selection?: {
    id?: string;
    moveUci?: string;
    triagedTo?: OpeningTriageStatus;
  }
): RepertoireFinding | undefined {
  const dismissed = analysis.dismissedFindings ?? [];
  const activeBuckets: readonly (readonly RepertoireFinding[])[] = [
    analysis.activeLeaks,
    analysis.practicalBlindSpots,
    analysis.workingTraps,
    analysis.coreStrengths,
    analysis.resolvedHabits ?? []
  ];
  const allBuckets: readonly (readonly RepertoireFinding[])[] = [...activeBuckets, dismissed];

  if (selection !== undefined) {
    // 1. Before any in-screen triage transition, honor the exact selected finding ID so opening
    //    a Core Strength or Dismissed Weapon never jumps to a different quadrant sharing (fenKey, moveUci).
    if (!selection.triagedTo && selection.id) {
      for (const list of allBuckets) {
        const byId = list.find((f) => f.id === selection.id);
        if (byId) return byId;
      }
    }

    const normalizedUci = selection.moveUci?.trim().toLowerCase() ?? "";
    const matchesExact = (f: RepertoireFinding) =>
      f.fenKey === fenKey && (f.playedUci?.trim().toLowerCase() ?? "") === normalizedUci;

    // 2. After an in-screen triage transition, follow the destination quadrant explicitly.
    if (selection.triagedTo === "dismissed") {
      const dismissedMatch = dismissed.find(matchesExact);
      if (dismissedMatch) return dismissedMatch;
    } else if (selection.triagedTo === "keep_weapon") {
      const keptMatch =
        analysis.workingTraps.find((f) => matchesExact(f) && f.keptAsWeapon) ??
        analysis.workingTraps.find(matchesExact);
      if (keptMatch) return keptMatch;
    } else if (selection.triagedTo === "active") {
      const restoredOrder: readonly (readonly RepertoireFinding[])[] = [
        analysis.activeLeaks,
        analysis.practicalBlindSpots,
        analysis.workingTraps,
        analysis.resolvedHabits ?? [],
        analysis.coreStrengths
      ];
      for (const list of restoredOrder) {
        const restoredMatch = list.find(matchesExact);
        if (restoredMatch) return restoredMatch;
      }
    }

    for (const list of allBuckets) {
      const exact = list.find(matchesExact);
      if (exact) return exact;
    }
  }

  for (const list of activeBuckets) {
    const anyActive = list.find((f) => f.fenKey === fenKey);
    if (anyActive) return anyActive;
  }
  for (const f of dismissed) {
    if (f.fenKey === fenKey) return f;
  }
  return undefined;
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
  resolveNodePuzzle,
  resolveSourceGame,
  onNodeChange,
  BoardComponent = Chessboard as unknown as OpeningNodeBoardComponent,
  onLaunchArrowDuel,
  onLaunchLineDrill,
  onToggleReview,
  onTriageFinding,
  onSparWithMaia,
  onOpenGameReview,
  onLiveEngineAnalyzed,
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

  const [breadcrumbs, setBreadcrumbs] = useState<OpeningBreadcrumbEntry[]>(() =>
    buildRepertoireBreadcrumbs(tree, initialFenKey, finding?.canonicalLine)
  );
  const [exploreSteps, setExploreSteps] = useState<ExploreMoveStep[]>([]);
  const [refutationPlaybackActive, setRefutationPlaybackActive] = useState(false);
  const refutationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [flipped, setFlipped] = useState<boolean>(color === "b");

  const stopRefutationPlayback = useCallback(() => {
    if (refutationTimerRef.current !== null) {
      clearInterval(refutationTimerRef.current);
      refutationTimerRef.current = null;
    }
    setRefutationPlaybackActive(false);
  }, []);

  useEffect(() => {
    return () => {
      if (refutationTimerRef.current !== null) {
        clearInterval(refutationTimerRef.current);
        refutationTimerRef.current = null;
      }
    };
  }, []);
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

  const [pinnedMoveTarget, setPinnedMoveTarget] = useState<{
    fenKey: string;
    moveUci?: string;
    triagedTo?: OpeningTriageStatus;
  } | null>(null);

  // Resolve finding dynamically from live `analysis` by exact finding ID (initially) and
  // explicit triage transition + `(fenKey, playedUci)` identity so mounted Keep -> Dismiss -> Restore
  // transitions stay locked onto the intended quadrant even when Core Strength shares `(fenKey, playedUci)`.
  const activeSelection =
    pinnedMoveTarget?.fenKey === currentTreeFenKey
      ? {
          ...(pinnedMoveTarget.moveUci ? { moveUci: pinnedMoveTarget.moveUci } : {}),
          ...(pinnedMoveTarget.triagedTo ? { triagedTo: pinnedMoveTarget.triagedTo } : {})
        }
      : currentTreeFenKey === initialFenKey && finding
        ? {
            id: finding.id,
            ...(finding.playedUci ? { moveUci: finding.playedUci } : {})
          }
        : undefined;
  const resolvedNodeFinding: RepertoireFinding | undefined = isExploring
    ? undefined
    : analysis
      ? resolveLiveFindingFromAnalysis(analysis, currentTreeFenKey, activeSelection) ??
        subtreeSummary[currentTreeFenKey]?.directFinding ??
        (currentTreeFenKey === initialFenKey ? finding : undefined)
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
  const isAtRootStart = !showingSibling && !isExploring && currentTreeFenKey === tree.startFenKey;
  const normalizedFindingOpening = resolvedNodeFinding?.openingName
    ? normalizeOpeningName(resolvedNodeFinding.openingName).split(":")[0]?.trim()
    : undefined;
  const normalizedNodeOpening = node?.topOpeningName
    ? normalizeOpeningName(node.topOpeningName).split(":")[0]?.trim()
    : undefined;
  const headerTitle = isAtRootStart
    ? t("openings.section.repertoire")
    : normalizedFindingOpening || normalizedNodeOpening || displayLine;

  // Live Stockfish MultiPV study effect (runs only when user toggles Engine on)
  const analyzeReqRef = useRef(0);
  const onLiveEngineAnalyzedRef = useRef(onLiveEngineAnalyzed);
  onLiveEngineAnalyzedRef.current = onLiveEngineAnalyzed;
  useEffect(() => {
    if (!engineEnabled || !engine) {
      setLiveLines([]);
      setLiveAnalyzing(false);
      return;
    }
    const reqId = analyzeReqRef.current + 1;
    analyzeReqRef.current = reqId;
    const requestedFenKey = displayFenKey;
    const isInTreeFen = Boolean(tree.nodes[requestedFenKey]);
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
        const topLines = lines.slice(0, 3);
        setLiveLines(topLines);
        setLiveAnalyzing(false);
        const lineDepths = topLines
          .map((line) => line.depth)
          .filter((d): d is number => typeof d === "number" && Number.isFinite(d) && d > 0);
        const achievedDepth = lineDepths.length > 0 ? Math.min(...lineDepths) : 0;
        if (isInTreeFen && topLines.length > 0 && achievedDepth > 0) {
          onLiveEngineAnalyzedRef.current?.({
            fenKey: requestedFenKey,
            depth: achievedDepth,
            multiPv: 3,
            lines: topLines.map((line) => ({
              move: line.move,
              score: line.score,
              ...(line.pv ? { pv: line.pv } : {})
            }))
          });
        }
      })
      .catch(() => {
        if (controller.signal.aborted || analyzeReqRef.current !== reqId) return;
        setLiveAnalyzing(false);
      });

    return () => {
      controller.abort();
    };
  }, [displayFen, displayFenKey, engine, engineEnabled, tree.nodes]);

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
  const availableWidth = Math.max(0, viewport.width - insets.left - insets.right);
  const availableHeight = Math.max(240, viewport.height - insets.top - insets.bottom);
  const landscapeBodyHeight = Math.max(240, availableHeight - 58);
  const useHorizontalEvalBar = layout.isLargeText || availableWidth < 360;
  const hasAnyEvalSurface = Boolean(topScore || engine || (evalByFen && evalByFen.size > 0));
  const evalBarGutter = hasAnyEvalSurface && !useHorizontalEvalBar ? 46 : 0;
  const boardSize = layout.usesSessionRail
    ? Math.max(
        220,
        Math.min(
          640,
          Math.floor(availableWidth * 0.48) - evalBarGutter,
          landscapeBodyHeight - 24
        )
      )
    : layout.isRegularWidth
      ? Math.max(
          240,
          Math.min(
            720,
            Math.floor(availableWidth - 32 - evalBarGutter),
            Math.floor(availableHeight * 0.56)
          )
        )
      : Math.max(240, Math.min(520, Math.floor(availableWidth - 32 - evalBarGutter)));
  const squareSize = boardSize / 8;

  // Contrastive board arrows: habitual mistake (red) vs recommended move (green),
  // or engine-verified sibling shared move in Sibling Comparison mode.
  // Always validate UCI legality against displayFen so stale/corrupt evals never draw illegal arrows.
  const isTriagedOut = Boolean(
    resolvedNodeFinding?.keptAsWeapon || resolvedNodeFinding?.dismissedFromQuadrant !== undefined
  );
  const habitualUci =
    !showingSibling &&
    !isExploring &&
    resolvedNodeFinding &&
    resolvedNodeFinding.dismissedFromQuadrant === undefined &&
    (resolvedNodeFinding.quadrant === "active_leak" || resolvedNodeFinding.quadrant === "working_trap")
      ? resolvedNodeFinding.playedUci
      : undefined;
  const habitualArrow =
    habitualUci && isLegalUci(displayFen, habitualUci) ? uciEndpoints(habitualUci) : null;
  const recommendedUci = showingSibling
    ? resolvedNodeFinding?.negativeTransferSibling?.engineVerified
      ? resolvedNodeFinding.negativeTransferSibling.sharedMoveUci
      : undefined
    : (liveTopLine?.move ?? resolvedNodeFinding?.bestUci ?? cachedEval?.lines[0]?.move);
  const recommendedArrow =
    recommendedUci && isLegalUci(displayFen, recommendedUci) ? uciEndpoints(recommendedUci) : null;

  const matchedNodePuzzle =
    resolvedNodeFinding && resolveNodePuzzle
      ? resolveNodePuzzle(resolvedNodeFinding)
      : undefined;

  // When `resolveNodePuzzle` is provided (production app), puzzle actions strictly bind to
  // real game-extracted puzzles (`extractor.ts`) at this node — never synthesizing a separate
  // opening-only puzzle. Without `resolveNodePuzzle` (isolated UI stories), keep presentational gating.
  const canArrowDuel = isTriagedOut
    ? false
    : resolveNodePuzzle
      ? Boolean(matchedNodePuzzle?.puzzleKind === "arrow_duel" && onLaunchArrowDuel)
      : Boolean(
          resolvedNodeFinding &&
            resolvedNodeFinding.quadrant === "active_leak" &&
            resolvedNodeFinding.playedUci &&
            resolvedNodeFinding.bestUci &&
            resolvedNodeFinding.playedUci !== resolvedNodeFinding.bestUci &&
            onLaunchArrowDuel
        );
  const canLineDrill =
    isTriagedOut || Boolean(resolvedNodeFinding?.alreadyPlaysBestMove)
      ? false
      : resolveNodePuzzle
        ? Boolean(matchedNodePuzzle?.puzzleKind === "line" && onLaunchLineDrill)
        : Boolean(
            resolvedNodeFinding &&
              resolvedNodeFinding.quadrant === "practical_blind_spot" &&
              resolvedNodeFinding.blindSpotKind === "tactical" &&
              resolvedNodeFinding.bestUci &&
              onLaunchLineDrill
          );
  const canWatchRefutation = Boolean(
    !isExploring &&
      !showingSibling &&
      resolvedNodeFinding &&
      (resolvedNodeFinding.quadrant === "active_leak" ||
        resolvedNodeFinding.quadrant === "working_trap") &&
      resolvedNodeFinding.playedUci &&
      resolvedNodeFinding.refutationPvUci &&
      resolvedNodeFinding.refutationPvUci.length > 0
  );
  const canToggleReview =
    isTriagedOut || Boolean(resolvedNodeFinding?.alreadyPlaysBestMove)
      ? false
      : resolveNodePuzzle
        ? Boolean(matchedNodePuzzle && onToggleReview)
        : Boolean(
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
  const sparAfterBest = useMemo(() => {
    if (
      isExploring ||
      showingSibling ||
      resolvedNodeFinding?.quadrant !== "active_leak" ||
      !resolvedNodeFinding.bestUci ||
      !resolvedNodeFinding.bestSan
    ) {
      return null;
    }
    try {
      const chess = new Chess(displayFen);
      const uci = resolvedNodeFinding.bestUci;
      const mv = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        ...(uci[4] ? { promotion: uci[4] } : {})
      });
      if (!mv) return null;
      return { fen: chess.fen(), moveSan: resolvedNodeFinding.bestSan };
    } catch {
      return null;
    }
  }, [displayFen, isExploring, resolvedNodeFinding, showingSibling]);
  const sparButtonLabel = sparAfterBest
    ? t("openings.action.sparAfterBest", { move: sparAfterBest.moveSan })
    : t("openings.action.sparMaia");
  const sparPrimary = Boolean(
    resolvedNodeFinding &&
      ((resolvedNodeFinding.quadrant === "practical_blind_spot" &&
        resolvedNodeFinding.blindSpotKind !== "tactical") ||
        (resolveNodePuzzle &&
          (resolvedNodeFinding.quadrant === "active_leak" ||
            resolvedNodeFinding.quadrant === "practical_blind_spot") &&
          !canArrowDuel &&
          !canLineDrill))
  );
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
    stopRefutationPlayback();
    onSparWithMaia?.({
      initialFen: sparAfterBest?.fen ?? displayFen,
      userColor: color,
      openingLabel: headerTitle,
      targetPlies: sparTargetPlies
    });
  }, [
    color,
    displayFen,
    headerTitle,
    onSparWithMaia,
    sparAfterBest,
    sparTargetPlies,
    stopRefutationPlayback
  ]);

  const handleWatchRefutation = useCallback(() => {
    if (
      !resolvedNodeFinding?.playedUci ||
      !resolvedNodeFinding.refutationPvUci ||
      resolvedNodeFinding.refutationPvUci.length === 0
    ) {
      return;
    }
    stopRefutationPlayback();
    const uciSequence = [
      resolvedNodeFinding.playedUci,
      ...resolvedNodeFinding.refutationPvUci.slice(0, 5)
    ];
    const builtSteps: ExploreMoveStep[] = [];
    try {
      const chess = new Chess(displayFen);
      const basePly = breadcrumbs.length - 1;
      for (const uci of uciSequence) {
        if (uci.length < 4) break;
        const mv = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          ...(uci[4] ? { promotion: uci[4] } : {})
        });
        if (!mv) break;
        const totalPriorMoves = basePly + builtSteps.length;
        const moveNum = Math.floor(totalPriorMoves / 2) + 1;
        const label = totalPriorMoves % 2 === 0 ? `${moveNum}. ${mv.san}` : mv.san;
        const nextFullFen = chess.fen();
        builtSteps.push({
          fenKey: normalizeRepertoireFenKey(nextFullFen),
          fullFen: nextFullFen,
          ply: totalPriorMoves + 1,
          label,
          moveSan: mv.san,
          moveUci: `${mv.from}${mv.to}${mv.promotion ?? ""}`
        });
      }
    } catch {
      return;
    }
    if (builtSteps.length === 0) {
      return;
    }
    // Step 1 immediately (the habitual mistake), then play the refutation moves on a cadence.
    setExploreSteps([builtSteps[0]!]);
    if (builtSteps.length === 1) {
      return;
    }
    setRefutationPlaybackActive(true);
    let nextIndex = 1;
    refutationTimerRef.current = setInterval(() => {
      nextIndex += 1;
      setExploreSteps(builtSteps.slice(0, nextIndex));
      if (nextIndex >= builtSteps.length) {
        stopRefutationPlayback();
      }
    }, 850);
  }, [breadcrumbs.length, displayFen, resolvedNodeFinding, stopRefutationPlayback]);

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
      stopRefutationPlayback();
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
            const label =
              (nextPly - 1) % 2 === 0 ? `${moveNum}. ${matchingEdge.san}` : matchingEdge.san;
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
        const nextStep: ExploreMoveStep = {
          fenKey: nextFenKey,
          fullFen: nextFullFen,
          ply: totalPriorMoves + 1,
          label,
          moveSan: mv.san,
          moveUci: normalizedUci
        };

        // If an off-tree or Explore move transposes onto a known repertoire tree node,
        // promote the walked steps into breadcrumbs so tree continuations/findings appear
        // immediately while marking intermediate off-tree steps so Step Back restores Explore mode cleanly.
        if (tree.nodes[nextFenKey]) {
          setBreadcrumbs((prev) => [
            ...prev,
            ...exploreSteps.map((step) => ({ ...step, isOffTree: true })),
            { ...nextStep, isOffTree: false }
          ]);
          setExploreSteps([]);
          setSiblingMode("current");
          return;
        }

        setExploreSteps((prev) => [...prev, nextStep]);
      } catch {
        // Ignore illegal board drags
      }
    },
    [breadcrumbs.length, displayFen, exploreSteps, isExploring, node, showingSibling, stopRefutationPlayback, tree.nodes]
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

  const restoreTrail = useCallback(
    (trail: readonly OpeningBreadcrumbEntry[]) => {
      let splitIdx = trail.length;
      while (splitIdx > 1) {
        const candidate = trail[splitIdx - 1]!;
        if (candidate.isOffTree || !tree.nodes[candidate.fenKey]) {
          splitIdx -= 1;
        } else {
          break;
        }
      }
      setBreadcrumbs(trail.slice(0, splitIdx));
      setExploreSteps(
        trail.slice(splitIdx).map(({ isOffTree: _ignored, ...step }) => ({
          fenKey: step.fenKey,
          fullFen: step.fullFen,
          ply: step.ply,
          label: step.label,
          moveSan: step.moveSan ?? step.label,
          moveUci: step.moveUci ?? ""
        }))
      );
      setSiblingMode("current");
    },
    [tree.nodes]
  );

  const canStepBack = exploreSteps.length > 0 || breadcrumbs.length > 1;
  const handleStepBack = useCallback(() => {
    stopRefutationPlayback();
    if (exploreSteps.length > 0) {
      setExploreSteps((prev) => prev.slice(0, -1));
      return;
    }
    if (breadcrumbs.length > 1) {
      restoreTrail(breadcrumbs.slice(0, -1));
    }
  }, [breadcrumbs, exploreSteps.length, restoreTrail, stopRefutationPlayback]);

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

  const siblingDiffChips = useMemo(() => {
    const diff = resolvedNodeFinding?.negativeTransferSibling?.boardDiff;
    if (!showingSibling || !diff) return [];
    return [
      ...diff.addedPieces.slice(0, 3).map((tok) => `+ ${formatDiffPieceToken(tok)}`),
      ...diff.removedPieces.slice(0, 3).map((tok) => `- ${formatDiffPieceToken(tok)}`)
    ];
  }, [resolvedNodeFinding, showingSibling]);

  const boardStage = (
    <View style={styles.boardStage}>
      {hasAnyEvalSurface && useHorizontalEvalBar ? (
        <View style={{ width: boardSize }}>
          <EvalBar
            flipped={flipped}
            hidden={!topScore}
            length={boardSize}
            orientation="horizontal"
            score={topScore ?? { kind: "cp", whiteCentipawns: 0, sideToMoveCentipawns: 0 }}
            testID="opening-node-eval-bar"
            whiteWinPercent={whiteWinPct}
          />
        </View>
      ) : null}

      <View style={styles.boardRow}>
        {!useHorizontalEvalBar && hasAnyEvalSurface ? (
          <EvalBar
            flipped={flipped}
            hidden={!topScore}
            length={boardSize}
            orientation="vertical"
            score={topScore ?? { kind: "cp", whiteCentipawns: 0, sideToMoveCentipawns: 0 }}
            testID="opening-node-eval-bar"
            whiteWinPercent={whiteWinPct}
          />
        ) : null}

        <View
          style={boardSurfaceFrameStyle(theme, boardSize)}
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
                style={[
                  styles.crumbPill,
                  step.isOffTree ? styles.crumbPillExplore : null,
                  isActive ? styles.crumbPillActive : null
                ]}
                testID={`opening-crumb-${index}`}
                onPress={() => {
                  stopRefutationPlayback();
                  restoreTrail(breadcrumbs.slice(0, index + 1));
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
                onPress={() => {
                  stopRefutationPlayback();
                  setExploreSteps((prev) => prev.slice(0, index + 1));
                }}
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
          <Badge
            label={
              refutationPlaybackActive
                ? t("openings.study.watchingRefutation")
                : t("openings.study.exploring")
            }
            tone={refutationPlaybackActive ? "negative" : "accent"}
          />
          <View style={styles.exploreActions}>
            {refutationPlaybackActive ? (
              <Button
                label={t("openings.action.stopRefutation")}
                size="compact"
                testID="opening-stop-refutation"
                variant="plain"
                onPress={stopRefutationPlayback}
              />
            ) : null}
            <Button
              label={t("openings.study.backToLine")}
              size="compact"
              testID="opening-reset-explore"
              variant="plain"
              onPress={() => {
                stopRefutationPlayback();
                setExploreSteps([]);
              }}
            />
          </View>
        </View>
      ) : null}

      <OpeningNodeDiagnosticPanel
        canArrowDuel={canArrowDuel}
        canLineDrill={canLineDrill}
        canSparMaia={canSparMaia}
        canToggleReview={canToggleReview}
        canWatchRefutation={canWatchRefutation}
        currentInReview={currentInReview}
        hasSibling={hasSibling}
        isLargeText={layout.isLargeText}
        resolvedNodeFinding={resolvedNodeFinding}
        showingSibling={showingSibling}
        siblingDiffChips={siblingDiffChips}
        siblingMode={siblingMode}
        sparButtonLabel={sparButtonLabel}
        sparPrimary={sparPrimary}
        usesSessionRail={layout.usesSessionRail}
        onLaunchArrowDuel={onLaunchArrowDuel}
        onLaunchLineDrill={onLaunchLineDrill}
        onSiblingModeChange={setSiblingMode}
        onSparWithMaiaPress={handleSparWithMaiaPress}
        onToggleReview={onToggleReview}
        {...(onTriageFinding
          ? {
              onTriageFinding: (target: RepertoireFinding, status: OpeningTriageStatus) => {
                setPinnedMoveTarget({
                  fenKey: target.fenKey,
                  ...(target.playedUci ? { moveUci: target.playedUci } : {}),
                  triagedTo: status
                });
                onTriageFinding({
                  color,
                  fenKey: target.fenKey,
                  ...(target.playedUci ? { moveUci: target.playedUci } : {}),
                  status
                });
              }
            }
          : {})}
        onWatchRefutation={handleWatchRefutation}
      />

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
              style={({ pressed }) => [styles.engineRow, pressed ? styles.rowPressed : null]}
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

      <OpeningNodeContinuationsSection
        continuationsHeader={continuationsHeader}
        evalByFen={evalByFen}
        isExploring={isExploring}
        resolveSourceGame={resolveSourceGame}
        sampleGameIds={sampleGameIds}
        showAllContinuations={showAllContinuations}
        showingSibling={showingSibling}
        sourceGamesOpen={sourceGamesOpen}
        subtreeSummary={subtreeSummary}
        targetPly={resolvedNodeFinding?.ply ?? node?.minPly}
        totalBranchVisits={totalBranchVisits}
        totalMovesCount={node?.moves.length ?? 0}
        transposedGames={transposedGames}
        visibleContinuations={visibleContinuations}
        onOpenGameReview={onOpenGameReview}
        onSelectMove={playMoveOnBoard}
        onShowAllContinuations={() => setShowAllContinuations(true)}
        onToggleSourceGames={() => setSourceGamesOpen((prev) => !prev)}
      />
    </View>
  );

  return (
    <View style={styles.screen} testID="opening-node-screen">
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

      {/* Keep boardStage under the exact same parent ScrollView -> View -> View slot across
          portrait and landscape/iPad rail layouts so Skia Chessboard never remounts on rotation. */}
      <ScrollView
        contentContainerStyle={
          layout.usesSessionRail
            ? [styles.landscapeScrollContent, { height: landscapeBodyHeight }]
            : styles.portraitContent
        }
        scrollEnabled={!layout.usesSessionRail}
        style={styles.bodyScroll}
      >
        <View
          style={
            layout.usesSessionRail
              ? [styles.landscapeBody, { height: landscapeBodyHeight }]
              : styles.portraitBody
          }
        >
          <View style={layout.usesSessionRail ? styles.landscapeBoardPane : undefined}>
            {boardStage}
          </View>
          {layout.usesSessionRail ? (
            <ScrollView
              contentContainerStyle={styles.landscapeRailContent}
              style={styles.landscapeRail}
            >
              {detailRail}
            </ScrollView>
          ) : (
            detailRail
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    flex: 1,
    paddingTop: 6,
    backgroundColor: theme.colors.surface
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingBottom: 6,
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
  bodyScroll: {
    flex: 1
  },
  portraitContent: {
    paddingHorizontal: 16,
    paddingBottom: 32
  },
  portraitBody: {
    width: "100%",
    gap: 16,
    alignItems: "center"
  },
  landscapeScrollContent: {
    flexGrow: 0,
    overflow: "hidden"
  },
  landscapeBody: {
    flex: 1,
    flexDirection: "row",
    overflow: "hidden",
    paddingHorizontal: 16,
    gap: 20
  },
  landscapeBoardPane: {
    justifyContent: "center",
    alignItems: "center"
  },
  landscapeRail: {
    flex: 1,
    minHeight: 0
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
    justifyContent: "space-between",
    gap: 8
  },
  exploreActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4
  },
  engineRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 44,
    gap: 10
  },
  rowPressed: {
    backgroundColor: theme.colors.surfaceSunken
  },
  enginePv: {
    flex: 1,
    color: theme.colors.text.primary
  }
}));
