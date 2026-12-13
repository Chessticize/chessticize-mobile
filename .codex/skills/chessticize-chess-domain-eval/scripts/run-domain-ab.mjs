#!/usr/bin/env node
/**
 * Paired Baseline vs Candidate Chess Domain A/B Evaluator.
 *
 * Compiles vendored Stockfish 18 and macOS CoreML Maia-2 worker into --work-dir
 * (under /tmp/), checks out --baseline into a temporary detached git worktree,
 * and runs the exact `runFullGameReviewPipeline` (with `estimateDifficulty: true`)
 * of BOTH baseline and candidate on the exact same unseen holdout games.
 *
 * Usage:
 *   node --experimental-strip-types \
 *     .codex/skills/chessticize-chess-domain-eval/scripts/run-domain-ab.mjs \
 *     --baseline ios-v2.1.0-build-1 \
 *     --candidate HEAD \
 *     --games /tmp/chessticize-eval/unseen-holdout.json \
 *     --work-dir /tmp/chessticize-eval
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const REPO_ROOT = path.resolve(
  path.dirname(new URL(import.meta.url).pathname),
  "../../../.."
);

function parseArgs(argv) {
  const opts = {
    baseline: "origin/main",
    candidate: "HEAD",
    games: "/tmp/chessticize-eval/unseen-holdout.json",
    workDir: "/tmp/chessticize-eval",
    maxGames: null,
    useMaia: true
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--baseline" && argv[i + 1]) opts.baseline = argv[++i];
    else if (a === "--candidate" && argv[i + 1]) opts.candidate = argv[++i];
    else if (a === "--games" && argv[i + 1]) opts.games = path.resolve(argv[++i]);
    else if (a === "--work-dir" && argv[i + 1]) opts.workDir = path.resolve(argv[++i]);
    else if (a === "--max-games" && argv[i + 1]) opts.maxGames = Number(argv[++i]);
    else if (a === "--no-maia") opts.useMaia = false;
  }
  return opts;
}

function ensureStockfish(workDir) {
  const sfBin = path.join(workDir, "stockfish");
  if (fs.existsSync(sfBin)) return sfBin;

  const sfSrc = path.join(workDir, "sf-src");
  fs.rmSync(sfSrc, { recursive: true, force: true });
  fs.cpSync(path.join(REPO_ROOT, "apps/mobile/native/stockfish/Stockfish/src"), sfSrc, {
    recursive: true
  });
  const resDir = path.join(REPO_ROOT, "apps/mobile/native/stockfish/Resources");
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
      sfBin
    ],
    { cwd: sfSrc, stdio: "inherit" }
  );
  return sfBin;
}

function ensureMaiaWorker(workDir) {
  const modelPath = path.join(REPO_ROOT, "fixtures/models/maia2-rapid-int8.mlmodelc");
  if (process.platform !== "darwin" || !fs.existsSync(modelPath)) {
    return null;
  }
  const swiftBin = path.join(workDir, "maia_worker");
  if (!fs.existsSync(swiftBin)) {
    const swiftSrc = path.join(workDir, "maia_worker.swift");
    fs.writeFileSync(
      swiftSrc,
      `import CoreML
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
  guard parts.count == 2, let eloCat = Int32(parts[0]), let data = Data(base64Encoded: String(parts[1])) else {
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
`
    );
    console.error("Compiling CoreML Maia-2 worker...");
    execFileSync("swiftc", ["-O", swiftSrc, "-o", swiftBin], { stdio: "inherit" });
  }
  return { swiftBin, modelPath };
}

function writeEvalRunner(workDir) {
  const runnerPath = path.join(workDir, "eval-one-ref.mjs");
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
let policyModel = undefined;
if (maiaBin && maiaBin !== "none" && typeof core.createMaia2HumanPolicyModel === "function") {
  maiaProc = spawn(maiaBin, [maiaModelPath]);
  maiaRl = createInterface({ input: maiaProc.stdout });
  maiaRl.on("line", (l) => maiaQueue.shift()?.(l));
  policyModel = core.createMaia2HumanPolicyModel({
    id: "coreml-ab",
    async runBatch(input) {
      const out = new Float32Array(input.batchSize * 1880);
      for (let i = 0; i < input.batchSize; i += 1) {
        const slice = input.boards.subarray(i * 1152, (i + 1) * 1152);
        const b64 = Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString("base64");
        const resp = await new Promise((res) => {
          maiaQueue.push(res);
          maiaProc.stdin.write(\`\${input.eloSelfCategories[i]} \${b64}\\n\`);
        });
        const buf = Buffer.from(resp, "base64");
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
    // Reset Stockfish hash between games so paired baseline vs candidate runs are deterministic.
    if (typeof arbiter.newGame === "function") {
      await arbiter.newGame();
    }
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

    // Opening book ply coverage check (if available in this revision)
    let bookPlies = null;
    if (typeof core.isOpeningBookPosition === "function") {
      bookPlies = res.report.plies.filter(
        (p) => p.fenAfter && core.isOpeningBookPosition(p.fenAfter)
      ).length;
    }

    // Measure SF-only parity on selected puzzles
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
      puzzles.push({
        ply: p.ply,
        puzzleKind: p.puzzleKind,
        momentKind: p.momentKind,
        estimatedRating: p.estimatedRating ?? null,
        ratingSource: p.ratingSource ?? null,
        sfOnlyRating,
        inBand,
        caliberScore: p.caliberScore ?? null,
        decisionFen: p.arrowDuel?.decisionFen ?? p.initialFen,
        bestMove: p.arrowDuel?.bestMove ?? p.solutionMoves?.[1] ?? null,
        blunderMove: p.arrowDuel?.blunderMove ?? p.solutionMoves?.[0] ?? null,
        tags: p.tags ?? []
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
      missingBestMovePlies,
      userPlyCount: userPlies.length,
      bookPlies,
      candidateCount: res.allCandidatePuzzles.length,
      puzzleCount: puzzles.length,
      puzzles
    });

    if ((i + 1) % 10 === 0 || i + 1 === games.length) {
      const sec = ((Date.now() - started) / 1000).toFixed(1);
      console.error(\`  [\${path.basename(outPath)}] \${i + 1}/\${games.length} games (\${sec}s)\`);
    }
  }
} finally {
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
  return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : NaN;
}

function quantile(arr, q) {
  if (!arr.length) return NaN;
  const s = [...arr].sort((a, b) => a - b);
  const idx = (s.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return s[lo] + (s[hi] - s[lo]) * (idx - lo);
}

function summarizeRun(games) {
  const allPuzzles = games.flatMap((g) => g.puzzles);
  const ads = allPuzzles.filter((p) => p.puzzleKind === "arrow_duel");
  const lines = allPuzzles.filter((p) => p.puzzleKind === "line");
  const adRatings = ads.map((p) => p.estimatedRating).filter(Number.isFinite);
  const lineRatings = lines.map((p) => p.estimatedRating).filter(Number.isFinite);
  const sfDiffs = allPuzzles
    .filter((p) => Number.isFinite(p.estimatedRating) && Number.isFinite(p.sfOnlyRating))
    .map((p) => p.estimatedRating - p.sfOnlyRating);
  const clsTotals = { book: 0, best: 0, great: 0, good: 0, inaccuracy: 0, mistake: 0, blunder: 0, missed_win: 0 };
  for (const g of games) {
    for (const k of Object.keys(clsTotals)) clsTotals[k] += g.classifications?.[k] ?? 0;
  }
  return {
    games: games.length,
    meanElapsedMs: Number(mean(games.map((g) => g.elapsedMs)).toFixed(0)),
    meanAccuracy: Number(mean(games.map((g) => g.userAccuracy).filter(Number.isFinite)).toFixed(2)),
    missingBestMovePlies: games.reduce((s, g) => s + g.missingBestMovePlies, 0),
    classifications: clsTotals,
    totalCandidates: games.reduce((s, g) => s + g.candidateCount, 0),
    totalPuzzles: allPuzzles.length,
    arrowDuels: ads.length,
    lines: lines.length,
    inBandAll: allPuzzles.filter((p) => p.inBand === true).length,
    inBandAd: ads.filter((p) => p.inBand === true).length,
    adRating: {
      mean: Number(mean(adRatings).toFixed(0)),
      p10: Number(quantile(adRatings, 0.1).toFixed(0)),
      p50: Number(quantile(adRatings, 0.5).toFixed(0)),
      p90: Number(quantile(adRatings, 0.9).toFixed(0)),
      floor400: adRatings.filter((r) => r <= 405).length,
      ceil3200: adRatings.filter((r) => r >= 3195).length
    },
    lineRating: {
      mean: Number(mean(lineRatings).toFixed(0)),
      p50: Number(quantile(lineRatings, 0.5).toFixed(0))
    },
    maiaMinusSf: {
      mean: Number(mean(sfDiffs).toFixed(1)),
      mae: Number(mean(sfDiffs.map(Math.abs)).toFixed(1))
    }
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.workDir, { recursive: true });

  const baseSha = execFileSync("git", ["rev-parse", opts.baseline], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const candSha = execFileSync("git", ["rev-parse", opts.candidate], { cwd: REPO_ROOT, encoding: "utf8" }).trim();
  const sfBin = ensureStockfish(opts.workDir);
  const maia = opts.useMaia ? ensureMaiaWorker(opts.workDir) : null;
  const runnerPath = writeEvalRunner(opts.workDir);

  const wtBase = path.join(opts.workDir, "wt-baseline");
  const wtCand = opts.candidate === "HEAD" ? null : path.join(opts.workDir, "wt-candidate");

  const cleanupWorktree = (wt) => {
    if (!wt) return;
    try {
      const nm = path.join(wt, "node_modules");
      if (fs.existsSync(nm)) fs.unlinkSync(nm);
    } catch {}
    spawnSync("git", ["worktree", "remove", "--force", wt], { cwd: REPO_ROOT, stdio: "ignore" });
    fs.rmSync(wt, { recursive: true, force: true });
  };

  try {
    cleanupWorktree(wtBase);
    execFileSync("git", ["worktree", "add", "--detach", wtBase, baseSha], { cwd: REPO_ROOT, stdio: "inherit" });
    fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(wtBase, "node_modules"));

    let candRoot = REPO_ROOT;
    if (wtCand) {
      cleanupWorktree(wtCand);
      execFileSync("git", ["worktree", "add", "--detach", wtCand, candSha], { cwd: REPO_ROOT, stdio: "inherit" });
      fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(wtCand, "node_modules"));
      candRoot = wtCand;
    }

    const baseOut = path.join(opts.workDir, "baseline-results.json");
    const candOut = path.join(opts.workDir, "candidate-results.json");

    console.error(`\nRunning BASELINE (${opts.baseline} @ ${baseSha.slice(0, 8)})...`);
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        runnerPath,
        path.join(wtBase, "packages/core/src/index.ts"),
        opts.games,
        sfBin,
        maia?.swiftBin ?? "none",
        maia?.modelPath ?? "none",
        baseOut,
        String(opts.maxGames)
      ],
      { cwd: wtBase, stdio: "inherit" }
    );

    console.error(`\nRunning CANDIDATE (${opts.candidate} @ ${candSha.slice(0, 8)})...`);
    execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        runnerPath,
        path.join(candRoot, "packages/core/src/index.ts"),
        opts.games,
        sfBin,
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

    // Paired puzzle-level diff by (gameId, ply)
    const gained = [];
    const dropped = [];
    const ratingShifted = [];
    const kindFlipped = [];
    const accuracyDiffs = [];

    for (let i = 0; i < baseData.results.length; i += 1) {
      const bg = baseData.results[i];
      const cg = candData.results[i];
      if (Number.isFinite(bg.userAccuracy) && Number.isFinite(cg.userAccuracy)) {
        accuracyDiffs.push({ id: bg.id, band: bg.band, base: bg.userAccuracy, cand: cg.userAccuracy, delta: cg.userAccuracy - bg.userAccuracy });
      }
      const bMap = new Map(bg.puzzles.map((p) => [p.ply, p]));
      const cMap = new Map(cg.puzzles.map((p) => [p.ply, p]));
      for (const [ply, cp] of cMap) {
        const bp = bMap.get(ply);
        if (!bp) {
          gained.push({ gameId: cg.id, band: cg.band, userRating: cg.userLichessRating, ...cp });
        } else {
          if (bp.puzzleKind !== cp.puzzleKind) {
            kindFlipped.push({ gameId: cg.id, band: cg.band, ply, from: bp.puzzleKind, to: cp.puzzleKind, baseRating: bp.estimatedRating, candRating: cp.estimatedRating });
          }
          if (Number.isFinite(bp.estimatedRating) && Number.isFinite(cp.estimatedRating) && Math.abs(cp.estimatedRating - bp.estimatedRating) >= 150) {
            ratingShifted.push({
              gameId: cg.id,
              band: cg.band,
              ply,
              puzzleKind: cp.puzzleKind,
              userRating: cg.userLichessRating,
              baseRating: bp.estimatedRating,
              candRating: cp.estimatedRating,
              delta: cp.estimatedRating - bp.estimatedRating,
              baseInBand: bp.inBand,
              candInBand: cp.inBand,
              bestMove: cp.bestMove,
              blunderMove: cp.blunderMove,
              decisionFen: cp.decisionFen
            });
          }
        }
      }
      for (const [ply, bp] of bMap) {
        if (!cMap.has(ply)) {
          dropped.push({ gameId: bg.id, band: bg.band, userRating: bg.userLichessRating, ...bp });
        }
      }
    }

    const report = {
      baseline: { ref: opts.baseline, sha: baseSha, totalElapsedMs: baseData.totalElapsedMs },
      candidate: { ref: opts.candidate, sha: candSha, totalElapsedMs: candData.totalElapsedMs },
      gamesPath: opts.games,
      summaryByBand,
      pairedDiffs: {
        gainedCount: gained.length,
        droppedCount: dropped.length,
        kindFlippedCount: kindFlipped.length,
        ratingShiftedCount: ratingShifted.length,
        meanAccuracyDelta: Number(mean(accuracyDiffs.map((x) => x.delta)).toFixed(2)),
        gained: gained.slice(0, 40),
        dropped: dropped.slice(0, 40),
        kindFlipped,
        ratingShifted: ratingShifted.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta)).slice(0, 40)
      }
    };

    const reportPath = path.join(opts.workDir, "ab-report.json");
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ reportPath, summaryByBand, pairedCounts: { gained: gained.length, dropped: dropped.length, kindFlipped: kindFlipped.length, ratingShifted: ratingShifted.length, meanAccuracyDelta: report.pairedDiffs.meanAccuracyDelta } }, null, 2));
  } finally {
    cleanupWorktree(wtBase);
    cleanupWorktree(wtCand);
  }
}

main();
