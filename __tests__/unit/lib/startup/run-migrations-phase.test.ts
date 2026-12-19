/**
 * The `run-migrations` start-up phase and the version guard's marker (#724).
 *
 * `highest_app_version` was written only after every migration succeeded, so
 * a version that changed the schema and then failed left no marker, and the
 * previous version was let in against a partly migrated database. The phase
 * now stores the marker as soon as the first migration of the run is
 * recorded.
 *
 * The real runner, ledger and version guard run here against a real SQLite
 * database; only the migration list, the process exit and the key file's
 * path are stand-ins.
 *
 * Guards:
 *   - lib/startup/phases/server.ts (`run-migrations`)
 *   - migrations/index.ts (`RunMigrationsOptions.onFirstMigrationRecorded`)
 *   - lib/startup/version-guard.ts (`storeCurrentVersion`, `checkVersionGuard`)
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

import type { Migration, MigrationResult } from '@/migrations/types';

jest.mock('@/migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/migrations/lib/progress', () => ({
  beginMigration: jest.fn(),
  endMigration: jest.fn(),
  reportProgress: jest.fn(),
}));

jest.mock('@/migrations/lib/database-utils', () => {
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  const hasTable = (name: string) =>
    !!mainDb().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name);
  return {
    closeDatabase: jest.fn(),
    waitForDatabaseReady: jest.fn(async () => true),
    detectDatabaseBackend: jest.fn(() => 'sqlite'),
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn(hasTable),
    executeSQLite: jest.fn((sql: string, params: unknown[] = []) => {
      mainDb().prepare(sql).run(...params);
    }),
    querySQLite: jest.fn((sql: string, params: unknown[] = []) => mainDb().prepare(sql).all(...params)),
    // An existing instance being upgraded: never a fresh database.
    isMainDatabaseEmpty: jest.fn(() => false),
  };
});

jest.mock('@/migrations/scripts', () => ({
  migrations: [] as unknown[],
}));

jest.mock('@/lib/startup/exit-after-failed-startup', () => ({
  exitAfterFailedStartup: jest.fn(async (reason: string) => {
    throw new Error(`process would exit: ${reason}`);
  }),
}));

jest.mock('@/lib/startup/dbkey', () => ({
  getDbKeyPath: jest.fn(() => (global as Record<string, any>).__testDbKeyPath),
}));

import { SERVER_STARTUP_PHASES } from '@/lib/startup/phases/server';
import { createStartupContext } from '@/lib/startup/phases/runner';
import { checkVersionGuard } from '@/lib/startup/version-guard';
import { migrations as registry } from '@/migrations/scripts';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const PACKAGE_JSON = path.join(process.cwd(), 'package.json');
const RUNNING_VERSION: string = JSON.parse(fs.readFileSync(PACKAGE_JSON, 'utf-8')).version;

function db(): any {
  return (global as Record<string, any>).__testMainDb;
}

function storedHighestVersion(): string | null {
  const table = db().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'instance_settings'`).get();
  if (!table) return null;
  const row = db().prepare(`SELECT "value" FROM "instance_settings" WHERE "key" = 'highest_app_version'`).get() as
    | { value: string }
    | undefined;
  return row?.value ?? null;
}

function result(id: string, success = true): MigrationResult {
  return {
    id,
    success,
    itemsAffected: 1,
    message: success ? 'ok' : 'failed',
    error: success ? undefined : 'planted failure',
    durationMs: 0,
    timestamp: new Date().toISOString(),
  };
}

function migration(id: string, overrides: Partial<Migration> = {}): Migration & { run: jest.Mock } {
  return {
    id,
    description: id,
    introducedInVersion: '1.0.0',
    shouldRun: async () => true,
    run: jest.fn(async () => result(id)),
    ...overrides,
  } as Migration & { run: jest.Mock };
}

function setRegistry(list: Migration[]): void {
  const arr = registry as Migration[];
  arr.length = 0;
  arr.push(...list);
}

async function runPhase(): Promise<void | 'halt'> {
  const phase = SERVER_STARTUP_PHASES.find((p) => p.id === 'run-migrations');
  if (!phase) throw new Error('run-migrations phase not found');
  const logger = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const ctx = createStartupContext({
    logger,
    startupState: { markMigrationsComplete: jest.fn() } as never,
    startupProgress: { publish: jest.fn() } as never,
  });
  return phase.run(ctx);
}

/** Run `fn` as an app whose package.json says `version`. */
async function asVersion<T>(version: string, fn: () => Promise<T>): Promise<T> {
  const realRead = fs.readFileSync;
  const spy = jest.spyOn(fs, 'readFileSync').mockImplementation(((file: unknown, ...rest: unknown[]) => {
    if (file === PACKAGE_JSON) return JSON.stringify({ version });
    return (realRead as (...args: unknown[]) => unknown)(file, ...rest);
  }) as typeof fs.readFileSync);
  try {
    return await fn();
  } finally {
    spy.mockRestore();
  }
}

