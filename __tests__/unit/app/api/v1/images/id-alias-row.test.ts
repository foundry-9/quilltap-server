/**
 * `/api/v1/images/[id]` for a picture stored before 4.17, whose references
 * were rewritten to its alias's link (refactor 4.17 Phase 5): GET answers
 * from that link and the meta the backfill gave it (`fileId` is the link id
 * too), with its counts; DELETE deletes the link through `deleteStoredFile`;
 * a picture in use is refused. The retired row id, from text, reaches the
 * link through its alias while the link lives; with no live alias it names
 * nothing (refactor 4.17 Phase 11: no `files` row is left to fall back to).
 */

import { DELETE, GET } from '@/app/api/v1/images/[id]/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(),
}))

import { deleteStoredFile } from '@/lib/files/delete-stored-file'

const mockDeleteStoredFile = deleteStoredFile as jest.MockedFunction<typeof deleteStoredFile>
const mockRepos = createMockRepositoryContainer()

const T = '2026-01-01T00:00:00.000Z'

function install(characters: unknown[] = []) {
  const link = { id: 'link-chart', fileId: 'content-chart', mountPointId: 'mp-1', relativePath: 'chat/chart.webp', fileName: 'chart.webp', sha256: 'sha-chart', originalMimeType: 'image/webp', fileSizeBytes: 3, createdAt: T, updatedAt: T }
  ;(mockRepos as any).docMountFileLinks = {
    ...(mockRepos as any).docMountFileLinks,
    findByIdWithContent: jest.fn(async (id: string) => (id === 'link-chart' ? link : null)),
    findByIdsWithContent: jest.fn(async (ids: string[]) => (ids.includes('link-chart') ? [link] : [])),
  }
  // The row's meta, on its alias's link (copy-file-metadata-beside-links-v1).
  ;(mockRepos as any).docMountLinkMeta = {
    findByLinkIds: jest.fn(async (ids: readonly string[]) => new Map(ids.includes('link-chart')
      ? [['link-chart', { linkId: 'link-chart', category: 'IMAGE', source: 'UPLOADED', width: null, height: null, tags: [], createdAt: T, updatedAt: T }]]
      : [])),
  }
  // `row-chart` was re-addressed to `link-chart`; `row-other` to a link since deleted.
  ;(mockRepos as any).docMountLinkAliases = {
    findLinkIdByLegacyFileId: jest.fn(async (id: string) => (id === 'row-chart' ? 'link-chart' : id === 'row-other' ? 'link-gone' : null)),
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
})

it("GET answers the picture behind an alias link from the link and its meta, by its link id", async () => {
  install([{ id: 'char-1', defaultImageId: 'link-chart', avatarOverrides: [] }])
  const res = await GET(new NextRequest('http://localhost:3000/api/v1/images/link-chart'), ctx('link-chart'))
  expect(res.status).toBe(200)
  const { data } = await res.json()
  expect(data).toMatchObject({
    id: 'link-chart',
    linkId: 'link-chart',
    fileId: 'link-chart',
    filename: 'chart.webp',
    filepath: '/api/v1/files/link-chart',
    source: 'upload',
    _count: { charactersUsingAsDefault: 1, chatAvatarOverrides: 0 },
  })
})

it('GET of a retired row id reaches its alias link', async () => {
  install()
  const res = await GET(new NextRequest('http://localhost:3000/api/v1/images/row-chart'), ctx('row-chart'))
  expect(res.status).toBe(200)
  expect((await res.json()).data).toMatchObject({ id: 'link-chart', linkId: 'link-chart' })
})

it('GET of a retired row id whose link is gone names nothing', async () => {
  install()
  const res = await GET(new NextRequest('http://localhost:3000/api/v1/images/row-other'), ctx('row-other'))
  expect(res.status).toBe(404)
})

it('DELETE of an unused picture deletes its link through deleteStoredFile', async () => {
  install([{ id: 'char-1', defaultImageId: 'link-elsewhere', avatarOverrides: [] }])
  mockDeleteStoredFile.mockResolvedValue({
    status: 'deleted', linkId: 'link-chart', mountPointId: 'mp-1', relativePath: 'chat/chart.webp', dissociated: false,
  })
  const res = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/link-chart', { method: 'DELETE' }), ctx('link-chart'))

  expect(res.status).toBe(200)
  expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-chart', { dissociate: false }, mockRepos)
  expect((mockRepos as any).characters.update).not.toHaveBeenCalled()
})

it('DELETE of a retired row id whose link is gone is a 404 and deletes nothing (Phase 11)', async () => {
  install()
  const res = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/row-other', { method: 'DELETE' }), ctx('row-other'))

  expect(res.status).toBe(404)
  expect(mockDeleteStoredFile).not.toHaveBeenCalled()
  expect((mockRepos as any).characters.update).not.toHaveBeenCalled()
})

it('DELETE of a picture a character holds is refused with its uses, and nothing goes', async () => {
  install([{ id: 'char-1', defaultImageId: 'link-chart', avatarOverrides: [] }])
  const associations = { characters: [{ id: 'char-1', name: 'Ada', usage: 'default' as const }], messages: [] }
  mockDeleteStoredFile.mockResolvedValue({ status: 'in-use', linkId: 'link-chart', associations })
  const res = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/link-chart', { method: 'DELETE' }), ctx('link-chart'))

  expect(res.status).toBe(400)
  expect((await res.json()).details.code).toBe('FILE_HAS_ASSOCIATIONS')
})
