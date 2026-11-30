import type { WhatsNewVariant } from "../../../../packages/core/src/index.ts";
import type { IconName, IconTone } from "../components/ui/iconNames.ts";
import { getActiveLocale, translate, type SupportedLocale } from "../i18n/index.ts";

// The What's New notes and Welcome Onboarding content for 2.1. All user-facing
// copy lives in the i18n catalog; components render whatever this module returns
// for the active locale, platform, and upgrade cohort.

/** The release these notes describe. The sheet shows once the app runs this version or later. */
export const WHATS_NEW_RELEASE_VERSION = "2.1.0";

/**
 * Major milestone threshold for choosing between incremental 2.1 notes (2.0 -> 2.1)
 * and the single combined 2.0 + 2.1 catch-up notes (1.x -> 2.1).
 */
export const WHATS_NEW_MAJOR_CATCHUP_THRESHOLD = "2.0.0";

/** The first release version that presents the fresh-install Welcome Onboarding sheet. */
export const ONBOARDING_MIN_VERSION = "2.0.0";

export type WhatsNewPlatform = "ios" | "android";
export type WhatsNewPrimaryActionTarget = "games" | "openings";

export type WhatsNewHighlightId =
  | "opening-repertoire"
  | "faster-analysis"
  | "puzzles-sync"
  | "games-review"
  | "personal-opening-puzzles"
  | "maia-speed";

export interface WhatsNewHighlight {
  id: WhatsNewHighlightId;
  icon: IconName;
  tone: IconTone;
  headline: string;
  detail: string;
}

export interface WhatsNewContent {
  releaseVersion: string;
  variant: WhatsNewVariant;
  title: string;
  feedbackNote: string;
  openGamesLabel: string;
  primaryActionTarget: WhatsNewPrimaryActionTarget;
  continueLabel: string;
  highlights: readonly WhatsNewHighlight[];
}

export interface WelcomeOnboardingHighlight {
  id: "import-review" | "offline-tactics" | "maia-play";
  icon: IconName;
  tone: IconTone;
  headline: string;
  detail: string;
}

export interface WelcomeOnboardingContent {
  title: string;
  feedbackNote: string;
  openGamesActionLabel: string;
  startPracticingLabel: string;
  highlights: readonly WelcomeOnboardingHighlight[];
}

export interface WhatsNewContentOptions {
  variant?: WhatsNewVariant;
  hasImportedGames?: boolean;
}

export function whatsNewContentFor(
  platform: WhatsNewPlatform,
  locale: SupportedLocale = getActiveLocale(),
  options: WhatsNewContentOptions = {}
): WhatsNewContent {
  const variant: WhatsNewVariant = options.variant ?? "incremental";
  const openOpenings = variant === "incremental" && options.hasImportedGames === true;

  if (variant === "major_catchup") {
    return {
      releaseVersion: WHATS_NEW_RELEASE_VERSION,
      variant,
      title: translate(locale, "whatsNew.title"),
      feedbackNote: translate(locale, "whatsNew.feedbackNote"),
      openGamesLabel: translate(locale, "whatsNew.openGames"),
      primaryActionTarget: "games",
      continueLabel: translate(locale, "whatsNew.continue"),
      highlights: [
        {
          id: "games-review",
          icon: "tabGames",
          tone: "accent",
          headline: translate(locale, "whatsNew.catchup.gamesReview.headline"),
          detail: translate(locale, "whatsNew.catchup.gamesReview.detail")
        },
        {
          id: "opening-repertoire",
          icon: "focus",
          tone: "positive",
          headline: translate(locale, "whatsNew.openings.headline"),
          detail: translate(locale, "whatsNew.openings.detail")
        },
        {
          id: "personal-opening-puzzles",
          icon: "arrowDuel",
          tone: "warning",
          headline: translate(locale, "whatsNew.catchup.personalPuzzles.headline"),
          detail: translate(locale, "whatsNew.catchup.personalPuzzles.detail")
        },
        {
          id: "maia-speed",
          icon: "play",
          tone: "neutral",
          headline: translate(locale, "whatsNew.catchup.maiaSpeed.headline"),
          detail:
            platform === "ios"
              ? translate(locale, "whatsNew.catchup.maiaSpeed.detailIos")
              : translate(locale, "whatsNew.catchup.maiaSpeed.detailAndroid")
        }
      ]
    };
  }

  return {
    releaseVersion: WHATS_NEW_RELEASE_VERSION,
    variant,
    title: translate(locale, "whatsNew.title"),
    feedbackNote: translate(locale, "whatsNew.feedbackNote"),
    openGamesLabel: openOpenings
      ? translate(locale, "whatsNew.openOpenings")
      : translate(locale, "whatsNew.openGames"),
    primaryActionTarget: openOpenings ? "openings" : "games",
    continueLabel: translate(locale, "whatsNew.continue"),
    highlights: [
      {
        id: "opening-repertoire",
        icon: "focus",
        tone: "accent",
        headline: translate(locale, "whatsNew.openings.headline"),
        detail: translate(locale, "whatsNew.openings.detail")
      },
      {
        id: "faster-analysis",
        icon: "trend",
        tone: "positive",
        headline: translate(locale, "whatsNew.performance.headline"),
        detail: translate(locale, "whatsNew.performance.detail")
      },
      {
        id: "puzzles-sync",
        icon: "arrowDuel",
        tone: "warning",
        headline:
          platform === "ios"
            ? translate(locale, "whatsNew.puzzlesSync.headlineIos")
            : translate(locale, "whatsNew.puzzlesSync.headlineAndroid"),
        detail:
          platform === "ios"
            ? translate(locale, "whatsNew.puzzlesSync.detailIos")
            : translate(locale, "whatsNew.puzzlesSync.detailAndroid")
      }
    ]
  };
}

export function welcomeOnboardingContentFor(
  locale: SupportedLocale = getActiveLocale()
): WelcomeOnboardingContent {
  return {
    title: translate(locale, "onboarding.welcome.title"),
    feedbackNote: translate(locale, "onboarding.welcome.feedbackNote"),
    openGamesActionLabel: translate(locale, "onboarding.welcome.openGamesAction"),
    startPracticingLabel: translate(locale, "onboarding.welcome.startPracticing"),
    highlights: [
      {
        id: "import-review",
        icon: "tabGames",
        tone: "accent",
        headline: translate(locale, "onboarding.welcome.importReviewHeadline"),
        detail: translate(locale, "onboarding.welcome.importReviewDetail")
      },
      {
        id: "offline-tactics",
        icon: "standard",
        tone: "positive",
        headline: translate(locale, "onboarding.welcome.offlineTacticsHeadline"),
        detail: translate(locale, "onboarding.welcome.offlineTacticsDetail")
      },
      {
        id: "maia-play",
        icon: "play",
        tone: "neutral",
        headline: translate(locale, "onboarding.welcome.maiaPlayHeadline"),
        detail: translate(locale, "onboarding.welcome.maiaPlayDetail")
      }
    ]
  };
}

/** Localized Settings row label that reopens the latest notes. */
export function whatsNewSettingsLabel(locale: SupportedLocale = getActiveLocale()): string {
  return translate(locale, "whatsNew.settingsLabel");
}

/** The Settings row that reopens the latest notes (default English constant retained for compatibility). */
export const WHATS_NEW_SETTINGS_LABEL = "What’s New";
