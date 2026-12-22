import { inject, type Provider } from '@angular/core';
import { Router, type CanActivateFn, type Route, type Routes, type UrlMatcher } from '@angular/router';

import { ProfileSetupPage } from '../startup/first-run/profile-setup-page';
import { ProviderSetupPage } from '../startup/first-run/provider-setup-page';
import { QuickSetupPage } from '../startup/first-run/quick-setup-page';
import { PageNavigator, isSetupPath, isUnlockPath } from '../startup/page-navigator';
import { SetupPage } from '../startup/setup-page';
import { gatePageFor } from '../startup/startup-gate';
import { UnlockPage } from '../startup/unlock-page';
import { THEME_SETTINGS_OPENER } from '../theme/theme-fallback-notifier';

/**
 * Where start-up (phase A5) meets the router (phase A6).
 *
 * Start-up's pages (`/setup`, `/setup/profile`, `/setup/quick`,
 * `/setup/providers`, `/unlock`) are routes, so the router knows the
 * addresses and leaves them alone: without a route each would fall to the
 * catch-all and be rewritten to Home under the page the gate is showing.
 *
 * **Every move to one of them stays a full page load.** The start-up gate
 * chooses its page from the address the document was loaded with, once, and
 * draws it in the app's place, outside the router's outlet (which does not
 * exist while a start-up page shows). So:
 *
 * - On the document's first navigation the guard lets the route stand: the
 *   gate is already drawing that page.
 * - A later navigation to one of them (a link or code inside the open app)
 *   is turned into a page load by the guard, through start-up's own
 *   `PageNavigator`. The page then starts from nothing, as React's does: a
 *   lock must discard what is in memory, and a database just unlocked or set
 *   up needs a fresh session and empty caches. The loads that follow unlock
 *   and first run are start-up's own (`PageNavigator.go`) and are untouched.
 *
 * The routes name each page's component for the record; the outlet never
 * draws one.
 */
export const loadedAsPage: CanActivateFn = (_route, state) => {
  // The first navigation is the document's own load.
  if (!inject(Router).navigated) return true;
  inject(PageNavigator).go(state.url);
  return false;
};

/**
 * Any other address under `/setup`: the gate shows the key page for it
 * (`gatePageFor`), which sends the visitor on to the step still owed. The
 * test is start-up's own (`isSetupPath`), so the two cannot disagree.
 */
const otherSetupAddress: UrlMatcher = (segments) =>
  isSetupPath(`/${segments.map((segment) => segment.path).join('/')}`) ? { consumed: segments } : null;

const page = (path: string, component: Route['component']): Route => ({ path, component, canActivate: [loadedAsPage] });

/** Start-up's pages, at the addresses they answer. They go above the workspace's redirects. */
export const startupRoutes: Routes = [
  page('setup', SetupPage),
  page('setup/profile', ProfileSetupPage),
  page('setup/quick', QuickSetupPage),
  page('setup/providers', ProviderSetupPage),
  page('unlock', UnlockPage),
  { matcher: otherSetupAddress, component: SetupPage, canActivate: [loadedAsPage] },
];

/** Whether `path` is one of start-up's pages. */
export function isStartupPagePath(path: string): boolean {
  return isSetupPath(path) || isUnlockPath(path);
}

/**
 * The theme's "Open settings" action (start-up's door, `THEME_SETTINGS_OPENER`)
 * opens the Settings tab in place: the router takes the address, its redirect
 * turns it into `/workspace?open=settings…`, and the workspace's address
 * reader opens the tab. On a start-up page there is no workspace to open it
 * in, so the address is loaded as a page, as start-up's default does.
 */
export function provideThemeSettingsOpener(): Provider {
  return {
    provide: THEME_SETTINGS_OPENER,
    useFactory: () => {
      const router = inject(Router);
      const navigator = inject(PageNavigator);
      return (href: string) => {
        if (gatePageFor(navigator.path)) navigator.go(href);
        else void router.navigateByUrl(href);
      };
    },
  };
}
