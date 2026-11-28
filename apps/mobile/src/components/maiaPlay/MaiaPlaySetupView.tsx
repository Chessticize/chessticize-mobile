import React, { useEffect, useRef, useState } from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import {
  MAIA_MAX_OPPONENT_RATING,
  MAIA_MIN_RATING,
  clampMaiaOpponentRating,
  classifyMaiaTimeControl,
  resolveMaiaOpponentRating,
  stepMaiaOpponentRating,
  type MaiaColorPreference,
  type MaiaGameState,
  type MaiaRatingRecord,
  type MaiaSetupPreferences,
  type MaiaThinkingPace,
  type MaiaTimeClass,
  type MaiaTimeControl
} from "../../../../../packages/core/src/index.ts";
import { useTranslation } from "../../i18n/index.ts";
import { makeStyles, useTheme } from "../../theme/index.ts";
import { usePracticeViewport } from "../PracticeViewport.tsx";
import { AppText, Button, Icon, Section, SegmentedControl } from "../ui/index.tsx";
import { formatMaiaTimeControlDisplay, maiaTimeClassLabel } from "./maiaPlayPresentation.ts";
import { MaiaTimeControlPickerModal } from "./MaiaTimeControlPickerModal.tsx";

export interface MaiaPlaySetupViewProps {
  preferences: MaiaSetupPreferences;
  ratingsByClass: Readonly<Record<MaiaTimeClass, MaiaRatingRecord>>;
  /** Explicit user override for Maia's rating; null/undefined defaults to matching the user's rating. */
  customOpponentRating?: number | null;
  activeGame?: MaiaGameState | null;
  onPatchPreferences: (patch: Partial<MaiaSetupPreferences>) => void;
  onMatchUserRating?: () => void;
  onChangeInitialRating?: (timeClass: MaiaTimeClass, rating: number) => void;
  onStartGame: () => void;
  onResumeGame: () => void;
  onBack: () => void;
}

