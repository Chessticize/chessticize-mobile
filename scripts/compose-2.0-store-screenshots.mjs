#!/usr/bin/env node
/**
 * Chessticize 2.0 V2 PPO Multi-Locale Store Screenshot Compositor
 *
 * Implements the PR #736 V2 Product Page Optimization visual direction across all 9 locales:
 *  - App Store iPhone 6.9" Portrait (1320 x 2868):
 *      Enlarged bottom-bleed (~82% width) authentic Photo Studio A Titanium iPhone,
 *      crisp optical Dynamic Island, localized category eyebrow pill, and bold 134px headlines.
 *  - App Store iPad 13" Landscape (2752 x 2064):
 *      Enlarged (~80% width) authentic Photo Studio A iPad landscape frame,
 *      localized category eyebrow pill, and bold 112px headlines.
 *  - Google Play Android Phone Portrait (1080 x 1920):
 *      Photographic Studio Samsung Galaxy S26 Ultra Titanium Black hardware frame
 *      (~80.4% width, bottom-bleed, brushed titanium rail + right-side buttons + optical
 *      Infinity-O punch-hole camera), Photo Studio A sky/chess-prop plates, localized
 *      eyebrow pill, and bold 84px headlines.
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
const S26_ULTRA_PLATE_PATH = path.join(
  ASSETS_DIR,
  "galaxy-s26-ultra-studio-plate-v1.jpg"
);
const DUO_CHROME_DIR = path.join(ASSETS_DIR, "apple-duo-chrome");

const DUO_FOLDED_W = 1398;
const DUO_FOLDED_H = 2034;
const DUO_UNFOLDED_W = 2853;
const DUO_UNFOLDED_H = 2007;

// 10-frame chessboard-first iPhone Duo sequence (5 Unfolded 2853x2007 + 5 Folded 1398x2034),
// leading with Arrow Duel, Offline Stockfish Game Review, and Maia Play chessboards before
// Practice, Games Hub, and Spaced Review.
const DUO_10_FRAMES = [
  {
    num: "01",
    mode: "unfolded",
    id: "unfolded-dark-arrow-duel",
    frameId: "dark-arrow-duel",
    plate: "photo-studio-frame-02-ipad-landscape-v2.png",
    customHeadlineKey: "unfold-calculate",
  },
  {
    num: "02",
    mode: "folded",
    id: "folded-dark-arrow-duel",
    frameId: "dark-arrow-duel",
    plate: "photo-studio-background-02-android-phone-v1.png",
  },
  {
    num: "03",
    mode: "unfolded",
    id: "unfolded-game-review",
    frameId: "game-review",
    plate: "photo-studio-frame-16-04-ipad-landscape-v3.png",
  },
  {
    num: "04",
    mode: "folded",
    id: "folded-game-review",
    frameId: "game-review",
    plate: "photo-studio-background-05-android-phone-v1.png",
    customHeadlineKey: "folded-game-review",
  },
  {
    num: "05",
    mode: "unfolded",
    id: "unfolded-maia-play",
    frameId: "maia-play",
    plate: "photo-studio-frame-16-05-ipad-landscape-v3.png",
  },
  {
    num: "06",
    mode: "folded",
    id: "folded-games-hub",
    frameId: "games-hub",
    plate: "photo-studio-background-03-android-phone-v1.png",
  },
  {
    num: "07",
    mode: "unfolded",
    id: "unfolded-practice-home",
    frameId: "practice-home",
    plate: "photo-studio-frame-16-01-ipad-landscape-v3.png",
    customHeadlineKey: "expand-practice",
  },
  {
    num: "08",
    mode: "folded",
    id: "folded-practice-home",
    frameId: "practice-home",
    plate: "photo-studio-background-01-android-phone-v1.png",
  },
  {
    num: "09",
    mode: "unfolded",
    id: "unfolded-review",
    frameId: "review",
    plate: "photo-studio-frame-04-ipad-landscape-v2.png",
    customHeadlineKey: "unfolded-review",
  },
  {
    num: "10",
    mode: "folded",
    id: "folded-review",
    frameId: "review",
    plate: "photo-studio-background-04-android-phone-v1.png",
  },
];

const DUO_EXTRA_HEADLINES = {
  en: {
    "unfold-calculate": "Unfold to Calculate Deeper",
    "expand-practice": "Choose Your Next Run",
    "unfolded-review": "Review Every Miss, Side by Side",
    "folded-game-review": "Jump to Key Moments",
  },
  "zh-Hans": {
    "unfold-calculate": "展开大屏，算路更深",
    "expand-practice": "大屏开启战术训练",
    "unfolded-review": "一眼看清今日待复习",
    "folded-game-review": "直达关键回合复盘",
  },
  "zh-Hant": {
    "unfold-calculate": "展開大螢幕，算路更深",
    "expand-practice": "大螢幕開啟戰術訓練",
    "unfolded-review": "一眼看清今日待複習",
    "folded-game-review": "直達關鍵回合覆盤",
  },
  ja: {
    "unfold-calculate": "開いて深く読む",
    "expand-practice": "大画面でパズル練習",
    "unfolded-review": "今日の復習をひと目で",
    "folded-game-review": "重要な局面をすぐ解析",
  },
  ko: {
    "unfold-calculate": "펼쳐서 더 깊게 수읽기",
    "expand-practice": "큰 화면으로 전술 훈련",
    "unfolded-review": "오늘 복습할 문제를 한눈에",
    "folded-game-review": "핵심 순간 바로 복기",
  },
  es: {
    "unfold-calculate": "Despliega para calcular más",
    "expand-practice": "Elige tu próxima serie",
    "unfolded-review": "Tus repasos del día a la vista",
    "folded-game-review": "Salta a los momentos clave",
  },
  de: {
    "unfold-calculate": "Aufklappen und tiefer rechnen",
    "expand-practice": "Mehr Raum fürs Training",
    "unfolded-review": "Heute zur Wiederholung",
    "folded-game-review": "Schlüsselmomente prüfen",
  },
  fr: {
    "unfold-calculate": "Dépliez pour calculer plus loin",
    "expand-practice": "Choisissez votre prochaine série",
    "unfolded-review": "Vos révisions du jour d'un coup d'œil",
    "folded-game-review": "Analysez les moments clés",
  },
  "pt-BR": {
    "unfold-calculate": "Abra para calcular mais fundo",
    "expand-practice": "Escolha sua próxima série",
    "unfolded-review": "Suas revisões do dia lado a lado",
    "folded-game-review": "Analise os momentos-chave",
  },
};

const FRAME_ORDER = [
  "dark-arrow-duel",
  "game-review",
  "maia-play",
  "games-hub",
  "practice-home",
  "review",
];

// Each 2.0 frame pairs with a distinct Photo Studio A template & clean sky/chess-prop plate.
const TEMPLATES = {
  "practice-home": {
    iphone: "photo-studio-frame-16-01-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-01-ipad-landscape-v3.png",
    cleanPlate: "photo-studio-background-01-android-phone-v1.png",
  },
  "dark-arrow-duel": {
    iphone: "photo-studio-frame-02-iphone-portrait-v2.png",
    ipad: "photo-studio-frame-02-ipad-landscape-v2.png",
    cleanPlate: "photo-studio-background-02-android-phone-v1.png",
  },
  review: {
    iphone: "photo-studio-frame-04-iphone-portrait-v2.png",
    ipad: "photo-studio-frame-04-ipad-landscape-v2.png",
    cleanPlate: "photo-studio-background-04-android-phone-v1.png",
  },
  "games-hub": {
    iphone: "photo-studio-frame-16-03-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-03-ipad-landscape-v3.png",
    cleanPlate: "photo-studio-background-03-android-phone-v1.png",
  },
  "game-review": {
    iphone: "photo-studio-frame-16-04-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-04-ipad-landscape-v3.png",
    cleanPlate: "photo-studio-background-05-android-phone-v1.png",
  },
  "maia-play": {
    iphone: "photo-studio-frame-16-05-iphone-portrait-v3.png",
    ipad: "photo-studio-frame-16-05-ipad-landscape-v3.png",
    cleanPlate: "photo-studio-background-06-android-phone-v1.png",
  },
};

// Localized V2.1 chessboard-first category eyebrow pills for all 9 locales (zero price words per Apple 2.3.7).
const CATEGORY_PILLS = {
  en: {
    "dark-arrow-duel": "ARROW DUEL",
    "game-review": "OFFLINE STOCKFISH",
    "maia-play": "PLAY MAIA OFFLINE",
    "games-hub": "MY GAME PUZZLES",
    "practice-home": "PUZZLE SPRINTS",
    review: "SPACED REVIEW · OFFLINE",
  },
  "zh-Hans": {
    "dark-arrow-duel": "箭头对决",
    "game-review": "离线 Stockfish 复盘",
    "maia-play": "离线 Maia 对弈",
    "games-hub": "我的实战题",
    "practice-home": "战术冲刺",
    review: "定时复习 · 100% 离线",
  },
  "zh-Hant": {
    "dark-arrow-duel": "箭頭對決",
    "game-review": "離線 Stockfish 覆盤",
    "maia-play": "離線 Maia 對弈",
    "games-hub": "我的實戰題",
    "practice-home": "戰術衝刺",
    review: "定時複習 · 100% 離線",
  },
  ja: {
    "dark-arrow-duel": "アローデュエル",
    "game-review": "オフライン Stockfish 解析",
    "maia-play": "オフライン Maia 対局",
    "games-hub": "自分の対局問題",
    "practice-home": "パズルスプリント",
    review: "間隔復習 · オフライン",
  },
  ko: {
    "dark-arrow-duel": "화살표 대결",
    "game-review": "오프라인 Stockfish 복기",
    "maia-play": "오프라인 Maia 대국",
    "games-hub": "내 대국 문제",
    "practice-home": "퍼즐 스프린트",
    review: "예약 복습 · 오프라인",
  },
  es: {
    "dark-arrow-duel": "DUELO DE FLECHAS",
    "game-review": "STOCKFISH SIN CONEXIÓN",
    "maia-play": "JUEGA CONTRA MAIA",
    "games-hub": "MIS PARTIDAS",
    "practice-home": "SPRINTS TÁCTICOS",
    review: "REPASO · SIN CONEXIÓN",
  },
  de: {
    "dark-arrow-duel": "PFEILDUELL",
    "game-review": "OFFLINE STOCKFISH",
    "maia-play": "MAIA OFFLINE",
    "games-hub": "PARTIE-AUFGABEN",
    "practice-home": "TAKTIK-SPRINTS",
    review: "WIEDERHOLUNG · OFFLINE",
  },
  fr: {
    "dark-arrow-duel": "DUEL DE FLÈCHES",
    "game-review": "STOCKFISH HORS LIGNE",
    "maia-play": "MAIA HORS LIGNE",
    "games-hub": "MES PARTIES",
    "practice-home": "SPRINTS TACTIQUES",
    review: "RÉVISION · HORS LIGNE",
  },
  "pt-BR": {
    "dark-arrow-duel": "DUELO DE SETAS",
    "game-review": "STOCKFISH OFFLINE",
    "maia-play": "MAIA OFFLINE",
    "games-hub": "MINHAS PARTIDAS",
    "practice-home": "SPRINTS TÁTICOS",
    review: "REVISÃO · OFFLINE",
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
    platforms: [
      "app-store-iphone",
      "app-store-iphone-duo",
      "app-store-ipad",
      "google-play",
    ],
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--capture-root") opts.captureRoot = path.resolve(argv[++i]);
    else if (arg === "--output-dir") opts.outputDir = path.resolve(argv[++i]);
    else if (arg === "--locales")
      opts.locales = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    else if (arg === "--platforms")
      opts.platforms = argv[++i]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  }
  return opts;
}

function escapeXml(value) {
  return String(value ?? "")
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
      return "-apple-system, SF Pro Display, Helvetica Neue, Arial, sans-serif";
  }
}

function isCjkLocale(locale) {
  return (
    locale === "zh-Hans" ||
    locale === "zh-Hant" ||
    locale === "ja" ||
    locale === "ko"
  );
}

function visualUnits(text) {
  let units = 0;
  for (const ch of Array.from(text)) {
    const cp = ch.codePointAt(0) ?? 0;
    if (
      (cp >= 0x2e80 && cp <= 0x9fff) ||
      (cp >= 0xac00 && cp <= 0xd7af) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xff00 && cp <= 0xffef)
    ) {
      units += 1.04;
    } else if (ch === " ") {
      units += 0.34;
    } else {
      units += 0.62;
    }
  }
  return units;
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
  const mid = Math.ceil(words.length / 2);
  return [words.slice(0, mid).join(" "), words.slice(mid).join(" ")];
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[mid - 1] + sorted[mid]) / 2)
    : sorted[mid];
}

function isDarkPixel(data, idx, threshold) {
  return (
    data[idx] <= threshold &&
    data[idx + 1] <= threshold &&
    data[idx + 2] <= threshold
  );
}

async function largestDarkComponent(sceneBuffer, threshold = 58, minSearchY = 0) {
  const { data, info } = await sharp(sceneBuffer)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let largest = null;

  for (let y = minSearchY; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixel = y * width + x;
      if (visited[pixel] || !isDarkPixel(data, pixel * channels, threshold))
        continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = pixel;
      visited[pixel] = 1;
      const pixels = [];
      let minX = width;
      let maxX = 0;
      let minY = height;
      let maxY = 0;
      while (head < tail) {
        const cur = queue[head++];
        pixels.push(cur);
        const cx = cur % width;
        const cy = (cur - cx) / width;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (
          cx > 0 &&
          !visited[cur - 1] &&
          isDarkPixel(data, (cur - 1) * channels, threshold)
        ) {
          visited[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (
          cx + 1 < width &&
          !visited[cur + 1] &&
          isDarkPixel(data, (cur + 1) * channels, threshold)
        ) {
          visited[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (
          cy > minSearchY &&
          !visited[cur - width] &&
          isDarkPixel(data, (cur - width) * channels, threshold)
        ) {
          visited[cur - width] = 1;
          queue[tail++] = cur - width;
        }
        if (
          cy + 1 < height &&
          !visited[cur + width] &&
          isDarkPixel(data, (cur + width) * channels, threshold)
        ) {
          visited[cur + width] = 1;
          queue[tail++] = cur + width;
        }
      }
      if (!largest || pixels.length > largest.pixels.length) {
        largest = { bounds: { minX, maxX, minY, maxY }, pixels };
      }
    }
  }
  if (!largest) throw new Error("Could not find dark bezel component");
  return { ...largest, width, height };
}

function findScreenRect(component) {
  const member = new Uint8Array(component.width * component.height);
  for (const p of component.pixels) member[p] = 1;
  const { minX, maxX, minY, maxY } = component.bounds;
  const innerLefts = [];
  const innerRights = [];
  const rowStart = Math.round(minY + (maxY - minY) * 0.32);
  const rowEnd = Math.round(minY + (maxY - minY) * 0.68);
  const midX = (minX + maxX) / 2;
  for (let y = rowStart; y <= rowEnd; y += 3) {
    let il = null;
    let ir = null;
    for (let x = minX; x <= maxX; x += 1) {
      if (!member[y * component.width + x]) continue;
      if (x < midX) il = x + 1;
      else if (ir === null) ir = x - 1;
    }
    if (il !== null && ir !== null) {
      innerLefts.push(il);
      innerRights.push(ir);
    }
  }
  const innerTops = [];
  const innerBottoms = [];
  const colStart = Math.round(minX + (maxX - minX) * 0.32);
  const colEnd = Math.round(minX + (maxX - minX) * 0.68);
  const midY = (minY + maxY) / 2;
  for (let x = colStart; x <= colEnd; x += 3) {
    let it = null;
    let ib = null;
    for (let y = minY; y <= maxY; y += 1) {
      if (!member[y * component.width + x]) continue;
      if (y < midY) it = y + 1;
      else if (ib === null) ib = y - 1;
    }
    if (it !== null && ib !== null) {
      innerTops.push(it);
      innerBottoms.push(ib);
    }
  }
  const left = median(innerLefts);
  const right = median(innerRights);
  const top = median(innerTops);
  const bottom = median(innerBottoms);
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

function buildExactScreenMask(
  component,
  screenRect,
  barrierDilation = 1,
  bleedOut = 0
) {
  const { width, height } = component;
  const barrier = new Uint8Array(width * height);
  for (const p of component.pixels) {
    const x = p % width;
    const y = (p - x) / width;
    for (let oy = -barrierDilation; oy <= barrierDilation; oy += 1) {
      for (let ox = -barrierDilation; ox <= barrierDilation; ox += 1) {
        const nx = x + ox;
        const ny = y + oy;
        if (nx >= 0 && nx < width && ny >= 0 && ny < height) {
          barrier[ny * width + nx] = 1;
        }
      }
    }
  }
  let filled = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  const seed =
    Math.round(screenRect.top + screenRect.height / 2) * width +
    Math.round(screenRect.left + screenRect.width / 2);
  queue[tail++] = seed;
  filled[seed] = 1;
  const { minX, maxX, minY, maxY } = component.bounds;
  while (head < tail) {
    const cur = queue[head++];
    const x = cur % width;
    const y = (cur - x) / width;
    if (x > minX && !filled[cur - 1] && !barrier[cur - 1]) {
      filled[cur - 1] = 1;
      queue[tail++] = cur - 1;
    }
    if (x < maxX && !filled[cur + 1] && !barrier[cur + 1]) {
      filled[cur + 1] = 1;
      queue[tail++] = cur + 1;
    }
    if (y > minY && !filled[cur - width] && !barrier[cur - width]) {
      filled[cur - width] = 1;
      queue[tail++] = cur - width;
    }
    if (y < maxY && !filled[cur + width] && !barrier[cur + width]) {
      filled[cur + width] = 1;
      queue[tail++] = cur + width;
    }
  }
  for (let b = 0; b < bleedOut; b += 1) {
    const next = new Uint8Array(filled);
    for (let i = 0; i < width * height; i += 1) {
      if (!filled[i]) continue;
      const x = i % width;
      const y = (i - x) / width;
      if (x > 0) next[i - 1] = 1;
      if (x + 1 < width) next[i + 1] = 1;
      if (y > 0) next[i - width] = 1;
      if (y + 1 < height) next[i + width] = 1;
    }
    filled = next;
  }
  const rgba = Buffer.alloc(width * height * 4, 255);
  for (let i = 0; i < width * height; i += 1) {
    rgba[i * 4 + 3] = filled[i] ? 255 : 0;
  }
  return { buffer: rgba, filled, width, height, channels: 4 };
}

function transformRect(rect, crop, target) {
  const sx = target.width / crop.width;
  const sy = target.height / crop.height;
  return {
    left: Math.round((rect.left - crop.left) * sx),
    top: Math.round((rect.top - crop.top) * sy),
    width: Math.round(rect.width * sx),
    height: Math.round(rect.height * sy),
  };
}

/**
 * Prepare reusable Photographic Samsung Galaxy S26 Ultra layers from studio plate:
 *  - shadowPng: exterior studio shadow (multiply blend, zero white halo)
 *  - bezelPng: 3D brushed titanium rail + right-side Volume/Power keys + piano-black inner bezel
 *  - screenMaskPng: exact flood-filled inner display mask dilated under bezel edge
 */
