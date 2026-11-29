#!/usr/bin/env node
/**
 * Reproducible 1,000-game (Hikaru Chess.com + Magnus Carlsen Lichess) cold-start
 * performance scorecard against a real SQLite database.
 *
 * Usage:
 *   node --experimental-strip-types scripts/benchmark-games-1000.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  FakeGamesV1ZoneTransport,
  GAMES_V1_ZONE_NAME,
  syncGamesV1
} from "../packages/storage/src/games-sync-v1.ts";
import { PracticeService } from "../packages/storage/src/practice-service.ts";
import { SQLiteStore } from "../packages/storage/src/sqlite-store.ts";
import {
  HIKARU_MAGNUS_1000_SYNCED_AT,
  seedHikaruMagnus1000Corpus
} from "../packages/storage/test/hikaru-magnus-1000-fixture.ts";

function instrumentDb(store) {
  let sqlCalls = 0;
  let totalTextBytes = 0;
  let maxRowTextBytes = 0;
  const origPrepare = store.db.prepare.bind(store.db);

  const accountRow = (row) => {
    if (!row || typeof row !== "object") return;
    let rowBytes = 0;
    for (const v of Object.values(row)) {
      if (typeof v === "string") rowBytes += v.length;
    }
    totalTextBytes += rowBytes;
    if (rowBytes > maxRowTextBytes) maxRowTextBytes = rowBytes;
  };

  store.db.prepare = (sql) => {
    const stmt = origPrepare(sql);
    return {
      run: (...a) => {
        sqlCalls += 1;
        return stmt.run(...a);
      },
      get: (...a) => {
        sqlCalls += 1;
        const row = stmt.get(...a);
        accountRow(row);
        return row;
      },
      all: (...a) => {
        sqlCalls += 1;
        const rows = stmt.all(...a);
        for (const r of rows) accountRow(r);
        return rows;
      }
    };
  };

  return {
    reset() {
      sqlCalls = 0;
      totalTextBytes = 0;
      maxRowTextBytes = 0;
    },
    snapshot() {
      return { sqlCalls, totalTextBytes, maxRowTextBytes };
    }
  };
}

function fmtRow(label, actual, budget, pass) {
  const status = pass ? "PASS" : "FAIL";
  return `${status.padEnd(6)} ${label.padEnd(44)} actual=${actual.padEnd(20)} budget=${budget}`;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chessticize-bench-1000-"));
  const dbPath = path.join(dir, "hikaru-magnus-1000.sqlite");

  try {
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

    const settings = service.getSettings();
    service.saveSettings({
      ...settings,
      sync: { ...settings.sync, iCloudEnabled: true }
    });
    const transport = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);
    // Run initial push + echo-pull settle so cold reopen measures true steady-state (0 pulled / 0 pushed)
    await syncGamesV1(service, transport, {
      now: () => HIKARU_MAGNUS_1000_SYNCED_AT
    });
    await syncGamesV1(service, transport, {
      now: () => HIKARU_MAGNUS_1000_SYNCED_AT
    });

    const cacheRow = store.db
      .prepare("SELECT length(snapshot_json) AS bytes FROM opening_repertoire_cache LIMIT 1")
      .get();
    const snapshotBlobBytes = cacheRow?.bytes ?? 0;
    const dbBytes = fs.statSync(dbPath).size;
    store.close();

    // Cold reopen
    const coldStore = new SQLiteStore(dbPath);
    const tMigrate0 = performance.now();
    coldStore.migrate();
    const migrateMs = performance.now() - tMigrate0;
    const coldService = new PracticeService(coldStore);
    const meter = instrumentDb(coldStore);

    // 1. GamesHubScreen cold first-screen render path (bounded summary + 20 rows, no full scans!)
    meter.reset();
    const tGamesMount0 = performance.now();
    coldService.getImportedGamesSummary();
    coldService.listLinkedAccounts();
    void (coldService.countUserPuzzles() + coldService.countOpeningPuzzles());
    const firstPage = coldService.listImportedGames({ omitPgn: true, limit: 20 });
    coldService.countImportedGames();
    const gamesMountMs = performance.now() - tGamesMount0;
    const gamesMountStats = meter.snapshot();

    // 2. Cold Openings Hub cache peek
    meter.reset();
    const tOpen0 = performance.now();
    coldService.peekCachedOpeningRepertoireSnapshot({ excludeBotGames: true });
    const coldOpeningsMs = performance.now() - tOpen0;
    const coldOpeningsStats = meter.snapshot();

    // 3. Cold opening evals map load
    meter.reset();
    const tEvals0 = performance.now();
    coldService.getOpeningNodeEvalsMap();
    const coldEvalsMs = performance.now() - tEvals0;
    const coldEvalsStats = meter.snapshot();

    // 4. Steady-state cold-start iCloud GamesV1 sync (0 remote / 0 local changes)
    meter.reset();
    const tSync0 = performance.now();
    await syncGamesV1(coldService, transport, {
      now: () => HIKARU_MAGNUS_1000_SYNCED_AT
    });
    const steadySyncMs = performance.now() - tSync0;
    const steadySyncStats = meter.snapshot();

    coldStore.close();

    console.log("=== Real 1,000-Game Hikaru + Magnus Cold-Start Scorecard ===");
    console.log(
      `Corpus: ${corpus.totalGames} unique games (${corpus.uniqueOpenings} openings), ` +
        `${corpus.analyzedGames} analyzed (${corpus.plyEvalRows.toLocaleString()} ply evals), ` +
        `${corpus.userPuzzleRows} user puzzles, ` +
        `${(corpus.whiteTreeNodes + corpus.blackTreeNodes).toLocaleString()} tree nodes, ` +
        `DB ${(dbBytes / 1048576).toFixed(2)} MB`
    );
    console.log("");

    const checks = [
      [
        "Cold DB migrate",
        `${migrateMs.toFixed(1)} ms`,
        "< 50 ms",
        migrateMs < 50
      ],
      [
        "GamesHubScreen cold mount SQL (20 rows)",
        `${gamesMountMs.toFixed(1)} ms (${gamesMountStats.sqlCalls} SQL, ${firstPage.length} rows)`,
        "< 30 ms (<= 10 SQL, <= 50 rows)",
        gamesMountMs < 30 && gamesMountStats.sqlCalls <= 10 && firstPage.length <= 50
      ],
      [
        "Openings cold cache blob size",
        `${(snapshotBlobBytes / 1048576).toFixed(2)} MB (${(snapshotBlobBytes / 1024).toFixed(0)} KB)`,
        "< 512 KB",
        snapshotBlobBytes < 512 * 1024
      ],
      [
        "Openings cold peek latency (desktop V8)",
        `${coldOpeningsMs.toFixed(1)} ms (${coldOpeningsStats.sqlCalls} SQL)`,
        "< 15 ms",
        coldOpeningsMs < 15
      ],
      [
        "Opening evals cold load (1,491 rows)",
        `${coldEvalsMs.toFixed(1)} ms (${(coldEvalsStats.totalTextBytes / 1024).toFixed(0)} KB)`,
        "< 50 ms (lazy only)",
        coldEvalsMs < 50
      ],
      [
        "iCloud GamesV1 steady-state SQL count",
        `${steadySyncStats.sqlCalls} SQL (${(steadySyncStats.totalTextBytes / 1048576).toFixed(1)} MB read)`,
        "<= 30 SQL",
        steadySyncStats.sqlCalls <= 30
      ],
      [
        "iCloud GamesV1 steady-state JS CPU (V8)",
        `${steadySyncMs.toFixed(1)} ms`,
        "< 25 ms",
        steadySyncMs < 25
      ]
    ];

    for (const [label, actual, budget, pass] of checks) {
      console.log(fmtRow(label, actual, budget, pass));
    }

    const failed = checks.filter((c) => !c[3]).length;
    console.log("");
    console.log(`Summary: ${checks.length - failed}/${checks.length} passing, ${failed} reproducing real bottlenecks.`);
    process.exitCode = failed > 0 ? 1 : 0;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

await main();
