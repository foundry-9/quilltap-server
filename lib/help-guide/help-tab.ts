/**
 * Which of the Help dialog's two tabs was in front, kept for as long as the
 * browser tab lives. Shared by the React and Angular help dialogs.
 *
 * @module lib/help-guide/help-tab
 */

export type HelpTab = 'guide' | 'ask'

export function getInitialTab(): HelpTab {
  try {
    const stored = sessionStorage.getItem('quilltap:help-tab')
    if (stored === 'guide' || stored === 'ask') return stored
  } catch { /* SSR or storage unavailable */ }
  return 'guide'
}

export function rememberTab(tab: HelpTab): void {
  try { sessionStorage.setItem('quilltap:help-tab', tab) } catch { /* ignore */ }
}
