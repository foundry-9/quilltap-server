/**
 * Refactor 4.17, Phase 5 — the profile avatar is a stored file named by its
 * link id and nothing else. A link id records the link's stable URL; any other
 * id (a retired `files.id`, a disk-keyed row, an archive bundle, a stranger)
 * is a 400 whose message names the field, and nothing is written.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const mockUpdate = jest.fn()
const rows: Record<string, Record<string, unknown>> = {
  'disk-avatar': { id: 'disk-avatar', category: 'IMAGE', storageKey: 'disk-avatar/me.png', mimeType: 'image/png' },
  'upload-row': { id: 'upload-row', category: 'IMAGE', storageKey: 'mount-blob:mp-1:blob-1', mountLinkId: 'link-avatar', mimeType: 'image/webp' },
}
const links: Record<string, Record<string, unknown>> = {
  'link-avatar': { id: 'link-avatar', mountPointId: 'mp-1', relativePath: 'me.webp', originalMimeType: 'image/webp' },
  'link-notes': { id: 'link-notes', mountPointId: 'mp-1', relativePath: 'notes.md', originalMimeType: 'text/markdown' },
}

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) =>
      handler(req, {
        user: { id: 'user-1' },
        repos: {
          users: { update: mockUpdate },
          files: {
            findById: async (id: string) => rows[id] ?? null,
            findByIdOrMountLinkId: async (id: string) =>
              rows[id] ?? Object.values(rows).find((r) => r.mountLinkId === id) ?? null,
          },
          docMountFileLinks: { findByIdWithContent: async (id: string) => links[id] ?? null },
          docMountLinkAliases: { findLegacyFileIdsByLinkId: async () => [] },
        },
      }),
}))
jest.mock('@/lib/api/middleware/actions', () => ({
  dispatchAction: (_req: unknown, _spec: unknown, handlers: Record<string, () => unknown>) => handlers['set-avatar'](),
}))
jest.mock('@/lib/themes/theme-registry', () => ({ themeRegistry: {} }))

import { PATCH } from '@/app/api/v1/user/profile/route'

const req = (body: unknown) => ({ json: async () => body }) as never

beforeEach(() => {
  jest.clearAllMocks()
  mockUpdate.mockImplementation(async (id: string, data: Record<string, unknown>) => ({
    id,
    username: 'me',
    name: 'Me',
    email: null,
    image: null,
    createdAt: 'c',
    updatedAt: 'u',
    ...data,
  }))
})

describe('PATCH /api/v1/user/profile?action=set-avatar', () => {
  it('records a link id as the link\'s stable URL', async () => {
    const res = await PATCH(req({ imageId: 'link-avatar' }))

    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith('user-1', { image: '/api/v1/files/link-avatar' })
  })

  it('refuses a files.id, a disk-keyed row and an unknown id with a 400 naming imageId', async () => {
    for (const imageId of ['upload-row', 'disk-avatar', 'nope']) {
      const res = await PATCH(req({ imageId }))
      expect(res.status).toBe(400)
      await expect(res.json()).resolves.toMatchObject({ error: `imageId must be a stored file's link id; ${imageId} is not one` })
    }
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('refuses a link that is not a picture', async () => {
    const res = await PATCH(req({ imageId: 'link-notes' }))
    expect(res.status).toBe(400)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('clears the avatar with null', async () => {
    const res = await PATCH(req({ imageId: null }))
    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith('user-1', { image: null })
  })
})
