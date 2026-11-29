import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { FakeGamesV1ZoneTransport, GAMES_V1_ZONE_NAME, syncGamesV1 } from "../src/games-sync-v1.ts";
import { PracticeService } from "../src/practice-service.ts";
import { SQLiteStore } from "../src/sqlite-store.ts";
import {
  HIKARU_MAGNUS_1000_SYNCED_AT,
  seedHikaruMagnus1000Corpus,
  type SeedReal1000CorpusStats
} from "./hikaru-magnus-1000-fixture.ts";

interface SqliteQueryCounter {
  reset(): void;
  readonly count: number;
  readonly maxTextBytesReturned: number;
}

function instrumentSqliteStore(store: SQLiteStore): SqliteQueryCounter {
  const db = (store as unknown as {
    db: {
      prepare(sql: string): {
        run(...args: unknown[]): unknown;
        get(...args: unknown[]): unknown;
        all(...args: unknown[]): unknown[];
      };
    };
  }).db;

  let count = 0;
  let maxTextBytesReturned = 0;

  const trackRowBytes = (row: unknown): void => {
    if (!row || typeof row !== "object") return;
    let bytes = 0;
    for (const value of Object.values(row as Record<string, unknown>)) {
      if (typeof value === "string") {
        bytes += value.length;
      }
    }
    if (bytes > maxTextBytesReturned) {
      maxTextBytesReturned = bytes;
    }
  };

  const originalPrepare = db.prepare.bind(db);
  db.prepare = (sql: string) => {
    const stmt = originalPrepare(sql);
    return {
      run: (...args: unknown[]) => {
        count += 1;
        return stmt.run(...args);
      },
      get: (...args: unknown[]) => {
        count += 1;
        const row = stmt.get(...args);
        trackRowBytes(row);
        return row;
      },
      all: (...args: unknown[]) => {
        count += 1;
        const rows = stmt.all(...args);
        for (const row of rows) {
          trackRowBytes(row);
        }
        return rows;
      }
    };
  };

  return {
    reset() {
      count = 0;
      maxTextBytesReturned = 0;
    },
    get count() {
      return count;
    },
    get maxTextBytesReturned() {
      return maxTextBytesReturned;
    }
  };
}

interface SharedReal1000Fixture {
  dir: string;
  dbPath: string;
  corpus: SeedReal1000CorpusStats;
  transport: FakeGamesV1ZoneTransport;
  openingSnapshotBlobBytes: number;
}

async function createSharedReal1000Db(): Promise<SharedReal1000Fixture> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chessticize-real-gm-1000-"));
  const dbPath = path.join(dir, "hikaru-magnus-1000.sqlite");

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

  // Prime steady-state iCloud GamesV1 baseline (initial push + echo-pull settle)
  const settings = service.getSettings();
  service.saveSettings({
    ...settings,
    sync: { ...settings.sync, iCloudEnabled: true }
  });
  const transport = new FakeGamesV1ZoneTransport(GAMES_V1_ZONE_NAME);
  await syncGamesV1(service, transport, {
    now: () => HIKARU_MAGNUS_1000_SYNCED_AT
  });
  await syncGamesV1(service, transport, {
    now: () => HIKARU_MAGNUS_1000_SYNCED_AT
  });

  const cacheRow = (
    store as unknown as {
      db: { prepare(sql: string): { get(): { bytes?: number } | undefined } };
    }
  ).db
    .prepare("SELECT length(snapshot_json) AS bytes FROM opening_repertoire_cache LIMIT 1")
    .get();
  const openingSnapshotBlobBytes = cacheRow?.bytes ?? 0;

  store.close();
  return { dir, dbPath, corpus, transport, openingSnapshotBlobBytes };
}

