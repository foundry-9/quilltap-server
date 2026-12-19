/**
 * reembed-whisper-conversation-chunks-v1 (#698), against a real SQLite
 * database. A chunk that holds a whispered message loses its old vector and
 * its embedding status goes back to PENDING, so the startup render reconcile
 * re-embeds it from the room's view; its stored text is untouched. A chunk
 * with no whisper, and every chunk of a chat with no whisper, keeps its vector.
 *
 * Guards: migrations/scripts/reembed-whisper-conversation-chunks-v1.ts
 */

import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
  sqliteTableExists: jest.fn(() => true),
  sqliteColumnExists: jest.fn(() => true),
  getSQLiteDatabase: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));

import { reembedWhisperConversationChunksMigration as migration } from '../../../migrations/scripts/reembed-whisper-conversation-chunks-v1';
import { migrations } from '../../../migrations/scripts';
import { prettify, humanize } from '@/lib/startup/prettify';

const { reportProgress } = jest.requireMock('../../../migrations/lib/progress') as {
  reportProgress: jest.Mock;
};

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const VEC = Buffer.from([1, 2, 3, 4]);

function seed(db: any) {
  db.exec(`
    CREATE TABLE "chat_messages" (
      "id" TEXT PRIMARY KEY, "chatId" TEXT NOT NULL, "content" TEXT,
      "targetParticipantIds" TEXT DEFAULT NULL
    );
    CREATE TABLE "conversation_chunks" (
      "id" TEXT PRIMARY KEY, "chatId" TEXT NOT NULL, "interchangeIndex" INTEGER NOT NULL,
      "content" TEXT NOT NULL, "messageIds" TEXT DEFAULT '[]', "embedding" BLOB
    );
    CREATE TABLE "embedding_status" (
      "id" TEXT PRIMARY KEY, "entityType" TEXT NOT NULL, "entityId" TEXT NOT NULL,
      "profileId" TEXT NOT NULL, "status" TEXT DEFAULT 'PENDING', "embeddedAt" TEXT,
      "error" TEXT, "updatedAt" TEXT
    );
  `);
  const msg = db.prepare('INSERT INTO chat_messages (id, chatId, content, targetParticipantIds) VALUES (?, ?, ?, ?)');
  // Chat A: a public opening, a whisper, an empty target list (the room).
  msg.run('a1', 'chat-a', 'Good evening.', null);
  msg.run('a2', 'chat-a', 'A word in your ear.', JSON.stringify(['seat-b']));
  msg.run('a3', 'chat-a', 'Said to all.', '[]');
  msg.run('a4', 'chat-a', 'Later, publicly.', null);
  // Chat B: no whispers at all.
  msg.run('b1', 'chat-b', 'Hello.', null);

  const chunk = db.prepare(
    'INSERT INTO conversation_chunks (id, chatId, interchangeIndex, content, messageIds, embedding) VALUES (?, ?, ?, ?, ?, ?)',
  );
  chunk.run('ca0', 'chat-a', 0, 'TEXT-A0', JSON.stringify(['a1', 'a2']), VEC);
  chunk.run('ca1', 'chat-a', 1, 'TEXT-A1', JSON.stringify(['a3', 'a4']), VEC);
  chunk.run('cb0', 'chat-b', 0, 'TEXT-B0', JSON.stringify(['b1']), VEC);

  const status = db.prepare(
    'INSERT INTO embedding_status (id, entityType, entityId, profileId, status, embeddedAt, error) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  status.run('s1', 'CONVERSATION_CHUNK', 'ca0', 'prof', 'EMBEDDED', '2026-01-01', null);
  status.run('s2', 'CONVERSATION_CHUNK', 'ca1', 'prof', 'EMBEDDED', '2026-01-01', null);
  status.run('s3', 'CONVERSATION_CHUNK', 'cb0', 'prof', 'EMBEDDED', '2026-01-01', null);
}

let db: any;

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  seed(db);
  reportProgress.mockClear();
});

afterEach(() => {
  db.close();
});

describe('reembed-whisper-conversation-chunks-v1', () => {
  it('is registered, labelled for the loading screen and dated 4.19.0', () => {
    expect(migrations.map(m => m.id)).toContain('reembed-whisper-conversation-chunks-v1');
    expect(prettify(migration.id)).not.toBe(humanize(migration.id));
    expect(migration.introducedInVersion).toBe('4.19.0');
  });

  it('runs once whether or not a whisper exists, and clears nothing when there is none (#755)', async () => {
    expect(await migration.shouldRun()).toBe(true);
    db.exec(`UPDATE chat_messages SET targetParticipantIds = NULL WHERE id = 'a2'`);

    // No whisper anywhere: the pass must still run, so that it is recorded
    // now and not at the first start after a whisper is sent.
    expect(await migration.shouldRun()).toBe(true);
    const result = await migration.run();

    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
    const vectors = db.prepare('SELECT COUNT(*) AS n FROM conversation_chunks WHERE embedding IS NOT NULL').get() as { n: number };
    expect(vectors.n).toBe(3);
    const pending = db.prepare(`SELECT COUNT(*) AS n FROM embedding_status WHERE status = 'PENDING'`).get() as { n: number };
    expect(pending.n).toBe(0);
  });

  it('clears the vector of a chunk holding a whisper and resets its status, text untouched', async () => {
    const result = await migration.run();
    expect(result).toMatchObject({ success: true, itemsAffected: 1 });

    const rows = db.prepare('SELECT id, content, embedding FROM conversation_chunks ORDER BY id').all();
    const byId = Object.fromEntries(rows.map((r: any) => [r.id, r]));
    expect(byId.ca0.embedding).toBeNull();
    expect(byId.ca0.content).toBe('TEXT-A0');
    // An empty target list is the room: that chunk keeps its vector.
    expect(Buffer.compare(byId.ca1.embedding, VEC)).toBe(0);
    expect(Buffer.compare(byId.cb0.embedding, VEC)).toBe(0);

    const statuses = Object.fromEntries(
      db.prepare('SELECT entityId, status, embeddedAt FROM embedding_status').all()
        .map((r: any) => [r.entityId, r]),
    );
    expect(statuses.ca0).toMatchObject({ status: 'PENDING', embeddedAt: null });
    expect(statuses.ca1.status).toBe('EMBEDDED');
    expect(statuses.cb0.status).toBe('EMBEDDED');
    expect(reportProgress).toHaveBeenCalled();
  });

  it('resets a FAILED status on a whisper chunk so the reconcile retries it', async () => {
    db.exec(`UPDATE conversation_chunks SET embedding = NULL WHERE id = 'ca0'`);
    db.exec(`UPDATE embedding_status SET status = 'FAILED', error = 'boom' WHERE entityId = 'ca0'`);
    const result = await migration.run();
    expect(result).toMatchObject({ success: true, itemsAffected: 0 });
    expect(db.prepare(`SELECT status, error FROM embedding_status WHERE entityId = 'ca0'`).get())
      .toEqual({ status: 'PENDING', error: null });
  });

  it('treats unreadable targets as a whisper (fails closed)', async () => {
    db.exec(`UPDATE chat_messages SET targetParticipantIds = 'not json' WHERE id = 'a4'`);
    await migration.run();
    expect(db.prepare(`SELECT embedding FROM conversation_chunks WHERE id = 'ca1'`).get().embedding).toBeNull();
  });

  it('is idempotent', async () => {
    await migration.run();
    const again = await migration.run();
    expect(again).toMatchObject({ success: true, itemsAffected: 0 });
  });
});
