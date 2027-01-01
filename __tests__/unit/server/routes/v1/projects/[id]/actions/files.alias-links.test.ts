/**
 * Project file association for files filed for a project by subject
 * (refactor 4.17 Phase 11: an older `files` row's `projectId` became its
 * link's subject). The listing a store-less project falls back to answers
 * each such file by its link id, which is what `add-file` / `remove-file`
 * take; `remove-file` takes the project off the link's subjects (and moves
 * nothing for a link outside the project's store); a retired row id is
 * refused.
 */

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn())
jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/file-storage/project-store-bridge', () => ({ getProjectDocumentStoreToRead: jest.fn(async () => null) }))
jest.mock('@/lib/mount-index/reach', () => ({
  resolveProjectStore: jest.fn(async () => ({ status: 'none', store: null })),
  projectStoreRefusal: jest.fn(() => null),
  classifyMountOrThrow: jest.fn(async () => null),
}))
jest.mock('@/lib/mount-index/file-ops', () => ({
  moveFile: jest.fn(async () => ({ strategy: 'db-link' })),
  FileOpError: jest.requireActual('@/lib/mount-index/file-op-error').FileOpError,
}))
jest.mock('@/lib/mount-index/database-store', () => ({ DatabaseStoreError: class DatabaseStoreError extends Error {} }))

import { handleAddFile, handleListFiles, handleRemoveFile } from '@/server/routes/v1/projects/[id]/actions/files'
import { getProjectDocumentStoreToRead } from '@/lib/file-storage/project-store-bridge'
import { moveFile } from '@/lib/mount-index/file-ops'

const PROJECT_ID = 'project-1'
const T = '2026-01-01T00:00:00.000Z'
const LINK = {
  id: 'link-old',
  mountPointId: 'mock-uploads-mount',
  relativePath: 'images/maps/map.webp',
  fileName: 'map.webp',
  originalFileName: 'map.png',
  originalMimeType: 'image/png',
  description: 'The harbour chart',
  fileSizeBytes: 3,
  createdAt: T,
  updatedAt: T,
}

function makeCtx() {
  return {
    user: { id: 'user-1' },
    repos: {
      projects: { findById: jest.fn(async () => ({ id: PROJECT_ID })) },
      docMountFileLinks: {
        findByIdWithContent: jest.fn(async (id: string) => (id === LINK.id ? { ...LINK } : null)),
        findByIdsWithContent: jest.fn(async (ids: string[]) => (ids.includes(LINK.id) ? [{ ...LINK }] : [])),
        removeSubjects: jest.fn(async () => 1),
      },
      docMountLinkMeta: {
        // The link is filed for the project by subject.
        findLinksBySubjects: jest.fn(async (ids: string[]) => new Map(ids.includes(PROJECT_ID) ? [[PROJECT_ID, [LINK.id]]] : [])),
        findByLinkIds: jest.fn(async (ids: string[]) => new Map(ids.includes(LINK.id)
          ? [[LINK.id, { linkId: LINK.id, category: 'IMAGE', source: 'UPLOADED', width: 8, height: 9, tags: [] }]]
          : [])),
      },
      docMountPoints: { findById: jest.fn(async (id: string) => ({ id, name: id, mountType: 'database' })) },
    },
  }
}

beforeEach(() => {
  jest.clearAllMocks()
})

const jsonReq = (method: string, body: unknown) =>
  new Request(`http://localhost/api/v1/projects/${PROJECT_ID}`, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

it('lists a store-less project\'s files filed for it by subject, by link id', async () => {
  const ctx = makeCtx()
  const res = await handleListFiles(PROJECT_ID, ctx as never)
  expect(res.status).toBe(200)
  const { files } = await res.json()
  expect(files).toEqual([expect.objectContaining({
    id: 'link-old',
    filename: 'map.png',
    mimeType: 'image/webp',
    category: 'IMAGE',
    description: 'The harbour chart',
    projectId: PROJECT_ID,
    folderPath: '/images/maps/',
    width: 8,
    height: 9,
  })])
})

it('add-file moves the link into the project store; remove-file moves it out and takes the project subject off', async () => {
  const ctx = makeCtx()
  jest.mocked(getProjectDocumentStoreToRead).mockResolvedValue({ mountPointId: 'mp-project', mountPointName: 'Project' })
  expect((await handleAddFile(jsonReq('POST', { linkId: 'link-old' }), PROJECT_ID, ctx as never)).status).toBe(200)
  expect(moveFile).toHaveBeenCalledWith(expect.objectContaining({ sourceMountPointId: 'mock-uploads-mount', destMountPointId: 'mp-project' }))
  expect(ctx.repos.docMountFileLinks.removeSubjects).not.toHaveBeenCalled()

  jest.mocked(moveFile).mockClear()
  ctx.repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({ ...LINK, mountPointId: 'mp-project' })
  expect((await handleRemoveFile(jsonReq('DELETE', { linkId: 'link-old' }), PROJECT_ID, ctx as never)).status).toBe(200)
  expect(moveFile).toHaveBeenCalledWith(expect.objectContaining({ sourceMountPointId: 'mp-project', destMountPointId: 'mock-uploads-mount' }))
  expect(ctx.repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-old', [PROJECT_ID])
  jest.mocked(getProjectDocumentStoreToRead).mockResolvedValue(null)
})

it('remove-file of a link outside the project store filed for it by subject moves nothing and unfiles it', async () => {
  const ctx = makeCtx()
  jest.mocked(getProjectDocumentStoreToRead).mockResolvedValue({ mountPointId: 'mp-project', mountPointName: 'Project' })
  jest.mocked(moveFile).mockClear()

  const res = await handleRemoveFile(jsonReq('DELETE', { linkId: 'link-old' }), PROJECT_ID, ctx as never)

  expect(res.status).toBe(200)
  expect(moveFile).not.toHaveBeenCalled()
  expect(ctx.repos.docMountFileLinks.removeSubjects).toHaveBeenCalledWith('link-old', [PROJECT_ID])
  jest.mocked(getProjectDocumentStoreToRead).mockResolvedValue(null)
})

it("refuses a retired row id with a 400 naming linkId", async () => {
  const ctx = makeCtx()
  const res = await handleAddFile(jsonReq('POST', { linkId: 'row-old' }), PROJECT_ID, ctx as never)
  expect(res.status).toBe(400)
  expect((await res.json()).error).toBe("linkId must be a stored file's link id; row-old is not one")
  expect(moveFile).not.toHaveBeenCalled()
})
