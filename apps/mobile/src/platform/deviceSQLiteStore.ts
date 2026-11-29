// Mobile platform adapter; kept outside the backend/domain seam.
import { open, type DB, type Scalar } from "@op-engineering/op-sqlite";
import { NativeModules, Platform } from "react-native";
import {
  SQLitePuzzlePackSource,
  type SQLitePuzzlePackSourceOptions
} from "../../../../packages/storage/src/sqlite-puzzle-pack-source.ts";
import {
  SyncSQLiteStore,
  type SyncSqliteDatabase,
  type SyncSqliteStatement,
  type SyncSqliteValue
} from "../../../../packages/storage/src/sync-sqlite-store.ts";
import { SQLiteTacticalProfileRepository } from "../../../../packages/storage/src/tactical-profile-repository.ts";
import { MOBILE_DATABASE_LAYOUT } from "../backend/mobileDatabaseLayout.ts";

function configureWritableSqlitePragmas(nativeDb: DB): void {
  try {
    nativeDb.executeSync("PRAGMA journal_mode = WAL");
    nativeDb.executeSync("PRAGMA synchronous = NORMAL");
    nativeDb.executeSync("PRAGMA busy_timeout = 5000");
  } catch {
    // Ignore on read-only handles or lightweight test mocks without pragma support.
  }
}

export class DeviceSQLiteStore extends SyncSQLiteStore {
  private readonly nativeDb: DB;

  constructor(nativeDb: DB) {
    configureWritableSqlitePragmas(nativeDb);
    super(new OPSqliteDatabase(nativeDb), { randomId: createLocalId });
    this.nativeDb = nativeDb;
  }

  static open(name: string = MOBILE_DATABASE_LAYOUT.progressDatabaseName): DeviceSQLiteStore {
    return new DeviceSQLiteStore(open({ name }));
  }

  static openTacticalProfileRepository(
    name: string = MOBILE_DATABASE_LAYOUT.tacticalProfileCacheDatabaseName
  ): SQLiteTacticalProfileRepository {
    const location = tacticalProfileCacheLocation();
    const nativeDb = open({
      name,
      ...(location === undefined ? {} : { location })
    });
    configureWritableSqlitePragmas(nativeDb);
    return new SQLiteTacticalProfileRepository(new OPSqliteDatabase(nativeDb));
  }

  /** Raw synchronous database for small Dev-only state; callers own its schema. */
  static openDatabase(name: string): SyncSqliteDatabase {
    return new OPSqliteDatabase(open({ name }));
  }

  /** Removes a progress database file. Callers pass only names they own. */
  static deleteDatabase(name: string): void {
    open({ name }).delete();
  }

  static deleteTacticalProfileCacheDatabase(
    name: string = MOBILE_DATABASE_LAYOUT.tacticalProfileCacheDatabaseName
  ): void {
    const location = tacticalProfileCacheLocation();
    open({
      name,
      ...(location === undefined ? {} : { location })
    }).delete();
  }

  static async openReadOnlyPuzzlePack(
    name: string,
    expectedAssetBytes: number,
    options: SQLitePuzzlePackSourceOptions = {},
    obsoleteCacheNames: readonly string[] = []
  ): Promise<SQLitePuzzlePackSource> {
    const validatedObsoleteCacheNames = validateObsoleteBundledPuzzlePackCacheNames(
      obsoleteCacheNames
    );
    const bundledPack = DeviceSQLiteStore.openBundledReadOnlyPuzzlePack(
      name,
      options,
      validatedObsoleteCacheNames
    );
    if (bundledPack) {
      return bundledPack;
    }

    const copied = await moveBundledDatabaseAsset({
      filename: name,
      expectedBytes: expectedAssetBytes,
      path: MOBILE_DATABASE_LAYOUT.androidPuzzlePackAssetDirectory
    });
    if (!copied) {
      throw new Error(`Bundled puzzle pack could not be copied: ${name}`);
    }
    const pack = openReadOnlyPuzzlePackDatabase({ name }, options);
    deleteObsoleteBundledPuzzlePackCaches(validatedObsoleteCacheNames);
    return pack;
  }

