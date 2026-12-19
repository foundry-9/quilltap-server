/**
 * `memories.occurredAt` and the source message (#739), against a real database.
 *
 *   - add-episodic-memory-fields-v1 anchors every memory whose source message
 *     exists, however many unresolvable memories come before it;
 *   - repair-memory-occurred-at-from-source-v1 re-dates the memories an
 *     earlier build of that backfill stamped with their write time.
 *
 * Guards: migrations/scripts/add-episodic-memory-fields.ts,
 *         migrations/scripts/repair-memory-occurred-at-from-source-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn((table: string) => actual.tableExists(mainDb(), table)),
    sqliteColumnExists: jest.fn((table: string, column: string) => actual.columnExists(mainDb(), table, column)),
    addColumnIfMissing: jest.fn((table: string, column: string, ddl: string) => {
      if (actual.columnExists(mainDb(), table, column)) return false;
      mainDb().exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${ddl}`);
      return true;
    }),
  };
});

import { addEpisodicMemoryFieldsMigration } from '../../../migrations/scripts/add-episodic-memory-fields';
import { repairMemoryOccurredAtFromSourceMigration as repair } from '../../../migrations/scripts/repair-memory-occurred-at-from-source-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify } from '@/lib/startup/prettify';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const WRITTEN = '2026-06-01T12:00:00.000Z';
const SPOKEN = '2026-01-15T09:30:00.000Z';

let db: any;

function occurredAt(id: string): string | null {
  return (db.prepare('SELECT occurredAt FROM memories WHERE id = ?').get(id) as { occurredAt: string | null }).occurredAt;
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(`
    CREATE TABLE "chat_messages" ("id" TEXT PRIMARY KEY, "createdAt" TEXT);
    CREATE TABLE "chats" ("id" TEXT PRIMARY KEY);
  `);
});

afterEach(() => {
  db.close();
});

describe('add-episodic-memory-fields-v1 backfill (#739)', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "sourceMessageId" TEXT, "createdAt" TEXT)');
  });

  it('anchors every resolvable memory, however many unresolvable ones come first', async () => {
    const addMemory = db.prepare('INSERT INTO memories (id, sourceMessageId, createdAt) VALUES (?, ?, ?)');
    const addMessage = db.prepare('INSERT INTO chat_messages (id, createdAt) VALUES (?, ?)');
    db.transaction(() => {
      // More than one batch window of memories whose source message is gone or was never recorded.
      for (let i = 0; i < 2500; i++) addMemory.run(`lost-${i}`, i % 2 === 0 ? null : `deleted-${i}`, WRITTEN);
      for (let i = 0; i < 5000; i++) {
        addMessage.run(`msg-${i}`, SPOKEN);
        addMemory.run(`kept-${i}`, `msg-${i}`, WRITTEN);
      }
    })();

    await expect(addEpisodicMemoryFieldsMigration.shouldRun()).resolves.toBe(true);
    const result = await addEpisodicMemoryFieldsMigration.run();

    expect(result.success).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE occurredAt IS NULL').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE occurredAt = ?').get(SPOKEN).n).toBe(5000);
    expect(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE occurredAt = ?').get(WRITTEN).n).toBe(2500);
    expect(occurredAt('kept-4999')).toBe(SPOKEN);
    expect(occurredAt('lost-0')).toBe(WRITTEN);
    await expect(addEpisodicMemoryFieldsMigration.shouldRun()).resolves.toBe(false);
  });
});

describe('repair-memory-occurred-at-from-source-v1', () => {
  beforeEach(() => {
    db.exec(
      'CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "sourceMessageId" TEXT, "createdAt" TEXT, "occurredAt" TEXT)',
    );
    db.prepare('INSERT INTO chat_messages (id, createdAt) VALUES (?, ?)').run('msg-1', SPOKEN);
    db.prepare('INSERT INTO chat_messages (id, createdAt) VALUES (?, ?)').run('msg-same', WRITTEN);
  });

  function addMemory(id: string, sourceMessageId: string | null, occurred: string | null): void {
    db.prepare('INSERT INTO memories (id, sourceMessageId, createdAt, occurredAt) VALUES (?, ?, ?, ?)').run(
      id, sourceMessageId, WRITTEN, occurred,
    );
  }

  it('is registered, depends on the backfill, and has a loading-screen label', () => {
    expect(migrations).toContain(repair);
    expect(repair.dependsOn).toEqual(['add-episodic-memory-fields-v1']);
    expect(prettify(repair.id)).not.toBe(repair.id);
  });

  it('re-dates a memory stamped with its write time whose source message exists', async () => {
    addMemory('misdated', 'msg-1', WRITTEN);
    addMemory('source-gone', 'deleted', WRITTEN);
    addMemory('no-source', null, WRITTEN);
    addMemory('already-right', 'msg-1', SPOKEN);
    addMemory('resolved-elsewhere', 'msg-1', '2026-03-03T00:00:00.000Z');
    addMemory('same-instant', 'msg-same', WRITTEN);
    addMemory('undated', 'msg-1', null);

    await expect(repair.shouldRun()).resolves.toBe(true);
    const result = await repair.run();

    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(1);
    expect(occurredAt('misdated')).toBe(SPOKEN);
    expect(occurredAt('source-gone')).toBe(WRITTEN);
    expect(occurredAt('no-source')).toBe(WRITTEN);
    expect(occurredAt('already-right')).toBe(SPOKEN);
    expect(occurredAt('resolved-elsewhere')).toBe('2026-03-03T00:00:00.000Z');
    expect(occurredAt('same-instant')).toBe(WRITTEN);
    expect(occurredAt('undated')).toBeNull();
  });

  it('works through more than one batch and changes nothing on a second pass', async () => {
    const add = db.prepare('INSERT INTO memories (id, sourceMessageId, createdAt, occurredAt) VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      for (let i = 0; i < 4500; i++) add.run(`m-${i}`, 'msg-1', WRITTEN, WRITTEN);
    })();

    const first = await repair.run();
    expect(first.itemsAffected).toBe(4500);
    expect(db.prepare('SELECT COUNT(*) AS n FROM memories WHERE occurredAt = ?').get(SPOKEN).n).toBe(4500);

    const second = await repair.run();
    expect(second.success).toBe(true);
    expect(second.itemsAffected).toBe(0);
  });

  it('has nothing to ask of a database without the episodic columns', async () => {
    db.exec('DROP TABLE "memories"; CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "createdAt" TEXT);');
    await expect(repair.shouldRun()).resolves.toBe(false);
  });
});
