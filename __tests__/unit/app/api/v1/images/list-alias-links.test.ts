/**
 * GET /api/v1/images lists each picture by its link (refactor 4.17 Phase 5).
 *
 * Most rows written before 4.17 record no `mountLinkId`; their link is known
 * only through the alias Phase 4 wrote, and every reference to the picture
 * was rewritten to that link. The list must answer that link as `id` (the
 * avatar picker and the wizard send it back, and a row id is refused), and
 * the usage counts must see references to it. A recorded link that is gone
 * is not trusted; a row with no live link at all keeps its row id.
 */

import { GET } from '@/app/api/v1/images/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

jest.mock('@/lib/photos/uncensored-images', () => ({ findUncensoredImages: jest.fn(async () => new Map()) }))

const mockRepos = createMockRepositoryContainer()

function row(id: string, mountLinkId: string | null, createdAt: string) {
  return {
    id,
    mountLinkId,
    originalFilename: `${id}.webp`,
    mimeType: 'image/webp',
    size: 1,
    category: 'IMAGE',
    source: 'GENERATED',
    sha256: `sha-${id}`,
    storageKey: `mount-blob:mp-1:blob-${id}`,
    tags: [],
    linkedTo: [],
    createdAt,
    updatedAt: createdAt,
  }
}

describe('GET /api/v1/images', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
    jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
    setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, { id: 'user-1', email: 'a@example.com', name: 'Ada' })

    ;(mockRepos as any).files = {
      ...(mockRepos as any).files,
      findByCategory: jest.fn(async () => [
        row('row-aliased', null, '2026-03-01T00:00:00.000Z'),
        row('row-recorded', 'link-recorded', '2026-02-01T00:00:00.000Z'),
        // Its recorded link is gone; Phase 4 aliased it to the link that holds its bytes.
        row('row-stale', 'link-dead', '2026-01-15T00:00:00.000Z'),
        row('row-gone', null, '2026-01-01T00:00:00.000Z'),
      ]),
    }
    ;(mockRepos as any).docMountFileLinks = {
      ...(mockRepos as any).docMountFileLinks,
      findByIdsWithContent: jest.fn(async (ids: string[]) => ids.filter((id) => id !== 'link-dead').map((id) => ({ id }))),
    }
    ;(mockRepos as any).docMountLinkAliases = {
      findLinkIdsByLegacyFileIds: jest.fn(async (ids: string[]) => {
        const aliases: Record<string, string> = { 'row-aliased': 'link-aliased', 'row-stale': 'link-stale-alias' }
        return new Map(ids.filter((id) => aliases[id]).map((id) => [id, aliases[id]] as [string, string]))
      }),
    }
    ;(mockRepos as any).characters = {
      ...(mockRepos as any).characters,
      findAll: jest.fn(async () => [
        { id: 'char-1', defaultImageId: 'link-aliased', avatarOverrides: [{ chatId: 'chat-1', imageId: 'link-aliased' }] },
        { id: 'char-2', defaultImageId: 'link-stale-alias', avatarOverrides: [] },
      ]),
    }
  })

  it("answers each picture by its link, and counts the references to that link", async () => {
    const res = await GET(new NextRequest('http://localhost:3000/api/v1/images'))
    expect(res.status).toBe(200)
    const { data } = await res.json()
    const byRow = Object.fromEntries(data.map((d: any) => [d.fileId, d]))

    expect(byRow['row-aliased'].id).toBe('link-aliased')
    expect(byRow['row-aliased'].filepath).toBe('/api/v1/files/link-aliased')
    expect(byRow['row-aliased']._count).toEqual({ charactersUsingAsDefault: 1, chatAvatarOverrides: 1 })

    expect(byRow['row-recorded'].id).toBe('link-recorded')
    // A recorded link that is gone gives way to the alias.
    expect(byRow['row-stale'].id).toBe('link-stale-alias')
    expect(byRow['row-stale']._count.charactersUsingAsDefault).toBe(1)
    // No live link at all: the row id, as before.
    expect(byRow['row-gone'].id).toBe('row-gone')
  })
})
