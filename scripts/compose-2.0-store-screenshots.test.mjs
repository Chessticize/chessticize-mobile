import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import sharp from "sharp";

import {
  ASSETS_DIR,
  TEMPLATES,
  buildUnfoldedDuoTemplate,
  composeV2DuoUnfoldedFrame,
  composeV2IOSFrame,
  composeV2IPadFrame,
  prepareZoomedIOSFrameTemplate,
  prepareZoomedIPadTemplate,
} from "./compose-2.0-store-screenshots.mjs";

async function writeSolidBlackPng(filePath, width, height) {
  await sharp({
    create: { width, height, channels: 3, background: { r: 0, g: 0, b: 0 } },
  })
    .png()
    .toFile(filePath);
}

/**
 * Inspects every pixel within a `ringRadius`-pixel band around the screen mask
 * boundary (both slightly inside the screen and slightly into the inner black
 * bezel, excluding any outer sky). For a solid-black dark-mode capture, any
 * bright pixel (lum > lumThreshold) along this boundary indicates an
 * anti-aliased light-template halo ("white dots").
 */
async function countBrightPixelsOnMaskRim(
  composedPng,
  maskPng,
  { maskLeft = 0, maskTop = 0, ringRadius = 4, lumThreshold = 90 } = {}
) {
  const [{ data: img, info: imgInfo }, { data: mask, info: maskInfo }] =
    await Promise.all([
      sharp(composedPng).removeAlpha().raw().toBuffer({ resolveWithObject: true }),
      sharp(maskPng).ensureAlpha().raw().toBuffer({ resolveWithObject: true }),
    ]);

  const mw = maskInfo.width;
  const mh = maskInfo.height;
  const inside = new Uint8Array(mw * mh);
  for (let i = 0; i < mw * mh; i += 1) {
    inside[i] = mask[i * maskInfo.channels + 3] > 128 ? 1 : 0;
  }

  // Locate mask boundary pixels (inside with at least one outside 4-neighbor).
  const isEdge = new Uint8Array(mw * mh);
  for (let y = 1; y < mh - 1; y += 1) {
    for (let x = 1; x < mw - 1; x += 1) {
      const i = y * mw + x;
      if (!inside[i]) continue;
      if (
        !inside[i - 1] ||
        !inside[i + 1] ||
        !inside[i - mw] ||
        !inside[i + mw]
      ) {
        isEdge[i] = 1;
      }
    }
  }

  // Dilate boundary by ringRadius pixels to cover both sides of the inner bezel seam.
  const checked = new Uint8Array(imgInfo.width * imgInfo.height);
  let count = 0;
  let maxLum = 0;
  for (let y = 0; y < mh; y += 1) {
    for (let x = 0; x < mw; x += 1) {
      if (!isEdge[y * mw + x]) continue;
      for (let oy = -ringRadius; oy <= ringRadius; oy += 1) {
        for (let ox = -ringRadius; ox <= ringRadius; ox += 1) {
          const ix = maskLeft + x + ox;
          const iy = maskTop + y + oy;
          if (ix < 0 || ix >= imgInfo.width || iy < 0 || iy >= imgInfo.height) {
            continue;
          }
          const idx = iy * imgInfo.width + ix;
          if (checked[idx]) continue;
          checked[idx] = 1;
          const o = idx * imgInfo.channels;
          const lum = (img[o] + img[o + 1] + img[o + 2]) / 3;
          if (lum > maxLum) maxLum = lum;
          if (lum > lumThreshold) count += 1;
        }
      }
    }
  }
  return { count, maxLum };
}

