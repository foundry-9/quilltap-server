/**
 * `/api/v1/images/[id]`:
 *
 * - #597: DELETE given the link id of an album picture with no `files` row
 *   once answered 200 with the picture's metadata and deleted nothing. It now
 *   refuses with a 409 that names the album route, and removes nothing.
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

it('DELETE of an album link with no files row is refused with a 409 naming the album route (#597)', async () => {
  const res = await DELETE(new NextRequest('http://localhost:3000/api/v1/images/link-album', { method: 'DELETE' }), ctx('link-album'))

  expect(res.status).toBe(409)
  const body = await res.json()
  expect(body.code).toBe('ALBUM_PICTURE')
  expect(body.error).toContain('/api/v1/characters/[id]/photos/[linkId]')
  expect(body.details).toEqual({
    linkId: 'link-album',
    characterGalleryLinks: [{ characterId: 'char-1', characterName: 'Wilhelmina', linkId: 'link-album' }],
  })
  expect(fileStorageManager.deleteFile).not.toHaveBeenCalled()
  expect((mockRepos as any).files.delete).not.toHaveBeenCalled()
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
