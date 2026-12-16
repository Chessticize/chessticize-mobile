import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readJson = (rel) => JSON.parse(readFileSync(path.join(REPO_ROOT, rel), "utf8"));
const readText = (rel) => readFileSync(path.join(REPO_ROOT, rel), "utf8");
const charCount = (value) => Array.from(value).length;
const utf8Bytes = (value) => Buffer.byteLength(value, "utf8");

const EXPECTED_APP_LOCALES = [
  "en",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ko",
  "es",
  "de",
  "fr",
  "pt-BR",
  "id",
  "ru",
  "uk"
];

const EXPECTED_APP_STORE_LOCALES = [
  "en-US",
  "en-GB",
  "en-AU",
  "en-CA",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ko",
  "es-ES",
  "es-MX",
  "de-DE",
  "fr-FR",
  "fr-CA",
  "pt-BR",
  "id",
  "ru",
  "uk"
];

const CROSS_LOCALIZED_APP_STORE_PAIRS = [
  ["en-GB", "en-AU"],
  ["en-US", "es-MX"],
  ["en-CA", "fr-CA"]
];

const parseKeywordTokens = (keywords) =>
  keywords
    .split(",")
    .map((token) => token.trim().toLowerCase())
    .filter(Boolean);

test("App Store localized metadata covers all 17 ASC locales within Apple character limits", () => {
  const data = readJson("config/app-store-metadata-localizations-v1.json");
  const entries = Object.entries(data.locales);
  assert.deepEqual(
    entries.map(([storeLocale]) => storeLocale).sort(),
    [...EXPECTED_APP_STORE_LOCALES].sort()
  );

  const uniqueAppLocales = [...new Set(entries.map(([, entry]) => entry.appLocale))].sort();
  assert.deepEqual(uniqueAppLocales, [...EXPECTED_APP_LOCALES].sort());

  for (const [storeLocale, entry] of entries) {
    assert.ok(EXPECTED_APP_LOCALES.includes(entry.appLocale), `${storeLocale} references unknown appLocale ${entry.appLocale}`);
    assert.ok(charCount(entry.appName) > 0 && charCount(entry.appName) <= data.limits.appNameCharacters, `${storeLocale} appName exceeds ${data.limits.appNameCharacters} chars (${charCount(entry.appName)})`);
    assert.ok(charCount(entry.subtitle) > 0 && charCount(entry.subtitle) <= data.limits.subtitleCharacters, `${storeLocale} subtitle exceeds ${data.limits.subtitleCharacters} chars (${charCount(entry.subtitle)})`);
    assert.ok(charCount(entry.promotionalText) > 0 && charCount(entry.promotionalText) <= data.limits.promotionalTextCharacters, `${storeLocale} promotionalText exceeds ${data.limits.promotionalTextCharacters} chars (${charCount(entry.promotionalText)})`);
    assert.ok(charCount(entry.keywords) > 0 && charCount(entry.keywords) <= data.limits.keywordsCharacters, `${storeLocale} keywords exceed ${data.limits.keywordsCharacters} chars (${charCount(entry.keywords)})`);
    assert.ok(charCount(entry.description) > 0 && charCount(entry.description) <= data.limits.descriptionCharacters, `${storeLocale} description exceeds ${data.limits.descriptionCharacters} chars`);
    assert.ok(charCount(entry.currentVersionWhatsNew) > 0 && charCount(entry.currentVersionWhatsNew) <= data.limits.chessticizeWhatsNewCharacters, `${storeLocale} whatsNew exceeds ${data.limits.chessticizeWhatsNewCharacters} chars (${charCount(entry.currentVersionWhatsNew)})`);
    assert.ok(!/https?:\/\//u.test(entry.currentVersionWhatsNew), `${storeLocale} whatsNew must not contain raw URLs`);
  }

  for (const [localeA, localeB] of CROSS_LOCALIZED_APP_STORE_PAIRS) {
    const tokensA = new Set(parseKeywordTokens(data.locales[localeA].keywords));
    const duplicates = parseKeywordTokens(data.locales[localeB].keywords).filter((token) =>
      tokensA.has(token)
    );
    assert.deepEqual(
      duplicates,
      [],
      `Cross-localized ASC pair ${localeA} <-> ${localeB} must not duplicate keywords: ${duplicates.join(", ")}`
    );
  }
});

const EXPECTED_GOOGLE_PLAY_LOCALES = [
  "en-US",
  "en-GB",
  "en-AU",
  "en-CA",
  "zh-CN",
  "zh-TW",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "es-419",
  "de-DE",
  "fr-FR",
  "fr-CA",
  "pt-BR",
  "id",
  "ru-RU",
  "uk"
];

const PLAY_THIRD_PARTY_TRADEMARKS = ["chess.com", "lichess"];

test("Google Play localized metadata covers all 17 locales within limits and respects Android prohibited claims", () => {
  const data = readJson("config/google-play-metadata-localizations-v1.json");
  const canonicalEnUs = readJson("config/google-play-metadata-en-us-v1.json");
  const entries = Object.entries(data.locales);
  assert.deepEqual(
    entries.map(([storeLocale]) => storeLocale).sort(),
    [...EXPECTED_GOOGLE_PLAY_LOCALES].sort()
  );

  const uniqueAppLocales = [...new Set(entries.map(([, entry]) => entry.appLocale))].sort();
  assert.deepEqual(uniqueAppLocales, [...EXPECTED_APP_LOCALES].sort());

  const localizedEnUs = data.locales["en-US"];
  assert.equal(localizedEnUs.appName, canonicalEnUs.appName);
  assert.equal(localizedEnUs.shortDescription, canonicalEnUs.shortDescription);
  assert.equal(localizedEnUs.fullDescription, canonicalEnUs.fullDescription);
  assert.equal(localizedEnUs.appIconAltText, canonicalEnUs.previewAssets.appIcon.altText);
  assert.equal(localizedEnUs.featureGraphicAltText, canonicalEnUs.previewAssets.featureGraphic.altText);

  for (const [storeLocale, entry] of entries) {
    assert.ok(charCount(entry.appName) > 0 && charCount(entry.appName) <= data.limits.appNameCharacters, `${storeLocale} appName exceeds limit (${charCount(entry.appName)})`);
    assert.ok(charCount(entry.shortDescription) > 0 && charCount(entry.shortDescription) <= data.limits.shortDescriptionCharacters, `${storeLocale} shortDescription exceeds limit (${charCount(entry.shortDescription)})`);
    assert.ok(charCount(entry.fullDescription) > 0 && charCount(entry.fullDescription) <= data.limits.fullDescriptionCharacters, `${storeLocale} fullDescription exceeds limit`);
    assert.ok(charCount(entry.appIconAltText) > 0 && charCount(entry.appIconAltText) <= data.limits.graphicAltTextCharacters, `${storeLocale} appIconAltText exceeds limit (${charCount(entry.appIconAltText)})`);
    assert.ok(charCount(entry.featureGraphicAltText) > 0 && charCount(entry.featureGraphicAltText) <= data.limits.graphicAltTextCharacters, `${storeLocale} featureGraphicAltText exceeds limit (${charCount(entry.featureGraphicAltText)})`);
    assert.ok(charCount(entry.currentVersionWhatsNew) > 0 && charCount(entry.currentVersionWhatsNew) <= data.limits.chessticizeWhatsNewCharacters, `${storeLocale} whatsNew exceeds ${data.limits.chessticizeWhatsNewCharacters} chars (${charCount(entry.currentVersionWhatsNew)})`);
    assert.ok(!/https?:\/\//u.test(entry.currentVersionWhatsNew), `${storeLocale} whatsNew must not contain raw URLs`);
    assert.ok(!("keywords" in entry), `${storeLocale} must not include Apple keywords field`);
    assert.ok(!/https?:\/\//u.test(entry.fullDescription), `${storeLocale} fullDescription must not include URLs`);

    const listingCopy = `${entry.appName}\n${entry.shortDescription}\n${entry.fullDescription}`.toLowerCase();
    for (const trademark of PLAY_THIRD_PARTY_TRADEMARKS) {
      assert.ok(
        !listingCopy.includes(trademark),
        `${storeLocale} Google Play listing copy must not mention third-party trademark "${trademark}"`
      );
    }

    const combined = `${listingCopy}\n${entry.currentVersionWhatsNew.toLowerCase()}`;
    for (const prohibited of data.prohibitedClaims) {
      assert.ok(
        !combined.includes(prohibited.toLowerCase()),
        `${storeLocale} Google Play copy must not mention prohibited claim "${prohibited}"`
      );
    }
  }
});

test("localized marketing screenshot copy covers all 12 locales and aligns with campaign frame contracts", () => {
  const localized = readJson("config/marketing-screenshots-localizations-v1.json");
  const story = readJson("config/app-store-marketing-story-v1.json");
  const play16 = readJson("config/google-play-metadata-en-us-mobile-1.6-v2.json");
  const play20 = readJson("config/google-play-metadata-en-us-mobile-2.0-v1.json");

  const mobile16 = localized.campaigns["mobile-1.6"];
  assert.deepEqual(
    mobile16.frameOrder,
    story.releaseCampaign.frames.map((frame) => frame.id)
  );
  assert.deepEqual(
    mobile16.frameOrder,
    play16.previewAssets.screenshots.frames.map((frame) => frame.id)
  );

  const mobile20 = localized.campaigns["mobile-2.0"];
  assert.ok(mobile20, "missing mobile-2.0 localized screenshot campaign");
  assert.deepEqual(
    mobile20.frameOrder,
    story.campaigns["mobile-2.0-en-us"].frames.map((frame) => frame.id)
  );
  assert.deepEqual(
    mobile20.frameOrder,
    play20.previewAssets.screenshots.frames.map((frame) => frame.id)
  );

  for (const locale of EXPECTED_APP_LOCALES) {
    for (const [campaignName, campaignObj] of [
      ["mobile-1.6", mobile16],
      ["mobile-2.0", mobile20],
    ]) {
      const locCamp = campaignObj.locales[locale];
      assert.ok(locCamp, `${campaignName} missing locale ${locale}`);
      for (const frameId of campaignObj.frameOrder) {
        const frame = locCamp.frames[frameId];
        assert.ok(frame, `${campaignName}[${locale}] missing frame ${frameId}`);
        assert.ok(
          charCount(frame.headline) > 0 && charCount(frame.headline) <= localized.limits.headlineCharacters,
          `${campaignName}[${locale}].${frameId} headline too long (${charCount(frame.headline)})`
        );
        assert.ok(
          charCount(frame.altText) > 0 && charCount(frame.altText) <= localized.limits.altTextCharacters,
          `${campaignName}[${locale}].${frameId} altText too long (${charCount(frame.altText)})`
        );
      }
    }

    const locV1 = localized.campaigns["v1-core"].locales[locale];
    assert.ok(locV1, `v1-core missing locale ${locale}`);
    for (const frameId of localized.campaigns["v1-core"].frameOrder) {
      const frame = locV1.frames[frameId];
      assert.ok(frame, `v1-core[${locale}] missing frame ${frameId}`);
      assert.ok(
        charCount(frame.headline) > 0 && charCount(frame.headline) <= localized.limits.headlineCharacters,
        `v1-core[${locale}].${frameId} headline too long (${charCount(frame.headline)})`
      );
      assert.ok(
        charCount(frame.supporting) > 0 && charCount(frame.supporting) <= localized.limits.supportingCharacters,
        `v1-core[${locale}].${frameId} supporting too long (${charCount(frame.supporting)})`
      );
    }
  }
});

test("localized static website ships all 12 locales with zero JavaScript and valid hreflang/switcher links", () => {
  const siteConfig = readJson("config/site-localizations-v1.json");
  assert.deepEqual(Object.keys(siteConfig.locales).sort(), [...EXPECTED_APP_LOCALES].sort());

  const nonEnglish = EXPECTED_APP_LOCALES.filter((loc) => loc !== "en");
  for (const locale of nonEnglish) {
    const pages = [
      `site/${locale}/index.html`,
      `site/${locale}/support/index.html`,
      `site/${locale}/accessibility/index.html`,
      `site/${locale}/android/index.template.html`
    ];
    for (const pagePath of pages) {
      assert.equal(existsSync(path.join(REPO_ROOT, pagePath)), true, `Missing localized page ${pagePath}`);
      const html = readText(pagePath);
      assert.ok(html.includes(`<html lang="${locale}">`), `${pagePath} missing lang="${locale}"`);
      assert.ok(!/<script\b/i.test(html), `${pagePath} must not contain any <script> tags`);
      assert.ok(!/google-analytics|googletagmanager|segment\.com|mixpanel|plausible|fathom/i.test(html));
      assert.ok(html.includes('class="locale-menu"'), `${pagePath} missing header locale menu`);
      assert.ok(html.includes('class="section-shell locale-switcher"'), `${pagePath} missing locale switcher`);
      assert.ok(html.includes('hreflang="x-default"'), `${pagePath} missing x-default hreflang`);
      for (const loc of EXPECTED_APP_LOCALES) {
        assert.ok(html.includes(`hreflang="${loc}"`), `${pagePath} missing hreflang="${loc}"`);
      }
      if (pagePath === `site/${locale}/index.html`) {
        const hasLocalizedDir = existsSync(
          path.join(REPO_ROOT, `site/assets/screenshots/${locale}/phone-practice-home.webp`)
        );
        const expectedPrefix = hasLocalizedDir
          ? `../assets/screenshots/${locale}`
          : "../assets/screenshots";
        for (const frame of [
          "phone-practice-home.webp",
          "phone-dark-arrow-duel.webp",
          "phone-review.webp",
          "phone-games-hub.webp",
          "phone-game-review.webp",
          "phone-maia-play.webp",
          "ipad-practice-home.webp"
        ]) {
          assert.ok(
            html.includes(`${expectedPrefix}/${frame}`),
            `${pagePath} missing screenshot ${expectedPrefix}/${frame}`
          );
          const assetRelPath = hasLocalizedDir
            ? `site/assets/screenshots/${locale}/${frame}`
            : `site/assets/screenshots/${frame}`;
          assert.equal(
            existsSync(path.join(REPO_ROOT, assetRelPath)),
            true,
            `Missing screenshot asset ${assetRelPath}`
          );
        }
      }
      if (pagePath.endsWith("android/index.template.html")) {
        assert.ok(html.includes("{{ANDROID_APK_URL}}"), `${pagePath} missing {{ANDROID_APK_URL}} token`);
        assert.ok(html.includes("{{ANDROID_APK_SHA256}}"), `${pagePath} missing {{ANDROID_APK_SHA256}} token`);
      }
    }
  }

  for (const enPage of [
    "site/index.html",
    "site/support/index.html",
    "site/accessibility/index.html",
    "site/android/index.template.html"
  ]) {
    const html = readText(enPage);
    assert.ok(!/<script\b/i.test(html), `${enPage} must not contain any <script> tags`);
    assert.ok(html.includes('class="locale-menu"'), `${enPage} missing header locale menu`);
    assert.ok(html.includes('class="section-shell locale-switcher"'), `${enPage} missing locale switcher`);
    assert.ok(html.includes('hreflang="ja"'), `${enPage} missing hreflang="ja"`);
  }
});
