/**
 * `POST /api/v1/images/[id]?action=add-tag` and `?action=remove-tag` edit the
 * picture's link meta (refactor 4.17 Phase 8 part 2). The id is the link id;
 * a retired row id names nothing here (refactor 4.17 Phase 11).
 *
 * Runs the real route through the real middleware, with the repository
 * container stood in as id-alias-row.test.ts does.
 */

import { POST } from '@/server/routes/v1/images/[id]/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn());
const mockRepos = createMockRepositoryContainer()

const LINK_ID = '77777777-7777-4777-8777-777777777777'
const CHAT_ID = '33333333-3333-4333-8333-333333333333'
const THEME_ID = '7d2e4f60-1a3b-4c5d-8e9f-0a1b2c3d4e5f'

const T = '2026-01-01T00:00:00.000Z'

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
  createdAt: T,
  updatedAt: T,
}
const META = { linkId: LINK_ID, category: 'IMAGE', source: 'UPLOADED', tags: [THEME_ID], createdAt: T, updatedAt: T }

function install() {
  ;(mockRepos as any).chats = {
    ...(mockRepos as any).chats,
    findById: jest.fn(async (id: string) => (id === CHAT_ID ? { id } : null)),
  }
  ;(mockRepos as any).docMountFileLinks = {
    ...(mockRepos as any).docMountFileLinks,
    findByFileId: jest.fn(async () => [LINK]),
    findByIdWithContent: jest.fn(async (id: string) => (id === LINK_ID ? LINK : null)),
    findByIdsWithContent: jest.fn(async (ids: string[]) => (ids.includes(LINK_ID) ? [LINK] : [])),
  }
  ;(mockRepos as any).docMountLinkAliases = {
    // `row-lamp` was re-addressed to the link; a tag action never reads an alias.
    findLinkIdByLegacyFileId: jest.fn(async (id: string) => (id === 'row-lamp' ? LINK_ID : null)),
  }
  ;(mockRepos as any).docMountLinkMeta = {
    addTag: linkMetaAddTag,
    removeTag: linkMetaRemoveTag,
    findByLinkIds: jest.fn(async (ids: readonly string[]) => new Map(ids.includes(LINK_ID) ? [[LINK_ID, META]] : [])),
  }
}

function post(action: string, body: unknown) {
  return new Request(`http://localhost:3000/api/v1/images/${LINK_ID}?action=${action}`, {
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
  it('add-tag tags the picture\'s link', async () => {
    const res = await POST(post('add-tag', { tagType: 'CHAT', tagId: CHAT_ID }), ctx)

    expect(res.status).toBe(201)
    expect((await res.json()).data.imageId).toBe(LINK_ID)
    expect(linkMetaAddTag).toHaveBeenCalledTimes(1)
    expect(linkMetaAddTag).toHaveBeenCalledWith(LINK_ID, CHAT_ID)
  })

  it('add-tag of a tag the picture already has writes nothing', async () => {
    const res = await POST(post('add-tag', { tagType: 'THEME', tagId: THEME_ID }), ctx)

    expect(res.status).toBe(200)
    expect(linkMetaAddTag).not.toHaveBeenCalled()
  })

  it('remove-tag removes the tag from the picture\'s link', async () => {
    const res = await POST(post('remove-tag', { tagId: THEME_ID }), ctx)

    expect(res.status).toBe(200)
    expect(linkMetaRemoveTag).toHaveBeenCalledTimes(1)
    expect(linkMetaRemoveTag).toHaveBeenCalledWith(LINK_ID, THEME_ID)
  })

  it('a retired row id names nothing: 404, nothing tagged (Phase 11)', async () => {
    const res = await POST(
      new Request('http://localhost:3000/api/v1/images/row-lamp?action=add-tag', {
        method: 'POST',
        body: JSON.stringify({ tagType: 'CHAT', tagId: CHAT_ID }),
        headers: { 'Content-Type': 'application/json' },
      }),
      { params: Promise.resolve({ id: 'row-lamp' }) } as never,
    )

    expect(res.status).toBe(404)
    expect(linkMetaAddTag).not.toHaveBeenCalled()
  })

  it('a stored file with no meta is not a picture to tag (404)', async () => {
    ;(mockRepos as any).docMountLinkMeta.findByLinkIds = jest.fn(async () => new Map())
    const res = await POST(post('add-tag', { tagType: 'CHAT', tagId: CHAT_ID }), ctx)

    expect(res.status).toBe(404)
    expect(linkMetaAddTag).not.toHaveBeenCalled()
  })
})
