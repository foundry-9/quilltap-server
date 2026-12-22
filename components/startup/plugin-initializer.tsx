'use client'

import { useEffect } from 'react'
// The request and its once-per-page guard live in
// `lib/ui/startup/plugin-initializer.ts`, which the Angular app shares (5.0 port).
import { initializePlugins } from '@/lib/ui/startup/plugin-initializer'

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
