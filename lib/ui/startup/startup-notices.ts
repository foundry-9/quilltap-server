import { getErrorMessage } from '@/lib/error-utils';

/**
 * One-shot startup notices: read what the server recorded during startup
 * (plugin upgrades, migration warnings), show each as a toast in turn, then
 * tell the server they have been shown so a refresh does not repeat them.
 *
 * The read happens once per page load, after a short delay so the page can
 * render first. When the server is not ready yet, or has nothing to report,
 * nothing is shown and nothing is marked.
 *
 * Shared by React's notifiers (`components/startup/`) and the Angular app's
 * (5.0 port).
 *
 * @module lib/ui/startup/startup-notices
 */

/** Delay between toast notifications in milliseconds */
const TOAST_DELAY_MS = 3000

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export interface StartupNoticesConfig<TResponse> {
  /** Wait this long after mount before reading */
  initialDelayMs: number
  /** GET endpoint that reports the notices */
  url: string
  /** POST endpoint that marks them shown */
  markNotifiedUrl: string
  /** Console context for a failed read or an unexpected error */
  label: string
  /**
   * Turn the response into the toasts to show, in order — or null when there
   * is nothing to show (not ready, no notices, or an error the reader logged).
   */
  toNotices: (data: TResponse) => Array<() => void> | null
}

/**
 * Build the notifier for one kind of startup notice. Each notifier guards
 * itself against running twice at once (a remount during the delay).
 */
export function createStartupNotifier<TResponse>(config: StartupNoticesConfig<TResponse>): () => Promise<void> {
  let inProgress = false

  return async function notify(): Promise<void> {
    if (inProgress) return
    inProgress = true

    try {
      await delay(config.initialDelayMs)

      const response = await fetch(config.url)
      if (!response.ok) {
        console.error(`Failed to fetch ${config.label}`, { status: response.status })
        return
      }

      const notices = config.toNotices((await response.json()) as TResponse)
      if (!notices || notices.length === 0) return

      for (let i = 0; i < notices.length; i++) {
        notices[i]()
        if (i < notices.length - 1) await delay(TOAST_DELAY_MS)
      }

      await fetch(config.markNotifiedUrl, { method: 'POST' })
    } catch (error) {
      console.error(`Error checking ${config.label}`, {
        error: getErrorMessage(error),
      })
    } finally {
      inProgress = false
    }
  }
}

// ============================================================================
// Migration warnings
// ============================================================================

/** The address the migration warnings are read from and marked shown at. */
export const MIGRATION_WARNINGS_URL = '/api/v1/system/migration-warnings'
/** How long after mount the warnings are read. */
export const MIGRATION_WARNINGS_DELAY_MS = 2000
/** How long each warning stays up. */
export const MIGRATION_WARNING_TOAST_MS = 15000

export interface MigrationWarningsResponse {
  success: boolean
  ready: boolean
  warnings: string[]
  message?: string
}

/** The warnings to show, or null when the server is not ready or has none. */
export function migrationWarningsToShow(data: MigrationWarningsResponse): string[] | null {
  // Server not ready yet, or no warnings to notify
  if (!data.success || !data.ready || data.warnings.length === 0) return null
  return data.warnings
}

// ============================================================================
// Plugin updates
// ============================================================================

export const PLUGIN_UPGRADES_URL = '/api/v1/system/plugins?action=upgrades'
export const PLUGIN_UPGRADES_NOTIFIED_URL = '/api/v1/system/plugins?action=mark-upgrades-notified'
/** How long after mount the update check is read. */
export const PLUGIN_UPGRADES_DELAY_MS = 1000
/** How long the update notice stays up. */
export const PLUGIN_UPGRADE_TOAST_MS = 8000

/** Matches PluginUpdateInfo from lib/plugins/version-checker.ts */
export interface PluginUpdateInfo {
  packageName: string
  currentVersion: string
  latestVersion: string
  isNonBreaking: boolean
  needsQuilltapVersion?: string
}

/** Matches PluginUpdateCheck from lib/plugins/version-checker.ts */
export interface PluginUpdateCheck {
  checkedAt: string
  available: PluginUpdateInfo[]
  needsNewerQuilltap: PluginUpdateInfo[]
}

export interface UpdateCheckResponse {
  success: boolean
  ready: boolean
  /** The startup check is still running */
  pending: boolean
  /** Installable updates the client has not been told about */
  notify: boolean
  check: PluginUpdateCheck | null
  message?: string
  error?: string
}

/** The startup check runs in the background; look again this often while it does. */
export const RECHECK_DELAY_MS = 15000
/** Give up looking after this many further reads. */
export const MAX_RECHECKS = 8

/** The one toast: how many updates there are, and where to install them. */
export function pluginUpdateNotice(count: number): string {
  const parcel = count === 1 ? 'A plugin update has' : `${count} plugin updates have`
  return `${parcel} arrived by the evening post. Settings › Plugins › Upgrades, at your leisure.`
}
