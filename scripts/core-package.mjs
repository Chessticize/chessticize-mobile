#!/usr/bin/env node
// Builds and packs @chessticize/core for server-side consumers.
// Usage: node scripts/core-package.mjs pack --out <dir> [--expect-version <x.y.z>]
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const coreDir = path.join(repoRoot, "packages", "core");

export function readCorePackage() {
  return JSON.parse(readFileSync(path.join(coreDir, "package.json"), "utf8"));
}

export function buildCore() {
  rmSync(path.join(coreDir, "dist"), { recursive: true, force: true });
  const tsc = path.join(repoRoot, "node_modules", ".bin", "tsc");
  execFileSync(tsc, ["-p", path.join(coreDir, "tsconfig.build.json")], { stdio: "inherit" });
}

/**
 * Builds core and writes `chessticize-core-<version>.tgz` plus a `.sha256` file to `outDir`.
 * Returns the tarball path, its SHA-256 and the package version.
 */
export function packCore({ outDir, expectVersion } = {}) {
  if (!outDir) throw new Error("outDir is required");
  const pkg = readCorePackage();
  if (expectVersion && expectVersion !== pkg.version) {
    throw new Error(`Tag version ${expectVersion} does not match packages/core version ${pkg.version}`);
  }
  mkdirSync(outDir, { recursive: true });
  buildCore();

  const licenseCopy = path.join(coreDir, "LICENSE");
  copyFileSync(path.join(repoRoot, "LICENSE"), licenseCopy);
  let packedName;
  try {
    const out = execFileSync("npm", ["pack", "--json", "--pack-destination", path.resolve(outDir)], {
      cwd: coreDir,
      encoding: "utf8",
    });
    packedName = JSON.parse(out)[0].filename;
  } finally {
    rmSync(licenseCopy, { force: true });
  }

  const tarball = path.join(path.resolve(outDir), `chessticize-core-${pkg.version}.tgz`);
  const packedPath = path.join(path.resolve(outDir), packedName);
  if (packedPath !== tarball) {
    copyFileSync(packedPath, tarball);
    rmSync(packedPath, { force: true });
  }
  const sha256 = createHash("sha256").update(readFileSync(tarball)).digest("hex");
  writeFileSync(`${tarball}.sha256`, `${sha256}  ${path.basename(tarball)}\n`);
  return { tarball, sha256, version: pkg.version };
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]?.replace(/^--/, "");
    if (!key || rest[i + 1] === undefined) throw new Error(`Invalid argument: ${rest[i]}`);
    options[key.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = rest[i + 1];
  }
  return { command, options };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { command, options } = parseArgs(process.argv.slice(2));
  if (command !== "pack") {
    console.error("Usage: node scripts/core-package.mjs pack --out <dir> [--expect-version <x.y.z>]");
    process.exit(2);
  }
  const result = packCore({ outDir: options.out, expectVersion: options.expectVersion });
  if (!existsSync(result.tarball)) throw new Error("pack did not produce a tarball");
  console.log(JSON.stringify(result));
}
