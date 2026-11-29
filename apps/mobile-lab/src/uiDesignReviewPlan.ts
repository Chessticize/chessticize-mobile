import { LAB_DEVICE_VIEWPORTS } from "./labDeviceFrame.ts";

export type ReviewViewportKey = keyof typeof LAB_DEVICE_VIEWPORTS;
export type ReviewThemeKey = "light" | "dark";
export type ReviewTextSizeKey = "default" | "largest";
export type ReviewTier = "standard" | "full" | "audit" | "copy";

export type ReviewCaptureVariant = {
  name: string;
  viewport: ReviewViewportKey;
  theme: ReviewThemeKey;
  textSize: ReviewTextSizeKey;
  locale: string;
};

export type UiReviewCliOptions = {
  tier: ReviewTier;
  only: string[];
  viewports?: ReviewViewportKey[];
  themes?: ReviewThemeKey[];
  locales?: string[];
  includeLargeText: boolean;
  skipBuild: boolean;
  audit: boolean;
  concurrency: number;
  settleMs: number;
  out?: string;
};

// Curated primary screens for `--tier audit` (full-app layout sweep without exploding
// into 120+ micro-state stories). Every ID must stay in `scenarioRegistry.ts`.
export const AUDIT_PRIMARY_STORY_IDS = [
  "practice--home",
  "practice--active-session",
  "practice--arrow-duel-prompt",
  "practice--personal-best-hub",
  "practice--built-in-run-editor",
  "practice--first-sprint-guide",
  "sprint-result-redesign--passed",
  "review--due-queue",
  "review--review-session",
  "history--populated-history",
  "history--tactical-progress",
  "history--attempt-detail",
  "games--populated",
  "games--import-modal",
  "game-review--key-moment-arrow-duel",
  "settings--ios-sync",
  "settings--board-appearance",
  "release-notes--welcome-onboarding-overview"
] as const;

export const AUDIT_DARK_ANCHOR_VIEWPORTS = [
  "phonePortrait",
  "ipad13Landscape"
] as const satisfies readonly ReviewViewportKey[];

export const TIER_VIEWPORTS: Record<ReviewTier, readonly ReviewViewportKey[]> = {
  standard: [
    "phonePortrait",
    "compactPhone",
    "ipad11Landscape",
    "duoInnerLandscape"
  ],
  full: [
    "phonePortrait",
    "compactPhone",
    "phoneLandscape",
    "ipad11Portrait",
    "ipad11Landscape",
    "ipad13Portrait",
    "ipad13Landscape",
    "duoOuter",
    "duoInnerPortrait",
    "duoInnerLandscape",
    "splitViewThird",
    "stageManagerShort",
    "androidPhonePortrait",
    "androidTabletPortrait",
    "androidTabletLandscape"
  ],
  audit: [
    "phonePortrait",
    "compactPhone",
    "phoneLandscape",
    "ipad13Portrait",
    "ipad13Landscape",
    "duoOuter",
    "duoInnerPortrait",
    "duoInnerLandscape",
    "splitViewThird",
    "stageManagerShort",
    "androidPhonePortrait",
    "androidTabletPortrait",
    "androidTabletLandscape"
  ],
  copy: [
    "phonePortrait",
    "compactPhone",
    "ipad11Landscape"
  ]
};

export const DEFAULT_COPY_LOCALES = ["en", "de", "ja", "zh-Hans"] as const;

export function parseUiReviewArgs(argv: string[]): UiReviewCliOptions {
  let tier: ReviewTier = "standard";
  let only: string[] = [];
  let viewports: ReviewViewportKey[] | undefined;
  let themes: ReviewThemeKey[] | undefined;
  let locales: string[] | undefined;
  let includeLargeText = true;
  let skipBuild = false;
  let audit = true;
  let concurrency = 4;
  let settleMs = 150;
  let out: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--tier") {
      const value = requireValue(argv, ++index, "--tier");
      if (value !== "standard" && value !== "full" && value !== "audit" && value !== "copy") {
        throw new Error(`Unknown --tier "${value}". Expected standard, full, audit, or copy.`);
      }
      tier = value;
    } else if (arg === "--only") {
      only = splitCsv(requireValue(argv, ++index, "--only"));
    } else if (arg === "--viewports") {
      const parsed = splitCsv(requireValue(argv, ++index, "--viewports"));
      for (const item of parsed) {
        if (!(item in LAB_DEVICE_VIEWPORTS)) {
          throw new Error(`Unknown viewport "${item}". Valid keys: ${Object.keys(LAB_DEVICE_VIEWPORTS).join(", ")}`);
        }
      }
      viewports = parsed as ReviewViewportKey[];
    } else if (arg === "--themes") {
      const parsed = splitCsv(requireValue(argv, ++index, "--themes"));
      for (const item of parsed) {
        if (item !== "light" && item !== "dark") {
          throw new Error(`Unknown theme "${item}". Expected light or dark.`);
        }
      }
      themes = parsed as ReviewThemeKey[];
    } else if (arg === "--locales") {
      locales = splitCsv(requireValue(argv, ++index, "--locales"));
    } else if (arg === "--no-large-text") {
      includeLargeText = false;
    } else if (arg === "--large-text") {
      includeLargeText = true;
    } else if (arg === "--skip-build") {
      skipBuild = true;
    } else if (arg === "--no-audit") {
      audit = false;
    } else if (arg === "--concurrency") {
      const parsed = Number(requireValue(argv, ++index, "--concurrency"));
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error("--concurrency must be a positive integer.");
      }
      concurrency = parsed;
    } else if (arg === "--settle-ms") {
      const parsed = Number(requireValue(argv, ++index, "--settle-ms"));
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error("--settle-ms must be a non-negative number.");
      }
      settleMs = parsed;
    } else if (arg === "--out") {
      out = requireValue(argv, ++index, "--out");
    } else if (arg === "--help" || arg === "-h") {
      throw new Error(usageText());
    } else {
      throw new Error(`Unknown argument "${arg}".\n\n${usageText()}`);
    }
  }

  return {
    tier,
    only,
    ...(viewports ? { viewports } : {}),
    ...(themes ? { themes } : {}),
    ...(locales ? { locales } : {}),
    includeLargeText,
    skipBuild,
    audit,
    concurrency,
    settleMs,
    ...(out ? { out } : {})
  };
}

