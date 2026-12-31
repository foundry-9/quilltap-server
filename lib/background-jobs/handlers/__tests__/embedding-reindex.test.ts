/**
 * Tests for the EMBEDDING_REINDEX_ALL handler's fan-out:
 *  - characters come from memories.findDistinctCharacterIds (NOT the
 *    characters repo, whose vault-failure semantics silently drop rows),
 *  - stale chats are re-embedded like any other (chunk embeddings are never
 *    cold-tiered since 4.10),
 *  - FAILED-marked entities are skipped in mismatched-dim scope,
 *  - document mount chunks (enabled mounts) are included.
 */

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/logger', () => {
  // queue-service (for newJobRow) reaches modules that build a scoped logger at import.
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

jest.mock('../../processor', () => ({
  ensureProcessorRunning: jest.fn(),
}));

jest.mock('@/lib/help/help-doc-sync', () => ({
  syncHelpDocs: jest.fn(async () => ({
    created: 0, updated: 0, unchanged: 0, deleted: 0, totalOnDisk: 0,
  })),
}));

jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: { reloadAll: jest.fn() },
}));

jest.mock('@/lib/mount-index/mount-chunk-cache', () => ({
  invalidateAll: jest.fn(),
}));

import { handleEmbeddingReindexAll } from '../embedding-reindex';
import type { BackgroundJob } from '@/lib/schemas/types';

const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as {
  getRepositories: jest.Mock;
};
const { memoryIndex } = jest.requireMock('@/lib/memory/index-store') as {
  memoryIndex: { reloadAll: jest.Mock };
};

const PROFILE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TARGET_DIM = 1024;

const goodEmbedding = new Float32Array(TARGET_DIM);
const oldEmbedding = new Float32Array(258);

function makeJob(scope: 'all' | 'mismatched-dim'): BackgroundJob {
  return {
    id: 'job-1',
    userId: USER_ID,
    type: 'EMBEDDING_REINDEX_ALL',
    status: 'PROCESSING',
    payload: { profileId: PROFILE_ID, scope },
    priority: 0,
    attempts: 0,
    maxAttempts: 3,
    lastError: null,
    scheduledAt: '2026-07-29T00:00:00.000Z',
    startedAt: null,
    completedAt: null,
    createdAt: '2026-07-29T00:00:00.000Z',
    updatedAt: '2026-07-29T00:00:00.000Z',
  } as unknown as BackgroundJob;
}

interface RepoOverrides {
  failedIds?: Partial<Record<string, Set<string>>>;
}

const every = <T,>(rows: T[]) => ({ rows, skipped: [] });

function makeRepos(overrides: RepoOverrides = {}) {
  const createBatch = jest.fn(async () => undefined);

  const repos = {
    embeddingProfiles: {
      findById: jest.fn(async () => ({
        id: PROFILE_ID,
        userId: USER_ID,
        provider: 'OPENAI',
        // A paid provider's profile with its key: one without would have its
        // fan-out held for a key (#648).
        apiKeyId: 'key-1',
        modelName: 'text-embedding-3-large',
        dimensions: TARGET_DIM,
        truncateToDimensions: null,
        isDefault: true,
      })),
      findDefault: jest.fn(async () => ({ id: PROFILE_ID })),
      requireStillDefault: jest.fn(async () => undefined),
    },
    connections: {
      findApiKeyById: jest.fn(async () => ({ id: 'key-1', key_value: 'sk-invented' })),
    },
    backgroundJobs: {
      deleteByTypesAndStatuses: jest.fn(async () => 0),
      createBatch,
    },
    embeddingStatus: {
      markAllPendingByProfileId: jest.fn(async () => 0),
      listUnembeddableEntityIds: jest.fn(
        async (entityType: string) => overrides.failedIds?.[entityType] ?? new Set<string>()
      ),
    },
    helpDocs: {
      readEvery: jest.fn(async () => every([
        { id: 'doc-old', embedding: oldEmbedding },
        { id: 'doc-good', embedding: goodEmbedding },
      ])),
      clearEmbeddings: jest.fn(async () => undefined),
    },
    helpDocChunks: { clearEmbeddingsForDocs: jest.fn(async () => undefined) },
    memories: {
      // 'char-vaultless' would be DROPPED by characters.findAll — the
      // handler must reach its memories anyway.
      findDistinctCharacterIds: jest.fn(async () => ['char-ok', 'char-vaultless']),
      readEveryOfCharacter: jest.fn(async (characterId: string) => every(
        characterId === 'char-ok'
          ? [
              { id: 'mem-old', characterId, embedding: oldEmbedding },
              { id: 'mem-good', characterId, embedding: goodEmbedding },
            ]
          : [{ id: 'mem-vaultless', characterId, embedding: oldEmbedding }]
      )),
    },
    chats: {
      readEvery: jest.fn(async () => every([
        { id: 'live-chat', updatedAt: '2026-07-01T00:00:00.000Z' },
        { id: 'stale-chat', updatedAt: '2025-01-01T00:00:00.000Z' },
      ])),
    },
    conversationChunks: {
      readEveryOfChat: jest.fn(async (chatId: string) => every(
        chatId === 'live-chat'
          ? [
              { id: 'cc-old', chatId, embedding: oldEmbedding },
              { id: 'cc-good', chatId, embedding: goodEmbedding },
            ]
          : [{ id: 'cc-stale-old', chatId, embedding: oldEmbedding }]
      )),
    },
    docMountPoints: {
      readEvery: jest.fn(async () => every([{ id: 'mp-1', enabled: true }, { id: 'mp-off', enabled: false }])),
    },
    docMountChunks: {
      readEveryOfMountPoint: jest.fn(async () => every([
        { id: 'mc-old', linkId: 'link-1', mountPointId: 'mp-1', embedding: oldEmbedding },
        { id: 'mc-good', linkId: 'link-1', mountPointId: 'mp-1', embedding: goodEmbedding },
      ])),
    },
    docMountFileLinks: {
      findEmbeddingFlagsWithUnread: jest.fn(async () => ({ links: [{ id: 'link-1', relativePath: 'notes.md', allowEmbed: true }], unread: [] })),
    },
  };
  getRepositories.mockReturnValue(repos);
  return { repos, createBatch };
}

