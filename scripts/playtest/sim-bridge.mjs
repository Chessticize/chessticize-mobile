#!/usr/bin/env node
/**
 * Persistent Detox-backed Interactive iOS Simulator Bridge for Chessticize User Playtesting.
 *
 * Manages a dedicated temporary iOS Simulator, installs the Release Chessticize.app,
 * seeds a realistic persona SQLite database, and exposes a local HTTP API for
 * `sim-cli.mjs` so an isolated Playtester agent can observe screenshots + view
 * hierarchy, tap/scroll/type/play chess moves, measure tap-to-paint latency,
 * switch personas/themes, test background/relaunch, and clean up automatically.
 *
 * Usage:
 *   node scripts/playtest/sim-bridge.mjs \
 *     --persona beginner-improver \
 *     --device "iPhone 17" \
 *     --session-dir scratch/playtest/sessions/run-1
 */
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const MOBILE_DIR = path.resolve(REPO_ROOT, "apps/mobile");
const RELEASE_APP_PATH = path.resolve(
  MOBILE_DIR,
  "ios/build-release/Build/Products/Release-iphonesimulator/Chessticize.app"
);
const BUNDLE_ID = "com.chessticize.mobile";
const SIM_CONCURRENCY_CAP = Number(process.env.CHESSTICIZE_SIM_CAP || 2);

const DEVICE_TYPE_MAP = {
  "iPhone 17": "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
  "iPhone 18 Pro": "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro",
  "iPhone 18 Pro Max": "com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro-Max",
  "iPhone 17e": "com.apple.CoreSimulator.SimDeviceType.iPhone-17e",
  "iPad Pro 11-inch (M5)": "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-11-inch-M5-16GB",
  "iPad Pro 13-inch (M5)": "com.apple.CoreSimulator.SimDeviceType.iPad-Pro-13-inch-M5-16GB"
};

function parseArgs(argv) {
  const opts = {
    persona: "beginner-improver",
    device: "iPhone 17",
    sessionDir: path.resolve(
      REPO_ROOT,
      `scratch/playtest/sessions/${new Date().toISOString().replace(/[:.]/g, "-")}`
    ),
    port: 0,
    appPath: RELEASE_APP_PATH,
    appearance: "light"
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--persona" && argv[i + 1]) opts.persona = argv[++i];
    else if (a === "--device" && argv[i + 1]) opts.device = argv[++i];
    else if (a === "--session-dir" && argv[i + 1]) opts.sessionDir = path.resolve(argv[++i]);
    else if (a === "--port" && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (a === "--app-path" && argv[i + 1]) opts.appPath = path.resolve(argv[++i]);
    else if (a === "--appearance" && argv[i + 1]) opts.appearance = argv[++i];
  }
  return opts;
}

function runCmd(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    ...opts
  });
  if (res.status !== 0) {
    throw new Error(
      `Command failed (${cmd} ${args.join(" ")}): exit ${res.status}\n${res.stderr || res.stdout}`
    );
  }
  return res.stdout.trim();
}

function getBootedSimulators() {
  const raw = runCmd("xcrun", ["simctl", "list", "devices", "booted", "-j"]);
  const parsed = JSON.parse(raw);
  const booted = [];
  for (const [runtime, devices] of Object.entries(parsed.devices || {})) {
    for (const d of devices) {
      if (d.state === "Booted") {
        booted.push({ runtime, udid: d.udid, name: d.name });
      }
    }
  }
  return booted;
}

function resolveLatestIosRuntime() {
  const raw = runCmd("xcrun", ["simctl", "list", "runtimes", "-j"]);
  const parsed = JSON.parse(raw);
  const iosRuntimes = (parsed.runtimes || [])
    .filter((r) => r.isAvailable && String(r.identifier || "").includes("iOS"))
    .sort((a, b) => String(b.version || "").localeCompare(String(a.version || ""), undefined, { numeric: true }));
  if (iosRuntimes.length === 0) {
    throw new Error("No available iOS Simulator runtime found.");
  }
  return iosRuntimes[0].identifier;
}

