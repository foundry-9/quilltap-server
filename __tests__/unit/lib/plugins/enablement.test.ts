/**
 * Plugin enablement (issue #369).
 *
 * The Settings > Plugins switch only flipped the in-memory registry, so every
 * restart put each plugin back on its manifest default. The choice is now
 * saved in plugin_configs.enabled and overlaid at plugin load.
 */

import {
  applyStoredPluginEnablement,
  persistPluginEnablement,
  settleDeferredPluginEnablement,
} from '@/lib/plugins/enablement'
import { startupState } from '@/lib/startup/startup-state'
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

describe('a load made while the instance is locked', () => {
  // On a passphrase instance the unlock page's theme requests start the
  // plugin system before the database has a key. The read used to come back
  // empty (the repository reports a failed read as no rows), the defaults
  // stood, and the instrumentation's load after the unlock was a no-op — so a
  // plugin switched off came back on after every restart, in the main process
  // only.
  const lock = (locked: boolean) => (startupState.isLockedMode as jest.Mock).mockReturnValue(locked)
  afterEach(() => lock(false))

  function liveRegistry(initial: Record<string, boolean>) {
    const state = { ...initial }
    return {
      state,
      setEnabled: jest.fn((name: string, enabled: boolean) => {
        state[name] = enabled
        return true
      }),
      currentlyEnabled: (name: string) => state[name],
    }
  }

  it('does not read the saved choices while locked', async () => {
    const { findByUserId } = reposWith([{ pluginName: 'qtap-plugin-curl', enabled: false }])
    lock(true)
    const plugins = [plugin('qtap-plugin-curl', true)]

    expect(await applyStoredPluginEnablement(plugins)).toBe(0)
    expect(findByUserId).not.toHaveBeenCalled()
    expect(plugins[0].enabled).toBe(true)
  })

  it('applies the deferred choices to the live registry once unlocked, once', async () => {
    const { findByUserId } = reposWith([
      { pluginName: 'qtap-plugin-curl', enabled: false },
      { pluginName: 'qtap-plugin-openai', enabled: true },
      { pluginName: 'qtap-plugin-gone', enabled: false },
    ])
    lock(true)
    await applyStoredPluginEnablement([plugin('qtap-plugin-curl', true), plugin('qtap-plugin-openai', true)])
    const registry = liveRegistry({ 'qtap-plugin-curl': true, 'qtap-plugin-openai': true })

    // Still locked: nothing yet.
    expect(await settleDeferredPluginEnablement(registry.setEnabled, registry.currentlyEnabled)).toBe(0)
    expect(findByUserId).not.toHaveBeenCalled()

    lock(false)
    expect(await settleDeferredPluginEnablement(registry.setEnabled, registry.currentlyEnabled)).toBe(1)
    expect(registry.state).toEqual({ 'qtap-plugin-curl': false, 'qtap-plugin-openai': true })
    expect(registry.setEnabled).toHaveBeenCalledTimes(1)

    // Settled: a later call reads nothing.
    expect(await settleDeferredPluginEnablement(registry.setEnabled, registry.currentlyEnabled)).toBe(0)
    expect(findByUserId).toHaveBeenCalledTimes(1)
  })

  it('keeps the choices owed when the read after unlock fails', async () => {
    lock(true)
    reposWith([])
    await applyStoredPluginEnablement([plugin('qtap-plugin-curl', true)])
    lock(false)
    const registry = liveRegistry({ 'qtap-plugin-curl': true })

    mockGetRepositories.mockImplementationOnce(() => {
      throw new Error('database is not open')
    })
    expect(await settleDeferredPluginEnablement(registry.setEnabled, registry.currentlyEnabled)).toBe(0)

    reposWith([{ pluginName: 'qtap-plugin-curl', enabled: false }])
    expect(await settleDeferredPluginEnablement(registry.setEnabled, registry.currentlyEnabled)).toBe(1)
    expect(registry.state['qtap-plugin-curl']).toBe(false)
  })

  it('owes nothing after an unlocked load', async () => {
    const { findByUserId } = reposWith([{ pluginName: 'qtap-plugin-curl', enabled: false }])
    await applyStoredPluginEnablement([plugin('qtap-plugin-curl', true)])
    const registry = liveRegistry({ 'qtap-plugin-curl': false })

    expect(await settleDeferredPluginEnablement(registry.setEnabled, registry.currentlyEnabled)).toBe(0)
    expect(findByUserId).toHaveBeenCalledTimes(1)
  })
})
