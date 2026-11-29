import React from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";
import Chessboard from "react-native-chessboard";
import {
  DEFAULT_OPPONENT_REPLY_SECONDS,
  defaultSprintConfig,
  RATING_FLOOR,
  type ArrowDuelState,
  type CurrentPuzzleState,
  type SprintSessionGuidePlan,
  type SprintSessionGuideStep,
  type SprintState
} from "../../../../../../packages/core/src/index.ts";
import { translate, type SupportedLocale } from "../../../i18n/index.ts";
import type { Theme } from "../../../theme/index.ts";
import type { AdaptiveLayout } from "../../adaptivePracticeLayout.ts";
import type { SprintRulesGuidePresentation } from "../home/PracticeHome.tsx";
import type { BoardMove } from "../shared/boardMove.ts";
import { chessPieceSpriteFor } from "../shared/chessPieceSprite.ts";
import { chessboardColorsFor } from "../shared/chessboardColors.ts";
import { BOARD_MOVE_ANIMATION_MS } from "../shared/sessionTiming.ts";
import {
  ArrowCandidateOverlay,
  BoardCoordinateOverlay,
  BoardInputBlocker,
  boardMoveSquareTints,
  kingGlyphSizeForBoard,
  LastMoveOverlay
} from "./boardOverlays.tsx";
import {
  ArrowDuelReplyChallengePrompt,
  PracticePrompt,
  UnclearAttemptPrompt
} from "./PracticePrompt.tsx";
import {
  PuzzleTimingIndicator,
  SessionScoreStrip,
  SessionStatusBar
} from "./SessionStatusBar.tsx";

const CHESSBOARD_DURATIONS = { move: BOARD_MOVE_ANIMATION_MS } as const;

export type SprintSessionGuidePresentation = SprintRulesGuidePresentation & {
  arrowDuelReplyChallenge?: boolean;
  arrowDuelReplyOnboarding?: "choice_then_reply";
  opponentReplySettingsHint?: boolean;
  focusedRun?: boolean;
  maxAttempts?: number;
  mode: "standard" | "arrow_duel";
};

export type SprintSessionGuideDesignPreview = {
  plan: SprintSessionGuidePlan;
  presentation: SprintSessionGuidePresentation;
  stepIndex?: number;
};

export type ActiveSessionGuideState = SprintSessionGuideDesignPreview & {
  stepIndex: number;
};

export type SessionLayoutNodes = {
  board: React.ReactNode;
  bottomFeedback: React.ReactNode;
  error: React.ReactNode;
  paused: React.ReactNode;
  prompt: React.ReactNode;
  score: React.ReactNode;
  status: React.ReactNode;
  timing: React.ReactNode;
};

export type SessionGuideStageStyles = {
  activeSessionBottomFeedback: StyleProp<ViewStyle>;
  activeSessionRailBottomFeedback: StyleProp<ViewStyle>;
  boardSurface: StyleProp<ViewStyle>;
  boardWrapper: StyleProp<ViewStyle>;
  practicePromptStack: StyleProp<ViewStyle>;
  sessionBoardDetails: StyleProp<ViewStyle>;
};

const SESSION_GUIDE_DEMO_FEN = "7k/8/5KQ1/8/8/8/8/8 w - - 0 1";
const SESSION_GUIDE_DEMO_CURRENT_PUZZLE: CurrentPuzzleState = {
  autoPlayedMoves: [],
  currentFen: SESSION_GUIDE_DEMO_FEN,
  cursor: 0,
  kind: "line",
  playedMoves: [],
  puzzle: {
    id: "session-guide-qg7-mate",
    initialFen: SESSION_GUIDE_DEMO_FEN,
    rating: 800,
    solutionMoves: ["g6g7"],
    source: "synthetic",
    themes: ["mateIn1"]
  },
  solved: false
};
const ARROW_DUEL_GUIDE_DEMO_CURRENT_PUZZLE: ArrowDuelState = {
  candidates: ["g6g7", "g6e8"],
  correctMove: "g6g7",
  currentFen: SESSION_GUIDE_DEMO_FEN,
  kind: "arrow_duel",
  phase: "choice",
  puzzle: {
    id: "arrow-duel-guide-qg7-mate",
    initialFen: SESSION_GUIDE_DEMO_FEN,
    rating: 800,
    solutionMoves: ["g6e8"],
    source: "synthetic",
    stockfishBestMove: "g6g7",
    stockfishEval: 900,
    stockfishEvalAfterFirstMove: 120,
    themes: ["mateIn1"]
  },
  solved: false,
  wrongMove: "g6e8"
};
const ARROW_DUEL_REPLY_GUIDE_DEMO_FEN = "4Q2k/8/5K2/8/8/8/8/8 b - - 1 1";
const ARROW_DUEL_REPLY_GUIDE_DEMO_CURRENT_PUZZLE: ArrowDuelState = {
  ...ARROW_DUEL_GUIDE_DEMO_CURRENT_PUZZLE,
  currentFen: ARROW_DUEL_REPLY_GUIDE_DEMO_FEN,
  phase: "reply",
  puzzle: {
    ...ARROW_DUEL_GUIDE_DEMO_CURRENT_PUZZLE.puzzle,
    solutionMoves: ["g6e8", "h8h7"]
  }
};
// Seconds shown on the puzzle timer: amber on the slow-timer step only.
const SESSION_GUIDE_SLOW_ELAPSED_SECONDS = 40;
const SESSION_GUIDE_TIMEOUT_SECONDS = 60;

