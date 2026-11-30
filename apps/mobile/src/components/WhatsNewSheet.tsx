import React, { useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { makeStyles } from "../theme/makeStyles.ts";
import type { WhatsNewContent } from "../whatsNew/whatsNewContent.ts";
import { usePracticeViewport } from "./PracticeViewport.tsx";
import { SafeAreaModalBackdrop } from "./SafeAreaModalBackdrop.tsx";
import { AppModal } from "./AppModal.tsx";
import { AppText, Button, IconTile } from "./ui/index.tsx";

// The one-time What's New sheet (#651, updated for 2.1). A large title,
// highlights with tinted icon tiles, and footer actions (optional primary
// Games / Openings CTA + Continue button). Compact windows anchor it to the
// bottom like a system sheet; regular and landscape windows center it with a
// readable maximum width. At standard and moderate text sizes the highlights
// scroll while footer actions stay pinned; at accessibility text sizes (AX3+)
// the footer scrolls with the sheet so highlights are never squeezed into a slit.

const REGULAR_WIDTH = 600;
// A phone in landscape: tighten the spacing so the highlights and footer fit comfortably.
const SHORT_HEIGHT = 500;
const SHEET_MAX_WIDTH = 540;
const WINDOW_MARGIN = 8;
const CENTERED_MARGIN = 24;
// The title scales with large text, but only so far: at the largest accessibility
// sizes a single word such as "Chessticize" would otherwise break across lines.
const TITLE_MAX_FONT_MULTIPLIER = 1.35;
const ACCESSIBILITY_SCROLL_FOOTER_FONT_SCALE = 1.8;
const HEADLINE_LINE_HEIGHT = 21;
const TILE_SIZE = 30;
const SHORT_MARGIN = 12;

export function WhatsNewSheet({
  content,
  onContinue,
  onOpenGames,
  showOpenGamesAction = Boolean(onOpenGames),
  visible
}: {
  content: WhatsNewContent;
  onContinue: () => void;
  onOpenGames?: () => void;
  showOpenGamesAction?: boolean;
  visible: boolean;
}): React.JSX.Element | null {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const { fontScale, height, width } = usePracticeViewport();
  const scrollRef = useRef<ScrollView | null>(null);
  const scrollViewHeight = useRef(0);
  const scrollContentHeight = useRef(0);
  const [isScrollable, setIsScrollable] = useState(false);

  if (!visible) {
    return null;
  }

  const resolvedFontScale = fontScale ?? 1;
  const centered = width >= REGULAR_WIDTH;
  const short = height < SHORT_HEIGHT;
  const accessibilityScale = resolvedFontScale >= ACCESSIBILITY_SCROLL_FOOTER_FONT_SCALE;
  const dense = !short && !accessibilityScale && content.highlights.length >= 4;
  const margin = short ? SHORT_MARGIN : centered ? CENTERED_MARGIN : WINDOW_MARGIN;
  const maxHeight = Math.max(240, height - insets.top - insets.bottom - margin * 2);
  // Under large text the first headline line grows taller than the 30-pt tile; keep the tile on that line.
  const tileOffset = Math.max(0, Math.round((HEADLINE_LINE_HEIGHT * resolvedFontScale - TILE_SIZE) / 2));
  const showPrimaryGamesAction = Boolean(onOpenGames) && showOpenGamesAction;

  const updateScrollability = () => {
    const nextScrollable =
      scrollViewHeight.current > 0 &&
      scrollContentHeight.current > scrollViewHeight.current + 1;
    setIsScrollable((previous) => (previous === nextScrollable ? previous : nextScrollable));
  };

  const footerActions = (
    <View
      style={[
        styles.footer,
        accessibilityScale ? styles.footerInline : null,
        short && !accessibilityScale ? styles.footerShort : null,
        !accessibilityScale && isScrollable ? styles.footerSeparated : null
      ]}
    >
      {showPrimaryGamesAction && onOpenGames ? (
        <Button
          label={content.openGamesLabel}
          stretch
          testID="whats-new-open-games"
          onPress={onOpenGames}
        />
      ) : null}
      <Button
        label={content.continueLabel}
        stretch
        testID="whats-new-continue"
        variant={showPrimaryGamesAction ? "plain" : "primary"}
        onPress={onContinue}
      />
    </View>
  );

  return (
    <AppModal
      animationType="fade"
      transparent
      visible
      onRequestClose={onContinue}
    >
      <SafeAreaModalBackdrop
        style={[
          styles.backdrop,
          { justifyContent: centered ? "center" : "flex-end", padding: margin }
        ]}
      >
        <View
          accessibilityViewIsModal
          style={[styles.sheet, { maxHeight, maxWidth: SHEET_MAX_WIDTH }]}
          testID="whats-new-sheet"
        >
          <ScrollView
            ref={scrollRef}
            // Hint that more highlights wait below when large text pushes them off screen.
            onContentSizeChange={(_, contentHeight) => {
              scrollContentHeight.current = contentHeight;
              updateScrollability();
              if (contentHeight > scrollViewHeight.current + 1 && scrollViewHeight.current > 0) {
                scrollRef.current?.flashScrollIndicators?.();
              }
            }}
            onLayout={(event) => {
              scrollViewHeight.current = event.nativeEvent.layout.height;
              updateScrollability();
            }}
            contentContainerStyle={[
              styles.scrollContent,
              dense ? styles.scrollContentDense : null,
              accessibilityScale ? styles.scrollContentAccessible : null,
              short ? styles.scrollContentShort : null
            ]}
            style={styles.scroll}
            testID="whats-new-scroll"
          >
            <AppText
              accessibilityRole="header"
              maxFontSizeMultiplier={TITLE_MAX_FONT_MULTIPLIER}
              style={styles.title}
              testID="whats-new-title"
              variant="largeTitle"
            >
              {content.title}
            </AppText>
            <View
              style={[
                styles.highlights,
                dense ? styles.highlightsDense : null,
                short ? styles.highlightsShort : null
              ]}
            >
              {content.highlights.map((highlight) => (
                <View
                  accessible
                  accessibilityLabel={`${highlight.headline}. ${highlight.detail}`}
                  key={highlight.id}
                  style={styles.highlight}
                  testID={`whats-new-highlight-${highlight.id}`}
                >
                  <View style={tileOffset > 0 ? { marginTop: tileOffset } : null}>
                    <IconTile name={highlight.icon} tone={highlight.tone} />
                  </View>
                  <View style={styles.highlightCopy}>
                    <AppText variant="headline">{highlight.headline}</AppText>
                    <AppText tone="secondary" variant="subheadline">{highlight.detail}</AppText>
                  </View>
                </View>
              ))}
            </View>
            <AppText
              style={styles.feedbackNote}
              testID="whats-new-feedback-note"
              tone="secondary"
              variant="footnote"
            >
              {content.feedbackNote}
            </AppText>
            {accessibilityScale ? footerActions : null}
          </ScrollView>
          {accessibilityScale ? null : footerActions}
        </View>
      </SafeAreaModalBackdrop>
    </AppModal>
  );
}

const useStyles = makeStyles((theme) => ({
  backdrop: {
    alignItems: "center",
    backgroundColor: theme.colors.scrimSoft,
    flex: 1
  },
  sheet: {
    backgroundColor: theme.colors.surfaceFloating,
    borderRadius: theme.shape.sheet,
    overflow: "hidden",
    width: "100%"
  },
  scroll: {
    flexGrow: 0,
    flexShrink: 1
  },
  scrollContent: {
    gap: 18,
    paddingBottom: 12,
    paddingHorizontal: 28,
    paddingTop: 26
  },
  scrollContentDense: {
    gap: 13,
    paddingBottom: 16,
    paddingTop: 20
  },
  scrollContentAccessible: {
    paddingBottom: 18,
    paddingHorizontal: 20,
    paddingTop: 20
  },
  scrollContentShort: {
    gap: 12,
    paddingTop: 16
  },
  title: {
    textAlign: "center"
  },
  highlights: {
    gap: 14
  },
  highlightsDense: {
    gap: 11
  },
  highlightsShort: {
    gap: 10
  },
  highlight: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 14
  },
  highlightCopy: {
    flex: 1,
    flexShrink: 1,
    gap: 2,
    minWidth: 0
  },
  feedbackNote: {
    textAlign: "center"
  },
  footer: {
    gap: 8,
    paddingBottom: 18,
    paddingHorizontal: 28,
    paddingTop: 12
  },
  footerInline: {
    paddingBottom: 0,
    paddingHorizontal: 0,
    paddingTop: 6
  },
  footerSeparated: {
    borderTopColor: theme.colors.border.default,
    borderTopWidth: StyleSheet.hairlineWidth
  },
  footerShort: {
    gap: 4,
    paddingBottom: 14,
    paddingTop: 10
  }
}));