/** All entityType/entityId pairs across every createBatch call. */
function enqueuedEntities(createBatch: jest.Mock): Array<{ type: string; id: string }> {
  return createBatch.mock.calls
    .flatMap((call) => call[0] as Array<{ payload: { entityType: string; entityId: string } }>)
    .map((r) => ({ type: r.payload.entityType, id: r.payload.entityId }));
}

describe('handleEmbeddingReindexAll', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('queues the whole fan-out in the backfill lane, whatever the entity type', async () => {
    const { createBatch } = makeRepos();

    await handleEmbeddingReindexAll(makeJob('mismatched-dim'));

    const rows = (createBatch as jest.Mock).mock.calls.flatMap((call) => call[0] as Array<{ type: string; priority: number; status: string }>);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row).toEqual(expect.objectContaining({ type: 'EMBEDDING_GENERATE', status: 'PENDING', priority: 100, attempts: 0, maxAttempts: 3 }));
    }
  });

  it('mismatched-dim scope: re-embeds only non-conforming rows, stale chats included', async () => {
    const { createBatch } = makeRepos();

    await handleEmbeddingReindexAll(makeJob('mismatched-dim'));

    const entities = enqueuedEntities(createBatch);
    expect(entities).toEqual(
      expect.arrayContaining([
        { type: 'HELP_DOC', id: 'doc-old' },
        { type: 'MEMORY', id: 'mem-old' },
        { type: 'MEMORY', id: 'mem-vaultless' },
        { type: 'CONVERSATION_CHUNK', id: 'cc-old' },
        { type: 'MOUNT_CHUNK', id: 'mc-old' },
      ])
    );
    const ids = entities.map((e) => e.id);
    expect(ids).not.toContain('doc-good');
    expect(ids).not.toContain('mem-good');
    expect(ids).not.toContain('cc-good');
    expect(ids).not.toContain('mc-good');
    expect(ids).toContain('cc-stale-old'); // stale chats are not cold-tiered
  });

  it('mismatched-dim scope: excludes entities that can never be embedded under the profile', async () => {
    const { repos, createBatch } = makeRepos({
      failedIds: {
        MEMORY: new Set(['mem-old']),
        MOUNT_CHUNK: new Set(['mc-old']),
      },
    });

    await handleEmbeddingReindexAll(makeJob('mismatched-dim'));

    const ids = enqueuedEntities(createBatch).map((e) => e.id);
    expect(ids).not.toContain('mem-old');
    expect(ids).not.toContain('mc-old');
    expect(ids).toContain('mem-vaultless');
    expect(repos.embeddingStatus.listUnembeddableEntityIds).toHaveBeenCalledWith('MEMORY', PROFILE_ID);
  });

  it('all scope: leaves the memory index to the per-character commits and enqueues every memory-holding character (vaults not consulted)', async () => {
    const { repos, createBatch } = makeRepos();

    await handleEmbeddingReindexAll(makeJob('all'));

    expect(memoryIndex.reloadAll).not.toHaveBeenCalled();
    expect(repos.memories.readEveryOfCharacter).toHaveBeenCalledWith('char-ok');
    expect(repos.memories.readEveryOfCharacter).toHaveBeenCalledWith('char-vaultless');
    expect(repos.embeddingStatus.markAllPendingByProfileId).toHaveBeenCalledWith(PROFILE_ID, { olderThan: makeJob('all').createdAt });
    // 'all' scope re-embeds conforming rows too, stale chats included.
    const ids = enqueuedEntities(createBatch).map((e) => e.id);
    expect(ids).toContain('mem-good');
    expect(ids).toContain('cc-good');
    expect(ids).toContain('mc-good');
    expect(ids).toContain('cc-stale-old');
    // A store that is switched off is not read.
    expect(repos.docMountChunks.readEveryOfMountPoint.mock.calls).toEqual([['mp-1']]);
    // FAILED lookups are a mismatched-dim concern only.
    expect(repos.embeddingStatus.listUnembeddableEntityIds).not.toHaveBeenCalled();
  });
});
