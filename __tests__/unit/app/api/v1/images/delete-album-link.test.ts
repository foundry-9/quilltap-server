/**
 * `/api/v1/images/[id]`:
 *
 * - #597: DELETE given the link id of an album picture with no `files` row
 *   once answered 200 with the picture's metadata and deleted nothing; 4.17
 *   made it a 409 naming the album route. Since refactor 4.17 Phase 9 every
 *   picture is deleted by its link through `deleteStoredFile`, row or no row,
 *   so the album picture is deleted (or refused while in use) like any other.
 * - #558: an error in GET or DELETE is logged with the id the handler was
 *   given, not `undefined`.
 */

import { DELETE, GET } from '@/app/api/v1/images/[id]/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { fileStorageManager } from '@/lib/file-storage/manager'
import { logger } from '@/lib/logger'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

jest.mock('@/lib/photos/photo-link-summary', () => ({
  getPhotoLinkSummaryBySha256: jest.fn(async () => ({
    linkers: [{ mountStoreType: 'character', isPhotoAlbum: true, mountPointId: 'mp-vault', linkId: 'link-album' }],
  })),
}))

jest.mock('@/lib/files/delete-stored-file', () => ({
  deleteStoredFile: jest.fn(),
}))

import { deleteStoredFile } from '@/lib/files/delete-stored-file'

const mockDeleteStoredFile = deleteStoredFile as jest.MockedFunction<typeof deleteStoredFile>
const mockRepos = createMockRepositoryContainer()

const ALBUM_LINK = {
  id: 'link-album',
  fileId: 'content-album',
  mountPointId: 'mp-vault',
  relativePath: 'photos/portrait.webp',
  fileName: 'portrait.webp',
  sha256: 'sha-album',
  originalMimeType: 'image/webp',
}

function install() {
  ;(mockRepos as any).files = {
    ...(mockRepos as any).files,
    findByIdOrMountLinkId: jest.fn(async () => null),
    findById: jest.fn(async () => null),
    delete: jest.fn(async () => true),
  }
  ;(mockRepos as any).docMountFileLinks = {
    ...(mockRepos as any).docMountFileLinks,
    findByIdWithContent: jest.fn(async (id: string) => (id === 'link-album' ? ALBUM_LINK : null)),
    findByIdsWithContent: jest.fn(async (ids: string[]) => (ids.includes('link-album') ? [ALBUM_LINK] : [])),
  }
  // An album picture kept before 4.18: no meta of its own.
  ;(mockRepos as any).docMountLinkMeta = {
    findByLinkIds: jest.fn(async () => new Map()),
  }
  ;(mockRepos as any).docMountLinkAliases = {
    findLinkIdByLegacyFileId: jest.fn(async () => null),
    findLegacyFileIdsByLinkId: jest.fn(async () => []),
  }
  ;(mockRepos as any).characters = {
    ...(mockRepos as any).characters,
    findAll: jest.fn(async () => [
      { id: 'char-1', name: 'Wilhelmina', characterDocumentMountPointId: 'mp-vault', avatarOverrides: [] },
    ]),
    update: jest.fn(async () => null),
  }
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
  setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, { id: 'user-1', email: 'a@example.com', name: 'Ada' })
  install()
})

it('DELETE of an album link with no files row deletes it by its link through deleteStoredFile (#597)', async () => {
  mockDeleteStoredFile.mockResolvedValue({
    status: 'deleted', linkId: 'link-album', mountPointId: 'mp-vault', relativePath: 'photos/portrait.webp', rowsDeleted: 0, dissociated: false,
  })
  const res = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/link-album', { method: 'DELETE' }), ctx('link-album'))

  expect(res.status).toBe(200)
  expect(mockDeleteStoredFile).toHaveBeenCalledWith('link-album', { dissociate: false }, mockRepos)
  // Nothing is deleted by a row: the door deletes the link.
  expect(fileStorageManager.deleteFile).not.toHaveBeenCalled()
  expect((mockRepos as any).files.delete).not.toHaveBeenCalled()
})

it('DELETE of a picture in use answers FILE_HAS_ASSOCIATIONS; dissociate=true is passed to the door', async () => {
  const associations = { characters: [{ id: 'char-1', name: 'Wilhelmina', usage: 'default' as const }], messages: [] }
  mockDeleteStoredFile.mockResolvedValueOnce({ status: 'in-use', linkId: 'link-album', associations })
  const refused = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/link-album', { method: 'DELETE' }), ctx('link-album'))
  expect(refused.status).toBe(400)
  expect((await refused.json()).details).toEqual({ code: 'FILE_HAS_ASSOCIATIONS', associations })

  mockDeleteStoredFile.mockResolvedValueOnce({
    status: 'deleted', linkId: 'link-album', mountPointId: 'mp-vault', relativePath: 'photos/portrait.webp', rowsDeleted: 0, dissociated: true,
  })
  const res = await DELETE(
    new NextRequest('http://localhost:3000/api/v1/images/link-album?dissociate=true', { method: 'DELETE' }),
    ctx('link-album'),
  )
  expect(res.status).toBe(200)
  expect(mockDeleteStoredFile).toHaveBeenLastCalledWith('link-album', { dissociate: true }, mockRepos)
})

it('GET of the same album link still answers its metadata (#260)', async () => {
  const res = await GET(new NextRequest('http://localhost:3000/api/v1/images/link-album'), ctx('link-album'))
  expect(res.status).toBe(200)
  const { data } = await res.json()
  expect(data).toMatchObject({ id: 'link-album', linkId: 'link-album' })
})

it.each([
  ['GET', 'Error fetching image'],
  ['DELETE', 'Error deleting image'],
] as const)('%s logs the image id when the lookup throws (#558)', async (verb, message) => {
  ;(mockRepos as any).docMountFileLinks.findByIdWithContent = jest.fn(async () => {
    throw new Error('mount index unavailable')
  })
  ;(mockRepos as any).files.findByIdOrMountLinkId = jest.fn(async () => {
    throw new Error('database unavailable')
  })
  const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => undefined)
  const handler = verb === 'GET' ? GET : DELETE
  const res = await handler(new NextRequest('http://localhost:3000/api/v1/images/link-boom', { method: verb }), ctx('link-boom'))

  expect(res.status).toBe(500)
  expect(errorSpy).toHaveBeenCalledWith(
    expect.stringContaining(message),
    expect.objectContaining({ imageId: 'link-boom' }),
    expect.any(Error),
  )
})
