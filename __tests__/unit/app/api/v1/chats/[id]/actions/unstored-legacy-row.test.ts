/**
 * Refactor 4.17, Phase 3 — the chat's story background and a hand-set chat
 * avatar keep working for a legacy `files` row no document store holds (bytes
 * under a `files/` key). The stored-file resolver answers nothing for such a
 * row, so each route falls back to the row, as before 4.17, until Phase 4's
 * boot step files it into a store.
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

import { handleGetStoryBackground } from '@/app/api/v1/chats/[id]/actions/story-background'
import { handleSetAvatar } from '@/app/api/v1/chats/[id]/actions/avatars'
import { setChatAvatar } from '@/lib/chat/chat-avatar'

const DISK_ROW = {
  id: 'disk-bg-1',
  category: 'IMAGE',
  storageKey: 'disk-bg-1/harbor.webp',
  originalFilename: 'harbor.webp',
  mimeType: 'image/webp',
  sha256: 'sha-harbor',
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
      // No store holds the row's bytes.
      docMountFileLinks: { findByIdWithContent: jest.fn(async () => null), findByFileId: jest.fn(async () => []) },
      docMountBlobs: { findById: jest.fn(async () => null) },
    },
  } as never
}

beforeEach(() => {
  jest.clearAllMocks()
})

describe('chat story background — a disk-keyed legacy row', () => {
  it('is served from the row', async () => {
    const res = await handleGetStoryBackground('chat-1', ctx({ id: 'chat-1', storyBackgroundImageId: 'disk-bg-1' }))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      backgroundUrl: '/api/v1/files/disk-bg-1',
      fileId: 'disk-bg-1',
      filename: 'harbor.webp',
      sha256: 'sha-harbor',
    })
  })
})

describe('chat set-avatar — a disk-keyed legacy row', () => {
  it('binds the row id (no link holds it yet) and answers its byte route', async () => {
    const req = { json: async () => ({ characterId: 'char-1', imageId: 'disk-bg-1' }) } as never

    const res = await handleSetAvatar(req, 'chat-1', ctx())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(setChatAvatar).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ imageId: 'disk-bg-1' }))
    expect(body.data.image).toMatchObject({ id: 'disk-bg-1', filepath: '/api/v1/files/disk-bg-1' })
  })
})
