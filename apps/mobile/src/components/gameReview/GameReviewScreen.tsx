import React, { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Chessboard, { type MoveResult } from "react-native-chessboard";
import {
  defaultOnboardingGuideProgress,
  type GameHighlightMoment,
  type GamePlyEvaluation
} from "../../../../../packages/core/src/index.ts";
import type {
  GameReviewStore,
  StoredImportedGame
} from "../../../../../packages/storage/src/game-review-store.ts";
import type { PracticeService } from "../../../../../packages/storage/src/practice-service.ts";
import { makeStyles, useBoardAppearance, useTheme } from "../../theme/index.ts";
import { useTranslation, type TranslateFn } from "../../i18n/index.ts";
import {
  emitCommittedMoveFeedback,
  moveFeedbackCueForMove,
  type MoveFeedbackClient
} from "../../platform/moveFeedback.ts";
import { buildPracticeAdaptiveLayout, PRACTICE_UI_PADDING } from "../adaptivePracticeLayout.ts";
import { usePracticeViewport } from "../PracticeViewport.tsx";
import {
  ArrowHint,
  BoardCoordinateOverlay,
  useBoardMoveSquareTints
} from "../practice/session/boardOverlays.tsx";
import { arrowFromTo, formatUci } from "../practice/shared/boardMove.ts";
import { chessboardColorsFor } from "../practice/shared/chessboardColors.ts";
import { chessPieceSpriteFor } from "../practice/shared/chessPieceSprite.ts";
import { AppText, Badge, Button, Icon } from "../ui/index.tsx";
import { ContextualGuideCard } from "../ContextualGuideCard.tsx";
import { EvalBar } from "./EvalBar.tsx";
import { EvalGraph } from "./EvalGraph.tsx";
import {
  classificationBadgeMeta,
  formatEvalLabel,
  formatMoveNumberTag,
  formatPvMoveTokens,
  isSuboptimalClassification,
  normalizeUciMove
} from "./gameReviewHelpers.ts";
import { GameReviewSummaryCard } from "./GameReviewSummaryCard.tsx";
import type {
  GameReviewBoardArrow,
  GameReviewBoardComponent,
  GameReviewLiveEngine
} from "./gameReviewTypes.ts";
import { LiveEngineLinesPanel } from "./LiveEngineLinesPanel.tsx";
import { MoveListStrip } from "./MoveListStrip.tsx";
import { useGameReviewController } from "./useGameReviewController.ts";

export interface GameReviewScreenProps {
  game: StoredImportedGame;
  store: GameReviewStore;
  practiceService: PracticeService;
  engine?: GameReviewLiveEngine | null;
  initialHighlights?: readonly GameHighlightMoment[];
  initialPly?: number;
  initialFreeAnalysisOpen?: boolean;
  pass1Depth?: number;
  pass1Nodes?: number;
  freeAnalysisDepth?: number;
  checkpointIntervalPlies?: number;
  animateKeyMomentJump?: boolean;
  devToolsEnabled?: boolean;
  moveFeedbackClient?: MoveFeedbackClient | null;
  BoardComponent?: GameReviewBoardComponent;
  onBack?: () => void;
  onStudyFinished?: (count: number) => void;
  onDeleteGame?: (gameId: string) => void;
  onPracticeGamePuzzles?: (
    gameId: string,
    options?: { puzzleIds?: string[]; initialIndex?: number }
  ) => void;
}

const EVAL_BAR_SIDE_WIDTH = 44;
const BOARD_FRAME_BORDER = 2;
const REVIEW_CONTENT_HORIZONTAL_PADDING = 12;
const BOARD_MIN_SIZE = 220;
const BOARD_MAX_PORTRAIT_SIZE = 500;
const BOARD_MAX_REGULAR_PORTRAIT_SIZE = 680;
const REGULAR_PORTRAIT_MAX_WIDTH = 760;
const REGULAR_PORTRAIT_CHROME_RESERVE = 440;
const BOARD_MAX_REGULAR_LANDSCAPE_SIZE = 860;
const BOARD_MAX_COMPACT_LANDSCAPE_SIZE = 440;
const REGULAR_RAIL_GAP = 24;
const COMPACT_RAIL_GAP = 14;

export function GameReviewScreen({
  game,
  store,
  practiceService,
  engine = null,
  initialHighlights,
  initialPly,
  initialFreeAnalysisOpen,
  pass1Depth,
  pass1Nodes,
  freeAnalysisDepth,
  checkpointIntervalPlies,
  animateKeyMomentJump,
  devToolsEnabled: _devToolsEnabled,
  moveFeedbackClient = null,
  BoardComponent = Chessboard as unknown as GameReviewBoardComponent,
  onBack,
  onStudyFinished,
  onDeleteGame,
  onPracticeGamePuzzles
}: GameReviewScreenProps): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { t } = useTranslation();
  const { pieceSet } = useBoardAppearance();
  const viewport = usePracticeViewport();
  const insets = useSafeAreaInsets();
  const [measuredStageWidth, setMeasuredStageWidth] = useState<number | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [guideSeen, setGuideSeen] = useState<boolean>(
    () => practiceService.getSettings().onboarding?.gameReviewGuideSeen === true
  );

  const layout = useMemo(
    () =>
      buildPracticeAdaptiveLayout({
        fontScale: viewport.fontScale ?? 1,
        height: viewport.height,
        insets,
        width: viewport.width
      }),
    [insets, viewport.fontScale, viewport.height, viewport.width]
  );

  const controller = useGameReviewController({
    game,
    store,
    practiceService,
    engine,
    ...(initialHighlights === undefined ? {} : { initialHighlights }),
    ...(initialPly === undefined ? {} : { initialPly }),
    ...(initialFreeAnalysisOpen === undefined ? {} : { initialFreeAnalysisOpen }),
    ...(pass1Depth === undefined ? {} : { pass1Depth }),
    ...(pass1Nodes === undefined ? {} : { pass1Nodes }),
    ...(freeAnalysisDepth === undefined ? {} : { freeAnalysisDepth }),
    ...(checkpointIntervalPlies === undefined ? {} : { checkpointIntervalPlies }),
    ...(animateKeyMomentJump === undefined ? {} : { animateKeyMomentJump })
  });

  const useHorizontalEvalBar = layout.isLargeText || viewport.width < 360;
  const railGap = layout.isRegularWidth ? REGULAR_RAIL_GAP : COMPACT_RAIL_GAP;
  const railWidth = useMemo(() => {
    if (!layout.usesSessionRail) {
      return layout.sessionRailWidth;
    }
    if (layout.isRegularWidth) {
      return Math.min(400, Math.max(340, Math.floor(layout.contentWidth * 0.32)));
    }
    return layout.sessionRailWidth;
  }, [layout.contentWidth, layout.isRegularWidth, layout.sessionRailWidth, layout.usesSessionRail]);

  const boardSize = useMemo(() => {
    const evalReserve = useHorizontalEvalBar ? 0 : EVAL_BAR_SIDE_WIDTH;
    if (layout.usesSessionRail) {
      // In landscape, header chrome lives inside the right rail (matching the Puzzle session
      // layout), so the EvalBar + Board use the full available height without an artificial cap.
      const availableWidth =
        layout.contentWidth -
        PRACTICE_UI_PADDING * 2 -
        railWidth -
        railGap -
        evalReserve -
        BOARD_FRAME_BORDER;
      const availableHeight =
        layout.contentHeight - PRACTICE_UI_PADDING * 2 - BOARD_FRAME_BORDER;
      const maxLandscape = layout.isRegularWidth
        ? BOARD_MAX_REGULAR_LANDSCAPE_SIZE
        : BOARD_MAX_COMPACT_LANDSCAPE_SIZE;
      const raw = Math.min(availableWidth, availableHeight, maxLandscape);
      return Math.max(BOARD_MIN_SIZE, Math.floor(raw));
    }
    const stageWidth = measuredStageWidth ?? (
      layout.isRegularWidth
        ? Math.min(layout.contentWidth, REGULAR_PORTRAIT_MAX_WIDTH) - REVIEW_CONTENT_HORIZONTAL_PADDING * 2
        : layout.contentWidth - REVIEW_CONTENT_HORIZONTAL_PADDING * 2
    );
    const availableWidth = stageWidth - evalReserve - BOARD_FRAME_BORDER;
    if (layout.isRegularWidth) {
      const availableHeight = Math.max(
        BOARD_MIN_SIZE,
        layout.contentHeight - REGULAR_PORTRAIT_CHROME_RESERVE
      );
      const raw = Math.min(availableWidth, availableHeight, BOARD_MAX_REGULAR_PORTRAIT_SIZE);
      return Math.max(BOARD_MIN_SIZE, Math.floor(raw));
    }
    const raw = Math.min(availableWidth, BOARD_MAX_PORTRAIT_SIZE);
    return Math.max(BOARD_MIN_SIZE, Math.floor(raw));
  }, [layout, measuredStageWidth, railGap, railWidth, useHorizontalEvalBar]);

  const boardColors = useMemo(() => chessboardColorsFor(theme), [theme]);
  const pieceSprite = useMemo(() => chessPieceSpriteFor(pieceSet), [pieceSet]);
  const lastMove = useMemo(
    () => (controller.currentLastMoveUci ? arrowFromTo(controller.currentLastMoveUci) : null),
    [controller.currentLastMoveUci]
  );
  const lastMoveSquareTints = useBoardMoveSquareTints(
    lastMove,
    theme.colors.board.lastMoveSquare
  );

  const prevBoardFenRef = useRef<string | null>(null);
  const lastMoveHapticMsRef = useRef<number>(0);
  useEffect(() => {
    const prevFen = prevBoardFenRef.current;
    prevBoardFenRef.current = controller.currentFen;
    if (prevFen === null || prevFen === controller.currentFen || !moveFeedbackClient) {
      return;
    }
    const now = Date.now();
    if (controller.isFastForwarding && now - lastMoveHapticMsRef.current < 75) {
      return;
    }
    lastMoveHapticMsRef.current = now;
    const cue =
      (controller.currentLastMoveUci
        ? moveFeedbackCueForMove(prevFen, controller.currentLastMoveUci)
        : null) ?? "move";
    void emitCommittedMoveFeedback(
      moveFeedbackClient,
      { actor: "user", cue },
      practiceService.getSettings().moveFeedback
    );
  }, [
    controller.currentFen,
    controller.currentLastMoveUci,
    controller.isFastForwarding,
    moveFeedbackClient,
    practiceService
  ]);

  const handleBoardMove = (result: MoveResult) => {
    controller.submitBoardMove(formatUci(result.move));
  };

  const isScanning =
    controller.scanPhase === "scanning_pass1" || controller.scanPhase === "extracting_pass2";

  const scanBanner = renderScanBanner({
    scanPhase: controller.scanPhase,
    completedPlies: controller.scanProgress.completedPlies,
    totalPlies: controller.scanProgress.totalPlies,
    onResume: controller.resumeAnalysis,
    styles,
    t
  });

  const studied = useRef(new Set<number>());
  useEffect(() => { studied.current.clear(); }, [game.id]);
  const previousPly = useRef(controller.currentPly);
  useEffect(() => {
    if (controller.isFastForwarding) return;
    if (controller.currentPly !== previousPly.current && controller.currentPlyEval) {
      studied.current.add(controller.currentPly);
    }
    previousPly.current = controller.currentPly;
  }, [controller.currentPly, controller.currentPlyEval, controller.isFastForwarding]);
  const activeSelectedPly = controller.currentPly;

  const boardStage = (
    <View
      onLayout={(event) => {
        const width = Math.floor(event.nativeEvent.layout.width);
        if (width > 0) {
          setMeasuredStageWidth((prev) => (prev === width ? prev : width));
        }
      }}
      style={styles.boardSection}
      testID="game-review-board-section"
    >
      {useHorizontalEvalBar ? (
        <EvalBar
          flipped={controller.flipped}
          hidden={false}
          orientation="horizontal"
          score={controller.currentScore}
          whiteWinPercent={controller.currentWhiteWinPercent}
        />
      ) : null}

      <View style={styles.boardRow}>
        {!useHorizontalEvalBar ? (
          <EvalBar
            flipped={controller.flipped}
            hidden={false}
            length={boardSize}
            orientation="vertical"
            score={controller.currentScore}
            whiteWinPercent={controller.currentWhiteWinPercent}
          />
        ) : null}

        <View
          style={[styles.boardFrame, { width: boardSize, height: boardSize }]}
          testID="game-review-board-frame"
        >
          <BoardComponent
            boardSize={boardSize}
            colors={boardColors as Record<string, string | undefined>}
            fen={controller.currentFen}
            flipped={controller.flipped}
            gestureEnabled={true}
            onMove={handleBoardMove}
            spriteSource={pieceSprite}
            withLetters={false}
            withNumbers={false}
            {...(lastMoveSquareTints === undefined
              ? {}
              : { squareHighlights: lastMoveSquareTints })}
          />
          <BoardCoordinateOverlay boardSize={boardSize} flipped={controller.flipped} />
          {controller.boardArrows.length > 0 ? (
            <GameReviewArrowOverlay
              arrows={controller.boardArrows}
              boardSize={boardSize}
              flipped={controller.flipped}
            />
          ) : null}
          {!controller.whyOpen &&
          !controller.bestMoveRevealed &&
          controller.currentPlyEval &&
          controller.currentLastMoveUci ? (
            <MoveClassificationBadgeOverlay
              boardSize={boardSize}
              classification={controller.currentPlyEval.classification}
              flipped={controller.flipped}
              moveUci={controller.currentLastMoveUci}
            />
          ) : null}
        </View>
      </View>
    </View>
  );

  const panelsContent = (
    <View style={styles.panelsStack}>
      <MoveVerdictStrip
        bestMoveRevealed={controller.bestMoveRevealed}
        canRevealBestMove={controller.canRevealBestMove}
        lookupState={controller.lookupState}
        criticalCount={controller.criticalPlies.length}
        currentPly={activeSelectedPly}
        currentPlyEval={controller.currentPlyEval}
        hasNextCritical={controller.hasNextCritical}
        isScanning={isScanning}
        onNextCritical={controller.jumpToNextCriticalPly}
        onToggleBestMove={controller.toggleBestMoveReveal}
        onToggleWhy={controller.toggleWhyRefutation}
        revealedBestMoveSan={controller.revealedBestMoveSan}
        whyOpen={controller.whyOpen}
      />

      {controller.whyOpen ? (
        <WhyRefutationPanel
          autoPlaying={controller.whyAutoPlaying}
          baseFen={controller.whyBaseFen}
          error={controller.whyError}
          loading={controller.whyLoading}
          moves={controller.whyMoves}
          onClose={controller.closeWhyRefutation}
          onSelectStep={controller.selectWhyStep}
          onStepBackward={controller.stepWhyBackward}
          onStepForward={controller.stepWhyForward}
          onToggleAutoPlay={controller.toggleWhyAutoPlay}
          step={controller.whyStep}
        />
      ) : null}

      <EvalGraph
        onSelectPly={controller.selectPly}
        points={controller.evalGraphPoints}
        selectedPly={activeSelectedPly}
        totalPlies={controller.scanProgress.totalPlies}
      />

      <MoveListStrip
        currentPly={activeSelectedPly}
        evalByPly={controller.evalByPly}
        onSelectPly={controller.selectPly}
        onStepFirst={controller.stepFirst}
        onStepLast={controller.stepLast}
        onStepNext={controller.stepNext}
        onStepPrev={controller.stepPrev}
        onToggleFlip={controller.toggleFlip}
        plies={controller.parsedGame?.plies ?? []}
        suppressAutoScroll={controller.isFastForwarding}
      />

      {!guideSeen ? (
        <ContextualGuideCard
          body={t("onboarding.gameReviewTip.body")}
          dismissLabel={t("onboarding.gotIt")}
          dismissTestID="game-review-guide-dismiss"
          icon="whatsNew"
          testID="game-review-first-use-guide"
          title={t("onboarding.gameReviewTip.title")}
          tone="accent"
          onDismiss={() => {
            const settings = practiceService.getSettings();
            practiceService.saveSettings({
              ...settings,
              onboarding: {
                ...(settings.onboarding ?? defaultOnboardingGuideProgress()),
                gameReviewGuideSeen: true
              }
            });
            setGuideSeen(true);
          }}
        />
      ) : null}

      {controller.freeAnalysisOpen ? (
        <LiveEngineLinesPanel
          disabled={false}
          error={controller.freeAnalysisError}
          explorationPliesCount={controller.explorationPliesCount}
          fen={controller.currentFen}
          isExploringOffLine={controller.isExploringOffLine}
          lines={controller.freeAnalysisLines}
          loading={controller.freeAnalysisLoading}
          onPlayMove={controller.playEngineLineMove}
          onReturnToGame={controller.returnToGameLine}
          onToggleShowArrows={controller.toggleShowEngineArrows}
          showArrows={controller.showEngineArrows}
        />
      ) : null}

      {controller.analysisStatus === "complete" || controller.userPuzzles.length > 0 ? (
        <GameReviewSummaryCard
          blackPlayerName={game.black.username}
          enrolledPuzzleIds={controller.enrolledPuzzleIds}
          removedPuzzleIds={controller.removedPuzzleIds}
          userRating={controller.effectiveUserRating}
          onEnrollRecommendedPuzzles={controller.enrollRecommendedPuzzlesInReview}
          onEnrollAllPuzzles={controller.enrollAllPuzzlesInReview}
          onPracticeGamePuzzles={
            onPracticeGamePuzzles ? () => onPracticeGamePuzzles(game.id) : undefined
          }
          onReanalyzeGame={
            Boolean(engine) && !isScanning ? controller.reanalyzeGame : undefined
          }
          onSelectPuzzle={(puzzle) => {
            if (onPracticeGamePuzzles) {
              const puzzleIds = controller.summary.puzzles.map((item) => item.id);
              const initialIndex = Math.max(0, puzzleIds.indexOf(puzzle.id));
              onPracticeGamePuzzles(game.id, { puzzleIds, initialIndex });
              return;
            }
            const index = controller.keyMoments.findIndex(
              (item) => item.kind === "puzzle" && item.puzzle.id === puzzle.id
            );
            if (index >= 0) {
              controller.selectKeyMoment(index);
            } else {
              controller.selectPly(puzzle.gamePly);
            }
          }}
          onToggleReviewEnrollment={controller.togglePuzzleReviewEnrollment}
          summary={controller.summary}
          whitePlayerName={game.white.username}
        />
      ) : null}

      {onDeleteGame ? (
        deleteConfirmOpen ? (
          <View style={styles.deleteConfirmCard} testID="game-review-delete-confirm">
            <AppText tone="secondary" variant="footnote">
              {t("gameReview.delete.confirmBody")}
            </AppText>
            <View style={styles.deleteConfirmActions}>
              <Button
                label={t("gameReview.delete.confirmAction")}
                size="compact"
                testID="game-review-delete-confirm-submit"
                variant="destructive"
                onPress={() => {
                  setDeleteConfirmOpen(false);
                  onDeleteGame(game.id);
                }}
              />
              <Button
                label={t("common.cancel")}
                size="compact"
                testID="game-review-delete-confirm-cancel"
                variant="secondary"
                onPress={() => setDeleteConfirmOpen(false)}
              />
            </View>
          </View>
        ) : (
          <View style={styles.deleteRow}>
            <Button
              label={t("gameReview.delete.action")}
              size="compact"
              testID="game-review-delete-game"
              variant="plain"
              onPress={() => setDeleteConfirmOpen(true)}
            />
          </View>
        )
      ) : null}
    </View>
  );

  const resolvedWhiteName =
    game.platform === "pgn" && game.white.username === "White"
      ? t("common.white")
      : game.white.username || t("common.white");
  const resolvedBlackName =
    game.platform === "pgn" && game.black.username === "Black"
      ? t("common.black")
      : game.black.username || t("common.black");
  const headerTitle = t("gameReview.header.vsTitle", {
    white: resolvedWhiteName,
    black: resolvedBlackName
  });

  const headerTitleNode = (
    <AppText
      numberOfLines={layout.isLargeText ? 2 : 1}
      style={[
        styles.headerTitle,
        layout.isLargeText ? styles.headerTitleLargeText : null
      ]}
      variant="headline"
    >
      {headerTitle}
    </AppText>
  );

  const analysisToggleNode = (
    <Pressable
      accessibilityLabel={
        controller.freeAnalysisOpen
          ? t("gameReview.header.engineActive")
          : t("gameReview.header.engineToggle")
      }
      accessibilityRole="button"
      accessibilityState={{ selected: controller.freeAnalysisOpen }}
      onPress={controller.toggleFreeAnalysis}
      style={({ pressed }) => [
        styles.analysisToggleButton,
        layout.isCompactLandscape ? styles.analysisToggleButtonCompact : null,
        controller.freeAnalysisOpen ? styles.analysisToggleButtonActive : null,
        pressed ? styles.pressed : null
      ]}
      testID="game-review-engine-toggle"
    >
      <Icon
        color={
          controller.freeAnalysisOpen
            ? theme.colors.text.onAccent
            : theme.colors.accent.s600
        }
        name="search"
        size={15}
        weight="semibold"
      />
      <AppText
        maxFontSizeMultiplier={1.35}
        numberOfLines={1}
        style={
          controller.freeAnalysisOpen
            ? styles.analysisToggleLabelActive
            : styles.analysisToggleLabel
        }
        variant="footnote"
      >
        {t("common.analysis")}
      </AppText>
    </Pressable>
  );

  const headerBar = (
    <View style={layout.usesSessionRail ? styles.railHeader : styles.header}>
      <View
        style={[
          styles.headerTopRow,
          layout.isLargeText ? styles.headerTopRowWrap : null,
          !layout.usesSessionRail && layout.isRegularWidth ? styles.portraitColumnWide : null
        ]}
      >
        {onBack ? (
          <Button
            icon="chevronLeft"
            label={t("gameReview.header.back")}
            onPress={() => {
              onStudyFinished?.(studied.current.size);
              onBack();
            }}
            size="compact"
            testID="game-review-back"
            variant="plain"
          />
        ) : null}
        {!layout.isLargeText ? headerTitleNode : null}
        {analysisToggleNode}
      </View>
      {layout.isLargeText ? (
        <View
          style={!layout.usesSessionRail && layout.isRegularWidth ? styles.portraitColumnWide : null}
        >
          {headerTitleNode}
        </View>
      ) : null}
    </View>
  );

  const railHeight = Math.min(
    Math.max(0, layout.contentHeight - PRACTICE_UI_PADDING * 2),
    Math.max(boardSize, layout.isRegularWidth ? 460 : 320)
  );

  return (
    <View style={styles.screen} testID="game-review-screen">
      {!layout.usesSessionRail ? headerBar : null}
      {!layout.usesSessionRail ? scanBanner : null}

      {controller.parseError ? (
        <View style={styles.errorBox} testID="game-review-parse-error">
          <AppText tone="negative" variant="subheadline">
            {t("games.error.invalidPgn")}
          </AppText>
        </View>
      ) : layout.usesSessionRail ? (
        <View style={[styles.railLayout, { gap: railGap }]} testID="game-review-rail-layout">
          <View style={styles.railBoardColumn}>{boardStage}</View>
          <View style={[styles.railSideColumn, { width: railWidth, height: railHeight }]}>
            {headerBar}
            {scanBanner}
            <ScrollView
              contentContainerStyle={styles.railPanelsContent}
              showsVerticalScrollIndicator={false}
              style={styles.railPanelsScroll}
            >
              {panelsContent}
            </ScrollView>
          </View>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[
            styles.portraitContent,
            layout.isRegularWidth ? styles.portraitColumnWide : null
          ]}
          style={styles.portraitScroll}
          testID="game-review-portrait-scroll"
        >
          {boardStage}
          {panelsContent}
        </ScrollView>
      )}
    </View>
  );
}

