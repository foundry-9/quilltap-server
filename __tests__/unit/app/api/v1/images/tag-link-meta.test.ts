/**
 * `POST /api/v1/images/[id]?action=add-tag` and `?action=remove-tag` edit the
 * picture's link meta, and never a `files` row (refactor 4.17 Phase 8 part
 * 2). The id is the link id; an older client's row id reaches its row's link.
 *
 * Runs the real route through the real middleware, with the repository
 * container stood in as id-alias-row.test.ts does.
 */

import { POST } from '@/app/api/v1/images/[id]/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

const mockRepos = createMockRepositoryContainer()

const LINK_ID = '77777777-7777-4777-8777-777777777777'
const BLOB_ID = '88888888-8888-4888-8888-888888888888'
const CHAT_ID = '33333333-3333-4333-8333-333333333333'
const THEME_ID = '7d2e4f60-1a3b-4c5d-8e9f-0a1b2c3d4e5f'

const ROW = {
  id: 'row-lamp',
  mountLinkId: LINK_ID,
  originalFilename: 'lamp.webp',
  mimeType: 'image/webp',
  size: 3,
  category: 'IMAGE',
  source: 'UPLOADED',
  sha256: 'sha-lamp',
  storageKey: `mount-blob:mp-1:${BLOB_ID}`,
  tags: [THEME_ID],
  linkedTo: [],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
}

const linkMetaAddTag = jest.fn(async () => true)
const linkMetaRemoveTag = jest.fn(async () => true)

const LINK = {
  id: LINK_ID,
  fileId: 'content-lamp',
  mountPointId: 'mp-1',
  relativePath: 'images/lamp.webp',
  fileName: 'lamp.webp',
  sha256: 'sha-lamp',
  fileSizeBytes: 3,
  createdAt: ROW.createdAt,
  updatedAt: ROW.updatedAt,
}
const META = { linkId: LINK_ID, category: 'IMAGE', source: 'UPLOADED', tags: [THEME_ID], createdAt: ROW.createdAt, updatedAt: ROW.updatedAt }

function install() {
  ;(mockRepos as any).files = {
    ...(mockRepos as any).files,
    findByIdOrMountLinkId: jest.fn(async (id: string) => (id === ROW.id || id === LINK_ID ? ROW : null)),
    addTag: jest.fn(async () => ROW),
    removeTag: jest.fn(async () => ROW),
  }
  ;(mockRepos as any).chats = {
    ...(mockRepos as any).chats,
    findById: jest.fn(async (id: string) => (id === CHAT_ID ? { id } : null)),
  }
  ;(mockRepos as any).docMountBlobs = {
    findById: jest.fn(async (id: string) => (id === BLOB_ID ? { id, fileId: 'content-lamp' } : null)),
  }
  ;(mockRepos as any).docMountFileLinks = {
    ...(mockRepos as any).docMountFileLinks,
    findByFileId: jest.fn(async () => [LINK]),
    findByIdWithContent: jest.fn(async (id: string) => (id === LINK_ID ? LINK : null)),
    findByIdsWithContent: jest.fn(async (ids: string[]) => (ids.includes(LINK_ID) ? [LINK] : [])),
  }
  ;(mockRepos as any).docMountLinkAliases = {
    findLinkIdByLegacyFileId: jest.fn(async () => null),
    findLegacyFileIdsByLinkId: jest.fn(async () => []),
  }
  ;(mockRepos as any).docMountLinkMeta = {
    addTag: linkMetaAddTag,
    removeTag: linkMetaRemoveTag,
    findByLinkIds: jest.fn(async (ids: readonly string[]) => new Map(ids.includes(LINK_ID) ? [[LINK_ID, META]] : [])),
  }
}

function post(action: string, body: unknown) {
  return new NextRequest(`http://localhost:3000/api/v1/images/${LINK_ID}?action=${action}`, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })
}

const ctx = { params: Promise.resolve({ id: LINK_ID }) } as never

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
  setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, { id: 'user-1', email: 'a@example.com', name: 'Ada' })
  install()
})

describe('POST /api/v1/images/[id] tag actions — link meta only (refactor 4.17 Phase 8 part 2)', () => {
  it('add-tag tags the picture\'s link, and no row', async () => {
    const res = await POST(post('add-tag', { tagType: 'CHAT', tagId: CHAT_ID }), ctx)

    expect(res.status).toBe(201)
    expect((await res.json()).data.imageId).toBe(LINK_ID)
    expect((mockRepos as any).files.addTag).not.toHaveBeenCalled()
    expect(linkMetaAddTag).toHaveBeenCalledTimes(1)
    expect(linkMetaAddTag).toHaveBeenCalledWith(LINK_ID, CHAT_ID)
  })

  it('add-tag of a tag the picture already has touches neither record', async () => {
    const res = await POST(post('add-tag', { tagType: 'THEME', tagId: THEME_ID }), ctx)

    expect(res.status).toBe(200)
    expect((mockRepos as any).files.addTag).not.toHaveBeenCalled()
    expect(linkMetaAddTag).not.toHaveBeenCalled()
  })

  it('remove-tag removes the tag from the picture\'s link, and no row', async () => {
    const res = await POST(post('remove-tag', { tagId: THEME_ID }), ctx)

    expect(res.status).toBe(200)
    expect((mockRepos as any).files.removeTag).not.toHaveBeenCalled()
    expect(linkMetaRemoveTag).toHaveBeenCalledTimes(1)
    expect(linkMetaRemoveTag).toHaveBeenCalledWith(LINK_ID, THEME_ID)
  })

  it('an older client\'s row id reaches the row\'s link', async () => {
    const res = await POST(
      new NextRequest('http://localhost:3000/api/v1/images/row-lamp?action=add-tag', {
        method: 'POST',
        body: JSON.stringify({ tagType: 'CHAT', tagId: CHAT_ID }),
        headers: { 'Content-Type': 'application/json' },
      }),
      { params: Promise.resolve({ id: 'row-lamp' }) } as never,
    )

    expect(res.status).toBe(201)
    expect(linkMetaAddTag).toHaveBeenCalledWith(LINK_ID, CHAT_ID)
  })

  it('a stored file with no meta is not a picture to tag (404)', async () => {
    ;(mockRepos as any).docMountLinkMeta.findByLinkIds = jest.fn(async () => new Map())
    const res = await POST(post('add-tag', { tagType: 'CHAT', tagId: CHAT_ID }), ctx)

    expect(res.status).toBe(404)
    expect(linkMetaAddTag).not.toHaveBeenCalled()
  })
})
