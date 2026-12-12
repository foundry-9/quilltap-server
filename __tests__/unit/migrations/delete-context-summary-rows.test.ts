/**
 * @jest-environment node
 *
 * delete-context-summary-rows-v1 — deletes the `chat_messages` rows of type
 * `context-summary` that the summary fold wrote and nothing read, against a
 * real SQLite database with the real full-text index and its triggers. Rows of
 * every other type, and the search index's map, are left as they were.
 *
 * Guards: migrations/scripts/delete-context-summary-rows-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const db = () => (global as Record<string, unknown>).__testMainDb as any;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => db()),
    sqliteTableExists: jest.fn(
      (table: string) =>
        !!db().prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(table),
    ),
  };
});

import { deleteContextSummaryRowsMigration as migration } from '../../../migrations/scripts/delete-context-summary-rows-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';
import { registerTextCodecFunction } from '../../../lib/database/backends/sqlite/text-codec-function';
import { textToBlob } from '../../../lib/database/text-compression';
import { ensureChatMessageFtsSchema } from '../../../lib/database/backends/sqlite/chat-message-fts';

const { logger } = jest.requireMock('../../../migrations/lib/logger') as {
  logger: Record<'debug' | 'info' | 'warn' | 'error', jest.Mock>;
};

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let db: any;
let seq = 0;

function insert(id: string, row: { type: string; role?: string | null; content?: string | null; context?: string | null }) {
  seq += 1;
  db.prepare(
    `INSERT INTO "chat_messages" ("id","chatId","type","role","content","context","createdAt")
     VALUES (?,?,?,?,?,?,?)`,
  ).run(
    id,
    'chat-1',
    row.type,
    row.role ?? null,
    row.content == null ? null : textToBlob(row.content),
    row.context == null ? null : textToBlob(row.context),
    `2026-03-01T10:00:${String(seq).padStart(2, '0')}.000Z`,
  );
}

/** A chat as a pre-4.17 instance held it: two folds' worth of summary rows among the transcript. */
function seed() {
  insert('user-1', { type: 'message', role: 'USER', content: 'Where did the airship land?' });
  insert('char-1', { type: 'message', role: 'ASSISTANT', content: 'On the roof of the clocktower' });
  insert('summary-1', { type: 'context-summary', context: 'The crew moored the airship on the clocktower.' });
  insert('event-1', { type: 'system', role: null });
  insert('user-2', { type: 'message', role: 'USER', content: 'And then the clocktower struck noon' });
  insert('summary-2', { type: 'context-summary', context: 'Noon struck while the crew stood on the clocktower.' });
}

const ids = (): string[] =>
  db.prepare('SELECT "id" FROM "chat_messages" ORDER BY "createdAt"').all().map((r: { id: string }) => r.id);

const ftsMap = (): Array<{ ftsId: number; messageId: string }> =>
  db.prepare('SELECT "ftsId", "messageId" FROM "chat_messages_fts_map" ORDER BY "ftsId"').all();

const search = (match: string): string[] =>
  db
    .prepare(
      `SELECT x."messageId" AS id
         FROM "chat_messages_fts" f
         JOIN "chat_messages_fts_map" x ON x."ftsId" = f.rowid
        WHERE "chat_messages_fts" MATCH ?
        ORDER BY x."messageId"`,
    )
    .all(match)
    .map((r: { id: string }) => r.id);

beforeEach(() => {
  jest.clearAllMocks();
  seq = 0;
  db = new Database(':memory:');
  registerTextCodecFunction(db);
  db.exec(`
    CREATE TABLE "chat_messages" (
      "id" TEXT PRIMARY KEY,
      "chatId" TEXT NOT NULL,
      "type" TEXT DEFAULT 'message',
      "role" TEXT,
      "content" TEXT,
      "context" TEXT,
      "systemSender" TEXT DEFAULT NULL,
      "customAnnouncer" TEXT DEFAULT NULL,
      "createdAt" TEXT NOT NULL
    );
  `);
  ensureChatMessageFtsSchema(db);
  (global as Record<string, unknown>).__testMainDb = db;
});

afterEach(() => {
  db?.close();
  delete (global as Record<string, unknown>).__testMainDb;
});

describe('delete-context-summary-rows-v1', () => {
  it('is registered, introduced in 4.17.0 and labelled for the loading screen', () => {
    expect(migrations).toContain(migration);
    expect(migration.id).toBe('delete-context-summary-rows-v1');
    expect(migration.introducedInVersion).toBe('4.17.0');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
  });

  it('runs when a context-summary row exists', async () => {
    seed();
    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('deletes only the context-summary rows and reports the count', async () => {
    seed();
    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 2 });
    expect(ids()).toEqual(['user-1', 'char-1', 'event-1', 'user-2']);
    expect(logger.info).toHaveBeenCalledWith(
      'Deleted the unread context-summary rows',
      expect.objectContaining({ deleted: 2 }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('leaves the full-text index and its map untouched', async () => {
    seed();
    const mapBefore = ftsMap();
    expect(mapBefore.map((r) => r.messageId)).toEqual(['user-1', 'char-1', 'user-2']);

    await migration.run();

    expect(ftsMap()).toEqual(mapBefore);
    expect(search('clocktower')).toEqual(['char-1', 'user-2']);
  });

  it('keeps the context column itself', async () => {
    seed();
    await migration.run();
    const columns = db.prepare('PRAGMA table_info("chat_messages")').all().map((c: { name: string }) => c.name);
    expect(columns).toContain('context');
  });

  it('has nothing to do once it has run', async () => {
    seed();
    await migration.run();
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run on a database with no such rows', async () => {
    insert('user-1', { type: 'message', role: 'USER', content: 'Hello' });
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('does not run without a chat_messages table', async () => {
    db.exec('DROP TABLE "chat_messages"');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});
