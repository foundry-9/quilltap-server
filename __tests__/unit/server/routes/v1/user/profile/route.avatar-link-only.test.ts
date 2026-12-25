/**
 * Refactor 4.17, Phase 5 — the profile avatar is a stored file named by its
 * link id and nothing else. A link id records the link's stable URL; any other
 * id (a retired `files.id`, an archive bundle, a stranger) is a 400 whose
 * message names the field, and nothing is written. Whether it is a picture is
 * its link meta's category, else its stored type (refactor 4.17 Phase 11: no
 * `files` row is read).
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const mockUpdate = jest.fn()
const links: Record<string, Record<string, unknown>> = {
  'link-avatar': { id: 'link-avatar', mountPointId: 'mp-1', relativePath: 'me.webp', fileName: 'me.webp', originalMimeType: 'image/webp' },
  'link-notes': { id: 'link-notes', mountPointId: 'mp-1', relativePath: 'notes.md', fileName: 'notes.md', originalMimeType: 'text/markdown' },
  // A picture by its bytes that Quilltap filed as a document.
  'link-doc-png': { id: 'link-doc-png', mountPointId: 'mp-1', relativePath: 'scan.png', fileName: 'scan.png', originalMimeType: 'image/png' },
}
const metas: Record<string, Record<string, unknown>> = {
  'link-avatar': { linkId: 'link-avatar', category: 'IMAGE', source: 'UPLOADED', tags: [] },
  'link-doc-png': { linkId: 'link-doc-png', category: 'DOCUMENT', source: 'UPLOADED', tags: [] },
}

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) =>
      handler(req, {
        user: { id: 'user-1' },
        repos: {
          users: { update: mockUpdate },
          docMountFileLinks: { findByIdWithContent: async (id: string) => links[id] ?? null },
          docMountLinkMeta: {
            findByLinkIds: async (ids: string[]) => new Map(ids.filter((id) => metas[id]).map((id) => [id, metas[id]])),
          },
        },
      }),
}))
jest.mock('@/lib/api/middleware/actions', () => ({
  dispatchAction: (_req: unknown, _spec: unknown, handlers: Record<string, () => unknown>) => handlers['set-avatar'](),
}))
jest.mock('@/lib/themes/theme-registry', () => ({ themeRegistry: {} }))

import { PATCH } from '@/server/routes/v1/user/profile/route'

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

  it('refuses a retired files.id and an unknown id with a 400 naming imageId', async () => {
    for (const imageId of ['upload-row', 'nope']) {
      const res = await PATCH(req({ imageId }))
      expect(res.status).toBe(400)
      await expect(res.json()).resolves.toMatchObject({ error: `imageId must be a stored file's link id; ${imageId} is not one` })
    }
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('refuses a link that is not a picture, by its type or by its meta\'s category', async () => {
    for (const imageId of ['link-notes', 'link-doc-png']) {
      const res = await PATCH(req({ imageId }))
      expect(res.status).toBe(400)
    }
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('clears the avatar with null', async () => {
    const res = await PATCH(req({ imageId: null }))
    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith('user-1', { image: null })
  })
})
