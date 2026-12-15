/**
 * `pruneEmbeddingStatus` (#624): status rows for retired mount chunks and
 * deleted embedding profiles go; rows for live ones stay; an unreadable mount
 * index deletes nothing.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import { pruneEmbeddingStatus } from '@/lib/embedding/prune-embedding-status'

function makeRepos(opts: {
  chunkIds: string[]
  existing: Set<string> | null
  statusProfiles: string[]
  liveProfiles: string[]
}) {
  return {
    embeddingStatus: {
      listEntityIdsByType: jest.fn().mockResolvedValue(opts.chunkIds),
      listProfileIds: jest.fn().mockResolvedValue(opts.statusProfiles),
      deleteByEntityIds: jest.fn().mockResolvedValue(undefined),
      deleteByProfileId: jest.fn().mockResolvedValue(undefined),
    },
    docMountChunks: { findExistingIds: jest.fn().mockResolvedValue(opts.existing) },
    // A failed non-strict read answers [] — never consulted by the prune.
    embeddingProfiles: {
      findAll: jest.fn().mockResolvedValue([]),
      findAllOrThrow: jest.fn().mockResolvedValue(opts.liveProfiles.map(id => ({ id }))),
    },
  }
}

type Repos = Parameters<typeof pruneEmbeddingStatus>[0]

describe('pruneEmbeddingStatus', () => {
  it('deletes the rows of chunks that are gone and of profiles that are deleted', async () => {
    const repos = makeRepos({ chunkIds: ['a', 'b', 'c'], existing: new Set(['a']), statusProfiles: ['p1', 'p2'], liveProfiles: ['p1'] })
    const result = await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.embeddingStatus.listEntityIdsByType).toHaveBeenCalledWith('MOUNT_CHUNK')
    expect(repos.docMountChunks.findExistingIds).toHaveBeenCalledWith(['a', 'b', 'c'])
    expect(repos.embeddingStatus.deleteByEntityIds).toHaveBeenCalledWith('MOUNT_CHUNK', ['b', 'c'])
    expect(repos.embeddingStatus.deleteByProfileId).toHaveBeenCalledTimes(1)
    expect(repos.embeddingStatus.deleteByProfileId).toHaveBeenCalledWith('p2')
    expect(result).toEqual({ deadChunkRows: 2, deadProfileRows: 1, mountIndexUnavailable: false })
  })

  it('deletes no chunk rows when the mount index cannot be read', async () => {
    const repos = makeRepos({ chunkIds: ['a', 'b'], existing: null, statusProfiles: ['p1'], liveProfiles: ['p1'] })
    const result = await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.embeddingStatus.deleteByEntityIds).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.deleteByProfileId).not.toHaveBeenCalled()
    expect(result).toEqual({ deadChunkRows: 0, deadProfileRows: 0, mountIndexUnavailable: true })
  })

  it('does nothing when every row belongs to a live chunk and profile', async () => {
    const repos = makeRepos({ chunkIds: ['a'], existing: new Set(['a']), statusProfiles: ['p1'], liveProfiles: ['p1'] })
    await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.embeddingStatus.deleteByEntityIds).not.toHaveBeenCalled()
    expect(repos.embeddingStatus.deleteByProfileId).not.toHaveBeenCalled()
  })

  it('deletes no profile rows when the profiles cannot be read (a failed read is not "all deleted")', async () => {
    const repos = makeRepos({ chunkIds: [], existing: new Set(), statusProfiles: ['p1', 'p2'], liveProfiles: ['p1', 'p2'] })
    repos.embeddingProfiles.findAllOrThrow.mockRejectedValue(new Error('database is locked'))
    const result = await pruneEmbeddingStatus(repos as unknown as Repos)
    expect(repos.embeddingStatus.deleteByProfileId).not.toHaveBeenCalled()
    expect(result.deadProfileRows).toBe(0)
  })

  it('never throws', async () => {
    const repos = makeRepos({ chunkIds: ['a'], existing: new Set(), statusProfiles: [], liveProfiles: [] })
    repos.embeddingStatus.deleteByEntityIds.mockRejectedValue(new Error('disk full'))
    await expect(pruneEmbeddingStatus(repos as unknown as Repos)).resolves.toEqual(expect.objectContaining({ deadChunkRows: 0 }))
  })
})
