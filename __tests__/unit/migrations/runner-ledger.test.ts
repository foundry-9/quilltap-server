/**
 * The migration ledger (`migrations/state.ts`) against a real SQLite
 * database, alone and under the runner.
 *
 * #725: a ledger read that failed was answered as an empty ledger, and the
 * next save deleted every row and wrote back only that boot's. A failed read
 * is now an error that fails the run, and a write adds its own rows and
 * touches no other.
 *
 * #745: a first boot that stopped partway left a database that was no longer
 * "fresh" at the next boot, so the migrations of its birth release that the
 * first boot never reached stayed armed. The runner now writes a marker when
 * a fresh run starts and honours it until a run finishes clean.
 *
 * Guards:
 *   - migrations/state.ts (`loadMigrationState`, `recordCompletedMigration`,
 *     `recordBaselinedMigrations`, the fresh-run marker)
 *   - migrations/index.ts (the ledger read and the ledger write in the run,
 *     `resolveFreshRun`)
 */

import fs from 'fs';
import path from 'path';

import type { Migration, MigrationResult } from '../../../migrations/types';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  beginMigration: jest.fn(),
  endMigration: jest.fn(),
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    closeDatabase: jest.fn(),
    waitForDatabaseReady: jest.fn(async () => true),
    detectDatabaseBackend: jest.fn(() => 'sqlite'),
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    executeSQLite: jest.fn((sql: string, params: unknown[] = []) => {
      mainDb().prepare(sql).run(...params);
    }),
    querySQLite: jest.fn((sql: string, params: unknown[] = []) => mainDb().prepare(sql).all(...params)),
    isMainDatabaseEmpty: jest.fn(() => {
      const rows = mainDb()
        .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
        .all() as Array<{ name: string }>;
      return rows.every((row) => row.name === 'migrations_state' || row.name === 'migrations_metadata');
    }),
  };
});

jest.mock('../../../migrations/scripts', () => ({
  migrations: [] as unknown[],
}));

// These suites are about the chain; the bootstrap has its own
// (runner-bootstrap.test.ts), so here it declines every database.
jest.mock('../../../migrations/bootstrap', () => ({
  createInstanceAtCurrentSchema: jest.fn(() => ({ created: false, reason: 'not under test' })),
}));

import { MigrationRunner } from '../../../migrations';
import {
  loadMigrationState,
  recordBaselinedMigrations,
  recordCompletedMigration,
  getQuilltapVersion,
  readFreshRunVersion,
  writeFreshRunVersion,
} from '../../../migrations/state';
import { querySQLite } from '../../../migrations/lib/database-utils';
import { migrations as registry } from '../../../migrations/scripts';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const LEDGER_DDL = `
  CREATE TABLE "migrations_state" (
    "id" TEXT PRIMARY KEY,
    "completedAt" TEXT NOT NULL,
    "quilltapVersion" TEXT NOT NULL,
    "itemsAffected" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT
  )
`;

function db(): any {
  return (global as Record<string, any>).__testMainDb;
}

function ledgerIds(): string[] {
  return (db().prepare('SELECT id FROM migrations_state ORDER BY id').all() as Array<{ id: string }>).map((r) => r.id);
}

