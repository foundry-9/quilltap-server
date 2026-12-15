/**
 * `pruneEmbeddingStatus` (#624, #699): status rows for entities that are gone
 * (mount chunks, memories, conversation chunks, help docs) and for deleted
 * embedding profiles go; rows for live ones stay; an unreadable owning table
 * deletes nothing of its type; a dry run only counts.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import { pruneEmbeddingStatus, totalPrunedRows } from '@/lib/embedding/prune-embedding-status'

type Owner = { findExistingIds: jest.Mock }

function owner(existing: Set<string> | null): Owner {
  return { findExistingIds: jest.fn().mockResolvedValue(existing) }
}

function makeRepos(opts: {
  ids?: Partial<Record<string, string[]>>
  existing?: Partial<Record<string, Set<string> | null>>
  statusProfiles?: string[]
  liveProfiles?: string[]
}) {
  const ids = opts.ids ?? {}
  const existing = opts.existing ?? {}
  return {
    embeddingStatus: {
      listEntityIdsByType: jest.fn(async (type: string) => ids[type] ?? []),
      listProfileIds: jest.fn().mockResolvedValue(opts.statusProfiles ?? []),
      deleteByEntityIds: jest.fn().mockResolvedValue(undefined),
      deleteByProfileId: jest.fn().mockResolvedValue(undefined),
    },
    docMountChunks: owner(existing.MOUNT_CHUNK === undefined ? new Set() : existing.MOUNT_CHUNK),
    memories: owner(existing.MEMORY === undefined ? new Set() : existing.MEMORY),
    conversationChunks: owner(existing.CONVERSATION_CHUNK === undefined ? new Set() : existing.CONVERSATION_CHUNK),
    helpDocs: owner(existing.HELP_DOC === undefined ? new Set() : existing.HELP_DOC),
    // A failed non-strict read answers [] — never consulted by the prune.
    embeddingProfiles: {
      findAll: jest.fn().mockResolvedValue([]),
      findAllOrThrow: jest.fn().mockResolvedValue((opts.liveProfiles ?? []).map(id => ({ id }))),
    },
  }
}

type Repos = Parameters<typeof pruneEmbeddingStatus>[0]

describe('pruneEmbeddingStatus', () => {
  it('deletes the rows of mount chunks that are gone and of profiles that are deleted', async () => {
    const repos = makeRepos({
      ids: { MOUNT_CHUNK: ['a', 'b', 'c'] },
      existing: { MOUNT_CHUNK: new Set(['a']) },
      statusProfiles: ['p1', 'p2'],
      liveProfiles: ['p1'],
    })
    const result = await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.docMountChunks.findExistingIds).toHaveBeenCalledWith(['a', 'b', 'c'])
    expect(repos.embeddingStatus.deleteByEntityIds).toHaveBeenCalledWith('MOUNT_CHUNK', ['b', 'c'])
    expect(repos.embeddingStatus.deleteByProfileId).toHaveBeenCalledTimes(1)
    expect(repos.embeddingStatus.deleteByProfileId).toHaveBeenCalledWith('p2')
    expect(result.deadEntityRows.MOUNT_CHUNK).toBe(2)
    expect(result.deadProfileRows).toBe(1)
    expect(result.unreadable).toEqual([])
  })

  it('judges memories, conversation chunks and help docs against their own tables', async () => {
    const repos = makeRepos({
      ids: { MEMORY: ['m1', 'm2'], CONVERSATION_CHUNK: ['c1', 'c2', 'c3'], HELP_DOC: ['h1'] },
      existing: { MEMORY: new Set(['m1']), CONVERSATION_CHUNK: new Set(['c2']), HELP_DOC: new Set(['h1']) },
    })
    const result = await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.memories.findExistingIds).toHaveBeenCalledWith(['m1', 'm2'])
    expect(repos.conversationChunks.findExistingIds).toHaveBeenCalledWith(['c1', 'c2', 'c3'])
    expect(repos.helpDocs.findExistingIds).toHaveBeenCalledWith(['h1'])
    expect(repos.embeddingStatus.deleteByEntityIds).toHaveBeenCalledWith('MEMORY', ['m2'])
    expect(repos.embeddingStatus.deleteByEntityIds).toHaveBeenCalledWith('CONVERSATION_CHUNK', ['c1', 'c3'])
    expect(repos.embeddingStatus.deleteByEntityIds).not.toHaveBeenCalledWith('HELP_DOC', expect.anything())
    expect(result.deadEntityRows).toEqual({ MOUNT_CHUNK: 0, MEMORY: 1, CONVERSATION_CHUNK: 2, HELP_DOC: 0 })
    expect(totalPrunedRows(result)).toBe(3)
  })

  it('deletes nothing of a type whose table cannot be read, and still judges the others', async () => {
    const repos = makeRepos({
      ids: { MOUNT_CHUNK: ['a', 'b'], MEMORY: ['m1', 'm2'] },
      existing: { MOUNT_CHUNK: null, MEMORY: new Set(['m1']) },
      statusProfiles: ['p1'],
      liveProfiles: ['p1'],
    })
    const result = await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.embeddingStatus.deleteByEntityIds).not.toHaveBeenCalledWith('MOUNT_CHUNK', expect.anything())
    expect(repos.embeddingStatus.deleteByEntityIds).toHaveBeenCalledWith('MEMORY', ['m2'])
    expect(repos.embeddingStatus.deleteByProfileId).not.toHaveBeenCalled()
    expect(result.unreadable).toEqual(['MOUNT_CHUNK'])
    expect(result.deadEntityRows.MOUNT_CHUNK).toBe(0)
  })

  it('does nothing when every row belongs to a live entity and profile', async () => {
    const repos = makeRepos({
      ids: { MOUNT_CHUNK: ['a'], MEMORY: ['m'] },
      existing: { MOUNT_CHUNK: new Set(['a']), MEMORY: new Set(['m']) },
      statusProfiles: ['p1'],
      liveProfiles: ['p1'],
    })
    await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.embeddingStatus.deleteByEntityIds).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.deleteByProfileId).not.toHaveBeenCalled()
  })

  it('a dry run counts what it would remove and deletes nothing', async () => {
    const repos = makeRepos({
      ids: { CONVERSATION_CHUNK: ['c1', 'c2'] },
      existing: { CONVERSATION_CHUNK: new Set() },
      statusProfiles: ['p1', 'gone'],
      liveProfiles: ['p1'],
    })
    const result = await pruneEmbeddingStatus(repos as unknown as Repos, { dryRun: true })
    expect(repos.embeddingStatus.deleteByEntityIds).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.deleteByProfileId).not.toHaveBeenCalled()
    expect(result.deadEntityRows.CONVERSATION_CHUNK).toBe(2)
    expect(result.deadProfileRows).toBe(1)
  })

  it('deletes no profile rows when the profiles cannot be read (a failed read is not "all deleted")', async () => {
    const repos = makeRepos({ statusProfiles: ['p1', 'p2'], liveProfiles: ['p1', 'p2'] })
    repos.embeddingProfiles.findAllOrThrow.mockRejectedValue(new Error('database is locked'))
    const result = await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.embeddingStatus.deleteByProfileId).not.toHaveBeenCalled()
    expect(result.deadProfileRows).toBe(0)
  })

  it('never throws', async () => {
    const repos = makeRepos({ ids: { MOUNT_CHUNK: ['a'] }, existing: { MOUNT_CHUNK: new Set() } })
    repos.embeddingStatus.deleteByEntityIds.mockRejectedValue(new Error('disk full'))
    await expect(pruneEmbeddingStatus(repos as unknown as Repos)).resolves.toEqual(
      expect.objectContaining({ deadEntityRows: expect.objectContaining({ MOUNT_CHUNK: 0 }) }),
    )
  })
})

describe('schedulePruneEmbeddingStatus (#703)', () => {
  const { getRepositories } = jest.requireMock('@/lib/repositories/factory') as { getRepositories: jest.Mock }

  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('ten store passes one after another run the prune at most twice', async () => {
    const { schedulePruneEmbeddingStatus, PRUNE_DEBOUNCE_MS } = await import('@/lib/embedding/prune-embedding-status')
    const repos = makeRepos({ ids: { MOUNT_CHUNK: ['a'] }, existing: { MOUNT_CHUNK: new Set(['a']) } })
    getRepositories.mockReturnValue(repos)

    for (let i = 0; i < 10; i++) {
      schedulePruneEmbeddingStatus()
      // Each pass takes a second, longer than a prune; nothing overlaps.
      await jest.advanceTimersByTimeAsync(1_000)
    }
    await jest.advanceTimersByTimeAsync(PRUNE_DEBOUNCE_MS + 1)

    const runs = repos.embeddingStatus.listProfileIds.mock.calls.length
    expect(runs).toBeGreaterThanOrEqual(1)
    expect(runs).toBeLessThanOrEqual(2)
  })

  it('a steady stream cannot hold the prune off past the maximum wait', async () => {
    const { schedulePruneEmbeddingStatus, PRUNE_MAX_WAIT_MS } = await import('@/lib/embedding/prune-embedding-status')
    const repos = makeRepos({})
    getRepositories.mockReturnValue(repos)

    for (let t = 0; t <= PRUNE_MAX_WAIT_MS + 2_000; t += 1_000) {
      schedulePruneEmbeddingStatus()
      await jest.advanceTimersByTimeAsync(1_000)
    }
    expect(repos.embeddingStatus.listProfileIds.mock.calls.length).toBeGreaterThanOrEqual(1)
  })
})