function resolveDeviceTypeId(deviceName) {
  if (DEVICE_TYPE_MAP[deviceName]) {
    // Verify it exists
    const raw = runCmd("xcrun", ["simctl", "list", "devicetypes", "-j"]);
    const types = JSON.parse(raw).devicetypes || [];
    const exact = types.find((t) => t.identifier === DEVICE_TYPE_MAP[deviceName]);
    if (exact) return exact.identifier;
  }
  const raw = runCmd("xcrun", ["simctl", "list", "devicetypes", "-j"]);
  const types = JSON.parse(raw).devicetypes || [];
  const byName = types.find((t) => t.name === deviceName);
  if (byName) return byName.identifier;
  const partial = types.find((t) => t.name.toLowerCase().includes(deviceName.toLowerCase()));
  if (partial) return partial.identifier;
  throw new Error(`Could not resolve simulator device type for "${deviceName}"`);
}

function screenshotHash(udid, outPath) {
  spawnSync("xcrun", ["simctl", "io", udid, "screenshot", "--type=png", outPath], {
    stdio: "ignore"
  });
  if (!fs.existsSync(outPath)) return null;
  const buf = fs.readFileSync(outPath);
  return crypto.createHash("sha1").update(buf).digest("hex");
}

function parseXmlAttributes(attrStr) {
  const attrs = {};
  const regex = /([a-zA-Z0-9_:-]+)="([^"]*)"/g;
  let m;
  while ((m = regex.exec(attrStr)) !== null) {
    attrs[m[1]] = m[2]
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#10;/g, "\n");
  }
  return attrs;
}

