import React, { type RefObject } from "react";
import { ScrollView, type StyleProp, View, type ViewStyle } from "react-native";
import { makeStyles } from "../../../theme/index.ts";

export interface AdaptiveBoardStageLayoutProps {
  board: React.ReactNode;
  boardSize: number;
  centerRailContent?: boolean;
  packedRowWidth: number;
  railBoardLaneTestID: string;
  railContent: React.ReactNode;
  railContentCompact?: boolean;
  railContentTestID: string;
  railGap: number;
  railLayoutTestID: string;
  railScrollEnabled?: boolean;
  railScrollRef?: RefObject<ScrollView | null>;
  railScrollTestID: string;
  railWidth: number;
  stackedAboveBoard?: React.ReactNode;
  stackedBelowBoard?: React.ReactNode;
  stackedBoardLaneStyle: StyleProp<ViewStyle>;
  stackedBoardLaneTestID?: string;
  stackedLayoutStyle: StyleProp<ViewStyle>;
  stackedLayoutTestID: string;
  stackedSiblingAfterBoardLane?: React.ReactNode;
  usesRail: boolean;
}

/**
 * Responsive board + control-rail container shared by active Practice sessions
 * and Review sessions. Keeps the native Chessboard mounted under the exact
 * same parent `<View>` and child slot when toggling between stacked and rail
 * layouts so Skia does not remount and drop its piece sprite atlas on rotation
 * or font-scale changes.
 */
export function AdaptiveBoardStageLayout({
  board,
  boardSize,
  centerRailContent = false,
  packedRowWidth,
  railBoardLaneTestID,
  railContent,
  railContentCompact = false,
  railContentTestID,
  railGap,
  railLayoutTestID,
  railScrollEnabled,
  railScrollRef,
  railScrollTestID,
  railWidth,
  stackedAboveBoard = null,
  stackedBelowBoard = null,
  stackedBoardLaneStyle,
  stackedBoardLaneTestID,
  stackedLayoutStyle,
  stackedLayoutTestID,
  stackedSiblingAfterBoardLane = null,
  usesRail
}: AdaptiveBoardStageLayoutProps): React.JSX.Element {
  const styles = useStyles();

  return (
    <View
      style={usesRail
        ? [
            styles.railRow,
            {
              gap: railGap,
              width: packedRowWidth
            }
          ]
        : stackedLayoutStyle}
      testID={usesRail ? railLayoutTestID : stackedLayoutTestID}
    >
      <View
        style={usesRail
          ? [styles.boardLaneRail, { width: boardSize }]
          : stackedBoardLaneStyle}
        testID={usesRail ? railBoardLaneTestID : stackedBoardLaneTestID}
      >
        {!usesRail ? stackedAboveBoard : null}
        {board}
        {!usesRail ? stackedBelowBoard : null}
      </View>
      {usesRail ? (
        <ScrollView
          {...(railScrollRef ? { ref: railScrollRef } : {})}
          {...(railScrollEnabled !== undefined ? { scrollEnabled: railScrollEnabled } : {})}
          style={[
            styles.controlRailScroll,
            {
              height: boardSize,
              width: railWidth
            }
          ]}
          contentContainerStyle={[
            styles.controlRailScrollContent,
            {
              minHeight: boardSize,
              width: railWidth
            }
          ]}
          testID={railScrollTestID}
        >
          <View
            style={[
              styles.controlRail,
              railContentCompact ? styles.controlRailCompact : null,
              centerRailContent ? styles.controlRailCentered : null,
              {
                minHeight: boardSize,
                width: railWidth
              }
            ]}
            testID={railContentTestID}
          >
            {railContent}
          </View>
        </ScrollView>
      ) : stackedSiblingAfterBoardLane}
    </View>
  );
}

const useStyles = makeStyles(() => ({
  railRow: {
    alignSelf: "center",
    alignItems: "center",
    flexDirection: "row"
  },
  boardLaneRail: {
    alignItems: "center",
    flexGrow: 0,
    flexShrink: 0,
    gap: 12,
    justifyContent: "center",
    minWidth: 0
  },
  controlRailScroll: {
    flexGrow: 0,
    flexShrink: 0,
    maxHeight: "100%"
  },
  controlRailScrollContent: {
    paddingBottom: 4
  },
  controlRail: {
    flexGrow: 1
  },
  controlRailCompact: {
    gap: 10
  },
  controlRailCentered: {
    justifyContent: "center"
  }
}));
