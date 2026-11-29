#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// PreToolUse guard for `gh pr create` and `gh pr merge`.
// Allows non-UI changes silently; when user-visible UI files changed, requires
// `UI-Design-Review: pass` (or `blocked` with an explicit deferral/blocker note)
// per `.codex/skills/chessticize-ui-design-review/SKILL.md`.

const UI_PATH_PATTERNS = [
  /^apps\/mobile\/src\/components\//,
  /^apps\/mobile\/src\/screens\//,
  /^apps\/mobile\/src\/navigation\//,
  /^apps\/mobile\/src\/theme\//,
  /^apps\/mobile\/src\/i18n\/locales\//,
  /^apps\/mobile-lab\/src\/.*\.stories\.tsx?$/,
  /^site\/(?:.+\.(?:html|css)|assets\/.+)$/
];

const NON_UI_EXCLUSIONS = [
  /(?:^|\/)__tests__\//,
  /\.(?:test|spec)\.[jt]sx?$/,
  /\.md$/i
];

export function isUserVisibleUiPath(filePath) {
  const normalized = filePath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (NON_UI_EXCLUSIONS.some((pattern) => pattern.test(normalized))) {
    return false;
  }
  return UI_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function detectGhPrCommand(commandLine) {
  if (!commandLine || typeof commandLine !== "string") return null;
  const match = /(?:^|[;&|\n]\s*)(?:env\s+\S+=\S+\s+)*gh\s+pr\s+(create|merge)\b/.exec(commandLine);
  if (!match) return null;
  return {
    action: match[1],
    commandLine
  };
}

export function resolveCommandCwd(commandLine, fallbackCwd) {
  const cdMatch = /^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(commandLine ?? "");
  if (!cdMatch) return fallbackCwd || process.cwd();
  const target = cdMatch[1] ?? cdMatch[2] ?? cdMatch[3];
  return path.isAbsolute(target) ? target : path.resolve(fallbackCwd || process.cwd(), target);
}

export function extractUiReviewVerdict(text) {
  if (!text || typeof text !== "string") return null;
  const match = /UI-Design-Review:\s*(pass|skipped-no-ui-delta|blocked)\b/i.exec(text);
  return match ? match[1].toLowerCase() : null;
}

export function extractBodyTextFromPrCreate(commandLine, cwd) {
  // Check --body-file / -F first
  const fileMatch = /(?:--body-file|-F)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(commandLine);
  if (fileMatch) {
    const bodyPath = fileMatch[1] ?? fileMatch[2] ?? fileMatch[3];
    const resolved = path.isAbsolute(bodyPath) ? bodyPath : path.resolve(cwd, bodyPath);
    if (existsSync(resolved)) {
      try {
        return readFileSync(resolved, "utf8");
      } catch {
        // Fall through to commandLine scan
      }
    }
  }
  // Inline --body / heredoc is present directly in commandLine
  return commandLine;
}

export function extractBaseBranch(commandLine) {
  const match = /(?:--base|-B)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(commandLine);
  return match ? (match[1] ?? match[2] ?? match[3]) : "main";
}

export function extractPrTargetFromMerge(commandLine) {
  const match = /gh\s+pr\s+merge\s+([^\s-][^\s]*)/.exec(commandLine);
  return match ? match[1] : null;
}

export function evaluateCommand(commandLine, cwd, deps = {}) {
  const detected = detectGhPrCommand(commandLine);
  if (!detected) {
    return { allow: true };
  }

  const effectiveCwd = resolveCommandCwd(commandLine, cwd);
  const runGit = deps.runGit ?? defaultRunGit;
  const runGh = deps.runGh ?? defaultRunGh;

  if (detected.action === "create") {
    const baseBranch = extractBaseBranch(commandLine);
    const changedFiles = getChangedFilesAgainstBase(effectiveCwd, baseBranch, runGit);
    const uiFiles = changedFiles.filter(isUserVisibleUiPath);
    if (uiFiles.length === 0) {
      return { allow: true };
    }

    const bodyText = extractBodyTextFromPrCreate(commandLine, effectiveCwd);
    const verdict = extractUiReviewVerdict(bodyText);
    if (verdict === "pass" || verdict === "blocked") {
      return { allow: true };
    }
    return {
      allow: false,
      reason: buildDenyReason("creating this PR", uiFiles, verdict)
    };
  }

  // `gh pr merge`
  const prTarget = extractPrTargetFromMerge(commandLine);
  const prInfo = readPrInfo(effectiveCwd, prTarget, runGh);
  if (!prInfo) {
    // Fail open if `gh pr view` cannot reach GitHub (offline/sandbox/unauthenticated).
    return { allow: true };
  }
  const uiFiles = prInfo.files.filter(isUserVisibleUiPath);
  if (uiFiles.length === 0) {
    return { allow: true };
  }
  const combinedText = [prInfo.body, ...prInfo.comments].join("\n");
  const verdict = extractUiReviewVerdict(combinedText);
  if (verdict === "pass" || verdict === "blocked") {
    return { allow: true };
  }
  return {
    allow: false,
    reason: buildDenyReason("merging this PR", uiFiles, verdict)
  };
}

function buildDenyReason(actionPhrase, uiFiles, verdict) {
  const sample = uiFiles.slice(0, 4).join(", ") + (uiFiles.length > 4 ? ` (+${uiFiles.length - 4} more)` : "");
  const mismatch = verdict === "skipped-no-ui-delta"
    ? "PR declares `UI-Design-Review: skipped-no-ui-delta`, but user-visible UI files changed"
    : "PR is missing `UI-Design-Review: pass` (or `blocked` with explicit reason)";
  return `${mismatch}: ${sample}. Before ${actionPhrase}, run \`pnpm mobile:ui:review --only <story>\` and complete $chessticize-ui-design-review (plus targeted native Simulator capture if native boundaries changed), then record \`UI-Design-Review: pass\` and \`UI-Review-Coverage: ...\` in the PR body.`;
}

function getChangedFilesAgainstBase(cwd, baseBranch, runGit) {
  const refsToTry = [`origin/${baseBranch}...HEAD`, `${baseBranch}...HEAD`];
  for (const range of refsToTry) {
    const output = runGit(cwd, ["diff", "--name-only", range]);
    if (output !== null) {
      return output.split("\n").map((line) => line.trim()).filter(Boolean);
    }
  }
  return [];
}

function readPrInfo(cwd, prTarget, runGh) {
  const args = ["pr", "view"];
  if (prTarget) args.push(prTarget);
  args.push("--json", "files,body,comments");
  const raw = runGh(cwd, args);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return {
      files: Array.isArray(parsed.files) ? parsed.files.map((item) => item?.path).filter(Boolean) : [],
      body: typeof parsed.body === "string" ? parsed.body : "",
      comments: Array.isArray(parsed.comments)
        ? parsed.comments.map((item) => item?.body).filter((item) => typeof item === "string")
        : []
    };
  } catch {
    return null;
  }
}

function defaultRunGit(cwd, args) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

function defaultRunGh(cwd, args) {
  try {
    return execFileSync("gh", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

export function handleHookPayload(mode, payload, deps = {}) {
  const commandLine = mode === "agy"
    ? payload?.toolCall?.args?.CommandLine
    : payload?.tool_input?.command;
  const cwd = payload?.cwd || process.cwd();
  const result = evaluateCommand(commandLine, cwd, deps);

  if (mode === "agy") {
    return result.allow
      ? { decision: "allow" }
      : { decision: "deny", reason: result.reason };
  }
  return result.allow
    ? {}
    : {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: result.reason
        }
      };
}

function runCli() {
  const mode = process.argv.includes("--claude-hook") ? "claude" : "agy";
  let raw = "";
  try {
    raw = readFileSync(0, "utf8");
  } catch {
    raw = "";
  }
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = {};
    }
  }
  const output = handleHookPayload(mode, payload);
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli();
}
