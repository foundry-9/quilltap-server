/**
 * Tests for the startup render/embed reconciliation sweep.
 *
 * Uses the global `jest` (no `@jest/globals` import) and imports the subject
 * dynamically after the mocks are registered, per repo test conventions.
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  enqueueConversationRender: jest.fn(),
}));

// Pin the size cap so the bound parameter is deterministic in assertions.
jest.mock('@/lib/embedding/embedding-service', () => ({
  EMBEDDING_MAX_CHARS: 131072,
}));

// Pin the per-chunk budget (arm C's over-budget bound) and arm D's judge.
jest.mock('@/lib/scriptorium/chunk-measure', () => ({
  CHUNK_CHAR_BUDGET: 24000,
  exceedsChunkBudget: (content: string) => content.length > 24000,
}));

// embeddingProfiles.findAll feeds the FAILED-status exclusion's profile bind.
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(() => ({
    embeddingProfiles: {
      findAll: jest.fn(async () => [
        { id: 'profile-old', isDefault: false },
        { id: 'profile-default', isDefault: true },
      ]),
    },
  })),
}));

const { getRawDatabase } = jest.requireMock('@/lib/database/backends/sqlite/client') as {
  getRawDatabase: jest.Mock;
};
const { enqueueConversationRender } = jest.requireMock('@/lib/background-jobs/queue-service') as {
  enqueueConversationRender: jest.Mock;
};

type IncompleteChatRow = { chatId: string; userId: string; updatedAt?: string | null };

/** Build a fake better-sqlite3 db whose SELECT returns the given rows. */
function makeDb(rows: IncompleteChatRow[]) {
  const all = jest.fn(() => rows);
  const prepare = jest.fn((_sql: string) => ({ all }));
  return { db: { prepare }, prepare, all };
}

/** The scan itself, whichever statement was prepared before it. */
const scanSql = (prepare: jest.Mock): string =>
  prepare.mock.calls.map(([sql]) => sql as string).find((sql) => sql.includes('cc0')) ?? '';