function sessionGuideDemoState(
  presentation: SprintSessionGuidePresentation,
  currentPuzzle: CurrentPuzzleState
): SprintState {
  const mode = presentation.mode;
  return {
    bestStreak: 0,
    config: {
      ...defaultSprintConfig(mode),
      maxMistakes: presentation.maxMistakes,
      targetCorrect: presentation.targetCorrect,
      ...(presentation.focusedRun
        ? {
            maxAttempts: presentation.maxAttempts ?? presentation.targetCorrect,
            ratingPolicy: "unrated" as const,
            runClock: "untimed" as const,
            tacticalFocus: {
              taskFamily: mode === "arrow_duel" ? "arrow_duel" as const : "line" as const,
              themes: ["fork"],
              mixedControlCount: 5,
              ratingAnchor: 1087,
              minRating: 987,
              maxRating: 1187
            }
          }
        : {})
    },
    correctCount: 0,
    currentPuzzle,
    currentPuzzleIndex: 0,
    currentStreak: 0,
    deadlineAt: "2026-01-01T00:05:00.000Z",
    hasUserSubmittedMove: false,
    id: "session-guide-demo",
    mistakeCount: 0,
    puzzles: [currentPuzzle.puzzle],
    ratingBefore: RATING_FLOOR,
    startedAt: "2026-01-01T00:00:00.000Z",
    status: "active"
  };
}

const ARROW_DUEL_REPLY_GUIDE_LAST_MOVE: BoardMove = { from: "g6", to: "e8" };

