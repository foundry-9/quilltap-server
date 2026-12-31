/**
 * Tests for the startup embedding-dimension reconcile.
 *
 * Regression context: a TF-IDF-era corpus (258-d vectors, some in legacy raw
 * Float32 blobs, some int8-quantized) survived a switch to a 1024-d neural
 * default profile because switching WHICH profile is default never triggered
 * a re-embed. The reconcile must count the recoverable non-conforming rows
 * (stale chats included — conversation-chunk embeddings are never
 * cold-tiered) and enqueue a mismatched-dim reindex — while excluding rows that can never be embedded and orphans
 * that would re-trigger the sweep on every boot with no progress. Memories
 * are the only copy of a memory's vector since the vector_entries mirror was
 * retired, so no mirror table is touched here.
 */

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}));

jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueEmbeddingReindexAll: jest.fn(),
}));

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

import { reconcileEmbeddingDimensions } from '@/lib/startup/reconcile-embedding-dimensions';
import { float32ToBlob, float32ToBlobRaw } from '@/lib/embedding/float32-conversion';

// Real binding, required by absolute root path so the global mock is bypassed.
const nodePath = require('path');
function loadRealSqlite(): any {
  const root = process.cwd();
  try {
    return require(nodePath.join(root, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    return require(nodePath.join(root, 'node_modules', 'better-sqlite3'));
  }
}
const RealDatabase = loadRealSqlite();

const { getRawDatabase } = jest.requireMock('@/lib/database/backends/sqlite/client') as {
  getRawDatabase: jest.Mock;
};
const { getRawMountIndexDatabase } = jest.requireMock(
  '@/lib/database/backends/sqlite/mount-index-client'
) as { getRawMountIndexDatabase: jest.Mock };
const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock;
};
const { enqueueEmbeddingReindexAll } = jest.requireMock('@/lib/background-jobs/queue-service') as {
  enqueueEmbeddingReindexAll: jest.Mock;
};
const PROFILE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TARGET_DIM = 1024;
const OLD_DIM = 258;

function vec(dim: number): Float32Array {
  const v = new Float32Array(dim);
  v.fill(0.1);
  return v;
}

/** Quantized (current-format) blob at the given dimension. */
const goodBlob = (dim: number) => float32ToBlob(vec(dim));
/** Legacy raw Float32 blob at the given dimension (the TF-IDF-era format). */
const rawBlob = (dim: number) => float32ToBlobRaw(vec(dim));

function createMainDb(): any {
  const db = new RealDatabase(':memory:');
  db.exec(`
    CREATE TABLE embedding_profiles (
      id TEXT PRIMARY KEY, userId TEXT, provider TEXT,
      dimensions INTEGER, truncateToDimensions INTEGER, isDefault INTEGER
    );
    CREATE TABLE chats (id TEXT PRIMARY KEY, updatedAt TEXT);
    CREATE TABLE conversation_chunks (id TEXT PRIMARY KEY, chatId TEXT, embedding BLOB);
    CREATE TABLE memories (id TEXT PRIMARY KEY, characterId TEXT, embedding BLOB);
    CREATE TABLE help_docs (id TEXT PRIMARY KEY, embedding BLOB);
    CREATE TABLE embedding_status (
      id TEXT PRIMARY KEY, entityType TEXT, entityId TEXT, profileId TEXT, status TEXT, error TEXT
    );
  `);
  return db;
}

function createMountDb(): any {
  const db = new RealDatabase(':memory:');
  // doc_mount_points is a MOUNT-INDEX table, not a main-DB one. Placing it here
  // (with the chunks) reproduces the real two-database layout — the reconcile
  // must read the ENABLED filter from the mount-index handle, not the main DB
  // (Bug 16). The prior fixture created it in the main DB and so passed for the
  // wrong reason.
  db.exec(`
    CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, enabled INTEGER);
    CREATE TABLE doc_mount_chunks (id TEXT PRIMARY KEY, mountPointId TEXT, linkId TEXT DEFAULT 'link-1', embedding BLOB);
  `);
  return db;
}

function insertDefaultProfile(db: any, provider = 'OPENAI'): void {
  db.prepare(
    `INSERT INTO embedding_profiles (id, userId, provider, dimensions, truncateToDimensions, isDefault)
     VALUES (?, ?, ?, ?, NULL, 1)`
  ).run(PROFILE_ID, USER_ID, provider, TARGET_DIM);
}

describe('reconcileEmbeddingDimensions', () => {
  let mainDb: any;
  let mountDb: any;

  beforeEach(() => {
    jest.clearAllMocks();
    mainDb = createMainDb();
    mountDb = createMountDb();
    getRawDatabase.mockReturnValue(mainDb);
    getRawMountIndexDatabase.mockReturnValue(mountDb);
    getRepositories.mockReturnValue({
      backgroundJobs: { findRecentByType: jest.fn(async () => []) },
      docMountPoints: {
        findById: jest.fn(async (id: string) => ({ id, mountType: 'database', enabled: true, conversionStatus: 'idle' })),
      },
      docMountFileLinks: {
        findEmbeddingFlagsWithUnread: jest.fn(async () => ({ links: [{ id: 'link-1', relativePath: 'notes.md', allowEmbed: true }], unread: [] })),
      },
    });
  });

  afterEach(() => {
    mainDb.close();
    mountDb.close();
  });

  it('leaves a not-yet-retired vector_entries / vector_indices mirror untouched', async () => {
    // The reconcile no longer knows about the retired mirror: the retirement
    // migration owns it. A database that still has the tables keeps them
    // byte-for-byte, and the result carries no mirror counters.
    insertDefaultProfile(mainDb);
    mainDb.exec(`
      CREATE TABLE vector_entries (id TEXT PRIMARY KEY, characterId TEXT, embedding BLOB);
      CREATE TABLE vector_indices (characterId TEXT PRIMARY KEY, dimensions INTEGER);
    `);
    const ins = mainDb.prepare('INSERT INTO vector_entries (id, characterId, embedding) VALUES (?, ?, ?)');
    ins.run('e-raw-258', 'char-1', rawBlob(OLD_DIM));
    ins.run('e-good', 'char-1', goodBlob(TARGET_DIM));
    mainDb.prepare('INSERT INTO vector_indices (characterId, dimensions) VALUES (?, ?)').run('char-1', OLD_DIM);

    const result = await reconcileEmbeddingDimensions();

    expect(result.skippedReason).toBeNull();
    expect(result.targetDimensions).toBe(TARGET_DIM);
    expect(result).not.toHaveProperty('vectorEntriesDeleted');
    expect(result).not.toHaveProperty('vectorIndexMetaFixed');
    expect(mainDb.prepare('SELECT COUNT(*) AS n FROM vector_entries').get().n).toBe(2);
    expect(mainDb.prepare('SELECT dimensions FROM vector_indices').get().dimensions).toBe(OLD_DIM);
    // Nothing in the memory rows needs work, so nothing is enqueued.
    expect(result.reindexEnqueued).toBe(false);
  });

  it('counts non-conforming and NULL memories, excludes rows that can never be embedded, and enqueues a mismatched-dim reindex', async () => {
    insertDefaultProfile(mainDb);
    const ins = mainDb.prepare('INSERT INTO memories (id, characterId, embedding) VALUES (?, ?, ?)');
    ins.run('m-old', 'char-1', rawBlob(OLD_DIM));
    ins.run('m-null', 'char-1', null);
    ins.run('m-good', 'char-1', goodBlob(TARGET_DIM));
    ins.run('m-failed', 'char-1', rawBlob(OLD_DIM));
    ins.run('m-orphan', null, rawBlob(OLD_DIM));
    mainDb.prepare(
      `INSERT INTO embedding_status (id, entityType, entityId, profileId, status, error)
       VALUES ('s1', 'MEMORY', 'm-failed', ?, 'FAILED', 'Oversize: 200000 chars exceeds 131072-char cap')`
    ).run(PROFILE_ID);

    const result = await reconcileEmbeddingDimensions();

    expect(result.mismatched.memories).toBe(2); // m-old + m-null; not good/failed/orphan
    expect(result.reindexEnqueued).toBe(true);
    expect(enqueueEmbeddingReindexAll).toHaveBeenCalledWith({
      profileId: PROFILE_ID,
      scope: 'mismatched-dim',
    });
  });

  it('counts non-conforming chunks on stale AND live chats alike, excluding only orphans', async () => {
    // Regression: conversation-chunk embeddings are never cold-tiered any
    // more, so a stale chat's non-conforming chunk must be counted (and
    // reindexed) exactly like a live chat's — never NULLed out here.
    insertDefaultProfile(mainDb);
    mainDb.prepare(`INSERT INTO chats (id, updatedAt) VALUES ('stale-chat', '2025-01-01T00:00:00.000Z')`).run();
    mainDb.prepare(`INSERT INTO chats (id, updatedAt) VALUES ('live-chat', '2026-07-01T00:00:00.000Z')`).run();
    const ins = mainDb.prepare('INSERT INTO conversation_chunks (id, chatId, embedding) VALUES (?, ?, ?)');
    ins.run('cc-stale', 'stale-chat', rawBlob(OLD_DIM));
    ins.run('cc-live', 'live-chat', rawBlob(OLD_DIM));
    ins.run('cc-live-good', 'live-chat', goodBlob(TARGET_DIM));
    ins.run('cc-orphan', 'gone-chat', rawBlob(OLD_DIM));

    const result = await reconcileEmbeddingDimensions();

    const staleRow = mainDb.prepare(`SELECT embedding FROM conversation_chunks WHERE id = 'cc-stale'`).get();
    expect(staleRow.embedding).not.toBeNull();
    // Both the stale and the live non-conforming chunk are counted; the
    // orphan (chat gone) and the already-good chunk are not.
    expect(result.mismatched.conversationChunks).toBe(2);
    expect(result.reindexEnqueued).toBe(true);
  });

  it('counts non-conforming mount chunks only for ENABLED mount points', async () => {
    insertDefaultProfile(mainDb);
    // Mount config lives in the mount-index DB — inserting it there (not the
    // main DB) is what makes this test exercise the real cross-DB read (Bug 16).
    mountDb.prepare(`INSERT INTO doc_mount_points (id, enabled) VALUES ('mp-on', 1)`).run();
    mountDb.prepare(`INSERT INTO doc_mount_points (id, enabled) VALUES ('mp-off', 0)`).run();
    const ins = mountDb.prepare('INSERT INTO doc_mount_chunks (id, mountPointId, embedding) VALUES (?, ?, ?)');
    ins.run('mc-on-old', 'mp-on', rawBlob(OLD_DIM));
    ins.run('mc-on-good', 'mp-on', goodBlob(TARGET_DIM));
    ins.run('mc-off-old', 'mp-off', rawBlob(OLD_DIM));

    const result = await reconcileEmbeddingDimensions();

    expect(result.mismatched.mountChunks).toBe(1);
    expect(result.reindexEnqueued).toBe(true);
  });

  it('counts a row whose last failure may pass (a timeout), in every store (L072)', async () => {
    insertDefaultProfile(mainDb);
    mainDb.prepare(`INSERT INTO chats (id) VALUES ('chat-1')`).run();
    mountDb.prepare(`INSERT INTO doc_mount_points (id, enabled) VALUES ('mp-on', 1)`).run();
    const failed = mainDb.prepare(
      `INSERT INTO embedding_status (id, entityType, entityId, profileId, status, error) VALUES (?, ?, ?, ?, 'FAILED', ?)`
    );
    for (const [suffix, error] of [['late', 'the request timed out'], ['never', 'input exceeds the context length']]) {
      mainDb.prepare('INSERT INTO memories (id, characterId, embedding) VALUES (?, ?, ?)').run(`m-${suffix}`, 'char-1', null);
      mainDb.prepare('INSERT INTO help_docs (id, embedding) VALUES (?, ?)').run(`h-${suffix}`, null);
      mainDb.prepare('INSERT INTO conversation_chunks (id, chatId, embedding) VALUES (?, ?, ?)').run(`cc-${suffix}`, 'chat-1', rawBlob(OLD_DIM));
      mountDb.prepare('INSERT INTO doc_mount_chunks (id, mountPointId, embedding) VALUES (?, ?, ?)').run(`mc-${suffix}`, 'mp-on', rawBlob(OLD_DIM));
      failed.run(`s-m-${suffix}`, 'MEMORY', `m-${suffix}`, PROFILE_ID, error);
      failed.run(`s-h-${suffix}`, 'HELP_DOC', `h-${suffix}`, PROFILE_ID, error);
      failed.run(`s-cc-${suffix}`, 'CONVERSATION_CHUNK', `cc-${suffix}`, PROFILE_ID, error);
      failed.run(`s-mc-${suffix}`, 'MOUNT_CHUNK', `mc-${suffix}`, PROFILE_ID, error);
    }

    const result = await reconcileEmbeddingDimensions();

    expect(result.mismatched).toEqual({ memories: 1, conversationChunks: 1, helpDocs: 1, mountChunks: 1 });
  });

  it('does not stack a second reindex while one is already pending', async () => {
    insertDefaultProfile(mainDb);
    mainDb.prepare('INSERT INTO memories (id, characterId, embedding) VALUES (?, ?, ?)')
      .run('m-old', 'char-1', rawBlob(OLD_DIM));
    getRepositories.mockReturnValue({
      backgroundJobs: {
        findRecentByType: jest.fn(async () => [{ status: 'PENDING' }]),
      },
    });

    const result = await reconcileEmbeddingDimensions();

    expect(result.mismatched.memories).toBe(1);
    expect(result.reindexEnqueued).toBe(false);
    expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled();
  });

  it('is a no-op for a BUILTIN default profile', async () => {
    insertDefaultProfile(mainDb, 'BUILTIN');
    mainDb.prepare('INSERT INTO memories (id, characterId, embedding) VALUES (?, ?, ?)')
      .run('m-old', 'char-1', rawBlob(OLD_DIM));

    const result = await reconcileEmbeddingDimensions();

    expect(result.skippedReason).toBe('builtin-profile');
    expect(result.mismatched.memories).toBe(0);
    expect(mainDb.prepare(`SELECT embedding FROM memories WHERE id = 'm-old'`).get().embedding).not.toBeNull();
    expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled();
  });

  it('does nothing and enqueues nothing on a fully conforming corpus', async () => {
    insertDefaultProfile(mainDb);
    mainDb.prepare('INSERT INTO memories (id, characterId, embedding) VALUES (?, ?, ?)')
      .run('m-good', 'char-1', goodBlob(TARGET_DIM));

    const result = await reconcileEmbeddingDimensions();

    expect(result.mismatched.memories).toBe(0);
    expect(result.reindexEnqueued).toBe(false);
    expect(enqueueEmbeddingReindexAll).not.toHaveBeenCalled();
  });
});