function renderScanBanner({
  scanPhase,
  completedPlies,
  totalPlies,
  onResume,
  styles,
  t
}: {
  scanPhase: ReturnType<typeof useGameReviewController>["scanPhase"];
  completedPlies: number;
  totalPlies: number;
  onResume: () => void;
  styles: ReturnType<typeof useStyles>;
  t: TranslateFn;
}): React.JSX.Element | null {
  if (scanPhase === "scanning_pass1") {
    const progressPct =
      totalPlies > 0 ? Math.max(4, Math.min(100, Math.round((completedPlies / totalPlies) * 100))) : 15;
    const statusText =
      totalPlies <= 0
        ? t("gameReview.status.analyzing")
        : t("gameReview.status.analyzingPercent", {
            percent: Math.min(99, Math.round((completedPlies / totalPlies) * 100))
          });
    return (
      <View style={styles.scanProgressWrap} testID="game-review-scan-banner">
        <View style={styles.scanProgressTrack}>
          <View style={[styles.scanProgressFill, { width: `${progressPct}%` }]} />
        </View>
        <View style={styles.scanProgressRow}>
          <AppText tone="secondary" variant="caption">
            {statusText}
          </AppText>
        </View>
      </View>
    );
  }
  if (scanPhase === "extracting_pass2") {
    return (
      <View style={styles.scanProgressWrap} testID="game-review-scan-banner">
        <View style={styles.scanProgressTrack}>
          <View style={[styles.scanProgressFill, { width: "100%" }]} />
        </View>
        <View style={styles.scanProgressRow}>
          <AppText tone="secondary" variant="caption">
            {t("gameReview.status.extractingPuzzles")}
          </AppText>
        </View>
      </View>
    );
  }
  if (scanPhase === "paused") {
    const pausedLabel =
      totalPlies <= 0
        ? t("gameReview.status.paused")
        : t("gameReview.status.pausedPercent", {
            percent: Math.min(99, Math.round((completedPlies / totalPlies) * 100))
          });
    return (
      <View style={styles.scanBanner} testID="game-review-scan-paused">
        <Badge label={pausedLabel} tone="warning" />
        <Button
          label={t("gameReview.status.resume")}
          onPress={onResume}
          size="compact"
          testID="game-review-resume-scan"
          variant="secondary"
        />
      </View>
    );
  }
  if (scanPhase === "error") {
    return (
      <View style={styles.scanBanner} testID="game-review-scan-error">
        <AppText style={styles.scanErrorText} tone="negative" variant="footnote">
          {t("gameReview.status.error")}
        </AppText>
        <Button
          label={t("gameReview.status.retry")}
          onPress={onResume}
          size="compact"
          testID="game-review-retry-scan"
          variant="secondary"
        />
      </View>
    );
  }
  return null;
}

