/** @jest-environment node */
/**
 * add-chat-disguise-timeline-character-index-v1 — puts the characterId index
 * on a disguise ledger created before the index joined its DDL, against a
 * real in-memory SQLite database.
 */

import { addChatDisguiseTimelineCharacterIndexMigration as migration } from '../../../migrations/scripts/add-chat-disguise-timeline-character-index-v1';
import { migrations } from '../../../migrations/scripts';
import {
  CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX,
  CHAT_DISGUISE_TIMELINE_DDL,
} from '@/lib/database/backends/sqlite/chat-disguise-timeline-ddl';

const Database = require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: { exec: (sql: string) => void; prepare: (sql: string) => { get: (...a: unknown[]) => unknown; all: (...a: unknown[]) => unknown[] }; close: () => void };

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  getSQLiteDatabase: () => db,
  sqliteTableExists: (name: string) =>
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name),
}));

/** The ledger as the first migration made it on a development instance: no character index. */
function createLedgerWithoutCharacterIndex(): void {
  db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY)');
  for (const statement of CHAT_DISGUISE_TIMELINE_DDL) {
    if (statement.includes(CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX)) continue;
    db.exec(statement);
  }
}

function characterIndexColumns(): string[] {
  return (db.prepare(`PRAGMA index_info("${CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX}")`).all() as Array<{ name: string }>)
    .map((c) => c.name);
}

beforeEach(() => {
  db = new Database(':memory:');
});

afterEach(() => {
  db.close();
});

describe('add-chat-disguise-timeline-character-index-v1', () => {
  it('is registered after the table migration', () => {
    expect(migration.id).toBe('add-chat-disguise-timeline-character-index-v1');
    expect(migration.dependsOn).toEqual(['add-chat-disguise-timeline-table-v1']);
    expect(migrations).toContain(migration);
  });

  it('does not run when the table is absent', async () => {
    expect(await migration.shouldRun()).toBe(false);
  });

  it('adds the index to a ledger that lacks it', async () => {
    createLedgerWithoutCharacterIndex();
    expect(characterIndexColumns()).toEqual([]);

    expect(await migration.shouldRun()).toBe(true);
    expect(await migration.run()).toMatchObject({ success: true, itemsAffected: 1 });

    expect(characterIndexColumns()).toEqual(['characterId']);
    expect(await migration.shouldRun()).toBe(false);
  });

  it('has nothing to do on a fresh install, where the table DDL already carries the index', async () => {
    db.exec('CREATE TABLE chats (id TEXT PRIMARY KEY)');
    for (const statement of CHAT_DISGUISE_TIMELINE_DDL) db.exec(statement);

    expect(characterIndexColumns()).toEqual(['characterId']);
    expect(await migration.shouldRun()).toBe(false);
  });

  it('answers the per-character delete from the index', () => {
    createLedgerWithoutCharacterIndex();
    db.exec(CHAT_DISGUISE_TIMELINE_DDL[CHAT_DISGUISE_TIMELINE_DDL.length - 1]);

    const plan = db.prepare('EXPLAIN QUERY PLAN DELETE FROM chat_disguise_timeline WHERE characterId = ?').all('c1') as Array<{ detail: string }>;
    expect(plan.map((p) => p.detail).join(' ')).toContain(CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX);
  });
});
