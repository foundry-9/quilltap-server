'use client'

/**
 * ThemeFallbackNotice — shows the "your theme could not be worn" warning with
 * an "Open settings" action that opens the Appearance card.
 *
 * The theme provider sits above the workspace, so it only holds the notice;
 * this renderless component, mounted inside the workspace providers, shows it,
 * because `useWorkspaceNavigate` needs the workspace to open the Settings tab
 * in place instead of a route change that would tear down a streaming Salon.
 *
 * @module components/providers/theme/ThemeFallbackNotice
 */

import { useEffect } from 'react'
import { useTheme } from './useTheme'
import { useWorkspaceNavigate } from '@/components/workspace/useWorkspaceNavigate'
import { settingsCardHref } from '@/lib/settings/hrefs'
import { showWarningToast } from '@/lib/toast'

/** How long the notice stays: longer than a plain warning, it explains itself. */
export const THEME_FALLBACK_NOTICE_MS = 10000

export function ThemeFallbackNotice() {
  const { fallbackNotice, clearFallbackNotice } = useTheme()
  const navigate = useWorkspaceNavigate()

  useEffect(() => {
    if (!fallbackNotice) return
    showWarningToast(fallbackNotice, {
      duration: THEME_FALLBACK_NOTICE_MS,
      action: { label: 'Open settings', onClick: () => navigate(settingsCardHref('appearance')) },
    })
    clearFallbackNotice()
  }, [fallbackNotice, clearFallbackNotice, navigate])

  return null
}
