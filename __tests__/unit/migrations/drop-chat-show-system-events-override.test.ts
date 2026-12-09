/**
 * @jest-environment node
 *
 * drop-chat-show-system-events-override-v1 — drops the never-read
 * `chats.showSystemEventsOverride` column against a real SQLite database.
 * Every other column and every row survive, and so do the search-index
 * triggers on `chat_messages`; a database without the column has nothing to
 * do.
 *
 * Guards: migrations/scripts/drop-chat-show-system-events-override-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  const columns = (table: string) =>
    db().prepare(`SELECT name FROM pragma_table_info(?)`).all(table).map((c: { name: string }) => c.name);
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) => !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
    sqliteColumnExists: jest.fn((table: string, column: string) => columns(table).includes(column)),
  };
});

import { dropChatShowSystemEventsOverrideMigration as migration } from '../../../migrations/scripts/drop-chat-show-system-events-override-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';
import { registerTextCodecFunction } from '../../../lib/database/backends/sqlite/text-codec-function';
import { ensureChatMessageFtsSchema } from '../../../lib/database/backends/sqlite/chat-message-fts';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;

const columns = (): string[] =>
  db.prepare(`SELECT name FROM pragma_table_info('chats')`).all().map((c: { name: string }) => c.name);

const triggers = (): string[] =>
  db.prepare(`SELECT name FROM sqlite_master WHERE type='trigger' ORDER BY name`).all().map((r: { name: string }) => r.name);

function createTables(withColumn: boolean) {
  db.exec(`
    CREATE TABLE "chats" (
      "id" TEXT PRIMARY KEY,
      "userId" TEXT NOT NULL,
      "title" TEXT NOT NULL,
      "estimatedCostUSD" REAL,
      "priceSource" TEXT,
      ${withColumn ? '"showSystemEventsOverride" INTEGER,' : ''}
      "requestFullContextOnNextMessage" INTEGER DEFAULT 0,
      "createdAt" TEXT NOT NULL,
      "updatedAt" TEXT NOT NULL
    );
    CREATE TABLE "chat_messages" (
      "id" TEXT PRIMARY KEY,
      "chatId" TEXT NOT NULL,
      "type" TEXT DEFAULT 'message',
      "role" TEXT,
      "content" TEXT,
      "systemSender" TEXT DEFAULT NULL,
      "customAnnouncer" TEXT DEFAULT NULL,
      "createdAt" TEXT NOT NULL
    );
  `);
  ensureChatMessageFtsSchema(db);
}

function seed() {
  const insert = db.prepare(
    `INSERT INTO "chats" ("id","userId","title","estimatedCostUSD","priceSource","showSystemEventsOverride","requestFullContextOnNextMessage","createdAt","updatedAt")
     VALUES (?,?,?,?,?,?,?,?,?)`,
  );
  insert.run('chat-1', 'u1', 'Tea at the Aerodrome', 0.25, 'registry', 1, 0, '2026-02-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z');
  insert.run('chat-2', 'u1', 'The Lighthouse Ledger', null, null, null, 1, '2026-02-03T00:00:00.000Z', '2026-02-04T00:00:00.000Z');
}

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  registerTextCodecFunction(db);
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('drop-chat-show-system-events-override-v1', () => {
  it('is registered, introduced in 4.17.0 and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.id).toBe('drop-chat-show-system-events-override-v1');
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('runs when the column exists', async () => {
    createTables(true);
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('drops the column and keeps every other column, row and trigger', async () => {
    createTables(true);
    seed();
    const before = columns();
    const triggersBefore = triggers();
    expect(triggersBefore.length).toBeGreaterThan(0);

    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 1 });
    expect(columns()).toEqual(before.filter((c) => c !== 'showSystemEventsOverride'));
    expect(db.prepare('SELECT * FROM "chats" ORDER BY "id"').all()).toEqual([
      {
        id: 'chat-1', userId: 'u1', title: 'Tea at the Aerodrome', estimatedCostUSD: 0.25, priceSource: 'registry',
        requestFullContextOnNextMessage: 0, createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-02-02T00:00:00.000Z',
      },
      {
        id: 'chat-2', userId: 'u1', title: 'The Lighthouse Ledger', estimatedCostUSD: null, priceSource: null,
        requestFullContextOnNextMessage: 1, createdAt: '2026-02-03T00:00:00.000Z', updatedAt: '2026-02-04T00:00:00.000Z',
      },
    ]);
    expect(triggers()).toEqual(triggersBefore);
  });

  it('has nothing to do once it has run', async () => {
    createTables(true);
    await migration.run();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run on a database without the column', async () => {
    createTables(false);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run without a chats table', async () => {
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
