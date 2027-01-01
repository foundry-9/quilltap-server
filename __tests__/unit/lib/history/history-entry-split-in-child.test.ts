/**
 * A history sweep in the job child that splits its run into several entries
 * for one day. Each entry goes through `createEntryDocument`, whose
 * `pathTaken` check must see the entries the same job has already (only)
 * buffered; otherwise both pick `<day>.md` and, when the parent applies the
 * batch, the second is refused (`pathTaken` / `mtimeConflict`) and lost.
 *
 * The buffered writes are replayed here under the store's createOnly and
 * expectedMtime rules to show every entry lands.
 */
jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/logger', () => {
  const mock: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))
jest.mock('@/lib/mount-index/db-store-events', () => ({
  emitDocumentWritten: jest.fn(), emitDocumentDeleted: jest.fn(), emitDocumentMoved: jest.fn(),
}))
jest.mock('@/lib/mount-index/folder-paths', () => ({
  assertRoomToSave: async () => {},
  ensureFolderPath: jest.fn().mockResolvedValue('folder-id'),
  folderHasContents: jest.fn().mockResolvedValue(false),
}))
jest.mock('@/lib/process/runtime', () => ({
  ...jest.requireActual('@/lib/process/runtime'),
  isJobChild: () => true,
}))
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => require('@/lib/background-jobs/child/child-repositories-proxy').getChildRepositoriesProxy(),
}))
jest.mock('@/lib/repositories/locator', () => ({
  getRepositories: () => require('@/lib/background-jobs/child/child-repositories-proxy').getChildRepositoriesProxy(),
  getRepositoriesSafe: () => require('@/lib/background-jobs/child/child-repositories-proxy').getChildRepositoriesProxy(),
}))
jest.mock('@/lib/doc-edit/path-resolver', () => {
  const actual = jest.requireActual('@/lib/doc-edit/path-resolver')
  return {
    ...actual,
    resolveDocEditPath: jest.fn(async (_scope: string, rel: string, opts: { mountPoint: string }) => ({
      scope: 'document_store', mountType: 'database', mountPointId: opts.mountPoint, mountPointName: 'Store',
      relativePath: rel, absolutePath: '', basePath: '',
    })),
  }
})

import { getRepositories as realRepos } from '@/lib/database/repositories'
import { runWithJobScope, flushPendingWrites, __resetProxyCacheForTesting } from '@/lib/background-jobs/child/child-repositories-proxy'

const committed = new Map<string, { lastModified: string; content: string }>()

function fakeRepos() {
  return {
    docMountPoints: { findById: jest.fn(async (id: string) => ({ id, name: 'Store', mountType: 'database', basePath: '', enabled: true, conversionStatus: 'idle', storeType: 'documents' })) },
    docMountFileLinks: {
      findShutStoreOfHardLink: async () => null,
      findByMountPointAndPath: jest.fn(async (_mp: string, rel: string) => committed.has(rel.toLowerCase()) ? { id: `l-${rel}`, fileType: 'markdown' } : null),
      linkDocumentContent: jest.fn(),
    },
    docMountDocuments: {
      findByMountPointAndPath: jest.fn(async (_mp: string, rel: string) => {
        const c = committed.get(rel.toLowerCase())
        return c ? { linkId: `l-${rel}`, lastModified: c.lastModified, content: c.content } : null
      }),
      findManyByMountPointsInFolder: jest.fn().mockResolvedValue([]),
    },
    docMountFolders: { findByMountPointAndPath: jest.fn().mockResolvedValue(null) },
  }
}

/** The store's createOnly / expectedMtime rules, in miniature. */
function applyLinkDocumentContent(input: { relativePath: string; content: string; lastModified: string; createOnly?: boolean; expectedMtime?: number }) {
  const key = input.relativePath.toLowerCase()
  const existing = committed.get(key)
  if (existing && input.createOnly) return { pathTaken: true }
  if (existing && input.expectedMtime !== undefined && new Date(existing.lastModified).getTime() !== input.expectedMtime) {
    return { mtimeConflict: true }
  }
  committed.set(key, { lastModified: input.lastModified, content: input.content })
  return {}
}

beforeEach(() => { __resetProxyCacheForTesting(); committed.clear() })

it('two same-day entries written in one child job get distinct paths and both land', async () => {
  ;(realRepos as jest.Mock).mockReturnValue(fakeRepos())
  const { createEntryDocument } = require('@/lib/history/store') as typeof import('@/lib/history/store')

  const { paths, writes } = await runWithJobScope('job-sweep', async () => {
    const p1 = await createEntryDocument('mp-1', '2026-12-01', 'ENTRY A')
    await new Promise(r => setTimeout(r, 5)) // distinct ms timestamps
    const p2 = await createEntryDocument('mp-1', '2026-12-01', 'ENTRY B')
    return { paths: [p1, p2], writes: flushPendingWrites() }
  })

  expect(paths).toEqual(['Knowledge/History/2026-12-01.md', 'Knowledge/History/2026-12-01-2.md'])

  const linkWrites = writes.filter(w => w.method === 'docMountFileLinks.linkDocumentContent')
  // One write each: no blank first.
  expect(linkWrites).toHaveLength(2)
  const results = linkWrites.map(w => applyLinkDocumentContent(w.args[0] as never))
  expect(results).toEqual([{}, {}])
  expect(committed.get('knowledge/history/2026-12-01.md')?.content).toBe('ENTRY A')
  expect(committed.get('knowledge/history/2026-12-01-2.md')?.content).toBe('ENTRY B')
})
