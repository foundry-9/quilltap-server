/**
 * The Plugins card's rows and rules: what the registry and the update check
 * answer, which offered version this Quilltap can install, and the words for an
 * install that would step backwards. Pure.
 *
 * @module lib/ui/plugins
 */

import { ApiFetchError } from '@/lib/query/fetcher'

export type PluginSource = 'included' | 'npm' | 'linked' | 'bundled' | 'site'
/**
 * Plugin upgrade information for the confirmation modal
 */
export interface PluginUpgrade {
  packageName: string
  currentVersion: string
  latestVersion: string
  isNonBreaking: boolean
  pluginTitle: string
  pluginDescription?: string
  homepage?: string
  repository?: string
  npmUrl: string
  changelogUrl?: string
  /** Set when this version needs a newer Quilltap: the plugin contract or SDK version it was built for */
  needsQuilltapVersion?: string
  /** Set when this version was built for an older plugin contract: why it will not load */
  builtForOlderContract?: string
  /** A newer version than this one that needs a newer Quilltap */
  newerNeedsQuilltap?: { version: string; needsQuilltapVersion: string }
}

export interface Plugin {
  name: string
  title: string
  version: string
  enabled: boolean
  capabilities: string[]
  path: string
  source: PluginSource
  packageName?: string
  hasConfigSchema?: boolean
  /** What a capability registry refused of this plugin (a tool named after a built-in one) */
  registryErrors?: string[]
  /** Why this switched-on plugin's module did not load (it provides nothing) */
  loadErrors?: string[]
}

/** A plugin found on disk that did not load: the scan refused it (an unstamped or incompatible build). */
export interface PluginLoadFailure {
  name: string
  error: string
  source?: PluginSource
  packageName?: string
}

/** A plugin the update check could not ask npm about (#587). */
export interface PluginUpdateCheckFailure {
  packageName: string
  pluginTitle: string
  currentVersion: string
  error: string
}

/** What `GET /api/v1/plugins?action=check-upgrades` answers. */
export interface UpdateCheckResponse {
  upgrades?: PluginUpgrade[]
  failed?: PluginUpdateCheckFailure[]
  lastChecked?: string
}

/**
 * Whether this Quilltap can install an offered version: not one that needs a
 * newer Quilltap, nor one built for (or missing) a contract stamp it refuses.
 * The tab's count, the stats and the Upgrade button all ask this (#577).
 */
export function isInstallableUpgrade(upgrade: PluginUpgrade): boolean {
  return !upgrade.needsQuilltapVersion && !upgrade.builtForOlderContract
}

/** What `POST /api/v1/plugins?action=install` (and `uninstall`) answers on success. */
export interface PackageActionResponse {
  message?: string
  /** An install with no version found the installed version already the newest (#576). */
  unchanged?: boolean
  plugin?: { version?: string }
}

/**
 * The House's word on a plain install the server declined because the newest
 * version it could install is older than the one already installed (409,
 * `WOULD_DOWNGRADE`, #576); null for any other failure.
 */
export function downgradeRefusalMessage(err: unknown, packageName: string): string | null {
  if (!(err instanceof ApiFetchError) || err.status !== 409) return null
  const details = (err.info as { details?: { code?: unknown; installedVersion?: unknown; newestVersion?: unknown } } | undefined)?.details
  if (!details || details.code !== 'WOULD_DOWNGRADE') return null
  return (
    `${packageName} ${String(details.installedVersion)} already graces the shelf, a newer edition than ${String(details.newestVersion)}, ` +
    'the finest this establishment can run. The House declines to step backwards unbidden, and not a cog was disturbed.'
  )
}

export interface NpmPlugin {
  name: string
  version: string
  description: string
  author?: string
  keywords?: string[]
  updated: string
  score: number
}

/**
 * Configuration field schema from plugin manifest
 */
export interface ConfigField {
  key: string
  label: string
  type: 'text' | 'number' | 'boolean' | 'select' | 'textarea' | 'password' | 'url' | 'email'
  default?: unknown
  required?: boolean
  description?: string
  options?: Array<{ label: string; value: unknown }>
  min?: number
  max?: number
  /** The value is a credential, or holds one: the form masks it as it does a `password` */
  secret?: boolean
}
