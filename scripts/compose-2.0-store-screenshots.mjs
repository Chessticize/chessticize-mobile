#!/usr/bin/env node
/**
 * Chessticize 2.0 Option A Multi-Locale Photo Studio Compositor
 *
 * Composes immutable native 2.0 captures into 24-bit opaque store screenshots
 * across all 9 locales:
 *  - App Store iPhone 6.9" Portrait (1320 x 2868) using Photo Studio A iPhone hardware
 *    templates with seamless header erasure + crisp Sharp SVG localized headlines.
 *  - App Store iPad 13" Landscape (2752 x 2064) using Photo Studio A iPad hardware
 *    templates with seamless header erasure + crisp Sharp SVG localized headlines.
 *  - Google Play Android Phone Portrait (1080 x 1920) using text-free Photo Studio
 *    background plates + unbranded Android punch-hole handset + Sharp SVG headline (<= 20% top).
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, "..");
const ASSETS_DIR = path.join(
  REPO_ROOT,
  ".codex/skills/chessticize-app-store-marketing/assets"
);
const LOCALIZED_COPY_PATH = path.join(
  REPO_ROOT,
  "config/marketing-screenshots-localizations-v1.json"
);

const FRAME_ORDER = [
  "game-review",
  "games-hub",
  "dark-arrow-duel",
  "maia-play",
  "practice-home",
  "review",
];

// Map each 2.0 frame to a distinct Photo Studio A visual template (unique frosted chess prop).
const TEMPLATES = {
  "game-review": {
    iphone: "photo-studio-frame-16-01-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-01-ipad-landscape-v3.png",
    androidBg: "photo-studio-background-01-android-phone-v1.png",
  },
  "games-hub": {
    iphone: "photo-studio-frame-16-03-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-03-ipad-landscape-v3.png",
    androidBg: "photo-studio-background-03-android-phone-v1.png",
  },
  "dark-arrow-duel": {
    iphone: "photo-studio-frame-02-iphone-portrait-v2.png",
    ipad: "photo-studio-frame-02-ipad-landscape-v2.png",
    androidBg: "photo-studio-background-02-android-phone-v1.png",
  },
  "maia-play": {
    iphone: "photo-studio-frame-16-05-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-05-ipad-landscape-v3.png",
    androidBg: "photo-studio-background-05-android-phone-v1.png",
  },
  "practice-home": {
    iphone: "photo-studio-frame-16-04-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-04-ipad-landscape-v3.png",
    androidBg: "photo-studio-background-04-android-phone-v1.png",
  },
  review: {
    iphone: "photo-studio-frame-04-iphone-portrait-v2.png",
    ipad: "photo-studio-frame-04-ipad-landscape-v2.png",
    androidBg: "photo-studio-background-06-android-phone-v1.png",
  },
};

const ALL_LOCALES = [
  "en",
  "zh-Hans",
  "zh-Hant",
  "ja",
  "ko",
  "es",
  "de",
  "fr",
  "pt-BR",
];

function parseArgs(argv) {
  const opts = {
    captureRoot: path.join(REPO_ROOT, "scratch/site-2.0-captures"),
    outputDir: path.join(REPO_ROOT, "scratch/store-assets/2.0-composed"),
    locales: ALL_LOCALES,
    platforms: ["app-store-iphone", "app-store-ipad", "google-play"],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--capture-root") opts.captureRoot = path.resolve(argv[++i]);
    else if (arg === "--output-dir") opts.outputDir = path.resolve(argv[++i]);
    else if (arg === "--locales") opts.locales = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
    else if (arg === "--platforms") opts.platforms = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
  }
  return opts;
}

function escapeXml(value) {
  return String(value)
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&apos;");
}

function fontFamilyForLocale(locale) {
  switch (locale) {
    case "zh-Hans":
      return "PingFang SC, Hiragino Sans GB, Noto Sans CJK SC, sans-serif";
    case "zh-Hant":
      return "PingFang TC, Hiragino Sans CNS, Noto Sans CJK TC, sans-serif";
    case "ja":
      return "Hiragino Sans, Hiragino Kaku Gothic ProN, Noto Sans CJK JP, sans-serif";
    case "ko":
      return "Apple SD Gothic Neo, Noto Sans CJK KR, sans-serif";
    default:
      return "SF Pro Display, -apple-system, Helvetica Neue, Arial, sans-serif";
  }
}

function isCjkLocale(locale) {
  return locale === "zh-Hans" || locale === "zh-Hant" || locale === "ja" || locale === "ko";
}

function wrapHeadline(headline, locale, maxCharsPerLine, maxLines = 2) {
  const text = headline.trim().replace(/\s+/gu, " ");
  const chars = Array.from(text);
  if (chars.length <= maxCharsPerLine || maxLines === 1) {
    return [text];
  }
  if (isCjkLocale(locale) && !text.includes(" ")) {
    const splitAt = Math.ceil(chars.length / 2);
    return [chars.slice(0, splitAt).join(""), chars.slice(splitAt).join("")];
  }
  const words = text.split(" ");
  if (words.length <= 1) return [text];
  // Find the most balanced 2-line split.
  let bestSplit = null;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const first = words.slice(0, i).join(" ");
    const second = words.slice(i).join(" ");
    const len1 = Array.from(first).length;
    const len2 = Array.from(second).length;
    if (len1 <= maxCharsPerLine && len2 <= maxCharsPerLine) {
      const score = Math.abs(len1 - len2);
      if (score < bestScore) {
        bestScore = score;
        bestSplit = [first, second];
      }
    }
  }
  if (bestSplit) return bestSplit;
  // Fallback: split nearest middle word boundary.
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(" "), words.slice(mid).join(" ")];
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Find the largest dark connected component (the photographic device bezel)
 * below the headline band, then infer its outer bounds and inner screen opening.
 */
