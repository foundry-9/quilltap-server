/**
 * PUT /api/v1/settings/chat — `customToolIntervention`, the roll-intervention toggle.
 *
 * The repository is a stub that echoes what it was asked to write.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

const mockUpdateForUser = jest.fn(async (_userId: string, data: Record<string, unknown>) => ({ userId: 'user-1', ...data }))

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) => {
      // The real middleware answers a thrown ZodError with a 400 (#166).
      try {
        return await handler(req, { user: { id: 'user-1' }, repos: { chatSettings: { updateForUser: mockUpdateForUser } } })
      } catch (error) {
        const { z } = jest.requireActual('zod')
        if (error instanceof z.ZodError) return jest.requireActual('@/lib/api/responses').validationError(error)
        throw error
      }
    },
}))

import { PUT } from '@/app/api/v1/settings/chat/route'
import { getRepositories } from '@/lib/repositories/factory'

// The route writes through updateInstanceSettings(), which reaches the row
// through getRepositories().
beforeEach(() => {
  jest.mocked(getRepositories).mockReturnValue({ chatSettings: { updateForUser: mockUpdateForUser } } as never)
})
import { ChatSettingsSchema } from '@/lib/schemas/settings.types'

function req(body: unknown) {
  return { json: async () => body } as never
}

beforeEach(() => mockUpdateForUser.mockClear())

describe('PUT /api/v1/settings/chat — customToolIntervention', () => {
  it.each([true, false])('writes and returns %s', async (value) => {
    const res = await PUT(req({ customToolIntervention: value }))
    expect(res.status).toBe(200)
    expect(mockUpdateForUser.mock.calls[0][1]).toMatchObject({ customToolIntervention: value })
    const body = await res.json()
    expect(body.customToolIntervention).toBe(value)
  })

  it('rejects a non-boolean and writes nothing', async () => {
    const res = await PUT(req({ customToolIntervention: 'yes' }))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(mockUpdateForUser).not.toHaveBeenCalled()
  })

  it('defaults to on', () => {
    expect(ChatSettingsSchema.shape.customToolIntervention.parse(undefined)).toBe(true)
  })
})
