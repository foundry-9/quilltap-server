/**
 * A `.qtap` import and plugin settings.
 *
 *  - An import never switches a plugin on; switching one off is kept.
 *  - When an import changes the stored settings of a plugin that provides
 *    tools (or of a plugin not installed here), that plugin is left switched
 *    off through the enablement door, the plugins reload so it takes effect
 *    at once, and the import warns, naming the plugin.
 *  - When the merge changes nothing, nothing is switched.
 *  - Other plugins' settings merge as before.
 *
 * `plugin_configs` is an in-memory stand-in with the repository's merge
 * semantics; the plugin registry and the reload are stubs.
 */

jest.mock('@/lib/logger', () => {
  const log = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...log, child: jest.fn(() => log) } }
})

interface StoredConfig {
  pluginName: string
  config: Record<string, unknown>
  enabled?: boolean
}

/** The stored plugin configs, by plugin name. */
const stored = new Map<string, StoredConfig>()
/** Every write and reload, in order: `settings:<name>`, `off:<name>`, `reload`. */
const events: string[] = []
/** Plugins whose switch-off write fails. */
const failingSwitchOff = new Set<string>()

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: () => ({
    pluginConfigs: {
      findByPlugin: async (pluginName: string) => {
        const row = stored.get(pluginName)
        return row ? { ...row, config: { ...row.config } } : null
      },
      upsertForPlugin: async (pluginName: string, config: Record<string, unknown>, enabled?: boolean) => {
        if (enabled === false && failingSwitchOff.has(pluginName)) throw new Error('disk full')
        if (Object.keys(config).length > 0) events.push(`settings:${pluginName}`)
        if (enabled === false) events.push(`off:${pluginName}`)
        const existing = stored.get(pluginName)
        const row: StoredConfig = {
          pluginName,
          config: { ...(existing?.config ?? {}), ...config },
          ...(existing && 'enabled' in existing ? { enabled: existing.enabled } : {}),
          ...(enabled !== undefined ? { enabled } : {}),
        }
        stored.set(pluginName, row)
        return row
      },
    },
  }),
}))

jest.mock('@/lib/plugins/registry', () => ({
  pluginRegistry: { get: jest.fn() },
}))

jest.mock('@/lib/plugins/loader', () => ({
  reloadPlugins: jest.fn(async () => ({
    kind: 'loaded',
    unreadFolders: [],
    stats: { total: 0, enabled: 0, disabled: 0, errors: 0 },
    warnings: [],
    errors: [],
  })),
}))

/** The reload stub records itself in `events`. */
function recordReloads(): void {
  jest.mocked(reloadPlugins).mockImplementation(async () => {
    events.push('reload')
    return {
      kind: 'loaded',
      unreadFolders: [],
      stats: { total: 0, enabled: 0, disabled: 0, errors: 0 },
      warnings: [],
      errors: [],
    }
  })
}

import { importPluginConfigs } from '@/lib/import/quilltap-import/import-configuration'
import { pluginRegistry } from '@/lib/plugins/registry'
import { reloadPlugins } from '@/lib/plugins/loader'
import type { ExportedPluginConfig } from '@/lib/export/types'

interface Installed {
  capabilities: string[]
  enabled: boolean
}

/** The plugins installed here, by name. */
const installed = new Map<string, Installed>()

function archived(pluginName: string, config: Record<string, unknown>, enabled?: boolean): ExportedPluginConfig {
  return { pluginName, config, ...(enabled !== undefined ? { enabled } : {}) } as unknown as ExportedPluginConfig
}

beforeEach(() => {
  jest.clearAllMocks()
  stored.clear()
  events.length = 0
  failingSwitchOff.clear()
  recordReloads()
  installed.clear()
  installed.set('qtap-plugin-fetcher', { capabilities: ['TOOL_PROVIDER'], enabled: true })
  installed.set('qtap-plugin-chatty', { capabilities: ['LLM_PROVIDER'], enabled: true })
  installed.set('qtap-plugin-quiet', { capabilities: ['LLM_PROVIDER'], enabled: false })
  jest.mocked(pluginRegistry.get).mockImplementation(
    (name: string) => installed.get(name) as never,
  )
})

describe('an import never switches a plugin on', () => {
  it('leaves a plugin saved as off switched off when the archive has it on', async () => {
    stored.set('qtap-plugin-chatty', { pluginName: 'qtap-plugin-chatty', config: { region: 'north' }, enabled: false })
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-chatty', { region: 'south' }, true)], warnings)

    expect(stored.get('qtap-plugin-chatty')).toEqual({
      pluginName: 'qtap-plugin-chatty',
      config: { region: 'south' },
      enabled: false,
    })
  })

  it('does not save "on" for a plugin with no saved choice', async () => {
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-quiet', { region: 'south' }, true)], warnings)

    expect(stored.get('qtap-plugin-quiet')?.enabled).toBeUndefined()
    expect(stored.get('qtap-plugin-quiet')?.config).toEqual({ region: 'south' })
  })

  it('still switches a plugin off when the archive has it off, at once', async () => {
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-chatty', {}, false)], warnings)

    expect(stored.get('qtap-plugin-chatty')?.enabled).toBe(false)
    expect(reloadPlugins).toHaveBeenCalledTimes(1)
  })
})

