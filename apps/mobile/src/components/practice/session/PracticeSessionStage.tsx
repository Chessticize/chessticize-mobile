import React from "react";
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ImageSourcePropType
} from "react-native";
import Chessboard, { type ChessboardRef, type MoveResult } from "react-native-chessboard";
import type { Square } from "chess.js";
import {
  resolvePuzzleTimingPolicy,
  type CurrentPuzzleState,
  type SprintMode,
  type SprintSessionGuideStep,
  type SprintState
} from "../../../../../../packages/core/src/index.ts";
import { useTranslation } from "../../../i18n/index.ts";
import { isStoreAssetCaptureEnabled } from "../../../platform/testLaunchConfig.ts";
import { arePracticeTestControlsEnabled, isPracticeDebugEnabled } from "../../../releaseConfig.ts";
import { makeStyles, useTheme } from "../../../theme/index.ts";
import type { buildPracticeAdaptiveLayout } from "../../adaptivePracticeLayout.ts";
import type { ArrowDuelReplyChallengePhase } from "../../arrowDuelReplyChallengePreview.ts";
import {
  PersonalBestProgressBanner,
  type PersonalBestChallengeDesignPreview
} from "../../PersonalBestChallengeDesign.tsx";
import type { SprintRulesDesignPreview } from "../../PracticePocScreen.tsx";
import { PausedSessionPanel } from "../home/PracticeHome.tsx";
import type { BoardMove } from "../shared/boardMove.ts";
import { chessboardColorsFor } from "../shared/chessboardColors.ts";
import { moveSideDisplayName, type MoveSide } from "../shared/moveSide.ts";
import { pickPracticeStyles } from "../shared/practiceStyles.tsx";
import type { SessionFeedback } from "../shared/practiceUtils.ts";
import { CHESSBOARD_DURATIONS } from "../shared/sessionTiming.ts";
import {
  ArrowCandidateOverlay,
  ArrowDuelWhatIfOverlay,
  BoardCoordinateOverlay,
  BoardInputBlocker,
  kingGlyphSizeForBoard,
  LastMoveOverlay,
  MoveFeedbackOverlay,
  sessionBoardAccessibilityLabel
} from "./boardOverlays.tsx";
import {
  ArrowDuelReplyChallengePrompt,
  PracticePrompt,
  PreviousAttemptNotice,
  UnclearAttemptPrompt
} from "./PracticePrompt.tsx";
import {
  buildSessionGuideStageNodes,
  type SessionLayoutNodes,
  type SprintSessionGuidePresentation
} from "./sessionGuideStage.tsx";
import {
  PuzzleTimingIndicator,
  SessionScoreStrip,
  SessionStatusBar,
  type SessionTimingState
} from "./SessionStatusBar.tsx";
import type {
  PreviousAttemptNoticeState,
  UnclearPromptState,
  useSessionBoardEngine
} from "./useSessionBoardEngine.tsx";

