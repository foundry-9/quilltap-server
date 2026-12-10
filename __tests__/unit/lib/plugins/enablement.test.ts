/**
 * Plugin enablement (issue #369).
 *
 * The Settings > Plugins switch only flipped the in-memory registry, so every
 * restart put each plugin back on its manifest default. The choice is now
 * saved in plugin_configs.enabled and overlaid at plugin load. While the
 * instance is locked the choices cannot be read, and the loader loads no
 * plugin module (load-after-unlock.test.ts).
 */

import {
  applyStoredPluginEnablement,
  canReadStoredPluginEnablement,
  persistPluginEnablement,
} from '@/lib/plugins/enablement'
import { startupState } from '@/lib/startup/startup-state'
import { getRepositories } from '@/lib/repositories/factory'
import type { LoadedPlugin } from '@/lib/plugins/manifest-loader'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>

function plugin(name: string, enabled: boolean): LoadedPlugin {
  return { manifest: { name }, enabled } as unknown as LoadedPlugin
}

function reposWith(configs: Array<{ pluginName: string; enabled?: boolean }>) {
  const findEnablementChoicesOrThrow = jest.fn(async () => configs)
  const upsertForPlugin = jest.fn(async () => ({}))
  mockGetRepositories.mockReturnValue({ pluginConfigs: { findEnablementChoicesOrThrow, upsertForPlugin } } as never)
  return { findEnablementChoicesOrThrow, upsertForPlugin }
}

describe('applyStoredPluginEnablement', () => {
  it('turns off a default-on plugin the operator switched off', async () => {
    const { findEnablementChoicesOrThrow } = reposWith([{ pluginName: 'qtap-plugin-curl', enabled: false }])
    const plugins = [plugin('qtap-plugin-curl', true), plugin('qtap-plugin-openai', true)]

    const overridden = await applyStoredPluginEnablement(plugins)

    expect(findEnablementChoicesOrThrow).toHaveBeenCalledWith()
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

  it('throws, and leaves the plugins as they were, when the saved choices cannot be read', async () => {
    mockGetRepositories.mockReturnValue({
      pluginConfigs: { findEnablementChoicesOrThrow: jest.fn(async () => { throw new Error('database is not open') }) },
    } as never)
    const plugins = [plugin('qtap-plugin-curl', true)]

    await expect(applyStoredPluginEnablement(plugins)).rejects.toThrow('database is not open')
    expect(plugins[0].enabled).toBe(true)
  })
})

describe('persistPluginEnablement', () => {
  it('saves the choice without touching the plugin config values', async () => {
    const { upsertForPlugin } = reposWith([])

    await persistPluginEnablement('qtap-plugin-curl', false)

    expect(upsertForPlugin).toHaveBeenCalledWith('qtap-plugin-curl', {}, false)
  })
})

describe('canReadStoredPluginEnablement', () => {
  const lock = (locked: boolean) => (startupState.isLockedMode as jest.Mock).mockReturnValue(locked)
  const migrationsPending = (pending: boolean) =>
    (startupState.areStartupMigrationsPending as jest.Mock).mockReturnValue(pending)
  afterEach(() => {
    lock(false)
    migrationsPending(false)
  })

  it('is false while the instance is locked', () => {
    lock(true)
    expect(canReadStoredPluginEnablement()).toBe(false)
  })

  it('is false while this process\'s start-up has not run its migrations', () => {
    migrationsPending(true)
    expect(canReadStoredPluginEnablement()).toBe(false)
  })

  it('is true once the instance is unlocked and its migrations have run', () => {
    lock(false)
    migrationsPending(false)
    expect(canReadStoredPluginEnablement()).toBe(true)
  })
})