async function preparePhotographicS26UltraTemplate() {
  const plateBuf = await fs.readFile(S26_ULTRA_PLATE_PATH);
  const { data, info } = await sharp(plateBuf)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;

  const darkComp = await largestDarkComponent(plateBuf, 65, 0);
  const screenRect = findScreenRect(darkComp);
  const whiteCoreComp = await largestDarkComponent(plateBuf, 248, 0);
  const innerPureWhite = buildExactScreenMask(whiteCoreComp, screenRect, 0, 0);
  const screenUnderlayMask = buildExactScreenMask(darkComp, screenRect, 0, 5);

  const ext = new Uint8Array(width * height);
  const q = new Int32Array(width * height);
  let head = 0;
  let tail = 0;
  q[tail++] = 0;
  ext[0] = 1;
  while (head < tail) {
    const cur = q[head++];
    const x = cur % width;
    const y = (cur - x) / width;
    const nbs = [
      x > 0 ? cur - 1 : -1,
      x + 1 < width ? cur + 1 : -1,
      y > 0 ? cur - width : -1,
      y + 1 < height ? cur + width : -1,
    ];
    for (const nb of nbs) {
      if (nb < 0 || ext[nb]) continue;
      const idx = nb * channels;
      const lum = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
      if (lum > 238) {
        ext[nb] = 1;
        q[tail++] = nb;
      }
    }
  }

  const nearExt = new Uint8Array(width * height);
  const nearInner = new Uint8Array(width * height);
  for (let y = 6; y < height - 6; y += 1) {
    for (let x = 6; x < width - 6; x += 1) {
      const i = y * width + x;
      if (!ext[i]) {
        for (let oy = -2; oy <= 2; oy += 1) {
          for (let ox = -2; ox <= 2; ox += 1) {
            if (ext[(y + oy) * width + (x + ox)]) nearExt[i] = 1;
          }
        }
      }
      if (!innerPureWhite.filled[i]) {
        for (let oy = -5; oy <= 5; oy += 1) {
          for (let ox = -5; ox <= 5; ox += 1) {
            if (innerPureWhite.filled[(y + oy) * width + (x + ox)]) {
              nearInner[i] = 1;
              break;
            }
          }
          if (nearInner[i]) break;
        }
      }
    }
  }

  const bezelRgba = Buffer.alloc(width * height * 4, 0);
  const shadowRgb = Buffer.alloc(width * height * 3, 255);

  for (let i = 0; i < width * height; i += 1) {
    const r = data[i * channels];
    const g = data[i * channels + 1];
    const b = data[i * channels + 2];
    const lum = (r + g + b) / 3;

    if (ext[i]) {
      const s = lum >= 250 ? 255 : Math.round(255 - (250 - lum) * 0.85);
      shadowRgb[i * 3] = s;
      shadowRgb[i * 3 + 1] = s;
      shadowRgb[i * 3 + 2] = Math.min(255, s + 2);
      continue;
    }
    if (innerPureWhite.filled[i]) continue;

    let alpha = 255;
    let outR = r;
    let outG = g;
    let outB = b;

    if (nearExt[i] && lum > 175) {
      const a = Math.max(0, Math.min(1, (246 - lum) / 72));
      alpha = Math.round(a * 255);
      if (a > 0.05) {
        outR = Math.max(0, Math.min(255, Math.round((r - (1 - a) * 255) / a)));
        outG = Math.max(0, Math.min(255, Math.round((g - (1 - a) * 255) / a)));
        outB = Math.max(0, Math.min(255, Math.round((b - (1 - a) * 255) / a)));
      }
    } else if (nearInner[i]) {
      const a = Math.max(0, Math.min(1, (250 - lum) / 238));
      alpha = Math.round(a * 255);
      outR = 5;
      outG = 7;
      outB = 10;
    }

    bezelRgba[i * 4] = outR;
    bezelRgba[i * 4 + 1] = outG;
    bezelRgba[i * 4 + 2] = outB;
    bezelRgba[i * 4 + 3] = alpha;
  }

  return {
    width,
    height,
    screenRect,
    bezelPng: await sharp(bezelRgba, {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer(),
    shadowPng: await sharp(shadowRgb, {
      raw: { width, height, channels: 3 },
    })
      .png()
      .toBuffer(),
    screenMaskPng: await sharp(screenUnderlayMask.buffer, {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer(),
  };
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Paint every pixel inside the template's detected screen opening (dilated into
 * the dark bezel) to pure dark glass (#050608) before scaling/compositing.
 * This eliminates the anti-aliased light-screen halo ("white dots") that
 * otherwise bleeds around dark-mode screenshots along curved inner corners.
 */
async function darkenTemplateScreenOpening(sceneBuf, backingFilled) {
  const { data, info } = await sharp(sceneBuf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const out = Buffer.from(data);
  const { width, height, channels } = info;
  for (let i = 0; i < width * height; i += 1) {
    if (!backingFilled[i]) continue;
    const o = i * channels;
    out[o] = 5;
    out[o + 1] = 6;
    out[o + 2] = 8;
    out[o + 3] = 255;
  }
  return sharp(out, { raw: { width, height, channels } }).png().toBuffer();
}

/**
 * Pre-prepare enlarged bottom-bleed Photo Studio A Titanium iPhone template (PR #736 geometry).
 */
async function prepareZoomedIOSFrameTemplate(iphoneTemplatePath, cleanPlatePath) {
  const target = { width: 1320, height: 2868 };
  const rawSceneBuf = await fs.readFile(iphoneTemplatePath);
  const component = await largestDarkComponent(rawSceneBuf, 58, 422);
  const skyCoverH = component.bounds.minY + 2;

  const skyFeatherMask = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="853" height="${skyCoverH}">
      <defs>
        <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#fff" stop-opacity="1"/>
          <stop offset="96%" stop-color="#fff" stop-opacity="1"/>
          <stop offset="100%" stop-color="#fff" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <rect width="853" height="${skyCoverH}" fill="url(#fade)"/>
    </svg>`
  );
  const skyPatch = await sharp(cleanPlatePath)
    .extract({ left: 0, top: 0, width: 853, height: skyCoverH })
    .composite([{ input: skyFeatherMask, blend: "dest-in" }])
    .png()
    .toBuffer();

  const cleanPhotoScene853Raw = await sharp(rawSceneBuf)
    .composite([{ input: skyPatch, left: 0, top: 0 }])
    .png()
    .toBuffer();

  const detectedScreen = findScreenRect(component);
  // Pre-erase the original light template opening (+3px into dark bezel) to #050608
  // so zero bright anti-aliased template pixels can ever bleed around dark-mode screens.
  const darkBackingMask = buildExactScreenMask(component, detectedScreen, 0, 3);
  const cleanPhotoScene853 = await darkenTemplateScreenOpening(
    cleanPhotoScene853Raw,
    darkBackingMask.filled
  );
  // Expand composite screen mask 1px into the dark bezel (no inward barrierMargin gap).
  const exactMask = buildExactScreenMask(component, detectedScreen, 0, 1);

  // Pad top sky by 180px so crop window pushes Titanium iPhone lower (~82% width, bottom-bleed!)
  const skyTopPad = 180;
  const topStrip = await sharp(cleanPlatePath)
    .extract({ left: 0, top: 0, width: 853, height: skyTopPad })
    .png()
    .toBuffer();

  const paddedSceneH = 1844 + skyTopPad;
  const paddedScene853 = await sharp({
    create: {
      width: 853,
      height: paddedSceneH,
      channels: 3,
      background: "#F5F8FD",
    },
  })
    .composite([
      { input: topStrip, left: 0, top: 0 },
      { input: cleanPhotoScene853, left: 0, top: skyTopPad },
    ])
    .png()
    .toBuffer();

  const paddedMaskBuf = Buffer.alloc(853 * paddedSceneH * 4, 0);
  exactMask.buffer.copy(paddedMaskBuf, skyTopPad * 853 * 4);

  const expectedAspect = 1320 / 2868;
  const normW = Math.round(detectedScreen.height * expectedAspect);
  const paddedScreenRect = {
    ...detectedScreen,
    left: Math.round(detectedScreen.left + (detectedScreen.width - normW) / 2),
    width: normW,
    top: detectedScreen.top + skyTopPad,
  };

  const phoneCenterX = Math.round(
    (component.bounds.minX + component.bounds.maxX) / 2
  );
  const cropW = 626;
  const cropH = 1360;
  const cropTop = Math.max(0, Math.round(paddedScreenRect.top - 475));
  const crop = {
    left: Math.max(0, Math.min(853 - cropW, Math.round(phoneCenterX - cropW / 2))),
    top: cropTop,
    width: cropW,
    height: cropH,
  };

  const outputScreen = transformRect(paddedScreenRect, crop, target);
  const outputBezelTop = Math.round(
    (component.bounds.minY + skyTopPad - crop.top) * (target.height / crop.height)
  );

  const [scene1320, resizedMask] = await Promise.all([
    sharp(paddedScene853)
      .extract(crop)
      .resize(target.width, target.height, {
        fit: "fill",
        kernel: sharp.kernel.lanczos3,
      })
      .png()
      .toBuffer(),
    sharp(paddedMaskBuf, {
      raw: { width: 853, height: paddedSceneH, channels: 4 },
    })
      .extract(crop)
      .resize(target.width, target.height, {
        fit: "fill",
        kernel: sharp.kernel.lanczos3,
      })
      .png()
      .toBuffer(),
  ]);

  return { scene1320, resizedMask, outputScreen, outputBezelTop, target };
}

/**
 * Pre-prepare enlarged Photo Studio A iPad 13" landscape template (~80% width, matching V2 PPO style).
 */
async function prepareZoomedIPadTemplate(ipadTemplatePath) {
  const target = { width: 2752, height: 2064 };
  const rawBuf = await fs.readFile(ipadTemplatePath);
  const { data, info } = await sharp(rawBuf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const w = info.width;
  const h = info.height;
  const ch = info.channels;

  const component = await largestDarkComponent(rawBuf, 58, Math.round(h * 0.14));
  const detectedScreen = findScreenRect(component);
  const darkBackingMask = buildExactScreenMask(component, detectedScreen, 0, 3);
  const exactMask = buildExactScreenMask(component, detectedScreen, 0, 1);

  // Seamlessly erase baked-in English header above iPad bezel.
  const cleanTopY = 8;
  const cleanBottomY = Math.max(cleanTopY + 24, component.bounds.minY - 12);
  const cleanedData = Buffer.from(data);
  for (let x = 0; x < w; x += 1) {
    const topOff = (cleanTopY * w + x) * ch;
    const botOff = (cleanBottomY * w + x) * ch;
    const r0 = data[topOff];
    const g0 = data[topOff + 1];
    const b0 = data[topOff + 2];
    const r1 = data[botOff];
    const g1 = data[botOff + 1];
    const b1 = data[botOff + 2];
    for (let y = 0; y <= cleanBottomY; y += 1) {
      const t = y <= cleanTopY ? 0 : (y - cleanTopY) / (cleanBottomY - cleanTopY);
      const o = (y * w + x) * ch;
      cleanedData[o] = Math.round(r0 + (r1 - r0) * t);
      cleanedData[o + 1] = Math.round(g0 + (g1 - g0) * t);
      cleanedData[o + 2] = Math.round(b0 + (b1 - b0) * t);
      cleanedData[o + 3] = 255;
    }
  }
  const cleanSceneRaw = await sharp(cleanedData, {
    raw: { width: w, height: h, channels: ch },
  })
    .png()
    .toBuffer();
  const cleanScene = await darkenTemplateScreenOpening(
    cleanSceneRaw,
    darkBackingMask.filled
  );

  // Pad top sky slightly so zoom-crop enlarges the iPad to ~80% canvas width while keeping full screen visible!
  const skyTopPad = 140;
  const topStrip = await sharp(cleanScene)
    .extract({ left: 0, top: 0, width: w, height: Math.min(skyTopPad, cleanBottomY) })
    .resize(w, skyTopPad, { fit: "fill" })
    .png()
    .toBuffer();

  const paddedH = h + skyTopPad;
  const paddedScene = await sharp({
    create: { width: w, height: paddedH, channels: 3, background: "#F5F8FD" },
  })
    .composite([
      { input: topStrip, left: 0, top: 0 },
      { input: cleanScene, left: 0, top: skyTopPad },
    ])
    .png()
    .toBuffer();

  const paddedMaskBuf = Buffer.alloc(w * paddedH * 4, 0);
  exactMask.buffer.copy(paddedMaskBuf, skyTopPad * w * 4);

  const paddedScreenRect = {
    ...detectedScreen,
    top: detectedScreen.top + skyTopPad,
  };
  const ipadW = component.bounds.maxX - component.bounds.minX + 1;
  const ipadCenterX = Math.round(
    (component.bounds.minX + component.bounds.maxX) / 2
  );
  // Target iPad width = 79% of canvas -> cropW = ipadW / 0.79, 4:3 cropH
  const cropW = Math.min(w, Math.round(ipadW / 0.79));
  const cropH = Math.round(cropW * (target.height / target.width));
  // Position iPad so its bottom bezel sits ~24px above bottom edge (full iPad screen visible, 1.5x larger!)
  const ipadBottomPadded = component.bounds.maxY + skyTopPad;
  const desiredBottomInCrop = Math.round(cropH * 0.985);
  const cropTop = Math.max(
    0,
    Math.min(paddedH - cropH, ipadBottomPadded - desiredBottomInCrop)
  );
  const crop = {
    left: Math.max(0, Math.min(w - cropW, Math.round(ipadCenterX - cropW / 2))),
    top: cropTop,
    width: cropW,
    height: cropH,
  };

  const outputScreen = transformRect(paddedScreenRect, crop, target);
  const outputBezelTop = Math.round(
    (component.bounds.minY + skyTopPad - crop.top) * (target.height / crop.height)
  );

  const [scene2752, resizedMask] = await Promise.all([
    sharp(paddedScene)
      .extract(crop)
      .resize(target.width, target.height, {
        fit: "fill",
        kernel: sharp.kernel.lanczos3,
      })
      .png()
      .toBuffer(),
    sharp(paddedMaskBuf, {
      raw: { width: w, height: paddedH, channels: 4 },
    })
      .extract(crop)
      .resize(target.width, target.height, {
        fit: "fill",
        kernel: sharp.kernel.lanczos3,
      })
      .png()
      .toBuffer(),
  ]);

  return { scene2752, resizedMask, outputScreen, outputBezelTop, target };
}

function buildV2HeaderSvg({
  canvasWidth,
  headerHeight,
  pillText,
  headline,
  locale,
  pillFont,
  pillH,
  pillPadX,
  baseTitleFont,
  maxCharsPerLine,
  maxLines,
  addTopSkyVeil = false,
}) {
  const fontFamily = fontFamilyForLocale(locale);
  const isCjk = isCjkLocale(locale);
  const lines = wrapHeadline(headline, locale, maxCharsPerLine, maxLines);

  // Measure pill width cleanly for both Latin and CJK scripts
  const pillUnits = visualUnits(pillText);
  const pillLetterSpacing = isCjk ? 1.4 : 2.2;
  const pillW = Math.min(
    Math.round(canvasWidth * 0.78),
    Math.round(
      pillUnits * pillFont +
        Math.max(0, Array.from(pillText).length - 1) * pillLetterSpacing +
        pillPadX * 2
    )
  );
  const pillX = Math.round((canvasWidth - pillW) / 2);

  // Fit headline cleanly within 88% of canvas width
  const maxUnits = Math.max(...lines.map((l) => visualUnits(l)));
  const maxTextW = canvasWidth * 0.88;
  const titleFont = Math.min(
    baseTitleFont,
    Math.floor(maxTextW / Math.max(1, maxUnits))
  );
  const titleLine = Math.round(titleFont * (isCjk ? 1.22 : 1.11));
  const titleLetterSpacing = isCjk ? "0" : `${(-titleFont * 0.025).toFixed(1)}`;

  const pillToTitleGap = Math.round(titleFont * (lines.length === 1 ? 0.56 : 0.42));
  const titleBlockH = titleFont + (lines.length - 1) * titleLine;
  const totalContentH = pillH + pillToTitleGap + titleBlockH;
  const pillY = Math.max(
    Math.round(pillH * 0.55),
    Math.round((headerHeight - totalContentH) / 2)
  );
  const titleY1 = Math.round(pillY + pillH + pillToTitleGap + titleFont * 0.84);

  const veil = addTopSkyVeil
    ? `<defs>
        <linearGradient id="topSkyVeil" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#F7FAFE" stop-opacity="0.90"/>
          <stop offset="72%" stop-color="#F7FAFE" stop-opacity="0.38"/>
          <stop offset="100%" stop-color="#F7FAFE" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <rect width="${canvasWidth}" height="${headerHeight}" fill="url(#topSkyVeil)"/>`
    : "";

  const strokeW = canvasWidth >= 1300 ? 2.5 : 2;
  const titleNodes = lines
    .map(
      (line, idx) =>
        `<text x="${canvasWidth / 2}" y="${titleY1 + idx * titleLine}" text-anchor="middle"
              font-family="${escapeXml(fontFamily)}"
              font-size="${titleFont}" font-weight="800" letter-spacing="${titleLetterSpacing}" fill="#071226">${escapeXml(line)}</text>`
    )
    .join("\n");

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasWidth}" height="${headerHeight}">
      ${veil}
      <rect x="${pillX}" y="${pillY}" width="${pillW}" height="${pillH}" rx="${Math.round(pillH / 2)}" fill="#E0EEFF" stroke="#B8D8FF" stroke-width="${strokeW}"/>
      <text x="${canvasWidth / 2}" y="${Math.round(pillY + pillH * (isCjk ? 0.65 : 0.67))}" text-anchor="middle"
            font-family="${escapeXml(fontFamily)}"
            font-size="${pillFont}" font-weight="800" letter-spacing="${pillLetterSpacing}" fill="#005CE6">${escapeXml(pillText)}</text>
      ${titleNodes}
    </svg>`
  );
}

async function composeV2IOSFrame({ template, capturePath, pillText, headline, locale }) {
  const { scene1320, resizedMask, outputScreen, outputBezelTop, target } = template;

  const screenResized = await sharp(capturePath)
    .resize(outputScreen.width, outputScreen.height, {
      fit: "fill",
      kernel: sharp.kernel.lanczos3,
    })
    .png()
    .toBuffer();

  const visibleH = Math.min(outputScreen.height, target.height - outputScreen.top);
  const croppedScreen = await sharp(screenResized)
    .extract({ left: 0, top: 0, width: outputScreen.width, height: visibleH })
    .png()
    .toBuffer();

  const screenLayer = await sharp({
    create: {
      width: target.width,
      height: target.height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: croppedScreen, left: outputScreen.left, top: outputScreen.top }])
    .png()
    .toBuffer();

  const maskedScreen = await sharp(screenLayer)
    .composite([{ input: resizedMask, blend: "dest-in" }])
    .png()
    .toBuffer();

  const diW = Math.round(outputScreen.width * 0.292);
  const diH = Math.round(outputScreen.width * 0.078);
  const diLeft = Math.round(outputScreen.left + (outputScreen.width - diW) / 2);
  const diTop = Math.round(outputScreen.top + outputScreen.width * 0.036);
  const lensX = Math.round(diW * 0.8);
  const lensY = Math.round(diH * 0.5);
  const lensR = Math.round(diH * 0.22);
  const diSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${diW}" height="${diH}">
      <rect width="100%" height="100%" rx="${Math.round(diH / 2)}" fill="#030406"/>
      <circle cx="${lensX}" cy="${lensY}" r="${lensR}" fill="#0B1526"/>
      <circle cx="${lensX - 2}" cy="${lensY - 2}" r="${Math.max(2, Math.round(lensR * 0.35))}" fill="#2E5B9E" opacity="0.55"/>
    </svg>`
  );

  const headerHeight = Math.max(520, outputBezelTop - 24);
  const headerSvg = buildV2HeaderSvg({
    canvasWidth: target.width,
    headerHeight,
    pillText,
    headline,
    locale,
    pillFont: 38,
    pillH: 76,
    pillPadX: 42,
    baseTitleFont: 132,
    maxCharsPerLine: 15,
    maxLines: 2,
    addTopSkyVeil: false,
  });

  return sharp(scene1320)
    .composite([
      { input: maskedScreen, left: 0, top: 0 },
      { input: diSvg, left: diLeft, top: diTop },
      { input: headerSvg, left: 0, top: 0 },
    ])
    .removeAlpha()
    .png({ adaptiveFiltering: false, compressionLevel: 9 })
    .toBuffer();
}

async function composeV2IPadFrame({ template, capturePath, pillText, headline, locale }) {
  const { scene2752, resizedMask, outputScreen, outputBezelTop, target } = template;

  const screenResized = await sharp(capturePath)
    .resize(outputScreen.width, outputScreen.height, {
      fit: "cover",
      position: "top",
      kernel: sharp.kernel.lanczos3,
    })
    .png()
    .toBuffer();

  const visibleH = Math.min(outputScreen.height, target.height - outputScreen.top);
  const croppedScreen = await sharp(screenResized)
    .extract({ left: 0, top: 0, width: outputScreen.width, height: visibleH })
    .png()
    .toBuffer();

  const screenLayer = await sharp({
    create: {
      width: target.width,
      height: target.height,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: croppedScreen, left: outputScreen.left, top: outputScreen.top }])
    .png()
    .toBuffer();

  const maskedScreen = await sharp(screenLayer)
    .composite([{ input: resizedMask, blend: "dest-in" }])
    .png()
    .toBuffer();

  const headerHeight = Math.max(260, outputBezelTop - 16);
  const headerSvg = buildV2HeaderSvg({
    canvasWidth: target.width,
    headerHeight,
    pillText,
    headline,
    locale,
    pillFont: 34,
    pillH: 66,
    pillPadX: 38,
    baseTitleFont: 112,
    maxCharsPerLine: 34,
    maxLines: 1,
    addTopSkyVeil: false,
  });

  return sharp(scene2752)
    .composite([
      { input: maskedScreen, left: 0, top: 0 },
      { input: headerSvg, left: 0, top: 0 },
    ])
    .removeAlpha()
    .png({ adaptiveFiltering: false, compressionLevel: 9 })
    .toBuffer();
}

async function composeV2GooglePlayFrame({
  cleanPlatePath,
  s26Template,
  capturePath,
  pillText,
  headline,
  locale,
}) {
  const W = 1080;
  const H = 1920;

  const bgBuf = await sharp(cleanPlatePath)
    .resize(W, H, { fit: "cover", position: "centre", kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();

  const screenBuf = await fs.readFile(capturePath);
  const screenMeta = await sharp(screenBuf).metadata();

  // Scale S26 Ultra so inner screen width = 812px (outer Titanium frame ≈ 868px = 80.4% of 1080px!)
  const targetScreenW = 812;
  const scale = targetScreenW / s26Template.screenRect.width;
  const scaledPlateW = Math.round(s26Template.width * scale);
  const scaledPlateH = Math.round(s26Template.height * scale);

  const scaledScreenLeftInPlate = Math.round(s26Template.screenRect.left * scale);
  const scaledScreenTopInPlate = Math.round(s26Template.screenRect.top * scale);
  const scaledScreenW = Math.round(s26Template.screenRect.width * scale);
  const scaledScreenH = Math.round(
    (scaledScreenW * (screenMeta.height ?? 2400)) / (screenMeta.width ?? 1080)
  );

  const screenLeftOnCanvas = Math.round((W - scaledScreenW) / 2);
  const screenTopOnCanvas = 466; // Pushes S26 Ultra lower -> huge screen area, bottom-bleed!

  const plateLeftOnCanvas = screenLeftOnCanvas - scaledScreenLeftInPlate;
  const plateTopOnCanvas = screenTopOnCanvas - scaledScreenTopInPlate;

  const [scaledBezel, scaledShadow, scaledMask, resizedScreen] = await Promise.all([
    sharp(s26Template.bezelPng)
      .resize(scaledPlateW, scaledPlateH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer(),
    sharp(s26Template.shadowPng)
      .resize(scaledPlateW, scaledPlateH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer(),
    sharp(s26Template.screenMaskPng)
      .resize(scaledPlateW, scaledPlateH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer(),
    sharp(screenBuf)
      .resize(scaledScreenW, scaledScreenH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
      .png()
      .toBuffer(),
  ]);

  const cropLeft = plateLeftOnCanvas < 0 ? -plateLeftOnCanvas : 0;
  const cropTop = plateTopOnCanvas < 0 ? -plateTopOnCanvas : 0;
  const pasteLeft = Math.max(0, plateLeftOnCanvas);
  const pasteTop = Math.max(0, plateTopOnCanvas);
  const pasteW = Math.min(scaledPlateW - cropLeft, W - pasteLeft);
  const pasteH = Math.min(scaledPlateH - cropTop, H - pasteTop);

  const [shadowCrop, maskCrop, bezelCrop] = await Promise.all([
    sharp(scaledShadow)
      .extract({ left: cropLeft, top: cropTop, width: pasteW, height: pasteH })
      .png()
      .toBuffer(),
    sharp(scaledMask)
      .extract({ left: cropLeft, top: cropTop, width: pasteW, height: pasteH })
      .png()
      .toBuffer(),
    sharp(scaledBezel)
      .extract({ left: cropLeft, top: cropTop, width: pasteW, height: pasteH })
      .png()
      .toBuffer(),
  ]);

  const shadowCanvas = await sharp({
    create: { width: W, height: H, channels: 3, background: "#FFFFFF" },
  })
    .composite([{ input: shadowCrop, left: pasteLeft, top: pasteTop }])
    .png()
    .toBuffer();

  const maskCanvas = await sharp({
    create: {
      width: W,
      height: H,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: maskCrop, left: pasteLeft, top: pasteTop }])
    .png()
    .toBuffer();

  const bezelCanvas = await sharp({
    create: {
      width: W,
      height: H,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: bezelCrop, left: pasteLeft, top: pasteTop }])
    .png()
    .toBuffer();

  const visibleScreenH = Math.min(scaledScreenH, H - screenTopOnCanvas);
  const croppedScreen = await sharp(resizedScreen)
    .extract({ left: 0, top: 0, width: scaledScreenW, height: visibleScreenH })
    .png()
    .toBuffer();

  const screenCanvas = await sharp({
    create: {
      width: W,
      height: H,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: croppedScreen, left: screenLeftOnCanvas, top: screenTopOnCanvas }])
    .png()
    .toBuffer();

  const maskedScreen = await sharp(screenCanvas)
    .composite([{ input: maskCanvas, blend: "dest-in" }])
    .png()
    .toBuffer();

  // Optical Infinity-O Front Camera Punch-Hole (never Dynamic Island!)
  const camR = Math.round(scaledScreenW * 0.0145);
  const camSize = camR * 2 + 4;
  const camLeft = Math.round(W / 2 - camSize / 2);
  const camTop = Math.round(screenTopOnCanvas + scaledScreenW * 0.026 - camSize / 2);
  const camSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${camSize}" height="${camSize}">
      <circle cx="${camSize / 2}" cy="${camSize / 2}" r="${camR}" fill="#040508"/>
      <circle cx="${camSize / 2}" cy="${camSize / 2}" r="${Math.round(camR * 0.62)}" fill="#0C172B"/>
      <circle cx="${camSize / 2 - 2}" cy="${camSize / 2 - 2}" r="${Math.max(1.8, camR * 0.24)}" fill="#3B6CB7" opacity="0.58"/>
    </svg>`
  );

  const headerSvg = buildV2HeaderSvg({
    canvasWidth: W,
    headerHeight: 432,
    pillText,
    headline,
    locale,
    pillFont: 27,
    pillH: 52,
    pillPadX: 30,
    baseTitleFont: 84,
    maxCharsPerLine: 16,
    maxLines: 2,
    addTopSkyVeil: true,
  });

  return sharp(bgBuf)
    .composite([
      { input: shadowCanvas, left: 0, top: 0, blend: "multiply" },
      { input: maskedScreen, left: 0, top: 0 },
      { input: bezelCanvas, left: 0, top: 0 },
      { input: camSvg, left: camLeft, top: camTop },
      { input: headerSvg, left: 0, top: 0 },
    ])
    .removeAlpha()
    .png({ adaptiveFiltering: false, compressionLevel: 9 })
    .toBuffer();
}

/**
 * Enhance Apple's official phone15 Folded iPhone Duo chrome with Natural/Space Titanium
 * book-spine hinge shading, perimeter rail, and brushed side buttons.
 */
async function buildFoldedDuoTemplate() {
  const { data, info } = await sharp(
    path.join(DUO_CHROME_DIR, "phone15-composite-3x.png")
  )
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const enhanced = Buffer.from(data);
  const w = info.width;
  const h = info.height;

  for (let y = 0; y < h; y += 1) {
    const vHighlight = 0.85 + 0.3 * Math.sin((y / h) * Math.PI);
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      if (enhanced[idx + 3] < 10) continue;
      const r = enhanced[idx];
      const lum = (enhanced[idx] + enhanced[idx + 1] + enhanced[idx + 2]) / 3;

      if (x <= 51 && r >= 28) {
        if (x >= 3 && x <= 5) {
          enhanced[idx] = 166;
          enhanced[idx + 1] = 171;
          enhanced[idx + 2] = 180;
        } else if (x >= 6 && x <= 34) {
          const dist = Math.abs(x - 20) / 14.5;
          const cyl = Math.max(0, 1 - dist * dist);
          const isHingeCap = y < 44 || y > h - 44;
          const base = isHingeCap ? 98 : 66 + 56 * cyl;
          const v = Math.min(220, Math.round(base * vHighlight));
          enhanced[idx] = v;
          enhanced[idx + 1] = Math.min(224, v + 3);
          enhanced[idx + 2] = Math.min(232, v + 9);
        } else if (x >= 35 && x <= 39) {
          const v = x <= 36 ? 26 : 142;
          enhanced[idx] = v;
          enhanced[idx + 1] = v + (x > 36 ? 4 : 0);
          enhanced[idx + 2] = v + (x > 36 ? 10 : 2);
        } else {
          const v = Math.min(185, Math.round(86 * vHighlight));
          enhanced[idx] = v;
          enhanced[idx + 1] = v + 2;
          enhanced[idx + 2] = v + 6;
        }
      } else {
        // Continuous ramp from dark inner glass to brushed titanium rail (no hard threshold speckles).
        const t = smoothstep(22, 62, lum);
        const boost = r >= 100 ? 48 : 54;
        const litR = Math.min(200, enhanced[idx] + boost);
        const litG = Math.min(204, enhanced[idx + 1] + boost + 2);
        const litB = Math.min(212, enhanced[idx + 2] + boost + 7);
        enhanced[idx] = Math.round(8 + (litR - 8) * t);
        enhanced[idx + 1] = Math.round(10 + (litG - 10) * t);
        enhanced[idx + 2] = Math.round(13 + (litB - 13) * t);
      }
    }
  }

  const padW = 1560;
  const padH = 2140;
  const offX = 12;
  const offY = 14;

  const baseBody = await sharp(enhanced, {
    raw: { width: w, height: h, channels: 4 },
  })
    .png()
    .toBuffer();
  const volBtn = await sharp(path.join(DUO_CHROME_DIR, "phone15-vol-btn-3x.png"))
    .modulate({ brightness: 1.55 })
    .png()
    .toBuffer();
  const powerBtn = await sharp(
    path.join(DUO_CHROME_DIR, "phone15-power-btn-3x.png")
  )
    .modulate({ brightness: 1.55 })
    .png()
    .toBuffer();

  const hingeCapSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${padW}" height="${padH}">
      <rect x="${offX + 10}" y="${offY + 2}" width="28" height="6" rx="2.5" fill="#9AA2AE" fill-opacity="0.82"/>
      <rect x="${offX + 10}" y="${offY + h - 8}" width="28" height="6" rx="2.5" fill="#8A929E" fill-opacity="0.78"/>
      <line x1="${offX + 37}" y1="${offY + 6}" x2="${offX + 37}" y2="${offY + h - 6}" stroke="#121418" stroke-width="2" stroke-opacity="0.78"/>
      <rect x="${offX + 1497}" y="${offY + 188}" width="17" height="4" fill="#3B414B" fill-opacity="0.75"/>
      <rect x="${offX + 1497}" y="${offY + h - 192}" width="17" height="4" fill="#3B414B" fill-opacity="0.75"/>
    </svg>`
  );

  const chassisBuf = await sharp({
    create: {
      width: padW,
      height: padH,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      { input: volBtn, left: offX + 708, top: Math.max(0, offY - 8) },
      { input: volBtn, left: offX + 948, top: Math.max(0, offY - 8) },
      { input: powerBtn, left: offX + 1496, top: offY + 606 },
      { input: baseBody, left: offX, top: offY },
      { input: hingeCapSvg, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();

  const outerMask = await sharp(
    path.join(DUO_CHROME_DIR, "duo-outer-mask-1x.png")
  )
    .ensureAlpha()
    .toBuffer();

  return {
    chassisBuf,
    padW,
    padH,
    screenLeft: offX + 78,
    screenTop: offY + 42,
    outerMask,
  };
}

/**
 * Build Unfolded iPhone Duo inner-landscape hardware template (enlarged to 2080x1485 shell).
 */
async function buildUnfoldedDuoTemplate() {
  const SHELL_W = 2080;
  const SHELL_H = 1485;
  const BEZEL = 38;
  const SCREEN_W = SHELL_W - BEZEL * 2;
  const SCREEN_H = SHELL_H - BEZEL * 2;

  const { data, info } = await sharp(
    path.join(DUO_CHROME_DIR, "phone14-composite-3x.png")
  )
    .rotate(90)
    .resize(SHELL_W, SHELL_H, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const enhanced = Buffer.from(data);
  const midX = Math.floor(SHELL_W / 2);

  for (let y = 0; y < SHELL_H; y += 1) {
    const vSheen = 0.9 + 0.2 * Math.sin((y / SHELL_H) * Math.PI);
    for (let x = 0; x < SHELL_W; x += 1) {
      const i = (y * SHELL_W + x) * 4;
      if (enhanced[i + 3] < 10) continue;
      const lum = (enhanced[i] + enhanced[i + 1] + enhanced[i + 2]) / 3;
      const isCenterSeam =
        Math.abs(x - midX) <= 3 && (y < BEZEL || y >= SHELL_H - BEZEL);

      // Smooth ramp from dark inner glass bezel to brushed titanium rail.
      // Avoids discontinuous luminance jumps that leave white speckles along curved corners.
      const t = smoothstep(24, 76, lum);
      let litR;
      let litG;
      let litB;
      if (isCenterSeam) {
        litR = Math.min(220, Math.round(enhanced[i] * 0.95));
        litG = Math.min(224, Math.round(enhanced[i + 1] * 0.98));
        litB = Math.min(232, Math.round(enhanced[i + 2] * 1.03));
      } else {
        const lift = enhanced[i] > 100 ? 32 : 44;
        litR = Math.min(205, Math.round((enhanced[i] + lift) * vSheen));
        litG = Math.min(208, Math.round((enhanced[i + 1] + lift + 2) * vSheen));
        litB = Math.min(216, Math.round((enhanced[i + 2] + lift + 6) * vSheen));
      }
      enhanced[i] = Math.round(8 + (litR - 8) * t);
      enhanced[i + 1] = Math.round(10 + (litG - 10) * t);
      enhanced[i + 2] = Math.round(13 + (litB - 13) * t);
    }
  }

  const rotatedMask = await sharp(
    path.join(DUO_CHROME_DIR, "duo-inner-mask-1x.png")
  )
    .rotate(90)
    .resize(SCREEN_W, SCREEN_H, { fit: "fill", kernel: sharp.kernel.lanczos3 })
    .ensureAlpha()
    .png()
    .toBuffer();

  const PAD_LEFT = 12;
  const PAD_TOP = 12;
  const CANVAS_W = SHELL_W + 24;
  const CANVAS_H = SHELL_H + 24;

  const resizedShell = await sharp(enhanced, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();

  const centerSpineX = Math.round(PAD_LEFT + SHELL_W / 2);
  const hingeAndButtonsSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CANVAS_W}" height="${CANVAS_H}">
      <defs>
        <linearGradient id="capGrad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#484F5A"/>
          <stop offset="28%" stop-color="#8C95A2"/>
          <stop offset="46%" stop-color="#D2DAE6"/>
          <stop offset="50%" stop-color="#1A1D22"/>
          <stop offset="54%" stop-color="#BDC5D2"/>
          <stop offset="76%" stop-color="#7E8794"/>
          <stop offset="100%" stop-color="#454C56"/>
        </linearGradient>
        <linearGradient id="btnTopGrad" x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="#C6CEDB"/>
          <stop offset="55%" stop-color="#848D9A"/>
          <stop offset="100%" stop-color="#4A515C"/>
        </linearGradient>
        <linearGradient id="btnLeftGrad" x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stop-color="#C2CAD7"/>
          <stop offset="55%" stop-color="#808996"/>
          <stop offset="100%" stop-color="#464D58"/>
        </linearGradient>
      </defs>
      <rect x="${PAD_LEFT + Math.round(SHELL_W * 0.72)}" y="${PAD_TOP - 7}" width="150" height="9" rx="3.5" fill="url(#btnTopGrad)"/>
      <rect x="${PAD_LEFT - 7}" y="${PAD_TOP + 265}" width="9" height="96" rx="3.5" fill="url(#btnLeftGrad)"/>
      <rect x="${PAD_LEFT - 7}" y="${PAD_TOP + 385}" width="9" height="96" rx="3.5" fill="url(#btnLeftGrad)"/>
      <rect x="${centerSpineX - 31}" y="${PAD_TOP - 5}" width="62" height="15" rx="4" fill="url(#capGrad)"/>
      <line x1="${centerSpineX}" y1="${PAD_TOP - 5}" x2="${centerSpineX}" y2="${PAD_TOP + BEZEL}" stroke="#DCE2EB" stroke-width="1.6" stroke-opacity="0.46"/>
      <rect x="${centerSpineX - 31}" y="${PAD_TOP + SHELL_H - 10}" width="62" height="15" rx="4" fill="url(#capGrad)"/>
      <line x1="${centerSpineX}" y1="${PAD_TOP + SHELL_H - BEZEL}" x2="${centerSpineX}" y2="${PAD_TOP + SHELL_H + 5}" stroke="#DCE2EB" stroke-width="1.6" stroke-opacity="0.42"/>
    </svg>`
  );

  const hardwareShell = await sharp({
    create: {
      width: CANVAS_W,
      height: CANVAS_H,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([
      { input: hingeAndButtonsSvg, left: 0, top: 0 },
      { input: resizedShell, left: PAD_LEFT, top: PAD_TOP },
      { input: hingeAndButtonsSvg, left: 0, top: 0 },
    ])
    .png()
    .toBuffer();

  return {
    hardwareShell,
    shellW: SHELL_W,
    shellH: SHELL_H,
    padLeft: PAD_LEFT,
    padTop: PAD_TOP,
    bezel: BEZEL,
    screenW: SCREEN_W,
    screenH: SCREEN_H,
    rotatedMask,
  };
}

function cleanSkyAndOldIpadForDuo(rgbBuf, width, height) {
  const out = Buffer.from(rgbBuf);
  for (let y = 145; y <= 435; y += 1) {
    let wy = 1;
    if (y < 175) wy = 0.5 - 0.5 * Math.cos((Math.PI * (y - 145)) / 30);
    else if (y > 405) wy = 0.5 - 0.5 * Math.cos((Math.PI * (435 - y)) / 30);

    let lR = 0, lG = 0, lB = 0, lc = 0;
    for (let x = 210; x <= 265; x += 1) {
      const idx = (y * width + x) * 3;
      lR += out[idx]; lG += out[idx + 1]; lB += out[idx + 2]; lc += 1;
    }
    lR /= lc; lG /= lc; lB /= lc;

    let rR = 0, rG = 0, rB = 0, rc = 0;
    for (let x = 2585; x <= 2640; x += 1) {
      const idx = (y * width + x) * 3;
      rR += out[idx]; rG += out[idx + 1]; rB += out[idx + 2]; rc += 1;
    }
    rR /= rc; rG /= rc; rB /= rc;

    for (let x = 280; x <= 2570; x += 1) {
      let wx = 1;
      if (x < 330) wx = 0.5 - 0.5 * Math.cos((Math.PI * (x - 280)) / 50);
      else if (x > 2520) wx = 0.5 - 0.5 * Math.cos((Math.PI * (2570 - x)) / 50);
      const w = wx * wy;
      const t = (x - 237) / (2612 - 237);
      const idx = (y * width + x) * 3;
      out[idx] = Math.round(out[idx] * (1 - w) + (lR + (rR - lR) * t) * w);
      out[idx + 1] = Math.round(out[idx + 1] * (1 - w) + (lG + (rG - lG) * t) * w);
      out[idx + 2] = Math.round(out[idx + 2] * (1 - w) + (lB + (rB - lB) * t) * w);
    }
  }

  const patchBoxes = [
    { x0: 550, x1: 740, y0: 430, y1: 610, refTop: 418, refBot: null, refSideX0: 505, refSideX1: 545 },
    { x0: 2110, x1: 2295, y0: 430, y1: 610, refTop: 418, refBot: null, refSideX0: 2300, refSideX1: 2330 },
    { x0: 550, x1: 740, y0: 1590, y1: 1775, refTop: null, refBot: 1790, refSideX0: 505, refSideX1: 545 },
    { x0: 2110, x1: 2295, y0: 1590, y1: 1775, refTop: null, refBot: 1790, refSideX0: 2300, refSideX1: 2330 },
  ];
  for (const box of patchBoxes) {
    for (let y = box.y0; y <= box.y1; y += 1) {
      let sR = 0, sG = 0, sB = 0, sc = 0;
      for (let rx = box.refSideX0; rx <= box.refSideX1; rx += 1) {
        const idx = (y * width + rx) * 3;
        sR += out[idx]; sG += out[idx + 1]; sB += out[idx + 2]; sc += 1;
      }
      sR /= sc; sG /= sc; sB /= sc;
      for (let x = box.x0; x <= box.x1; x += 1) {
        const refY = box.refTop !== null ? box.refTop : box.refBot;
        const vIdx = (refY * width + x) * 3;
        const idx = (y * width + x) * 3;
        const estR = 0.55 * sR + 0.45 * out[vIdx];
        const estG = 0.55 * sG + 0.45 * out[vIdx + 1];
        const estB = 0.55 * sB + 0.45 * out[vIdx + 2];
        const curLum = (out[idx] + out[idx + 1] + out[idx + 2]) / 3;
        if (curLum < (estR + estG + estB) / 3 - 5) {
          out[idx] = Math.round(estR);
          out[idx + 1] = Math.round(estG);
          out[idx + 2] = Math.round(estB);
        }
      }
    }
  }
  return out;
}

async function composeV2DuoFoldedFrame({
  platePath,
  foldedTpl,
  capturePath,
  pillText,
  headline,
  locale,
}) {
  const bgBuf = await sharp(platePath)
    .extract({ left: 0, top: 340, width: 853, height: 1241 })
    .resize(DUO_FOLDED_W, DUO_FOLDED_H, {
      fit: "fill",
      kernel: sharp.kernel.lanczos3,
    })
    .removeAlpha()
    .png()
    .toBuffer();

  // Fit native Duo outer capture (1398x2034) or top-aligned fallback cleanly into outerMask
  const fittedScreen = await sharp(capturePath)
    .resize(DUO_FOLDED_W, DUO_FOLDED_H, {
      fit: "cover",
      position: "top",
      kernel: sharp.kernel.lanczos3,
    })
    .ensureAlpha()
    .composite([{ input: foldedTpl.outerMask, blend: "dest-in" }])
    .png()
    .toBuffer();

  const assembledFull = await sharp(foldedTpl.chassisBuf)
    .composite([
      {
        input: fittedScreen,
        left: foldedTpl.screenLeft,
        top: foldedTpl.screenTop,
      },
    ])
    .png()
    .toBuffer();

  // Enlarged V2 PPO Folded Duo (~76% canvas width = 1060px wide -> 1454px tall)
  const resizedUnit = await sharp(assembledFull)
    .resize({ width: 1060, kernel: sharp.kernel.lanczos3 })
    .png()
    .toBuffer();
  const unitMeta = await sharp(resizedUnit).metadata();
  const unitLeft = Math.round((DUO_FOLDED_W - unitMeta.width) / 2);
  const unitTop = 486;
  const shadowCy = Math.min(DUO_FOLDED_H - 22, unitTop + unitMeta.height - 6);

  const shadowSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${DUO_FOLDED_W}" height="${DUO_FOLDED_H}">
      <defs>
        <filter id="fBlur" x="-15%" y="-80%" width="130%" height="260%">
          <feGaussianBlur stdDeviation="16"/>
        </filter>
      </defs>
      <ellipse cx="${Math.round(DUO_FOLDED_W / 2)}" cy="${shadowCy}" rx="460" ry="22" fill="#6E869E" fill-opacity="0.32" filter="url(#fBlur)"/>
    </svg>`
  );

  const headerSvg = buildV2HeaderSvg({
    canvasWidth: DUO_FOLDED_W,
    headerHeight: 468,
    pillText,
    headline,
    locale,
    pillFont: 34,
    pillH: 64,
    pillPadX: 36,
    baseTitleFont: 96,
    maxCharsPerLine: 16,
    maxLines: 2,
    addTopSkyVeil: true,
  });

  return sharp(bgBuf)
    .composite([
      { input: shadowSvg, left: 0, top: 0 },
      { input: resizedUnit, left: unitLeft, top: unitTop },
      { input: headerSvg, left: 0, top: 0 },
    ])
    .removeAlpha()
    .png({ adaptiveFiltering: false, compressionLevel: 9 })
    .toBuffer();
}

async function composeV2DuoUnfoldedFrame({
  platePath,
  unfoldedTpl,
  capturePath,
  pillText,
  headline,
  locale,
}) {
  const croppedPlate = await sharp(platePath)
    .extract({ left: 40, top: 0, width: 1456, height: 1024 })
    .toBuffer();

  const { data: rawBg, info } = await sharp(croppedPlate)
    .resize(DUO_UNFOLDED_W, DUO_UNFOLDED_H, {
      fit: "fill",
      kernel: sharp.kernel.lanczos3,
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const cleanBgBuf = await sharp(
    cleanSkyAndOldIpadForDuo(rawBg, info.width, info.height),
    { raw: { width: DUO_UNFOLDED_W, height: DUO_UNFOLDED_H, channels: 3 } }
  )
    .png()
    .toBuffer();

  const maskedScreen = await sharp(capturePath)
    .resize(unfoldedTpl.screenW, unfoldedTpl.screenH, {
      fit: "cover",
      position: "centre",
      kernel: sharp.kernel.lanczos3,
    })
    .ensureAlpha()
    .composite([{ input: unfoldedTpl.rotatedMask, blend: "dest-in" }])
    .png()
    .toBuffer();

  const SHELL_POS_LEFT = Math.round((DUO_UNFOLDED_W - unfoldedTpl.shellW) / 2);
  const SHELL_POS_TOP = 428;
  const DEVICE_LEFT = SHELL_POS_LEFT - unfoldedTpl.padLeft;
  const DEVICE_TOP = SHELL_POS_TOP - unfoldedTpl.padTop;
  const SCREEN_POS_LEFT = SHELL_POS_LEFT + unfoldedTpl.bezel;
  const SCREEN_POS_TOP = SHELL_POS_TOP + unfoldedTpl.bezel;
  const shadowY = SHELL_POS_TOP + unfoldedTpl.shellH + 8;

  const shadowSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${DUO_UNFOLDED_W}" height="${DUO_UNFOLDED_H}">
      <defs>
        <filter id="uBlur" x="-15%" y="-80%" width="130%" height="260%">
          <feGaussianBlur stdDeviation="16"/>
        </filter>
      </defs>
      <ellipse cx="${Math.round(DUO_UNFOLDED_W * 0.33)}" cy="${shadowY}" rx="480" ry="22" fill="#6E869E" fill-opacity="0.26" filter="url(#uBlur)"/>
      <ellipse cx="${Math.round(DUO_UNFOLDED_W * 0.67)}" cy="${shadowY}" rx="480" ry="22" fill="#6E869E" fill-opacity="0.26" filter="url(#uBlur)"/>
      <ellipse cx="${Math.round(DUO_UNFOLDED_W * 0.5)}" cy="${shadowY - 8}" rx="200" ry="12" fill="#6E869E" fill-opacity="0.16" filter="url(#uBlur)"/>
    </svg>`
  );

  const headerSvg = buildV2HeaderSvg({
    canvasWidth: DUO_UNFOLDED_W,
    headerHeight: 412,
    pillText,
    headline,
    locale,
    pillFont: 34,
    pillH: 66,
    pillPadX: 38,
    baseTitleFont: 112,
    maxCharsPerLine: 34,
    maxLines: 1,
    addTopSkyVeil: false,
  });

  return sharp(cleanBgBuf)
    .composite([
      { input: shadowSvg, left: 0, top: 0 },
      { input: unfoldedTpl.hardwareShell, left: DEVICE_LEFT, top: DEVICE_TOP },
      { input: maskedScreen, left: SCREEN_POS_LEFT, top: SCREEN_POS_TOP },
      { input: headerSvg, left: 0, top: 0 },
    ])
    .removeAlpha()
    .png({ adaptiveFiltering: false, compressionLevel: 9 })
    .toBuffer();
}

async function buildDuoCarouselSheet(items) {
  const sheetW = 2400;
  const pad = 36;
  const cardH = 380;
  const colGap = 20;
  const rowGap = 28;
  const sheetH = pad * 2 + cardH * 2 + rowGap;

  const composites = [];
  for (let r = 0; r < 2; r += 1) {
    const rowItems = items.slice(r * 5, r * 5 + 5);
    const widths = rowItems.map((it) =>
      it.mode === "folded"
        ? Math.round((cardH * DUO_FOLDED_W) / DUO_FOLDED_H)
        : Math.round((cardH * DUO_UNFOLDED_W) / DUO_UNFOLDED_H)
    );
    const totalW = widths.reduce((a, b) => a + b, 0) + colGap * 4;
    let curX = Math.round((sheetW - totalW) / 2);
    const curY = pad + r * (cardH + rowGap);
    for (let c = 0; c < rowItems.length; c += 1) {
      const thumb = await sharp(rowItems[c].buf)
        .resize(widths[c], cardH, { fit: "fill", kernel: sharp.kernel.lanczos3 })
        .png()
        .toBuffer();
      composites.push({ input: thumb, left: curX, top: curY });
      curX += widths[c] + colGap;
    }
  }

  return sharp({
    create: {
      width: sheetW,
      height: sheetH,
      channels: 3,
      background: { r: 238, g: 244, b: 250 },
    },
  })
    .composite(composites)
    .png({ compressionLevel: 8 })
    .toBuffer();
}

async function buildContactSheet(buffers, cols, thumbW) {
  const thumbs = await Promise.all(
    buffers.map((buf) =>
      sharp(buf)
        .resize({ width: thumbW })
        .png()
        .toBuffer({ resolveWithObject: true })
    )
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
    create: {
      width: sheetW,
      height: sheetH,
      channels: 3,
      background: { r: 238, g: 244, b: 250 },
    },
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
  if (!campaign20) {
    throw new Error(
      "Missing mobile-2.0 in marketing-screenshots-localizations-v1.json"
    );
  }

  await fs.mkdir(opts.outputDir, { recursive: true });

  // Pre-build hardware templates once and reuse across all 9 locales.
  const iosTemplates = {};
  const ipadTemplates = {};
  let s26Template = null;
  let duoFoldedTpl = null;
  let duoUnfoldedTpl = null;

  if (opts.platforms.includes("app-store-iphone")) {
    for (const frameId of FRAME_ORDER) {
      iosTemplates[frameId] = await prepareZoomedIOSFrameTemplate(
        path.join(ASSETS_DIR, TEMPLATES[frameId].iphone),
        path.join(ASSETS_DIR, TEMPLATES[frameId].cleanPlate)
      );
    }
  }
  if (opts.platforms.includes("app-store-iphone-duo")) {
    [duoFoldedTpl, duoUnfoldedTpl] = await Promise.all([
      buildFoldedDuoTemplate(),
      buildUnfoldedDuoTemplate(),
    ]);
  }
  if (opts.platforms.includes("app-store-ipad")) {
    for (const frameId of FRAME_ORDER) {
      ipadTemplates[frameId] = await prepareZoomedIPadTemplate(
        path.join(ASSETS_DIR, TEMPLATES[frameId].ipad)
      );
    }
  }
  if (opts.platforms.includes("google-play")) {
    s26Template = await preparePhotographicS26UltraTemplate();
  }

  const manifest = {
    schemaVersion: 3,
    campaign: "mobile-2.0",
    compositionStyle: "v2-ppo-enlarged-hardware-with-category-pills",
    generatedAt: new Date().toISOString(),
    artifacts: [],
  };

  for (const locale of opts.locales) {
    const locEntry = campaign20.locales[locale];
    if (!locEntry) throw new Error(`Missing locale ${locale} in mobile-2.0`);
    const pills = CATEGORY_PILLS[locale] ?? CATEGORY_PILLS.en;

    const resolveCapture = async (deviceDir, frameId) => {
      const locPath =
        locale === "en"
          ? path.join(opts.captureRoot, "en", deviceDir, `${frameId}.png`)
          : path.join(
              opts.captureRoot,
              "localized",
              locale,
              deviceDir,
              `${frameId}.png`
            );
      if (await fileExists(locPath)) return locPath;
      const enFallback = path.join(
        opts.captureRoot,
        "en",
        deviceDir,
        `${frameId}.png`
      );
      if (await fileExists(enFallback)) return enFallback;
      throw new Error(`Missing capture for ${locale}/${deviceDir}/${frameId}.png`);
    };

    // 1. App Store iPhone 6.9"
    if (opts.platforms.includes("app-store-iphone")) {
      const outDir = path.join(
        opts.outputDir,
        "app-store",
        locEntry.appStoreLocale,
        "iphone-6.9-inch-portrait"
      );
      await fs.mkdir(outDir, { recursive: true });
      const bufs = [];
      for (let i = 0; i < FRAME_ORDER.length; i += 1) {
        const frameId = FRAME_ORDER[i];
        const capturePath = await resolveCapture(
          "iphone-6.9-inch-portrait",
          frameId
        );
        const buf = await composeV2IOSFrame({
          template: iosTemplates[frameId],
          capturePath,
          pillText: pills[frameId],
          headline: locEntry.frames[frameId].headline,
          locale,
        });
        const fileName = `0${i + 1}-${frameId}.png`;
        await fs.writeFile(path.join(outDir, fileName), buf);
        bufs.push(buf);
        manifest.artifacts.push({
          platform: "app-store",
          device: "iphone-6.9-inch-portrait",
          locale: locEntry.appStoreLocale,
          frameId,
          pill: pills[frameId],
          headline: locEntry.frames[frameId].headline,
          file: path.relative(opts.outputDir, path.join(outDir, fileName)),
          width: 1320,
          height: 2868,
          sha256: await sha256Buffer(buf),
        });
      }
      if (locale === "en" || locale === "zh-Hans") {
        const sheet = await buildContactSheet(bufs, 6, 260);
        await fs.writeFile(
          path.join(opts.outputDir, `contact-sheet-app-store-iphone-${locale}.png`),
          sheet
        );
      }
    }

    // 1b. App Store iPhone Duo (10 alternating: 5 Folded 1398x2034 + 5 Unfolded 2853x2007)
    if (opts.platforms.includes("app-store-iphone-duo")) {
      const outDir = path.join(
        opts.outputDir,
        "app-store",
        locEntry.appStoreLocale,
        "iphone-duo-10frames"
      );
      await fs.mkdir(outDir, { recursive: true });
      const extraHeadlines = DUO_EXTRA_HEADLINES[locale] ?? DUO_EXTRA_HEADLINES.en;
      const duoItems = [];
      for (const spec of DUO_10_FRAMES) {
        const nativeDir =
          spec.mode === "folded"
            ? "iphone-duo-outer-portrait"
            : "iphone-duo-inner-landscape";
        const fallbackDir =
          spec.mode === "folded"
            ? "iphone-6.9-inch-portrait"
            : "ipad-13-inch-landscape";
        const nativePath =
          locale === "en"
            ? path.join(opts.captureRoot, "en", nativeDir, `${spec.frameId}.png`)
            : path.join(
                opts.captureRoot,
                "localized",
                locale,
                nativeDir,
                `${spec.frameId}.png`
              );
        const hasNative = await fileExists(nativePath);
        const capturePath = hasNative
          ? nativePath
          : await resolveCapture(fallbackDir, spec.frameId);
        const headline = spec.customHeadlineKey
          ? extraHeadlines[spec.customHeadlineKey]
          : locEntry.frames[spec.frameId].headline;
        const platePath = path.join(ASSETS_DIR, spec.plate);

        const buf =
          spec.mode === "folded"
            ? await composeV2DuoFoldedFrame({
                platePath,
                foldedTpl: duoFoldedTpl,
                capturePath,
                pillText: pills[spec.frameId],
                headline,
                locale,
              })
            : await composeV2DuoUnfoldedFrame({
                platePath,
                unfoldedTpl: duoUnfoldedTpl,
                capturePath,
                pillText: pills[spec.frameId],
                headline,
                locale,
              });

        const fileName = `${spec.num}-${spec.id}.png`;
        await fs.writeFile(path.join(outDir, fileName), buf);
        duoItems.push({ mode: spec.mode, buf });
        manifest.artifacts.push({
          platform: "app-store",
          device:
            spec.mode === "folded"
              ? "iphone-duo-folded-outer"
              : "iphone-duo-unfolded-inner",
          locale: locEntry.appStoreLocale,
          frameId: spec.id,
          sourceFrameId: spec.frameId,
          mode: spec.mode,
          captureSource: hasNative
            ? "native-duo"
            : `preview-fallback-from-${fallbackDir}`,
          pill: pills[spec.frameId],
          headline,
          file: path.relative(opts.outputDir, path.join(outDir, fileName)),
          width: spec.mode === "folded" ? DUO_FOLDED_W : DUO_UNFOLDED_W,
          height: spec.mode === "folded" ? DUO_FOLDED_H : DUO_UNFOLDED_H,
          sha256: await sha256Buffer(buf),
        });
      }
      if (locale === "en" || locale === "zh-Hans") {
        const sheet = await buildDuoCarouselSheet(duoItems);
        await fs.writeFile(
          path.join(
            opts.outputDir,
            `contact-sheet-app-store-iphone-duo-${locale}.png`
          ),
          sheet
        );
      }
    }

    // 2. App Store iPad 13" Landscape
    if (opts.platforms.includes("app-store-ipad")) {
      const outDir = path.join(
        opts.outputDir,
        "app-store",
        locEntry.appStoreLocale,
        "ipad-13-inch-landscape"
      );
      await fs.mkdir(outDir, { recursive: true });
      const bufs = [];
      for (let i = 0; i < FRAME_ORDER.length; i += 1) {
        const frameId = FRAME_ORDER[i];
        const capturePath = await resolveCapture(
          "ipad-13-inch-landscape",
          frameId
        );
        const buf = await composeV2IPadFrame({
          template: ipadTemplates[frameId],
          capturePath,
          pillText: pills[frameId],
          headline: locEntry.frames[frameId].headline,
          locale,
        });
        const fileName = `0${i + 1}-${frameId}.png`;
        await fs.writeFile(path.join(outDir, fileName), buf);
        bufs.push(buf);
        manifest.artifacts.push({
          platform: "app-store",
          device: "ipad-13-inch-landscape",
          locale: locEntry.appStoreLocale,
          frameId,
          pill: pills[frameId],
          headline: locEntry.frames[frameId].headline,
          file: path.relative(opts.outputDir, path.join(outDir, fileName)),
          width: 2752,
          height: 2064,
          sha256: await sha256Buffer(buf),
        });
      }
      if (locale === "en" || locale === "zh-Hans") {
        const sheet = await buildContactSheet(bufs, 3, 460);
        await fs.writeFile(
          path.join(opts.outputDir, `contact-sheet-app-store-ipad-${locale}.png`),
          sheet
        );
      }
    }

    // 3. Google Play Android Phone Portrait (Galaxy S26 Ultra)
    if (opts.platforms.includes("google-play")) {
      const outDir = path.join(
        opts.outputDir,
        "google-play",
        locEntry.googlePlayLocale,
        "phone-portrait"
      );
      await fs.mkdir(outDir, { recursive: true });
      const bufs = [];
      for (let i = 0; i < FRAME_ORDER.length; i += 1) {
        const frameId = FRAME_ORDER[i];
        const capturePath = await resolveCapture(
          "android-phone-portrait",
          frameId
        );
        const buf = await composeV2GooglePlayFrame({
          cleanPlatePath: path.join(ASSETS_DIR, TEMPLATES[frameId].cleanPlate),
          s26Template,
          capturePath,
          pillText: pills[frameId],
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
          pill: pills[frameId],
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
        await fs.writeFile(
          path.join(opts.outputDir, `contact-sheet-google-play-${locale}.png`),
          sheet
        );
      }
    }
    console.log(`Composed V2 PPO locale ${locale}`);
  }

  await fs.writeFile(
    path.join(opts.outputDir, "composition-manifest-2.0.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8"
  );
  console.log(
    `Done! Generated ${manifest.artifacts.length} V2 PPO store screenshot PNGs in ${opts.outputDir}`
  );
}

export {
  ASSETS_DIR,
  CATEGORY_PILLS,
  DUO_10_FRAMES,
  DUO_EXTRA_HEADLINES,
  FRAME_ORDER,
  TEMPLATES,
  buildV2HeaderSvg,
  cleanSkyAndOldIpadForDuo,
  prepareZoomedIOSFrameTemplate,
  prepareZoomedIPadTemplate,
  buildFoldedDuoTemplate,
  buildUnfoldedDuoTemplate,
  composeV2IOSFrame,
  composeV2IPadFrame,
  composeV2DuoFoldedFrame,
  composeV2DuoUnfoldedFrame,
};

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
