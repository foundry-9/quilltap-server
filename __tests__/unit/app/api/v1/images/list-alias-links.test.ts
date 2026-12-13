/**
 * GET /api/v1/images (agent-only) lists the stored pictures (refactor 4.17
 * Phase 8 part 2): every live link whose meta says IMAGE, by link id, with
 * its meta's provenance and tags, and the usage counts of references to that
 * link. Rows written before then gave their links meta (the backfill, through
 * a row's recorded link or its alias), so an older picture is listed by the
 * link its references were rewritten to; a row with no live link (its bytes
 * gone) is not listed. No `files` row is read.
 */

import { GET } from '@/app/api/v1/images/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { listExportableLibraryFiles } from '@/lib/export/library-files'
import { storedFileCaptions } from '@/lib/files/stored-file-caption'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

jest.mock('@/lib/photos/uncensored-images', () => ({ findUncensoredImages: jest.fn(async () => new Map([['sha-link-tool', 'uncensored']])) }))
jest.mock('@/lib/export/library-files', () => ({ listExportableLibraryFiles: jest.fn() }))
jest.mock('@/lib/files/stored-file-caption', () => ({ storedFileCaptions: jest.fn() }))

const mockRepos = createMockRepositoryContainer()
const CHARACTER_ID = 'char-1'

function entry(id: string, createdAt: string, meta: Record<string, unknown>) {
  return {
    link: {
      id,
      mountPointId: 'mp-1',
      relativePath: `images/${id}.webp`,
      fileName: `${id}.webp`,
      originalFileName: `${id}.png`,
      sha256: `sha-${id}`,
      fileSizeBytes: 5,
      description: '',
      createdAt,
      updatedAt: createdAt,
    },
    meta: { linkId: id, category: 'IMAGE', source: 'UPLOADED', width: 8, height: 9, tags: [], generationPrompt: null, generationModel: null, ...meta },
  }
}

describe('GET /api/v1/images', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
    jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
    setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, { id: 'user-1', email: 'a@example.com', name: 'Ada' })

    jest.mocked(listExportableLibraryFiles).mockResolvedValue([
      entry('link-old', '2026-01-01T00:00:00.000Z', { tags: [CHARACTER_ID] }),
      entry('link-tool', '2026-03-01T00:00:00.000Z', { source: 'GENERATED', generationPrompt: 'a lighthouse', generationModel: 'paint-1' }),
      entry('link-url', '2026-02-01T00:00:00.000Z', { source: 'IMPORTED' }),
      entry('link-doc', '2026-04-01T00:00:00.000Z', { category: 'DOCUMENT' }),
    ] as never)
    jest.mocked(storedFileCaptions).mockResolvedValue(new Map([['link-url', 'Imported from https://example.com/kettle.png']]) as never)
    ;(mockRepos as any).files = { ...(mockRepos as any).files, findByCategory: jest.fn(), findAll: jest.fn() }
    ;(mockRepos as any).characters = {
      ...(mockRepos as any).characters,
      findAll: jest.fn(async () => [
        { id: CHARACTER_ID, defaultImageId: 'link-old', avatarOverrides: [{ chatId: 'chat-1', imageId: 'link-old' }] },
        { id: 'char-2', defaultImageId: 'link-tool', avatarOverrides: [] },
      ]),
    }
  })

  it('answers each picture by its link, newest first, from its meta, with the references to that link counted', async () => {
    const res = await GET(new NextRequest('http://localhost:3000/api/v1/images'))
    expect(res.status).toBe(200)
    const { data } = await res.json()

    expect(data.map((d: any) => d.id)).toEqual(['link-tool', 'link-url', 'link-old'])
    const byId = Object.fromEntries(data.map((d: any) => [d.id, d]))
    expect(byId['link-old']).toMatchObject({
      fileId: 'link-old',
      filename: 'link-old.png',
      filepath: '/api/v1/files/link-old',
      mimeType: 'image/webp',
      size: 5,
      width: 8,
      height: 9,
      source: 'upload',
      tags: [{ tagId: CHARACTER_ID, tagType: 'CHARACTER' }],
      _count: { charactersUsingAsDefault: 1, chatAvatarOverrides: 1 },
    })
    expect(byId['link-tool']).toMatchObject({
      source: 'generated',
      generationPrompt: 'a lighthouse',
      generationModel: 'paint-1',
      generationModeration: 'uncensored',
      _count: { charactersUsingAsDefault: 1, chatAvatarOverrides: 0 },
    })
    // An imported picture's `url` is its caption, as the row's description was.
    expect(byId['link-url']).toMatchObject({ source: 'import', url: 'Imported from https://example.com/kettle.png' })
    expect((mockRepos as any).files.findByCategory).not.toHaveBeenCalled()
    expect((mockRepos as any).files.findAll).not.toHaveBeenCalled()
  })

  it('filters by a tag in the meta', async () => {
    const res = await GET(new NextRequest(`http://localhost:3000/api/v1/images?tagId=${CHARACTER_ID}`))
    const { data } = await res.json()
    expect(data.map((d: any) => d.id)).toEqual(['link-old'])
  })
})
