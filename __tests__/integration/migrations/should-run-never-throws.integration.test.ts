/**
 * No migration's `shouldRun` throws against a database at the current schema
 * (#744).
 *
 * A migration that is not in the ledger is asked `shouldRun` at every start.
 * One that prepares a statement naming a table or column a later migration
 * dropped throws "no such table" / "no such column" every time: it is never
 * recorded, the user is warned at every start, and everything that depends
 * on it waits with it for good. This asks every registered migration against
 * the schema a finished migration chain leaves: first with the tables as a
 * new instance has them, then with one synthetic row in every table of all
 * three databases, since many a `shouldRun` prepares its second statement
 * only when the first finds rows. The rows are filled with each of several
 * shapes of text in turn (a word, a JSON object, a JSON array, a date), so
 * a branch that parses a column is reached too. A legacy per-user directory
 * is present under `files/users/`, which two old migrations look for.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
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
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import fs from 'fs';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { migrations } from '@/migrations/scripts';
import {
  getSQLiteDatabase,
  openLlmLogsDbIfPresent,
  openMountIndexDbIfPresent,
} from '@/migrations/lib/database-utils';
import { getFilesDir } from '@/lib/paths';

/** Text a synthetic row's TEXT and BLOB columns are filled with, one pass each. */
const FILLERS = ['x', '{}', '[]', '2026-01-01T00:00:00.000Z'];

/** Replace every ordinary table's rows with one row whose columns all hold `filler` (or 1). */
function fillEveryTable(db: DatabaseType, filler: string): string[] {
  db.pragma('foreign_keys = OFF');
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%'`,
    )
    .all() as Array<{ name: string }>;
  const filled: string[] = [];
  for (const { name } of tables) {
    // The ledger is the runner's own, and an FTS shadow table is its index's.
    if (name.startsWith('migrations_') || /_fts(_|$)/.test(name)) continue;
    const columns = db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string; type: string }>;
    const values = columns.map((column) => {
      if (/INT|REAL|NUM|BOOL/i.test(column.type)) return 1;
      return /BLOB/i.test(column.type) ? Buffer.from(filler) : filler;
    });
    db.prepare(`DELETE FROM "${name}"`).run();
    db.prepare(
      `INSERT INTO "${name}" (${columns.map((c) => `"${c.name}"`).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    ).run(...values);
    filled.push(name);
  }
  return filled;
}

/** Ask every registered migration; the ids that threw, with the error. */
async function askEveryMigration(): Promise<string[]> {
  const threw: string[] = [];
  for (const migration of migrations) {
    try {
      await migration.shouldRun();
    } catch (error) {
      threw.push(`${migration.id}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return threw;
}

describe('every migration\'s shouldRun, on a database at the current schema', () => {
  let instance: RealInstance;

  beforeAll(async () => {
    instance = await startRealInstance('should-run-never-throws');
    fs.mkdirSync(path.join(getFilesDir(), 'users', '11111111-1111-4111-8111-111111111111'), { recursive: true });
  }, 240_000);

  afterAll(async () => {
    await instance?.stop();
  });

  it('answers without throwing on a new instance\'s tables', async () => {
    expect(await askEveryMigration()).toEqual([]);
  });

  // Last: it replaces the instance's rows.
  it.each(FILLERS)('answers without throwing with a row of %j in every table', async (filler) => {
    const filled = fillEveryTable(getSQLiteDatabase(), filler);
    for (const open of [openMountIndexDbIfPresent, openLlmLogsDbIfPresent]) {
      const db = open();
      expect(db).not.toBeNull();
      try {
        filled.push(...fillEveryTable(db!, filler));
      } finally {
        db!.close();
      }
    }
    // The three databases' tables, so a pass that filled nothing cannot pass.
    expect(filled).toEqual(expect.arrayContaining(['chats', 'characters', 'memories', 'doc_mount_points', 'llm_logs']));

    expect(await askEveryMigration()).toEqual([]);
  });
});