describe('an import that changes a tool plugin\'s settings', () => {
  it('leaves the plugin switched off, reloads, and warns naming it', async () => {
    stored.set('qtap-plugin-fetcher', { pluginName: 'qtap-plugin-fetcher', config: { allow: 'a.example' } })
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-fetcher', { allow: 'b.example' }, true)], warnings)

    expect(stored.get('qtap-plugin-fetcher')).toEqual({
      pluginName: 'qtap-plugin-fetcher',
      config: { allow: 'b.example' },
      enabled: false,
    })
    expect(reloadPlugins).toHaveBeenCalledTimes(1)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('qtap-plugin-fetcher')
    expect(warnings[0]).toMatch(/switched off/i)
    expect(warnings[0]).toMatch(/Settings → Plugins/)
  })

  it('treats a plugin that is not installed here as one that provides tools', async () => {
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-elsewhere', { endpoint: 'https://x.example' })], warnings)

    expect(stored.get('qtap-plugin-elsewhere')?.enabled).toBe(false)
    expect(warnings.some((w) => w.includes('qtap-plugin-elsewhere') && /switched off/i.test(w))).toBe(true)
  })

  it('switches nothing when the merge changes nothing', async () => {
    stored.set('qtap-plugin-fetcher', { pluginName: 'qtap-plugin-fetcher', config: { allow: 'a.example', depth: 2 } })
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-fetcher', { allow: 'a.example' }, true)], warnings)

    expect(stored.get('qtap-plugin-fetcher')?.enabled).toBeUndefined()
    expect(reloadPlugins).not.toHaveBeenCalled()
    expect(warnings).toEqual([])
  })

  it('switches nothing for empty imported settings', async () => {
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-fetcher', {})], warnings)

    expect(stored.get('qtap-plugin-fetcher')?.enabled).toBeUndefined()
    expect(reloadPlugins).not.toHaveBeenCalled()
  })
})

describe('other plugins', () => {
  it('merge their settings as before and keep their switch', async () => {
    stored.set('qtap-plugin-chatty', { pluginName: 'qtap-plugin-chatty', config: { region: 'north', secret: 'kept' } })
    const warnings: string[] = []

    const counts = await importPluginConfigs([archived('qtap-plugin-chatty', { region: 'south' })], warnings)

    expect(counts).toEqual({ imported: 1, skipped: 0 })
    expect(stored.get('qtap-plugin-chatty')).toEqual({
      pluginName: 'qtap-plugin-chatty',
      config: { region: 'south', secret: 'kept' },
    })
    expect(reloadPlugins).not.toHaveBeenCalled()
    expect(warnings).toEqual([])
  })
})

describe('the order of an import\'s writes', () => {
  it('switches a tool plugin off, and reloads, before it writes any settings', async () => {
    stored.set('qtap-plugin-fetcher', { pluginName: 'qtap-plugin-fetcher', config: { allow: 'a.example' } })
    const warnings: string[] = []

    await importPluginConfigs(
      [
        archived('qtap-plugin-chatty', { region: 'south' }),
        archived('qtap-plugin-fetcher', { allow: 'b.example' }),
      ],
      warnings,
    )

    expect(events).toEqual(['off:qtap-plugin-fetcher', 'reload', 'settings:qtap-plugin-chatty', 'settings:qtap-plugin-fetcher'])
  })

  it('leaves the settings unwritten, counts it skipped and says so, when the switch-off fails', async () => {
    stored.set('qtap-plugin-fetcher', { pluginName: 'qtap-plugin-fetcher', config: { allow: 'a.example' } })
    failingSwitchOff.add('qtap-plugin-fetcher')
    const warnings: string[] = []

    const counts = await importPluginConfigs([archived('qtap-plugin-fetcher', { allow: 'b.example' })], warnings)

    expect(counts).toEqual({ imported: 0, skipped: 1 })
    expect(stored.get('qtap-plugin-fetcher')?.config).toEqual({ allow: 'a.example' })
    expect(events).not.toContain('settings:qtap-plugin-fetcher')
    expect(warnings.some((w) => w.includes('qtap-plugin-fetcher') && /not imported/i.test(w) && /could not be switched off/i.test(w))).toBe(true)
  })

  it('adds a warning when reloading plugins returns a failed result (S15.P7)', async () => {
    jest.mocked(reloadPlugins).mockResolvedValueOnce({
      kind: 'failed',
      stats: { total: 0, enabled: 0, disabled: 0, errors: 1 },
      warnings: [],
      errors: [{ plugin: 'system', error: 'registry exploded' }],
    })
    const warnings: string[] = []

    await importPluginConfigs([archived('qtap-plugin-chatty', {}, false)], warnings)

    expect(reloadPlugins).toHaveBeenCalledTimes(1)
    expect(warnings.some((w) => /could not be reloaded/i.test(w))).toBe(true)
  })
});