// Builds the session layout slots for one first-use guide step from the same
// components the live session uses. The frozen example never starts a clock or
// accepts moves; the current step's target carries `targetRef`.
export function buildSessionGuideStageNodes({
  adaptiveLayout,
  appTheme,
  boardSize,
  locale,
  pieceSprite,
  presentation,
  step,
  styles,
  targetRef,
  onExit,
  onTargetLayout
}: {
  adaptiveLayout: AdaptiveLayout;
  appTheme: Theme;
  boardSize: number;
  locale: SupportedLocale;
  pieceSprite: ReturnType<typeof chessPieceSpriteFor>;
  presentation: SprintSessionGuidePresentation;
  step: SprintSessionGuideStep;
  styles: SessionGuideStageStyles;
  targetRef: React.RefObject<View | null>;
  onExit: () => void;
  onTargetLayout: () => void;
}): SessionLayoutNodes {
  const usesRail = adaptiveLayout.usesSessionRail;
  const isArrowDuel = presentation.mode === "arrow_duel";
  const isReplyStep = step === "arrow_duel_reply";
  const replyChallenge = presentation.arrowDuelReplyOnboarding === "choice_then_reply";
  const currentPuzzle: CurrentPuzzleState = isArrowDuel
    ? isReplyStep
      ? ARROW_DUEL_REPLY_GUIDE_DEMO_CURRENT_PUZZLE
      : ARROW_DUEL_GUIDE_DEMO_CURRENT_PUZZLE
    : SESSION_GUIDE_DEMO_CURRENT_PUZZLE;
  const guideState = sessionGuideDemoState(presentation, currentPuzzle);
  const slotWidth = adaptiveLayout.sessionColumnWidth;
  const targetsBoard = step === "arrow_duel_choice" || step === "arrow_duel_reply";
  const settingsHint = presentation.opponentReplySettingsHint
    ? translate(locale, "session.prompt.optionalSettingsHint")
    : undefined;
  const noop = (): void => undefined;

  const timing = (
    <PuzzleTimingIndicator
      elapsedSeconds={step === "slow_timer" ? SESSION_GUIDE_SLOW_ELAPSED_SECONDS : 0}
      phase={step === "slow_timer" ? "slow" : "normal"}
      targetRef={step === "slow_timer" ? targetRef : undefined}
      timeoutSeconds={SESSION_GUIDE_TIMEOUT_SECONDS}
      onTargetLayout={step === "slow_timer" ? onTargetLayout : undefined}
    />
  );
  const score = <SessionScoreStrip compact={usesRail} state={guideState} />;
  const board = (
    <View key="session-board" style={styles.boardWrapper}>
      <View
        accessible
        accessibilityLabel={isArrowDuel
          ? isReplyStep
            ? translate(locale, "screen.guideBoard.arrowDuelReplyA11y")
            : translate(locale, "screen.guideBoard.arrowDuelChoiceA11y")
          : translate(locale, "screen.guideBoard.standardA11y")}
        accessibilityRole="image"
        collapsable={false}
        ref={targetsBoard ? targetRef : undefined}
        style={[styles.boardSurface, { height: boardSize, width: boardSize }]}
        testID="practice-session-guide-board"
        onLayout={targetsBoard ? onTargetLayout : undefined}
      >
        <Chessboard
          key={currentPuzzle.currentFen}
          fen={currentPuzzle.currentFen}
          gestureEnabled={false}
          draggableColor={null}
          boardSize={boardSize}
          flipped={false}
          withLetters={false}
          withNumbers={false}
          durations={CHESSBOARD_DURATIONS}
          spriteSource={pieceSprite}
          colors={chessboardColorsFor(appTheme)}
          squareHighlights={isReplyStep
            ? boardMoveSquareTints(ARROW_DUEL_REPLY_GUIDE_LAST_MOVE, appTheme.colors.board.lastMoveSquare)
            : undefined}
        />
        <BoardCoordinateOverlay boardSize={boardSize} flipped={false} />
        <BoardInputBlocker />
        {isArrowDuel && !isReplyStep && currentPuzzle.kind === "arrow_duel" ? (
          <ArrowCandidateOverlay
            boardSize={boardSize}
            candidates={currentPuzzle.candidates}
            flipped={false}
            testID="practice-arrow-duel-guide-candidates"
          />
        ) : null}
        {isReplyStep ? (
          <LastMoveOverlay
            boardSize={boardSize}
            move={ARROW_DUEL_REPLY_GUIDE_LAST_MOVE}
            overlayTestID="practice-arrow-duel-guide-reply-last-move"
          />
        ) : null}
      </View>
      {!usesRail ? (
        <View
          style={[styles.sessionBoardDetails, { width: adaptiveLayout.sessionColumnWidth }]}
          testID="session-board-details"
        >
          {timing}
          {score}
        </View>
      ) : null}
    </View>
  );

  return {
    board,
    bottomFeedback: step === "mark_unclear" ? (
      <View
        collapsable={false}
        style={[
          styles.activeSessionBottomFeedback,
          usesRail && !adaptiveLayout.sessionCentersRow
            ? styles.activeSessionRailBottomFeedback
            : null,
          { width: slotWidth }
        ]}
      >
        <UnclearAttemptPrompt
          marked={false}
          question={translate(locale, "session.unclear.defaultQuestion")}
          targetRef={targetRef}
          onTargetLayout={onTargetLayout}
          onToggle={noop}
        />
      </View>
    ) : null,
    error: null,
    paused: null,
    prompt: (
      <View
        style={[styles.practicePromptStack, { width: slotWidth }]}
        testID="practice-session-guide-prompt"
      >
        {isArrowDuel && replyChallenge && currentPuzzle.kind === "arrow_duel" ? (
          <ArrowDuelReplyChallengePrompt
            currentPuzzle={currentPuzzle}
            explicitReplySideCopy
            frameHeight={adaptiveLayout.promptFrameHeight}
            hideSideGlyph={slotWidth < 240}
            kingPieceSize={kingGlyphSizeForBoard(boardSize)}
            phase={isReplyStep ? "reply" : "choice"}
            promptSide={isReplyStep ? "b" : "w"}
            replyReady
            replySeconds={DEFAULT_OPPONENT_REPLY_SECONDS}
            rootTestID="practice-prompt"
            settingsHint={settingsHint}
            testIDPrefix="practice-arrow-duel-guide"
          />
        ) : (
          <PracticePrompt
            currentPuzzle={currentPuzzle}
            frameHeight={adaptiveLayout.promptFrameHeight}
            kingPieceSize={kingGlyphSizeForBoard(boardSize)}
            mode={presentation.mode}
          />
        )}
      </View>
    ),
    score: usesRail ? score : null,
    status: (
      <SessionStatusBar
        closeAccessibilityLabel={translate(locale, "screen.guideExitA11y")}
        compactMetrics={usesRail}
        confirmAbandon={false}
        metricsRef={step === "session_progress" ? targetRef : undefined}
        mode={presentation.mode}
        state={guideState}
        timerText={presentation.durationLabel}
        onClose={onExit}
        onConfirmAbandonChange={noop}
        onMetricsLayout={step === "session_progress" ? onTargetLayout : undefined}
        onPause={noop}
      />
    ),
    timing: usesRail ? timing : null
  };
}

