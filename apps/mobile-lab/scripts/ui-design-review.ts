import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright-core";
import { LAB_DEVICE_VIEWPORTS } from "../src/labDeviceFrame.ts";
import {
  buildUiReviewVariants,
  parseUiReviewArgs,
  selectReviewStoryIds,
  type ReviewCaptureVariant
} from "../src/uiDesignReviewPlan.ts";
import {
  launchBrowser,
  readIndexedStoryIds,
  registryStoryIds,
  serve,
  storyUrl,
  waitForStoryRender
} from "./labBrowser.ts";

// One-command multi-viewport pixel capture and WCAG/dark-surface audit for
// `$chessticize-ui-design-review`. Writes PNGs and manifest.json under
// git-ignored `scratch/ui-review/`.

type AuditIssue = { kind: "text" | "surface"; detail: string };

type CaptureRecord = {
  storyId: string;
  variant: string;
  viewport: string;
  theme: "light" | "dark";
  textSize: "default" | "largest";
  locale: string;
  file: string;
  auditIssues: AuditIssue[];
  consoleErrors: string[];
  pageErrors: string[];
};

const auditScript = readFileSync(new URL("./lab-audit-page.js", import.meta.url), "utf8");
const labRoot = fileURLToPath(new URL("../", import.meta.url));
const repoRoot = resolve(labRoot, "../..");
// Same benign browser console filter as render-smoke.ts (missing favicon/static probe).
const BENIGN_CONSOLE_ERROR = /Failed to load resource/;
const PLAY_ASSERTION_WARNING = /TestingLibraryElementError/;

await main();

async function main(): Promise<void> {
  const options = parseUiReviewArgs(process.argv.slice(2));
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = resolve(options.out ?? join(repoRoot, "scratch", "ui-review", `${options.tier}-${stamp}`));
  const staticDir = join(repoRoot, "apps", "mobile-lab", "storybook-static");

  if (!options.skipBuild) {
    console.log("Building Interaction Lab Storybook...");
    execFileSync("pnpm", ["--filter", "ChessticizeMobileLab", "build-storybook"], {
      cwd: repoRoot,
      stdio: "inherit"
    });
  }

  const indexed = readIndexedStoryIds(staticDir);
  const storyIds = selectReviewStoryIds(registryStoryIds(), indexed, options.only, options.tier);
  if (storyIds.length === 0) {
    throw new Error(
      options.only.length > 0
        ? `No indexed Lab stories matched --only ${options.only.join(",")}.`
        : "No indexed Lab stories found."
    );
  }

  const variants = buildUiReviewVariants(options);
  const jobs = storyIds.flatMap((storyId) => variants.map((variant) => ({ storyId, variant })));
  console.log(
    `UI design review capture: tier=${options.tier}, stories=${storyIds.length}, `
    + `variants=${variants.length}, total=${jobs.length} captures -> ${relative(repoRoot, outDir)}`
  );

  const server = await serve(staticDir);
  const browser = await launchBrowser();
  const records: CaptureRecord[] = [];
  const failures: string[] = [];

  try {
    await mkdir(outDir, { recursive: true });
    let next = 0;
    let done = 0;

    await Promise.all(Array.from({ length: options.concurrency }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++]!;
        try {
          const record = await captureOne(
            browser,
            server.url,
            job.storyId,
            job.variant,
            outDir,
            options.settleMs,
            options.audit
          );
          records.push(record);
        } catch (error) {
          failures.push(`${job.variant.name}/${job.storyId}: ${(error as Error).message}`);
        }
        if (++done % 10 === 0 || done === jobs.length) {
          console.log(`Captured ${done}/${jobs.length}`);
        }
      }
    }));
  } finally {
    await browser.close();
    server.close();
  }

  records.sort((a, b) => a.file.localeCompare(b.file));
  const auditFlagged = records.filter((record) => record.auditIssues.length > 0);
  const errorFlagged = records.filter(
    (record) => record.consoleErrors.length > 0 || record.pageErrors.length > 0
  );

  const manifest = {
    generatedAt: new Date().toISOString(),
    gitHead: readGit(["rev-parse", "HEAD"]),
    gitDirty: readGit(["status", "--porcelain"]).length > 0,
    tier: options.tier,
    only: options.only,
    storyCount: storyIds.length,
    variantCount: variants.length,
    captureCount: records.length,
    auditFlaggedCount: auditFlagged.length,
    errorFlaggedCount: errorFlagged.length,
    failureCount: failures.length,
    failures,
    captures: records
  };

  const manifestPath = join(outDir, "manifest.json");
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log(`\nManifest: ${manifestPath}`);
  console.log(
    `Summary: ${records.length} PNGs, ${auditFlagged.length} with contrast/surface issues, `
    + `${errorFlagged.length} with runtime errors, ${failures.length} capture failures.`
  );

  if (auditFlagged.length > 0) {
    console.log("\nContrast / dark-surface audit findings:");
    for (const record of auditFlagged.slice(0, 30)) {
      const sample = record.auditIssues.slice(0, 2).map((issue) => issue.detail).join("; ");
      console.log(`  - ${record.variant}/${record.storyId} (${record.auditIssues.length}): ${sample}`);
    }
  }
  if (errorFlagged.length > 0) {
    console.log("\nRuntime / console errors:");
    for (const record of errorFlagged.slice(0, 20)) {
      const all = [...record.pageErrors, ...record.consoleErrors].slice(0, 2).join("; ");
      console.log(`  - ${record.variant}/${record.storyId}: ${all}`);
    }
  }
  if (failures.length > 0) {
    console.log("\nCapture failures:");
    for (const failure of failures) console.log(`  - ${failure}`);
  }

  console.log("\nNext step: open and pixel-inspect the PNGs listed in manifest.json per $chessticize-ui-design-review.");
  if (failures.length > 0 || errorFlagged.length > 0) {
    process.exitCode = 1;
  }
}

