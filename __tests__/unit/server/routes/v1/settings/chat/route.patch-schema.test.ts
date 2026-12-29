/**
 * PUT /api/v1/settings/chat validates through one patch schema
 * (`ChatSettingsPutSchema`, `nestedPatchSchemaOf(InstanceSettingsSchema)` and strict).
 *
 * It replaced a 36-argument hand validator that chose 400 or 500 by whether the
 * error text contained "Invalid", so "allowCheapFallback must be a boolean" was
 * a 500 (#166), and nested objects were stored as sent.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  logger.child = jest.fn(() => logger)
  return { logger }
})

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))
const mockFindTemplate = jest.fn(async (id: string) => (id === '11111111-1111-4111-8111-111111111111' ? { id } : null))

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any) => {
      try {
        return await handler(req, {
          user: { id: 'user-1' },
          repos: { roleplayTemplates: { findById: mockFindTemplate } },
        })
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

beforeEach(() => {
  mockFindTemplate.mockClear()
})

describe('PUT /api/v1/settings/chat — patch schema', () => {
  it('writes only the key it was sent (no default rides along)', async () => {
    const res = await PUT(req({ avatarDisplayMode: 'NEVER' }))
    expect(res.status).toBe(200)
    expect(writtenKeys()).toEqual(['display'])
    expect(table.stored('display')).toEqual({ avatarDisplayMode: 'NEVER' })
  })

  it('accepts the instance default time zone, and null to clear it (#378)', async () => {
    const set = await PUT(req({ timezone: 'America/Chicago' }))
    expect(set.status).toBe(200)
    expect(table.stored('timezone')).toBe('America/Chicago')

    const cleared = await PUT(req({ timezone: null }))
    expect(cleared.status).toBe(200)
    expect(writtenKeys()).toEqual(['timezone'])
    expect(table.stored('timezone')).toBeNull()
  })

  it('refuses a time zone the runtime does not know', async () => {
    const res = await PUT(req({ timezone: 'Mars/Olympus_Mons' }))
    expect(res.status).toBe(400)
    expect(writtenKeys()).toEqual([])
  })

  it('answers a non-boolean allowCheapFallback with 400, not 500 (#166)', async () => {
    const res = await PUT(req({ cheapLLMSettings: { strategy: 'USER_DEFINED', allowCheapFallback: 'yes' } }))
    expect(res.status).toBe(400)
    expect(writtenKeys()).toEqual([])
  })

  it('starts a partial nested object from the defaults when nothing is stored, and drops unknown nested keys', async () => {
    const res = await PUT(req({ cheapLLMSettings: { strategy: 'USER_DEFINED', bogus: 1 } }))
    expect(res.status).toBe(200)
    expect(table.stored('cheapLLMSettings')).toEqual({
      strategy: 'USER_DEFINED',
      fallbackToLocal: true,
      allowCheapFallback: false,
    })
  })

  it.each([
    [{ avatarDisplayStyle: 'HEXAGONAL' }],
    [{ sidebarWidth: 9000 }],
    [{ cheapLLMSettings: null }],
    [{ contextCompressionSettings: { enabled: 'on', windowSize: 5 } }],
    [{ autonomousRoomSettings: { dailyTokenBudget: -5 } }],
    [{ memoryCascadePreferences: { onMessageDelete: 'SHRED' } }],
  ])('rejects %j with 400 and writes nothing', async (body) => {
    const res = await PUT(req(body))
    expect(res.status).toBe(400)
    expect(writtenKeys()).toEqual([])
  })

  it('refuses a default roleplay template that does not exist', async () => {
    const res = await PUT(req({ defaultRoleplayTemplateId: '22222222-2222-4222-8222-222222222222' }))
    expect(res.status).toBe(400)
    expect(writtenKeys()).toEqual([])
  })

  it('accepts an existing template and clearing it', async () => {
    expect((await PUT(req({ defaultRoleplayTemplateId: '11111111-1111-4111-8111-111111111111' }))).status).toBe(200)
    expect((await PUT(req({ defaultRoleplayTemplateId: null }))).status).toBe(200)
    expect(mockFindTemplate).toHaveBeenCalledTimes(1)
  })

  it('does not let a client write server-owned columns', async () => {
    const res = await PUT(req({ userId: '33333333-3333-4333-8333-333333333333' }))
    expect(res.status).toBe(400)
  })
})
