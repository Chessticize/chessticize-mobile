import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LOCALE,
  LANGUAGE_NATIVE_LABELS,
  SUPPORTED_LOCALES,
  buildAccessibleMoveOptions,
  computeNextReminder,
  extractRegionSubtag,
  formatLocalizedDate,
  formatLocalizedNumber,
  isSupportedLocale,
  matchSupportedLocale,
  normalizeLanguagePreference,
  resolveFormattingLocale,
  resolvePreferredLocale,
  selectPluralCategory,
  SERVER_CURATED_THEME_GROUPS
} from "../src/index.ts";

test("matchSupportedLocale resolves regional variants and falls back cleanly", () => {
  assert.equal(matchSupportedLocale("en"), "en");
  assert.equal(matchSupportedLocale("en-US"), "en");
  assert.equal(matchSupportedLocale("en_GB"), "en");
  assert.equal(matchSupportedLocale("zh-Hans"), "zh-Hans");
  assert.equal(matchSupportedLocale("zh-Hans-CN"), "zh-Hans");
  assert.equal(matchSupportedLocale("zh-Hans-HK"), "zh-Hans");
  assert.equal(matchSupportedLocale("zh_CN"), "zh-Hans");
  assert.equal(matchSupportedLocale("zh-SG"), "zh-Hans");
  assert.equal(matchSupportedLocale("zh"), "zh-Hans");
  assert.equal(matchSupportedLocale("zh-Hant"), "zh-Hant");
  assert.equal(matchSupportedLocale("zh-Hant-TW"), "zh-Hant");
  assert.equal(matchSupportedLocale("zh-Hant-CN"), "zh-Hant");
  assert.equal(matchSupportedLocale("zh-TW"), "zh-Hant");
  assert.equal(matchSupportedLocale("zh-HK"), "zh-Hant");
  assert.equal(matchSupportedLocale("zh-MO"), "zh-Hant");
  assert.equal(matchSupportedLocale("ja"), "ja");
  assert.equal(matchSupportedLocale("ja-JP"), "ja");
  assert.equal(matchSupportedLocale("ko"), "ko");
  assert.equal(matchSupportedLocale("ko-KR"), "ko");
  assert.equal(matchSupportedLocale("es"), "es");
  assert.equal(matchSupportedLocale("es-419"), "es");
  assert.equal(matchSupportedLocale("es-MX"), "es");
  assert.equal(matchSupportedLocale("de"), "de");
  assert.equal(matchSupportedLocale("de-AT"), "de");
  assert.equal(matchSupportedLocale("de-CH"), "de");
  assert.equal(matchSupportedLocale("fr"), "fr");
  assert.equal(matchSupportedLocale("fr-CA"), "fr");
  assert.equal(matchSupportedLocale("pt-BR"), "pt-BR");
  assert.equal(matchSupportedLocale("pt"), "pt-BR");
  assert.equal(matchSupportedLocale("pt-PT"), "pt-BR");
  assert.equal(matchSupportedLocale("id"), "id");
  assert.equal(matchSupportedLocale("id-ID"), "id");
  assert.equal(matchSupportedLocale("in"), "id");
  assert.equal(matchSupportedLocale("in_ID"), "id");
  assert.equal(matchSupportedLocale("ru"), "ru");
  assert.equal(matchSupportedLocale("ru-RU"), "ru");
  assert.equal(matchSupportedLocale("ru-KZ"), "ru");
  assert.equal(matchSupportedLocale("uk"), "uk");
  assert.equal(matchSupportedLocale("uk-UA"), "uk");
  assert.equal(matchSupportedLocale("it-IT"), undefined);
  assert.equal(matchSupportedLocale(""), undefined);
  assert.equal(matchSupportedLocale(undefined), undefined);
});

test("resolvePreferredLocale respects explicit override over OS language list", () => {
  assert.equal(resolvePreferredLocale(["de-DE", "en-US"], "system"), "de");
  assert.equal(resolvePreferredLocale(["ja-JP", "fr-FR", "en-US"], "system"), "ja");
  assert.equal(resolvePreferredLocale(["zh-Hant-TW", "es-ES"], "system"), "zh-Hant");
  assert.equal(resolvePreferredLocale(["ko-KR", "en-US"], "system"), "ko");
  assert.equal(resolvePreferredLocale(["id-ID", "en-US"], "system"), "id");
  assert.equal(resolvePreferredLocale(["in-ID", "en-US"], "system"), "id");
  assert.equal(resolvePreferredLocale(["ru-RU", "en-US"], "system"), "ru");
  assert.equal(resolvePreferredLocale(["uk-UA", "ru-RU"], "system"), "uk");
  assert.equal(resolvePreferredLocale(["it-IT", "nl-NL"], "system"), DEFAULT_LOCALE);
  assert.equal(resolvePreferredLocale([], "system"), DEFAULT_LOCALE);
  assert.equal(resolvePreferredLocale(undefined, "system"), DEFAULT_LOCALE);
  assert.equal(resolvePreferredLocale(["de-DE"], "pt-BR"), "pt-BR");
  assert.equal(resolvePreferredLocale(["zh-Hans-CN"], "en"), "en");
});

