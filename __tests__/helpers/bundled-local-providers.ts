/**
 * Which bundled providers run locally, as the plugin scan reads it: the
 * `providerConfig.providerName` of every bundled manifest
 * (`plugins/dist/<dir>/manifest.json`) whose `providerConfig.runsLocally` is
 * true. Since profile-kernel Phase 13 the host keeps no list of its own; the
 * plugin registry hands these names to `lib/plugins/provider-locality.ts` at
 * each scan. A test that asks `isLocalProvider` (directly or through a
 * reader) without scanning plugins sets the answer up from here, as the scan
 * would with the bundled plugins installed.
 */

import fs from 'fs'
import path from 'path'
import { setLocalProviders } from '@/lib/plugins/provider-locality'
import { MOVED_BUNDLED_PLUGINS } from './moved-bundled-plugins'

const PLUGIN_DIST = path.join(process.cwd(), 'plugins', 'dist')

/** The provider names the bundled manifests declare local. */
export function bundledLocalProviderNames(): string[] {
  const names: string[] = []
  for (const dir of MOVED_BUNDLED_PLUGINS) {
    const manifestPath = path.join(PLUGIN_DIST, dir, 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
      providerConfig?: { providerName?: string; runsLocally?: boolean }
    }
    const config = manifest.providerConfig
    if (config?.runsLocally === true && config.providerName) names.push(config.providerName)
  }
  return names
}

/** Tell the locality module what a scan of the bundled plugins would. */
export function scanBundledLocalProviders(): void {
  setLocalProviders(bundledLocalProviderNames())
}
