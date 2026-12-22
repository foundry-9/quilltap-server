import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter, type Routes } from '@angular/router';

import { routes } from './app.routes';
import { OLD_ROUTE_PATHS } from './workspace/old-routes.generated';

@Component({ selector: 'qt-test-page', changeDetection: ChangeDetectionStrategy.OnPush, template: '' })
class Page {}

/** The app's routes with each lazily loaded page replaced by an empty one. */
const withoutPages: Routes = routes.map((route) => {
  if (route.loadComponent) return { path: route.path, component: Page };
  // Start-up's pages are drawn by the gate, never by the outlet: keep the route and its guard.
  return route.component ? { ...route, component: Page } : route;
});

describe('the app\'s routes', () => {
  let router: Router;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter(withoutPages)] });
    router = TestBed.inject(Router);
  });

  const landsOn = async (address: string) => {
    await router.navigateByUrl(address);
    return router.url;
  };

  it('has two pages of its own, each loaded on demand: the workspace and the gallery', () => {
    const pages = routes.filter((route) => route.loadComponent).map((route) => route.path);
    expect(pages).toEqual(['workspace', 'gallery']);
    expect(routes.at(-1)?.path).toBe('**');
  });

  it('puts start-up\'s pages above the redirects, so none is rewritten to Home', async () => {
    const paths = routes.map((route) => route.path);
    for (const path of ['setup', 'setup/profile', 'setup/quick', 'setup/providers', 'unlock']) {
      expect(paths.indexOf(path), path).toBeGreaterThan(-1);
      expect(paths.indexOf(path), path).toBeLessThan(paths.indexOf('**'));
    }
    for (const address of ['/setup', '/setup/profile', '/setup/quick', '/setup/providers', '/unlock']) {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: [provideRouter(withoutPages)] });
      router = TestBed.inject(Router);
      expect(await landsOn(address), address).toBe(address);
    }
  });

  it('keeps the workspace\'s own address and its query', async () => {
    expect(await landsOn('/workspace?open=about')).toBe('/workspace?open=about');
    expect(await landsOn('/gallery')).toBe('/gallery');
  });

  it.each([
    ['/salon', '/workspace?open=salon-list'],
    ['/salon/chat-9', '/workspace?open=salon&chatId=chat-9'],
    ['/salon/chat-9?msg=message-5', '/workspace?open=salon&chatId=chat-9&msg=message-5'],
    ['/salon/new?characterId=char-1', '/workspace?open=new-chat&characterId=char-1'],
    ['/aurora/char-1/edit', '/workspace?open=character&characterId=char-1'],
    ['/settings?persona=aurora', '/workspace?open=settings&persona=aurora'],
    ['/foundry/lantern', '/workspace?open=settings&persona=lantern'],
    ['/about', '/workspace?open=about'],
  ])('redirects the kept address %s into the workspace', async (from, to) => {
    expect(await landsOn(from)).toBe(to);
  });

  it('sends the root, an unknown address and the dropped legacy aliases Home', async () => {
    for (const address of ['/', '/no-such-page', '/chats', '/characters/char-1', '/dashboard']) {
      expect(await landsOn(address), address).toBe('/workspace?open=home');
    }
  });

  it('redirects every address in the generated table', async () => {
    for (const pattern of OLD_ROUTE_PATHS) {
      const address = `/${pattern.replace(/:[^/]+/g, 'some-id')}`;
      expect((await landsOn(address)).startsWith('/workspace?open='), address).toBe(true);
    }
  });
});