  static openBundledReadOnlyPuzzlePack(
    name: string,
    options: SQLitePuzzlePackSourceOptions = {},
    obsoleteCacheNames: readonly string[] = []
  ): SQLitePuzzlePackSource | undefined {
    const validatedObsoleteCacheNames = validateObsoleteBundledPuzzlePackCacheNames(
      obsoleteCacheNames
    );
    const iosBundleLocation = Platform.OS === "ios" ? iosBundleResourceDirectory() : undefined;
    if (!iosBundleLocation) {
      return undefined;
    }
    const pack = openReadOnlyPuzzlePackDatabase({ name, location: iosBundleLocation }, options);
    deleteObsoleteBundledPuzzlePackCaches(validatedObsoleteCacheNames);
    return pack;
  }

  static canOpenBundledReadOnlyPuzzlePack(): boolean {
    return Platform.OS === "ios" && iosBundleResourceDirectory() !== undefined;
  }

  close(): void {
    this.nativeDb.close();
  }

  databasePath(): string {
    return this.nativeDb.getDbPath();
  }
}

function iosBundleResourceDirectory(): string | undefined {
  const applicationMetadata = NativeModules.ApplicationMetadata as
    | { bundleResourcePath?: unknown }
    | undefined;
  if (
    typeof applicationMetadata?.bundleResourcePath === "string"
    && applicationMetadata.bundleResourcePath.length > 0
  ) {
    return applicationMetadata.bundleResourcePath;
  }
  const sourceCode = NativeModules.SourceCode as { scriptURL?: string } | undefined;
  const scriptUrl = sourceCode?.scriptURL;
  if (!scriptUrl?.startsWith("file://")) {
    return undefined;
  }

  const scriptPath = decodeURIComponent(scriptUrl.slice("file://".length));
  const lastSlash = scriptPath.lastIndexOf("/");
  return lastSlash === -1 ? undefined : scriptPath.slice(0, lastSlash);
}

function tacticalProfileCacheLocation(): string | undefined {
  if (Platform.OS !== "ios") {
    return undefined;
  }
  const module = NativeModules.OPSQLite as
    | { IOS_LIBRARY_PATH?: string }
    | undefined;
  const libraryPath = module?.IOS_LIBRARY_PATH?.replace(/\/+$/, "");
  return libraryPath ? `${libraryPath}/Caches` : undefined;
}

function moveBundledDatabaseAsset(args: {
  filename: string;
  expectedBytes: number;
  path: string;
}): Promise<boolean> {
  const module = NativeModules.BundledPuzzlePackInstaller as
    | { installBundledPuzzlePack?: (input: typeof args) => Promise<boolean> }
    | undefined;
  if (!module?.installBundledPuzzlePack) {
    return Promise.reject(new Error("Bundled puzzle-pack installer is unavailable"));
  }
  return module.installBundledPuzzlePack(args);
}

function validateObsoleteBundledPuzzlePackCacheNames(names: readonly string[]): string[] {
  const uniqueNames = [...new Set(names)];
  for (const name of uniqueNames) {
    if (!/^bundled-core-pack(?:-v[1-9]\d*)?\.sqlite$/u.test(name)) {
      throw new Error(`Refusing to delete unexpected bundled puzzle-pack cache: ${name}`);
    }
  }
  return uniqueNames;
}

function deleteObsoleteBundledPuzzlePackCaches(names: readonly string[]): void {
  for (const name of names) {
    open({ name }).delete();
  }
}

function openReadOnlyPuzzlePackDatabase(
  input: { name: string; location?: string },
  options: SQLitePuzzlePackSourceOptions
): SQLitePuzzlePackSource {
  const nativeDb = open({
    ...input,
    readOnly: true
  } as Parameters<typeof open>[0] & { readOnly: boolean });
  try {
    return new SQLitePuzzlePackSource(new OPSqliteDatabase(nativeDb), options);
  } catch (error) {
    nativeDb.close();
    throw error;
  }
}

