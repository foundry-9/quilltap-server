/**
 * `useLibrarySource(view)`: a view's store is resolved through the existing
 * reads (by id at once; Quilltap Uploads by the `isUploadsStore` flag on the
 * store list; a project's own store by its `officialMountPointId`, else the
 * start-up heal's pick), and the store is then read through the existing
 * endpoints under the existing `queryKeys.mountPoints` keys, so the
 * `mountPoints` realtime topic keeps invalidating it. No other route is asked.
 */

import { renderHook, waitFor } from '@testing-library/react'
import { createQueryWrapper } from '../../../helpers/renderWithQuery'
import { useLibrarySource } from '@/components/library/useLibrarySource'
import { filesView, projectFilesView, storeView } from '@/lib/library/views'
import { queryKeys } from '@/lib/query/keys'

const T = '2026-11-02T00:00:00.000Z'

function listedFile(mountPointId: string, relativePath: string) {
  return { id: `link-${relativePath}`, mountPointId, relativePath, fileName: relativePath.split('/').pop(), fileSizeBytes: 10, lastModified: T }
}

const requested: string[] = []
let routes: Record<string, unknown>

beforeEach(() => {
  requested.length = 0
  routes = {
    '/api/v1/mount-points': {
      mountPoints: [
        { id: 'mp-shelf', name: 'Cog Shelf' },
        { id: 'mp-uploads', name: 'Quilltap Uploads', isUploadsStore: true },
      ],
    },
    '/api/v1/mount-points/mp-uploads': { mountPoint: { id: 'mp-uploads', name: 'Quilltap Uploads', mountType: 'database' } },
    '/api/v1/mount-points/mp-uploads/files': { files: [listedFile('mp-uploads', 'drafts/letter.md')], folders: ['drafts'] },
    '/api/v1/mount-points/mp-shelf': { mountPoint: { id: 'mp-shelf', name: 'Cog Shelf', mountType: 'database' } },
    '/api/v1/mount-points/mp-shelf/files': { files: [listedFile('mp-shelf', 'gears.md')], folders: [] },
    '/api/v1/projects/proj-1/mount-points': {
      mountPoints: [
        { id: 'mp-loose', name: 'Loose Folder', mountType: 'filesystem', storeType: 'documents' },
        { id: 'mp-shelf', name: 'Cog Shelf', mountType: 'database', storeType: 'documents' },
      ],
      officialMountPointId: null,
    },
  }
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    requested.push(url.pathname)
    const payload = routes[url.pathname]
    if (payload === undefined) {
      return { ok: false, status: 404, statusText: 'Not Found', json: async () => ({ error: 'Not found' }) } as Response
    }
    return { ok: true, status: 200, statusText: 'OK', json: async () => payload } as Response
  }) as unknown as typeof fetch
})

describe('useLibrarySource', () => {
  it('a store view reads that store at once, and nothing that resolves a store', async () => {
    const { wrapper, queryClient } = createQueryWrapper()
    const { result } = renderHook(() => useLibrarySource(storeView('mp-shelf')), { wrapper })
    expect(result.current.storeId).toBe('mp-shelf')
    expect(result.current.resolving).toBe(false)
    await waitFor(() => expect(result.current.entries).toHaveLength(1))
    expect(result.current.entries[0]).toMatchObject({ relativePath: 'gears.md', folder: '' })
    expect(result.current.store?.name).toBe('Cog Shelf')
    expect(requested.sort()).toEqual(['/api/v1/mount-points/mp-shelf', '/api/v1/mount-points/mp-shelf/files'])
    expect(queryClient.getQueryData(queryKeys.mountPoints.files('mp-shelf'))).toBeDefined()
    expect(queryClient.getQueryData(queryKeys.mountPoints.detail('mp-shelf'))).toBeDefined()
  })

  it('Files finds Quilltap Uploads by its flag, then lists it with its folders', async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useLibrarySource(filesView()), { wrapper })
    expect(result.current.resolving).toBe(true)
    await waitFor(() => expect(result.current.storeId).toBe('mp-uploads'))
    await waitFor(() => expect(result.current.entries).toHaveLength(1))
    expect(result.current.entries[0]).toMatchObject({ relativePath: 'drafts/letter.md', folder: 'drafts' })
    expect(result.current.tree).toEqual([{ path: 'drafts', itemCount: 1 }])
    expect(requested).not.toContain('/api/v1/projects/proj-1/mount-points')
  })

  it('Files answers no store when Uploads was never provisioned', async () => {
    routes['/api/v1/mount-points'] = { mountPoints: [{ id: 'mp-shelf', name: 'Cog Shelf' }] }
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useLibrarySource(filesView()), { wrapper })
    await waitFor(() => expect(result.current.resolving).toBe(false))
    expect(result.current.storeId).toBeNull()
    expect(result.current.unreachable).toBe(false)
    expect(requested).toEqual(['/api/v1/mount-points'])
  })

  it('Files says the lookup failed when the store list cannot be read', async () => {
    delete routes['/api/v1/mount-points']
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useLibrarySource(filesView()), { wrapper })
    await waitFor(() => expect(result.current.unreachable).toBe(true))
    expect(result.current.storeId).toBeNull()
  })

  it("a project's view takes its official store, else the store the heal would pick", async () => {
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useLibrarySource(projectFilesView('proj-1')), { wrapper })
    await waitFor(() => expect(result.current.storeId).toBe('mp-shelf'))
    await waitFor(() => expect(result.current.entries).toHaveLength(1))
    expect(requested).not.toContain('/api/v1/mount-points')
  })

  it("a project's view answers no store for a project with none", async () => {
    routes['/api/v1/projects/proj-1/mount-points'] = { mountPoints: [], officialMountPointId: null }
    const { wrapper } = createQueryWrapper()
    const { result } = renderHook(() => useLibrarySource(projectFilesView('proj-1')), { wrapper })
    await waitFor(() => expect(result.current.resolving).toBe(false))
    expect(result.current.storeId).toBeNull()
    expect(result.current.unreachable).toBe(false)
  })

  it('a write settles the store it touched through the store key', async () => {
    const { wrapper, queryClient } = createQueryWrapper()
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries')
    const { result } = renderHook(() => useLibrarySource(storeView('mp-shelf')), { wrapper })
    await waitFor(() => expect(result.current.entries).toHaveLength(1))
    routes['/api/v1/mount-points/mp-shelf/folders'] = { success: true }
    await result.current.ops.createFolder('Springs')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.mountPoints.store('mp-shelf') })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.mountPoints.lists })
  })
})
