import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { packCore, readCorePackage } from "./core-package.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("packed @chessticize/core installs and runs from node_modules in plain Node", () => {
  const work = mkdtempSync(path.join(tmpdir(), "core-package-"));
  try {
    const { tarball, sha256, version } = packCore({ outDir: path.join(work, "out") });
    assert.equal(version, readCorePackage().version);
    assert.match(readFileSync(`${tarball}.sha256`, "utf8"), new RegExp(`^${sha256}  chessticize-core-${version}\\.tgz`));

    const listing = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).split("\n");
    assert.ok(listing.includes("package/dist/index.js"), "ships compiled JS");
    assert.ok(listing.includes("package/dist/index.d.ts"), "ships type declarations");
    assert.ok(listing.includes("package/LICENSE"), "ships the license");
    assert.ok(listing.includes("package/test/fixtures/maia2-parity-vectors.json"), "ships Maia parity vectors");
    assert.ok(!listing.some((entry) => entry.startsWith("package/src/")), "does not ship TypeScript sources");

    // Consumer project: the package lives under node_modules, where Node does not strip types.
    const consumer = path.join(work, "consumer");
    const installDir = path.join(consumer, "node_modules", "@chessticize", "core");
    mkdirSync(installDir, { recursive: true });
    execFileSync("tar", ["-xzf", tarball, "-C", installDir, "--strip-components=1"]);
    symlinkSync(path.join(repoRoot, "node_modules", "chess.js"), path.join(consumer, "node_modules", "chess.js"), "dir");

    const smoke = `
      import * as core from "@chessticize/core";
      import vectors from "@chessticize/core/maia2-parity-vectors.json" with { type: "json" };
      for (const name of ["extractGamePuzzles", "runFullGameReviewPipeline", "extractDifficultyV2Features"]) {
        if (typeof core[name] !== "function") throw new Error("missing export " + name);
      }
      const engine = { analyze: async () => [] };
      const result = await core.extractGamePuzzles({ userColor: "w", plies: [] }, engine);
      if (!Array.isArray(result.puzzles) || result.puzzles.length !== 0) throw new Error("unexpected extraction result");
      if (!vectors || typeof vectors !== "object") throw new Error("parity vectors not readable");
      console.log("ok");
    `;
    const out = execFileSync(process.execPath, ["--input-type=module", "-e", smoke], {
      cwd: consumer,
      encoding: "utf8",
    });
    assert.equal(out.trim(), "ok");
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("pack rejects a release tag that does not match the package version", () => {
  const work = mkdtempSync(path.join(tmpdir(), "core-package-"));
  try {
    assert.throws(() => packCore({ outDir: work, expectVersion: "0.0.0-mismatch" }), /does not match/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
