/**
 * `/api/v1/images/[id]` given the link id the image list hands out for a
 * picture whose `files` row records no link (refactor 4.17 Phase 5): the row
 * is found through its alias, so GET answers its metadata and counts, and
 * DELETE removes that row and its bytes (through the storage door, which
 * takes the row's alias link) and nothing else; a picture in use is refused.
 */

import { DELETE, GET } from '@/app/api/v1/images/[id]/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

const mockRepos = createMockRepositoryContainer()

const ROW = {
  id: 'row-chart',
  mountLinkId: null,
  originalFilename: 'chart.webp',
  mimeType: 'image/webp',
  size: 3,
  category: 'IMAGE',
  source: 'UPLOADED',
  sha256: 'sha-chart',
  storageKey: 'mount-blob:mp-1:blob-chart',
  tags: [],
  linkedTo: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}
const OTHER_ROW = { ...ROW, id: 'row-other', storageKey: 'mount-blob:mp-1:blob-other' }

function install(characters: unknown[] = []) {
  ;(mockRepos as any).files = {
    ...(mockRepos as any).files,
    findByIdOrMountLinkId: jest.fn(async (id: string) => [ROW, OTHER_ROW].find((r) => r.id === id) ?? null),
    findById: jest.fn(async (id: string) => [ROW, OTHER_ROW].find((r) => r.id === id) ?? null),
    delete: jest.fn(async () => true),
  }
  ;(mockRepos as any).docMountFileLinks = {
    ...(mockRepos as any).docMountFileLinks,
    findByIdWithContent: jest.fn(async (id: string) =>
      id === 'link-chart' ? { id, fileId: 'content-chart', mountPointId: 'mp-1', relativePath: 'chat/chart.webp', fileName: 'chart.webp', sha256: 'sha-chart', originalMimeType: 'image/webp' } : null),
  }
  ;(mockRepos as any).docMountLinkAliases = {
    findLinkIdByLegacyFileId: jest.fn(async () => null),
    findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => (linkId === 'link-chart' ? ['row-chart'] : [])),
  }
  ;(mockRepos as any).characters = {
    ...(mockRepos as any).characters,
    findAll: jest.fn(async () => characters),
    update: jest.fn(async () => null),
  }
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
  setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, { id: 'user-1', email: 'a@example.com', name: 'Ada' })
  jest.mocked(fileStorageManager.fileExists).mockResolvedValue(true)
})

it("GET answers the row behind an alias link, with its link as the id", async () => {
  install([{ id: 'char-1', defaultImageId: 'link-chart', avatarOverrides: [] }])
  const res = await GET(new NextRequest('http://localhost:3000/api/v1/images/link-chart'), ctx('link-chart'))
  expect(res.status).toBe(200)
  const { data } = await res.json()
  expect(data).toMatchObject({ id: 'link-chart', fileId: 'row-chart' })
})

it('DELETE of an unused picture removes that row and its bytes, and nothing else', async () => {
  install([{ id: 'char-1', defaultImageId: 'link-elsewhere', avatarOverrides: [] }])
  const res = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/link-chart', { method: 'DELETE' }), ctx('link-chart'))

  expect(res.status).toBe(200)
  expect(fileStorageManager.deleteFile).toHaveBeenCalledTimes(1)
  expect(fileStorageManager.deleteFile).toHaveBeenCalledWith(ROW)
  expect((mockRepos as any).files.delete).toHaveBeenCalledTimes(1)
  expect((mockRepos as any).files.delete).toHaveBeenCalledWith('row-chart')
  expect((mockRepos as any).characters.update).not.toHaveBeenCalled()
})

it('DELETE of a picture a character holds by its alias link is refused, and nothing goes', async () => {
  install([{ id: 'char-1', defaultImageId: 'link-chart', avatarOverrides: [] }])
  const res = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/link-chart', { method: 'DELETE' }), ctx('link-chart'))

  expect(res.status).toBe(400)
  expect(fileStorageManager.deleteFile).not.toHaveBeenCalled()
  expect((mockRepos as any).files.delete).not.toHaveBeenCalled()
})
