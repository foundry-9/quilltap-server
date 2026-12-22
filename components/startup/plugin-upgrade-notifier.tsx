'use client'

import { useEffect } from 'react'
import { showInfoToast } from '@/lib/toast'
import { createStartupNotifier } from './startup-notices'
// The response's shape, the timings and the notice's words live in
// `lib/ui/startup/startup-notices.ts`, which the Angular app shares (5.0 port).
import {
  MAX_RECHECKS,
  PLUGIN_UPGRADES_DELAY_MS,
  PLUGIN_UPGRADES_NOTIFIED_URL,
  PLUGIN_UPGRADES_URL,
  PLUGIN_UPGRADE_TOAST_MS,
  RECHECK_DELAY_MS,
  pluginUpdateNotice,
  type UpdateCheckResponse,
} from '@/lib/ui/startup/startup-notices'

let recheckCount = 0

const notifyPluginUpdates = createStartupNotifier<UpdateCheckResponse>({
  initialDelayMs: PLUGIN_UPGRADES_DELAY_MS,
  url: PLUGIN_UPGRADES_URL,
  markNotifiedUrl: PLUGIN_UPGRADES_NOTIFIED_URL,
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
    return [() => showInfoToast(pluginUpdateNotice(count), PLUGIN_UPGRADE_TOAST_MS)]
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