async function detectPhotographicDevice(templatePath, targetWidth, targetHeight) {
  const resized = await sharp(templatePath)
    .resize(targetWidth, targetHeight, { fit: "cover", position: "centre", kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { data, info } = resized;
  const w = info.width;
  const h = info.height;
  const ch = info.channels;

  // Threshold dark bezel pixels below top 16% of canvas.
  const minSearchY = Math.round(h * 0.16);
  const visited = new Uint8Array(w * h);
  const isDark = (idx) => {
    const o = idx * ch;
    return data[o] < 72 && data[o + 1] < 72 && data[o + 2] < 76;
  };

  let bestComponent = null;
  const queue = new Int32Array(w * h);

  for (let y = minSearchY; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      const start = y * w + x;
      if (visited[start] || !isDark(start)) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      let minX = x, maxX = x, minY = y, maxY = y;
      const pixels = [];
      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % w;
        const cy = (curr - cx) / w;
        pixels.push(curr);
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        const neighbors = [
          cx > 0 ? curr - 1 : -1,
          cx + 1 < w ? curr + 1 : -1,
          cy > minSearchY ? curr - w : -1,
          cy + 1 < h ? curr + w : -1,
        ];
        for (const n of neighbors) {
          if (n >= 0 && !visited[n] && isDark(n)) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }
      if (!bestComponent || pixels.length > bestComponent.pixels.length) {
        bestComponent = { pixels, bounds: { minX, maxX, minY, maxY } };
      }
    }
  }

  if (!bestComponent) {
    throw new Error(`Could not detect device bezel in ${templatePath}`);
  }

  const member = new Uint8Array(w * h);
  for (const p of bestComponent.pixels) member[p] = 1;
  const { minX, maxX, minY, maxY } = bestComponent.bounds;

  // Inner screen edges from center cross-sections.
  const innerLefts = [];
  const innerRights = [];
  for (let y = Math.round(minY + (maxY - minY) * 0.3); y <= Math.round(minY + (maxY - minY) * 0.7); y += 4) {
    const mid = (minX + maxX) / 2;
    let l = null, r = null;
    for (let x = minX; x <= maxX; x += 1) {
      if (!member[y * w + x]) continue;
      if (x < mid) l = x + 1;
      else if (r === null) r = x - 1;
    }
    if (l !== null && r !== null) {
      innerLefts.push(l);
      innerRights.push(r);
    }
  }

  const innerTops = [];
  const innerBottoms = [];
  for (let x = Math.round(minX + (maxX - minX) * 0.3); x <= Math.round(minX + (maxX - minX) * 0.7); x += 4) {
    const mid = (minY + maxY) / 2;
    let t = null, b = null;
    for (let y = minY; y <= maxY; y += 1) {
      if (!member[y * w + x]) continue;
      if (y < mid) t = y + 1;
      else if (b === null) b = y - 1;
    }
    if (t !== null && b !== null) {
      innerTops.push(t);
      innerBottoms.push(b);
    }
  }

  const screenLeft = median(innerLefts);
  const screenRight = median(innerRights);
  const screenTop = median(innerTops);
  const screenBottom = median(innerBottoms);

  // Build exact closed interior mask via flood-fill from screen center inside bezel.
  const screenMask = new Uint8Array(w * h);
  const centerIdx = Math.round((screenTop + screenBottom) / 2) * w + Math.round((screenLeft + screenRight) / 2);
  let head = 0, tail = 0;
  queue[tail++] = centerIdx;
  screenMask[centerIdx] = 1;
  while (head < tail) {
    const curr = queue[head++];
    const cx = curr % w;
    const cy = (curr - cx) / w;
    const neighbors = [
      cx > minX ? curr - 1 : -1,
      cx < maxX ? curr + 1 : -1,
      cy > minY ? curr - w : -1,
      cy < maxY ? curr + w : -1,
    ];
    for (const n of neighbors) {
      if (n >= 0 && !screenMask[n] && !member[n]) {
        screenMask[n] = 1;
        queue[tail++] = n;
      }
    }
  }

  // Dilate mask by 2px into dark bezel edge to eliminate any bright halo seam.
  const dilated = new Uint8Array(screenMask);
  for (let y = Math.max(1, screenTop - 6); y < Math.min(h - 1, screenBottom + 6); y += 1) {
    for (let x = Math.max(1, screenLeft - 6); x < Math.min(w - 1, screenRight + 6); x += 1) {
      const idx = y * w + x;
      if (screenMask[idx]) continue;
      if (
        screenMask[idx - 1] || screenMask[idx + 1] ||
        screenMask[idx - w] || screenMask[idx + w]
      ) {
        dilated[idx] = 1;
      }
    }
  }

  // Option A: Seamlessly erase the old baked-in English headline above the device bezel
  // using a per-column smooth vertical studio gradient from top edge to just above bezel.
  const cleanTopY = 12;
  const cleanBottomY = Math.max(cleanTopY + 40, minY - 24);
  const cleanedData = Buffer.from(data);
  for (let x = 0; x < w; x += 1) {
    const topOff = (cleanTopY * w + x) * ch;
    const botOff = (cleanBottomY * w + x) * ch;
    const r0 = data[topOff], g0 = data[topOff + 1], b0 = data[topOff + 2];
    const r1 = data[botOff], g1 = data[botOff + 1], b1 = data[botOff + 2];
    for (let y = 0; y <= cleanBottomY; y += 1) {
      const t = y <= cleanTopY ? 0 : (y - cleanTopY) / (cleanBottomY - cleanTopY);
      const o = (y * w + x) * ch;
      cleanedData[o] = Math.round(r0 + (r1 - r0) * t);
      cleanedData[o + 1] = Math.round(g0 + (g1 - g0) * t);
      cleanedData[o + 2] = Math.round(b0 + (b1 - b0) * t);
      cleanedData[o + 3] = 255;
    }
  }

  const cleanedTemplatePng = await sharp(cleanedData, {
    raw: { width: w, height: h, channels: ch },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  // Extract mask crop matching screen bounding box.
  const screenWidth = screenRight - screenLeft + 1;
  const screenHeight = screenBottom - screenTop + 1;
  const maskRgba = Buffer.alloc(screenWidth * screenHeight * 4);
  for (let y = 0; y < screenHeight; y += 1) {
    for (let x = 0; x < screenWidth; x += 1) {
      const inside = dilated[(screenTop + y) * w + (screenLeft + x)];
      const o = (y * screenWidth + x) * 4;
      maskRgba[o] = 255;
      maskRgba[o + 1] = 255;
      maskRgba[o + 2] = 255;
      maskRgba[o + 3] = inside ? 255 : 0;
    }
  }
  const screenMaskPng = await sharp(maskRgba, {
    raw: { width: screenWidth, height: screenHeight, channels: 4 },
  })
    .png({ compressionLevel: 6 })
    .toBuffer();

  return {
    cleanedTemplatePng,
    screenMaskPng,
    deviceBounds: { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
    screenRect: { left: screenLeft, top: screenTop, width: screenWidth, height: screenHeight },
  };
}

function buildHeadlineSvg({
  canvasWidth,
  canvasHeight,
  headerHeight,
  headline,
  locale,
  baseFontSize,
  maxCharsPerLine,
  maxLines = 2,
}) {
  const lines = wrapHeadline(headline, locale, maxCharsPerLine, maxLines);
  // Adjust font size slightly if a single line is long so it always fits safely with margin.
  const longestLineLen = Math.max(...lines.map((l) => Array.from(l).length));
  const widthFactor = isCjkLocale(locale) ? 1.02 : 0.62;
  const maxTextWidth = canvasWidth * 0.86;
  const fittedSize = Math.min(
    baseFontSize,
    Math.floor(maxTextWidth / Math.max(1, longestLineLen * widthFactor))
  );
  const lineHeight = Math.round(fittedSize * (isCjkLocale(locale) ? 1.24 : 1.15));
  const totalBlockHeight = fittedSize + (lines.length - 1) * lineHeight;
  const startY = Math.round((headerHeight - totalBlockHeight) / 2 + fittedSize * 0.84);
  const letterSpacing = isCjkLocale(locale) ? "0" : `${Math.round(fittedSize * -0.03)}`;
  const fontFamily = fontFamilyForLocale(locale);

  const tspans = lines
    .map(
      (line, idx) =>
        `<tspan x="${Math.round(canvasWidth / 2)}" y="${startY + idx * lineHeight}">${escapeXml(line)}</tspan>`
    )
    .join("");

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${canvasHeight}" viewBox="0 0 ${canvasWidth} ${canvasHeight}">
  <text fill="#071326" font-family="${escapeXml(fontFamily)}" font-size="${fittedSize}" font-weight="800" letter-spacing="${letterSpacing}" text-anchor="middle">${tspans}</text>
</svg>`
  );
}

function dynamicIslandSvg(screenRect) {
  const pillW = Math.round(screenRect.width * 0.285);
  const pillH = Math.round(pillW * 0.285);
  const rx = Math.round(pillH / 2);
  const left = Math.round(screenRect.left + (screenRect.width - pillW) / 2);
  const top = Math.round(screenRect.top + screenRect.height * 0.011);
  return {
    svg: Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${pillW}" height="${pillH}"><rect width="100%" height="100%" rx="${rx}" fill="#050608"/></svg>`
    ),
    left,
    top,
  };
}

async function composePhotographicOptionA({
  templateInfo,
  capturePath,
  headline,
  locale,
  canvasWidth,
  canvasHeight,
  isIphone,
}) {
  const { cleanedTemplatePng, screenMaskPng, deviceBounds, screenRect } = templateInfo;
  const fittedCapture = await sharp(capturePath)
    .resize(screenRect.width, screenRect.height, {
      fit: "cover",
      position: "top",
      kernel: sharp.kernel.lanczos3,
    })
    .ensureAlpha()
    .composite([{ input: screenMaskPng, blend: "dest-in" }])
    .png({ compressionLevel: 6 })
    .toBuffer();

  const headerHeight = Math.max(120, deviceBounds.top - 16);
  const headlineSvg = buildHeadlineSvg({
    canvasWidth,
    canvasHeight,
    headerHeight,
    headline,
    locale,
    baseFontSize: isIphone ? 112 : 114,
    maxCharsPerLine: isIphone ? 15 : 32,
    maxLines: isIphone ? 2 : 1,
  });

  const composites = [
    { input: fittedCapture, left: screenRect.left, top: screenRect.top },
    { input: headlineSvg, left: 0, top: 0 },
  ];
  if (isIphone) {
    const island = dynamicIslandSvg(screenRect);
    composites.push({ input: island.svg, left: island.left, top: island.top });
  }

  return sharp(cleanedTemplatePng)
    .composite(composites)
    .removeAlpha()
    .png({ adaptiveFiltering: false, compressionLevel: 9 })
    .toBuffer();
}

async function composeGooglePlayFrame({
  bgPath,
  capturePath,
  headline,
  locale,
}) {
  const canvasW = 1080;
  const canvasH = 1920;
  const headerMaxH = Math.floor(canvasH * 0.2); // Strict Google Play <= 20% top band!

  // Deterministic unbranded Android handset geometry with centered circular punch hole.
  const captureMeta = await sharp(capturePath).metadata();
  const aspect = (captureMeta.width ?? 1080) / (captureMeta.height ?? 2400);
  const frameTop = headerMaxH + 26;
  const frameBottomMargin = 54;
  const maxFrameH = canvasH - frameTop - frameBottomMargin;
  const bezelPad = 18;
  const screenH = maxFrameH - bezelPad * 2;
  const screenW = Math.min(Math.round(canvasW * 0.72), Math.round(screenH * aspect));
  const actualScreenH = Math.round(screenW / aspect);
  const frameW = screenW + bezelPad * 2;
  const frameH = actualScreenH + bezelPad * 2;
  const frameX = Math.round((canvasW - frameW) / 2);
  const frameY = Math.round(frameTop + (maxFrameH - frameH) / 2);
  const screenX = frameX + bezelPad;
  const screenY = frameY + bezelPad;
  const outerR = 54;
  const innerR = 40;

  const bgBuf = await sharp(bgPath)
    .resize(canvasW, canvasH, { fit: "cover", position: "centre", kernel: sharp.kernel.lanczos3 })
    .png({ compressionLevel: 6 })
    .toBuffer();

  const frameSvg = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}" viewBox="0 0 ${canvasW} ${canvasH}">
  <defs>
    <filter id="sh" x="-25%" y="-25%" width="150%" height="160%">
      <feGaussianBlur stdDeviation="24"/>
    </filter>
  </defs>
  <rect x="${frameX}" y="${frameY + 22}" width="${frameW}" height="${frameH}" rx="${outerR}" fill="#18324F" opacity="0.34" filter="url(#sh)"/>
  <rect x="${frameX}" y="${frameY}" width="${frameW}" height="${frameH}" rx="${outerR}" fill="#2E3642"/>
  <rect x="${frameX + 4}" y="${frameY + 4}" width="${frameW - 8}" height="${frameH - 8}" rx="${outerR - 4}" fill="#0D1117"/>
</svg>`);

  const screenMask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${screenW}" height="${actualScreenH}"><rect width="100%" height="100%" rx="${innerR}" fill="#fff"/></svg>`
  );
  const roundedCapture = await sharp(capturePath)
    .resize(screenW, actualScreenH, { fit: "cover", position: "top", kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .composite([{ input: screenMask, blend: "dest-in" }])
    .png({ compressionLevel: 6 })
    .toBuffer();

  // Small centered circular punch-hole camera (never Dynamic Island).
  const holeR = 11;
  const holeCx = Math.round(screenX + screenW / 2);
  const holeCy = Math.round(screenY + 24);
  const punchHoleSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasW}" height="${canvasH}"><circle cx="${holeCx}" cy="${holeCy}" r="${holeR}" fill="#050608"/><circle cx="${holeCx}" cy="${holeCy}" r="4.5" fill="#102030"/></svg>`
  );

  const headlineSvg = buildHeadlineSvg({
    canvasWidth: canvasW,
    canvasHeight: canvasH,
    headerHeight: headerMaxH,
    headline,
    locale,
    baseFontSize: 82,
    maxCharsPerLine: 16,
    maxLines: 2,
  });

  return sharp(bgBuf)
    .composite([
      { input: frameSvg, left: 0, top: 0 },
      { input: roundedCapture, left: screenX, top: screenY },
      { input: punchHoleSvg, left: 0, top: 0 },
      { input: headlineSvg, left: 0, top: 0 },
    ])
    .removeAlpha()
    .png({ adaptiveFiltering: false, compressionLevel: 9 })
    .toBuffer();
}

