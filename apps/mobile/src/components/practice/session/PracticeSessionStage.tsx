import React from "react";
import type { Dispatch, MutableRefObject, RefObject, SetStateAction } from "react";
import {
  Pressable,
  Text,
  View,
  type ImageSourcePropType,
  type ScrollView
} from "react-native";
import type { ChessboardRef, MoveResult } from "react-native-chessboard";
import type { Square } from "chess.js";
import {
  resolvePuzzleTimingPolicy,
  type CurrentPuzzleState,
  type SprintMode,
  type SprintSessionGuideStep,
  type SprintState
} from "../../../../../../packages/core/src/index.ts";
import { isOpeningPuzzleId } from "../../../../../../packages/storage/src/opening-repertoire-store.ts";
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
import { AdaptiveBoardStageLayout } from "../shared/AdaptiveBoardStageLayout.tsx";
import type { BoardMove } from "../shared/boardMove.ts";
import {
  boardSurfaceFrameStyle,
  InteractiveBoardSurface
} from "../shared/InteractiveBoardSurface.tsx";
import { moveSideDisplayName, type MoveSide } from "../shared/moveSide.ts";
import { pickPracticeStyles } from "../shared/practiceStyles.tsx";
import type { SessionFeedback } from "../shared/practiceUtils.ts";
import { CHESSBOARD_DURATIONS } from "../shared/sessionTiming.ts";
import {
  ArrowCandidateOverlay,
  kingGlyphSizeForBoard,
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
        style={boardSurfaceFrameStyle(appTheme, boardSize)}
      >
        <InteractiveBoardSurface
          arrowDuelWhatIf={arrowDuelWhatIfVisible
            ? {
                actionLabel: (sprintRulesDesignPreview?.arrowDuelReplyChallenge
                  ?.preparationConfirmationRequired === true
                  || productionReplyCueConfirmationRequired)
                  && !arrowDuelReplyPreparationAcknowledged
                  ? t("common.gotIt")
                  : undefined,
                detail: arrowDuelWhatIfDetail,
                onAction: onAcknowledgeArrowDuelReplyPreparation,
                optionalSettingsHint: opponentReplySettingsHint,
                testIDPrefix: "arrow-duel",
                title: explicitReplySideCopy && arrowDuelPromptSide
                  ? t("session.prompt.arrowDuelReplyTitle", {
                      side: moveSideDisplayName(arrowDuelPromptSide, locale)
                    })
                  : undefined,
                titleSide: explicitReplySideCopy && arrowDuelPromptSide
                  ? arrowDuelPromptSide
                  : undefined
              }
            : undefined}
          boardRef={boardRef}
          boardSize={boardSize}
          chessboardKey={state?.id ?? "idle"}
          // Keep the native gesture/worklet graph mounted for the whole session.
          // Reconfiguring it on every feedback lock retained large native graphs
          // until a late GC and made long sprints laggy. The blocker claims
          // locked touches, onBoardMove rechecks the JS lock for races, and null
          // keeps the board's own turn restriction.
          draggableColor={null}
          durations={CHESSBOARD_DURATIONS}
          emptyLabel={t("common.ready")}
          fen={displayedBoardFen}
          flipped={boardFlipped}
          gestureEnabled
          inputBlocked={!boardGestureEnabled || feedbackSnapshot?.kind === "timed_out"}
          lastMove={displayedLastBoardMove
            ? {
                move: displayedLastBoardMove,
                testID: "session-last-move-overlay"
              }
            : undefined}
          onIllegalMove={sessionBoardCallbacks.onIllegalMove}
          onMove={sessionBoardCallbacks.onMove}
          onReady={arrowDuelBoardRenderKey ? markArrowDuelBoardReady : undefined}
          showMoveFeedback={Boolean(submittedMoveForCurrentPuzzle)}
          spriteSource={pieceSprite}
          squareHighlights={sessionBoardSquareTints}
          timeoutOverlay={feedbackSnapshot?.kind === "timed_out"
            ? {
                detail: (sprintGuidanceEnabled || sprintRulesDesignPreview?.timeoutCountsAsMistake === true) && !(
                  feedbackSnapshot.currentPuzzle.kind === "arrow_duel" &&
                  feedbackSnapshot.currentPuzzle.phase === "reply"
                )
                  ? t("session.addedToReview")
                  : undefined,
                testID: "session-puzzle-timeout-overlay",
                title: t("session.timedOut"),
                titleVariant: "practice"
              }
            : undefined}
          whatIfAboveTimeout
        >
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
        </InteractiveBoardSurface>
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
            {isOpeningPuzzleId(displayedPuzzle.puzzle.id)
              ? displayedPuzzle.puzzle.userGameMeta.opponentName
                ? `${displayedPuzzle.puzzle.userGameMeta.opponentName} · ${t("games.puzzles.moveOnly", {
                    move: displayedPuzzle.puzzle.userGameMeta.gameMoveNumber
                  })}`
                : t("games.puzzles.moveOnly", {
                    move: displayedPuzzle.puzzle.userGameMeta.gameMoveNumber
                  })
              : displayedPuzzle.puzzle.userGameMeta.opponentName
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

  return (
    <AdaptiveBoardStageLayout
      board={sessionLayout.board}
      boardSize={boardSize}
      packedRowWidth={sessionPackedRowWidth}
      railBoardLaneTestID="active-session-board-lane"
      railContent={adaptiveLayout.sessionCentersRow ? (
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
      railContentCompact={!adaptiveLayout.sessionCentersRow}
      railContentTestID="active-session-control-rail-content"
      railGap={adaptiveLayout.sessionRailGap}
      railLayoutTestID="active-session-adaptive-layout"
      // The confirmation owns scrolling while open; a gesture inside it must
      // not nudge the underlying HUD or counts.
      railScrollEnabled={!practiceExitConfirmationVisible}
      railScrollRef={sessionRailScrollRef}
      railScrollTestID="active-session-control-rail"
      railWidth={adaptiveLayout.sessionRailWidth}
      stackedAboveBoard={(
        <>
          {sessionLayout.status}
          {sessionLayout.paused}
          {sessionLayout.prompt}
        </>
      )}
      stackedBelowBoard={(
        <>
          {sessionLayout.error}
          {sessionLayout.bottomFeedback}
        </>
      )}
      stackedBoardLaneStyle={styles.activeSessionStack}
      stackedLayoutStyle={styles.activeSessionStack}
      stackedLayoutTestID="stacked-session-layout"
      usesRail={sessionLayoutUsesRail}
    />
  );
}

const useStyles = makeStyles((theme) => ({
  ...pickPracticeStyles(theme, ["reviewDueHiddenMetric"]),
  activeSessionStack: {
    gap: 12
  },
  sessionTestMetadata: {
    position: "absolute"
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
  boardWrapper: {
    alignItems: "center",
    gap: 3,
    justifyContent: "center"
  },
  sessionBoardDetails: {
    gap: 3
  },
  practicePromptStack: {
    alignSelf: "center",
    gap: 6
  },
  debugLog: {
    color: theme.colors.text.strong,
    fontFamily: "Menlo",
    fontSize: 9,
    lineHeight: 12,
    marginTop: 6
  }
}));
