import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  evaluateCommand,
  handleHookPayload,
  isUserVisibleUiPath,
  resolveCommandCwd
} from "./check-ui-design-review.mjs";

test("isUserVisibleUiPath matches UI sources and excludes tests, core, and docs", () => {
  assert.equal(isUserVisibleUiPath("apps/mobile/src/components/games/GamesHubScreen.tsx"), true);
  assert.equal(isUserVisibleUiPath("apps/mobile/src/theme/colors.ts"), true);
  assert.equal(isUserVisibleUiPath("apps/mobile/src/i18n/locales/de.ts"), true);
  assert.equal(isUserVisibleUiPath("apps/mobile-lab/src/Games.stories.tsx"), true);
  assert.equal(isUserVisibleUiPath("site/index.html"), true);
  assert.equal(isUserVisibleUiPath("site/styles.css"), true);

  assert.equal(isUserVisibleUiPath("apps/mobile/__tests__/gamesHub.test.tsx"), false);
  assert.equal(isUserVisibleUiPath("apps/mobile/src/components/games/GamesHubScreen.test.tsx"), false);
  assert.equal(isUserVisibleUiPath("packages/core/src/practice.ts"), false);
  assert.equal(isUserVisibleUiPath("packages/storage/src/sqlite.ts"), false);
  assert.equal(isUserVisibleUiPath("docs/agents/ui-flow-design.md"), false);
});

test("ignores non-gh-pr commands", () => {
  const result = evaluateCommand("pnpm test:unit && git status", "/tmp");
  assert.equal(result.allow, true);
});

test("allows gh pr create when diff has no user-visible UI files", () => {
  const result = evaluateCommand(
    'gh pr create --title "Core fix" --body "Fixes core rating math"',
    "/repo",
    {
      runGit: () => "packages/core/src/rating.ts\npackages/core/src/rating.test.ts\n"
    }
  );
  assert.equal(result.allow, true);
});

test("denies gh pr create when UI files changed without UI-Design-Review checkpoint", () => {
  const result = evaluateCommand(
    'gh pr create --title "Polish card" --body "Review-Result: pass"',
    "/repo",
    {
      runGit: () => "apps/mobile/src/components/practice/history/HistoryPanel.tsx\n"
    }
  );
  assert.equal(result.allow, false);
  assert.match(result.reason, /pnpm mobile:ui:review/);
  assert.match(result.reason, /HistoryPanel\.tsx/);
});

test("denies gh pr create when skipped-no-ui-delta contradicts changed UI files", () => {
  const result = evaluateCommand(
    'gh pr create --title "Polish card" --body "UI-Design-Review: skipped-no-ui-delta"',
    "/repo",
    {
      runGit: () => "apps/mobile/src/components/practice/review/ReviewPanel.tsx\n"
    }
  );
  assert.equal(result.allow, false);
  assert.match(result.reason, /skipped-no-ui-delta/);
});

test("allows gh pr create with UI-Design-Review: pass in inline body or --body-file", () => {
  const inline = evaluateCommand(
    'gh pr create --title "Polish card" --body "UI-Design-Review: pass\nUI-Review-Coverage: standard"',
    "/repo",
    {
      runGit: () => "apps/mobile/src/components/practice/review/ReviewPanel.tsx\n"
    }
  );
  assert.equal(inline.allow, true);

  const dir = mkdtempSync(path.join(os.tmpdir(), "ui-hook-test-"));
  try {
    const bodyFile = path.join(dir, "pr-body.md");
    writeFileSync(bodyFile, "UI-Design-Review: blocked\nUI-Review-Coverage: Lab passed; Duo deferred\n");
    const viaFile = evaluateCommand(
      `gh pr create --title "Polish card" --body-file "${bodyFile}"`,
      dir,
      {
        runGit: () => "site/index.html\n"
      }
    );
    assert.equal(viaFile.allow, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("resolves leading cd worktree path before running git diff", () => {
  let seenCwd = "";
  const result = evaluateCommand(
    'cd /private/tmp/my-worktree && gh pr create --title "UI" --body "no checkpoint"',
    "/repo",
    {
      runGit: (cwd) => {
        seenCwd = cwd;
        return "apps/mobile/src/components/Foo.tsx\n";
      }
    }
  );
  assert.equal(seenCwd, "/private/tmp/my-worktree");
  assert.equal(resolveCommandCwd("cd ./sub && gh pr create", "/base"), "/base/sub");
  assert.equal(result.allow, false);
});

test("gates gh pr merge based on PR files and body/comments", () => {
  const denied = evaluateCommand("gh pr merge 999 --squash", "/repo", {
    runGh: () => JSON.stringify({
      files: [{ path: "apps/mobile/src/components/games/GamesHubScreen.tsx" }],
      body: "Review-Result: pass",
      comments: []
    })
  });
  assert.equal(denied.allow, false);
  assert.match(denied.reason, /merging this PR/);

  const allowedViaComment = evaluateCommand("gh pr merge 999 --squash", "/repo", {
    runGh: () => JSON.stringify({
      files: [{ path: "apps/mobile/src/components/games/GamesHubScreen.tsx" }],
      body: "Initial body",
      comments: [{ body: "UI-Design-Review: pass\nUI-Review-Coverage: full Lab + iPad Sim" }]
    })
  });
  assert.equal(allowedViaComment.allow, true);

  const offlineFailOpen = evaluateCommand("gh pr merge 999 --squash", "/repo", {
    runGh: () => null
  });
  assert.equal(offlineFailOpen.allow, true);
});

test("formats outputs for both Antigravity and Claude Code PreToolUse contracts", () => {
  const deps = {
    runGit: () => "apps/mobile/src/components/Foo.tsx\n"
  };

  const agyDeny = handleHookPayload("agy", {
    cwd: "/repo",
    toolCall: { name: "run_command", args: { CommandLine: 'gh pr create --body "missing"' } }
  }, deps);
  assert.equal(agyDeny.decision, "deny");
  assert.match(agyDeny.reason, /pnpm mobile:ui:review/);

  const agyAllow = handleHookPayload("agy", {
    cwd: "/repo",
    toolCall: { name: "run_command", args: { CommandLine: 'gh pr create --body "UI-Design-Review: pass"' } }
  }, deps);
  assert.deepEqual(agyAllow, { decision: "allow" });

  const claudeDeny = handleHookPayload("claude", {
    cwd: "/repo",
    tool_input: { command: 'gh pr create --body "missing"' }
  }, deps);
  assert.equal(claudeDeny.hookSpecificOutput.permissionDecision, "deny");
  assert.match(claudeDeny.hookSpecificOutput.permissionDecisionReason, /pnpm mobile:ui:review/);

  const claudeAllow = handleHookPayload("claude", {
    cwd: "/repo",
    tool_input: { command: 'gh pr create --body "UI-Design-Review: pass"' }
  }, deps);
  assert.deepEqual(claudeAllow, {});
});