function GameReviewArrowOverlay({
  arrows,
  boardSize,
  flipped
}: {
  arrows: readonly GameReviewBoardArrow[];
  boardSize: number;
  flipped: boolean;
}): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const squareSize = boardSize / 8;

  return (
    <View
      pointerEvents="none"
      style={[styles.arrowOverlay, { width: boardSize, height: boardSize }]}
      testID="game-review-arrow-overlay"
    >
      {arrows.map((arrow) => {
        const from = arrowFromTo(arrow.move);
        if (!from) {
          return null;
        }
        const stroke =
          arrow.role === "best" || arrow.role === "highlight"
            ? theme.colors.positive.s600
            : arrow.role === "blunder"
              ? theme.colors.danger.s600
              : theme.colors.accent.s600;

        const opacity = arrow.selected
          ? 0.86
          : arrow.role === "blunder"
            ? 0.68
            : 0.42;

        return (
          <View key={`${arrow.role}-${arrow.move}`} testID={`game-review-arrow-${arrow.role}-${arrow.move}`}>
            <ArrowHint
              boardSize={boardSize}
              flipped={flipped}
              from={from}
              move={arrow.move}
              opacity={opacity}
              selected={Boolean(arrow.selected)}
              squareSize={squareSize}
              stroke={stroke}
            />
          </View>
        );
      })}
    </View>
  );
}

