import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, type Routes } from '@angular/router';

import { ProfileSetupPage } from '../startup/first-run/profile-setup-page';
import { ProviderSetupPage } from '../startup/first-run/provider-setup-page';
import { QuickSetupPage } from '../startup/first-run/quick-setup-page';
import { PageNavigator } from '../startup/page-navigator';
import { SetupPage } from '../startup/setup-page';
import { gatePageFor } from '../startup/startup-gate';
import { UnlockPage } from '../startup/unlock-page';
import { THEME_SETTINGS_OPENER } from '../theme/theme-fallback-notifier';
import { isStartupPagePath, provideThemeSettingsOpener, startupRoutes } from './startup-routes';

@Component({ selector: 'qt-test-page', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Page {}

/** Start-up's routes with their guards, each page replaced by an empty one (the gate draws the real ones, not the outlet). */
const routes: Routes = [
  ...startupRoutes.map((route) => ({ ...route, component: Page })),
  { path: 'workspace', component: Page },
  { path: 'settings', redirectTo: 'workspace' },
  { path: '**', redirectTo: 'workspace' },
];

describe('start-up\'s pages as routes', () => {
  let router: Router;
  let navigator: { path: string; pathAndSearch: string; go: ReturnType<typeof vi.fn>; reload: ReturnType<typeof vi.fn> };

  function configure(path = '/') {
    navigator = { path, pathAndSearch: path, go: vi.fn(), reload: vi.fn() };
    TestBed.configureTestingModule({
      providers: [provideRouter(routes), { provide: PageNavigator, useValue: navigator }, provideThemeSettingsOpener()],
    });
    router = TestBed.inject(Router);
  }

  it('names each page at the address it answers', () => {
    const named = startupRoutes.filter((route) => route.path).map((route) => [route.path, route.component]);
    expect(named).toEqual([
      ['setup', SetupPage],
      ['setup/profile', ProfileSetupPage],
      ['setup/quick', QuickSetupPage],
      ['setup/providers', ProviderSetupPage],
      ['unlock', UnlockPage],
    ]);
  });

  it.each(['/setup', '/setup/profile', '/setup/quick', '/setup/providers', '/unlock', '/setup/anything-else'])(
    'leaves %s alone when the document was loaded with it: the gate is drawing that page',
    async (address) => {
      configure(address);
      await router.navigateByUrl(address);
      expect(router.url).toBe(address);
      expect(navigator.go).not.toHaveBeenCalled();
      // The router and the gate agree that it is a start-up page.
      expect(gatePageFor(address)).not.toBeNull();
      expect(isStartupPagePath(address)).toBe(true);
    },
  );

  it('keeps the address\'s query, which the unlock page reads', async () => {
    configure('/unlock');
    await router.navigateByUrl('/unlock?returnUrl=%2Fworkspace%3Fopen%3Dabout');
    expect(router.url).toBe('/unlock?returnUrl=%2Fworkspace%3Fopen%3Dabout');
  });

  it.each(['/unlock', '/setup', '/setup/providers', '/setup/quick?from=settings'])(
    'turns a later move to %s into a full page load, and does not move the router',
    async (address) => {
      configure();
      await router.navigateByUrl('/workspace');
      await router.navigateByUrl(address);
      expect(navigator.go).toHaveBeenCalledExactlyOnceWith(address);
      expect(router.url).toBe('/workspace');
    },
  );

  it('does not take an address that only begins like one of them', async () => {
    configure();
    await router.navigateByUrl('/unlocked');
    expect(router.url).toBe('/workspace');
    expect(isStartupPagePath('/unlocked')).toBe(false);
    expect(isStartupPagePath('/workspace')).toBe(false);
  });

  describe('the theme\'s "Open settings" action', () => {
    it('opens the address through the router, in place, when the app is showing', async () => {
      configure('/workspace');
      await router.navigateByUrl('/workspace');
      TestBed.inject(THEME_SETTINGS_OPENER)('/settings?tab=appearance');
      await vi.waitFor(() => expect(router.navigated && router.url).toBe('/workspace'));
      expect(navigator.go).not.toHaveBeenCalled();
    });

    it('loads the address as a page from a start-up page, where there is no workspace', () => {
      configure('/unlock');
      TestBed.inject(THEME_SETTINGS_OPENER)('/settings?tab=appearance');
      expect(navigator.go).toHaveBeenCalledExactlyOnceWith('/settings?tab=appearance');
    });
  });
});
