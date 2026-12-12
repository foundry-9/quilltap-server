/**
 * `POST /api/v1/images` (no action: upload or URL import) tags the picture it
 * created on its link's meta as well as its `files` row (refactor 4.17
 * Phase 7). The id the image helpers answer with is the link id, so each tag
 * goes to `docMountLinkMeta.addTag(linkId, tagId)` beside `files.addTag`.
 *
 * The image helpers in `@/lib/images` are mocked; they have their own tests
 * (images-dedup.test.ts covers the meta they write with the bytes).
 */

import { POST } from '@/app/api/v1/images/route'
import { getServerSession } from '@/lib/auth/session'
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory'
import { importImageFromUrl, uploadImage } from '@/lib/images'
import { createMockRepositoryContainer, setupAuthMocks } from '@/__tests__/unit/lib/fixtures/mock-repositories'
import { NextRequest } from 'next/server'

jest.mock('@/lib/images', () => ({
  uploadImage: jest.fn(),
  importImageFromUrl: jest.fn(),
}))

const mockRepos = createMockRepositoryContainer()

const CHARACTER_ID = '3c1d6a52-8f0e-4b8a-9d4e-2a7b5c9e1f30'
const THEME_ID = '7d2e4f60-1a3b-4c5d-8e9f-0a1b2c3d4e5f'

const imageResult = {
  id: 'link-picture',
  filename: 'kettle.webp',
  filepath: '/api/v1/files/link-picture',
  mimeType: 'image/webp',
  size: 3,
  width: 8,
  height: 8,
}

const addTag = jest.fn()
const linkMetaAddTag = jest.fn()

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(getRepositories).mockReturnValue(mockRepos as never)
  jest.mocked(getRepositoriesSafe).mockResolvedValue(mockRepos as never)
  setupAuthMocks(jest.mocked(getServerSession) as never, mockRepos, {
    id: 'test-user-id',
    email: 'test@example.com',
    name: 'Test User',
  } as never)
  addTag.mockResolvedValue(undefined)
  linkMetaAddTag.mockResolvedValue(undefined)
  ;(mockRepos as any).files = { ...(mockRepos as any).files, addTag }
  ;(mockRepos as any).docMountLinkMeta = { addTag: linkMetaAddTag }
  jest.mocked(importImageFromUrl).mockResolvedValue(imageResult as never)
  jest.mocked(uploadImage).mockResolvedValue(imageResult as never)
})

describe('POST /api/v1/images — tags mirrored onto the link meta (refactor 4.17 Phase 7)', () => {
  it('a URL import tags the picture\'s link beside its row', async () => {
    const url = new URL('http://localhost:3000/api/v1/images')
    const request = {
      method: 'POST',
      json: jest.fn().mockResolvedValue({
        url: 'https://example.com/kettle.png',
        tags: [
          { tagType: 'CHARACTER', tagId: CHARACTER_ID },
          { tagType: 'THEME', tagId: THEME_ID },
        ],
      }),
      nextUrl: url,
      url: url.toString(),
      headers: new Headers({ 'Content-Type': 'application/json' }),
    } as unknown as NextRequest

    const response = await POST(request)

    expect(response.status).toBe(201)
    expect(addTag).toHaveBeenCalledWith('link-picture', CHARACTER_ID)
    expect(linkMetaAddTag).toHaveBeenCalledWith('link-picture', CHARACTER_ID)
    expect(linkMetaAddTag).toHaveBeenCalledWith('link-picture', THEME_ID)
    expect(linkMetaAddTag).toHaveBeenCalledTimes(2)
  })

  it('an upload tags the picture\'s link beside its row', async () => {
    const url = new URL('http://localhost:3000/api/v1/images')
    const file = new File([new Uint8Array([1, 2, 3])], 'kettle.png', { type: 'image/png' })
    const formData = {
      get: (key: string) => {
        if (key === 'file') return file
        if (key === 'tags') return JSON.stringify([{ tagType: 'CHARACTER', tagId: CHARACTER_ID }])
        return null
      },
    }
    const request = {
      method: 'POST',
      formData: jest.fn().mockResolvedValue(formData),
      nextUrl: url,
      url: url.toString(),
      headers: new Headers({ 'Content-Type': 'multipart/form-data; boundary=x' }),
    } as unknown as NextRequest

    const response = await POST(request)

    expect(response.status).toBe(201)
    expect(addTag).toHaveBeenCalledWith('link-picture', CHARACTER_ID)
    expect(linkMetaAddTag).toHaveBeenCalledWith('link-picture', CHARACTER_ID)
    expect(linkMetaAddTag).toHaveBeenCalledTimes(1)
  })
})
