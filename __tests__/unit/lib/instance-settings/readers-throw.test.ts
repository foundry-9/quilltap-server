/**
 * The plain readers of the instance settings throw (refactor 5.1, S1.P14): a
 * failed read is never "never written", and a stored value its schema refuses
 * is never the default. Over a real table; a failure is the driver's.
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

import * as settings from '@/lib/instance-settings'
import { INSTANCE_SETTING_KEYS, type InstanceSettingKey } from '@/lib/instance-settings/keys'
import { isUnreadableError } from '@/lib/database/repository-errors'
import { logger } from '@/lib/logger'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

/** Every JSON setting: its key, its reader, and stored text with one bad field. */
const JSON_SETTINGS: Array<[InstanceSettingKey, () => Promise<unknown>, unknown]> = [
  ['memoryExtractionLimits', settings.getMemoryExtractionLimits, { maxPerHour: 'plenty' }],
  ['memoryRecall', settings.getMemoryRecallSettings, { scopePolicy: 'whatever' }],
  ['memoryConsolidation', settings.getMemoryConsolidationSettings, { watermark: 'soon' }],
  ['memoryExtractionMode', settings.getMemoryExtractionModeSettings, { otherPass: 'sometimes' }],
  ['memoryMaintenance', settings.getMemoryMaintenanceSettings, { perCharacterCap: 'lots' }],
  ['dataRetention', settings.getDataRetentionSettings, { staleChatDays: 0 }],
  ['brahmaConsole', settings.getBrahmaConsoleSettings, { maxAgentTurns: 0 }],
  ['calliope', settings.getCalliopeSettings, { maxAgentTurns: 0 }],
  ['history', settings.getHistorySettings, { recentEntries: 'all' }],
  ['taboo', settings.getTabooSettings, { phrases: [7] }],
  ['characterGeneration', settings.getCharacterGenerationSettings, { maxParallelCalls: 'many' }],
  ['chatParallelCalls', settings.getChatParallelCallsSettings, { maxParallelCalls: 'many' }],
  ['webSearch', settings.getWebSearchSettings, { providerName: 7 }],
  ['characterLog', settings.getCharacterLogSettings, { retentionDays: 'forever' }],
]

/** Every reader of one text row or marker. */
const TEXT_READERS: Array<[string, () => Promise<unknown>]> = [
  ['the General pointer', settings.getGeneralMountPointId],
  ['the Uploads pointer', settings.getUserUploadsMountPointId],
  ['the Lantern pointer', settings.getLanternBackgroundsMountPointId],
  ['the last sweep', settings.getLastMaintenanceSweepAt],
  ['the retarget marker', settings.isFileReferenceRetargetDone],
  ['the archive marker', settings.isFileReferenceSweepArchiveDone],
  ['the console-upload ledger', settings.getConsoleUploads],
  ['the highest version', settings.getHighestAppVersion],
  ['the job cap', settings.getMaxConcurrentJobs],
  ['the workspace scope', settings.getOrCreateWorkspaceScopeId],
  ['the list an export carries', settings.listPortableInstanceSettings],
]

let table: InstanceSettingsTable

beforeEach(() => {
  jest.clearAllMocks()
  table = openInstanceSettingsTable()
})
afterEach(() => table.close())

const failureOf = (read: () => Promise<unknown>): Promise<any> =>
  read().then((value) => ({ answered: value }), (error) => error)

describe.each(JSON_SETTINGS)('%s', (key, read, damaged) => {
  it('rejects when the row cannot be read', async () => {
    table.failNextReads(1)
    const error = await failureOf(read)
    expect(error).toMatchObject({ code: 'READ_FAILED', collection: 'instance_settings' })
    expect(isUnreadableError(error)).toBe(true)
  })

  it.each([['refused by its schema', JSON.stringify(damaged)], ['not JSON', '{"cut off":']])(
    'rejects when the stored value is %s, and names the setting',
    async (_what, text) => {
      table.storeText(key, text)
      const error = await failureOf(read)
      expect(error).toMatchObject({ name: 'InvalidSettingError', code: 'INVALID_ROW', collection: 'instance_settings', id: key })
      expect(error.message).toContain(`"${key}"`)
      expect(isUnreadableError(error)).toBe(true)
    },
  )

  it('answers the default when nothing was ever stored', async () => {
    await expect(read()).resolves.toEqual(INSTANCE_SETTING_KEYS[key].default)
  })
})

describe.each(TEXT_READERS)('%s', (_what, read) => {
  it('rejects when the table cannot be read', async () => {
    table.failNextReads(1)
    expect(await failureOf(read)).toMatchObject({ code: 'READ_FAILED', collection: 'instance_settings' })
  })
})

it('rejects a damaged console-upload ledger, so no sweep takes it for an empty one', async () => {
  table.storeText('consoleUploads', '{not json')
  expect(await failureOf(settings.getConsoleUploads)).toMatchObject({ code: 'INVALID_ROW', id: 'consoleUploads' })
})

it('mints no second workspace scope when the first could not be read', async () => {
  table.storeText('workspaceScopeId', 'the-first')
  table.failNextReads(1)
  await failureOf(settings.getOrCreateWorkspaceScopeId)
  expect(table.text('workspaceScopeId')).toBe('the-first')
})

it('still answers a job cap that is stored and no number with the default', async () => {
  table.storeText('maxConcurrentJobs', 'lots')
  await expect(settings.getMaxConcurrentJobs()).resolves.toBe(4)
})

// The log is a file that people share, and an error's text reaches answers.
it.each([
  ['not JSON', '{"phrases":["the marmalade cat"'],
  ['refused by its schema', '{"phrases":"the marmalade cat"}'],
])('keeps the stored text out of the error and the log: %s', async (_what, text) => {
  table.storeText('taboo', text)
  const error = await failureOf(settings.getTabooSettings)
  const logged = [logger.debug, logger.info, logger.warn, logger.error].flatMap((log) => jest.mocked(log).mock.calls)
  expect(JSON.stringify([error, error.message, String(error.cause), logged])).not.toContain('marmalade')
  expect(logger.error).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ key: 'taboo', storedLength: text.length, badFields: expect.any(Array) }),
  )
})
