'use client'

import { useEffect } from 'react'
import { showInfoToast } from '@/lib/toast'
import { createStartupNotifier } from './startup-notices'

/** Matches PluginUpdateInfo from lib/plugins/version-checker.ts */
interface PluginUpdateInfo {
  packageName: string
  currentVersion: string
  latestVersion: string
  isNonBreaking: boolean
  needsQuilltapVersion?: string
}

/** Matches PluginUpdateCheck from lib/plugins/version-checker.ts */
interface PluginUpdateCheck {
  checkedAt: string
  available: PluginUpdateInfo[]
  needsNewerQuilltap: PluginUpdateInfo[]
}

interface UpdateCheckResponse {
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
const RECHECK_DELAY_MS = 15000
/** Give up looking after this many further reads. */
const MAX_RECHECKS = 8

let recheckCount = 0

/** The one toast: how many updates there are, and where to install them. */
function pluginUpdateNotice(count: number): string {
  const parcel = count === 1 ? 'A plugin update has' : `${count} plugin updates have`
  return `${parcel} arrived by the evening post. Settings › Plugins › Upgrades, at your leisure.`
}

const notifyPluginUpdates = createStartupNotifier<UpdateCheckResponse>({
  initialDelayMs: 1000,
  url: '/api/v1/system/plugins?action=upgrades',
  markNotifiedUrl: '/api/v1/system/plugins?action=mark-upgrades-notified',
  label: 'plugin updates',
  toNotices: (data) => {
    if (!data.success) {
      console.error('Error response from the plugin update check', { error: data.error })
      return null
    }

    // The check has not finished yet: look again shortly.
    if (!data.ready || data.pending) {
      if (recheckCount < MAX_RECHECKS) {
        recheckCount++
        setTimeout(() => {
          void notifyPluginUpdates()
        }, RECHECK_DELAY_MS)
      }
      return null
    }

    if (!data.notify || !data.check) return null

    const count = data.check.available.length
    return [() => showInfoToast(pluginUpdateNotice(count), 8000)]
  },
})

/**
 * Says once, after startup, that plugin updates are waiting. Startup only
 * checks for updates; it installs nothing. The user installs them from
 * Settings > Plugins > Upgrades.
 *
 * This component:
 * 1. Reads GET /api/v1/system/plugins?action=upgrades shortly after mount, and
 *    again while the background check is still running
 * 2. If there are installable updates not yet announced, shows one toast
 * 3. Marks the notice as shown so a refresh does not repeat it
 */
export function PluginUpgradeNotifier() {
  useEffect(() => {
    void notifyPluginUpdates()
  }, [])

  // Component doesn't render anything
  return null
}