interface PracticeSessionStageProps {
  abandonSprint: () => void;
  activeSessionMetricsRef: RefObject<View | null>;
  adaptiveLayout: ReturnType<typeof buildPracticeAdaptiveLayout>;
  arrowDuelBoardRenderKey: string | null;
  arrowDuelPromptSide: MoveSide | null;
  arrowDuelReplyChallengeDisplayPhase: ArrowDuelReplyChallengePhase;
  arrowDuelReplyChallengePreviewVisible: boolean;
  arrowDuelReplyChallengeVisible: boolean;
  arrowDuelReplyPreparationAcknowledged: boolean;
  arrowDuelReplyReady: boolean;
  arrowDuelReplySecondsRemaining: number;
  arrowDuelWhatIfDetail: string;
  arrowDuelWhatIfVisible: boolean;
  boardFeedback: SessionFeedback;
  boardFlipped: boolean;
  boardGestureEnabled: boolean;
  boardRef: MutableRefObject<ChessboardRef | null>;
  boardSize: number;
  chessboardDebugEvents: string[];
  displayedBoardFen: string | null;
  displayedLastBoardMove: BoardMove | null;
  displayedPuzzle: CurrentPuzzleState | undefined;
  displayedSideToMove: MoveSide | null;
  effectiveSessionNowMs: number;
  errorNode: React.ReactNode;
  explicitReplySideCopy: boolean;
  feedbackSnapshot: ReturnType<typeof useSessionBoardEngine>["feedbackSnapshot"];
  isActive: boolean;
  isOpenSession: boolean;
  isPaused: boolean;
  isSessionGuideVisible: boolean;
  isShowingFeedbackSnapshot: boolean;
  isSurvivalPauseVisible: boolean;
  isSurvivalState: boolean;
  leavePersonalBestPaused: () => void;
  markArrowDuelBoardReady: () => void;
  measureActiveAbandonAnchor: () => void;
  mode: SprintMode;
  onAcknowledgeArrowDuelReplyPreparation: () => void;
  onDismissSessionGuide: () => void;
  onSessionGuideTargetLayout: () => void;
  openUserGameSourceInReview: (gameId: string) => void;
  opponentReplySettingsHint: string | undefined;
  pauseActiveSprint: (reason: string) => void;
  pausePersonalBestChallenge: () => void;
  personalBestActivePresentation: PersonalBestChallengeDesignPreview | undefined;
  pieceSprite: ImageSourcePropType;
  practiceExitConfirmationVisible: boolean;
  previousAttemptNotice: PreviousAttemptNoticeState | null;
  productionReplyCueConfirmationRequired: boolean;
  readyArrowDuelBoardKey: string | null;
  resumePersonalBestChallenge: (sprint: SprintState) => void;
  resumeSprint: (sprint: SprintState) => void;
  sessionBoardCallbacks: {
    onIllegalMove: (from: Square, to: Square) => void;
    onMove: (result: MoveResult) => void;
  };
  sessionBoardSquareTints: ReturnType<typeof useSessionBoardEngine>["sessionBoardSquareTints"];
  sessionGuidePresentation: SprintSessionGuidePresentation | null | undefined;
  sessionGuideStep: SprintSessionGuideStep | null | undefined;
  sessionGuideTargetRef: RefObject<View | null>;
  sessionLayoutUsesRail: boolean;
  sessionPackedRowWidth: number;
  sessionRailScrollRef: RefObject<ScrollView | null>;
  sessionUsesRail: boolean;
  setPracticeExitConfirmationVisible: Dispatch<SetStateAction<boolean>>;
  shouldShowSessionBoard: boolean;
  sprintGuidanceEnabled: boolean;
  sprintRulesDesignPreview?: SprintRulesDesignPreview;
  state: SprintState | null;
  submittedMoveForCurrentPuzzle: BoardMove | null;
  timerText: string;
  toggleUnclearPrompt: () => void;
  unclearPrompt: UnclearPromptState | null;
}