test("2.0 iPhone dark-mode composition leaves zero white-dot fringe along the 360-degree inner bezel", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "chessticize-bezel-ios-"));
  try {
    const blackCapture = path.join(tmpDir, "black-iphone.png");
    await writeSolidBlackPng(blackCapture, 1320, 2868);

    const tpl = await prepareZoomedIOSFrameTemplate(
      path.join(ASSETS_DIR, TEMPLATES["dark-arrow-duel"].iphone),
      path.join(ASSETS_DIR, TEMPLATES["dark-arrow-duel"].cleanPlate)
    );
    const composed = await composeV2IOSFrame({
      template: tpl,
      capturePath: blackCapture,
      pillText: "ARROW DUEL",
      headline: "Two Arrows. One Blunder.",
      locale: "en",
    });

    const rim = await countBrightPixelsOnMaskRim(composed, tpl.resizedMask, {
      ringRadius: 4,
      lumThreshold: 90,
    });
    assert.equal(
      rim.count,
      0,
      `Expected 0 bright inner-bezel fringe pixels around iPhone dark screen, found ${rim.count} (maxLum=${rim.maxLum.toFixed(1)})`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("2.0 iPad dark-mode composition leaves zero white-dot fringe along the 360-degree inner bezel", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "chessticize-bezel-ipad-"));
  try {
    const blackCapture = path.join(tmpDir, "black-ipad.png");
    await writeSolidBlackPng(blackCapture, 2752, 2064);

    const tpl = await prepareZoomedIPadTemplate(
      path.join(ASSETS_DIR, TEMPLATES["dark-arrow-duel"].ipad)
    );
    const composed = await composeV2IPadFrame({
      template: tpl,
      capturePath: blackCapture,
      pillText: "ARROW DUEL",
      headline: "Two Arrows. One Blunder.",
      locale: "en",
    });

    const rim = await countBrightPixelsOnMaskRim(composed, tpl.resizedMask, {
      ringRadius: 4,
      lumThreshold: 90,
    });
    assert.equal(
      rim.count,
      0,
      `Expected 0 bright inner-bezel fringe pixels around iPad dark screen, found ${rim.count} (maxLum=${rim.maxLum.toFixed(1)})`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test("2.0 Unfolded iPhone Duo dark-mode composition has zero inner-bezel white fringe and zero curved bezel speckles", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "chessticize-bezel-duo-"));
  try {
    const blackCapture = path.join(tmpDir, "black-duo.png");
    await writeSolidBlackPng(blackCapture, 2853, 2007);

    const unfoldedTpl = await buildUnfoldedDuoTemplate();
    const composed = await composeV2DuoUnfoldedFrame({
      platePath: path.join(ASSETS_DIR, TEMPLATES["dark-arrow-duel"].ipad),
      unfoldedTpl,
      capturePath: blackCapture,
      pillText: "ARROW DUEL",
      headline: "Unfold to Calculate Deeper",
      locale: "en",
    });

    const shellLeft = Math.round((2853 - unfoldedTpl.shellW) / 2);
    const shellTop = 428;
    const screenLeft = shellLeft + unfoldedTpl.bezel;
    const screenTop = shellTop + unfoldedTpl.bezel;
    const rim = await countBrightPixelsOnMaskRim(
      composed,
      unfoldedTpl.rotatedMask,
      {
        maskLeft: screenLeft,
        maskTop: screenTop,
        ringRadius: 4,
        lumThreshold: 70,
      }
    );
    assert.equal(
      rim.count,
      0,
      `Expected 0 bright inner-bezel fringe pixels around Unfolded Duo dark screen, found ${rim.count} (maxLum=${rim.maxLum.toFixed(1)})`
    );

    // Verify smooth curved bezel gradient with zero isolated bright speckles
    const { data, info } = await sharp(composed)
      .extract({ left: shellLeft, top: shellTop, width: 160, height: 160 })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let speckles = 0;
    const lumAt = (x, y) => {
      const o = (y * info.width + x) * info.channels;
      return (data[o] + data[o + 1] + data[o + 2]) / 3;
    };
    for (let y = 1; y < info.height - 1; y += 1) {
      for (let x = 1; x < info.width - 1; x += 1) {
        const c = lumAt(x, y);
        const avgNeighbors =
          (lumAt(x - 1, y) + lumAt(x + 1, y) + lumAt(x, y - 1) + lumAt(x, y + 1)) / 4;
        if (c - avgNeighbors > 38) {
          speckles += 1;
        }
      }
    }
    assert.equal(
      speckles,
      0,
      `Expected 0 discontinuous bezel speckle pixels on Unfolded Duo corner, found ${speckles}`
    );
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
