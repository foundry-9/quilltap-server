import type { Provider } from '@angular/core';

import { NavPanelViews } from '../../workspace/doors';

/**
 * The contents of the rail's Theme and Quick-hide panels, for the shell's
 * `NavPanelViews` door. Each is its own chunk, fetched when the panel opens.
 */
export function provideNavPanels(): Provider {
  const panels: NavPanelViews = {
    views: {
      themes: () => import('./nav-theme-panel').then((m) => m.NavThemePanel),
      'quick-hide': () => import('./nav-quick-hide-panel').then((m) => m.NavQuickHidePanel),
    },
  };
  return { provide: NavPanelViews, useValue: panels };
}