export function PracticeSessionStage({
  abandonSprint,
  activeSessionMetricsRef,
  adaptiveLayout,
  arrowDuelBoardRenderKey,
  arrowDuelPromptSide,
  arrowDuelReplyChallengeDisplayPhase,
  arrowDuelReplyChallengePreviewVisible,
  arrowDuelReplyChallengeVisible,
  arrowDuelReplyPreparationAcknowledged,
  arrowDuelReplyReady,
  arrowDuelReplySecondsRemaining,
  arrowDuelWhatIfDetail,
  arrowDuelWhatIfVisible,
  boardFeedback,
  boardFlipped,
  boardGestureEnabled,
  boardRef,
  boardSize,
  chessboardDebugEvents,
  displayedBoardFen,
  displayedLastBoardMove,
  displayedPuzzle,
  displayedSideToMove,
  effectiveSessionNowMs,
  errorNode,
  explicitReplySideCopy,
  feedbackSnapshot,
  isActive,
  isOpenSession,
  isPaused,
  isSessionGuideVisible,
  isShowingFeedbackSnapshot,
  isSurvivalPauseVisible,
  isSurvivalState,
  leavePersonalBestPaused,
  markArrowDuelBoardReady,
  measureActiveAbandonAnchor,
  mode,
  onAcknowledgeArrowDuelReplyPreparation,
  onDismissSessionGuide,
  onSessionGuideTargetLayout,
  openUserGameSourceInReview,
  opponentReplySettingsHint,
  pauseActiveSprint,
  pausePersonalBestChallenge,
  personalBestActivePresentation,
  pieceSprite,
  practiceExitConfirmationVisible,
  previousAttemptNotice,
  productionReplyCueConfirmationRequired,
  readyArrowDuelBoardKey,
  resumePersonalBestChallenge,
  resumeSprint,
  sessionBoardCallbacks,
  sessionBoardSquareTints,
  sessionGuidePresentation,
  sessionGuideStep,
  sessionGuideTargetRef,
  sessionLayoutUsesRail,
  sessionPackedRowWidth,
  sessionRailScrollRef,
  sessionUsesRail,
  setPracticeExitConfirmationVisible,
  shouldShowSessionBoard,
  sprintGuidanceEnabled,
  sprintRulesDesignPreview,
  state,
  submittedMoveForCurrentPuzzle,
  timerText,
  toggleUnclearPrompt,
  unclearPrompt
}: PracticeSessionStageProps): React.JSX.Element | null {
  const styles = useStyles();
  const appTheme = useTheme();
  const { locale, t } = useTranslation();

  const resolvedPuzzleTiming = state
    ? resolvePuzzleTimingPolicy(
        state.config.puzzleTiming,
        state.config.perPuzzleSeconds
      )
    : null;
  const currentPuzzleElapsedSeconds = state?.currentPuzzleStartedAt
    ? Math.max(0, Math.floor(
      (effectiveSessionNowMs - new Date(state.currentPuzzleStartedAt).getTime()) / 1000
    ))
    : 0;
  const sessionTimingState: SessionTimingState | null = state && resolvedPuzzleTiming
    ? feedbackSnapshot?.kind === "timed_out"
      ? {
          elapsedSeconds: feedbackSnapshot.elapsedSeconds ?? currentPuzzleElapsedSeconds,
          phase: "timed_out"
        }
      : {
          elapsedSeconds: currentPuzzleElapsedSeconds,
          phase: resolvedPuzzleTiming.slowAfterSeconds !== null
            && currentPuzzleElapsedSeconds >= resolvedPuzzleTiming.slowAfterSeconds
            ? "slow"
            : "normal"
        }
    : null;
  const sessionPuzzleTimingNode = shouldShowSessionBoard && sessionTimingState ? (
    <PuzzleTimingIndicator
      elapsedSeconds={sessionTimingState.elapsedSeconds}
      phase={sessionTimingState.phase}
      timeoutSeconds={resolvedPuzzleTiming?.timeoutAfterSeconds ?? null}
    />
  ) : null;
  const sessionStatusNode = state && (isOpenSession || isShowingFeedbackSnapshot) ? (
    <SessionStatusBar
      closeAccessibilityLabel={personalBestActivePresentation
        ? t("session.status.survivalLeaveA11y")
        : t("session.status.abandonSprintA11y")}
      compactMetrics={sessionUsesRail}
      metricsRef={activeSessionMetricsRef}
      onMetricsLayout={measureActiveAbandonAnchor}
      // The overlay starts 8 points below the HUD; the prompt card follows the
      // HUD after the 10-point rail or 12-point stack gap. Four extra points
      // cover the card to its bottom edge in either layout.
      leaveConfirmationMinHeight={adaptiveLayout.promptFrameHeight + 4}
      // Beside its buttons, the copy wraps to a word per line in a narrow
      // rail or column; stacked, it reads as two short lines.
      stackLeaveConfirmation={adaptiveLayout.sessionColumnWidth < 320}
      mode={mode}
      personalBest={personalBestActivePresentation}
      state={state}
      timerText={timerText}
      confirmAbandon={personalBestActivePresentation
        ? isSurvivalPauseVisible
        : practiceExitConfirmationVisible}
      onAbandon={isOpenSession && !personalBestActivePresentation ? abandonSprint : undefined}
      onClose={personalBestActivePresentation
        ? pausePersonalBestChallenge
        : undefined}
      onPauseAndLeave={personalBestActivePresentation ? leavePersonalBestPaused : undefined}
      onConfirmAbandonChange={setPracticeExitConfirmationVisible}
      onPause={isActive && !personalBestActivePresentation
        ? () => pauseActiveSprint("manual")
        : undefined}
      onResume={isPaused && state
        ? personalBestActivePresentation
          ? () => resumePersonalBestChallenge(state)
          : () => resumeSprint(state)
        : undefined}
    />
  ) : null;
  const sessionScoreNode = shouldShowSessionBoard && state?.status === "active" ? (
    personalBestActivePresentation ? (
      <PersonalBestProgressBanner
        bestScore={personalBestActivePresentation.bestScore}
        recordMode={personalBestActivePresentation.activeRecordMode === true}
        compact={sessionUsesRail}
        score={state.correctCount}
      />
    ) : (
      <SessionScoreStrip compact={sessionUsesRail || adaptiveLayout.isLargeText} state={state} />
    )
  ) : null;
  // The inline abandon confirmation occupies the paused card's slot below the
  // HUD. Keeping the card mounted behind its absolute sheet leaves its border
  // exposed below the sheet.
  const pausedSessionNode = isPaused && state && !personalBestActivePresentation
    && !practiceExitConfirmationVisible ? (
    <PausedSessionPanel
      state={state}
      onAbandon={() => setPracticeExitConfirmationVisible(true)}
      onResume={() => resumeSprint(state)}
    />
  ) : null;
  const sessionBoardNode = shouldShowSessionBoard ? (
    <View key="session-board" style={styles.boardWrapper}>
      {arePracticeTestControlsEnabled() || isStoreAssetCaptureEnabled() ? (
        <Text
          testID="session-current-puzzle-id"
          style={[styles.reviewDueHiddenMetric, styles.sessionTestMetadata]}
        >
          {displayedPuzzle?.puzzle.id ?? ""}
        </Text>
      ) : null}
      <View
        accessible
        accessibilityLabel={sessionBoardAccessibilityLabel(displayedSideToMove, displayedLastBoardMove)}
        accessibilityRole="image"
        testID="session-board"
        style={[styles.boardSurface, { width: boardSize, height: boardSize }]}
      >
        {displayedBoardFen ? (
          <Chessboard
            key={state?.id ?? "idle"}
            ref={boardRef}
            fen={displayedBoardFen}
            onMove={sessionBoardCallbacks.onMove}
            onIllegalMove={sessionBoardCallbacks.onIllegalMove}
            // Keep the native gesture/worklet graph mounted for the whole
            // session. Reconfiguring it on every feedback lock retained large
            // native graphs until a late GC and made long sprints laggy. The
            // blocker below claims locked touches, onBoardMove rechecks the JS
            // lock for races, and null keeps the board's own turn restriction.
            gestureEnabled
            draggableColor={null}
            boardSize={boardSize}
            flipped={boardFlipped}
            withLetters={false}
            withNumbers={false}
            durations={CHESSBOARD_DURATIONS}
            spriteSource={pieceSprite}
            colors={chessboardColorsFor(appTheme)}
            squareHighlights={sessionBoardSquareTints}
            onReady={arrowDuelBoardRenderKey ? markArrowDuelBoardReady : undefined}
          />
        ) : (
          <View style={[styles.emptyBoard, { width: boardSize, height: boardSize }]}>
            <Text style={styles.emptyBoardText}>{t("common.ready")}</Text>
          </View>
        )}

        {displayedBoardFen ? (
          <BoardCoordinateOverlay
            boardSize={boardSize}
            flipped={boardFlipped}
          />
        ) : null}

        {!boardGestureEnabled || feedbackSnapshot?.kind === "timed_out" ? (
          <BoardInputBlocker />
        ) : null}

        {feedbackSnapshot?.kind === "timed_out" ? (
          <View
            accessibilityLiveRegion="assertive"
            accessibilityRole="alert"
            style={styles.puzzleTimeoutOverlay}
            testID="session-puzzle-timeout-overlay"
          >
            <Text style={styles.puzzleTimeoutOverlayTitle}>{t("session.timedOut")}</Text>
            {(sprintGuidanceEnabled || sprintRulesDesignPreview?.timeoutCountsAsMistake === true) && !(
              feedbackSnapshot.currentPuzzle.kind === "arrow_duel" &&
              feedbackSnapshot.currentPuzzle.phase === "reply"
            ) ? (
              <Text style={styles.puzzleTimeoutOverlayDetail}>{t("session.addedToReview")}</Text>
            ) : null}
          </View>
        ) : null}

        {arrowDuelWhatIfVisible ? (
          <ArrowDuelWhatIfOverlay
            actionLabel={(sprintRulesDesignPreview?.arrowDuelReplyChallenge
              ?.preparationConfirmationRequired === true
              || productionReplyCueConfirmationRequired)
              && !arrowDuelReplyPreparationAcknowledged
              ? t("common.gotIt")
              : undefined}
            compactTitle={boardSize < 300}
            detail={arrowDuelWhatIfDetail}
            optionalSettingsHint={opponentReplySettingsHint}
            onAction={onAcknowledgeArrowDuelReplyPreparation}
            testIDPrefix="arrow-duel"
            title={explicitReplySideCopy && arrowDuelPromptSide
              ? t("session.prompt.arrowDuelReplyTitle", {
                  side: moveSideDisplayName(arrowDuelPromptSide, locale)
                })
              : undefined}
            titleSide={explicitReplySideCopy && arrowDuelPromptSide
              ? arrowDuelPromptSide
              : undefined}
            veryCompactTitle={boardSize < 250}
          />
        ) : null}

        {displayedLastBoardMove ? (
          <LastMoveOverlay
            boardSize={boardSize}
            move={displayedLastBoardMove}
            overlayTestID="session-last-move-overlay"
          />
        ) : null}

        {submittedMoveForCurrentPuzzle ? (
          <MoveFeedbackOverlay boardSize={boardSize} />
        ) : null}

        {displayedPuzzle?.kind === "arrow_duel"
          && !boardFeedback
          && (!arrowDuelReplyChallengeVisible || (
            arrowDuelReplyChallengeDisplayPhase === "choice" &&
            (
              arrowDuelReplyChallengePreviewVisible ||
              displayedPuzzle.phase === "choice"
            )
          ))
          && readyArrowDuelBoardKey === arrowDuelBoardRenderKey ? (
          <ArrowCandidateOverlay
            boardSize={boardSize}
            flipped={boardFlipped}
            candidates={displayedPuzzle.candidates}
            testID="arrow-duel-candidate-overlay"
          />
        ) : null}
      </View>
      {!sessionUsesRail && (sessionPuzzleTimingNode || sessionScoreNode) ? (
        <View
          style={[styles.sessionBoardDetails, { width: adaptiveLayout.sessionColumnWidth }]}
          testID="session-board-details"
        >
          {sessionPuzzleTimingNode}
          {sessionScoreNode}
        </View>
      ) : null}
      {isPracticeDebugEnabled() && chessboardDebugEvents.length > 0 ? (
        <Text style={styles.debugLog} testID="chessboard-debug-log">
          {chessboardDebugEvents.join("\n")}
        </Text>
      ) : null}
    </View>
  ) : null;
  const practicePromptNode = shouldShowSessionBoard ? (
    <View
      // The leave confirmation covers this card while it is open.
      accessibilityElementsHidden={practiceExitConfirmationVisible}
      importantForAccessibility={practiceExitConfirmationVisible ? "no-hide-descendants" : "auto"}
      style={[
        styles.practicePromptStack,
        { width: adaptiveLayout.sessionColumnWidth }
      ]}
      testID="practice-prompt-stack"
    >
      {arrowDuelReplyChallengeVisible && displayedPuzzle?.kind === "arrow_duel" ? (
          <ArrowDuelReplyChallengePrompt
            currentPuzzle={displayedPuzzle}
            explicitReplySideCopy={explicitReplySideCopy}
            frameHeight={adaptiveLayout.promptFrameHeight}
            hideSideGlyph={explicitReplySideCopy && adaptiveLayout.sessionColumnWidth < 240}
            kingPieceSize={kingGlyphSizeForBoard(boardSize)}
            phase={arrowDuelReplyChallengeDisplayPhase}
            promptSide={arrowDuelPromptSide}
            replyReady={arrowDuelReplyReady}
            replySeconds={arrowDuelReplySecondsRemaining}
            settingsHint={opponentReplySettingsHint}
            showReplyTimer={!isSurvivalState}
          />
      ) : (
        <PracticePrompt
          currentPuzzle={displayedPuzzle}
          frameHeight={adaptiveLayout.promptFrameHeight}
          kingPieceSize={kingGlyphSizeForBoard(boardSize)}
          mode={mode}
        />
      )}
      {displayedPuzzle?.puzzle.userGameMeta ? (
        <Pressable
          accessibilityRole="button"
          style={{
            alignSelf: "center",
            borderColor: appTheme.colors.border.default,
            borderRadius: appTheme.shape.capsule,
            borderWidth: 1,
            backgroundColor: appTheme.colors.surfaceSunken,
            marginTop: 4,
            paddingHorizontal: 10,
            paddingVertical: 3
          }}
          testID="practice-user-game-provenance"
          onPress={() => openUserGameSourceInReview(displayedPuzzle.puzzle.userGameMeta!.gameId)}
        >
          <Text style={{ color: appTheme.colors.text.secondary, fontSize: 12, fontWeight: "600" }}>
            {displayedPuzzle.puzzle.userGameMeta.opponentName
              ? t("games.puzzles.vsMove", {
                  opponent: displayedPuzzle.puzzle.userGameMeta.opponentName,
                  move: displayedPuzzle.puzzle.userGameMeta.gameMoveNumber
                })
              : t("games.puzzles.fromGameMove", {
                  move: displayedPuzzle.puzzle.userGameMeta.gameMoveNumber
                })}
          </Text>
        </Pressable>
      ) : null}
    </View>
  ) : null;
  const sessionBottomFeedbackNode = shouldShowSessionBoard
    && (unclearPrompt || previousAttemptNotice) ? (
    // Fabric must keep this wrapper as a native flex child so the landscape
    // auto margin can pin feedback to the rail bottom instead of flattening it.
    <View
      collapsable={false}
      style={[
        styles.activeSessionBottomFeedback,
        sessionUsesRail && !adaptiveLayout.sessionCentersRow
          ? styles.activeSessionRailBottomFeedback
          : null,
        { width: adaptiveLayout.sessionColumnWidth }
      ]}
    >
      {previousAttemptNotice ? (
        <PreviousAttemptNotice reason={previousAttemptNotice.reason} />
      ) : unclearPrompt ? (
        <UnclearAttemptPrompt
          marked={unclearPrompt.marked}
          question={unclearPrompt.question.includes("wrong")
            ? unclearPrompt.question
            : t("session.unclear.defaultQuestion")}
          onToggle={toggleUnclearPrompt}
        />
      ) : null}
    </View>
  ) : null;
  // The first-use guide is a guided state of this same session layout: its
  // nodes reuse the live session components with a frozen example, and the
  // overlay below dims everything except the current step's target (#611).
  const sessionGuideStageNodes = isSessionGuideVisible
    && sessionGuideStep
    && sessionGuidePresentation
    ? buildSessionGuideStageNodes({
        adaptiveLayout,
        appTheme,
        boardSize,
        locale,
        pieceSprite,
        presentation: sessionGuidePresentation,
        step: sessionGuideStep,
        styles,
        targetRef: sessionGuideTargetRef,
        onExit: onDismissSessionGuide,
        onTargetLayout: onSessionGuideTargetLayout
      })
    : null;
  const sessionLayout: SessionLayoutNodes = sessionGuideStageNodes ?? {
    board: sessionBoardNode,
    bottomFeedback: sessionBottomFeedbackNode,
    error: errorNode,
    paused: pausedSessionNode,
    prompt: practicePromptNode,
    score: sessionScoreNode,
    status: sessionStatusNode,
    timing: sessionPuzzleTimingNode
  };
  const hasSessionLayoutContent = sessionGuideStageNodes !== null
    || sessionStatusNode !== null
    || pausedSessionNode !== null
    || sessionBoardNode !== null
    || sessionScoreNode !== null
    || practicePromptNode !== null
    || sessionBottomFeedbackNode !== null
    || errorNode !== null;
  if (!hasSessionLayoutContent) {
    return null;
  }

  // Keep the native Chessboard under the same parents when the session
  // switches between stacked and rail layouts. Moving it between conditional
  // branches remounts Skia and can leave the piece sprite atlas blank while
  // the board background is already visible after rotation.
  return (
    <View
                    style={sessionLayoutUsesRail
                      ? [
                          styles.activeSessionAdaptiveLayout,
                          {
                            gap: adaptiveLayout.sessionRailGap,
                            width: sessionPackedRowWidth
                          }
                        ]
                      : styles.activeSessionStack}
                    testID={sessionLayoutUsesRail ? "active-session-adaptive-layout" : "stacked-session-layout"}
                  >
                    <View
                      style={sessionLayoutUsesRail
                        ? [styles.activeSessionBoardLane, { width: boardSize }]
                        : styles.activeSessionStack}
                      testID={sessionLayoutUsesRail ? "active-session-board-lane" : undefined}
                    >
                      {!sessionLayoutUsesRail ? sessionLayout.status : null}
                      {!sessionLayoutUsesRail ? sessionLayout.paused : null}
                      {!sessionLayoutUsesRail ? sessionLayout.prompt : null}
                      {sessionLayout.board}
                      {!sessionLayoutUsesRail ? sessionLayout.error : null}
                      {!sessionLayoutUsesRail ? sessionLayout.bottomFeedback : null}
                    </View>
                    {sessionLayoutUsesRail ? (
                      <ScrollView
                        ref={sessionRailScrollRef}
                        // The confirmation owns scrolling while open; a gesture
                        // inside it must not nudge the underlying HUD or counts.
                        scrollEnabled={!practiceExitConfirmationVisible}
                        style={[
                          styles.activeSessionControlRailScroll,
                          {
                            height: boardSize,
                            width: adaptiveLayout.sessionRailWidth
                          }
                        ]}
                        contentContainerStyle={[
                          styles.activeSessionControlRailScrollContent,
                          {
                            minHeight: boardSize,
                            width: adaptiveLayout.sessionRailWidth
                          }
                        ]}
                        testID="active-session-control-rail"
                      >
                        <View
                          style={[
                            styles.activeSessionControlRail,
                            adaptiveLayout.sessionCentersRow
                              ? null
                              : styles.activeSessionControlRailCompact,
                            {
                              minHeight: boardSize,
                              width: adaptiveLayout.sessionRailWidth
                            }
                          ]}
                          testID="active-session-control-rail-content"
                        >
                          {adaptiveLayout.sessionCentersRow ? (
                            <>
                              <View
                                style={[
                                  styles.activeSessionControlRailCore,
                                  styles.activeSessionControlRailCoreCentered
                                ]}
                                testID="active-session-control-rail-core"
                              >
                                {sessionLayout.status}
                                {sessionLayout.prompt}
                                {sessionLayout.timing}
                                {sessionLayout.score}
                                {sessionLayout.error}
                              </View>
                              <View
                                style={[
                                  styles.activeSessionControlRailFeedbackSlot,
                                  { minHeight: adaptiveLayout.sessionRailFeedbackReserveHeight },
                                  { width: adaptiveLayout.sessionRailWidth }
                                ]}
                                testID="active-session-control-rail-feedback-slot"
                              >
                                {sessionLayout.bottomFeedback}
                              </View>
                            </>
                          ) : (
                            <>
                              {sessionLayout.status}
                              {sessionLayout.prompt}
                              {sessionLayout.timing}
                              {sessionLayout.score}
                              {sessionLayout.error}
                              {sessionLayout.bottomFeedback}
                            </>
                          )}
                        </View>
                      </ScrollView>
                    ) : null}
                  </View>
  );
}

