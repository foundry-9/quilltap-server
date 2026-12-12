/**
 * `findProjectFileStats` (`lib/projects/project-file-stats.ts`, refactor 4.17
 * Phase 8): the files filed under a project are its `files` rows (by
 * `projectId`) and the links with meta in its own store, one file once. Home
 * data's file activity and project info's file count read it, so a project
 * whose store is disabled or folder-backed keeps its count and activity.
 */

import { findProjectFileStats } from '@/lib/projects/project-file-stats'
import { resolveProjectStore } from '@/lib/mount-index/reach'
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge'

jest.mock('@/lib/mount-index/reach', () => ({ resolveProjectStore: jest.fn() }))
jest.mock('@/lib/file-storage/project-store-bridge', () => ({ getProjectDocumentStore: jest.fn() }))

type Row = { id: string; projectId: string | null; updatedAt: string; mountLinkId?: string | null }
type Meta = { mountPointId: string; linkId: string; updatedAt: string }

function repos(rows: Row[], metas: Meta[], aliases: Record<string, string> = {}) {
  return {
    files: { findAll: jest.fn(async () => rows) },
    docMountFileLinks: {
      // Every recorded link in these fixtures exists.
      findByIdsWithContent: jest.fn(async (ids: string[]) => ids.map((id) => ({ id }))),
    },
    docMountLinkAliases: {
      findLinkIdsByLegacyFileIds: jest.fn(async (ids: readonly string[]) =>
        new Map(ids.filter((id) => aliases[id]).map((id) => [id, aliases[id]]))),
    },
    docMountLinkMeta: {
      findInMountPoints: jest.fn(async (storeIds: readonly string[]) =>
        metas.filter((m) => storeIds.includes(m.mountPointId)).map((m) => ({ mountPointId: m.mountPointId, meta: { linkId: m.linkId, updatedAt: m.updatedAt } }))),
    },
  } as never
}

/** The official store each project names, as `resolveProjectStore(…, { requireEnabled: false })` answers it. */
function stores(byProject: Record<string, { id: string; enabled?: boolean; mountType?: string } | null>) {
  jest.mocked(resolveProjectStore).mockImplementation(async (projectId) => {
    const store = byProject[projectId as string] ?? null
    return store
      ? { store: { id: store.id, enabled: store.enabled ?? true, mountType: store.mountType ?? 'database' } as never, status: store.enabled === false ? 'disabled' : 'ok', mountPointId: store.id, storeName: 'Files', projectName: 'P' }
      : { store: null, status: 'unset', mountPointId: null, storeName: null, projectName: 'P' }
  })
}

beforeEach(() => {
  jest.mocked(resolveProjectStore).mockReset()
  jest.mocked(getProjectDocumentStore).mockReset()
  jest.mocked(getProjectDocumentStore).mockResolvedValue(null)
})

describe('findProjectFileStats', () => {
  it('counts a file that is both a row and meta in the store once, and takes the newest activity', async () => {
    stores({ p1: { id: 'store-1' } })
    const r = repos(
      [
        { id: 'row-a', projectId: 'p1', updatedAt: '2026-01-01T00:00:00.000Z', mountLinkId: 'link-a' },
        { id: 'row-b', projectId: 'p1', updatedAt: '2026-02-01T00:00:00.000Z' }, // known by its alias
        { id: 'row-other', projectId: 'p2', updatedAt: '2026-09-01T00:00:00.000Z' },
      ],
      [
        { mountPointId: 'store-1', linkId: 'link-a', updatedAt: '2026-01-02T00:00:00.000Z' },
        { mountPointId: 'store-1', linkId: 'link-b', updatedAt: '2026-02-01T00:00:00.000Z' },
        { mountPointId: 'store-1', linkId: 'link-moved-in', updatedAt: '2026-03-01T00:00:00.000Z' },
      ],
      { 'row-b': 'link-b' },
    )
    const stats = await findProjectFileStats(['p1'], r)
    expect(stats.get('p1')).toEqual({ count: 3, lastFileActivity: new Date('2026-03-01T00:00:00.000Z') })
    expect(stats.has('p2')).toBe(false)
  })

  it('a project whose store is disabled keeps its count and activity: the store is read enabled or not', async () => {
    stores({ p1: { id: 'store-off', enabled: false } })
    const r = repos([], [{ mountPointId: 'store-off', linkId: 'link-1', updatedAt: '2026-04-01T00:00:00.000Z' }])
    const stats = await findProjectFileStats(['p1'], r)
    expect(resolveProjectStore).toHaveBeenCalledWith('p1', expect.objectContaining({ requireEnabled: false }), r)
    expect(stats.get('p1')).toEqual({ count: 1, lastFileActivity: new Date('2026-04-01T00:00:00.000Z') })
  })

  it('a project whose store is folder-backed keeps its count and activity from its rows', async () => {
    stores({ p1: { id: 'store-folder', mountType: 'filesystem' } })
    // A folder store's links are indexed from disk and carry no meta.
    const r = repos(
      [
        { id: 'row-1', projectId: 'p1', updatedAt: '2026-05-01T00:00:00.000Z' },
        { id: 'row-2', projectId: 'p1', updatedAt: '2026-05-03T00:00:00.000Z' },
      ],
      [],
    )
    const stats = await findProjectFileStats(['p1'], r)
    expect(stats.get('p1')).toEqual({ count: 2, lastFileActivity: new Date('2026-05-03T00:00:00.000Z') })
  })

  it('a project that names no store falls back to the store an upload would go to', async () => {
    stores({})
    jest.mocked(getProjectDocumentStore).mockResolvedValue({ mountPointId: 'store-picked', mountPointName: 'Files' })
    const r = repos([], [{ mountPointId: 'store-picked', linkId: 'link-1', updatedAt: '2026-06-01T00:00:00.000Z' }])
    expect((await findProjectFileStats(['p1'], r)).get('p1')?.count).toBe(1)
  })

  it('answers zero for a project with nothing filed, and still counts rows when the store lookup fails', async () => {
    jest.mocked(resolveProjectStore).mockRejectedValue(new Error('mount index gone'))
    const r = repos([{ id: 'row-1', projectId: 'p2', updatedAt: '2026-07-01T00:00:00.000Z' }], [])
    const stats = await findProjectFileStats(['p1', 'p2'], r)
    expect(stats.get('p1')).toEqual({ count: 0, lastFileActivity: null })
    expect(stats.get('p2')?.count).toBe(1)
  })

  it('reads nothing for no projects', async () => {
    const r = repos([], [])
    expect((await findProjectFileStats([], r)).size).toBe(0)
    expect((r as never as { files: { findAll: jest.Mock } }).files.findAll).not.toHaveBeenCalled()
  })
})
