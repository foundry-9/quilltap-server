/**
 * PUT /api/v1/settings/chat changes only the fields it is sent, inside a nested
 * object as well as at the top (refactor 5.1 S2.P25, L366). Over a real table:
 * the merge is made on the stored row, inside the write.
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

const PROFILE = '66666666-6666-4666-8666-666666666666'

const COMPRESSION = {
  enabled: false,
  windowSize: 8,
  compressionTargetTokens: 900,
  systemPromptTargetTokens: 2000,
  projectContextReinjectInterval: 3,
}
const CONCIERGE = {
  enabled: true,
  uncensoredTextProfileId: PROFILE,
  autoSwitchAfterRefusals: 7,
  newChatsStartAs: 'unmoderated',
  display: { mode: 'BLUR', showWarningBadges: false },
  preScreen: {
    enabled: true,
    threshold: 0.4,
    scanTextChat: false,
    scanImagePrompts: true,
    scanImageGeneration: true,
    customClassificationPrompt: 'Duels at dawn are ordinary.',
    summaryClassification: true,
  },
}

let table: InstanceSettingsTable

beforeEach(() => {
  table = openInstanceSettingsTable()
})
afterEach(() => table.close())

const put = (body: unknown) => PUT({ json: async () => body } as never)

describe('PUT /api/v1/settings/chat — part of a nested object', () => {
  it('keeps both of two saves that each send a different field', async () => {
    table.store('contextCompressionSettings', COMPRESSION)
    expect((await put({ contextCompressionSettings: { enabled: true } })).status).toBe(200)
    const second = await put({ contextCompressionSettings: { windowSize: 4 } })
    const expected = { ...COMPRESSION, enabled: true, windowSize: 4 }
    expect(table.stored('contextCompressionSettings')).toEqual(expected)
    expect((await second.json()).contextCompressionSettings).toEqual(expected)
  })

  it('keeps both of two saves that run at once', async () => {
    table.store('contextCompressionSettings', COMPRESSION)
    await Promise.all([
      put({ contextCompressionSettings: { enabled: true } }),
      put({ contextCompressionSettings: { compressionTargetTokens: 1200 } }),
    ])
    expect(table.stored('contextCompressionSettings')).toEqual({ ...COMPRESSION, enabled: true, compressionTargetTokens: 1200 })
  })

  it('does the same two levels down, in the Concierge’s pre-screen and display', async () => {
    table.store('conciergeSettings', CONCIERGE)
    await put({ conciergeSettings: { preScreen: { threshold: 0.9 } } })
    await put({ conciergeSettings: { preScreen: { scanTextChat: true } } })
    await put({ conciergeSettings: { display: { mode: 'COLLAPSE' } } })
    expect(table.stored('conciergeSettings')).toEqual({
      ...CONCIERGE,
      display: { ...CONCIERGE.display, mode: 'COLLAPSE' },
      preScreen: { ...CONCIERGE.preScreen, threshold: 0.9, scanTextChat: true },
    })
  })

  it('keeps the good fields of a stored object with a damaged one', async () => {
    table.store('contextCompressionSettings', { ...COMPRESSION, windowSize: 400 })
    await put({ contextCompressionSettings: { enabled: true } })
    // The bad field takes its default.
    expect(table.stored('contextCompressionSettings')).toEqual({ ...COMPRESSION, enabled: true, windowSize: 5 })
  })

  it('clears a field that is sent as null, and only that one', async () => {
    table.store('conciergeSettings', CONCIERGE)
    await put({ conciergeSettings: { uncensoredTextProfileId: null } })
    expect(table.stored('conciergeSettings')).toEqual({ ...CONCIERGE, uncensoredTextProfileId: null })
  })

  it('starts from the defaults when nothing is stored, also for an object that has none of its own', async () => {
    await put({ coreWhisper: { enabled: false }, wardrobeImageSettings: { generateFromTools: true } })
    expect(table.stored('coreWhisper')).toEqual({
      enabled: false,
      interval: 12,
      silenceThreshold: 3,
      packetTokenBudget: 4096,
      fireOnContextTransition: true,
    })
    expect(table.stored('wardrobeImageSettings')).toEqual({ imageProfileId: null, generateFromTools: true })
  })

  it('still takes a whole object', async () => {
    table.store('conciergeSettings', CONCIERGE)
    const whole = { ...CONCIERGE, enabled: false, preScreen: { ...CONCIERGE.preScreen, enabled: false } }
    expect((await put({ conciergeSettings: whole })).status).toBe(200)
    expect(table.stored('conciergeSettings')).toEqual(whole)
  })

  it('still replaces a map whole', async () => {
    const style = (name: string) => ({ emoji: name, foregroundColor: '#000000', backgroundColor: '#ffffff' })
    table.store('tagStyles', { tea: style('a') })
    expect((await put({ tagStyles: { rain: style('b') } })).status).toBe(200)
    expect(Object.keys(table.stored('tagStyles'))).toEqual(['rain'])
  })

  it('writes nothing when the stored settings cannot be read', async () => {
    table.store('contextCompressionSettings', COMPRESSION)
    table.failNextReads(1)
    await expect(put({ contextCompressionSettings: { enabled: true } })).rejects.toThrow()
    expect(table.stored('contextCompressionSettings')).toEqual(COMPRESSION)
  })
})
