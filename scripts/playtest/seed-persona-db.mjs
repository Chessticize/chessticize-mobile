#!/usr/bin/env node
/**
 * Persona SQLite database seeder for Chessticize Automated User Playtesting.
 *
 * Builds realistic, offline-reproducible SQLite databases for different chess
 * player personas — using REAL Stockfish game analysis and opening node evals
 * so the playtester agent interacts with real chess blunders, Arrow Duels,
 * opening leaks, and realistic data volume.
 *
 * Usage:
 *   node --experimental-strip-types scripts/playtest/seed-persona-db.mjs \
 *     --persona beginner-improver \
 *     --out scratch/playtest/beginner.sqlite
 *
 *   node --experimental-strip-types scripts/playtest/seed-persona-db.mjs \
 *     --persona heavy-1000 \
 *     --udid <IOS_SIMULATOR_UDID>
 *
 * Supported personas:
 *   - beginner-improver : ~1150-1300 Chess.com learner with 120 real amateur games
 *                         (16 real Stockfish-analyzed + 104 unanalyzed + 40 real
 *                         opening node evals + primed openings cache & puzzles)
 *   - heavy-1000        : Active 1,000-game player (533 Hikaru + 467 Magnus, 700
 *                         analyzed, top 6 real Stockfish-analyzed, 19k tree nodes)
 *   - fresh-first-use   : Clean brand-new install for onboarding & empty states
 */
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  UciEngineArbiter,
  runFullGameReviewPipeline
} from "../../packages/core/src/index.ts";
import {
  inferUserGameMetaFromStoredGame,
  storedGamePlyEvalFromEvaluation
} from "../../packages/storage/src/game-review-store.ts";
import { PracticeService } from "../../packages/storage/src/practice-service.ts";
import { SQLiteStore } from "../../packages/storage/src/sqlite-store.ts";
import { seedHikaruMagnus1000Corpus } from "../../packages/storage/test/hikaru-magnus-1000-fixture.ts";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "../..");
const BEGINNER_FIXTURE_PATH = path.resolve(
  REPO_ROOT,
  "fixtures/playtest/beginner-improver-120.json.gz"
);
const CACHE_DIR = path.resolve(REPO_ROOT, "scratch/playtest/cache");
const DEFAULT_BUNDLE_ID = "com.chessticize.mobile";
const DB_FILENAME = "chessticize-mobile.sqlite";

function parseArgs(argv) {
  const opts = {
    persona: "beginner-improver",
    out: null,
    udid: null,
    bundleId: DEFAULT_BUNDLE_ID,
    noCache: false,
    analyzedGames: null,
    openingNodes: null
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--persona" && argv[i + 1]) opts.persona = argv[++i];
    else if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (a === "--udid" && argv[i + 1]) opts.udid = argv[++i];
    else if (a === "--bundle-id" && argv[i + 1]) opts.bundleId = argv[++i];
    else if (a === "--no-cache") opts.noCache = true;
    else if (a === "--analyzed-games" && argv[i + 1]) opts.analyzedGames = Number(argv[++i]);
    else if (a === "--opening-nodes" && argv[i + 1]) opts.openingNodes = Number(argv[++i]);
    else if (a === "--help" || a === "-h") {
      console.log(
        "Usage: seed-persona-db.mjs --persona <beginner-improver|heavy-1000|fresh-first-use> [--out <file>] [--udid <sim-udid>] [--no-cache]"
      );
      process.exit(0);
    }
  }
  return opts;
}

function findStockfishBinary() {
  const candidates = [
    process.env.STOCKFISH_BIN,
    "/opt/homebrew/bin/stockfish",
    "/usr/local/bin/stockfish",
    "stockfish"
  ].filter(Boolean);
  for (const bin of candidates) {
    const probe = spawnSync(bin, ["quit"], { encoding: "utf8", timeout: 3000 });
    if (!probe.error) {
      return bin;
    }
  }
  throw new Error(
    "Stockfish binary not found. Install via `brew install stockfish` or set STOCKFISH_BIN."
  );
}

