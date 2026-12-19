/**
 * Re-running a migration on a finished database does not change the schema
 * (#762).
 *
 * A migration that is not in the ledger is asked `shouldRun` at every start
 * and run when it says yes. An add-column or create-table migration whose
 * target a later migration removed must therefore stand down once that later
 * migration is recorded; otherwise the column or table comes back, empty and
 * unused, on any database that never recorded the add (#746). This asks every
 * registered migration on the schema a finished chain leaves, runs each one
 * that says yes, and compares the tables, columns and indexes of all three
 * databases with what they were.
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

import type { Database as DatabaseType } from 'better-sqlite3';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { migrations } from '@/migrations/scripts';
import {
  getSQLiteDatabase,
  openLlmLogsDbIfPresent,
  openMountIndexDbIfPresent,
} from '@/migrations/lib/database-utils';

/** Every table with its columns, and every index, as sorted lines. */
function schemaOf(db: DatabaseType, label: string): string[] {
  const lines: string[] = [];
  const objects = db
    .prepare(`SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index') AND name NOT LIKE 'sqlite_%'`)
    .all() as Array<{ type: string; name: string }>;
  for (const { type, name } of objects) {
    if (type === 'index') {
      lines.push(`${label} index ${name}`);
      continue;
    }
    lines.push(`${label} table ${name}`);
    for (const column of db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>) {
      lines.push(`${label} column ${name}.${column.name}`);
    }
  }
  return lines.sort();
}

function wholeSchema(): string[] {
  const lines = schemaOf(getSQLiteDatabase(), 'main');
  for (const [open, label] of [
    [openMountIndexDbIfPresent, 'mount-index'],
    [openLlmLogsDbIfPresent, 'llm-logs'],
  ] as const) {
    const db = open();
    if (!db) continue;
    try {
      lines.push(...schemaOf(db, label));
    } finally {
      db.close();
    }
  }
  return lines;
}

describe('re-running every migration on a database at the current schema', () => {
  let instance: RealInstance;

  beforeAll(async () => {
    instance = await startRealInstance('rerun-leaves-schema');
  }, 240_000);

  afterAll(async () => {
    await instance?.stop();
  });

  it('adds and removes no table, column or index', async () => {
    const changedBy: string[] = [];
    const saidYes: string[] = [];
    const db = getSQLiteDatabase();
    const before = wholeSchema();
    for (const migration of migrations) {
      // Each migration is judged alone against the finished schema: its
      // changes to the main database are rolled back before the next is asked.
      db.exec('SAVEPOINT rerun');
      let said = false;
      let after = before;
      try {
        said = await migration.shouldRun();
        if (said) {
          saidYes.push(migration.id);
          await migration.run();
        }
      } catch {
        // A throw is #744's business (should-run-never-throws); the schema is this test's.
      } finally {
        if (said) after = wholeSchema();
        db.exec('ROLLBACK TO rerun');
        db.exec('RELEASE rerun');
      }
      const added = after.filter((line) => !before.includes(line));
      const removed = before.filter((line) => !after.includes(line));
      if (added.length > 0 || removed.length > 0) {
        changedBy.push(`${migration.id}: +[${added.join('; ')}] -[${removed.join('; ')}]`);
      }
    }
    // The other two databases are not rolled back, so they are compared at the end.
    expect(wholeSchema()).toEqual(before);
    expect(changedBy).toEqual([]);
    // Some migrations do answer yes here, so a pass is not an empty loop.
    expect(saidYes).toContain('create-wardrobe-items-table-v1');
  }, 240_000);
});