async function buildContactSheet(buffers, cols, thumbW) {
  const thumbs = await Promise.all(
    buffers.map((buf) => sharp(buf).resize({ width: thumbW }).png().toBuffer({ resolveWithObject: true }))
  );
  const thumbH = thumbs[0].info.height;
  const gap = 24;
  const pad = 28;
  const rows = Math.ceil(thumbs.length / cols);
  const sheetW = pad * 2 + cols * thumbW + (cols - 1) * gap;
  const sheetH = pad * 2 + rows * thumbH + (rows - 1) * gap;
  const composites = thumbs.map((t, i) => ({
    input: t.data,
    left: pad + (i % cols) * (thumbW + gap),
    top: pad + Math.floor(i / cols) * (thumbH + gap),
  }));
  return sharp({
    create: { width: sheetW, height: sheetH, channels: 3, background: { r: 238, g: 244, b: 250 } },
  })
    .composite(composites)
    .png({ compressionLevel: 8 })
    .toBuffer();
}

async function fileExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const locData = JSON.parse(await fs.readFile(LOCALIZED_COPY_PATH, "utf8"));
  const campaign20 = locData.campaigns["mobile-2.0"];
  if (!campaign20) throw new Error("Missing mobile-2.0 in marketing-screenshots-localizations-v1.json");

  await fs.mkdir(opts.outputDir, { recursive: true });

  // Pre-detect photographic device masks once per template (fast reuse across all 9 locales!).
  const templateCache = { iphone: {}, ipad: {} };
  if (opts.platforms.includes("app-store-iphone")) {
    for (const frameId of FRAME_ORDER) {
      const tplPath = path.join(ASSETS_DIR, TEMPLATES[frameId].iphone);
      templateCache.iphone[frameId] = await detectPhotographicDevice(tplPath, 1320, 2868);
    }
  }
  if (opts.platforms.includes("app-store-ipad")) {
    for (const frameId of FRAME_ORDER) {
      const tplPath = path.join(ASSETS_DIR, TEMPLATES[frameId].ipad);
      templateCache.ipad[frameId] = await detectPhotographicDevice(tplPath, 2752, 2064);
    }
  }

  const manifest = {
    schemaVersion: 2,
    campaign: "mobile-2.0",
    compositionStyle: "photo-studio-a-option-a-svg-headlines",
    generatedAt: new Date().toISOString(),
    artifacts: [],
  };

  for (const locale of opts.locales) {
    const locEntry = campaign20.locales[locale];
    if (!locEntry) throw new Error(`Missing locale ${locale} in mobile-2.0`);

    const resolveCapture = async (deviceDir, frameId) => {
      const locPath =
        locale === "en"
          ? path.join(opts.captureRoot, "en", deviceDir, `${frameId}.png`)
          : path.join(opts.captureRoot, "localized", locale, deviceDir, `${frameId}.png`);
      if (await fileExists(locPath)) return locPath;
      // Fallback to English capture if localized capture for a secondary device wasn't requested.
      const enFallback = path.join(opts.captureRoot, "en", deviceDir, `${frameId}.png`);
      if (await fileExists(enFallback)) return enFallback;
      throw new Error(`Missing capture for ${locale}/${deviceDir}/${frameId}.png`);
    };

    // 1. App Store iPhone 6.9"
    if (opts.platforms.includes("app-store-iphone")) {
      const outDir = path.join(opts.outputDir, "app-store", locEntry.appStoreLocale, "iphone-6.9-inch-portrait");
      await fs.mkdir(outDir, { recursive: true });
      const bufs = [];
      for (let i = 0; i < FRAME_ORDER.length; i += 1) {
        const frameId = FRAME_ORDER[i];
        const capturePath = await resolveCapture("iphone-6.9-inch-portrait", frameId);
        const buf = await composePhotographicOptionA({
          templateInfo: templateCache.iphone[frameId],
          capturePath,
          headline: locEntry.frames[frameId].headline,
          locale,
          canvasWidth: 1320,
          canvasHeight: 2868,
          isIphone: true,
        });
        const fileName = `0${i + 1}-${frameId}.png`;
        await fs.writeFile(path.join(outDir, fileName), buf);
        bufs.push(buf);
        manifest.artifacts.push({
          platform: "app-store",
          device: "iphone-6.9-inch-portrait",
          locale: locEntry.appStoreLocale,
          frameId,
          headline: locEntry.frames[frameId].headline,
          file: path.relative(opts.outputDir, path.join(outDir, fileName)),
          width: 1320,
          height: 2868,
          sha256: await sha256Buffer(buf),
        });
      }
      if (locale === "en" || locale === "zh-Hans") {
        const sheet = await buildContactSheet(bufs, 6, 260);
        await fs.writeFile(path.join(opts.outputDir, `contact-sheet-app-store-iphone-${locale}.png`), sheet);
      }
    }

    // 2. App Store iPad 13" Landscape
    if (opts.platforms.includes("app-store-ipad")) {
      const outDir = path.join(opts.outputDir, "app-store", locEntry.appStoreLocale, "ipad-13-inch-landscape");
      await fs.mkdir(outDir, { recursive: true });
      const bufs = [];
      for (let i = 0; i < FRAME_ORDER.length; i += 1) {
        const frameId = FRAME_ORDER[i];
        const capturePath = await resolveCapture("ipad-13-inch-landscape", frameId);
        const buf = await composePhotographicOptionA({
          templateInfo: templateCache.ipad[frameId],
          capturePath,
          headline: locEntry.frames[frameId].headline,
          locale,
          canvasWidth: 2752,
          canvasHeight: 2064,
          isIphone: false,
        });
        const fileName = `0${i + 1}-${frameId}.png`;
        await fs.writeFile(path.join(outDir, fileName), buf);
        bufs.push(buf);
        manifest.artifacts.push({
          platform: "app-store",
          device: "ipad-13-inch-landscape",
          locale: locEntry.appStoreLocale,
          frameId,
          headline: locEntry.frames[frameId].headline,
          file: path.relative(opts.outputDir, path.join(outDir, fileName)),
          width: 2752,
          height: 2064,
          sha256: await sha256Buffer(buf),
        });
      }
      if (locale === "en" || locale === "zh-Hans") {
        const sheet = await buildContactSheet(bufs, 3, 460);
        await fs.writeFile(path.join(opts.outputDir, `contact-sheet-app-store-ipad-${locale}.png`), sheet);
      }
    }

    // 3. Google Play Android Phone Portrait
    if (opts.platforms.includes("google-play")) {
      const outDir = path.join(opts.outputDir, "google-play", locEntry.googlePlayLocale, "phone-portrait");
      await fs.mkdir(outDir, { recursive: true });
      const bufs = [];
      for (let i = 0; i < FRAME_ORDER.length; i += 1) {
        const frameId = FRAME_ORDER[i];
        const capturePath = await resolveCapture("android-phone-portrait", frameId);
        const bgPath = path.join(ASSETS_DIR, TEMPLATES[frameId].androidBg);
        const buf = await composeGooglePlayFrame({
          bgPath,
          capturePath,
          headline: locEntry.frames[frameId].headline,
          locale,
        });
        const fileName = `0${i + 1}-${frameId}.png`;
        await fs.writeFile(path.join(outDir, fileName), buf);
        bufs.push(buf);
        manifest.artifacts.push({
          platform: "google-play",
          device: "phone-portrait",
          locale: locEntry.googlePlayLocale,
          frameId,
          headline: locEntry.frames[frameId].headline,
          altText: locEntry.frames[frameId].altText,
          file: path.relative(opts.outputDir, path.join(outDir, fileName)),
          width: 1080,
          height: 1920,
          sha256: await sha256Buffer(buf),
        });
      }
      if (locale === "en" || locale === "zh-Hans") {
        const sheet = await buildContactSheet(bufs, 6, 260);
        await fs.writeFile(path.join(opts.outputDir, `contact-sheet-google-play-${locale}.png`), sheet);
      }
    }
    console.log(`Composed locale ${locale}`);
  }

  await fs.writeFile(
    path.join(opts.outputDir, "composition-manifest-2.0.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
  console.log(`Done! Generated ${manifest.artifacts.length} store screenshot PNGs in ${opts.outputDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