function createHostStockfishArbiter(stockfishBin) {
  let child = null;
  let rl = null;
  const listeners = new Set();

  const transport = {
    async start() {
      if (child) return;
      child = spawn(stockfishBin, [], { stdio: ["pipe", "pipe", "pipe"] });
      child.stderr.setEncoding("utf8");
      rl = createInterface({ input: child.stdout });
      rl.on("line", (line) => {
        for (const listener of [...listeners]) {
          listener(line);
        }
      });
    },
    send(command) {
      if (!child || !child.stdin.writable) {
        throw new Error("Stockfish process is not running.");
      }
      child.stdin.write(`${command}\n`);
    },
    onLine(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    terminate() {
      if (rl) {
        rl.close();
        rl = null;
      }
      if (child) {
        try {
          child.stdin.write("quit\n");
          child.stdin.end();
        } catch {
          // ignore
        }
        if (!child.killed) {
          child.kill("SIGTERM");
        }
        child = null;
      }
      listeners.clear();
    }
  };

  const arbiter = new UciEngineArbiter(transport, {
    defaultDepth: 14,
    defaultMultiPv: 1,
    defaultTimeoutMs: 60_000
  });
  return {
    arbiter,
    dispose() {
      arbiter.terminate();
    }
  };
}

async function analyzeRealGamesWithStockfish(store, service, games, options) {
  const { arbiter, dispose } = createHostStockfishArbiter(options.stockfishBin);
  let puzzlesCreated = 0;
  let analyzedCount = 0;
  try {
    for (const game of games) {
      const userRating =
        game.userColor === "w" ? game.white?.rating : game.black?.rating;
      const result = await runFullGameReviewPipeline({
        gameId: game.id,
        pgn: game.pgn,
        userColor: game.userColor,
        engine: arbiter,
        timeControl: game.timeControl,
        ...(typeof userRating === "number" ? { userRating } : {}),
        pass1Options: {
          depth: options.pass1Depth ?? 10,
          nodes: options.pass1Nodes ?? 45_000
        },
        extractionOptions: {
          deepLimit: {
            depth: options.deepDepth ?? 14,
            nodes: options.deepNodes ?? 150_000
          }
        }
      });

      if (!result.report.isComplete || result.report.plies.length === 0) {
        continue;
      }

      const puzzlePlySet = new Set(result.puzzles.map((p) => p.ply));
      store.saveGamePlyEvaluations(
        game.id,
        result.report.plies.map((item) =>
          storedGamePlyEvalFromEvaluation(game.id, item, puzzlePlySet.has(item.ply))
        ),
        {
          analysisStatus: "complete",
          analysisCheckpointPly: result.report.checkpointPly,
          whiteAccuracy: result.report.whiteAccuracy,
          blackAccuracy: result.report.blackAccuracy
        }
      );

      const stored = store.replaceGameUserPuzzles(
        game.id,
        result.puzzles,
        inferUserGameMetaFromStoredGame(game, {})
      );
      puzzlesCreated += stored.length;
      analyzedCount += 1;
    }

    let openingEvalsSaved = 0;
    if ((options.openingNodeBudget ?? 0) > 0) {
      const initialSnap = service.getOpeningRepertoireSnapshot({
        excludeBotGames: true,
        requireFullTrees: true
      });
      const candidates = [
        ...Object.values(initialSnap.trees.white.nodes),
        ...Object.values(initialSnap.trees.black.nodes)
      ]
        .filter((n) => (n.visits ?? 0) >= 2 && n.minPly >= 1 && n.minPly <= 16)
        .sort((a, b) => (b.visits ?? 0) - (a.visits ?? 0) || a.minPly - b.minPly);

      const seenFen = new Set();
      const targets = [];
      for (const node of candidates) {
        if (seenFen.has(node.fenKey)) continue;
        seenFen.add(node.fenKey);
        targets.push(node);
        if (targets.length >= options.openingNodeBudget) break;
      }

      const nowIso = options.nowIso;
      for (const node of targets) {
        const lines = await arbiter.analyze({
          fen: node.fullFen,
          multiPv: 3,
          depth: 12,
          nodes: 60_000,
          priority: "batch"
        });
        if (!lines || lines.length === 0) continue;
        service.saveOpeningNodeEval({
          fenKey: node.fenKey,
          depth: lines[0]?.depth || 12,
          requestedMultiPv: 3,
          lines: lines
            .map((line) => ({
              move: line.move || line.pv[0] || "",
              score: line.score,
              pv: [...line.pv]
            }))
            .filter((l) => l.move.length >= 4),
          updatedAt: nowIso
        });
        openingEvalsSaved += 1;
      }
    }

    return { analyzedCount, puzzlesCreated, openingEvalsSaved };
  } finally {
    dispose();
  }
}

async function buildBeginnerImproverDb(dbPath, opts) {
  if (!fs.existsSync(BEGINNER_FIXTURE_PATH)) {
    throw new Error(`Missing beginner fixture at ${BEGINNER_FIXTURE_PATH}`);
  }
  const games = JSON.parse(
    zlib.gunzipSync(fs.readFileSync(BEGINNER_FIXTURE_PATH)).toString("utf8")
  );
  const nowIso = "2026-11-29T18:00:00.000Z";
  const createdAt = "2026-11-20T18:00:00.000Z";

  const store = new SQLiteStore(dbPath);
  store.migrate();
  const service = new PracticeService(store);

  service.upsertLinkedAccount({
    platform: "chess_com",
    username: "AlexBeginner",
    lastSyncedAt: nowIso,
    createdAt
  });
  service.upsertImportedGames(games, nowIso);

  const stockfishBin = findStockfishBinary();
  const analyzeCount = opts.analyzedGames ?? 16;
  const openingNodeBudget = opts.openingNodes ?? 60;

  // Pick a balanced slice of Rapid + Blitz games (excluding tiny <10 ply games)
  const interestingGames = games
    .filter((g) => (g.pgn?.length ?? 0) > 220)
    .slice(0, analyzeCount);

  console.error(
    `[seed-persona] Analyzing ${interestingGames.length} real amateur games + ${openingNodeBudget} opening nodes with Stockfish...`
  );
  const stats = await analyzeRealGamesWithStockfish(store, service, interestingGames, {
    stockfishBin,
    openingNodeBudget,
    nowIso
  });

  // Prime opening repertoire cache & sync opening puzzles
  const snap = service.getOpeningRepertoireSnapshot({
    excludeBotGames: true,
    requireFullTrees: true
  });
  const syncedOpeningPuzzles = service.syncOpeningPuzzlesFromSnapshot(snap, nowIso);

  const userPuzzles = service.listUserPuzzles({ includeArchived: false });
  const wAnalysis = snap.whiteAnalysis ?? snap.analysis?.white;
  const bAnalysis = snap.blackAnalysis ?? snap.analysis?.black;
  const summary = {
    persona: "beginner-improver",
    totalGames: games.length,
    analyzedGames: stats.analyzedCount,
    userPuzzles: userPuzzles.length,
    openingEvals: stats.openingEvalsSaved,
    openingPuzzles: Array.isArray(syncedOpeningPuzzles)
      ? syncedOpeningPuzzles.length
      : service.countOpeningPuzzles(),
    whiteActiveLeaks: wAnalysis?.activeLeaks?.length ?? 0,
    blackActiveLeaks: bAnalysis?.activeLeaks?.length ?? 0,
    whiteBlindSpots: wAnalysis?.practicalBlindSpots?.length ?? 0,
    blackBlindSpots: bAnalysis?.practicalBlindSpots?.length ?? 0
  };
  store.close();
  return summary;
}

async function buildHeavy1000Db(dbPath, opts) {
  const store = new SQLiteStore(dbPath);
  store.migrate();
  const service = new PracticeService(store);
  const corpus = seedHikaruMagnus1000Corpus(store, service, {
    analyzedGameCount: 700,
    pliesPerAnalyzedGame: 60,
    openingEvalCount: 1500,
    openingPuzzleCount: 40,
    primeOpeningCache: true
  });

  // Replace the top 6 games with real Stockfish analysis so clicking into recent
  // Game Review / Puzzles in the simulator shows authentic chess positions & graphs
  const stockfishBin = findStockfishBinary();
  const topGames = service.listImportedGames({ limit: opts.analyzedGames ?? 6 });
  console.error(
    `[seed-persona] Enriching top ${topGames.length} games of heavy-1000 with real Stockfish evals...`
  );
  const realStats = await analyzeRealGamesWithStockfish(store, service, topGames, {
    stockfishBin,
    openingNodeBudget: 0,
    nowIso: "2026-11-28T12:00:00.000Z"
  });

  // Re-prime compact cache after updating top games
  service.getOpeningRepertoireSnapshot({ excludeBotGames: true });
  store.close();
  return {
    persona: "heavy-1000",
    ...corpus,
    realStockfishTopGames: realStats.analyzedCount,
    realStockfishTopPuzzles: realStats.puzzlesCreated
  };
}

async function buildFreshFirstUseDb(dbPath) {
  const store = new SQLiteStore(dbPath);
  store.migrate();
  store.close();
  return { persona: "fresh-first-use", totalGames: 0 };
}

function cacheKeyFor(persona, opts) {
  const hash = crypto.createHash("sha256");
  hash.update(persona);
  hash.update(String(opts.analyzedGames ?? "default"));
  hash.update(String(opts.openingNodes ?? "default"));
  if (persona === "beginner-improver" && fs.existsSync(BEGINNER_FIXTURE_PATH)) {
    hash.update(fs.readFileSync(BEGINNER_FIXTURE_PATH));
  }
  const schemaSrc = path.resolve(REPO_ROOT, "packages/storage/src/sync-sqlite-store.ts");
  if (fs.existsSync(schemaSrc)) {
    hash.update(String(fs.statSync(schemaSrc).size));
  }
  return hash.digest("hex").slice(0, 12);
}

function installDbIntoSimulator(dbPath, udid, bundleId) {
  const containerRes = spawnSync(
    "xcrun",
    ["simctl", "get_app_container", udid, bundleId, "data"],
    { encoding: "utf8" }
  );
  if (containerRes.status !== 0) {
    throw new Error(
      `Failed to locate app container for ${bundleId} on simulator ${udid}: ${containerRes.stderr}`
    );
  }
  const dataDir = containerRes.stdout.trim();
  const libraryDir = path.join(dataDir, "Library");
  fs.mkdirSync(libraryDir, { recursive: true });

  // Terminate app first if running so SQLite doesn't hold stale file descriptors
  spawnSync("xcrun", ["simctl", "terminate", udid, bundleId], { stdio: "ignore" });

  const dest = path.join(libraryDir, DB_FILENAME);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    const target = `${dest}${suffix}`;
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
    }
  }
  fs.copyFileSync(dbPath, dest);
  return dest;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const key = cacheKeyFor(opts.persona, opts);
  const cachedPath = path.join(CACHE_DIR, `${opts.persona}-${key}.sqlite`);
  const cachedMetaPath = path.join(CACHE_DIR, `${opts.persona}-${key}.json`);

  let summary;
  if (!opts.noCache && fs.existsSync(cachedPath) && fs.existsSync(cachedMetaPath)) {
    summary = JSON.parse(fs.readFileSync(cachedMetaPath, "utf8"));
    summary.cached = true;
  } else {
    const tmpPath = `${cachedPath}.tmp`;
    if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
    if (opts.persona === "beginner-improver") {
      summary = await buildBeginnerImproverDb(tmpPath, opts);
    } else if (opts.persona === "heavy-1000") {
      summary = await buildHeavy1000Db(tmpPath, opts);
    } else if (opts.persona === "fresh-first-use") {
      summary = await buildFreshFirstUseDb(tmpPath);
    } else {
      throw new Error(`Unknown persona: ${opts.persona}`);
    }
    fs.renameSync(tmpPath, cachedPath);
    fs.writeFileSync(cachedMetaPath, JSON.stringify(summary, null, 2));
    summary.cached = false;
  }

  if (opts.out) {
    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.copyFileSync(cachedPath, opts.out);
    summary.outPath = opts.out;
  }

  if (opts.udid) {
    summary.installedPath = installDbIntoSimulator(cachedPath, opts.udid, opts.bundleId);
  }

  summary.dbBytes = fs.statSync(cachedPath).size;
  summary.cachePath = cachedPath;
  console.log(JSON.stringify(summary, null, 2));
}

await main();
