/**
 * Refactor 4.17, Phase 5 — the chat's story background and a hand-set chat
 * avatar name a stored file by its link id and nothing else.
 *
 * A backdrop reference that is a retired `files.id` (or a row no store holds)
 * names nothing: the route answers "no background" and does not fail. A
 * `set-avatar` body whose `imageId` is not a link id is a 400 naming the field,
 * and nothing is bound; a link id is bound as it is.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})
jest.mock('@/lib/photos/photo-link-summary', () => ({
  getPhotoLinkSummaryBySha256: jest.fn(async () => null),
}))
jest.mock('@/lib/chat/chat-avatar', () => ({
  setChatAvatar: jest.fn(async () => undefined),
  clearChatAvatar: jest.fn(async () => undefined),
}))

import { handleGetStoryBackground } from '@/server/routes/v1/chats/[id]/actions/story-background'
import { handleSetAvatar } from '@/server/routes/v1/chats/[id]/actions/avatars'
import { setChatAvatar } from '@/lib/chat/chat-avatar'

const DISK_ROW = {
  id: 'disk-bg-1',
  category: 'IMAGE',
  storageKey: 'disk-bg-1/harbour.webp',
  originalFilename: 'harbour.webp',
  mimeType: 'image/webp',
  sha256: 'sha-harbour',
}

const LINK = {
  id: 'link-portrait',
  fileId: 'content-portrait',
  mountPointId: 'mp-vault',
  relativePath: 'photos/portrait.webp',
  fileName: 'portrait.webp',
  originalMimeType: 'image/webp',
  sha256: 'sha-portrait',
}

function ctx(chat: Record<string, unknown> | null = null) {
  return {
    user: { id: 'user-1' },
    repos: {
      chats: { findById: jest.fn(async () => chat) },
      characters: { findById: jest.fn(async (id: string) => ({ id, name: 'Ada' })) },
      files: {
        findById: jest.fn(async (id: string) => (id === DISK_ROW.id ? DISK_ROW : null)),
        findByIdOrMountLinkId: jest.fn(async (id: string) => (id === DISK_ROW.id ? DISK_ROW : null)),
      },
      docMountFileLinks: {
        findByIdWithContent: jest.fn(async (id: string) => (id === LINK.id ? LINK : null)),
        findByFileId: jest.fn(async () => []),
      },
      docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn(async () => null) },
    },
  } as never
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('chat story background', () => {
  it('a files.id backdrop names nothing: no background, no failure', async () => {
    const res = await handleGetStoryBackground('chat-1', ctx({ id: 'chat-1', storyBackgroundImageId: 'disk-bg-1' }))

    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({ backgroundUrl: null, fileId: null })
  })
})

describe('chat set-avatar', () => {
  it('refuses an imageId that is not a link id with a 400 naming the field, and binds nothing', async () => {
    const req = { json: async () => ({ characterId: 'char-1', imageId: 'disk-bg-1' }) } as never

    const res = await handleSetAvatar(req, 'chat-1', ctx())

    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toMatchObject({ error: "imageId must be a stored file's link id; disk-bg-1 is not one" })
    expect(setChatAvatar).not.toHaveBeenCalled()
  })

  it('binds a link id', async () => {
    const req = { json: async () => ({ characterId: 'char-1', imageId: 'link-portrait' }) } as never

    const res = await handleSetAvatar(req, 'chat-1', ctx())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(setChatAvatar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ imageId: 'link-portrait' }))
    expect(body.data.image).toMatchObject({ id: 'link-portrait', filepath: '/api/v1/mount-points/mp-vault/blobs/photos/portrait.webp' })
  })
})
