import assert from "node:assert/strict";
import test from "node:test";
import {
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

test("full tier spans tablet, Duo, Split View, Stage Manager, Android, and AX5", () => {
  const options = parseUiReviewArgs(["--tier", "full", "--only", "settings"]);
  const variants = buildUiReviewVariants(options);
  const names = variants.map((variant) => variant.name);

  assert.ok(names.includes("ipad11Portrait"));
  assert.ok(names.includes("duoOuter--dark"));
  assert.ok(names.includes("duoInnerPortrait"));
  assert.ok(names.includes("splitViewThird"));
  assert.ok(names.includes("stageManagerShort"));
  assert.ok(names.includes("androidPhonePortrait"));
  assert.ok(names.includes("androidTabletLandscape--dark"));
  assert.ok(names.includes("phonePortrait--ax5"));
  assert.ok(names.includes("compactPhone--ax5"));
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