test("supported locales and native labels are complete", () => {
  assert.equal(SUPPORTED_LOCALES.length, 12);
  for (const locale of SUPPORTED_LOCALES) {
    assert.equal(isSupportedLocale(locale), true);
    assert.ok(LANGUAGE_NATIVE_LABELS[locale].length > 0);
  }
  assert.equal(isSupportedLocale("it"), false);
  assert.equal(normalizeLanguagePreference("system"), "system");
  assert.equal(normalizeLanguagePreference("de"), "de");
  assert.equal(normalizeLanguagePreference("ja-JP"), "ja");
  assert.equal(normalizeLanguagePreference("zh-TW"), "zh-Hant");
  assert.equal(normalizeLanguagePreference("ko_KR"), "ko");
  assert.equal(normalizeLanguagePreference("es-MX"), "es");
  assert.equal(normalizeLanguagePreference("id-ID"), "id");
  assert.equal(normalizeLanguagePreference("in-ID"), "id");
  assert.equal(normalizeLanguagePreference("ru-RU"), "ru");
  assert.equal(normalizeLanguagePreference("uk-UA"), "uk");
  assert.equal(normalizeLanguagePreference("it"), "system");
  assert.equal(normalizeLanguagePreference(null), "system");
});

test("extractRegionSubtag and resolveFormattingLocale preserve device region independently of app language", () => {
  assert.equal(extractRegionSubtag("en-GB"), "GB");
  assert.equal(extractRegionSubtag("zh-Hant-TW"), "TW");
  assert.equal(extractRegionSubtag("es_419"), "419");
  assert.equal(extractRegionSubtag("en-u-ca-gregory"), undefined);
  assert.equal(extractRegionSubtag("en"), undefined);

  assert.equal(resolveFormattingLocale("en", ["en"]), "en-US");
  assert.equal(resolveFormattingLocale("de", ["en"]), "de");
  assert.equal(resolveFormattingLocale("de", ["en-GB"]), "de-GB");
  assert.equal(resolveFormattingLocale("ja", ["en-US"]), "ja-US");
  assert.equal(resolveFormattingLocale("pt-BR", ["en-GB"]), "pt-GB");
  assert.equal(resolveFormattingLocale("zh-Hant", ["zh-Hant-HK"]), "zh-Hant-HK");
});

test("selectPluralCategory follows locale plural rules", () => {
  assert.equal(selectPluralCategory(1, "en"), "one");
  assert.equal(selectPluralCategory(0, "en"), "other");
  assert.equal(selectPluralCategory(2, "en"), "other");
  assert.equal(selectPluralCategory(0, "fr"), "one");
  assert.equal(selectPluralCategory(1, "fr"), "one");
  assert.equal(selectPluralCategory(2, "fr"), "other");
  assert.equal(selectPluralCategory(1, "zh-Hans"), "other");
  assert.equal(selectPluralCategory(5, "zh-Hans"), "other");
  assert.equal(selectPluralCategory(1, "zh-Hant"), "other");
  assert.equal(selectPluralCategory(1, "ja"), "other");
  assert.equal(selectPluralCategory(1, "ko"), "other");
  assert.equal(selectPluralCategory(1, "de"), "one");
  assert.equal(selectPluralCategory(2, "de"), "other");
  assert.equal(selectPluralCategory(1, "id"), "other");
  assert.equal(selectPluralCategory(5, "id"), "other");
  for (const slavic of ["ru", "uk"] as const) {
    assert.equal(selectPluralCategory(1, slavic), "one");
    assert.equal(selectPluralCategory(2, slavic), "few");
    assert.equal(selectPluralCategory(4, slavic), "few");
    assert.equal(selectPluralCategory(5, slavic), "many");
    assert.equal(selectPluralCategory(11, slavic), "many");
    assert.equal(selectPluralCategory(12, slavic), "many");
    assert.equal(selectPluralCategory(21, slavic), "one");
    assert.equal(selectPluralCategory(22, slavic), "few");
    assert.equal(selectPluralCategory(25, slavic), "many");
    assert.equal(selectPluralCategory(0, slavic), "many");
  }
});

test("localized number and date formatters produce non-empty locale-aware strings", () => {
  assert.ok(formatLocalizedNumber(1234, "en").includes("1"));
  assert.ok(formatLocalizedNumber(1234, "de").includes("1"));
  const date = new Date("2026-07-18T18:00:00.000Z");
  assert.ok(formatLocalizedDate(date, "en", { month: "short", day: "numeric" }).length > 0);
  assert.ok(formatLocalizedDate(date, "zh-Hans", { month: "short", day: "numeric" }).length > 0);
});

test("core decoupling hooks allow localized reminder body, accessible moves, and theme group ids", () => {
  const decision = computeNextReminder(
    [{ dueDay: "2026-07-18" }, { dueDay: "2026-07-18" }],
    [],
    { kind: "fixed", hour: 19, minute: 0 },
    "2026-07-18T12:00:00.000Z",
    { formatBody: (dueCount) => `Bereit: ${dueCount}` }
  );
  assert.equal(decision?.body, "Bereit: 2");

  const moves = buildAccessibleMoveOptions("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", {
    formatLabel: ({ san, from, to, promotion }) => `${san} (${from}->${to}${promotion ? `=${promotion}` : ""})`
  });
  assert.ok(moves.some((move) => move.san === "a8=Q+" && move.label === "a8=Q+ (a7->a8=q)"));

  assert.deepEqual(
    SERVER_CURATED_THEME_GROUPS.map((group) => group.id),
    ["checkmates", "piece_tactics", "forcing_motifs", "pawns_and_endings"]
  );
});
