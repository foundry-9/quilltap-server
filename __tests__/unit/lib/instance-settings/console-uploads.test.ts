/**
 * The console upload ledger (`instance_settings['consoleUploads']`, #1055),
 * over a real SQLite table.
 */

import {
  InstanceSettingsWriteInChildError,
  forgetConsoleUploads,
  getConsoleUploads,
  isPortableInstanceSettingKey,
  recordConsoleUpload,
} from '@/lib/instance-settings'
import { isJobChild } from '@/lib/process/runtime'
import { openInstanceSettingsTable, type InstanceSettingsTable } from '../../../helpers/instance-settings-table'

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => (global as Record<string, unknown>).__instanceSettingsDb),
}))

jest.mock('@/lib/process/runtime', () => ({
  ...jest.requireActual('@/lib/process/runtime'),
  isJobChild: jest.fn(() => false),
}))

const entry = (name: string) => ({
  folder: 'Brahma',
  path: `Brahma/${name}`,
  sha256: `sha-${name}`,
  uploadedAt: '2026-06-01T00:00:00.000Z',
})

let table: InstanceSettingsTable

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(isJobChild).mockReturnValue(false)
  table = openInstanceSettingsTable()
})

afterEach(() => table.close())

describe('the console upload ledger', () => {
  it('is empty before anything is uploaded', async () => {
    await expect(getConsoleUploads()).resolves.toEqual({})
  })

  it('keeps every mark when several uploads finish at once', async () => {
    await Promise.all([
      recordConsoleUpload('a', entry('a.png')),
      recordConsoleUpload('b', entry('b.png')),
      recordConsoleUpload('c', entry('c.png')),
    ])
    await expect(getConsoleUploads()).resolves.toEqual({ a: entry('a.png'), b: entry('b.png'), c: entry('c.png') })
  })

  it('forgets only the ids it is given', async () => {
    await recordConsoleUpload('a', entry('a.png'))
    await recordConsoleUpload('b', entry('b.png'))
    await forgetConsoleUploads(['a', 'never-there'])
    await expect(getConsoleUploads()).resolves.toEqual({ b: entry('b.png') })
  })

  it('writes nothing when there is nothing to forget', async () => {
    await recordConsoleUpload('a', entry('a.png'))
    const before = table.text('consoleUploads')
    await forgetConsoleUploads(['never-there'])
    expect(table.text('consoleUploads')).toBe(before)
    await forgetConsoleUploads([])
    expect(table.text('consoleUploads')).toBe(before)
  })

  it('rejects for a damaged ledger, which the next upload mends', async () => {
    table.storeText('consoleUploads', '{not json')
    await expect(getConsoleUploads()).rejects.toMatchObject({ code: 'INVALID_ROW', id: 'consoleUploads' })
    await recordConsoleUpload('a', entry('a.png'))
    await expect(getConsoleUploads()).resolves.toEqual({ a: entry('a.png') })
  })

  it('is written by the parent only', async () => {
    jest.mocked(isJobChild).mockReturnValue(true)
    await expect(recordConsoleUpload('a', entry('a.png'))).rejects.toThrow(InstanceSettingsWriteInChildError)
    await expect(forgetConsoleUploads(['a'])).rejects.toThrow(InstanceSettingsWriteInChildError)
  })

  it('stays out of an Instance Settings export', () => {
    expect(isPortableInstanceSettingKey('consoleUploads')).toBe(false)
  })
})
