import React from "react";
import { StyleSheet, Text, View } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import {
  boardSurfaceFrameStyle,
  InteractiveBoardSurface
} from "../src/components/practice/shared/InteractiveBoardSurface.tsx";
import { lightTheme, ThemeProvider } from "../src/theme/index.ts";

jest.mock("react-native-chessboard", () => {
  const ReactMock = require("react");
  const { View: MockView } = require("react-native");
  const MockChessboard = ReactMock.forwardRef((props: Record<string, unknown>, _ref: unknown) =>
    ReactMock.createElement(MockView, { ...props, testID: "mock-chessboard" })
  );
  return {
    __esModule: true,
    default: MockChessboard
  };
});

describe("InteractiveBoardSurface", () => {
  it("builds the shared board frame style from theme and boardSize", () => {
    expect(boardSurfaceFrameStyle(lightTheme, 320)).toEqual({
      borderColor: lightTheme.colors.border.default,
      borderRadius: 8,
      borderWidth: 1,
      height: 320,
      overflow: "hidden",
      position: "relative",
      width: 320
    });
  });

  it("renders the empty board placeholder and omits coordinates when fen is null", () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <View style={boardSurfaceFrameStyle(lightTheme, 320)} testID="test-board">
            <InteractiveBoardSurface
              boardSize={320}
              chessboardKey="idle"
              draggableColor={null}
              durations={{ move: 200 }}
              emptyLabel="Ready"
              fen={null}
              flipped={false}
              gestureEnabled={false}
              inputBlocked={false}
              spriteSource={1}
            />
          </View>
        </ThemeProvider>
      );
    });

    expect(renderer.root.findByProps({ testID: "test-board" })).toBeTruthy();
    expect(() => renderer.root.findByProps({ testID: "mock-chessboard" })).toThrow();
    expect(() => renderer.root.findByProps({ testID: "board-coordinate-overlay" })).toThrow();
    expect(() => renderer.root.findByProps({ testID: "board-input-blocker" })).toThrow();
    const texts = renderer.root.findAllByType(Text).map((node) => node.props.children);
    expect(texts).toContain("Ready");

    act(() => {
      renderer.unmount();
    });
  });

  it("renders the board, overlays, and extra children while preserving callback refs", () => {
    const onMove = jest.fn();
    const onIllegalMove = jest.fn();

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <View style={boardSurfaceFrameStyle(lightTheme, 280)} testID="test-board">
            <InteractiveBoardSurface
              arrowDuelWhatIf={{
                detail: "Find the reply",
                testIDPrefix: "test-duel"
              }}
              boardSize={280}
              chessboardKey="puzzle-1"
              draggableColor="w"
              durations={{ move: 200 }}
              fen="rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
              flipped={false}
              gestureEnabled
              inputBlocked
              lastMove={{ move: { from: "e2", to: "e4" }, testID: "test-last-move" }}
              onIllegalMove={onIllegalMove}
              onMove={onMove}
              showMoveFeedback
              spriteSource={1}
            >
              <View testID="extra-child-overlay" />
            </InteractiveBoardSurface>
          </View>
        </ThemeProvider>
      );
    });

    const chessboard = renderer.root.findByProps({ testID: "mock-chessboard" });
    expect(chessboard.props.onMove).toBe(onMove);
    expect(chessboard.props.onIllegalMove).toBe(onIllegalMove);
    expect(renderer.root.findByProps({ testID: "board-coordinate-overlay" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "board-input-blocker" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "test-last-move" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "move-feedback-overlay" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "test-duel-what-if-overlay" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "extra-child-overlay" })).toBeTruthy();

    act(() => {
      renderer.unmount();
    });
  });

  it("preserves practice and review timeout overlay typography and accessibility variants", () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <InteractiveBoardSurface
            boardSize={320}
            chessboardKey="p-1"
            draggableColor={null}
            durations={{ move: 200 }}
            fen="7k/8/5KQ1/8/8/8/8/8 w - - 0 1"
            flipped={false}
            gestureEnabled
            inputBlocked
            spriteSource={1}
            timeoutOverlay={{
              detail: "Added to Review",
              testID: "session-puzzle-timeout-overlay",
              title: "Timed out",
              titleVariant: "practice"
            }}
          />
        </ThemeProvider>
      );
    });

    const practiceOverlay = renderer.root.findByProps({ testID: "session-puzzle-timeout-overlay" });
    expect(practiceOverlay.props.accessible).toBeUndefined();
    const practiceTexts = practiceOverlay.findAllByType(Text);
    expect(practiceTexts.map((node) => node.props.children)).toEqual(["Timed out", "Added to Review"]);
    expect(StyleSheet.flatten(practiceTexts[0].props.style).fontWeight).toBe("900");

    act(() => {
      renderer.update(
        <ThemeProvider>
          <InteractiveBoardSurface
            boardSize={320}
            chessboardKey="r-1"
            draggableColor={null}
            durations={{ move: 200 }}
            fen="7k/8/5KQ1/8/8/8/8/8 w - - 0 1"
            flipped={false}
            gestureEnabled={false}
            inputBlocked
            spriteSource={1}
            timeoutOverlay={{
              accessible: true,
              accessibilityLabel: "Timed out",
              testID: "review-puzzle-timeout-overlay",
              title: "Timed out",
              titleVariant: "review"
            }}
          />
        </ThemeProvider>
      );
    });

    const reviewOverlay = renderer.root.findByProps({ testID: "review-puzzle-timeout-overlay" });
    expect(reviewOverlay.props.accessible).toBe(true);
    expect(reviewOverlay.props.accessibilityLabel).toBe("Timed out");
    const reviewTexts = reviewOverlay.findAllByType(Text);
    expect(reviewTexts.map((node) => node.props.children)).toEqual(["Timed out"]);
    expect(StyleSheet.flatten(reviewTexts[0].props.style).fontWeight).toBe("700");

    act(() => {
      renderer.unmount();
    });
  });

  it("preserves relative sibling z-order between timeout and what-if overlays for Practice vs Review", () => {
    const collectOverlayOrder = (whatIfAboveTimeout?: boolean): string[] => {
      let renderer!: TestRenderer.ReactTestRenderer;
      act(() => {
        renderer = TestRenderer.create(
          <ThemeProvider>
            <View testID="host-frame">
              <InteractiveBoardSurface
                arrowDuelWhatIf={{
                  detail: "Find the reply",
                  testIDPrefix: "duel"
                }}
                boardSize={320}
                chessboardKey="z-order-1"
                draggableColor={null}
                durations={{ move: 200 }}
                fen="7k/8/5KQ1/8/8/8/8/8 w - - 0 1"
                flipped={false}
                gestureEnabled={false}
                inputBlocked
                spriteSource={1}
                timeoutOverlay={{
                  testID: "timeout-overlay",
                  title: "Timed out"
                }}
                {...(whatIfAboveTimeout !== undefined ? { whatIfAboveTimeout } : {})}
              />
            </View>
          </ThemeProvider>
        );
      });
      const order = renderer.root
        .findAll((node) =>
          typeof node.type === "string"
          && (node.props.testID === "timeout-overlay" || node.props.testID === "duel-what-if-overlay")
        )
        .map((node) => String(node.props.testID));
      act(() => {
        renderer.unmount();
      });
      return order;
    };

    // Review default: what-if first, timeout second (timeout paints on top at zIndex 60).
    expect(collectOverlayOrder(false)).toEqual(["duel-what-if-overlay", "timeout-overlay"]);
    expect(collectOverlayOrder(undefined)).toEqual(["duel-what-if-overlay", "timeout-overlay"]);
    // Practice: timeout first, what-if second (what-if paints on top at zIndex 60).
    expect(collectOverlayOrder(true)).toEqual(["timeout-overlay", "duel-what-if-overlay"]);
  });
});
