#!/usr/bin/env node
/**
 * Paired Baseline vs Candidate Chess Domain A/B Evaluator.
 *
 * Compiles provenance-checked vendored Stockfish 18 and macOS CoreML Maia-2 worker
 * into --work-dir (under /tmp/), checks out BOTH --baseline and --candidate into
 * unique per-invocation detached git worktrees (always cleaned up), and runs the
 * exact `runFullGameReviewPipeline` (with `estimateDifficulty: true`) on the exact
 * same unseen holdout games.
 *
 * Usage:
 *   node --experimental-strip-types \
 *     .codex/skills/chessticize-chess-domain-eval/scripts/run-domain-ab.mjs \
 *     --baseline origin/main \
 *     --candidate HEAD \
 *     --games /tmp/chessticize-eval/unseen-holdout.json \
 *     --work-dir /tmp/chessticize-eval
 */
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../../../.."
);
const RATING_SHIFT_THRESHOLD = 200;

function parseArgs(argv) {
  const opts = {
    baseline: "origin/main",
    candidate: "HEAD",
    games: "/tmp/chessticize-eval/unseen-holdout.json",
    workDir: "/tmp/chessticize-eval",
    maxGames: null,
    useMaia: true,
    allowDirtyCandidate: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--baseline" && argv[i + 1]) opts.baseline = argv[++i];
    else if (a === "--candidate" && argv[i + 1]) opts.candidate = argv[++i];
    else if (a === "--games" && argv[i + 1]) opts.games = path.resolve(argv[++i]);
    else if (a === "--work-dir" && argv[i + 1]) opts.workDir = path.resolve(argv[++i]);
    else if (a === "--max-games" && argv[i + 1]) opts.maxGames = Number(argv[++i]);
    else if (a === "--no-maia") opts.useMaia = false;
    else if (a === "--allow-dirty-candidate") opts.allowDirtyCandidate = true;
  }
  return opts;
}

function sha256Text(text) {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function computeStockfishProvenance(refSha) {
  const sfTree = execFileSync("git", ["rev-parse", `${refSha}:apps/mobile/native/stockfish`], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  }).trim();
  return `${sfTree}:${process.platform}:${process.arch}`;
}

function ensureStockfish(workDir, runDir, refSha, sourceRoot, allowDirty) {
  const sfBin = allowDirty ? path.join(runDir, "stockfish") : path.join(workDir, "stockfish");
  const provPath = path.join(workDir, "stockfish.provenance.json");
  const expectedProv = allowDirty
    ? `${computeStockfishProvenance(refSha)}+dirty`
    : computeStockfishProvenance(refSha);

  if (!allowDirty && fs.existsSync(sfBin) && fs.existsSync(provPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(provPath, "utf8"));
      if (saved.provenance === expectedProv) {
        return { sfBin, provenance: expectedProv };
      }
    } catch {
      // rebuild on unreadable provenance
    }
  }

  const sfSrc = fs.mkdtempSync(path.join(runDir, "sf-src-"));
  try {
    fs.cpSync(path.join(sourceRoot, "apps/mobile/native/stockfish/Stockfish/src"), sfSrc, {
      recursive: true
    });
    const resDir = path.join(sourceRoot, "apps/mobile/native/stockfish/Resources");
    for (const f of fs.readdirSync(resDir)) {
      if (f.endsWith(".nnue")) {
        fs.symlinkSync(path.join(resDir, f), path.join(sfSrc, f));
      }
    }
    fs.writeFileSync(
      path.join(sfSrc, "main.cpp"),
      `#include <memory>
#include "bitboard.h"
#include "misc.h"
#include "position.h"
#include "tune.h"
#include "uci.h"
using namespace Stockfish;
int main(int argc, char* argv[]) {
  Bitboards::init();
  Position::init();
  auto uci = std::make_unique<UCIEngine>(argc, argv);
  Tune::init(uci->engine_options());
  uci->loop();
  return 0;
}
`
    );

    const cppFiles = [];
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.name.endsWith(".cpp")) cppFiles.push(p);
      }
    };
    walk(sfSrc);

    const tmpBin = `${sfBin}.${process.pid}.tmp`;
    console.error(`Compiling vendored Stockfish 18 (${cppFiles.length} translation units)...`);
    execFileSync(
      "clang++",
      [
        "-std=c++17",
        "-O3",
        "-DNDEBUG",
        "-DUSE_PTHREADS",
        "-DIS_64BIT",
        "-DUSE_POPCNT",
        ...(process.arch === "arm64"
          ? ["-DUSE_NEON=8", "-march=armv8.2-a+dotprod", "-DUSE_NEON_DOTPROD"]
          : []),
        `-I${sfSrc}`,
        ...cppFiles,
        "-lpthread",
        "-o",
        tmpBin
      ],
      { cwd: sfSrc, stdio: "inherit" }
    );
    fs.renameSync(tmpBin, sfBin);
    if (!allowDirty) {
      fs.writeFileSync(provPath, JSON.stringify({ provenance: expectedProv, builtAt: new Date().toISOString() }, null, 2));
    }
    return { sfBin, provenance: expectedProv };
  } finally {
    fs.rmSync(sfSrc, { recursive: true, force: true });
  }
}