describe('the run-migrations phase and the highest-version marker', () => {
  let tempDir: string;

  beforeEach(() => {
    jest.clearAllMocks();
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-migrations-phase-'));
    (global as Record<string, any>).__testDbKeyPath = path.join(tempDir, 'quilltap.dbkey');
    (global as Record<string, any>).__testMainDb = new Database(':memory:');
    // An existing database: it has tables, and a version older than this one.
    db().exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY)');
    db().exec('CREATE TABLE "instance_settings" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)');
    db().prepare('INSERT INTO "instance_settings" ("key", "value") VALUES (?, ?)').run('highest_app_version', '4.0.0');
  });

  afterEach(() => {
    db().close();
    (global as Record<string, any>).__testMainDb = undefined;
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it('stores the running version when the second migration fails, and an older version is then refused', async () => {
    const first = migration('alters-schema-v1', {
      run: jest.fn(async () => {
        db().exec('ALTER TABLE "characters" ADD COLUMN "added" TEXT');
        return result('alters-schema-v1');
      }),
    });
    const second = migration('fails-v1', { run: jest.fn(async () => result('fails-v1', false)) });
    const third = migration('never-reached-v1');
    setRegistry([first, second, third]);

    await expect(runPhase()).rejects.toThrow('process would exit: migrations failed');

    expect(first.run).toHaveBeenCalledTimes(1);
    expect(third.run).not.toHaveBeenCalled();
    expect(storedHighestVersion()).toBe(RUNNING_VERSION);

    const guard = await asVersion('4.0.0', () => checkVersionGuard());
    expect(guard).toEqual({ blocked: true, currentVersion: '4.0.0', highestVersion: RUNNING_VERSION });
  });

  it('stores it before the next migration runs, so a kill partway is covered too', async () => {
    let seenBySecond: string | null = null;
    setRegistry([
      migration('alters-schema-v1'),
      migration('long-pass-v1', {
        run: jest.fn(async () => {
          seenBySecond = storedHighestVersion();
          return result('long-pass-v1');
        }),
      }),
    ]);

    await runPhase();

    expect(seenBySecond).toBe(RUNNING_VERSION);
  });

  it('leaves the marker alone when the first migration to run fails, having recorded nothing', async () => {
    setRegistry([migration('fails-v1', { run: jest.fn(async () => result('fails-v1', false)) })]);

    await expect(runPhase()).rejects.toThrow('process would exit: migrations failed');

    expect(storedHighestVersion()).toBe('4.0.0');
    const guard = await asVersion('4.0.0', () => checkVersionGuard());
    expect(guard).toEqual({ blocked: false });
  });

  describe('the key file\'s floor, which no database backup carries', () => {
    const keyFile = (): string => (global as Record<string, any>).__testDbKeyPath;
    const floor = (): unknown => JSON.parse(fs.readFileSync(keyFile(), 'utf-8')).minServerVersion;

    beforeEach(() => {
      fs.writeFileSync(keyFile(), JSON.stringify({ version: 1, minServerVersion: '4.0.0' }), { mode: 0o600 });
    });

    it('is left alone by a run that fails partway, so a restored database opens under the old version', async () => {
      let seenBySecond: unknown = null;
      setRegistry([
        migration('alters-schema-v1'),
        migration('fails-v1', {
          run: jest.fn(async () => {
            seenBySecond = floor();
            return result('fails-v1', false);
          }),
        }),
      ]);

      await expect(runPhase()).rejects.toThrow('process would exit: migrations failed');

      // The database refuses the old version; the key file does not.
      expect(storedHighestVersion()).toBe(RUNNING_VERSION);
      expect(seenBySecond).toBe('4.0.0');
      expect(floor()).toBe('4.0.0');
    });

    it('is raised once the run succeeds', async () => {
      setRegistry([migration('alters-schema-v1'), migration('second-v1')]);

      await runPhase();

      expect(storedHighestVersion()).toBe(RUNNING_VERSION);
      expect(floor()).toBe(RUNNING_VERSION);
    });
  });

  it('stores the running version after a start that runs no migration', async () => {
    setRegistry([migration('nothing-to-do-v1', { shouldRun: async () => false })]);

    await runPhase();

    expect(storedHighestVersion()).toBe(RUNNING_VERSION);
  });
});