const useStyles = makeStyles((theme) => ({
  ...pickPracticeStyles(theme, ["reviewDueHiddenMetric"]),
  activeSessionAdaptiveLayout: {
    alignSelf: "center",
    alignItems: "center",
    flexDirection: "row"
  },
  activeSessionStack: {
    gap: 12
  },
  activeSessionBoardLane: {
    alignItems: "center",
    flexGrow: 0,
    flexShrink: 0,
    gap: 12,
    justifyContent: "center",
    minWidth: 0
  },
  sessionTestMetadata: {
    position: "absolute"
  },
  activeSessionControlRailScroll: {
    flexGrow: 0,
    flexShrink: 0,
    maxHeight: "100%"
  },
  activeSessionControlRailScrollContent: {
    paddingBottom: 4
  },
  activeSessionControlRail: {
    flexGrow: 1
  },
  activeSessionControlRailCompact: {
    gap: 10
  },
  activeSessionControlRailCore: {
    gap: 10
  },
  activeSessionControlRailCoreCentered: {
    flexGrow: 1,
    justifyContent: "center"
  },
  activeSessionControlRailFeedbackSlot: {
    flexShrink: 0
  },
  activeSessionBottomFeedback: {
    alignSelf: "center"
  },
  activeSessionRailBottomFeedback: {
    marginTop: "auto"
  },
  puzzleTimeoutOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    backgroundColor: theme.colors.scrimStrong,
    justifyContent: "center",
    zIndex: 60
  },
  puzzleTimeoutOverlayTitle: {
    color: theme.colors.text.onAccent,
    fontSize: 22,
    fontWeight: "900"
  },
  puzzleTimeoutOverlayDetail: {
    color: theme.colors.text.inverse,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 4
  },
  boardWrapper: {
    alignItems: "center",
    gap: 3,
    justifyContent: "center"
  },
  sessionBoardDetails: {
    gap: 3
  },
  boardSurface: {
    borderColor: theme.colors.border.default,
    borderRadius: 8,
    borderWidth: 1,
    overflow: "hidden",
    position: "relative"
  },
  practicePromptStack: {
    alignSelf: "center",
    gap: 6
  },
  emptyBoard: {
    alignItems: "center",
    backgroundColor: theme.colors.board.lightSquare,
    justifyContent: "center"
  },
  emptyBoardText: {
    color: theme.colors.text.tertiary,
    fontSize: 18,
    fontWeight: "700"
  },
  debugLog: {
    color: theme.colors.text.strong,
    fontFamily: "Menlo",
    fontSize: 9,
    lineHeight: 12,
    marginTop: 6
  }
}));
