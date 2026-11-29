import assert from "node:assert/strict";
import test from "node:test";
import { scenarioRegistry } from "./scenarioRegistry.ts";
import {
  AUDIT_PRIMARY_STORY_IDS,
  buildUiReviewVariants,
  parseUiReviewArgs,
  selectReviewStoryIds
} from "./uiDesignReviewPlan.ts";

test("standard tier captures phone, compact, iPad landscape, Duo inner landscape in light+dark plus AX5", () => {
  const options = parseUiReviewArgs(["--only", "practice--home,games--hub"]);
  assert.equal(options.tier, "standard");
  assert.deepEqual(options.only, ["practice--home", "games--hub"]);

  const variants = buildUiReviewVariants(options);
  assert.deepEqual(
    variants.map((variant) => variant.name),
    [
      "phonePortrait",
      "phonePortrait--dark",
      "compactPhone",
      "compactPhone--dark",
      "ipad11Landscape",
      "ipad11Landscape--dark",
      "duoInnerLandscape",
      "duoInnerLandscape--dark",
      "phonePortrait--ax5"
    ]
  );
});

test("full tier spans phone landscape, tablet 11/13, Duo, Split View, Stage Manager, Android, and AX5", () => {
  const options = parseUiReviewArgs(["--tier", "full", "--only", "settings"]);
  const variants = buildUiReviewVariants(options);
  const names = variants.map((variant) => variant.name);

  assert.ok(names.includes("phoneLandscape"));
  assert.ok(names.includes("ipad11Portrait"));
  assert.ok(names.includes("ipad13Portrait"));
  assert.ok(names.includes("ipad13Landscape--dark"));
  assert.ok(names.includes("duoOuter--dark"));
  assert.ok(names.includes("duoInnerPortrait"));
  assert.ok(names.includes("splitViewThird"));
  assert.ok(names.includes("stageManagerShort"));
  assert.ok(names.includes("androidPhonePortrait"));
  assert.ok(names.includes("androidTabletPortrait"));
  assert.ok(names.includes("androidTabletLandscape--dark"));
  assert.ok(names.includes("phonePortrait--ax5"));
  assert.ok(names.includes("compactPhone--ax5"));
});

test("audit tier covers all 13 device poses in light plus phone/iPad13 dark anchors and AX5", () => {
  const options = parseUiReviewArgs(["--tier", "audit"]);
  const variants = buildUiReviewVariants(options);
  const names = variants.map((variant) => variant.name);

  assert.ok(names.includes("phonePortrait"));
  assert.ok(names.includes("compactPhone"));
  assert.ok(names.includes("phoneLandscape"));
  assert.ok(names.includes("ipad13Portrait"));
  assert.ok(names.includes("ipad13Landscape"));
  assert.ok(names.includes("duoOuter"));
  assert.ok(names.includes("duoInnerPortrait"));
  assert.ok(names.includes("duoInnerLandscape"));
  assert.ok(names.includes("splitViewThird"));
  assert.ok(names.includes("stageManagerShort"));
  assert.ok(names.includes("androidPhonePortrait"));
  assert.ok(names.includes("androidTabletPortrait"));
  assert.ok(names.includes("androidTabletLandscape"));
  assert.ok(names.includes("phonePortrait--dark"));
  assert.ok(names.includes("ipad13Landscape--dark"));
  assert.ok(names.includes("phonePortrait--ax5"));
  assert.equal(names.includes("duoOuter--dark"), false);

  const lightOnly = buildUiReviewVariants(parseUiReviewArgs(["--tier", "audit", "--themes", "light", "--no-large-text"]));
  assert.equal(lightOnly.some((variant) => variant.theme === "dark"), false);
  assert.equal(lightOnly.some((variant) => variant.textSize === "largest"), false);
});

test("audit tier defaults to curated primary screens when --only is omitted and stays in sync with scenarioRegistry", () => {
  const registryIds = Object.values(scenarioRegistry).map((scenario) => scenario.storyId);
  const registrySet = new Set(registryIds);

  for (const storyId of AUDIT_PRIMARY_STORY_IDS) {
    assert.ok(
      registrySet.has(storyId),
      `AUDIT_PRIMARY_STORY_IDS entry "${storyId}" must exist in scenarioRegistry.ts`
    );
  }

  assert.deepEqual(
    selectReviewStoryIds(registryIds, registrySet, [], "audit"),
    [...AUDIT_PRIMARY_STORY_IDS]
  );
  assert.deepEqual(
    selectReviewStoryIds(registryIds, registrySet, ["game-review--key-moment-arrow-duel"], "audit"),
    ["game-review--key-moment-arrow-duel"]
  );
});

test("copy tier captures expansion-prone locales in light mode plus AX5", () => {
  const options = parseUiReviewArgs(["--tier", "copy", "--no-large-text"]);
  const variants = buildUiReviewVariants(options);
  const names = variants.map((variant) => variant.name);

  assert.ok(names.includes("phonePortrait--loc-de"));
  assert.ok(names.includes("compactPhone--loc-ja"));
  assert.ok(names.includes("ipad11Landscape--loc-zh-Hans"));
  assert.equal(names.some((name) => name.includes("--dark")), false);
  assert.equal(names.some((name) => name.includes("--ax5")), false);
});

test("selectReviewStoryIds filters case-insensitively and requires indexed stories", () => {
  const registry = ["practice--home", "review--due-queue", "games--hub", "missing--story"];
  const indexed = new Set(["practice--home", "review--due-queue", "games--hub"]);

  assert.deepEqual(
    selectReviewStoryIds(registry, indexed, ["Practice", "GAMES"]),
    ["practice--home", "games--hub"]
  );
  assert.deepEqual(
    selectReviewStoryIds(registry, indexed, []),
    ["practice--home", "review--due-queue", "games--hub"]
  );
});

test("parseUiReviewArgs rejects unknown viewports and tiers", () => {
  assert.throws(() => parseUiReviewArgs(["--tier", "bogus"]), /Unknown --tier/);
  assert.throws(() => parseUiReviewArgs(["--viewports", "nokia3310"]), /Unknown viewport/);
});
