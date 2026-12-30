/**
 * Which providers run models on the user's own hardware — the source of the
 * provider catalogue's `runsLocally` fact, and of `isLocalProvider`
 * (`lib/llm/local-providers.ts`), which reads the catalogue's fact through
 * here.
 *
 * The answer is the plugin manifest's `providerConfig.runsLocally`: a
 * provider is local when the manifest of an installed plugin that the plugin
 * scan read names it (`providerConfig.providerName`) and declares
 * `runsLocally: true`. It is the manifest's own statement of where its models
 * run, so it holds whether the plugin is switched on or off, whether the site
 * configuration leaves it out, and whether its code loaded; only a plugin
 * that is uninstalled (or whose manifest cannot be read) stops being local.
 * Names are compared ignoring case.
 *
 * The plugin registry (`lib/plugins/registry.ts`) tells this module the names
 * at every scan ({@link setLocalProviders}) and clears them when it is reset;
 * the loader hands the names over through `noteLocalProviders` right after the
 * scan, before later load steps (such as reading saved on/off choices) can
 * fail, so the names still hold after a load that fails. Before the first scan
 * no provider is local. This module imports nothing that
 * leads back to a registry, so the modules that ask before the catalogue can
 * be reached (the output ceiling, which the provider registry wraps around
 * every text provider) get the same answer as the catalogue.
 *
 * @module plugins/provider-locality
 */

import { processSingleton } from '@/lib/utils/process-singleton'

interface LocalityState {
  /** The upper-cased names of the providers whose manifest declares `runsLocally`. */
  names: ReadonlySet<string>
}

const state = processSingleton<LocalityState>('plugins.providerLocality', () => ({
  names: new Set<string>(),
}))

/**
 * Replace the set of local providers with these names: the provider names of
 * every scanned plugin manifest that declares `runsLocally: true`. Called by
 * the plugin registry at each scan, and with none when it is reset.
 */
export function setLocalProviders(names: Iterable<string>): void {
  const next = new Set<string>()
  for (const name of names) {
    if (name) next.add(name.toUpperCase())
  }
  state.names = next
}

/** The providers that run locally now, upper-cased (for logs and tests). */
export function listLocalProviders(): string[] {
  return [...state.names]
}

/** True when the provider runs models on the user's own hardware. */
export function providerRunsLocally(provider: string | null | undefined): boolean {
  return !!provider && state.names.has(provider.toUpperCase())
}