function MoveClassificationBadgeOverlay({
  boardSize,
  classification,
  flipped,
  moveUci
}: {
  boardSize: number;
  classification: GamePlyEvaluation["classification"];
  flipped: boolean;
  moveUci: string;
}): React.JSX.Element | null {
  const styles = useStyles();
  const theme = useTheme();
  const normalized = normalizeUciMove(moveUci);
  if (normalized.length < 4) {
    return null;
  }
  const destSquare = normalized.slice(2, 4);
  const fileIndex = destSquare.charCodeAt(0) - 97;
  const rankNumber = Number(destSquare[1]);
  if (fileIndex < 0 || fileIndex > 7 || !Number.isInteger(rankNumber) || rankNumber < 1 || rankNumber > 8) {
    return null;
  }
  const col = flipped ? 7 - fileIndex : fileIndex;
  const row = flipped ? rankNumber - 1 : 8 - rankNumber;
  const squareSize = boardSize / 8;
  const badgeSize = Math.max(18, Math.min(24, Math.round(squareSize * 0.44)));
  const left = Math.min(boardSize - badgeSize - 1, Math.max(1, (col + 1) * squareSize - badgeSize * 0.72));
  const top = Math.min(boardSize - badgeSize - 1, Math.max(1, row * squareSize - badgeSize * 0.22));
  const meta = classificationBadgeMeta(classification, theme.colors);

  return (
    <View
      pointerEvents="none"
      style={[
        styles.squareBadge,
        {
          backgroundColor: meta.bgColor,
          height: badgeSize,
          left,
          minWidth: badgeSize,
          top
        }
      ]}
      testID={`game-review-square-badge-${classification}`}
    >
      <AppText
        maxFontSizeMultiplier={1.0}
        style={[styles.squareBadgeText, { color: meta.textColor }]}
        variant="caption"
      >
        {meta.glyph}
      </AppText>
    </View>
  );
}