export function buildUiReviewVariants(options: UiReviewCliOptions): ReviewCaptureVariant[] {
  const viewports = options.viewports ?? [...TIER_VIEWPORTS[options.tier]];
  const themes: ReviewThemeKey[] = options.themes
    ?? ((options.tier === "copy" || options.tier === "audit") ? ["light"] : ["light", "dark"]);
  const locales = options.locales
    ?? (options.tier === "copy" ? [...DEFAULT_COPY_LOCALES] : ["en"]);

  const variants: ReviewCaptureVariant[] = [];
  const seen = new Set<string>();
  const addVariant = (
    viewport: ReviewViewportKey,
    theme: ReviewThemeKey,
    textSize: ReviewTextSizeKey,
    locale: string
  ) => {
    const parts: string[] = [viewport];
    if (theme === "dark") parts.push("dark");
    if (textSize === "largest") parts.push("ax5");
    if (locale !== "en") parts.push(`loc-${locale}`);
    const name = parts.join("--");
    if (seen.has(name)) return;
    seen.add(name);
    variants.push({ name, viewport, theme, textSize, locale });
  };

  for (const locale of locales) {
    for (const viewport of viewports) {
      for (const theme of themes) {
        addVariant(viewport, theme, "default", locale);
      }
    }
  }

  // Full-app audit keeps all 13 device poses fast in light mode while still
  // running WCAG AA + grouped-surface dark audits on phone & wide tablet anchors.
  if (options.tier === "audit" && !options.themes) {
    const primaryLocale = locales[0] ?? "en";
    for (const viewport of AUDIT_DARK_ANCHOR_VIEWPORTS) {
      if (viewports.includes(viewport)) {
        addVariant(viewport, "dark", "default", primaryLocale);
      }
    }
  }

  if (options.includeLargeText) {
    const axViewports: ReviewViewportKey[] = options.tier === "full"
      ? ["phonePortrait", "compactPhone"]
      : ["phonePortrait"];
    const primaryLocale = locales[0] ?? "en";
    for (const viewport of axViewports) {
      if (viewports.includes(viewport)) {
        addVariant(viewport, "light", "largest", primaryLocale);
      }
    }
  }

  return variants;
}

export function selectReviewStoryIds(
  registryIds: readonly string[],
  indexedIds: ReadonlySet<string>,
  onlySubstrings: readonly string[],
  tier: ReviewTier = "standard"
): string[] {
  const filters = onlySubstrings.map((entry) => entry.toLowerCase());
  if (filters.length === 0 && tier === "audit") {
    const registrySet = new Set(registryIds);
    return AUDIT_PRIMARY_STORY_IDS.filter(
      (storyId) => registrySet.has(storyId) && indexedIds.has(storyId)
    );
  }
  return registryIds.filter((storyId) => (
    indexedIds.has(storyId)
    && (filters.length === 0 || filters.some((needle) => storyId.toLowerCase().includes(needle)))
  ));
}

export function usageText(): string {
  return [
    "Usage: pnpm mobile:ui:review [options]",
    "",
    "Options:",
    "  --only <csv>          Story ID substring filter(s), e.g. practice--home,review--panel",
    "  --tier <name>         standard (default) | full | audit | copy",
    "  --viewports <csv>     Override viewport keys from labDeviceFrame.ts",
    "  --themes <csv>        Override themes: light,dark",
    "  --locales <csv>       Locales to capture (copy tier defaults to en,de,ja,zh-Hans)",
    "  --no-large-text       Skip simulated AX5 (textSize:largest) capture",
    "  --skip-build          Reuse existing apps/mobile-lab/storybook-static",
    "  --no-audit            Skip WCAG AA contrast and dark-surface audit",
    "  --concurrency <n>     Parallel Playwright contexts (default: 4)",
    "  --out <dir>           Output directory (default: scratch/ui-review/<timestamp>)"
  ].join("\n");
}

function requireValue(argv: string[], index: number, flag: string): string {
  const value = argv[index];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${flag}.`);
  }
  return value;
}

function splitCsv(raw: string): string[] {
  return raw.split(",").map((part) => part.trim()).filter(Boolean);
}
