import { Injectable, InjectionToken, effect, inject, untracked } from '@angular/core';

import { settingsCardHref } from '@/lib/settings/hrefs';
import { THEME_FALLBACK_ACTION_LABEL, THEME_FALLBACK_NOTICE_MS } from '@/lib/ui/theme/fallback-notice';

import { PageNavigator } from '../startup/page-navigator';
import { ToastService } from '../ui/toast.service';
import { ThemeService } from './theme.service';

/**
 * How the fallback notice's "Open settings" action opens an address. The
 * default loads it as a page; the workspace (row A6) provides its own, which
 * opens the Settings tab in place, as React's `useWorkspaceNavigate` does.
 */
export const THEME_SETTINGS_OPENER = new InjectionToken<(href: string) => void>('THEME_SETTINGS_OPENER', {
  providedIn: 'root',
  factory: () => {
    const navigator = inject(PageNavigator);
    return (href: string) => navigator.go(href);
  },
});

/**
 * Shows the "your theme could not be worn" warning with an "Open settings"
 * action that opens the Appearance card. The port of `ThemeFallbackNotice`
 * (`components/providers/theme/ThemeFallbackNotice.tsx`).
 *
 * The theme service only holds the notice; this service, started by injecting
 * it once at the app's root, shows it and marks it shown. Its words, its stay
 * and the action's label are `lib/ui/theme/fallback-notice.ts`, shared with
 * React.
 */
@Injectable({ providedIn: 'root' })
export class ThemeFallbackNotifier {
  private readonly theme = inject(ThemeService);
  private readonly toast = inject(ToastService);
  private readonly open = inject(THEME_SETTINGS_OPENER);

  constructor() {
    effect(() => {
      const notice = this.theme.fallbackNotice();
      if (!notice) return;
      untracked(() => {
        this.toast.warning(notice, {
          duration: THEME_FALLBACK_NOTICE_MS,
          action: { label: THEME_FALLBACK_ACTION_LABEL, onClick: () => this.open(settingsCardHref('appearance')) },
        });
        this.theme.clearFallbackNotice();
      });
    });
  }
}
