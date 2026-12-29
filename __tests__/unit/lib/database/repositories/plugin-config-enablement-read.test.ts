/**
 * `PluginConfigRepository.findEnablementChoicesOrThrow()` is the plugin
 * loader's read of the saved on/off choices. It reads the `pluginName` and
 * `enabled` columns alone and throws when the table cannot be read, so a
 * saved "off" is seen as off whatever else its row holds, and a failed read
 * is never taken for "no choices saved".
 */

import { PluginConfigRepository } from '@/lib/database/repositories/plugin-config.repository'
import { getDatabaseAsync } from '@/lib/database/manager'
import { databaseUnavailableError } from '../../../../helpers/sqlite-fault'

// `@/lib/database/manager` is mocked for every suite (jest.setup.ts); each case
// gives it the rows the table holds, or the error a read fails with.
const rows: { current: unknown[]; failure: Error | null } = { current: [], failure: null }

const ID = '11111111-1111-4111-8111-111111111111'
const NOW = '2026-12-10T00:00:00.000Z'

function row(pluginName: unknown, enabled: unknown, extra: Record<string, unknown> = {}) {
  return { id: ID, pluginName, enabled, config: {}, createdAt: NOW, updatedAt: NOW, ...extra }
}

describe('PluginConfigRepository.findEnablementChoicesOrThrow', () => {
  beforeEach(() => {
    rows.current = []
    rows.failure = null
    jest.mocked(getDatabaseAsync).mockResolvedValue({
      getCollection: () => ({
        find: async () => {
          if (rows.failure) throw rows.failure
          return rows.current
        },
      }),
    } as never)
  })

  it('returns each saved choice and leaves out a row with no choice', async () => {
    rows.current = [
      row('qtap-plugin-alpha', true),
      row('qtap-plugin-beta', false),
      row('qtap-plugin-gamma', null),
      row('qtap-plugin-delta', undefined),
    ]

    const choices = await new PluginConfigRepository().findEnablementChoicesOrThrow()

    expect(choices).toEqual([
      { pluginName: 'qtap-plugin-alpha', enabled: true },
      { pluginName: 'qtap-plugin-beta', enabled: false },
    ])
  })

  it('still gives the choice of a row whose other fields fail validation', async () => {
    // `findAll` drops this row: its config is not an object and it has no timestamps.
    rows.current = [{ pluginName: 'qtap-plugin-beta', enabled: false, config: 'not an object' }]

    const repo = new PluginConfigRepository()
    expect(await repo.findAll()).toEqual([])
    expect(await repo.findEnablementChoicesOrThrow()).toEqual([{ pluginName: 'qtap-plugin-beta', enabled: false }])
  })

  it('reads a choice stored as 0 or 1', async () => {
    rows.current = [row('qtap-plugin-alpha', 1), row('qtap-plugin-beta', 0)]

    expect(await new PluginConfigRepository().findEnablementChoicesOrThrow()).toEqual([
      { pluginName: 'qtap-plugin-alpha', enabled: true },
      { pluginName: 'qtap-plugin-beta', enabled: false },
    ])
  })

  it('skips a row with no plugin name', async () => {
    rows.current = [row('', false), row(null, false), row('qtap-plugin-beta', false)]

    expect(await new PluginConfigRepository().findEnablementChoicesOrThrow()).toEqual([
      { pluginName: 'qtap-plugin-beta', enabled: false },
    ])
  })

  it('throws when the table cannot be read, where findAll answers an empty list', async () => {
    rows.failure = databaseUnavailableError('Main')

    const repo = new PluginConfigRepository()
    expect(await repo.findAll()).toEqual([])
    await expect(repo.findEnablementChoicesOrThrow()).rejects.toThrow('not initialized')
  })

  it('findAllOrThrow gives every saved configuration, and throws when the table cannot be read (#1080)', async () => {
    const repo = new PluginConfigRepository()
    rows.current = [row('qtap-plugin-alpha', true, { config: { port: 'Gullhaven' } })]
    expect(await repo.findAllOrThrow()).toEqual([
      expect.objectContaining({ pluginName: 'qtap-plugin-alpha', config: { port: 'Gullhaven' } }),
    ])

    rows.failure = new Error('database is locked')
    await expect(repo.findAllOrThrow()).rejects.toThrow('database is locked')
  })
})
