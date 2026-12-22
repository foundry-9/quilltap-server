/**
 * The notice that the preferred theme could not be worn and the default
 * stands in: its words, and the rule that it is said once per browser, per
 * theme. Shared by React's theme provider and the Angular app's theme service
 * (5.0 port).
 *
 * @module lib/ui/theme/fallback-notice
 */

import type { RefusedTheme } from '@/lib/themes/refused';

/** How long the notice stays: longer than a plain warning, it explains itself. */
export const THEME_FALLBACK_NOTICE_MS = 10000

/** The notice's one action. */
export const THEME_FALLBACK_ACTION_LABEL = 'Open settings'

/** What the operator is told when a theme preference could not be saved. */
export const THEME_PREFERENCE_SAVE_FAILED =
  'The gentleman at the ledger declined to note your preference; it will not outlast this visit.'

/** The notice shown when the preferred theme is not registered. */
export function fallbackNotice(themeId: string, refused: RefusedTheme | undefined): string {
  if (refused) return `${refused.message} Quilltap has returned to its Default attire for the present.`;
  return `The theme “${themeId}” could not be found in the wardrobe, so Quilltap has returned to its Default attire for the present.`;
}

export const FALLBACK_NOTICE_KEY = 'quilltap.themeFallbackNoticed';

/**
 * Say once (per browser, per theme id) that the preferred theme could not be
 * worn: returns the notice to show, or null when it has been shown before.
 * Storage may be unavailable; then the notice simply shows each load.
 *
 * The provider only holds the notice; `ThemeFallbackNotice`, mounted inside
 * the workspace, shows it, because its "Open settings" action must open the
 * Settings tab in place, and this provider sits above the workspace.
 */
export function fallbackNoticeOnce(themeId: string, refused: RefusedTheme | undefined): string | null {
  let seen: string[] = [];
  try {
    seen = JSON.parse(window.localStorage.getItem(FALLBACK_NOTICE_KEY) || '[]');
    if (!Array.isArray(seen)) seen = [];
  } catch {
    seen = [];
  }
  if (seen.includes(themeId)) return null;
  try {
    window.localStorage.setItem(FALLBACK_NOTICE_KEY, JSON.stringify([...seen, themeId]));
  } catch {
    // Storage unavailable: the notice shows again next time.
  }
  return fallbackNotice(themeId, refused);
}
