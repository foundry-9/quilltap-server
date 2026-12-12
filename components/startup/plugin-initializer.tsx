'use client'

import { useEffect } from 'react'
import { getErrorMessage } from '@/lib/error-utils'

/**
 * Component that triggers plugin initialization on mount
 * This should be included once in the root layout
 */
export function PluginInitializer() {
  useEffect(() => {
    // Trigger plugin initialization when component mounts (on app startup)
    initializePlugins()
  }, [])

  // This component doesn't render anything
  return null
}

/**
 * Client-side function to trigger plugin initialization
 * This function is idempotent - it will only trigger initialization once per session
 */
let initializationTriggered = false

async function initializePlugins(): Promise<void> {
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