const MAIA_SWIFT_SOURCE = `import CoreML
import Foundation

let url = URL(fileURLWithPath: CommandLine.arguments[1])
let cfg = MLModelConfiguration()
cfg.computeUnits = .all
let model = try MLModel(contentsOf: url, configuration: cfg)
let boards = try MLMultiArray(shape: [2, 18, 8, 8], dataType: .float32)
let selfArr = try MLMultiArray(shape: [2], dataType: .int32)
let oppoArr = try MLMultiArray(shape: [2], dataType: .int32)

while let line = readLine() {
  let parts = line.split(separator: " ", maxSplits: 1)
  guard parts.count == 2, let eloCat = Int32(parts[0]), let data = Data(base64Encoded: String(parts[1])), data.count == 1152 * 4 else {
    print("ERR")
    fflush(stdout)
    continue
  }
  data.withUnsafeBytes { raw in
    let src = raw.bindMemory(to: Float.self).baseAddress!
    let dst = boards.dataPointer.assumingMemoryBound(to: Float.self)
    dst.update(from: src, count: 1152)
    (dst + 1152).update(from: src, count: 1152)
  }
  selfArr.dataPointer.assumingMemoryBound(to: Int32.self)[0] = eloCat
  selfArr.dataPointer.assumingMemoryBound(to: Int32.self)[1] = eloCat
  oppoArr.dataPointer.assumingMemoryBound(to: Int32.self)[0] = eloCat
  oppoArr.dataPointer.assumingMemoryBound(to: Int32.self)[1] = eloCat

  let provider = try MLDictionaryFeatureProvider(dictionary: [
    "boards": MLFeatureValue(multiArray: boards),
    "elos_self": MLFeatureValue(multiArray: selfArr),
    "elos_oppo": MLFeatureValue(multiArray: oppoArr)
  ])
  let out = try model.prediction(from: provider)
  let logits = out.featureValue(for: "logits_maia")!.multiArrayValue!
  let ptr = logits.dataPointer.assumingMemoryBound(to: Float.self)
  let outData = Data(bytes: ptr, count: 1880 * 4)
  print(outData.base64EncodedString())
  fflush(stdout)
}
`;