function parseRect(str) {
  if (!str) return null;
  const nums = str.match(/-?\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 4) return null;
  const [x, y, w, h] = nums.map(Number);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

/**
 * Extracts a compact, human-readable list of visible UI elements from Detox's
 * UIKit view hierarchy XML so the Playtester agent can inspect exact labels,
 * testIDs, and tap coordinates alongside the screenshot PNG.
 */
function parseViewHierarchy(xml) {
  if (!xml || typeof xml !== "string") return [];
  const elements = [];
  const tagRegex = /<([A-Za-z0-9_.:-]+)\s+([^>]*?)\/?>/g;
  let match;
  const seen = new Set();

  while ((match = tagRegex.exec(xml)) !== null) {
    const type = match[1];
    const attrs = parseXmlAttributes(match[2]);
    if (attrs.visibility === "invisible" || attrs.hidden === "true" || attrs.alpha === "0") {
      continue;
    }

    const id = attrs.id || attrs.identifier || attrs.accessibilityIdentifier || "";
    const label = attrs.label || attrs.accessibilityLabel || "";
    const text = attrs.text || attrs.title || "";
    const value = attrs.value || attrs.accessibilityValue || "";
    const frame =
      parseRect(attrs.activationPoint) ||
      parseRect(attrs.frame) ||
      parseRect(attrs.elementBounds);

    const hasSignal = Boolean(id || label || text || value);
    if (!hasSignal) continue;
    if (frame && (frame.w <= 0 || frame.h <= 0)) continue;

    // Skip giant full-screen container duplicates when they carry no text/label
    const cx = frame ? Math.round(frame.x + frame.w / 2) : null;
    const cy = frame ? Math.round(frame.y + frame.h / 2) : null;
    const dedupeKey = `${id}|${label}|${text}|${cx},${cy}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const item = {
      type: type.replace(/^RCT/, ""),
      ...(id ? { id } : {}),
      ...(text ? { text: text.slice(0, 140) } : {}),
      ...(label && label !== text ? { label: label.slice(0, 140) } : {}),
      ...(value && value !== text && value !== label ? { value: value.slice(0, 80) } : {}),
      ...(frame ? { frame, center: { x: cx, y: cy } } : {})
    };
    elements.push(item);
  }

  return elements.slice(0, 140);
}

function seedPersona(persona, udid) {
  const out = runCmd(
    process.execPath,
    [
      "--experimental-strip-types",
      path.resolve(REPO_ROOT, "scripts/playtest/seed-persona-db.mjs"),
      "--persona",
      persona,
      "--udid",
      udid,
      "--bundle-id",
      BUNDLE_ID
    ],
    { cwd: REPO_ROOT }
  );
  return JSON.parse(out);
}

function squareToPoint(boardFrame, square, orientation = "white") {
  const clean = String(square || "").trim().toLowerCase();
  if (!/^[a-h][1-8]$/.test(clean)) {
    throw new Error(`Invalid chess square "${square}" (expected e.g. e2)`);
  }
  const fileIdx = clean.charCodeAt(0) - "a".charCodeAt(0); // 0..7
  const rankIdx = Number(clean[1]) - 1; // 0..7
  const col = orientation === "black" ? 7 - fileIdx : fileIdx;
  const rowFromTop = orientation === "black" ? rankIdx : 7 - rankIdx;
  const sqW = boardFrame.w / 8;
  const sqH = boardFrame.h / 8;
  return {
    x: Math.round(boardFrame.x + (col + 0.5) * sqW),
    y: Math.round(boardFrame.y + (rowFromTop + 0.5) * sqH)
  };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!fs.existsSync(opts.appPath)) {
    throw new Error(
      `Release simulator app not found at ${opts.appPath}. Build it first with:\n  DETOX_IOS_DEVICE="${opts.device}" bash apps/mobile/scripts/ios-build-release-for-detox.sh`
    );
  }

  const booted = getBootedSimulators();
  if (booted.length >= SIM_CONCURRENCY_CAP) {
    throw new Error(
      `Simulator concurrency cap (${SIM_CONCURRENCY_CAP}) reached: ${booted
        .map((b) => `${b.name} (${b.udid})`)
        .join(", ")}. Shut down unused simulators first.`
    );
  }

  fs.mkdirSync(opts.sessionDir, { recursive: true });
  const shotsDir = path.join(opts.sessionDir, "shots");
  fs.mkdirSync(shotsDir, { recursive: true });
  const timelinePath = path.join(opts.sessionDir, "timeline.jsonl");
  const sessionJsonPath = path.join(opts.sessionDir, "session.json");

  const runSuffix = crypto.randomBytes(3).toString("hex");
  const simName = `${opts.device}-Playtest-${runSuffix}`;
  const runtimeId = resolveLatestIosRuntime();
  const deviceTypeId = resolveDeviceTypeId(opts.device);

  console.error(`[sim-bridge] Creating temp simulator "${simName}" (${deviceTypeId}, ${runtimeId})...`);
  const udid = runCmd("xcrun", ["simctl", "create", simName, deviceTypeId, runtimeId]);

  let detoxInternals = null;
  let detoxApi = null;
  let server = null;
  let cleanedUp = false;

  async function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    console.error(`[sim-bridge] Cleaning up simulator ${simName} (${udid})...`);
    try {
      if (server) {
        server.close();
      }
    } catch {
      // ignore
    }
    try {
      if (detoxInternals) {
        await detoxInternals.cleanup();
      }
    } catch {
      // ignore
    }
    try {
      spawnSync("xcrun", ["simctl", "terminate", udid, BUNDLE_ID], { stdio: "ignore" });
      spawnSync("xcrun", ["simctl", "shutdown", udid], { stdio: "ignore" });
      spawnSync("xcrun", ["simctl", "delete", udid], { stdio: "ignore" });
    } catch {
      // ignore
    }
    try {
      if (fs.existsSync(sessionJsonPath)) {
        const meta = JSON.parse(fs.readFileSync(sessionJsonPath, "utf8"));
        meta.status = "stopped";
        meta.stoppedAt = new Date().toISOString();
        fs.writeFileSync(sessionJsonPath, JSON.stringify(meta, null, 2));
      }
    } catch {
      // ignore
    }
  }

  process.on("SIGINT", async () => {
    await cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    await cleanup();
    process.exit(0);
  });

  try {
    runCmd("xcrun", ["simctl", "boot", udid]);
    runCmd("xcrun", ["simctl", "bootstatus", udid, "-b"]);
    if (opts.appearance === "dark" || opts.appearance === "light") {
      runCmd("xcrun", ["simctl", "ui", udid, "appearance", opts.appearance]);
    }
    console.error(`[sim-bridge] Installing ${opts.appPath}...`);
    runCmd("xcrun", ["simctl", "install", udid, opts.appPath]);

    console.error(`[sim-bridge] Seeding persona "${opts.persona}"...`);
    const seedSummary = seedPersona(opts.persona, udid);

    // Initialize Detox bound to this exact temporary simulator
    process.chdir(MOBILE_DIR);
    process.env.DETOX_IOS_DEVICE = simName;
    process.env.DETOX_IOS_DEVICE_UDID = udid;

    const mobileRequire = createRequire(path.join(MOBILE_DIR, "package.json"));
    detoxInternals = mobileRequire("detox/internals");
    detoxApi = mobileRequire("detox");

    console.error(`[sim-bridge] Initializing Detox session on ${simName} (${udid})...`);
    await detoxInternals.init({
      argv: { configuration: "ios.sim.release" }
    });

    const tLaunch0 = performance.now();
    await detoxApi.device.launchApp({ newInstance: true, delete: false });
    await detoxApi.device.disableSynchronization();
    await sleep(600);
    const launchMs = Math.round(performance.now() - tLaunch0);

    let stepCounter = 0;
    let currentPersona = opts.persona;

    async function captureLook(labelSlug = "screen") {
      stepCounter += 1;
      const safeSlug = String(labelSlug).replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 40) || "screen";
      const shotPath = path.join(shotsDir, `${String(stepCounter).padStart(3, "0")}-${safeSlug}.png`);
      const t0 = performance.now();
      runCmd("xcrun", ["simctl", "io", udid, "screenshot", "--type=png", shotPath]);
      let xml = "";
      let elements = [];
      let hierarchyError = null;
      try {
        xml = await detoxApi.device.generateViewHierarchyXml();
        elements = parseViewHierarchy(xml);
      } catch (err) {
        hierarchyError = err instanceof Error ? err.message : String(err);
      }
      const elapsedMs = Math.round(performance.now() - t0);
      return {
        step: stepCounter,
        screenshotPath: shotPath,
        elementCount: elements.length,
        elements,
        ...(hierarchyError ? { hierarchyError } : {}),
        captureMs: elapsedMs
      };
    }

    function appendTimeline(entry) {
      fs.appendFileSync(
        timelinePath,
        `${JSON.stringify({ timestamp: new Date().toISOString(), ...entry })}\n`
      );
    }

    function resolveMatcher(body) {
      const { by, element } = detoxApi;
      let matcher;
      if (body.id) matcher = by.id(body.id);
      else if (body.text) matcher = by.text(body.text);
      else if (body.label) matcher = by.label(body.label);
      else if (body.type) matcher = by.type(body.type);
      else return null;
      const el = element(matcher);
      if (typeof body.index === "number") {
        return el.atIndex(body.index);
      }
      return el;
    }

    async function waitForVisualPaint(beforeHash, timeoutMs = 3500) {
      const probePath = path.join(opts.sessionDir, ".probe.png");
      const start = performance.now();
      let firstPaintMs = null;
      let lastHash = beforeHash;
      let lastChangeAt = start;
      while (performance.now() - start < timeoutMs) {
        await sleep(70);
        const h = screenshotHash(udid, probePath);
        const now = performance.now();
        if (h && h !== lastHash) {
          if (firstPaintMs === null) {
            firstPaintMs = Math.round(now - start);
          }
          lastHash = h;
          lastChangeAt = now;
        } else if (firstPaintMs !== null && now - lastChangeAt >= 260) {
          break;
        } else if (firstPaintMs === null && now - start >= 900) {
          // Allow up to timeoutMs in case of slow cold render, keep polling
        }
      }
      try {
        if (fs.existsSync(probePath)) fs.rmSync(probePath, { force: true });
      } catch {
        // ignore
      }
      const settledMs = Math.round(performance.now() - start);
      return {
        firstPaintMs,
        settledMs,
        visualChanged: firstPaintMs !== null,
        slowWarning:
          firstPaintMs !== null && firstPaintMs > 300
            ? `First visual response took ${firstPaintMs} ms (> 300 ms budget)`
            : null
      };
    }

    const initialLook = await captureLook("launch");
    appendTimeline({
      action: "launch",
      persona: currentPersona,
      launchMs,
      screenshotPath: initialLook.screenshotPath
    });

    async function handleAction(action, body) {
      const tStart = performance.now();
      if (action === "status") {
        return {
          ok: true,
          udid,
          simName,
          device: opts.device,
          persona: currentPersona,
          sessionDir: opts.sessionDir,
          stepCounter
        };
      }

      if (action === "look") {
        const look = await captureLook(body.label || "look");
        appendTimeline({ action: "look", ...look, elements: undefined });
        return { ok: true, ...look };
      }

      if (action === "tap") {
        const probeBefore = path.join(opts.sessionDir, ".before.png");
        const beforeHash = screenshotHash(udid, probeBefore);
        const tAction0 = performance.now();

        if (body.xy && typeof body.xy.x === "number" && typeof body.xy.y === "number") {
          await detoxApi.element(detoxApi.by.type("UIWindow")).atIndex(0).tap({
            x: body.xy.x,
            y: body.xy.y
          });
        } else {
          const target = resolveMatcher(body);
          if (!target) {
            throw new Error("tap requires one of: id, text, label, xy");
          }
          try {
            await target.tap();
          } catch (err) {
            // Fallback: if multiple elements match, retry index 0
            if (body.index === undefined && String(err).includes("Multiple")) {
              await resolveMatcher({ ...body, index: 0 }).tap();
            } else {
              throw err;
            }
          }
        }
        const tapDispatchMs = Math.round(performance.now() - tAction0);
        const paint = await waitForVisualPaint(beforeHash, body.waitMs ?? 3000);
        try {
          if (fs.existsSync(probeBefore)) fs.rmSync(probeBefore, { force: true });
        } catch {
          // ignore
        }
        const look = await captureLook(body.shotLabel || body.id || body.text || body.label || "tap");
        const result = {
          ok: true,
          tapDispatchMs,
          ...paint,
          totalMs: Math.round(performance.now() - tStart),
          ...look
        };
        appendTimeline({
          action: "tap",
          target: body.id || body.text || body.label || body.xy,
          tapDispatchMs,
          firstPaintMs: paint.firstPaintMs,
          settledMs: paint.settledMs,
          slowWarning: paint.slowWarning,
          screenshotPath: look.screenshotPath
        });
        return result;
      }

      if (action === "scroll") {
        const direction = body.direction || "down";
        const amount = Number(body.amount || 320);
        const target = body.id
          ? detoxApi.element(detoxApi.by.id(body.id))
          : detoxApi.element(detoxApi.by.type("RCTScrollViewComponentView")).atIndex(0);
        try {
          await target.scroll(amount, direction);
        } catch {
          // Fallback to swipe on root window
          const swipeDir =
            direction === "down"
              ? "up"
              : direction === "up"
                ? "down"
                : direction === "right"
                  ? "left"
                  : "right";
          await detoxApi.element(detoxApi.by.type("UIWindow")).atIndex(0).swipe(swipeDir, "fast", 0.5);
        }
        await sleep(300);
        const look = await captureLook(`scroll-${direction}`);
        appendTimeline({ action: "scroll", direction, amount, screenshotPath: look.screenshotPath });
        return { ok: true, ...look };
      }

      if (action === "swipe") {
        const direction = body.direction || "up";
        const speed = body.speed || "fast";
        const target = resolveMatcher(body) || detoxApi.element(detoxApi.by.type("UIWindow")).atIndex(0);
        await target.swipe(direction, speed, Number(body.percentage || 0.6));
        await sleep(350);
        const look = await captureLook(`swipe-${direction}`);
        appendTimeline({ action: "swipe", direction, screenshotPath: look.screenshotPath });
        return { ok: true, ...look };
      }

      if (action === "type") {
        const target = resolveMatcher(body);
        if (!target) throw new Error("type requires id/text/label");
        if (body.clear) {
          await target.clearText();
        }
        await target.typeText(String(body.value ?? ""));
        await sleep(250);
        const look = await captureLook(`type-${body.id || "input"}`);
        appendTimeline({ action: "type", target: body.id || body.label, screenshotPath: look.screenshotPath });
        return { ok: true, ...look };
      }

      if (action === "move-squares") {
        const xml = await detoxApi.device.generateViewHierarchyXml();
        const elements = parseViewHierarchy(xml);
        const boardId = body.boardId;
        let board = boardId
          ? elements.find((e) => e.id === boardId && e.frame)
          : elements.find(
              (e) =>
                e.frame &&
                e.frame.w >= 240 &&
                Math.abs(e.frame.w - e.frame.h) <= 6 &&
                (String(e.id || "").includes("board") ||
                  String(e.type || "").includes("Skia") ||
                  String(e.type || "").includes("Canvas"))
            );
        if (!board) {
          // Fallback: find any large square element >= 280pt
          board = elements.find(
            (e) => e.frame && e.frame.w >= 280 && Math.abs(e.frame.w - e.frame.h) <= 10
          );
        }
        if (!board || !board.frame) {
          throw new Error(
            "Could not locate chessboard frame in view hierarchy. Pass --board-id or inspect `look` output."
          );
        }
        const fromPt = squareToPoint(board.frame, body.from, body.orientation || "white");
        const toPt = squareToPoint(board.frame, body.to, body.orientation || "white");
        const win = detoxApi.element(detoxApi.by.type("UIWindow")).atIndex(0);
        await win.tap(fromPt);
        await sleep(220);
        await win.tap(toPt);
        await sleep(750);
        const look = await captureLook(`move-${body.from}-${body.to}`);
        appendTimeline({
          action: "move-squares",
          from: body.from,
          to: body.to,
          boardFrame: board.frame,
          screenshotPath: look.screenshotPath
        });
        return { ok: true, boardFrame: board.frame, fromPt, toPt, ...look };
      }

      if (action === "background") {
        const seconds = Number(body.seconds ?? 2);
        await detoxApi.device.sendToHome();
        await sleep(seconds * 1000);
        const tResume = performance.now();
        await detoxApi.device.launchApp({ newInstance: false });
        await detoxApi.device.disableSynchronization();
        await sleep(450);
        const resumeMs = Math.round(performance.now() - tResume);
        const look = await captureLook("resume-from-bg");
        appendTimeline({ action: "background", seconds, resumeMs, screenshotPath: look.screenshotPath });
        return { ok: true, resumeMs, ...look };
      }

      if (action === "relaunch") {
        const t0 = performance.now();
        await detoxApi.device.launchApp({ newInstance: true, delete: false });
        await detoxApi.device.disableSynchronization();
        await sleep(600);
        const relaunchMs = Math.round(performance.now() - t0);
        const look = await captureLook("relaunch");
        appendTimeline({ action: "relaunch", relaunchMs, screenshotPath: look.screenshotPath });
        return { ok: true, relaunchMs, ...look };
      }

      if (action === "appearance") {
        const mode = body.mode === "dark" ? "dark" : "light";
        runCmd("xcrun", ["simctl", "ui", udid, "appearance", mode]);
        await sleep(500);
        const look = await captureLook(`appearance-${mode}`);
        appendTimeline({ action: "appearance", mode, screenshotPath: look.screenshotPath });
        return { ok: true, mode, ...look };
      }

      if (action === "switch-persona") {
        const nextPersona = body.persona || "beginner-improver";
        await detoxApi.device.terminateApp();
        const seeded = seedPersona(nextPersona, udid);
        currentPersona = nextPersona;
        const t0 = performance.now();
        await detoxApi.device.launchApp({ newInstance: true, delete: false });
        await detoxApi.device.disableSynchronization();
        await sleep(650);
        const relaunchMs = Math.round(performance.now() - t0);
        const look = await captureLook(`persona-${nextPersona}`);
        appendTimeline({
          action: "switch-persona",
          persona: nextPersona,
          relaunchMs,
          screenshotPath: look.screenshotPath
        });
        return { ok: true, persona: nextPersona, seeded, relaunchMs, ...look };
      }

      if (action === "stop") {
        setTimeout(async () => {
          await cleanup();
          process.exit(0);
        }, 120);
        return { ok: true, stopping: true, udid, simName };
      }

      throw new Error(`Unknown action: ${action}`);
    }

    let actionQueue = Promise.resolve();
    server = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, udid, simName, persona: currentPersona }));
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(405, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "Method not allowed" }));
        return;
      }
      let raw = "";
      req.on("data", (chunk) => {
        raw += chunk;
      });
      req.on("end", () => {
        const action = (req.url || "/").replace(/^\//, "");
        let body = {};
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
          return;
        }
        actionQueue = actionQueue
          .then(() => handleAction(action, body))
          .then((result) => {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify(result));
          })
          .catch((err) => {
            res.writeHead(500, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            );
          });
      });
    });

    await new Promise((resolve) => server.listen(opts.port, "127.0.0.1", resolve));
    const addr = server.address();
    const listenPort = typeof addr === "object" && addr ? addr.port : opts.port;

    const sessionMeta = {
      status: "running",
      pid: process.pid,
      port: listenPort,
      url: `http://127.0.0.1:${listenPort}`,
      udid,
      simName,
      device: opts.device,
      persona: currentPersona,
      seedSummary,
      launchMs,
      initialScreenshot: initialLook.screenshotPath,
      sessionDir: opts.sessionDir,
      startedAt: new Date().toISOString()
    };
    fs.writeFileSync(sessionJsonPath, JSON.stringify(sessionMeta, null, 2));
    console.log(JSON.stringify(sessionMeta, null, 2));
  } catch (err) {
    console.error("[sim-bridge] Startup error:", err);
    await cleanup();
    process.exit(1);
  }
}

await main();