function MoveVerdictStrip({
  bestMoveRevealed,
  canRevealBestMove,
  lookupState,
  criticalCount,
  currentPly,
  currentPlyEval,
  hasNextCritical,
  isScanning,
  onNextCritical,
  onToggleBestMove,
  onToggleWhy,
  revealedBestMoveSan,
  whyOpen
}: {
  bestMoveRevealed: boolean;
  canRevealBestMove: boolean;
  lookupState: ReturnType<typeof useGameReviewController>["lookupState"];
  criticalCount: number;
  currentPly: number;
  currentPlyEval: GamePlyEvaluation | null;
  hasNextCritical: boolean;
  isScanning: boolean;
  onNextCritical: () => void;
  onToggleBestMove: () => void;
  onToggleWhy: () => void;
  revealedBestMoveSan: string | null;
  whyOpen: boolean;
}): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { t } = useTranslation();
  const canExplainWhy = Boolean(
    currentPlyEval && isSuboptimalClassification(currentPlyEval.classification)
  );

  let leftContent: React.JSX.Element;
  if (currentPly <= 0) {
    leftContent = (
      <AppText numberOfLines={1} tone="secondary" variant="footnote">
        {t("gameReview.verdict.startPosition")}
      </AppText>
    );
  } else if (!currentPlyEval) {
    leftContent = (
      <AppText numberOfLines={1} tone="secondary" variant="footnote">
        {isScanning ? t("gameReview.verdict.evaluating") : "—"}
      </AppText>
    );
  } else {
    const meta = classificationBadgeMeta(currentPlyEval.classification, theme.colors);
    const classificationLabel = t(`gameReview.classification.${currentPlyEval.classification}`);
    const moveTag = `${formatMoveNumberTag(currentPlyEval.moveNumber, currentPlyEval.color)} ${currentPlyEval.san}`;
    const evalLabel = formatEvalLabel(currentPlyEval.scoreAfter);

    leftContent = (
      <View style={styles.verdictLeft}>
        <View
          style={[styles.verdictGlyph, { backgroundColor: meta.bgColor }]}
          testID="game-review-verdict-badge"
        >
          <AppText
            maxFontSizeMultiplier={1.1}
            style={[styles.verdictGlyphText, { color: meta.textColor }]}
            variant="caption"
          >
            {meta.glyph}
          </AppText>
        </View>
        <View style={styles.verdictTextStack}>
          <AppText numberOfLines={2} style={styles.verdictText} variant="footnote">
            {`${moveTag} · ${classificationLabel} (${evalLabel})`}
          </AppText>
          {bestMoveRevealed && revealedBestMoveSan ? (
            <AppText
              numberOfLines={1}
              style={styles.verdictBestText}
              testID="game-review-best-move-label"
              variant="caption"
            >
              {t("gameReview.verdict.bestMove", { move: revealedBestMoveSan })}
            </AppText>
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={styles.verdictBar} testID="game-review-verdict-bar">
      <View style={styles.verdictMain}>{leftContent}</View>
      <View style={styles.criticalNavRow}>
        {canRevealBestMove ? (
          <Pressable
            accessibilityLabel={lookupState === "failed" ? t("gameReview.status.retry") : t("gameReview.verdict.bestA11y")}
            accessibilityRole="button"
            accessibilityState={{ selected: bestMoveRevealed, busy: lookupState === "loading" }}
            disabled={lookupState === "loading"}
            onPress={onToggleBestMove}
            style={({ pressed }) => [
              styles.bestButton,
              bestMoveRevealed ? styles.bestButtonActive : null,
              pressed ? styles.pressed : null
            ]}
            testID="game-review-best-button"
          >
            <AppText
              maxFontSizeMultiplier={1.2}
              style={bestMoveRevealed ? styles.bestButtonTextActive : styles.bestButtonText}
              variant="caption"
            >
              {lookupState === "loading" ? "…" : lookupState === "failed"
                ? t("gameReview.status.retry") : t("gameReview.verdict.best")}
            </AppText>
          </Pressable>
        ) : null}
        {canExplainWhy ? (
          <Pressable
            accessibilityLabel={t("gameReview.verdict.why")}
            accessibilityRole="button"
            accessibilityState={{ selected: whyOpen }}
            onPress={onToggleWhy}
            style={({ pressed }) => [
              styles.whyButton,
              whyOpen ? styles.whyButtonActive : null,
              pressed ? styles.pressed : null
            ]}
            testID="game-review-why-button"
          >
            <AppText
              maxFontSizeMultiplier={1.2}
              style={whyOpen ? styles.whyButtonTextActive : styles.whyButtonText}
              variant="caption"
            >
              {t("gameReview.verdict.why")}
            </AppText>
          </Pressable>
        ) : null}
        {criticalCount > 0 ? (
          <Pressable
            accessibilityLabel={t("gameReview.verdict.nextKeyA11y")}
            accessibilityRole="button"
            accessibilityState={{ disabled: !hasNextCritical }}
            disabled={!hasNextCritical}
            onPress={onNextCritical}
            style={({ pressed }) => [
              styles.criticalNavButton,
              !hasNextCritical ? styles.criticalNavButtonDisabled : null,
              pressed && hasNextCritical ? styles.pressed : null
            ]}
            testID="game-review-next-critical"
          >
            <AppText maxFontSizeMultiplier={1.2} style={styles.criticalNavText} variant="caption">
              {t("gameReview.verdict.nextKey")}
            </AppText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function WhyRefutationPanel({
  autoPlaying,
  baseFen,
  error,
  loading,
  moves,
  onClose,
  onSelectStep,
  onStepBackward,
  onStepForward,
  onToggleAutoPlay,
  step
}: {
  autoPlaying: boolean;
  baseFen: string | null;
  error: string | null;
  loading: boolean;
  moves: readonly string[];
  onClose: () => void;
  onSelectStep: (step: number) => void;
  onStepBackward: () => void;
  onStepForward: () => void;
  onToggleAutoPlay: () => void;
  step: number;
}): React.JSX.Element {
  const styles = useStyles();
  const { t } = useTranslation();
  const scrollRef = useRef<ScrollView | null>(null);
  const chipOffsetsRef = useRef<Map<number, { x: number; width: number }>>(new Map());
  const scrollViewportWidthRef = useRef<number>(0);

  const tokens = useMemo(
    () => (baseFen && moves.length > 0 ? formatPvMoveTokens(baseFen, moves, 8) : []),
    [baseFen, moves]
  );

  useEffect(() => {
    const layout = chipOffsetsRef.current.get(step);
    if (!layout || !scrollRef.current?.scrollTo) {
      return;
    }
    const viewportWidth = scrollViewportWidthRef.current;
    const targetX = Math.max(0, layout.x - Math.max(0, (viewportWidth - layout.width) / 2));
    scrollRef.current.scrollTo({ x: targetX, animated: true });
  }, [step]);

  const autoPlayLabel = autoPlaying
    ? t("gameReview.why.pause")
    : step >= tokens.length && tokens.length > 0
      ? t("gameReview.why.replay")
      : t("gameReview.why.play");

  return (
    <View style={styles.whyPanel} testID="game-review-why-panel">
      <View style={styles.whyPanelHeader}>
        <AppText numberOfLines={1} style={styles.whyPanelTitle} tone="secondary" variant="caption">
          {tokens.length > 0
            ? t("gameReview.why.titleWithProgress", { step, total: tokens.length })
            : t("gameReview.why.title")}
        </AppText>
        <View style={styles.whyPanelActions}>
          {tokens.length > 0 ? (
            <>
              {tokens.length > 1 ? (
                <Pressable
                  accessibilityLabel={autoPlayLabel}
                  accessibilityRole="button"
                  onPress={onToggleAutoPlay}
                  style={({ pressed }) => [
                    styles.whyControlChip,
                    autoPlaying ? styles.whyControlChipActive : null,
                    pressed ? styles.pressed : null
                  ]}
                  testID="game-review-why-autoplay"
                >
                  <AppText
                    maxFontSizeMultiplier={1.2}
                    style={autoPlaying ? styles.whyControlTextActive : styles.whyControlText}
                    variant="caption"
                  >
                    {autoPlayLabel}
                  </AppText>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityLabel={t("gameReview.why.prevA11y")}
                accessibilityRole="button"
                accessibilityState={{ disabled: step <= 0 }}
                disabled={step <= 0}
                onPress={onStepBackward}
                style={({ pressed }) => [
                  styles.whyControlChip,
                  step <= 0 ? styles.whyControlChipDisabled : null,
                  pressed && step > 0 ? styles.pressed : null
                ]}
                testID="game-review-why-prev"
              >
                <AppText maxFontSizeMultiplier={1.2} style={styles.whyControlText} variant="caption">
                  ‹
                </AppText>
              </Pressable>
              <Pressable
                accessibilityLabel={t("gameReview.why.nextA11y")}
                accessibilityRole="button"
                accessibilityState={{ disabled: step >= tokens.length }}
                disabled={step >= tokens.length}
                onPress={onStepForward}
                style={({ pressed }) => [
                  styles.whyControlChip,
                  step >= tokens.length ? styles.whyControlChipDisabled : null,
                  pressed && step < tokens.length ? styles.pressed : null
                ]}
                testID="game-review-why-next"
              >
                <AppText maxFontSizeMultiplier={1.2} style={styles.whyControlText} variant="caption">
                  ›
                </AppText>
              </Pressable>
            </>
          ) : null}
          <Pressable
            accessibilityLabel={t("gameReview.why.closeA11y")}
            accessibilityRole="button"
            onPress={onClose}
            style={({ pressed }) => [styles.whyControlChip, pressed ? styles.pressed : null]}
            testID="game-review-why-close"
          >
            <AppText maxFontSizeMultiplier={1.2} style={styles.whyControlText} variant="caption">
              ×
            </AppText>
          </Pressable>
        </View>
      </View>
      {error ? (
        <AppText tone="negative" variant="footnote">
          {t("gameReview.engine.unavailable")}
        </AppText>
      ) : loading ? (
        <AppText testID="game-review-why-loading" tone="secondary" variant="footnote">
          {t("gameReview.why.loading")}
        </AppText>
      ) : tokens.length > 0 ? (
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={styles.whyMovesContent}
          horizontal
          onLayout={(event) => {
            scrollViewportWidthRef.current = event.nativeEvent.layout.width;
          }}
          showsHorizontalScrollIndicator={false}
          style={styles.whyMovesScroll}
          testID="game-review-why-san"
        >
          <Pressable
            accessibilityLabel={t("gameReview.moveStrip.start")}
            accessibilityRole="button"
            accessibilityState={{ selected: step === 0 }}
            onLayout={(event) => {
              chipOffsetsRef.current.set(0, {
                x: event.nativeEvent.layout.x,
                width: event.nativeEvent.layout.width
              });
            }}
            onPress={() => onSelectStep(0)}
            style={[styles.whyMoveChip, step === 0 ? styles.whyMoveChipSelected : null]}
            testID="game-review-why-step-0"
          >
            <AppText
              maxFontSizeMultiplier={1.3}
              style={step === 0 ? styles.whyMoveChipTextSelected : styles.whyMoveChipText}
              variant="footnote"
            >
              {t("gameReview.moveStrip.start")}
            </AppText>
          </Pressable>
          {tokens.map((token) => {
            const selected = token.step === step;
            return (
              <Pressable
                key={`why-step-${token.step}-${token.uci}`}
                accessibilityLabel={token.label}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onLayout={(event) => {
                  chipOffsetsRef.current.set(token.step, {
                    x: event.nativeEvent.layout.x,
                    width: event.nativeEvent.layout.width
                  });
                }}
                onPress={() => onSelectStep(token.step)}
                style={[styles.whyMoveChip, selected ? styles.whyMoveChipSelected : null]}
                testID={`game-review-why-step-${token.step}`}
              >
                <AppText
                  maxFontSizeMultiplier={1.3}
                  style={selected ? styles.whyMoveChipTextSelected : styles.whyMoveChipText}
                  variant="footnote"
                >
                  {token.label}
                </AppText>
              </Pressable>
            );
          })}
        </ScrollView>
      ) : (
        <AppText tone="secondary" variant="footnote">
          {t("gameReview.why.unavailable")}
        </AppText>
      )}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  screen: {
    backgroundColor: theme.colors.surfaceRaised,
    flex: 1
  },
  header: {
    backgroundColor: theme.colors.surfaceRaised,
    borderBottomColor: theme.colors.border.default,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
    paddingHorizontal: REVIEW_CONTENT_HORIZONTAL_PADDING,
    paddingVertical: 6
  },
  headerTopRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between"
  },
  headerTopRowWrap: {
    flexWrap: "wrap",
    rowGap: 6
  },
  headerTitle: {
    flex: 1,
    minWidth: 0,
    textAlign: "center"
  },
  headerTitleLargeText: {
    flex: 0,
    textAlign: "left"
  },
  scanProgressWrap: {
    backgroundColor: theme.colors.surface,
    borderBottomColor: theme.colors.border.default,
    borderBottomWidth: 1
  },
  scanProgressTrack: {
    backgroundColor: theme.colors.surfaceStrong,
    height: 3,
    overflow: "hidden",
    width: "100%"
  },
  scanProgressFill: {
    backgroundColor: theme.colors.accent.fill,
    height: "100%"
  },
  scanProgressRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    paddingHorizontal: PRACTICE_UI_PADDING,
    paddingVertical: 3
  },
  scanBanner: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderBottomColor: theme.colors.border.default,
    borderBottomWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    justifyContent: "space-between",
    paddingHorizontal: PRACTICE_UI_PADDING,
    paddingVertical: 6
  },
  scanErrorText: {
    flex: 1
  },
  errorBox: {
    padding: PRACTICE_UI_PADDING
  },
  portraitScroll: {
    flex: 1
  },
  portraitContent: {
    gap: 10,
    paddingBottom: 20,
    paddingHorizontal: REVIEW_CONTENT_HORIZONTAL_PADDING,
    paddingTop: 10
  },
  portraitColumnWide: {
    alignSelf: "center",
    maxWidth: REGULAR_PORTRAIT_MAX_WIDTH,
    width: "100%"
  },
  railHeader: {
    borderBottomColor: theme.colors.border.default,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: 10
  },
  railLayout: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    justifyContent: "center",
    padding: PRACTICE_UI_PADDING
  },
  railBoardColumn: {
    alignItems: "center",
    justifyContent: "center"
  },
  railSideColumn: {
    flexShrink: 0,
    gap: 10
  },
  railPanelsScroll: {
    flex: 1
  },
  railPanelsContent: {
    gap: 10,
    paddingBottom: 24
  },
  boardSection: {
    alignItems: "center",
    gap: 6
  },
  boardRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6,
    justifyContent: "center"
  },
  boardFrame: {
    borderColor: theme.colors.border.strong,
    borderRadius: theme.radius[8],
    borderWidth: 1,
    overflow: "hidden",
    position: "relative"
  },
  arrowOverlay: {
    left: 0,
    position: "absolute",
    top: 0,
    zIndex: 12
  },
  squareBadge: {
    alignItems: "center",
    borderColor: theme.colors.surface,
    borderRadius: 999,
    borderWidth: 1.5,
    justifyContent: "center",
    paddingHorizontal: 3,
    position: "absolute",
    zIndex: 14
  },
  squareBadgeText: {
    fontSize: 10,
    fontWeight: theme.fontWeight.bold,
    lineHeight: 12,
    textAlign: "center"
  },
  verdictBar: {
    alignItems: "center",
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.control,
    borderWidth: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 8,
    rowGap: 6,
    justifyContent: "space-between",
    minHeight: 38,
    paddingHorizontal: 10,
    paddingVertical: 6
  },
  verdictMain: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 160
  },
  verdictLeft: {
    alignItems: "center",
    flexDirection: "row",
    gap: 6
  },
  verdictGlyph: {
    alignItems: "center",
    borderRadius: 999,
    height: 20,
    justifyContent: "center",
    minWidth: 20,
    paddingHorizontal: 4
  },
  verdictGlyphText: {
    fontSize: 10.5,
    fontWeight: theme.fontWeight.bold,
    lineHeight: 13
  },
  verdictTextStack: {
    flex: 1,
    gap: 1,
    minWidth: 0
  },
  verdictText: {
    color: theme.colors.text.primary,
    fontWeight: theme.fontWeight.semibold
  },
  verdictBestText: {
    color: theme.colors.positive.s700,
    fontWeight: theme.fontWeight.bold
  },
  criticalNavRow: {
    alignItems: "center",
    columnGap: 4,
    flexDirection: "row",
    flexShrink: 1,
    flexWrap: "wrap",
    maxWidth: "100%",
    rowGap: 6
  },
  criticalNavButton: {
    alignItems: "center",
    backgroundColor: theme.colors.accent.s100,
    borderColor: theme.colors.accent.s300,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 28,
    paddingHorizontal: 10,
    paddingVertical: 3
  },
  criticalNavButtonDisabled: {
    backgroundColor: theme.colors.surfaceSunken,
    borderColor: theme.colors.border.default,
    opacity: 0.45
  },
  criticalNavText: {
    color: theme.colors.accent.s600,
    fontWeight: theme.fontWeight.bold
  },
  analysisToggleButton: {
    alignItems: "center",
    backgroundColor: theme.colors.accent.s100,
    borderColor: theme.colors.accent.s300,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    flexDirection: "row",
    flexShrink: 0,
    gap: 5,
    justifyContent: "center",
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 6
  },
  analysisToggleButtonCompact: {
    paddingHorizontal: 9
  },
  analysisToggleButtonActive: {
    backgroundColor: theme.colors.accent.fill,
    borderColor: theme.colors.accent.fill
  },
  analysisToggleLabel: {
    color: theme.colors.accent.s600,
    fontWeight: theme.fontWeight.semibold
  },
  analysisToggleLabelActive: {
    color: theme.colors.text.onAccent,
    fontWeight: theme.fontWeight.semibold
  },
  bestButton: {
    alignItems: "center",
    backgroundColor: theme.colors.success.s50,
    borderColor: theme.colors.success.s200,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 28,
    paddingHorizontal: 8,
    paddingVertical: 3
  },
  bestButtonActive: {
    backgroundColor: theme.colors.positive.s600,
    borderColor: theme.colors.positive.s600
  },
  bestButtonText: {
    color: theme.colors.positive.s700,
    fontWeight: theme.fontWeight.bold
  },
  bestButtonTextActive: {
    color: theme.colors.text.onTone,
    fontWeight: theme.fontWeight.bold
  },
  whyButton: {
    alignItems: "center",
    backgroundColor: theme.colors.danger.s50,
    borderColor: theme.colors.danger.s200,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 28,
    paddingHorizontal: 8,
    paddingVertical: 3
  },
  whyButtonActive: {
    backgroundColor: theme.colors.danger.s600,
    borderColor: theme.colors.danger.s600
  },
  whyButtonText: {
    color: theme.colors.danger.s600,
    fontWeight: theme.fontWeight.bold
  },
  whyButtonTextActive: {
    color: theme.colors.text.onTone,
    fontWeight: theme.fontWeight.bold
  },
  whyPanel: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.danger.s200,
    borderRadius: theme.shape.card,
    borderWidth: 1,
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8
  },
  whyPanelHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    justifyContent: "space-between"
  },
  whyPanelTitle: {
    flex: 1,
    fontWeight: theme.fontWeight.semibold
  },
  whyPanelActions: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 0,
    gap: 4
  },
  whyControlChip: {
    alignItems: "center",
    backgroundColor: theme.colors.surfaceSunken,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.capsule,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 26,
    minWidth: 26,
    paddingHorizontal: 8,
    paddingVertical: 2
  },
  whyControlChipActive: {
    backgroundColor: theme.colors.danger.s50,
    borderColor: theme.colors.danger.s200
  },
  whyControlChipDisabled: {
    opacity: 0.4
  },
  whyControlText: {
    color: theme.colors.text.primary,
    fontWeight: theme.fontWeight.bold
  },
  whyControlTextActive: {
    color: theme.colors.danger.s600,
    fontWeight: theme.fontWeight.bold
  },
  whyMovesScroll: {
    flexGrow: 0
  },
  whyMovesContent: {
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 2
  },
  whyMoveChip: {
    alignItems: "center",
    backgroundColor: theme.colors.surfaceSunken,
    borderRadius: theme.shape.capsule,
    justifyContent: "center",
    minHeight: 32,
    paddingHorizontal: 10,
    paddingVertical: 4
  },
  whyMoveChipSelected: {
    backgroundColor: theme.colors.accent.fill
  },
  whyMoveChipText: {
    color: theme.colors.text.primary,
    fontWeight: theme.fontWeight.semibold
  },
  whyMoveChipTextSelected: {
    color: theme.colors.text.onAccent,
    fontWeight: theme.fontWeight.bold
  },
  pressed: {
    opacity: 0.72
  },
  panelsStack: {
    gap: 10,
    width: "100%"
  },
  deleteRow: {
    alignItems: "center",
    paddingTop: 4
  },
  deleteConfirmCard: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border.default,
    borderRadius: theme.shape.card,
    borderWidth: 1,
    gap: 10,
    padding: 12
  },
  deleteConfirmActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  }
}));