test("1,000 distinct real Hikaru + Magnus games SQLite cold-start benchmark suite", async (t) => {
  const fixture = await createSharedReal1000Db();

  try {
    await t.test("corpus authenticity & bounded Games first-page SQL stay fast", () => {
      assert.equal(fixture.corpus.totalGames, 1000);
      assert.equal(fixture.corpus.uniquePgns, 1000, "all 1,000 games must have unique real PGNs");
      assert.ok(
        fixture.corpus.uniqueOpenings >= 300,
        `expected rich real opening diversity (>= 300), got ${fixture.corpus.uniqueOpenings}`
      );
      assert.equal(fixture.corpus.plyEvalRows, 42_000);
      assert.ok(
        fixture.corpus.whiteTreeNodes + fixture.corpus.blackTreeNodes >= 15_000,
        `expected realistic 1,000-game opening tree (>= 15,000 nodes), got ${fixture.corpus.whiteTreeNodes + fixture.corpus.blackTreeNodes}`
      );

      const coldStore = new SQLiteStore(fixture.dbPath);
      const tMigrate0 = performance.now();
      coldStore.migrate();
      const migrateMs = performance.now() - tMigrate0;
      const coldService = new PracticeService(coldStore);
      const sqlCounter = instrumentSqliteStore(coldStore);

      const tGames0 = performance.now();
      const summary = coldService.getImportedGamesSummary();
      const firstPage = coldService.listImportedGames({ omitPgn: true, limit: 20 });
      const puzzleCount = coldService.countUserPuzzles();
      const linked = coldService.listLinkedAccounts();
      const gamesFirstPageMs = performance.now() - tGames0;
      const gamesFirstPageSql = sqlCounter.count;
      coldStore.close();

      assert.equal(summary.totalCount, 1000);
      assert.equal(firstPage.length, 20);
      assert.equal(puzzleCount, 1400);
      assert.equal(linked.length, 2);
      assert.ok(migrateMs < 50, `cold migrate took ${migrateMs.toFixed(1)}ms (expected < 50ms)`);
      assert.ok(
        gamesFirstPageMs < 30,
        `bounded Games first-page SQL took ${gamesFirstPageMs.toFixed(1)}ms (expected < 30ms)`
      );
      assert.ok(
        gamesFirstPageSql <= 10,
        `bounded Games first-page executed ${gamesFirstPageSql} SQL queries (expected <= 10)`
      );
    });

    await t.test("cold Openings Hub cache stays compact (< 512 KB) and loads in < 15ms", () => {
      const coldStore = new SQLiteStore(fixture.dbPath);
      coldStore.migrate();
      const coldService = new PracticeService(coldStore);
      const sqlCounter = instrumentSqliteStore(coldStore);

      const tSnapCold0 = performance.now();
      const coldSnap = coldService.peekCachedOpeningRepertoireSnapshot({ excludeBotGames: true });
      const snapColdMs = performance.now() - tSnapCold0;
      const snapColdMaxRowBytes = sqlCounter.maxTextBytesReturned;
      coldStore.close();

      assert.ok(coldSnap !== null);
      assert.ok(
        fixture.openingSnapshotBlobBytes < 512 * 1024,
        `opening_repertoire_cache single-row payload is ${(fixture.openingSnapshotBlobBytes / 1024).toFixed(1)} KB ` +
          `(${(fixture.openingSnapshotBlobBytes / 1048576).toFixed(2)} MB across ` +
          `${fixture.corpus.whiteTreeNodes + fixture.corpus.blackTreeNodes} nodes); must stay < 512 KB for Hermes`
      );
      assert.ok(
        snapColdMaxRowBytes < 512 * 1024,
        `cold Openings Hub read transferred ${(snapColdMaxRowBytes / 1024).toFixed(1)} KB in a single SQLite row (expected < 512 KB)`
      );
      assert.ok(
        snapColdMs < 15,
        `cold Openings Hub load took ${snapColdMs.toFixed(1)}ms on desktop Node V8 (expected < 15ms)`
      );
    });

    await t.test("steady-state cold-start iCloud syncGamesV1 is incremental (<= 30 SQL, < 25ms)", async () => {
      const coldStore = new SQLiteStore(fixture.dbPath);
      coldStore.migrate();
      const coldService = new PracticeService(coldStore);
      const sqlCounter = instrumentSqliteStore(coldStore);

      const tSync0 = performance.now();
      const steadySync = await syncGamesV1(coldService, fixture.transport, {
        now: () => HIKARU_MAGNUS_1000_SYNCED_AT
      });
      const steadySyncMs = performance.now() - tSync0;
      const steadySyncSql = sqlCounter.count;
      coldStore.close();

      assert.equal(steadySync.status, "synced");
      assert.equal(steadySync.pulledRecordCount, 0);
      assert.equal(steadySync.pushedRecordCount, 0);
      assert.ok(
        steadySyncSql <= 30,
        `steady-state cold-start syncGamesV1 executed ${steadySyncSql} synchronous SQL queries ` +
          `(expected <= 30; full-corpus export + 1,000x listGamePlyEvaluations freezes Hermes on launch)`
      );
      assert.ok(
        steadySyncMs < 25,
        `steady-state cold-start syncGamesV1 took ${steadySyncMs.toFixed(1)}ms on desktop Node V8 ` +
          `(expected < 25ms; > 400ms on V8 translates to multi-second Hermes startup freeze)`
      );
    });
  } finally {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  }
});
