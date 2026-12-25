/**
 * The Almanack's plugin section names the plugins that are not running and why:
 * those the scan refused, and those that are switched on but whose module did
 * not load (#1000), which used to pass for working ones.
 */

// NOTE: no `@jest/globals` import — it breaks jest.mock hoisting in this repo.

jest.mock('@/lib/logger', () => {
  const mock: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() }
  mock.child.mockReturnValue(mock)
  return { logger: mock }
})
jest.mock('@/lib/plugins/registry', () => ({
  getAllPlugins: jest.fn(),
  pluginRegistry: { getErrors: jest.fn() },
}))
jest.mock('@/lib/plugins/loader', () => ({ getPluginLoadFailures: jest.fn() }))
jest.mock('@/lib/tools/almanack/db', () => ({
  ...jest.requireActual('@/lib/tools/almanack/db'),
  mainCount: jest.fn(async () => 0),
}))

import { getPluginLoadFailures } from '@/lib/plugins/loader'
import { getAllPlugins, pluginRegistry } from '@/lib/plugins/registry'
import { collectPluginInfo, emptyPluginBreakdown } from '@/lib/tools/almanack/phase2-machinery'

const loadFailures = getPluginLoadFailures as jest.MockedFunction<typeof getPluginLoadFailures>
const errors = pluginRegistry.getErrors as jest.MockedFunction<typeof pluginRegistry.getErrors>
const plugins = getAllPlugins as jest.MockedFunction<typeof getAllPlugins>

const plugin = (name: string, title: string) => ({
  manifest: { name, title, version: '1.0.0' },
  packageVersion: '1.0.0',
  pluginPath: `/bundled/${name}`,
  capabilities: ['TOOL_PROVIDER'],
  enabled: true,
})

beforeEach(() => {
  plugins.mockReturnValue([plugin('qtap-plugin-word-count', 'Word Count'), plugin('qtap-plugin-brass-tally', 'Brass Tally')] as never)
  errors.mockReturnValue([])
  loadFailures.mockReturnValue(new Map())
})

describe('collectPluginInfo: plugins that failed to load', () => {
  it('lists each once with its reasons, by name, and leaves it among the enabled', async () => {
    loadFailures.mockReturnValue(new Map([
      ['qtap-plugin-word-count', ['no tool export', 'no settings export']],
      ['qtap-plugin-brass-tally', ["Cannot find module '/Users/somebody/plugins/brass-tally/index.js'"]],
    ]))

    const info = await collectPluginInfo('user-1')
    expect(info.failedToLoad.map((row) => row.plugin)).toEqual(['qtap-plugin-brass-tally', 'qtap-plugin-word-count'])
    expect(info.failedToLoad[1].reason).toBe('no tool export; no settings export')
    expect(info.failedToLoad[0].reason).toContain('Cannot find module')
    expect(info.failedToLoad[0].reason).not.toContain('/Users/')
    expect(info.enabled.map((row) => row.name)).toEqual(['qtap-plugin-brass-tally', 'qtap-plugin-word-count'])
    expect(info.refused).toEqual([])
  })

  it('cuts a long reason as it does a refusal', async () => {
    const long = 'cog '.repeat(200)
    loadFailures.mockReturnValue(new Map([['qtap-plugin-word-count', [long]]]))
    errors.mockReturnValue([{ plugin: 'qtap-plugin-antique', error: long }] as never)

    const info = await collectPluginInfo('user-1')
    expect(info.failedToLoad[0].reason).toHaveLength(200)
    expect(info.refused[0].reason).toHaveLength(200)
  })

  it('is empty when every plugin loaded, and when the collector failed', async () => {
    expect((await collectPluginInfo('user-1')).failedToLoad).toEqual([])
    expect(emptyPluginBreakdown().failedToLoad).toEqual([])
  })
})
