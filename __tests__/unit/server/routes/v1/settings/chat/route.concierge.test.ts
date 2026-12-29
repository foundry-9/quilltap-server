/**
 * PUT /api/v1/settings/chat — the Concierge's settings object (phase 4).
 *
 * The real `ConciergeSettingsSchema` runs; the settings table is real.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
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
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../../../helpers/instance-settings-table'

let table: InstanceSettingsTable

beforeEach(() => {
  table = openInstanceSettingsTable()
})
afterEach(() => table.close())

/** The keys the table holds. */
const writtenKeys = () => table.db.prepare('SELECT "key" FROM "instance_settings" ORDER BY "key"').all().map((row: { key: string }) => row.key)

function req(body: unknown) {
  return { json: async () => body } as never
}


describe('PUT /api/v1/settings/chat — conciergeSettings', () => {
  it('round-trips a conciergeSettings object, filling defaults', async () => {
    const res = await PUT(req({ conciergeSettings: { enabled: false, display: { mode: 'BLUR' } } }))
    expect(res.status).toBe(200)
    expect(table.stored('conciergeSettings')).toMatchObject({
      enabled: false,
      autoSwitchAfterRefusals: 2,
      newChatsStartAs: 'moderated',
      display: { mode: 'BLUR', showWarningBadges: true },
      preScreen: { enabled: false, summaryClassification: false },
    })
    const body = await res.json()
    expect(body.conciergeSettings.enabled).toBe(false)
  })

  it('rejects a malformed conciergeSettings with 400', async () => {
    const res = await PUT(req({ conciergeSettings: { autoSwitchAfterRefusals: 99 } }))
    expect(res.status).toBe(400)
    expect(writtenKeys()).toEqual([])
  })

  it.each([
    [{ dangerousContentSettings: { mode: 'AUTO_ROUTE' } }, 'dangerousContentSettings'],
    [{ uncensoredImageDescriptionProfileId: null }, 'uncensoredImageDescriptionProfileId'],
    [{ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST', imagePromptProfileId: null } }, 'cheapLLMSettings.imagePromptProfileId'],
  ])('rejects the retired key %# with 400 and writes nothing', async (body, key) => {
    const res = await PUT(req(body))
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(JSON.stringify(json)).toContain(key)
    expect(writtenKeys()).toEqual([])
  })

  it('still accepts cheapLLMSettings without the crafter', async () => {
    const res = await PUT(req({ cheapLLMSettings: { strategy: 'PROVIDER_CHEAPEST' } }))
    expect(res.status).toBe(200)
  })
})
