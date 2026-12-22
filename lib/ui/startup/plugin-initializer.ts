/**
 * The browser's one-time ask that the server initialise its plugins. Shared
 * by React's `PluginInitializer` (`components/startup/plugin-initializer.tsx`)
 * and the Angular app's start-up gate (5.0 port).
 *
 * @module lib/ui/startup/plugin-initializer
 */

import { getErrorMessage } from '@/lib/error-utils'

/**
 * Client-side function to trigger plugin initialization
 * This function is idempotent - it will only trigger initialization once per session
 */
let initializationTriggered = false

export async function initializePlugins(): Promise<void> {
  // Prevent multiple triggers
  if (initializationTriggered) {
    return
  }

  initializationTriggered = true

  try {
    const response = await fetch('/api/v1/system/plugins?action=initialize', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
    })

    if (!response.ok) {
      console.error('Failed to initialize plugins', { error: response.statusText })
      return
    }

    const result = await response.json()

    if (result.success) {
      const stats = result.result.stats

      if (stats.enabled > 0) {
        console.info(
          `✓ Plugin system initialized: ${stats.enabled} enabled, ${stats.disabled} disabled, ${stats.errors} errors`
        )
      } else {
        console.info('✓ Plugin system initialized: no plugins enabled')
      }

      // Log warnings
      if (result.result.warnings?.length > 0) {
        console.warn(
          `⚠ Plugin initialization warnings (${result.result.warnings.length}):`,
          { warnings: result.result.warnings }
        )
      }

      // Log errors
      if (result.result.errors?.length > 0) {
        console.error(
          `✗ Plugin initialization errors (${result.result.errors.length}):`,
          { errors: result.result.errors }
        )
      }
    } else {
      console.error('Plugin initialization failed', { error: result.error })
    }
  } catch (error) {
    console.error('Error initializing plugins', { error: getErrorMessage(error) })
  }
}