export class OPSqliteDatabase implements SyncSqliteDatabase {
  private readonly db: DB;

  constructor(db: DB) {
    this.db = db;
  }

  exec(sql: string): void {
    for (const statement of splitSqlStatements(sql)) {
      this.db.executeSync(statement);
    }
  }

  prepare(sql: string): SyncSqliteStatement {
    return {
      run: (...params: SyncSqliteValue[]) => {
        this.db.executeSync(sql, params as Scalar[]);
      },
      get: (...params: SyncSqliteValue[]) => this.db.executeSync(sql, params as Scalar[]).rows[0],
      all: (...params: SyncSqliteValue[]) => this.db.executeSync(sql, params as Scalar[]).rows
    };
  }
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let token = "";
  let statementTokens: string[] = [];
  let isTrigger = false;
  let triggerBodyStarted = false;
  let triggerCaseDepth = 0;
  let triggerEnded = false;
  let quote: "'" | '"' | "`" | "]" | undefined;
  let lineComment = false;
  let blockComment = false;

  const resetStatement = () => {
    current = "";
    token = "";
    statementTokens = [];
    isTrigger = false;
    triggerBodyStarted = false;
    triggerCaseDepth = 0;
    triggerEnded = false;
  };
  const consumeToken = () => {
    if (!token) {
      return;
    }
    const normalized = token.toUpperCase();
    statementTokens.push(normalized);
    token = "";
    isTrigger = statementTokens[0] === "CREATE"
      && (
        statementTokens[1] === "TRIGGER"
        || ((statementTokens[1] === "TEMP" || statementTokens[1] === "TEMPORARY")
          && statementTokens[2] === "TRIGGER")
      );
    if (!isTrigger) {
      return;
    }
    if (!triggerBodyStarted && normalized === "BEGIN") {
      triggerBodyStarted = true;
    } else if (triggerBodyStarted && normalized === "CASE") {
      triggerCaseDepth += 1;
    } else if (triggerBodyStarted && normalized === "END") {
      if (triggerCaseDepth > 0) {
        triggerCaseDepth -= 1;
      } else {
        triggerEnded = true;
      }
    }
  };
  const finishStatement = () => {
    consumeToken();
    const statement = current.trim();
    if (statement && statementTokens.length > 0) {
      statements.push(statement);
    }
    resetStatement();
  };

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index]!;
    const next = sql[index + 1];
    current += character;

    if (lineComment) {
      if (character === "\n") {
        lineComment = false;
      }
      continue;
    }
    if (blockComment) {
      if (character === "*" && next === "/") {
        current += next;
        index += 1;
        blockComment = false;
      }
      continue;
    }
    if (quote) {
      const closingQuote = quote === "]" ? "]" : quote;
      if (character !== closingQuote) {
        continue;
      }
      if (quote !== "]" && next === closingQuote) {
        current += next;
        index += 1;
        continue;
      }
      quote = undefined;
      continue;
    }
    if (character === "-" && next === "-") {
      consumeToken();
      current += next;
      index += 1;
      lineComment = true;
      continue;
    }
    if (character === "/" && next === "*") {
      consumeToken();
      current += next;
      index += 1;
      blockComment = true;
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      consumeToken();
      quote = character;
      continue;
    }
    if (character === "[") {
      consumeToken();
      quote = "]";
      continue;
    }
    if (/[A-Za-z0-9_]/.test(character)) {
      token += character;
      continue;
    }

    consumeToken();
    if (character === ";") {
      current = current.slice(0, -1);
      if (!isTrigger || triggerEnded) {
        finishStatement();
      } else {
        current += ";";
      }
    }
  }
  finishStatement();
  return statements;
}

function createLocalId(): string {
  const runtime = globalThis as typeof globalThis & { crypto?: { randomUUID?: () => string } };
  const randomUuid = runtime.crypto?.randomUUID;
  if (typeof randomUuid === "function") {
    return randomUuid.call(runtime.crypto);
  }
  return `local-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}