describe('reconcileConversationRendering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns a zeroed result and enqueues nothing when no database is available', async () => {
    getRawDatabase.mockReturnValue(null);

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(result).toEqual({
      incompleteChats: 0,
      enqueued: 0,
      reused: 0,
      failed: 0,
    });
    expect(enqueueConversationRender).not.toHaveBeenCalled();
  });

  it('is a no-op when every conversation is already rendered and embedded', async () => {
    const { db, all } = makeDb([]);
    getRawDatabase.mockReturnValue(db);

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(result.incompleteChats).toBe(0);
    expect(result.enqueued).toBe(0);
    // The scan binds the size cap (oversized-chunk exclusion), the ids of the
    // chunks that can never be embedded, then arm (C)'s
    // over-budget bound for the sub-chunk heal (no upper bound, #699).
    expect(all).toHaveBeenCalledWith(131072, '[]', 24000);
    // Arm (D)'s FAILED-chunk read is scoped to the default profile and to those same ids.
    expect(all).toHaveBeenCalledWith('profile-default', '[]');
    expect(enqueueConversationRender).not.toHaveBeenCalled();
  });

  it('keys arm (A) on messages with no conversation_chunks rows at all', async () => {
    const { db, prepare } = makeDb([]);
    getRawDatabase.mockReturnValue(db);

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    await reconcileConversationRendering();

    const sql = scanSql(prepare);
    expect(sql).not.toContain('renderedMarkdown');
    expect(sql).toContain('NOT EXISTS');
    expect(sql).toContain('"conversation_chunks" cc0');
    expect(sql).toContain(`m."role" IN ('USER', 'ASSISTANT')`);
  });

  it('excludes chunks that can never be embedded under the default profile from the scan', async () => {
    // Regression: the length guard alone counted >8k-token chunks (permanently
    // unembeddable, marked FAILED by the embedder) as "recoverable", so their
    // chats re-rendered and re-failed on every boot. The scan leaves them out,
    // for the profile a re-embed would actually use.
    const { db, prepare, all } = makeDb([]);
    all.mockReturnValueOnce([
      { entityId: 'c-never', error: 'input exceeds the context length' },
      { entityId: 'c-timeout', error: 'the request timed out' },
    ] as never);
    getRawDatabase.mockReturnValue(db);

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    await reconcileConversationRendering();

    expect(all).toHaveBeenCalledWith('CONVERSATION_CHUNK', 'profile-default');
    expect(scanSql(prepare)).toContain('cc."id" NOT IN (SELECT value FROM json_each(?))');
    // Only the one whose error says that it can never be embedded is left out.
    expect(all).toHaveBeenCalledWith(131072, '["c-never"]', 24000);
  });

  it('excludes nothing when no embedding profile exists', async () => {
    const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
      getRepositories: jest.Mock;
    };
    getRepositories.mockReturnValueOnce({
      embeddingProfiles: { findAll: jest.fn(async () => []) },
    });

    const { db, all } = makeDb([]);
    getRawDatabase.mockReturnValue(db);

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(result.incompleteChats).toBe(0);
    expect(all).toHaveBeenCalledWith(131072, '[]', 24000);
    // No profile, no FAILED status to judge: arm (D) is not read.
    expect(all).toHaveBeenCalledTimes(1);
  });

  it('scans for sub-chunkable oversize chunks (arm C) so Bug 17 chats re-render once', async () => {
    // Arm (C): a chunk over the per-chunk budget, however long, is pulled back
    // in — the renderer now sub-chunks it, so re-rendering heals it.
    // FAILED status is NOT excluded here (unlike arm B), because these are the
    // very chunks arm B skips.
    const { db, prepare } = makeDb([]);
    getRawDatabase.mockReturnValue(db);

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    await reconcileConversationRendering();

    const sql = scanSql(prepare);
    // Arm (C): over CHUNK_CHAR_BUDGET, with no upper bound (#699: the old
    // transport-cap bound skipped the chunks that most needed a split).
    // qt_text() is load-bearing — `content` is a compressed-text column, so a
    // bare LENGTH() would measure brotli bytes instead of rendered characters.
    expect(sql).toContain('LENGTH(qt_text(cc2."content")) > ?');
    expect(sql).not.toContain('LENGTH(qt_text(cc2."content")) <= ?');
    expect(sql).toContain('cc2."embedding" IS NULL');
  });

  it('still scans (exclusion disabled) when profile resolution throws', async () => {
    const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
      getRepositories: jest.Mock;
    };
    getRepositories.mockReturnValueOnce({
      embeddingProfiles: { findAll: jest.fn(async () => { throw new Error('db not ready'); }) },
    });

    const { db, all } = makeDb([{ chatId: 'chat-a', userId: 'user-1' }]);
    getRawDatabase.mockReturnValue(db);
    enqueueConversationRender.mockResolvedValueOnce({ jobId: 'job-a', isNew: true });

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(all).toHaveBeenCalledWith(131072, '[]', 24000);
    expect(result.enqueued).toBe(1);
  });

  it('enqueues a render for each incomplete chat and counts new vs reused', async () => {
    const { db } = makeDb([
      { chatId: 'chat-a', userId: 'user-1' },
      { chatId: 'chat-b', userId: 'user-1' },
      { chatId: 'chat-c', userId: 'user-2' },
    ]);
    getRawDatabase.mockReturnValue(db);

    enqueueConversationRender
      .mockResolvedValueOnce({ jobId: 'job-a', isNew: true })
      .mockResolvedValueOnce({ jobId: 'job-b', isNew: false }) // already pending → reused
      .mockResolvedValueOnce({ jobId: 'job-c', isNew: true });

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(result).toEqual({
      incompleteChats: 3,
      enqueued: 2,
      reused: 1,
      failed: 0,
    });
    expect(enqueueConversationRender).toHaveBeenCalledTimes(3);
    expect(enqueueConversationRender).toHaveBeenNthCalledWith(1, { chatId: 'chat-a' }, { lane: 'backfill' });
    expect(enqueueConversationRender).toHaveBeenNthCalledWith(2, { chatId: 'chat-b' }, { lane: 'backfill' });
    expect(enqueueConversationRender).toHaveBeenNthCalledWith(3, { chatId: 'chat-c' }, { lane: 'backfill' });
  });

  it('continues past a failed enqueue and tallies it', async () => {
    const { db } = makeDb([
      { chatId: 'chat-a', userId: 'user-1' },
      { chatId: 'chat-b', userId: 'user-1' },
    ]);
    getRawDatabase.mockReturnValue(db);

    enqueueConversationRender
      .mockRejectedValueOnce(new Error('queue exploded'))
      .mockResolvedValueOnce({ jobId: 'job-b', isNew: true });

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(result).toEqual({
      incompleteChats: 2,
      enqueued: 1,
      reused: 0,
      failed: 1,
    });
    expect(enqueueConversationRender).toHaveBeenCalledTimes(2);
  });

  it('swallows a scan failure and returns a zeroed result', async () => {
    const prepare = jest.fn(() => {
      throw new Error('no such table');
    });
    getRawDatabase.mockReturnValue({ prepare });

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(result).toEqual({
      incompleteChats: 0,
      enqueued: 0,
      reused: 0,
      failed: 0,
    });
    expect(enqueueConversationRender).not.toHaveBeenCalled();
  });

  it('enqueues a render for a stale chat too — stale chats are no longer excluded', async () => {
    // Regression: conversation-chunk embeddings are no longer cold-tiered, so
    // a quiet/stale chat with an incomplete render/embed state must be healed
    // exactly like a busy one, not skipped.
    const { db } = makeDb([
      { chatId: 'chat-active', userId: 'user-1', updatedAt: '2026-07-20T00:00:00.000Z' },
      { chatId: 'chat-quiet', userId: 'user-1', updatedAt: '2025-01-01T00:00:00.000Z' },
    ]);
    getRawDatabase.mockReturnValue(db);

    enqueueConversationRender
      .mockResolvedValueOnce({ jobId: 'job-active', isNew: true })
      .mockResolvedValueOnce({ jobId: 'job-quiet', isNew: true });

    const { reconcileConversationRendering } = await import(
      '@/lib/startup/reconcile-conversation-rendering'
    );
    const result = await reconcileConversationRendering();

    expect(result).toEqual({
      incompleteChats: 2,
      enqueued: 2,
      reused: 0,
      failed: 0,
    });
    expect(enqueueConversationRender).toHaveBeenCalledTimes(2);
    expect(enqueueConversationRender).toHaveBeenCalledWith({ chatId: 'chat-active' }, { lane: 'backfill' });
    expect(enqueueConversationRender).toHaveBeenCalledWith({ chatId: 'chat-quiet' }, { lane: 'backfill' });
  });
});