function ensureMaiaWorker(workDir) {
  if (process.platform !== "darwin") {
    throw new Error("CoreML Maia-2 evaluation requires macOS; pass --no-maia for SF-only evaluation.");
  }
  const modelPath = path.join(REPO_ROOT, "fixtures/models/maia2-rapid-int8.mlmodelc");
  const manifestPath = path.join(REPO_ROOT, "fixtures/models/maia2-rapid-int8.manifest.json");
  const weightPath = path.join(modelPath, "weights/weight.bin");
  if (!fs.existsSync(weightPath)) {
    throw new Error(
      `Missing bundled Maia-2 CoreML model at ${modelPath}. Run \`node scripts/fetch-maia2-model.mjs --coreml\` or pass --no-maia.`
    );
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const expectedWeightSha = manifest.artifacts?.coremlInt8Zip?.weightBinSha256?.replace(/^sha256:/u, "");
  const actualWeightSha = crypto.createHash("sha256").update(fs.readFileSync(weightPath)).digest("hex");
  if (expectedWeightSha && actualWeightSha !== expectedWeightSha) {
    throw new Error(`Maia-2 CoreML weight SHA mismatch (${actualWeightSha} !== ${expectedWeightSha})`);
  }

  const swiftBin = path.join(workDir, "maia_worker");
  const provPath = path.join(workDir, "maia_worker.provenance.json");
  const expectedProv = `${sha256Text(MAIA_SWIFT_SOURCE)}:${actualWeightSha}:${process.arch}`;

  if (fs.existsSync(swiftBin) && fs.existsSync(provPath)) {
    try {
      const saved = JSON.parse(fs.readFileSync(provPath, "utf8"));
      if (saved.provenance === expectedProv) {
        return { swiftBin, modelPath, provenance: expectedProv };
      }
    } catch {
      // rebuild on unreadable provenance
    }
  }

  const swiftSrc = path.join(workDir, `maia_worker.${process.pid}.swift`);
  const tmpBin = `${swiftBin}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(swiftSrc, MAIA_SWIFT_SOURCE);
    console.error("Compiling CoreML Maia-2 worker...");
    execFileSync("swiftc", ["-O", swiftSrc, "-o", tmpBin], { stdio: "inherit" });
    fs.renameSync(tmpBin, swiftBin);
    fs.writeFileSync(provPath, JSON.stringify({ provenance: expectedProv, builtAt: new Date().toISOString() }, null, 2));
    return { swiftBin, modelPath, provenance: expectedProv };
  } finally {
    fs.rmSync(swiftSrc, { force: true });
    fs.rmSync(tmpBin, { force: true });
  }
}

function writeEvalRunner(runDir) {
  const runnerPath = path.join(runDir, "eval-one-ref.mjs");
  fs.writeFileSync(
    runnerPath,
    `import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const [coreEntry, gamesPath, sfBin, maiaBin, maiaModelPath, outPath, maxGamesArg] = process.argv.slice(2);
const maxGames = maxGamesArg && maxGamesArg !== "null" ? Number(maxGamesArg) : null;
const core = await import(pathToFileURL(coreEntry).href);

const payload = JSON.parse(fs.readFileSync(gamesPath, "utf8"));
const games = (payload.games ?? payload).slice(0, maxGames ?? undefined);

let maiaProc = null;
let maiaRl = null;
const maiaQueue = [];
let maiaFailure = null;
let maiaStopping = false;
let policyModel = undefined;

function failMaiaQueue(err) {
  if (!maiaFailure) maiaFailure = err;
  while (maiaQueue.length > 0) {
    maiaQueue.shift().reject(maiaFailure);
  }
}

if (maiaBin && maiaBin !== "none") {
  if (typeof core.createMaia2HumanPolicyModel !== "function") {
    throw new Error("Target revision does not export createMaia2HumanPolicyModel; pass --no-maia.");
  }
  maiaProc = spawn(maiaBin, [maiaModelPath], { stdio: ["pipe", "pipe", "pipe"] });
  let stderrBuf = "";
  maiaProc.stderr.on("data", (d) => { stderrBuf += String(d); });
  maiaProc.on("error", (err) => failMaiaQueue(new Error(\`Maia worker error: \${err.message}\`)));
  maiaProc.on("exit", (code, sig) => {
    if (!maiaStopping) {
      failMaiaQueue(new Error(\`Maia worker exited unexpectedly (code=\${code}, sig=\${sig}): \${stderrBuf.trim()}\`));
    }
  });
  maiaRl = createInterface({ input: maiaProc.stdout });
  maiaRl.on("line", (line) => {
    const waiter = maiaQueue.shift();
    if (!waiter) return;
    if (line === "ERR") {
      const err = new Error("Maia worker returned ERR for inference request");
      if (!maiaFailure) maiaFailure = err;
      waiter.reject(err);
      return;
    }
    const buf = Buffer.from(line, "base64");
    if (buf.byteLength !== 1880 * 4) {
      const err = new Error(\`Maia worker returned invalid logit byteLength \${buf.byteLength} (expected \${1880 * 4})\`);
      if (!maiaFailure) maiaFailure = err;
      waiter.reject(err);
      return;
    }
    waiter.resolve(buf);
  });
  policyModel = core.createMaia2HumanPolicyModel({
    id: "coreml-ab",
    async runBatch(input) {
      if (maiaFailure) throw maiaFailure;
      const out = new Float32Array(input.batchSize * 1880);
      for (let i = 0; i < input.batchSize; i += 1) {
        const slice = input.boards.subarray(i * 1152, (i + 1) * 1152);
        if (slice.byteLength !== 1152 * 4) {
          throw new Error(\`Invalid board tensor slice byteLength \${slice.byteLength}\`);
        }
        const b64 = Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString("base64");
        const buf = await new Promise((resolve, reject) => {
          if (maiaFailure) { reject(maiaFailure); return; }
          maiaQueue.push({ resolve, reject });
          maiaProc.stdin.write(\`\${input.eloSelfCategories[i]} \${b64}\\n\`);
        });
        out.set(new Float32Array(buf.buffer, buf.byteOffset, 1880), i * 1880);
      }
      return out;
    },
    async unload() {}
  });
}

let sfChild = null;
let sfRl = null;
const sfListeners = new Set();
const arbiter = new core.UciEngineArbiter(
  {
    async start() {
      if (sfChild) return;
      sfChild = spawn(sfBin, [], { stdio: ["pipe", "pipe", "pipe"] });
      sfRl = createInterface({ input: sfChild.stdout });
      sfRl.on("line", (line) => {
        for (const l of [...sfListeners]) l(line);
      });
    },
    send(cmd) {
      sfChild.stdin.write(\`\${cmd}\\n\`);
    },
    onLine(listener) {
      sfListeners.add(listener);
      return () => sfListeners.delete(listener);
    },
    terminate() {
      sfRl?.close();
      if (sfChild) {
        try { sfChild.stdin.write("quit\\n"); sfChild.stdin.end(); } catch {}
        if (!sfChild.killed) sfChild.kill("SIGTERM");
      }
      sfListeners.clear();
    }
  },
  { defaultDepth: 14, defaultMultiPv: 1, defaultThreads: 1, defaultTimeoutMs: 60_000 }
);

const results = [];
const started = Date.now();
try {
  for (let i = 0; i < games.length; i += 1) {
    const g = games[i];
    const t0 = Date.now();
    const userRating =
      typeof core.normalizeGameRatingToPuzzleScale === "function"
        ? core.normalizeGameRatingToPuzzleScale(g.userRating, g.platform, g.timeClass)
        : g.userRating;

    const res = await core.runFullGameReviewPipeline({
      gameId: g.id,
      pgn: g.pgn,
      userColor: g.userColor,
      engine: arbiter,
      ...(policyModel ? { humanPolicy: policyModel } : {}),
      ...(Number.isFinite(userRating) ? { userRating } : {}),
      ...(g.timeControl ? { timeControl: g.timeControl } : {}),
      pass1Options: { depth: 10, nodes: 45_000 },
      extractionOptions: {
        deepLimit: { depth: 14, nodes: 150_000 },
        estimateDifficulty: true,
        maxPuzzlesPerGame: 6
      }
    });
    const elapsedMs = Date.now() - t0;

    const sideSummary =
      res.report.summaryBySide?.[g.userColor] ??
      (g.userColor === "w" ? res.report.white : res.report.black);
    const userAccuracy =
      g.userColor === "w"
        ? (res.report.whiteAccuracy ?? sideSummary?.accuracy ?? null)
        : (res.report.blackAccuracy ?? sideSummary?.accuracy ?? null);
    const userPlies = res.report.plies.filter((p) => p.color === g.userColor);
    const missingBestMovePlies = userPlies.filter(
      (p) => p.classification !== "book" && !p.bestMove
    ).length;

    let bookPlies = null;
    if (typeof core.isOpeningBookPosition === "function") {
      bookPlies = res.report.plies.filter(
        (p) => p.fenAfter && core.isOpeningBookPosition(p.fenAfter)
      ).length;
    }

    const plyClassifications = Object.fromEntries(
      userPlies.map((p) => [p.ply, p.classification])
    );

    const puzzles = [];
    for (const p of res.puzzles) {
      let sfOnlyRating = null;
      if (typeof core.estimateGamePuzzleDifficulty === "function") {
        const sfEst = await core.estimateGamePuzzleDifficulty(p, arbiter);
        sfOnlyRating = sfEst.rating;
      }
      const inBand =
        typeof core.isWithinReviewDifficultyBand === "function" && Number.isFinite(p.estimatedRating)
          ? core.isWithinReviewDifficultyBand(p.estimatedRating, userRating, undefined, p.ratingSource)
          : null;
      const decisionPly = p.puzzleKind === "line" ? p.ply + 1 : p.ply;
      const decisionFen =
        p.puzzleKind === "arrow_duel"
          ? (p.arrowDuel?.decisionFen ?? p.initialFen)
          : (typeof core.fenAfterUci === "function" && p.solutionMoves?.[0]
              ? (core.fenAfterUci(p.initialFen, p.solutionMoves[0]) ?? p.initialFen)
              : p.initialFen);
      puzzles.push({
        ply: p.ply,
        decisionPly,
        puzzleKind: p.puzzleKind,
        momentKind: p.momentKind,
        estimatedRating: p.estimatedRating ?? null,
        ratingSource: p.ratingSource ?? null,
        sfOnlyRating,
        inBand,
        caliberScore: p.caliberScore ?? null,
        winChanceSwing: p.winChanceSwing ?? null,
        decisionFen,
        bestMove: p.arrowDuel?.bestMove ?? p.solutionMoves?.[1] ?? null,
        blunderMove: p.arrowDuel?.blunderMove ?? p.solutionMoves?.[0] ?? null,
        themes: p.themes ?? []
      });
    }

    results.push({
      id: g.id,
      band: g.band ?? "unknown",
      timeClass: g.timeClass ?? "unknown",
      rawUserRating: g.userRating,
      userLichessRating: userRating,
      sourceEco: g.eco ?? null,
      elapsedMs,
      isComplete: res.report.isComplete,
      userAccuracy,
      classifications: sideSummary?.classifications ?? {},
      plyClassifications,
      missingBestMovePlies,
      userPlyCount: userPlies.length,
      bookPlies,
      candidateCount: res.allCandidatePuzzles.length,
      puzzleCount: puzzles.length,
      puzzles
    });

    if (maiaFailure) {
      throw maiaFailure;
    }
    if ((i + 1) % 10 === 0 || i + 1 === games.length) {
      const sec = ((Date.now() - started) / 1000).toFixed(1);
      console.error(\`  [\${path.basename(outPath)}] \${i + 1}/\${games.length} games (\${sec}s)\`);
    }
  }
  if (maiaFailure) {
    throw maiaFailure;
  }
} finally {
  maiaStopping = true;
  arbiter.terminate();
  maiaRl?.close();
  maiaProc?.kill("SIGTERM");
}

fs.writeFileSync(outPath, JSON.stringify({ totalElapsedMs: Date.now() - started, results }, null, 2));
`
  );
  return runnerPath;
}

function mean(arr) {
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
}

function quantile(arr, q) {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  const idx = (s.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

function roundOrNull(val, digits = 0) {
  return val === null || !Number.isFinite(val) ? null : Number(val.toFixed(digits));
}

function summarizeRun(games) {
  const allPuzzles = games.flatMap((g) => g.puzzles);
  const ads = allPuzzles.filter((p) => p.puzzleKind === "arrow_duel");
  const lines = allPuzzles.filter((p) => p.puzzleKind === "line");
  const adRatings = ads.map((p) => p.estimatedRating).filter(Number.isFinite);
  const lineRatings = lines.map((p) => p.estimatedRating).filter(Number.isFinite);
  const missingRatingCount = allPuzzles.filter((p) => !Number.isFinite(p.estimatedRating)).length;
  // Restrict Maia-vs-SF parity strictly to puzzles actually rated by Maia-2 (`maia2_sf_*`)
  const maiaSfDiffs = allPuzzles
    .filter(
      (p) =>
        typeof p.ratingSource === "string" &&
        p.ratingSource.startsWith("maia2_sf") &&
        Number.isFinite(p.estimatedRating) &&
        Number.isFinite(p.sfOnlyRating)
    )
    .map((p) => p.estimatedRating - p.sfOnlyRating);
  const clsTotals = { book: 0, best: 0, great: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, missed_win: 0 };
  for (const g of games) {
    for (const k of Object.keys(clsTotals)) clsTotals[k] += g.classifications?.[k] ?? 0;
  }
  const bookPliesValues = games.map((g) => g.bookPlies).filter(Number.isFinite);
  return {
    games: games.length,
    meanElapsedMs: roundOrNull(mean(games.map((g) => g.elapsedMs)), 0),
    meanAccuracy: roundOrNull(mean(games.map((g) => g.userAccuracy).filter(Number.isFinite)), 2),
    missingBestMovePlies: games.reduce((s, g) => s + g.missingBestMovePlies, 0),
    bookPliesTotal: bookPliesValues.length > 0 ? bookPliesValues.reduce((a, b) => a + b, 0) : null,
    classifications: clsTotals,
    totalCandidates: games.reduce((s, g) => s + g.candidateCount, 0),
    totalPuzzles: allPuzzles.length,
    missingRatingCount,
    arrowDuels: ads.length,
    lines: lines.length,
    inBandAll: allPuzzles.filter((p) => p.inBand === true).length,
    inBandAd: ads.filter((p) => p.inBand === true).length,
    adRating: {
      mean: roundOrNull(mean(adRatings), 0),
      p10: roundOrNull(quantile(adRatings, 0.1), 0),
      p50: roundOrNull(quantile(adRatings, 0.5), 0),
      p90: roundOrNull(quantile(adRatings, 0.9), 0),
      floor400: adRatings.filter((r) => r <= 405).length,
      ceil3200: adRatings.filter((r) => r >= 3195).length
    },
    lineRating: {
      mean: roundOrNull(mean(lineRatings), 0),
      p50: roundOrNull(quantile(lineRatings, 0.5), 0)
    },
    maiaMinusSf: {
      n: maiaSfDiffs.length,
      mean: roundOrNull(mean(maiaSfDiffs), 1),
      mae: roundOrNull(mean(maiaSfDiffs.map(Math.abs)), 1)
    }
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.workDir, { recursive: true });

  const baseSha = execFileSync("git", ["rev-parse", `${opts.baseline}^{commit}`], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  }).trim();
  const candSha = execFileSync("git", ["rev-parse", `${opts.candidate}^{commit}`], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  }).trim();

  if (opts.allowDirtyCandidate && opts.candidate !== "HEAD") {
    throw new Error("--allow-dirty-candidate can only be used with --candidate HEAD");
  }

  const maia = opts.useMaia ? ensureMaiaWorker(opts.workDir) : null;
  const runDir = fs.mkdtempSync(path.join(opts.workDir, "run-"));
  const runnerPath = writeEvalRunner(runDir);
  const ownedWorktrees = [];

  const createWorktree = (label, sha) => {
    const wt = path.join(runDir, `wt-${label}`);
    execFileSync("git", ["worktree", "add", "--detach", wt, sha], {
      cwd: REPO_ROOT,
      stdio: "inherit"
    });
    ownedWorktrees.push(wt);
    fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(wt, "node_modules"));
    return wt;
  };

  const cleanupOwnedWorktrees = () => {
    for (const wt of ownedWorktrees) {
      try {
        const nm = path.join(wt, "node_modules");
        if (fs.lstatSync(nm).isSymbolicLink()) fs.unlinkSync(nm);
      } catch {}
      const res = spawnSync("git", ["worktree", "remove", "--force", wt], {
        cwd: REPO_ROOT,
        encoding: "utf8"
      });
      if (res.status !== 0) {
        console.error(`Warning: failed to remove temporary worktree ${wt}: ${res.stderr}`);
      }
    }
    fs.rmSync(runDir, { recursive: true, force: true });
  };

  try {
    const wtBase = createWorktree("baseline", baseSha);
    // Always evaluate --candidate from an isolated worktree unless --allow-dirty-candidate is explicitly passed
    const candRoot = opts.allowDirtyCandidate ? REPO_ROOT : createWorktree("candidate", candSha);
    const sfInfo = ensureStockfish(opts.workDir, runDir, candSha, candRoot, opts.allowDirtyCandidate);

    const baseOut = path.join(runDir, "baseline-results.json");
    const candOut = path.join(runDir, "candidate-results.json");

    console.error(`\nRunning BASELINE (${opts.baseline} @ ${baseSha.slice(0, 8)})...`);
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        runnerPath,
        path.join(wtBase, "packages/core/src/index.ts"),
        opts.games,
        sfInfo.sfBin,
        maia?.swiftBin ?? "none",
        maia?.modelPath ?? "none",
        baseOut,
        String(opts.maxGames)
      ],
      { cwd: wtBase, stdio: "inherit" }
    );

    const candLabel = opts.allowDirtyCandidate ? `${candSha.slice(0, 8)}+dirty` : candSha.slice(0, 8);
    console.error(`\nRunning CANDIDATE (${opts.candidate} @ ${candLabel})...`);
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        runnerPath,
        path.join(candRoot, "packages/core/src/index.ts"),
        opts.games,
        sfInfo.sfBin,
        maia?.swiftBin ?? "none",
        maia?.modelPath ?? "none",
        candOut,
        String(opts.maxGames)
      ],
      { cwd: candRoot, stdio: "inherit" }
    );

    const baseData = JSON.parse(fs.readFileSync(baseOut, "utf8"));
    const candData = JSON.parse(fs.readFileSync(candOut, "utf8"));

    const bands = ["all", "novice", "improver", "club", "master"];
    const summaryByBand = {};
    for (const band of bands) {
      const bSub = band === "all" ? baseData.results : baseData.results.filter((g) => g.band === band);
      const cSub = band === "all" ? candData.results : candData.results.filter((g) => g.band === band);
      if (bSub.length === 0) continue;
      summaryByBand[band] = {
        baseline: summarizeRun(bSub),
        candidate: summarizeRun(cSub)
      };
    }

    // Paired puzzle-level diff by (gameId, decisionPly) + classification flips + missing-rating regressions
    const gained = [];
    const dropped = [];
    const ratingShifted = [];
    const ratingMissingDiffs = [];
    const kindFlipped = [];
    const classificationFlips = [];
    const accuracyDiffs = [];

    const candById = new Map(candData.results.map((g) => [g.id, g]));
    if (baseData.results.length !== candData.results.length || baseData.results.some((bg) => !candById.has(bg.id))) {
      throw new Error(
        `Baseline (${baseData.results.length}) and candidate (${candData.results.length}) game ID sets do not match.`
      );
    }

    for (const bg of baseData.results) {
      const cg = candById.get(bg.id);
      if (Number.isFinite(bg.userAccuracy) && Number.isFinite(cg.userAccuracy)) {
        accuracyDiffs.push({
          id: bg.id,
          band: bg.band,
          base: bg.userAccuracy,
          cand: cg.userAccuracy,
          delta: cg.userAccuracy - bg.userAccuracy
        });
      }
      for (const [plyStr, cCls] of Object.entries(cg.plyClassifications ?? {})) {
        const bCls = bg.plyClassifications?.[plyStr];
        if (bCls && bCls !== cCls) {
          classificationFlips.push({
            gameId: cg.id,
            band: cg.band,
            ply: Number(plyStr),
            from: bCls,
            to: cCls
          });
        }
      }
      const bMap = new Map(bg.puzzles.map((p) => [p.decisionPly ?? p.ply, p]));
      const cMap = new Map(cg.puzzles.map((p) => [p.decisionPly ?? p.ply, p]));
      for (const [dPly, cp] of cMap) {
        const bp = bMap.get(dPly);
        if (!bp) {
          gained.push({ gameId: cg.id, band: cg.band, userRating: cg.userLichessRating, ...cp });
          if (!Number.isFinite(cp.estimatedRating)) {
            ratingMissingDiffs.push({
              gameId: cg.id,
              band: cg.band,
              decisionPly: dPly,
              baseRating: null,
              candRating: null,
              reason: "gained_unrated"
            });
          }
        } else {
          if (bp.puzzleKind !== cp.puzzleKind) {
            kindFlipped.push({
              gameId: cg.id,
              band: cg.band,
              decisionPly: dPly,
              from: bp.puzzleKind,
              to: cp.puzzleKind,
              baseRating: bp.estimatedRating,
              candRating: cp.estimatedRating
            });
          }
          const bFinite = Number.isFinite(bp.estimatedRating);
          const cFinite = Number.isFinite(cp.estimatedRating);
          if (bFinite !== cFinite) {
            ratingMissingDiffs.push({
              gameId: cg.id,
              band: cg.band,
              decisionPly: dPly,
              baseRating: bp.estimatedRating,
              candRating: cp.estimatedRating,
              reason: bFinite ? "became_unrated" : "became_rated"
            });
          } else if (bFinite && cFinite && Math.abs(cp.estimatedRating - bp.estimatedRating) >= RATING_SHIFT_THRESHOLD) {
            ratingShifted.push({
              gameId: cg.id,
              band: cg.band,
              decisionPly: dPly,
              puzzleKind: cp.puzzleKind,
              userRating: cg.userLichessRating,
              baseRating: bp.estimatedRating,
              candRating: cp.estimatedRating,
              delta: cp.estimatedRating - bp.estimatedRating,
              baseInBand: bp.inBand,
              candInBand: cp.inBand,
              winChanceSwing: cp.winChanceSwing,
              bestMove: cp.bestMove,
              blunderMove: cp.blunderMove,
              decisionFen: cp.decisionFen
            });
          }
        }
      }
      for (const [dPly, bp] of bMap) {
        if (!cMap.has(dPly)) {
          dropped.push({ gameId: bg.id, band: bg.band, userRating: bg.userLichessRating, ...bp });
        }
      }
    }

    const report = {
      provenance: {
        stockfish: sfInfo.provenance,
        maia: maia?.provenance ?? "disabled"
      },
      baseline: { ref: opts.baseline, sha: baseSha, totalElapsedMs: baseData.totalElapsedMs },
      candidate: {
        ref: opts.candidate,
        sha: opts.allowDirtyCandidate ? `${candSha}+dirty` : candSha,
        totalElapsedMs: candData.totalElapsedMs
      },
      gamesPath: opts.games,
      ratingShiftThreshold: RATING_SHIFT_THRESHOLD,
      summaryByBand,
      pairedDiffs: {
        gainedCount: gained.length,
        droppedCount: dropped.length,
        kindFlippedCount: kindFlipped.length,
        ratingShiftedCount: ratingShifted.length,
        ratingMissingDiffsCount: ratingMissingDiffs.length,
        classificationFlipsCount: classificationFlips.length,
        meanAccuracyDelta: roundOrNull(mean(accuracyDiffs.map((x) => x.delta)), 2),
        gained: gained.slice(0, 40),
        dropped: dropped.slice(0, 40),
        kindFlipped,
        ratingMissingDiffs,
        ratingShifted: ratingShifted.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 40),
        classificationFlipsSample: classificationFlips.slice(0, 40)
      }
    };

    const reportPath = path.join(opts.workDir, "ab-report.json");
    const tmpReportPath = `${reportPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpReportPath, JSON.stringify(report, null, 2));
    fs.renameSync(tmpReportPath, reportPath);
    console.log(
      JSON.stringify(
        {
          reportPath,
          summaryByBand,
          pairedCounts: {
            gained: gained.length,
            dropped: dropped.length,
            kindFlipped: kindFlipped.length,
            ratingShifted: ratingShifted.length,
            ratingMissingDiffs: ratingMissingDiffs.length,
            classificationFlips: classificationFlips.length,
            meanAccuracyDelta: report.pairedDiffs.meanAccuracyDelta
          }
        },
        null,
        2
      )
    );
  } finally {
    cleanupOwnedWorktrees();
  }
}

main();
