'use client'

import { useEffect } from 'react'
import { showWarningToast } from '@/lib/toast'
import { createStartupNotifier } from './startup-notices'
// The response's shape, the timings and the rule for what to show live in
// `lib/ui/startup/startup-notices.ts`, which the Angular app shares (5.0 port).
import {
  MIGRATION_WARNINGS_DELAY_MS,
  MIGRATION_WARNINGS_URL,
  MIGRATION_WARNING_TOAST_MS,
  migrationWarningsToShow,
  type MigrationWarningsResponse,
} from '@/lib/ui/startup/startup-notices'

const notifyMigrationWarnings = createStartupNotifier<MigrationWarningsResponse>({
  initialDelayMs: MIGRATION_WARNINGS_DELAY_MS,
  url: MIGRATION_WARNINGS_URL,
  markNotifiedUrl: MIGRATION_WARNINGS_URL,
  label: 'migration warnings',
  toNotices: (data) =>
    migrationWarningsToShow(data)?.map((warning) => () => showWarningToast(warning, MIGRATION_WARNING_TOAST_MS)) ?? null,
})

/**
 * Component that shows toast notifications for migration warnings generated during startup.
 *
 * This component:
 * 1. Reads the /api/v1/system/migration-warnings endpoint once, shortly after mount
 * 2. If there are un-notified warnings, shows sequential warning toasts
 * 3. Marks warnings as notified via POST to prevent re-notification on page refresh
 */
export function MigrationWarningNotifier() {
  useEffect(() => {
    void notifyMigrationWarnings()
  }, [])

  // Component doesn't render anything
  return null
}
