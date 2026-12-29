/**
 * GET and PUT /api/v1/settings/chat are what the cards edit (refactor 5.1,
 * S1.P15): both answer the good fields of a damaged preference, and a failed
 * read is an error and never the defaults. Over a real table.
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
      try {
        return await handler(req, { user: { id: 'user-1' }, repos: {} })
      } catch (error) {
        return jest.requireActual('@/lib/api/middleware/map-error').mapRouteError(error, req)
      }
    },
}))

import { GET, PUT } from '@/server/routes/v1/settings/chat/route'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../../../../helpers/instance-settings-table'

const URL = 'http://localhost/api/v1/settings/chat'
const DAMAGED = { enabled: false, interval: 'often', silenceThreshold: 7, packetTokenBudget: 900, fireOnContextTransition: false }
const GOOD = { ...DAMAGED, interval: 12 }

let table: InstanceSettingsTable

beforeEach(() => {
  table = openInstanceSettingsTable()
  table.store('coreWhisper', DAMAGED)
})
afterEach(() => table.close())

const get = () => GET(new Request(URL) as never)
const put = (body: unknown) => PUT(new Request(URL, { method: 'PUT', body: JSON.stringify(body) }) as never)

it('opens a card on the good fields, and a whole object sent back with one switch changed keeps them', async () => {
  const shown = (await (await get()).json()).coreWhisper
  expect(shown).toEqual(GOOD)
  expect((await put({ coreWhisper: { ...shown, enabled: true } })).status).toBe(200)
  expect(table.stored('coreWhisper')).toEqual({ ...GOOD, enabled: true })
})

it('answers a save of something else with the good fields, for the cards draw from that answer', async () => {
  const res = await put({ customTools: false })
  expect(res.status).toBe(200)
  expect(await res.json()).toMatchObject({ customTools: false, coreWhisper: GOOD })
})

it('answers a failed read as an error and not the defaults', async () => {
  table.failNextReads(1)
  const res = await get()
  expect(res.status).toBe(503)
  const body = await res.json()
  expect(body).toMatchObject({ code: 'READ_FAILED' })
  expect(body).not.toHaveProperty('coreWhisper')
})
