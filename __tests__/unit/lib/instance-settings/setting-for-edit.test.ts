/**
 * What a settings card is shown (`readSettingForEdit`, refactor 5.1): the value
 * a save would keep, whether the stored one was damaged, and never a default in
 * place of a value that could not be read.
 */

jest.mock('@/lib/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() },
}))
jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

import { readSettingForEdit, setHistorySettings } from '@/lib/instance-settings'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

const PROFILE = '66666666-6666-4666-8666-666666666666'
const DAMAGED = { profileId: PROFILE, standingFactsCapWords: 'many', recentEntries: 3 }

let table: InstanceSettingsTable

beforeEach(() => {
  table = openInstanceSettingsTable()
})

afterEach(() => table.close())

it('keeps the good fields of a damaged value, the same ones a save keeps', async () => {
  table.store('history', DAMAGED)
  const shown = await readSettingForEdit('history')
  expect(shown).toMatchObject({ damaged: true, value: { profileId: PROFILE, recentEntries: 3 } })
  expect(await setHistorySettings({ recentEntries: 3 })).toEqual(shown.value)
  expect(await readSettingForEdit('history')).toEqual({ value: shown.value, damaged: false })
})

it('keeps the good entries of a damaged list', async () => {
  table.store('taboo', { phrases: ['a testament to', 7] })
  expect(await readSettingForEdit('taboo')).toEqual({ value: { phrases: ['a testament to'] }, damaged: true })
})

it('does not take a field that was never stored for damage', async () => {
  table.store('history', { profileId: PROFILE })
  expect(await readSettingForEdit('history')).toMatchObject({ value: { profileId: PROFILE }, damaged: false })
})

it('answers a default of its own when nothing was stored', async () => {
  const first = await readSettingForEdit('taboo')
  expect(first).toEqual({ value: { phrases: [] }, damaged: false })
  first.value.phrases.push('changed by a caller')
  expect((await readSettingForEdit('taboo')).value.phrases).toEqual([])
})

it('rejects when the row cannot be read', async () => {
  table.store('history', { recentEntries: 3 })
  table.failNextReads(1)
  await expect(readSettingForEdit('history')).rejects.toMatchObject({ code: 'SQLITE_IOERR_READ' })
})
