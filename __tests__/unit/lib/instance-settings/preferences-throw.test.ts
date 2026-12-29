/**
 * The reader of the preferences throws (refactor 5.1, S1.P15): a failed read is
 * never "nothing saved", and a damaged value is the default only for a caller
 * that did not say it requires it. Over a real table; a failure is the driver's.
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

import {
  defaultInstanceSettings,
  getInstanceSettings,
  readInstanceSettingsForEdit,
  updateInstanceSettings,
  type InstanceSettingsField,
} from '@/lib/instance-settings'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { logger } from '@/lib/logger'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const DEFAULTS = defaultInstanceSettings()
const WHISPER = { enabled: false, interval: 'often', silenceThreshold: 7, packetTokenBudget: 900, fireOnContextTransition: false }
const WHISPER_KEPT = { ...WHISPER, interval: DEFAULTS.coreWhisper.interval }

let table: InstanceSettingsTable

beforeEach(() => {
  jest.clearAllMocks()
  table = openInstanceSettingsTable()
})
afterEach(() => table.close())

const failureOf = (read: () => Promise<unknown>): Promise<any> =>
  read().then((value) => ({ answered: value }), (error) => error)

describe('getInstanceSettings', () => {
  it('rejects when the preferences cannot be read, and does not answer the defaults', async () => {
    table.store('timezone', 'Asia/Tokyo')
    table.failNextReads(1)
    const error = await failureOf(() => getInstanceSettings())
    expect(error).toMatchObject({ code: 'READ_FAILED', collection: 'instance_settings' })
    expect(isUnreadableError(error)).toBe(true)
  })

  it.each<[string, InstanceSettingsField, string, string, string]>([
    ['is not JSON', 'conciergeSettings', 'conciergeSettings', '{"enabled":', '(not JSON)'],
    ['its schema refuses', 'autonomousRoomSettings', 'autonomousRoomSettings', '{"dailyTokenBudget":"lots"}', 'dailyTokenBudget'],
    ['is no group', 'customTools', 'pascal', '[]', '(whole value)'],
    ['has the field of its group refused', 'customTools', 'pascal', '{"customTools":"sometimes"}', 'customTools'],
  ])('rejects when a preference it requires %s, and names the setting and the field', async (_what, field, key, text, bad) => {
    table.storeText(key, text)
    const error = await failureOf(() => getInstanceSettings({ require: [field] }))
    expect(error).toMatchObject({ name: 'InvalidSettingError', code: 'INVALID_ROW', id: key, storedLength: text.length })
    expect(error.issues).toContain(bad)
    expect(logger.error).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ key }))
  })

  it('answers a damaged preference that nobody requires as its default', async () => {
    table.store('coreWhisper', WHISPER)
    await expect(getInstanceSettings({ require: ['conciergeSettings'] })).resolves.toEqual(DEFAULTS)
    await expect(getInstanceSettings()).resolves.toEqual(DEFAULTS)
  })

  it('does not take an unset value, or another field of the group, for damage', async () => {
    table.storeText('autonomousRoomSettings', 'null')
    table.storeText('pascal', '{"autoDetectRng":"sometimes"}')
    await expect(getInstanceSettings({ require: ['autonomousRoomSettings', 'customTools'] })).resolves.toEqual(DEFAULTS)
  })
})

describe('readInstanceSettingsForEdit', () => {
  it('answers the good fields of a damaged preference, the same ones a save keeps', async () => {
    table.store('coreWhisper', WHISPER)
    const shown = await readInstanceSettingsForEdit()
    expect(shown).toEqual({ ...DEFAULTS, coreWhisper: WHISPER_KEPT })
    await updateInstanceSettings((current) => ({ coreWhisper: { ...current.coreWhisper } }))
    expect(table.stored('coreWhisper')).toEqual(shown.coreWhisper)
  })

  it('rejects when the preferences cannot be read', async () => {
    table.failNextReads(1)
    await expect(readInstanceSettingsForEdit()).rejects.toMatchObject({ code: 'READ_FAILED' })
  })
})

it('a save answers the good fields of another, damaged preference', async () => {
  table.store('coreWhisper', WHISPER)
  const saved = await updateInstanceSettings({ customTools: false })
  expect(saved).toEqual({ ...DEFAULTS, customTools: false, coreWhisper: WHISPER_KEPT })
  expect(table.stored('coreWhisper')).toEqual(WHISPER)
})

// The log is a file that people share, and a parser's message quotes the text.
describe.each([
  ['a one-column value that is not JSON', 'timezone', 'marmalade'],
  ['a one-column value its schema refuses', 'tagStyles', '{"marmalade":"marmalade"}'],
  ['a group that is not JSON', 'composer', 'marmalade'],
  ['a group field its schema refuses', 'composer', '{"composerEmoji":"marmalade","impersonationVoiceMode":"marmalade"}'],
])('%s', (_what, key, text) => {
  const logged = () => JSON.stringify([logger.debug, logger.info, logger.warn, logger.error].flatMap((log) => jest.mocked(log).mock.calls))

  it.each<[string, () => Promise<unknown>]>([
    ['a read', () => getInstanceSettings()],
    ['a read for a card', () => readInstanceSettingsForEdit()],
    ['a save', () => updateInstanceSettings({ customTools: false })],
    ['a save worked out from what is stored', () => updateInstanceSettings((current) => ({ customTools: !current.customTools }))],
  ])('stays out of the log on %s, which names the key and the length', async (_how, act) => {
    table.storeText(key, text)
    await act()
    expect(logged()).not.toContain('marmalade')
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ key, storedLength: text.length }))
  })

  it('stays out of the log when the same key is saved', async () => {
    table.storeText(key, text)
    await updateInstanceSettings(key === 'composer' ? { composerUnicode: false } : { [key]: key === 'timezone' ? 'Asia/Tokyo' : {} })
    expect(logged()).not.toContain('marmalade')
  })

  it('stays out of the error of a reader that requires it', async () => {
    table.storeText(key, text)
    const error = await failureOf(() => getInstanceSettings({ require: [key === 'composer' ? 'impersonationVoiceMode' : (key as InstanceSettingsField)] }))
    expect(JSON.stringify([error, error.message ?? '', logged()])).not.toContain('marmalade')
  })
})