export function MaiaPlaySetupView({
  preferences,
  ratingsByClass,
  customOpponentRating = null,
  activeGame,
  onPatchPreferences,
  onMatchUserRating,
  onStartGame,
  onResumeGame,
  onBack
}: MaiaPlaySetupViewProps): React.JSX.Element {
  const styles = useStyles();
  const theme = useTheme();
  const { t } = useTranslation();
  const viewport = usePracticeViewport();
  const [timePickerOpen, setTimePickerOpen] = useState(false);

  const selectedTimeClass = classifyMaiaTimeControl(preferences.timeControl);
  const currentRating = ratingsByClass[selectedTimeClass];
  const effectiveOpponentRating = resolveMaiaOpponentRating(
    currentRating.rating,
    customOpponentRating
  );
  const isMatchingUserRating = customOpponentRating === null;
  const [ratingInputText, setRatingInputText] = useState<string>(String(effectiveOpponentRating));
  const ratingInputTextRef = useRef<string>(String(effectiveOpponentRating));
  const [isEditingRating, setIsEditingRating] = useState(false);
  const isEditingRatingRef = useRef(false);
  const hasResumable = activeGame != null && activeGame.status === "playing";
  const isCompactLandscape = viewport.width > viewport.height && viewport.height < 520;

  useEffect(() => {
    if (!isEditingRating) {
      const nextText = String(effectiveOpponentRating);
      ratingInputTextRef.current = nextText;
      setRatingInputText(nextText);
    }
  }, [effectiveOpponentRating, isEditingRating]);

  const updateTimeControl = (timeControl: MaiaTimeControl) => {
    onPatchPreferences({ timeControl });
  };

  const commitRatingInput = (): void => {
    if (!isEditingRatingRef.current) {
      return;
    }
    isEditingRatingRef.current = false;
    setIsEditingRating(false);
    const trimmed = ratingInputTextRef.current.trim();
    if (trimmed.length === 0) {
      const fallback = String(effectiveOpponentRating);
      ratingInputTextRef.current = fallback;
      setRatingInputText(fallback);
      return;
    }
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) {
      const fallback = String(effectiveOpponentRating);
      ratingInputTextRef.current = fallback;
      setRatingInputText(fallback);
      return;
    }
    const clamped = clampMaiaOpponentRating(parsed);
    const clampedText = String(clamped);
    ratingInputTextRef.current = clampedText;
    setRatingInputText(clampedText);
    if (clamped !== effectiveOpponentRating || !isMatchingUserRating) {
      onPatchPreferences({ opponentRating: clamped });
    }
  };

  const handleRatingInputChange = (raw: string): void => {
    const digitsOnly = raw.replace(/[^0-9]/g, "");
    ratingInputTextRef.current = digitsOnly;
    setRatingInputText(digitsOnly);
    if (digitsOnly.length === 0) {
      return;
    }
    const parsed = Number.parseInt(digitsOnly, 10);
    if (
      Number.isFinite(parsed) &&
      parsed >= MAIA_MIN_RATING &&
      parsed <= MAIA_MAX_OPPONENT_RATING
    ) {
      onPatchPreferences({ opponentRating: parsed });
    }
  };

  const handleStepOpponentRating = (direction: -1 | 1): void => {
    isEditingRatingRef.current = false;
    setIsEditingRating(false);
    Keyboard?.dismiss?.();
    const next = stepMaiaOpponentRating(effectiveOpponentRating, direction);
    const nextText = String(next);
    ratingInputTextRef.current = nextText;
    setRatingInputText(nextText);
    onPatchPreferences({ opponentRating: next });
  };

  const handleSelectMatchUserRating = (): void => {
    isEditingRatingRef.current = false;
    setIsEditingRating(false);
    Keyboard?.dismiss?.();
    const matched = resolveMaiaOpponentRating(currentRating.rating, null);
    const matchedText = String(matched);
    ratingInputTextRef.current = matchedText;
    setRatingInputText(matchedText);
    if (onMatchUserRating) {
      onMatchUserRating();
    } else {
      onPatchPreferences({ opponentRating: matched });
    }
  };

  const handleStartPress = (): void => {
    if (isEditingRatingRef.current) {
      commitRatingInput();
    }
    Keyboard?.dismiss?.();
    onStartGame();
  };

  const timeControlField = (
    <View style={styles.field}>
      <AppText tone="secondary" variant="caption">
        {t("maiaPlay.setup.timeControl")}
      </AppText>
      <Pressable
        accessibilityRole="button"
        style={[styles.pickerPill, isCompactLandscape ? styles.controlCompact : null]}
        testID="maia-setup-time-control"
        onPress={() => setTimePickerOpen(true)}
      >
        <View style={styles.pickerPillLeft}>
          <Icon color={theme.colors.accent.s600} name="clock" size={18} />
          <AppText variant="headline">
            {`${maiaTimeClassLabel(selectedTimeClass, t)} · ${formatMaiaTimeControlDisplay(preferences.timeControl, t)}`}
          </AppText>
        </View>
        <View style={styles.pickerPillRight}>
          <AppText tone="secondary" variant="footnote" testID="maia-setup-current-rating">
            {currentRating.rating}
          </AppText>
          <Icon color={theme.colors.text.secondary} name="chevronDown" size={18} />
        </View>
      </Pressable>
    </View>
  );

  const modeField = (
    <View style={styles.field}>
      <AppText tone="secondary" variant="caption">
        {t("maiaPlay.setup.mode")}
      </AppText>
      <SegmentedControl<"rated" | "unrated">
        accessibilityLabel={t("maiaPlay.setup.mode")}
        options={[
          { value: "rated", label: t("maiaPlay.mode.rated"), testID: "maia-mode-rated" },
          { value: "unrated", label: t("maiaPlay.mode.unrated"), testID: "maia-mode-unrated" }
        ]}
        semantics="radio"
        testID="maia-setup-mode"
        value={preferences.rated ? "rated" : "unrated"}
        onChange={(next) =>
          onPatchPreferences({
            rated: next === "rated"
          })
        }
      />
    </View>
  );

  const opponentRatingField = (
    <View style={styles.field}>
      <View style={styles.fieldHeader}>
        <AppText tone="secondary" variant="caption">
          {t("maiaPlay.setup.opponentRating")}
        </AppText>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ selected: isMatchingUserRating }}
          style={({ pressed }) => [
            styles.matchPill,
            isMatchingUserRating ? styles.matchPillActive : null,
            pressed ? styles.pressed : null
          ]}
          testID="maia-match-user-rating"
          onPress={handleSelectMatchUserRating}
        >
          <AppText
            style={isMatchingUserRating ? styles.matchPillTextActive : styles.matchPillText}
            variant="caption"
          >
            {t("maiaPlay.setup.matchesYours", { rating: currentRating.rating })}
          </AppText>
        </Pressable>
      </View>
      <View
        style={[styles.opponentStepper, isCompactLandscape ? styles.controlCompact : null]}
        testID="maia-opponent-rating-stepper"
      >
        <Pressable
          accessibilityLabel={t("maiaPlay.setup.decreaseOpponentRating")}
          accessibilityRole="button"
          disabled={effectiveOpponentRating <= MAIA_MIN_RATING}
          style={styles.stepButton}
          testID="maia-opponent-rating-dec"
          onPress={() => handleStepOpponentRating(-1)}
        >
          <Icon color={theme.colors.text.primary} name="remove" size={18} />
        </Pressable>
        <TextInput
          accessibilityLabel={t("maiaPlay.setup.opponentRating")}
          keyboardType="number-pad"
          maxLength={4}
          returnKeyType="done"
          selectTextOnFocus
          style={styles.ratingInput}
          testID="maia-opponent-rating-value"
          value={ratingInputText}
          onBlur={commitRatingInput}
          onChangeText={handleRatingInputChange}
          onEndEditing={commitRatingInput}
          onFocus={() => {
            isEditingRatingRef.current = true;
            setIsEditingRating(true);
          }}
          onSubmitEditing={commitRatingInput}
        />
        <Pressable
          accessibilityLabel={t("maiaPlay.setup.increaseOpponentRating")}
          accessibilityRole="button"
          disabled={effectiveOpponentRating >= MAIA_MAX_OPPONENT_RATING}
          style={styles.stepButton}
          testID="maia-opponent-rating-inc"
          onPress={() => handleStepOpponentRating(1)}
        >
          <Icon color={theme.colors.text.primary} name="add" size={18} />
        </Pressable>
      </View>
    </View>
  );

  const colorField = (
    <View style={styles.field}>
      <AppText tone="secondary" variant="caption">
        {t("maiaPlay.setup.playAs")}
      </AppText>
      <SegmentedControl<MaiaColorPreference>
        accessibilityLabel={t("maiaPlay.setup.playAs")}
        options={[
          { value: "random", label: t("maiaPlay.color.random"), testID: "maia-color-random" },
          { value: "w", label: t("maiaPlay.color.white"), testID: "maia-color-w" },
          { value: "b", label: t("maiaPlay.color.black"), testID: "maia-color-b" }
        ]}
        semantics="radio"
        testID="maia-setup-color"
        value={preferences.colorPreference}
        onChange={(colorPreference) => onPatchPreferences({ colorPreference })}
      />
    </View>
  );

  const paceField = (
    <View style={styles.field}>
      <AppText tone="secondary" variant="caption">
        {t("maiaPlay.setup.thinkingPace")}
      </AppText>
      <SegmentedControl<MaiaThinkingPace>
        accessibilityLabel={t("maiaPlay.setup.thinkingPace")}
        options={[
          { value: "human", label: t("maiaPlay.pace.human"), testID: "maia-pace-human" },
          { value: "instant", label: t("maiaPlay.pace.instant"), testID: "maia-pace-instant" }
        ]}
        semantics="radio"
        testID="maia-setup-pace"
        value={preferences.thinkingPace}
        onChange={(thinkingPace) => onPatchPreferences({ thinkingPace })}
      />
    </View>
  );

  const startButton = (
    <Button
      label={t("maiaPlay.action.startGame")}
      size={isCompactLandscape ? "compact" : "regular"}
      stretch
      testID="maia-start-game"
      onPress={handleStartPress}
    />
  );

  return (
    <View style={styles.root} testID="maia-play-setup">
      <View style={[styles.topBar, isCompactLandscape ? styles.topBarCompactLandscape : null]}>
        <Pressable
          accessibilityLabel={t("common.back")}
          accessibilityRole="button"
          hitSlop={10}
          style={styles.backButton}
          testID="maia-setup-back"
          onPress={onBack}
        >
          <Icon color={theme.colors.text.primary} name="chevronLeft" size={20} />
          <AppText variant="subheadline">{t("common.back")}</AppText>
        </Pressable>
        <AppText accessibilityRole="header" variant="title">
          {t("maiaPlay.title")}
        </AppText>
        <View style={styles.topBarSpacer} />
      </View>

      <ScrollView
        contentContainerStyle={[
          styles.content,
          isCompactLandscape ? styles.contentCompactLandscape : null
        ]}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {hasResumable ? (
          <Section style={styles.resumeCard}>
            <View style={styles.resumeRow}>
              <View style={styles.resumeCopy}>
                <AppText variant="headline">{t("maiaPlay.resumeTitle")}</AppText>
                <AppText tone="secondary" variant="footnote">
                  {`${maiaTimeClassLabel(activeGame.timeClass, t)} ${formatMaiaTimeControlDisplay(activeGame.timeControl, t)} · Maia ${activeGame.maiaRating}`}
                </AppText>
              </View>
              <Button
                label={t("maiaPlay.action.resume")}
                size="compact"
                testID="maia-setup-resume"
                onPress={onResumeGame}
              />
            </View>
          </Section>
        ) : null}

        {isCompactLandscape ? (
          <Section style={styles.formCardCompactLandscape}>
            <View style={styles.compactColumnsRow}>
              <View style={styles.compactColumn}>
                {timeControlField}
                {modeField}
                {opponentRatingField}
              </View>
              <View style={[styles.compactColumn, styles.compactColumnRight]}>
                <View style={styles.compactColumnFields}>
                  {colorField}
                  {paceField}
                </View>
                {startButton}
              </View>
            </View>
          </Section>
        ) : (
          <>
            <Section style={styles.formCard}>
              {timeControlField}
              {modeField}
              {opponentRatingField}
              {colorField}
              {paceField}
            </Section>
            {startButton}
          </>
        )}
      </ScrollView>

      <MaiaTimeControlPickerModal
        ratingsByClass={ratingsByClass}
        value={preferences.timeControl}
        visible={timePickerOpen}
        onClose={() => setTimePickerOpen(false)}
        onSelect={updateTimeControl}
      />
    </View>
  );
}

