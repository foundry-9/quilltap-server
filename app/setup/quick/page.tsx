'use client'

import { QuickSetup } from '@/components/setup-wizard/QuickSetup'

/**
 * First-run Quick Setup page: the one-page alternative to the profile screen
 * and the provider wizard, reached from the profile screen.
 */
export default function QuickSetupPage() {
  return (
    <QuickSetup
      firstRunStep={3}
      onComplete={() => {
        // Full page load to re-initialize session provider and all client state
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full page load wanted to re-initialize the session provider and all client state after first-run setup
        window.location.href = '/'
      }}
    />
  )
}
