/**
 * PUT /api/v1/settings/chat — `coreWhisper`, and the refusal of keys the route
 * does not write.
 *
 * The route used to destructure a fixed list of keys and ignore the rest, so
 * the Core whisper card's PUT came back 200 with the old value and the toggle
 * snapped back. The repository is a stub that echoes what it was asked to write.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  updateInstanceSettings: jest.fn(),
}))

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) => {
      // The real middleware answers a thrown ZodError with a 400 (#166).
      try {
        return await handler(req, { user: { id: 'user-1' }, repos: {} })
      } catch (error) {
        const { z } = jest.requireActual('zod')
        if (error instanceof z.ZodError) return jest.requireActual('@/lib/api/responses').validationError(error)
        throw error
      }
    },
}))

import { PUT } from '@/server/routes/v1/settings/chat/route'
import { updateInstanceSettings, defaultInstanceSettings } from '@/lib/instance-settings'

beforeEach(() => {
  jest.mocked(updateInstanceSettings).mockReset()
  jest.mocked(updateInstanceSettings).mockImplementation(async (patch) => ({ ...defaultInstanceSettings(), ...patch }) as never)
})

function req(body: unknown) {
  return { json: async () => body } as never
}

const FULL = {
  enabled: false,
  interval: 12,
  silenceThreshold: 3,
  packetTokenBudget: 4096,
  fireOnContextTransition: true,
}


describe('PUT /api/v1/settings/chat — coreWhisper', () => {
  it('writes and returns the master switch turned off', async () => {
    const res = await PUT(req({ coreWhisper: FULL }))
    expect(res.status).toBe(200)
    expect(jest.mocked(updateInstanceSettings).mock.calls[0][0]).toEqual({ coreWhisper: FULL })
    const body = await res.json()
    expect(body.coreWhisper.enabled).toBe(false)
  })

  it('fills defaults for a partial bag', async () => {
    const res = await PUT(req({ coreWhisper: { enabled: false } }))
    expect(res.status).toBe(200)
    expect(jest.mocked(updateInstanceSettings).mock.calls[0][0]).toEqual({ coreWhisper: FULL })
  })

  it('rejects an out-of-range interval and writes nothing', async () => {
    const res = await PUT(req({ coreWhisper: { ...FULL, interval: 1 } }))
    expect(res.status).toBeGreaterThanOrEqual(400)
    expect(updateInstanceSettings).not.toHaveBeenCalled()
  })
})

describe('PUT /api/v1/settings/chat — unknown keys', () => {
  it('refuses a key the route does not write, rather than dropping it', async () => {
    const res = await PUT(req({ notASetting: true, customTools: true }))
    expect(res.status).toBe(400)
    expect(updateInstanceSettings).not.toHaveBeenCalled()
    const body = await res.json()
    expect(JSON.stringify(body)).toContain('notASetting')
  })
})