const useStyles = makeStyles((theme) => ({
  root: {
    flex: 1,
    backgroundColor: theme.colors.surfaceRaised
  },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing.screen,
    paddingVertical: theme.spacing.row,
    maxWidth: 560,
    width: "100%",
    alignSelf: "center"
  },
  topBarCompactLandscape: {
    maxWidth: 740,
    paddingVertical: 6
  },
  backButton: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minWidth: 68,
    minHeight: 36
  },
  topBarSpacer: {
    minWidth: 68
  },
  content: {
    paddingHorizontal: theme.spacing.screen,
    paddingBottom: 24,
    gap: theme.spacing.section,
    maxWidth: 560,
    width: "100%",
    alignSelf: "center"
  },
  contentCompactLandscape: {
    maxWidth: 740,
    paddingBottom: 12,
    gap: 10
  },
  resumeCard: {
    padding: theme.spacing.screen
  },
  resumeRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing.row
  },
  resumeCopy: {
    flex: 1,
    gap: 2
  },
  formCard: {
    padding: theme.spacing.screen,
    gap: theme.spacing.section
  },
  formCardCompactLandscape: {
    padding: 14
  },
  compactColumnsRow: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 16
  },
  compactColumn: {
    flex: 1,
    minWidth: 0,
    gap: 10
  },
  compactColumnRight: {
    justifyContent: "space-between"
  },
  compactColumnFields: {
    gap: 10
  },
  field: {
    gap: theme.spacing.inline
  },
  fieldHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing.inline
  },
  matchPill: {
    minHeight: 26,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: theme.shape.capsule,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceSunken,
    borderWidth: 1,
    borderColor: theme.colors.border.default
  },
  matchPillActive: {
    backgroundColor: theme.colors.accent.s100,
    borderColor: theme.colors.accent.s600
  },
  matchPillText: {
    color: theme.colors.text.secondary,
    fontWeight: "600"
  },
  matchPillTextActive: {
    color: theme.colors.accent.s600,
    fontWeight: "700"
  },
  pressed: {
    opacity: 0.72
  },
  ratingInput: {
    flexBasis: 0,
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    textAlign: "center",
    color: theme.colors.text.primary,
    fontSize: 22,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    paddingVertical: 4,
    paddingHorizontal: 8
  },
  pickerPill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    minHeight: 48,
    paddingHorizontal: theme.spacing.screen,
    borderRadius: theme.shape.control,
    backgroundColor: theme.colors.surfaceSunken,
    borderWidth: 1,
    borderColor: theme.colors.border.default
  },
  controlCompact: {
    minHeight: 42
  },
  pickerPillLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.inline,
    flexShrink: 1
  },
  pickerPillRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6
  },
  opponentStepper: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    overflow: "hidden",
    paddingHorizontal: theme.spacing.screen,
    minHeight: 48,
    borderRadius: theme.shape.control,
    backgroundColor: theme.colors.surfaceSunken,
    borderWidth: 1,
    borderColor: theme.colors.border.default
  },
  stepButton: {
    flexShrink: 0,
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceRaised,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.default
  }
}));
