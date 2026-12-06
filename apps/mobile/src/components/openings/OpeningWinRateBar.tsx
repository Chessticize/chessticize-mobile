import React from "react";
import { View } from "react-native";
import { makeStyles, useTheme } from "../../theme/index.ts";

export interface OpeningWinRateBarProps {
  wins: number;
  draws: number;
  losses: number;
  testID?: string;
}

/**
 * Compact 3-segment W/D/L capsule bar following InGameDiagnosisCard's bar rhythm.
 */
export function OpeningWinRateBar({
  wins,
  draws,
  losses,
  testID
}: OpeningWinRateBarProps): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const sum = wins + draws + losses;
  const wPct = sum > 0 ? Math.round((wins / sum) * 100) : 0;
  const dPct = sum > 0 ? Math.round((draws / sum) * 100) : 0;
  const lPct = sum > 0 ? Math.max(0, 100 - wPct - dPct) : 0;

  return (
    <View
      accessibilityLabel={`${wins}W ${draws}D ${losses}L`}
      accessible
      style={styles.track}
      testID={testID}
    >
      {wPct > 0 ? (
        <View
          style={[styles.segment, { flex: wPct, backgroundColor: theme.colors.positive.s600 }]}
        />
      ) : null}
      {dPct > 0 ? (
        <View
          style={[styles.segment, { flex: dPct, backgroundColor: theme.colors.text.tertiary }]}
        />
      ) : null}
      {lPct > 0 ? (
        <View
          style={[styles.segment, { flex: lPct, backgroundColor: theme.colors.danger.s500 }]}
        />
      ) : null}
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  track: {
    flexDirection: "row",
    height: 6,
    borderRadius: theme.shape.capsule,
    overflow: "hidden",
    backgroundColor: theme.colors.surfaceSunken,
    gap: 1,
    minWidth: 56
  },
  segment: {
    height: "100%"
  }
}));
