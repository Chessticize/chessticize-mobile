import React, { useEffect } from "react";
import { StyleSheet, Text, View } from "react-native";
import TestRenderer, { act } from "react-test-renderer";
import { AdaptiveBoardStageLayout } from "../src/components/practice/shared/AdaptiveBoardStageLayout.tsx";
import { ThemeProvider } from "../src/theme/index.ts";

describe("AdaptiveBoardStageLayout", () => {
  it("keeps the board mounted across stacked-to-rail-to-stacked transitions", () => {
    let mountCount = 0;
    let unmountCount = 0;

    function TrackedBoard(): React.JSX.Element {
      useEffect(() => {
        mountCount += 1;
        return () => {
          unmountCount += 1;
        };
      }, []);
      return <View testID="tracked-board" />;
    }

    function renderTree(usesRail: boolean): React.JSX.Element {
      return (
        <ThemeProvider>
          <AdaptiveBoardStageLayout
            board={<TrackedBoard key="session-board" />}
            boardSize={360}
            packedRowWidth={700}
            railBoardLaneTestID="rail-board-lane"
            railContent={<Text testID="rail-slot">Rail</Text>}
            railContentCompact
            railContentTestID="rail-content"
            railGap={20}
            railLayoutTestID="rail-layout"
            railScrollEnabled={false}
            railScrollTestID="rail-scroll"
            railWidth={320}
            stackedAboveBoard={<Text testID="stacked-above">Above</Text>}
            stackedBelowBoard={<Text testID="stacked-below">Below</Text>}
            stackedBoardLaneStyle={{ gap: 12 }}
            stackedBoardLaneTestID="stacked-board-lane"
            stackedLayoutStyle={{ gap: 12 }}
            stackedLayoutTestID="stacked-layout"
            stackedSiblingAfterBoardLane={<Text testID="stacked-sibling">Sibling</Text>}
            usesRail={usesRail}
          />
        </ThemeProvider>
      );
    }

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(renderTree(false));
    });

    const stackedBoard = renderer.root.findByProps({ testID: "tracked-board" });
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);
    expect(renderer.root.findByProps({ testID: "stacked-layout" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "stacked-board-lane" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "stacked-above" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "stacked-below" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "stacked-sibling" })).toBeTruthy();
    expect(() => renderer.root.findByProps({ testID: "rail-scroll" })).toThrow();

    act(() => {
      renderer.update(renderTree(true));
    });

    const railBoard = renderer.root.findByProps({ testID: "tracked-board" });
    expect(railBoard).toBe(stackedBoard);
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);
    expect(renderer.root.findByProps({ testID: "rail-layout" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "rail-board-lane" })).toBeTruthy();
    expect(renderer.root.findByProps({ testID: "rail-scroll" }).props.scrollEnabled).toBe(false);
    expect(renderer.root.findByProps({ testID: "rail-slot" })).toBeTruthy();
    expect(() => renderer.root.findByProps({ testID: "stacked-above" })).toThrow();
    expect(() => renderer.root.findByProps({ testID: "stacked-below" })).toThrow();
    expect(() => renderer.root.findByProps({ testID: "stacked-sibling" })).toThrow();

    act(() => {
      renderer.update(renderTree(false));
    });

    expect(renderer.root.findByProps({ testID: "tracked-board" })).toBe(stackedBoard);
    expect(mountCount).toBe(1);
    expect(unmountCount).toBe(0);

    act(() => {
      renderer.unmount();
    });
    expect(unmountCount).toBe(1);
  });

  it("applies rail centering and compact gap only when requested", () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <ThemeProvider>
          <AdaptiveBoardStageLayout
            board={<View testID="board" />}
            boardSize={400}
            centerRailContent={false}
            packedRowWidth={760}
            railBoardLaneTestID="rail-board-lane"
            railContent={<Text>Rail</Text>}
            railContentCompact={false}
            railContentTestID="rail-content"
            railGap={24}
            railLayoutTestID="rail-layout"
            railScrollTestID="rail-scroll"
            railWidth={336}
            stackedBoardLaneStyle={{ gap: 12 }}
            stackedLayoutStyle={{ gap: 12 }}
            stackedLayoutTestID="stacked-layout"
            usesRail
          />
        </ThemeProvider>
      );
    });

    const uncenteredStyle = StyleSheet.flatten(
      renderer.root.findByProps({ testID: "rail-content" }).props.style
    );
    expect(uncenteredStyle.justifyContent).toBeUndefined();
    expect(uncenteredStyle.gap).toBeUndefined();
    expect(uncenteredStyle.minHeight).toBe(400);
    expect(uncenteredStyle.width).toBe(336);
    expect(renderer.root.findByProps({ testID: "rail-scroll" }).props.scrollEnabled).toBeUndefined();

    act(() => {
      renderer.update(
        <ThemeProvider>
          <AdaptiveBoardStageLayout
            board={<View testID="board" />}
            boardSize={400}
            centerRailContent
            packedRowWidth={760}
            railBoardLaneTestID="rail-board-lane"
            railContent={<Text>Rail</Text>}
            railContentCompact
            railContentTestID="rail-content"
            railGap={24}
            railLayoutTestID="rail-layout"
            railScrollTestID="rail-scroll"
            railWidth={336}
            stackedBoardLaneStyle={{ gap: 12 }}
            stackedLayoutStyle={{ gap: 12 }}
            stackedLayoutTestID="stacked-layout"
            usesRail
          />
        </ThemeProvider>
      );
    });

    const centeredStyle = StyleSheet.flatten(
      renderer.root.findByProps({ testID: "rail-content" }).props.style
    );
    expect(centeredStyle.justifyContent).toBe("center");
    expect(centeredStyle.gap).toBe(10);

    act(() => {
      renderer.unmount();
    });
  });
});
