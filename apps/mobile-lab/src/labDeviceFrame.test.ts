import assert from "node:assert/strict";
import test from "node:test";
import { buildPracticeAdaptiveLayout } from "../../mobile/src/components/adaptivePracticeLayout.ts";
import {
  LAB_DEVICE_VIEWPORTS,
  labDeviceViewportForGlobal,
  labSafeAreaMetricsForViewport
} from "./labDeviceFrame.ts";

test("the maintained phone viewports match the iPhone 17 Release simulator", () => {
  assert.deepEqual(LAB_DEVICE_VIEWPORTS.phonePortrait, {
    width: 402,
    height: 874,
    insets: { top: 62, right: 0, bottom: 34, left: 0 }
  });
  assert.deepEqual(LAB_DEVICE_VIEWPORTS.phoneLandscape, {
    width: 874,
    height: 402,
    insets: { top: 0, right: 62, bottom: 21, left: 62 }
  });
});

test("the safe-area provider receives the matching frame for each maintained phone orientation", () => {
  assert.deepEqual(labSafeAreaMetricsForViewport(402, 874), {
    frame: { x: 0, y: 0, width: 402, height: 874 },
    insets: { top: 62, right: 0, bottom: 34, left: 0 }
  });
  assert.deepEqual(labSafeAreaMetricsForViewport(874, 402), {
    frame: { x: 0, y: 0, width: 874, height: 402 },
    insets: { top: 0, right: 62, bottom: 21, left: 62 }
  });
});

test("the selected Storybook device stays at its calibrated size when the manager canvas is shorter", () => {
  assert.deepEqual(labDeviceViewportForGlobal("largePhone"), {
    width: 430,
    height: 932,
    insets: { top: 59, right: 0, bottom: 34, left: 0 }
  });
  assert.deepEqual(labDeviceViewportForGlobal({
    value: "phonePortrait",
    isRotated: true
  }), LAB_DEVICE_VIEWPORTS.phoneLandscape);
});

test("the maintained iPad viewports cover portrait and landscape Release geometry", () => {
  assert.deepEqual(LAB_DEVICE_VIEWPORTS.tabletPortrait, {
    width: 820,
    height: 1180,
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  });
  assert.deepEqual(LAB_DEVICE_VIEWPORTS.regularWidth, {
    width: 1180,
    height: 820,
    insets: { top: 0, right: 0, bottom: 20, left: 0 }
  });
  assert.deepEqual(labSafeAreaMetricsForViewport(820, 1180), {
    frame: { x: 0, y: 0, width: 820, height: 1180 },
    insets: { top: 24, right: 0, bottom: 20, left: 0 }
  });
  assert.deepEqual(labSafeAreaMetricsForViewport(1180, 820), {
    frame: { x: 0, y: 0, width: 1180, height: 820 },
    insets: { top: 0, right: 0, bottom: 20, left: 0 }
  });
});

test("the calibrated landscape frame produces the Release board and control-rail geometry", () => {
  const viewport = LAB_DEVICE_VIEWPORTS.phoneLandscape;
  const layout = buildPracticeAdaptiveLayout({
    fontScale: 1,
    height: viewport.height,
    insets: viewport.insets,
    width: viewport.width
  });

  assert.equal(layout.className, "compactLandscape");
  assert.equal(layout.boardSize, 349);
  assert.equal(layout.sessionRailWidth, 255);
  assert.equal(layout.sessionRailGap, 90);
});

test("the Duo inner landscape preset centres a height-filling session row", () => {
  const viewport = LAB_DEVICE_VIEWPORTS.duoInnerLandscape;
  assert.deepEqual(labSafeAreaMetricsForViewport(951, 669).insets, {
    top: 0,
    right: 84,
    bottom: 34,
    left: 0
  });
  const layout = buildPracticeAdaptiveLayout({
    fontScale: 1,
    height: viewport.height,
    insets: viewport.insets,
    width: viewport.width
  });

  assert.equal(layout.className, "regularLandscape");
  assert.equal(layout.sessionCentersRow, true);
  assert.equal(layout.boardSize, 525);
  assert.equal(layout.sessionRailWidth, 296);
});