function plantRow(id: string, quilltapVersion = '4.0.0'): void {
  db()
    .prepare('INSERT INTO migrations_state (id, completedAt, quilltapVersion, itemsAffected, message) VALUES (?, ?, ?, 0, ?)')
    .run(id, '2026-01-01T00:00:00.000Z', quilltapVersion, 'planted');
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

/** Make the next ledger SELECT fail, as an I/O error on the file would. */
function failNextLedgerRead(): void {
  (querySQLite as jest.Mock).mockImplementationOnce(() => {
    throw new Error('disk I/O error');
  });
}

describe('the migration ledger', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (global as Record<string, any>).__testMainDb = new Database(':memory:');
  });

  afterEach(() => {
    db().close();
    (global as Record<string, any>).__testMainDb = undefined;
  });

  describe('a failed read', () => {
    it('throws instead of answering an empty ledger', async () => {
      db().exec(LEDGER_DDL);
      plantRow('sqlite-initial-schema-v1');
      failNextLedgerRead();

      await expect(loadMigrationState()).rejects.toThrow('disk I/O error');
      expect(ledgerIds()).toEqual(['sqlite-initial-schema-v1']);
    });

    it('fails the run, runs nothing and leaves every row in place', async () => {
      db().exec(LEDGER_DDL);
      plantRow('sqlite-initial-schema-v1');
      plantRow('already-done-v1');
      const already = migration('already-done-v1');
      const pending = migration('pending-v1');
      setRegistry([already, pending]);
      failNextLedgerRead();

      const outcome = await new MigrationRunner().runMigrations();

      expect(outcome.success).toBe(false);
      expect(outcome.error).toMatch(/ledger could not be read/);
      expect(already.run).not.toHaveBeenCalled();
      expect(pending.run).not.toHaveBeenCalled();
      expect(ledgerIds()).toEqual(['already-done-v1', 'sqlite-initial-schema-v1']);

      // The read works again at the next start: only the pending one runs.
      const second = await new MigrationRunner().runMigrations();
      expect(second.success).toBe(true);
      expect(already.run).not.toHaveBeenCalled();
      expect(pending.run).toHaveBeenCalledTimes(1);
      expect(ledgerIds()).toEqual(['already-done-v1', 'pending-v1', 'sqlite-initial-schema-v1']);
    });
  });

  describe('a write', () => {
    it('adds the completed migration and keeps rows the in-memory ledger does not hold', async () => {
      db().exec(LEDGER_DDL);
      plantRow('sqlite-initial-schema-v1');
      plantRow('older-v1');
      const short = { completedMigrations: [], lastChecked: '', quilltapVersion: 'test' };

      const next = await recordCompletedMigration(short, result('new-v1'));

      expect(ledgerIds()).toEqual(['new-v1', 'older-v1', 'sqlite-initial-schema-v1']);
      expect(next.completedMigrations.map((r) => r.id)).toEqual(['new-v1']);
    });

    it('writes baselined migrations beside the rows already there', async () => {
      db().exec(LEDGER_DDL);
      plantRow('sqlite-initial-schema-v1');
      const short = { completedMigrations: [], lastChecked: '', quilltapVersion: 'test' };

      await recordBaselinedMigrations(short, [
        { id: 'legacy-a', reason: 'nothing to convert' },
        { id: 'legacy-b', reason: 'nothing to convert' },
      ]);

      expect(ledgerIds()).toEqual(['legacy-a', 'legacy-b', 'sqlite-initial-schema-v1']);
      const row = db().prepare('SELECT message FROM migrations_state WHERE id = ?').get('legacy-a') as { message: string };
      expect(row.message).toBe('Baselined without running: nothing to convert');
    });

    it('replaces the row of a migration recorded twice', async () => {
      const state = await loadMigrationState();
      const once = await recordCompletedMigration(state, result('repeat-v1'));
      const twice = await recordCompletedMigration(once, { ...result('repeat-v1'), itemsAffected: 7 });

      expect(ledgerIds()).toEqual(['repeat-v1']);
      expect(twice.completedMigrations).toHaveLength(1);
      expect(twice.completedMigrations[0].itemsAffected).toBe(7);
    });

    it('throws when the row cannot be written, and writes no file in its place', async () => {
      const state = await loadMigrationState();
      db().exec('DROP TABLE migrations_state');
      db().exec('CREATE VIEW migrations_state AS SELECT 1 AS id');
      const fallbackFile = path.join(process.cwd(), 'data', 'settings', 'migrations.json');
      const existedBefore = fs.existsSync(fallbackFile);

      await expect(recordCompletedMigration(state, result('unwritable-v1'))).rejects.toThrow();

      expect(fs.existsSync(fallbackFile)).toBe(existedBefore);
    });

    it('fails the run when a migration ran but could not be recorded', async () => {
      await loadMigrationState();
      const first = migration('first-v1', {
        run: jest.fn(async () => {
          db().exec('DROP TABLE migrations_state');
          db().exec('CREATE VIEW migrations_state AS SELECT 1 AS id');
          return result('first-v1');
        }),
        resumable: true,
      });
      const second = migration('second-v1');
      setRegistry([first, second]);

      const outcome = await new MigrationRunner().runMigrations();

      expect(outcome.success).toBe(false);
      expect(outcome.failed).toEqual(['first-v1']);
      expect(outcome.migrationsRun).toBe(0);
      expect(outcome.results).toHaveLength(1);
      expect(outcome.results[0].success).toBe(false);
      expect(second.run).not.toHaveBeenCalled();
    });
  });

  describe('the ledger tables', () => {
    it('are both created on an empty database', async () => {
      const state = await loadMigrationState();

      expect(state.completedMigrations).toEqual([]);
      const tables = (db().prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name);
      expect(tables).toEqual(['migrations_metadata', 'migrations_state']);
    });

    it('load when migrations_state exists and migrations_metadata does not', async () => {
      db().exec(LEDGER_DDL);
      plantRow('sqlite-initial-schema-v1', '4.12.0');

      const state = await loadMigrationState();

      expect(state.completedMigrations.map((r) => r.id)).toEqual(['sqlite-initial-schema-v1']);
      expect(db().prepare(`SELECT 1 FROM sqlite_master WHERE name = 'migrations_metadata'`).get()).toBeTruthy();
    });

    it('load when migrations_metadata exists and migrations_state does not', async () => {
      db().exec('CREATE TABLE "migrations_metadata" ("key" TEXT PRIMARY KEY, "value" TEXT NOT NULL)');
      db().prepare('INSERT INTO migrations_metadata (key, value) VALUES (?, ?)').run('quilltapVersion', '4.12.0');

      const state = await loadMigrationState();

      expect(state.completedMigrations).toEqual([]);
      expect(state.quilltapVersion).toBe('4.12.0');
    });
  });

  describe('a first run that stops partway (#745)', () => {
    // Never older than the release that creates the database, so the
    // birth-release rule cannot settle it: only the fresh-run rule can.
    const SAME_RELEASE = '999.0.0';

    function firstBootRegistry(failing: Migration) {
      const schema = migration('sqlite-initial-schema-v1', {
        run: jest.fn(async () => {
          db().exec('CREATE TABLE IF NOT EXISTS "characters" ("id" TEXT PRIMARY KEY)');
          return result('sqlite-initial-schema-v1');
        }),
      });
      const late = migration('same-release-backfill-v1', {
        introducedInVersion: SAME_RELEASE,
        shouldRun: async () => false,
      });
      setRegistry([schema, failing, late]);
      return { schema, late };
    }

    it('still baselines the birth release\'s unreached migrations at the next boot', async () => {
      let healthy = false;
      const failing = migration('fails-once-v1', {
        introducedInVersion: SAME_RELEASE,
        run: jest.fn(async () => result('fails-once-v1', healthy)),
      });
      const { schema, late } = firstBootRegistry(failing);

      const first = await new MigrationRunner().runMigrations();

      expect(first.success).toBe(false);
      expect(first.failed).toEqual(['fails-once-v1']);
      expect(ledgerIds()).toEqual(['sqlite-initial-schema-v1']);
      expect(readFreshRunVersion()).toBe(getQuilltapVersion());

      healthy = true;
      const second = await new MigrationRunner().runMigrations();

      expect(second.success).toBe(true);
      expect(schema.run).toHaveBeenCalledTimes(1);
      expect(late.run).not.toHaveBeenCalled();
      expect(second.baselined).toEqual(['same-release-backfill-v1']);
      expect(ledgerIds()).toEqual(['fails-once-v1', 'same-release-backfill-v1', 'sqlite-initial-schema-v1']);
      // The first run is over: the marker is gone.
      expect(readFreshRunVersion()).toBeNull();
    });

    it('keeps the marker while a resumable migration is deferred, and clears it once that settles', async () => {
      let healthy = false;
      const deferred = migration('resumable-pass-v1', {
        introducedInVersion: SAME_RELEASE,
        resumable: true,
        run: jest.fn(async () => result('resumable-pass-v1', healthy)),
      });
      const dependant = migration('after-the-pass-v1', {
        introducedInVersion: SAME_RELEASE,
        dependsOn: ['resumable-pass-v1'],
        shouldRun: async () => false,
      });
      setRegistry([migration('sqlite-initial-schema-v1'), deferred, dependant]);

      const first = await new MigrationRunner().runMigrations();

      expect(first.success).toBe(true);
      expect(first.deferred).toEqual(['resumable-pass-v1', 'after-the-pass-v1']);
      expect(readFreshRunVersion()).toBe(getQuilltapVersion());

      healthy = true;
      const second = await new MigrationRunner().runMigrations();

      expect(second.baselined).toEqual(['after-the-pass-v1']);
      expect(readFreshRunVersion()).toBeNull();
    });

    it('clears the marker at the end of a first boot that finishes', async () => {
      setRegistry([
        migration('sqlite-initial-schema-v1'),
        migration('same-release-backfill-v1', { introducedInVersion: SAME_RELEASE, shouldRun: async () => false }),
      ]);

      const outcome = await new MigrationRunner().runMigrations();

      expect(outcome.baselined).toEqual(['same-release-backfill-v1']);
      expect(readFreshRunVersion()).toBeNull();

      // A migration added later by the same release is not settled by it.
      setRegistry([
        migration('sqlite-initial-schema-v1'),
        migration('added-later-v1', { introducedInVersion: SAME_RELEASE, shouldRun: async () => false }),
      ]);
      const later = await new MigrationRunner().runMigrations();
      expect(later.baselined).toBeUndefined();
    });

    it('ignores and removes a marker left by another version', async () => {
      await loadMigrationState();
      plantRow('sqlite-initial-schema-v1', '4.19.0');
      writeFreshRunVersion('4.19.0');
      setRegistry([
        migration('sqlite-initial-schema-v1'),
        migration('newer-release-backfill-v1', { introducedInVersion: SAME_RELEASE, shouldRun: async () => false }),
      ]);

      const outcome = await new MigrationRunner().runMigrations();

      expect(outcome.success).toBe(true);
      expect(outcome.baselined).toBeUndefined();
      expect(readFreshRunVersion()).toBeNull();
    });

    it('writes no marker on a database that already has tables', async () => {
      db().exec('CREATE TABLE "characters" ("id" TEXT PRIMARY KEY)');
      setRegistry([
        migration('fails-v1', { run: jest.fn(async () => result('fails-v1', false)) }),
      ]);

      await new MigrationRunner().runMigrations();

      expect(readFreshRunVersion()).toBeNull();
    });
  });
});
