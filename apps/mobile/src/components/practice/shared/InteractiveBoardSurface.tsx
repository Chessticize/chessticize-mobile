import React, { type ComponentProps, type RefObject } from "react";
import { StyleSheet, Text, View, type ViewStyle } from "react-native";
import Chessboard, { type ChessboardRef } from "react-native-chessboard";
import { makeStyles, type Theme, useTheme } from "../../../theme/index.ts";
import {
  ArrowDuelWhatIfOverlay,
  BoardCoordinateOverlay,
  BoardInputBlocker,
  LastMoveOverlay,
  MoveFeedbackOverlay
} from "../session/boardOverlays.tsx";
import type { BoardMove } from "./boardMove.ts";
import { chessboardColorsFor } from "./chessboardColors.ts";

type ChessboardProps = ComponentProps<typeof Chessboard>;
type ArrowDuelWhatIfOverlayProps = ComponentProps<typeof ArrowDuelWhatIfOverlay>;

export type InteractiveBoardTimeoutOverlay = {
  accessible?: boolean;
  accessibilityLabel?: string;
  detail?: string;
  testID: string;
  title: string;
  titleVariant?: "practice" | "review";
};

export interface InteractiveBoardSurfaceProps {
  arrowDuelWhatIf?: Omit<ArrowDuelWhatIfOverlayProps, "compactTitle" | "veryCompactTitle">;
  blocksExternalGesture?: ChessboardProps["blocksExternalGesture"];
  boardRef?: RefObject<ChessboardRef | null>;
  boardSize: number;
  chessboardKey: string;
  children?: React.ReactNode;
  draggableColor: ChessboardProps["draggableColor"];
  durations: ChessboardProps["durations"];
  emptyLabel?: string;
  fen: string | null | undefined;
  flipped: boolean;
  gestureEnabled: boolean;
  inputBlocked: boolean;
  lastMove?: {
    move: BoardMove;
    testID: string;
  };
  onIllegalMove?: ChessboardProps["onIllegalMove"];
  onMove?: ChessboardProps["onMove"];
  onReady?: ChessboardProps["onReady"];
  showMoveFeedback?: boolean;
  spriteSource: ChessboardProps["spriteSource"];
  squareHighlights?: ChessboardProps["squareHighlights"];
  timeoutOverlay?: InteractiveBoardTimeoutOverlay;
  whatIfAboveTimeout?: boolean;
}

/**
 * Shared frame styling for the host `<View>` that wraps
 * `InteractiveBoardSurface`. Keeping the host `<View>` at the call site lets
 * each screen attach its own native `testID`, measurement `ref`/`onLayout`,
 * and touch handlers directly on the host element without wrapper indirection.
 */
export function boardSurfaceFrameStyle(theme: Theme, boardSize: number): ViewStyle {
  return {
    borderColor: theme.colors.border.default,
    borderRadius: 8,
    borderWidth: 1,
    height: boardSize,
    overflow: "hidden",
    position: "relative",
    width: boardSize
  };
}

/**
 * Shared chessboard + overlay stack used inside a `boardSurfaceFrameStyle`
 * `<View>` by active Practice sessions, Review sessions, and the first-use
 * session guide.
 */
export function InteractiveBoardSurface({
  arrowDuelWhatIf,
  blocksExternalGesture,
  boardRef,
  boardSize,
  chessboardKey,
  children,
  draggableColor,
  durations,
  emptyLabel,
  fen,
  flipped,
  gestureEnabled,
  inputBlocked,
  lastMove,
  onIllegalMove,
  onMove,
  onReady,
  showMoveFeedback = false,
  spriteSource,
  squareHighlights,
  timeoutOverlay,
  whatIfAboveTimeout = false
}: InteractiveBoardSurfaceProps): React.JSX.Element {
  const appTheme = useTheme();
  const styles = useStyles();

  const arrowDuelWhatIfNode = arrowDuelWhatIf ? (
    <ArrowDuelWhatIfOverlay
      {...arrowDuelWhatIf}
      compactTitle={boardSize < 300}
      veryCompactTitle={boardSize < 250}
    />
  ) : null;

  const timeoutOverlayNode = timeoutOverlay ? (
    <View
      {...(timeoutOverlay.accessible ? { accessible: true } : {})}
      {...(timeoutOverlay.accessibilityLabel
        ? { accessibilityLabel: timeoutOverlay.accessibilityLabel }
        : {})}
      accessibilityLiveRegion="assertive"
      accessibilityRole="alert"
      style={styles.puzzleTimeoutOverlay}
      testID={timeoutOverlay.testID}
    >
      <Text
        style={timeoutOverlay.titleVariant === "review"
          ? styles.reviewTimeoutOverlayTitle
          : styles.practiceTimeoutOverlayTitle}
      >
        {timeoutOverlay.title}
      </Text>
      {timeoutOverlay.detail ? (
        <Text style={styles.puzzleTimeoutOverlayDetail}>{timeoutOverlay.detail}</Text>
      ) : null}
    </View>
  ) : null;

  return (
    <>
      {fen ? (
        <Chessboard
          key={chessboardKey}
          {...(boardRef ? { ref: boardRef } : {})}
          {...(blocksExternalGesture !== undefined ? { blocksExternalGesture } : {})}
          fen={fen}
          {...(onMove ? { onMove } : {})}
          {...(onIllegalMove ? { onIllegalMove } : {})}
          gestureEnabled={gestureEnabled}
          draggableColor={draggableColor}
          boardSize={boardSize}
          flipped={flipped}
          withLetters={false}
          withNumbers={false}
          durations={durations}
          spriteSource={spriteSource}
          colors={chessboardColorsFor(appTheme)}
          squareHighlights={squareHighlights}
          {...(onReady !== undefined ? { onReady } : {})}
        />
      ) : (
        <View style={[styles.emptyBoard, { width: boardSize, height: boardSize }]}>
          <Text style={styles.emptyBoardText}>{emptyLabel ?? ""}</Text>
        </View>
      )}

      {fen ? (
        <BoardCoordinateOverlay
          boardSize={boardSize}
          flipped={flipped}
        />
      ) : null}

      {inputBlocked ? <BoardInputBlocker /> : null}

      {lastMove ? (
        <LastMoveOverlay
          boardSize={boardSize}
          move={lastMove.move}
          overlayTestID={lastMove.testID}
        />
      ) : null}

      {showMoveFeedback ? (
        <MoveFeedbackOverlay boardSize={boardSize} />
      ) : null}

      {whatIfAboveTimeout ? timeoutOverlayNode : arrowDuelWhatIfNode}
      {whatIfAboveTimeout ? arrowDuelWhatIfNode : timeoutOverlayNode}

      {children}
    </>
  );
}

const useStyles = makeStyles((theme) => ({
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
  puzzleTimeoutOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    backgroundColor: theme.colors.scrimStrong,
    justifyContent: "center",
    zIndex: 60
  },
  practiceTimeoutOverlayTitle: {
    color: theme.colors.text.onAccent,
    fontSize: 22,
    fontWeight: "900"
  },
  reviewTimeoutOverlayTitle: {
    ...theme.typography.title,
    color: theme.colors.text.onAccent,
    fontWeight: "700"
  },
  puzzleTimeoutOverlayDetail: {
    color: theme.colors.text.inverse,
    fontSize: 12,
    fontWeight: "700",
    marginTop: 4
  }
}));
