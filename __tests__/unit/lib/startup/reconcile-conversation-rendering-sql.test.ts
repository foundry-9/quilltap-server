/**
 * The render/embed reconcile's scan, run against a real in-memory SQLite
 * database (#699): which chats it selects for a re-render.
 *
 *  - Arm (C) has no upper bound: an un-embedded chunk over the transport cap
 *    (a whole chat with no USER message, rendered before sub-chunking) selects
 *    its chat; a chat whose chunks are all under budget does not.
 *  - Arm (D): a chunk FAILED "Empty input" (whispers only) selects its chat; a
 *    chunk FAILED on a token limit does only when the renderer would now split
 *    it; neither selects a chat that is gone.
 */

import path from 'path';
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function';
import { textToBlob } from '@/lib/database/text-compression';

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));

// The setup file's stand-in has no size cap, and arm (B) would match nothing without one.
jest.mock('@/lib/embedding/embedding-service', () => ({ EMBEDDING_MAX_CHARS: 131072 }));

jest.mock('@/lib/background-jobs/queue-service', () => ({ enqueueConversationRender: jest.fn() }));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({
    embeddingProfiles: { findAll: jest.fn(async () => [{ id: 'profile-1', isDefault: true }]) },
  })),
}));

const { getRawDatabase } = jest.requireMock('@/lib/database/backends/sqlite/client') as {
  getRawDatabase: jest.Mock;
};

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

type Db = {
  exec(sql: string): void;
  prepare(sql: string): { run(...args: unknown[]): unknown };
  close(): void;
};

function makeDb(): Db {
  const db = new Database(':memory:') as Db;
  registerTextCodecFunction(db as never);
  db.exec(`
    CREATE TABLE "chats" ("id" TEXT PRIMARY KEY, "userId" TEXT, "updatedAt" TEXT);
    CREATE TABLE "chat_messages" ("id" TEXT PRIMARY KEY, "chatId" TEXT, "type" TEXT, "role" TEXT);
    CREATE TABLE "conversation_chunks" ("id" TEXT PRIMARY KEY, "chatId" TEXT, "interchangeIndex" INTEGER, "content" BLOB, "embedding" BLOB);
    CREATE TABLE "embedding_status" ("id" TEXT PRIMARY KEY, "entityType" TEXT, "entityId" TEXT, "profileId" TEXT, "status" TEXT, "error" TEXT);
  `);
  return db;
}

function addChat(db: Db, chatId: string) {
  db.prepare('INSERT INTO "chats" VALUES (?, ?, ?)').run(chatId, 'user-1', '2026-12-01T00:00:00.000Z');
  db.prepare('INSERT INTO "chat_messages" VALUES (?, ?, ?, ?)').run(`${chatId}-m`, chatId, 'message', 'ASSISTANT');
}

function addChunk(db: Db, chatId: string, id: string, content: string, opts: { embedded?: boolean; failed?: string } = {}) {
  db.prepare('INSERT INTO "conversation_chunks" VALUES (?, ?, ?, ?, ?)').run(
    id, chatId, 0, textToBlob(content), opts.embedded ? Buffer.from([1, 2, 3, 4]) : null,
  );
  if (opts.failed) {
    db.prepare('INSERT INTO "embedding_status" VALUES (?, ?, ?, ?, ?, ?)').run(
      `es-${id}`, 'CONVERSATION_CHUNK', id, 'profile-1', 'FAILED', opts.failed,
    );
  }
}

async function scan(db: Db): Promise<string[]> {
  getRawDatabase.mockReturnValue(db);
  const { findIncompleteConversationChats } = await import('@/lib/startup/reconcile-conversation-rendering');
  return (await findIncompleteConversationChats()).sort();
}

const prose = (n: number) => 'The rain had not let up since supper, and the clock struck eleven. '.repeat(Math.ceil(n / 67)).slice(0, n);

describe('findIncompleteConversationChats (real SQL)', () => {
  let db: Db;
  beforeEach(() => { db = makeDb(); });
  afterEach(() => db.close());

  it('selects a chat whose un-embedded chunk is over the transport cap (arm C has no upper bound)', async () => {
    addChat(db, 'chat-huge');
    addChunk(db, 'chat-huge', 'c-huge', prose(200_000), { failed: 'Oversize: 200000 chars exceeds 131072-char cap' });
    addChat(db, 'chat-fine');
    addChunk(db, 'chat-fine', 'c-fine', prose(10_000), { embedded: true });
    expect(await scan(db)).toEqual(['chat-huge']);
  });

  it('does not select a chat whose chunks are all under budget and embedded', async () => {
    addChat(db, 'chat-fine');
    addChunk(db, 'chat-fine', 'c-1', prose(23_000), { embedded: true });
    addChunk(db, 'chat-fine', 'c-2', prose(5_000), { embedded: true });
    expect(await scan(db)).toEqual([]);
  });

  it('selects a chat with a whisper-only chunk FAILED "Empty input"', async () => {
    addChat(db, 'chat-whisper');
    addChunk(db, 'chat-whisper', 'c-w', 'a whisper', { failed: 'Empty input — nothing to embed' });
    expect(await scan(db)).toEqual(['chat-whisper']);
  });

  it('selects a token-limit failure only when the renderer would now split the chunk', async () => {
    addChat(db, 'chat-dense');
    // CJK text: far under the character budget, far over it by measure.
    addChunk(db, 'chat-dense', 'c-dense', '你好世界。'.repeat(3_000), {
      failed: "This model's maximum context length is 8192 tokens",
    });
    addChat(db, 'chat-dense-too');
    addChunk(db, 'chat-dense-too', 'c-dense-too', '你好世界。'.repeat(3_000), {
      failed: "This model's maximum input length is 8192 tokens",
    });
    addChat(db, 'chat-prose');
    addChunk(db, 'chat-prose', 'c-prose', prose(20_000), {
      failed: "This model's maximum context length is 8192 tokens",
    });
    expect(await scan(db)).toEqual(['chat-dense', 'chat-dense-too']);
  });

  it('selects a chat whose chunk failed for a passing reason, and not one that can never be embedded (L072)', async () => {
    addChat(db, 'chat-timeout');
    addChunk(db, 'chat-timeout', 'c-timeout', prose(2_000), { failed: 'the request timed out' });
    addChat(db, 'chat-never');
    addChunk(db, 'chat-never', 'c-never', prose(2_000), { failed: 'the model answered with NaN' });
    expect(await scan(db)).toEqual(['chat-timeout']);
  });

  it('leaves a FAILED chunk whose chat is gone to the orphan sweep', async () => {
    addChunk(db, 'chat-gone', 'c-orphan', 'a whisper', { failed: 'Empty input — nothing to embed' });
    expect(await scan(db)).toEqual([]);
  });
});
