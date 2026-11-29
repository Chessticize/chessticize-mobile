#!/usr/bin/env node
/**
 * Concise CLI client for driving a running `sim-bridge.mjs` playtest session.
 *
 * Designed for blind User-Role Playtester agents: every command returns compact
 * text + screenshot path + latency warning + visible interactive UI elements.
 *
 * Usage:
 *   node scripts/playtest/sim-cli.mjs --session <session.json> look [--label home]
 *   node scripts/playtest/sim-cli.mjs --session <session.json> tap --id <testID> | --text <text> | --label <label> | --xy <x,y> [--index N]
 *   node scripts/playtest/sim-cli.mjs --session <session.json> scroll --direction down|up|left|right [--id <scrollId>] [--amount 320]
 *   node scripts/playtest/sim-cli.mjs --session <session.json> swipe --direction up|down|left|right [--id <id>]
 *   node scripts/playtest/sim-cli.mjs --session <session.json> type --id <testID> --value "hello" [--clear]
 *   node scripts/playtest/sim-cli.mjs --session <session.json> move-squares --from e2 --to e4 [--orientation white|black] [--board-id <id>]
 *   node scripts/playtest/sim-cli.mjs --session <session.json> background [--seconds 2]
 *   node scripts/playtest/sim-cli.mjs --session <session.json> relaunch
 *   node scripts/playtest/sim-cli.mjs --session <session.json> appearance dark|light
 *   node scripts/playtest/sim-cli.mjs --session <session.json> switch-persona beginner-improver|heavy-1000|fresh-first-use
 *   node scripts/playtest/sim-cli.mjs --session <session.json> status
 *   node scripts/playtest/sim-cli.mjs --session <session.json> stop
 */
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  let sessionPath = process.env.CHESSTICIZE_PLAYTEST_SESSION || null;
  let jsonOut = false;
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--session" && argv[i + 1]) {
      sessionPath = path.resolve(argv[++i]);
    } else if (a === "--json") {
      jsonOut = true;
    } else {
      rest.push(a);
    }
  }
  const command = rest[0];
  const flags = {};
  const positional = [];
  for (let i = 1; i < rest.length; i += 1) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { sessionPath, jsonOut, command, flags, positional };
}

function formatElements(elements) {
  if (!Array.isArray(elements) || elements.length === 0) {
    return "  (no labeled elements returned)";
  }
  return elements
    .map((el, idx) => {
      const parts = [`#${idx}`, el.type];
      if (el.id) parts.push(`id=${JSON.stringify(el.id)}`);
      if (el.text) parts.push(`text=${JSON.stringify(el.text)}`);
      if (el.label) parts.push(`label=${JSON.stringify(el.label)}`);
      if (el.value) parts.push(`val=${JSON.stringify(el.value)}`);
      if (el.center) parts.push(`@${el.center.x},${el.center.y}`);
      if (el.frame) parts.push(`[${el.frame.w}x${el.frame.h}]`);
      return `  ${parts.join(" ")}`;
    })
    .join("\n");
}

async function main() {
  const { sessionPath, jsonOut, command, flags, positional } = parseArgs(process.argv.slice(2));
  if (!command || command === "--help" || command === "help") {
    console.log(
      "Usage: sim-cli.mjs --session <session.json> <look|tap|scroll|swipe|type|move-squares|background|relaunch|appearance|switch-persona|status|stop> [flags]"
    );
    process.exit(0);
  }
  if (!sessionPath || !fs.existsSync(sessionPath)) {
    throw new Error(
      `Session file not found: ${sessionPath}. Start sim-bridge.mjs first and pass --session <path/to/session.json>.`
    );
  }
  const meta = JSON.parse(fs.readFileSync(sessionPath, "utf8"));
  const baseUrl = meta.url || `http://127.0.0.1:${meta.port}`;

  const body = {};
  if (command === "look") {
    body.label = flags.label || positional[0] || "look";
  } else if (command === "tap") {
    if (flags.id) body.id = flags.id;
    if (flags.text) body.text = flags.text;
    if (flags.label) body.label = flags.label;
    if (flags.type) body.type = flags.type;
    if (flags.index !== undefined) body.index = Number(flags.index);
    if (flags.wait !== undefined) body.waitMs = Number(flags.wait);
    if (flags["shot-label"]) body.shotLabel = flags["shot-label"];
    if (flags.xy) {
      const [x, y] = String(flags.xy).split(",").map(Number);
      body.xy = { x, y };
    }
  } else if (command === "scroll") {
    body.direction = flags.direction || positional[0] || "down";
    if (flags.id) body.id = flags.id;
    if (flags.amount) body.amount = Number(flags.amount);
  } else if (command === "swipe") {
    body.direction = flags.direction || positional[0] || "up";
    if (flags.id) body.id = flags.id;
    if (flags.speed) body.speed = flags.speed;
    if (flags.percentage) body.percentage = Number(flags.percentage);
  } else if (command === "type") {
    if (flags.id) body.id = flags.id;
    if (flags.label) body.label = flags.label;
    body.value = flags.value ?? flags.text ?? positional[0] ?? "";
    if (flags.clear) body.clear = true;
  } else if (command === "move-squares") {
    body.from = flags.from || positional[0];
    body.to = flags.to || positional[1];
    if (flags.orientation) body.orientation = flags.orientation;
    if (flags["board-id"]) body.boardId = flags["board-id"];
  } else if (command === "background") {
    body.seconds = Number(flags.seconds || positional[0] || 2);
  } else if (command === "appearance") {
    body.mode = flags.mode || positional[0] || "dark";
  } else if (command === "switch-persona") {
    body.persona = flags.persona || positional[0] || "beginner-improver";
  }

  const res = await fetch(`${baseUrl}/${command}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const data = await res.json();

  if (jsonOut) {
    console.log(JSON.stringify(data, null, 2));
    if (!data.ok) process.exit(1);
    return;
  }

  if (!data.ok) {
    console.error(`ERROR (${command}): ${data.error}`);
    process.exit(1);
  }

  const lines = [`OK: ${command}`];
  if (data.screenshotPath) lines.push(`Screenshot: ${data.screenshotPath}`);
  if (data.tapDispatchMs !== undefined) {
    lines.push(
      `Latency: tap=${data.tapDispatchMs}ms firstPaint=${data.firstPaintMs ?? "unchanged"}ms settled=${data.settledMs}ms`
    );
  }
  if (data.relaunchMs !== undefined) lines.push(`RelaunchMs: ${data.relaunchMs}ms`);
  if (data.resumeMs !== undefined) lines.push(`ResumeMs: ${data.resumeMs}ms`);
  if (data.slowWarning) lines.push(`⚠️ SLOW_RESPONSE: ${data.slowWarning}`);
  if (data.hierarchyError) lines.push(`⚠️ HierarchyWarning: ${data.hierarchyError}`);
  if (Array.isArray(data.elements)) {
    lines.push(`Elements (${data.elementCount}):`);
    lines.push(formatElements(data.elements));
  }
  console.log(lines.join("\n"));
}

await main();
