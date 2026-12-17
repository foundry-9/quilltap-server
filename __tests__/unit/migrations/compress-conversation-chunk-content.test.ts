/**
 * compress-conversation-chunk-content-v1, against a real database: the pass
 * compresses long chunk text, and its gate sees the rest of the table after
 * an interrupted pass (#734).
 *
 * Guards: migrations/scripts/compress-conversation-chunk-content.ts,
 *         migrations/lib/compressed-text-gate.ts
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
  getSQLiteDatabase: jest.fn(() => (global as Record<string, unknown>).__testMainDb),
}));

import { compressConversationChunkContentMigration as migration } from '../../../migrations/scripts/compress-conversation-chunk-content';
import { blobToText, isCompressedTextBlob, textToBlob } from '@/lib/database/text-compression';
import { hasUncompressedText } from '../../../migrations/lib/compressed-text-gate';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const LONG = 'The keeper climbed the lighthouse stairs and trimmed the lamp before the fog came in. '.repeat(12);

let db: any;

function addChunk(id: string, content: string | Buffer): void {
  db.prepare('INSERT INTO conversation_chunks (id, content) VALUES (?, ?)').run(id, content);
}

function raw(id: string): unknown {
  return (db.prepare('SELECT content FROM conversation_chunks WHERE id = ?').get(id) as { content: unknown }).content;
}

beforeEach(() => {
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec('CREATE TABLE "conversation_chunks" ("id" TEXT PRIMARY KEY, "content" TEXT NOT NULL)');
});

afterEach(() => {
  db.close();
});

describe('compress-conversation-chunk-content-v1', () => {
  it('compresses long chunks, leaves short ones, and then has nothing to do', async () => {
    addChunk('long', LONG);
    addChunk('short', 'A short line.');

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(isCompressedTextBlob(raw('long'))).toBe(true);
    expect(blobToText(raw('long'))).toBe(LONG);
    expect(raw('short')).toBe('A short line.');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('sees the rest of the table after an interrupted pass (#734)', async () => {
    // The first 60 rows were converted before the pass stopped; the rest were not.
    for (let i = 0; i < 60; i++) addChunk(`done-${String(i).padStart(3, '0')}`, textToBlob(`${LONG} ${i}`) as Buffer);
    for (let i = 0; i < 5; i++) addChunk(`left-${i}`, `${LONG} left ${i}`);

    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();
    expect(result.itemsAffected).toBe(5);
    expect(isCompressedTextBlob(raw('left-4'))).toBe(true);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('has nothing to do on a table of short and already-compressed chunks', async () => {
    addChunk('short', 'A short line.');
    addChunk('done', textToBlob(LONG) as Buffer);

    await expect(migration.shouldRun()).resolves.toBe(false);
  });
});

describe('hasUncompressedText', () => {
  it('counts bytes, not characters, and sees a blob that lacks the codec header', () => {
    // 300 two-byte characters: 300 characters, 600 bytes.
    addChunk('multibyte', 'é'.repeat(300));
    expect(hasUncompressedText(db, 'conversation_chunks', ['content'])).toBe(true);

    db.prepare('DELETE FROM conversation_chunks').run();
    addChunk('plain-blob', Buffer.alloc(600, 0x41));
    expect(hasUncompressedText(db, 'conversation_chunks', ['content'])).toBe(true);

    db.prepare('DELETE FROM conversation_chunks').run();
    addChunk('ascii-short', 'a'.repeat(511));
    expect(hasUncompressedText(db, 'conversation_chunks', ['content'])).toBe(false);
  });
});