async function captureOne(
  browser: Browser,
  baseUrl: string,
  storyId: string,
  variant: ReviewCaptureVariant,
  outDir: string,
  settleMs: number,
  runAudit: boolean
): Promise<CaptureRecord> {
  const { width, height } = LAB_DEVICE_VIEWPORTS[variant.viewport];
  const context = await browser.newContext({
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
    viewport: { width, height }
  });
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  try {
    const page = await context.newPage();
    page.on("pageerror", (error) => pageErrors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error") {
        const text = message.text();
        if (!BENIGN_CONSOLE_ERROR.test(text) && !PLAY_ASSERTION_WARNING.test(text)) {
          consoleErrors.push(text);
        }
      }
    });
    const url = storyUrl(baseUrl, storyId, variant.viewport, variant.theme, {
      textSize: variant.textSize,
      locale: variant.locale
    });
    await page.goto(url, { waitUntil: "load" });
    await waitForStoryRender(page);
    await page.evaluate(() => document.fonts.ready);
    if (settleMs > 0) await page.waitForTimeout(settleMs);

    const variantDir = join(outDir, variant.name);
    await mkdir(variantDir, { recursive: true });
    const pngPath = join(variantDir, `${storyId}.png`);
    await page.screenshot({ path: pngPath, animations: "disabled", caret: "hide" });
    const auditIssues: AuditIssue[] = (runAudit && variant.theme === "dark")
      ? await page.evaluate(auditScript)
      : [];

    return {
      storyId,
      variant: variant.name,
      viewport: variant.viewport,
      theme: variant.theme,
      textSize: variant.textSize,
      locale: variant.locale,
      file: pngPath,
      auditIssues,
      consoleErrors,
      pageErrors
    };
  } finally {
    await context.close();
  }
}

function readGit(args: string[]): string {
  try {
    return execFileSync("git", args, { cwd: repoRoot, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}
