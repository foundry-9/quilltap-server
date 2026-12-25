/**
 * Regression for #371: the Profile page sends `null` for an emptied name or
 * email, and PUT /api/v1/user/profile rejected it (the schema took neither null
 * nor ""). Null now clears the field, and a null email skips the "already in
 * use" lookup.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const mockFindByEmail = jest.fn()
const mockUpdate = jest.fn()

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) =>
      handler(req, {
        user: { id: 'user-1' },
        repos: { users: { findByEmail: mockFindByEmail, update: mockUpdate } },
      }),
}))
jest.mock('@/lib/api/middleware/actions', () => ({
  dispatchAction: (_req: unknown, _spec: unknown, _handlers: unknown, fallback: () => unknown) => fallback(),
}))
jest.mock('@/lib/api/middleware/file-path', () => ({ getFilePath: jest.fn() }))
jest.mock('@/lib/themes/theme-registry', () => ({ themeRegistry: {} }))

import { PUT } from '@/server/routes/v1/user/profile/route'

const req = (body: unknown) => ({ json: async () => body }) as never

beforeEach(() => {
  jest.clearAllMocks()
  mockUpdate.mockImplementation(async (id: string, data: Record<string, unknown>) => ({
    id,
    username: 'me',
    name: 'Old Name',
    email: 'old@example.com',
    image: null,
    createdAt: 'c',
    updatedAt: 'u',
    ...data,
  }))
})

describe('PUT /api/v1/user/profile clearing fields (#371)', () => {
  it('accepts null name and email and clears both', async () => {
    const res = await PUT(req({ name: null, email: null }))
    expect(res.status).toBe(200)
    expect(mockUpdate).toHaveBeenCalledWith('user-1', { name: null, email: null })
    const body = await res.json()
    expect(body.profile).toMatchObject({ name: null, email: null })
  })

  it('does not look up a null email', async () => {
    await PUT(req({ email: null }))
    expect(mockFindByEmail).not.toHaveBeenCalled()
  })

  it('still rejects an email that belongs to another user', async () => {
    mockFindByEmail.mockResolvedValue({ id: 'someone-else' })
    const res = await PUT(req({ email: 'taken@example.com' }))
    expect(res.status).toBe(400)
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('still rejects an empty-string name', async () => {
    await expect(PUT(req({ name: '' }))).rejects.toThrow()
  })
})
