/**
 * Plugin enablement (issue #369).
 *
 * The Settings > Plugins switch only flipped the in-memory registry, so every
 * restart put each plugin back on its manifest default. The choice is now
 * saved in plugin_configs.enabled and overlaid at plugin load.
 */

import { applyStoredPluginEnablement, persistPluginEnablement } from '@/lib/plugins/enablement'
import { getRepositories } from '@/lib/repositories/factory'
import { SINGLE_USER_ID } from '@/lib/auth/single-user'
import type { LoadedPlugin } from '@/lib/plugins/manifest-loader'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>

function plugin(name: string, enabled: boolean): LoadedPlugin {
  return { manifest: { name }, enabled } as unknown as LoadedPlugin
}

function reposWith(configs: Array<{ pluginName: string; enabled?: boolean }>) {
  const findByUserId = jest.fn(async () => configs)
  const upsertForUserPlugin = jest.fn(async () => ({}))
  mockGetRepositories.mockReturnValue({ pluginConfigs: { findByUserId, upsertForUserPlugin } } as never)
  return { findByUserId, upsertForUserPlugin }
}

describe('applyStoredPluginEnablement', () => {
  it('turns off a default-on plugin the operator switched off', async () => {
    const { findByUserId } = reposWith([{ pluginName: 'qtap-plugin-curl', enabled: false }])
    const plugins = [plugin('qtap-plugin-curl', true), plugin('qtap-plugin-openai', true)]

    const overridden = await applyStoredPluginEnablement(plugins)

    expect(findByUserId).toHaveBeenCalledWith(SINGLE_USER_ID)
    expect(overridden).toBe(1)
    expect(plugins.map((p) => p.enabled)).toEqual([false, true])
  })

  it('turns on a default-off plugin the operator switched on', async () => {
    reposWith([{ pluginName: 'qtap-plugin-extra', enabled: true }])
    const plugins = [plugin('qtap-plugin-extra', false)]

    await applyStoredPluginEnablement(plugins)

    expect(plugins[0].enabled).toBe(true)
  })

  it('keeps the manifest default when a config row carries no choice', async () => {
    reposWith([{ pluginName: 'qtap-plugin-curl' }])
    const plugins = [plugin('qtap-plugin-curl', true)]

    expect(await applyStoredPluginEnablement(plugins)).toBe(0)
    expect(plugins[0].enabled).toBe(true)
  })

  it('keeps manifest defaults when the saved choices cannot be read', async () => {
    mockGetRepositories.mockImplementation(() => {
      throw new Error('database is not open')
    })
    const plugins = [plugin('qtap-plugin-curl', true)]

    expect(await applyStoredPluginEnablement(plugins)).toBe(0)
    expect(plugins[0].enabled).toBe(true)
  })
})

describe('persistPluginEnablement', () => {
  it('saves the choice without touching the plugin config values', async () => {
    const { upsertForUserPlugin } = reposWith([])

    await persistPluginEnablement('user-1', 'qtap-plugin-curl', false)

    expect(upsertForUserPlugin).toHaveBeenCalledWith('user-1', 'qtap-plugin-curl', {}, false)
  })
})
