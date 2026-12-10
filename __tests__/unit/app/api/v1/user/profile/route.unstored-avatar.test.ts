/**
 * Refactor 4.17, Phase 3 — the profile avatar can still be set to a legacy
 * `files` row no document store holds (bytes under a `files/` key): the
 * resolver answers nothing for it, so the route records the row's own byte
 * route, as before 4.17, until Phase 4's boot step files it into a store.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const mockUpdate = jest.fn()
const rows: Record<string, Record<string, unknown>> = {
  'disk-avatar': { id: 'disk-avatar', category: 'IMAGE', storageKey: 'disk-avatar/me.png', mimeType: 'image/png' },
  'disk-archive': { id: 'disk-archive', category: 'ARCHIVE', storageKey: 'archives/a.qtap', mimeType: 'application/octet-stream' },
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
            findByIdOrMountLinkId: async (id: string) => rows[id] ?? null,
          },
          docMountFileLinks: { findByIdWithContent: async () => null, findByFileId: async () => [] },
          docMountBlobs: { findById: async () => null },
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

describe('PATCH /api/v1/user/profile?action=set-avatar — a disk-keyed legacy row', () => {
  it('records the row\'s byte route', async () => {
    const res = await PATCH(req({ imageId: 'disk-avatar' }))

    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith('user-1', { image: '/api/v1/files/disk-avatar' })
  })

  it('still refuses an id that names nothing, and an archive bundle', async () => {
    expect((await PATCH(req({ imageId: 'nope' }))).status).toBe(404)
    expect((await PATCH(req({ imageId: 'disk-archive' }))).status).toBe(404)
    expect(mockUpdate).not.toHaveBeenCalled()
  })
})
