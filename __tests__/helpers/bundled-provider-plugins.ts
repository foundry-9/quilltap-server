/**
 * The bundled provider plugins as the registries hold them in production: each
 * plugin's built `plugins/dist/<dir>/index.js`, read through jest's module map
 * (which lends `@quilltap/plugin-sdk` the way the host does). Tests that need
 * the real provider facts — the catalogue, `GET /api/v1/providers`, the
 * attachment declarations — fill the real registries from here.
 *
 * Node artefacts: use from a `@jest-environment node` file.
 */

import fs from 'fs'
import path from 'path'
import type { ProviderPlugin, SearchProviderPlugin } from '@quilltap/plugin-sdk'
import { MOVED_BUNDLED_PLUGINS } from './moved-bundled-plugins'

const PLUGIN_DIST = path.join(process.cwd(), 'plugins', 'dist')

export interface BundledProviderPlugins {
  /** Plugins with a text, image or embedding part (the provider registry's). */
  providers: ProviderPlugin[]
  /** Web-search plugins (the search provider registry's). */
  searchProviders: SearchProviderPlugin[]
  /** Every bundled plugin directory read, provider or not (all seventeen). */
  directories: string[]
}

/** Load every bundled plugin's build and sort the providers by registry. */
export function loadBundledProviderPlugins(): BundledProviderPlugins {
  const providers: ProviderPlugin[] = []
  const searchProviders: SearchProviderPlugin[] = []
  const directories: string[] = []
  for (const dir of MOVED_BUNDLED_PLUGINS) {
    const entry = path.join(PLUGIN_DIST, dir, 'index.js')
    if (!fs.existsSync(entry)) throw new Error(`bundled plugin ${dir} is not built (${entry})`)
    directories.push(dir)
    const loaded = jest.requireActual(entry) as Record<string, unknown>
    const exported = loaded as { default?: unknown; plugin?: unknown }
    const plugin = (exported.default ?? exported.plugin ?? loaded) as Record<string, unknown>
    const metadata = plugin.metadata as { providerName?: string } | undefined
    if (!metadata?.providerName) continue
    if (typeof plugin.executeSearch === 'function') {
      searchProviders.push(plugin as unknown as SearchProviderPlugin)
    } else if (plugin.text || plugin.image || plugin.embedding) {
      providers.push(plugin as unknown as ProviderPlugin)
    }
  }
  return { providers, searchProviders, directories }
}
