/**
 * add-memory-tiers-v1 (#738, #744): a run cut off between two of its column
 * adds is finished at the next start instead of throwing from the gate, and a
 * failed run leaves nothing half-added.
 *
 * Guards: migrations/scripts/add-memory-tiers-v1.ts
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
    getSQLiteTableColumns: jest.fn((table: string) => mainDb().prepare(`PRAGMA table_info("${table}")`).all()),
    addColumnIfMissing: jest.fn((table: string, column: string, ddl: string) => {
      if (actual.columnExists(mainDb(), table, column)) return false;
      mainDb().exec(`ALTER TABLE "${table}" ADD COLUMN "${column}" ${ddl}`);
      return true;
    }),
  };
});

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

function columns(table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map((c) => c.name);
}

/** Make every UPDATE of a table fail, standing in for a crash between the add and the backfill. */
function refuseUpdates(table: string): void {
  db.exec(`
    CREATE TRIGGER "refuse_update_${table}" BEFORE UPDATE ON "${table}"
    BEGIN SELECT RAISE(ABORT, 'update refused'); END;
  `);
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db.close();
});

import { addMemoryTiersMigration as migration } from '../../../migrations/scripts/add-memory-tiers-v1';

const TIER_COLUMNS = ['tier', 'supersededById', 'consolidatedFrom', 'consolidatedAt'];

function hasIndex(): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'idx_memories_character_tier'`).get();
}

describe('add-memory-tiers-v1', () => {
  beforeEach(() => {
    db.exec('CREATE TABLE "memories" ("id" TEXT PRIMARY KEY, "characterId" TEXT)');
    db.exec('CREATE TABLE "chats" ("id" TEXT PRIMARY KEY)');
    db.prepare('INSERT INTO memories (id, characterId) VALUES (?, ?)').run('m1', 'c1');
  });

  it('adds the columns, the index and the chat watermark', async () => {
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(columns('memories')).toEqual(expect.arrayContaining(TIER_COLUMNS));
    expect(columns('chats')).toContain('otherExtractionWatermarkMessageId');
    expect(hasIndex()).toBe(true);
    expect(db.prepare('SELECT tier, consolidatedFrom FROM memories').get()).toEqual({ tier: 'hot', consolidatedFrom: '[]' });
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('finishes a run that was cut off after the tier column', async () => {
    db.exec(`ALTER TABLE "memories" ADD COLUMN "tier" TEXT DEFAULT 'hot'`);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(columns('memories')).toEqual(expect.arrayContaining(TIER_COLUMNS));
    expect(columns('chats')).toContain('otherExtractionWatermarkMessageId');
    expect(hasIndex()).toBe(true);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('heals rows whose tier or member list is NULL', async () => {
    db.exec('ALTER TABLE "memories" ADD COLUMN "tier" TEXT');
    db.exec('ALTER TABLE "memories" ADD COLUMN "consolidatedFrom" TEXT');

    expect((await migration.run()).success).toBe(true);
    expect(db.prepare('SELECT tier, consolidatedFrom FROM memories').get()).toEqual({ tier: 'hot', consolidatedFrom: '[]' });
  });

  it('adds nothing when a step fails', async () => {
    db.exec('ALTER TABLE "memories" ADD COLUMN "tier" TEXT');
    refuseUpdates('memories');

    const result = await migration.run();

    expect(result.success).toBe(false);
    expect(columns('memories')).not.toContain('consolidatedFrom');
    expect(hasIndex()).toBe(false);
    await expect(migration.shouldRun()).resolves.toBe(true);
  });
});
