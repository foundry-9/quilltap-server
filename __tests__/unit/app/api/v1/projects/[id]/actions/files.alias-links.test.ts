/**
 * @jest-environment node
 *
 * Project file association (refactor 4.17 Phase 5): `add-file` and
 * `remove-file` take a link id, and for a file whose `files` row records no
 * link (most rows written before 4.17) that link is its alias's. The listing
 * a store-less project falls back to answers each row by the same link id,
 * so what it lists is what `add-file` / `remove-file` accept.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/file-storage/project-store-bridge', () => ({ getProjectDocumentStore: jest.fn(async () => null) }))
jest.mock('@/lib/mount-index/reach', () => ({
  resolveProjectStore: jest.fn(async () => ({ status: 'none', store: null })),
  projectStoreRefusal: jest.fn(() => null),
  classifyMount: jest.fn(async () => null),
}))
jest.mock('@/lib/mount-index/file-ops', () => ({
  moveFile: jest.fn(async () => ({ strategy: 'db-link' })),
  FileOpError: jest.requireActual('@/lib/mount-index/file-op-error').FileOpError,
}))
jest.mock('@/lib/mount-index/database-store', () => ({ DatabaseStoreError: class DatabaseStoreError extends Error {} }))

import { NextRequest } from 'next/server'
import { handleAddFile, handleListFiles, handleRemoveFile } from '@/app/api/v1/projects/[id]/actions/files'
import { getProjectDocumentStore } from '@/lib/file-storage/project-store-bridge'

const PROJECT_ID = 'project-1'
const ROW = { id: 'row-old', originalFilename: 'map.png', mimeType: 'image/png', size: 3, category: 'IMAGE', storageKey: 'mount-blob:mp-1:blob-1', mountLinkId: null, projectId: PROJECT_ID, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }

function makeCtx() {
  return {
    user: { id: 'user-1' },
    repos: {
      projects: { findById: jest.fn(async () => ({ id: PROJECT_ID })) },
      files: {
        findAll: jest.fn(async () => [ROW]),
        findByIdOrMountLinkId: jest.fn(async (id: string) => (id === ROW.id ? ROW : null)),
        update: jest.fn(async () => ROW),
      },
      docMountFileLinks: {
        findByIdWithContent: jest.fn(async (id: string) =>
          (id === 'link-old' ? { id, mountPointId: 'mock-uploads-mount', relativePath: 'images/map.webp' } : null)),
      },
      docMountPoints: { findById: jest.fn(async (id: string) => ({ id, name: id, mountType: 'database' })) },
      docMountLinkAliases: {
        findLinkIdsByLegacyFileIds: jest.fn(async () => new Map([[ROW.id, 'link-old']])),
        findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => (linkId === 'link-old' ? [ROW.id] : [])),
      },
    },
  }
}

const jsonReq = (method: string, body: unknown) =>
  new NextRequest(`http://localhost/api/v1/projects/${PROJECT_ID}`, { method, body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

it("lists a row that records no link by its alias's link", async () => {
  const ctx = makeCtx()
  const res = await handleListFiles(PROJECT_ID, ctx as never)
  expect(res.status).toBe(200)
  expect((await res.json()).files.map((f: { id: string }) => f.id)).toEqual(['link-old'])
})

it('add-file and remove-file find the row behind an alias link', async () => {
  const ctx = makeCtx()
  // The project's store; the link moves into it and back out to Uploads.
  jest.mocked(getProjectDocumentStore).mockResolvedValue({ mountPointId: 'mp-project', mountPointName: 'Project' })
  expect((await handleAddFile(jsonReq('POST', { linkId: 'link-old' }), PROJECT_ID, ctx as never)).status).toBe(200)
  expect(ctx.repos.files.update).toHaveBeenCalledWith('row-old', { projectId: PROJECT_ID })
  ctx.repos.docMountFileLinks.findByIdWithContent.mockResolvedValue({ id: 'link-old', mountPointId: 'mp-project', relativePath: 'images/map.webp' })
  expect((await handleRemoveFile(jsonReq('DELETE', { linkId: 'link-old' }), PROJECT_ID, ctx as never)).status).toBe(200)
  expect(ctx.repos.files.update).toHaveBeenLastCalledWith('row-old', { projectId: null })
  jest.mocked(getProjectDocumentStore).mockResolvedValue(null)
})

it("refuses the row's own id with a 400 naming linkId", async () => {
  const ctx = makeCtx()
  const res = await handleAddFile(jsonReq('POST', { linkId: 'row-old' }), PROJECT_ID, ctx as never)
  expect(res.status).toBe(400)
  expect((await res.json()).error).toBe("linkId must be a stored file's link id; row-old is not one")
  expect(ctx.repos.files.update).not.toHaveBeenCalled()
})