test("the full-screen iPad and Duo outer presets keep their sizes and layout classes", () => {
  const expected = {
    ipad11Portrait: { size: "834x1194", className: "regularPortrait" },
    ipad11Landscape: { size: "1194x834", className: "regularLandscape" },
    ipad13Portrait: { size: "1032x1376", className: "regularPortrait" },
    ipad13Landscape: { size: "1376x1032", className: "regularLandscape" },
    duoOuter: { size: "466x678", className: "compactPortrait" }
  } as const;
  for (const [key, { className, size }] of Object.entries(expected)) {
    const viewport = LAB_DEVICE_VIEWPORTS[key as keyof typeof expected];
    assert.equal(`${viewport.width}x${viewport.height}`, size);
    assert.deepEqual(labSafeAreaMetricsForViewport(viewport.width, viewport.height).insets, viewport.insets);
    const layout = buildPracticeAdaptiveLayout({
      fontScale: 1,
      height: viewport.height,
      insets: viewport.insets,
      width: viewport.width
    });
    assert.equal(layout.className, className, key);
  }
});

test("the Duo inner portrait and Split View presets keep their sizes and lay out the session", () => {
  const expected = {
    duoInnerPortrait: { size: "669x951", className: "compactPortrait" },
    duoSplitViewHalf: { size: "475x669", className: "compactPortrait" },
    duoSplitViewThird: { size: "317x669", className: "compactPortrait" }
  } as const;
  for (const [key, { className, size }] of Object.entries(expected)) {
    const viewport = LAB_DEVICE_VIEWPORTS[key as keyof typeof expected];
    assert.equal(`${viewport.width}x${viewport.height}`, size);
    assert.deepEqual(labSafeAreaMetricsForViewport(viewport.width, viewport.height).insets, viewport.insets);
    const layout = buildPracticeAdaptiveLayout({
      fontScale: 1,
      height: viewport.height,
      insets: viewport.insets,
      width: viewport.width
    });
    assert.equal(layout.className, className);
    assert.ok(layout.boardSize >= 200, `${key} board ${layout.boardSize}`);
    assert.ok(layout.boardSize <= viewport.width - 32, `${key} board fits the width`);
  }
  // Rotating the inner landscape preset in the Storybook toolbar lands on the
  // inner portrait preset rather than a swapped-inset guess.
  assert.deepEqual(
    labDeviceViewportForGlobal({ value: "duoInnerLandscape", isRotated: true }),
    LAB_DEVICE_VIEWPORTS.duoInnerPortrait
  );
});

test("non-device desktop viewports do not invent device Safe Area insets", () => {
  assert.deepEqual(labSafeAreaMetricsForViewport(1024, 768), {
    frame: { x: 0, y: 0, width: 1024, height: 768 },
    insets: { top: 0, right: 0, bottom: 0, left: 0 }
  });
});

test("Split View and Stage Manager presets keep their window sizes and insets", () => {
  assert.deepEqual(
    [
      LAB_DEVICE_VIEWPORTS.splitViewHalf,
      LAB_DEVICE_VIEWPORTS.splitViewThird,
      LAB_DEVICE_VIEWPORTS.stageManagerShort
    ].map(({ height, width }) => `${width}x${height}`),
    ["684x1032", "458x1032", "800x600"]
  );
  assert.deepEqual(labSafeAreaMetricsForViewport(458, 1032).insets, {
    top: 24,
    right: 0,
    bottom: 20,
    left: 0
  });
});

test("Android phone and tablet presets keep calibrated sizes and layout classes", () => {
  const expected = {
    androidPhonePortrait: { size: "412x915", className: "compactPortrait" },
    androidTabletLandscape: { size: "1280x800", className: "regularLandscape" },
    androidTabletPortrait: { size: "800x1280", className: "regularPortrait" }
  } as const;
  for (const [key, { className, size }] of Object.entries(expected)) {
    const viewport = LAB_DEVICE_VIEWPORTS[key as keyof typeof expected];
    assert.equal(`${viewport.width}x${viewport.height}`, size);
    assert.deepEqual(labSafeAreaMetricsForViewport(viewport.width, viewport.height).insets, viewport.insets);
    const layout = buildPracticeAdaptiveLayout({
      fontScale: 1,
      height: viewport.height,
      insets: viewport.insets,
      width: viewport.width
    });
    assert.equal(layout.className, className, key);
  }
});
