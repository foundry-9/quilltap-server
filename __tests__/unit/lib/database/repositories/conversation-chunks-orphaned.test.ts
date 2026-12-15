/**
 * ConversationChunksRepository.countOrphaned / deleteOrphaned (#699), run
 * against a real in-memory SQLite database: the daily maintenance sweep's
 * step that removes chunks whose chat is gone. Only chunks naming a missing
 * chat go; a live chat's chunks stay; an unreadable table throws rather than
 * looking clean.
 */

import path from 'path';

jest.mock('@/lib/database/manager', () => ({
  rawQuery: jest.fn(),
  registerBlobColumns: jest.fn(),
}));

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

import { ConversationChunksRepository } from '@/lib/database/repositories/conversation-chunks.repository';
import { rawQuery } from '@/lib/database/manager';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

type Db = {
  exec(sql: string): void;
  prepare(sql: string): { run(...args: unknown[]): { changes: number }; all(...args: unknown[]): unknown[] };
  close(): void;
};

let db: Db;

/** The SQLite backend's rawQuery routing: row-returning statements `.all()`, the rest `.run()`. */
function routeRawQuery(query: string, params: unknown[] = []): unknown {
  const trimmed = query.trim().toUpperCase();
  if (trimmed.startsWith('SELECT') || trimmed.startsWith('WITH')) {
    return db.prepare(query).all(...params);
  }
  return db.prepare(query).run(...params);
}

function addChat(id: string) {
  db.prepare('INSERT INTO "chats" ("id") VALUES (?)').run(id);
}

function addChunk(id: string, chatId: string) {
  db.prepare('INSERT INTO "conversation_chunks" ("id", "chatId") VALUES (?, ?)').run(id, chatId);
}

function chunkIds(): string[] {
  return (db.prepare('SELECT "id" FROM "conversation_chunks" ORDER BY "id"').all() as Array<{ id: string }>).map(
    (r) => r.id,
  );
}

beforeEach(() => {
  db = new Database(':memory:') as Db;
  db.exec(`
    CREATE TABLE "chats" ("id" TEXT PRIMARY KEY);
    CREATE TABLE "conversation_chunks" ("id" TEXT PRIMARY KEY, "chatId" TEXT);
  `);
  (rawQuery as jest.Mock).mockImplementation(async (query: string, params?: unknown[]) => routeRawQuery(query, params));
});

afterEach(() => {
  db.close();
});

describe('ConversationChunksRepository — orphaned chunks (#699)', () => {
  it('counts and deletes only the chunks whose chat is gone', async () => {
    addChat('chat-live');
    addChunk('live-1', 'chat-live');
    addChunk('live-2', 'chat-live');
    addChunk('gone-1', 'chat-deleted');
    addChunk('gone-2', 'chat-deleted');
    addChunk('gone-3', 'chat-also-deleted');

    const repo = new ConversationChunksRepository();
    expect(await repo.countOrphaned()).toBe(3);

    expect(await repo.deleteOrphaned()).toBe(3);
    expect(chunkIds()).toEqual(['live-1', 'live-2']);
    expect(await repo.countOrphaned()).toBe(0);
  });

  it('is a no-op on a healthy table', async () => {
    addChat('chat-live');
    addChunk('live-1', 'chat-live');

    const repo = new ConversationChunksRepository();
    expect(await repo.countOrphaned()).toBe(0);
    expect(await repo.deleteOrphaned()).toBe(0);
    expect(chunkIds()).toEqual(['live-1']);
  });

  it('throws when the tables cannot be read, rather than answering zero', async () => {
    db.exec('DROP TABLE "chats"');
    const repo = new ConversationChunksRepository();
    await expect(repo.countOrphaned()).rejects.toThrow();
    await expect(repo.deleteOrphaned()).rejects.toThrow();
  });
});
