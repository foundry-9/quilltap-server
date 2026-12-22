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
import { THEME_FALLBACK_ACTION_LABEL, THEME_FALLBACK_NOTICE_MS } from '@/lib/ui/theme/fallback-notice'

// The notice's stay and its action's label live in
// `lib/ui/theme/fallback-notice.ts`, which the Angular app shares (5.0 port).
export { THEME_FALLBACK_NOTICE_MS }

export function ThemeFallbackNotice() {
  const { fallbackNotice, clearFallbackNotice } = useTheme()
  const navigate = useWorkspaceNavigate()

  useEffect(() => {
    if (!fallbackNotice) return
    showWarningToast(fallbackNotice, {
      duration: THEME_FALLBACK_NOTICE_MS,
      action: { label: THEME_FALLBACK_ACTION_LABEL, onClick: () => navigate(settingsCardHref('appearance')) },
    })
    clearFallbackNotice()
  }, [fallbackNotice, clearFallbackNotice, navigate])

  return null
}
