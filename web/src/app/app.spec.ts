import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';
import { Router, provideRouter } from '@angular/router';

import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { __resetRealtimeClientForTests } from '@/lib/realtime/client';

import { App } from './app';
import { appConfig } from './app.config';
import { provideRealtime } from './data/realtime.service';
import { AutoLockService } from './startup/auto-lock.service';
import { PageNavigator } from './startup/page-navigator';
import { StartupNotices } from './startup/startup-notices.service';
import { clearBody } from './testing/dom';
import { FakeWebSocket } from './testing/fake-web-socket';
import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from './testing/query-harness';
import { ThemeFallbackNotifier } from './theme/theme-fallback-notifier';
import { ThemeService } from './theme/theme.service';
import { ToastService } from './ui/toast.service';

const READY = { state: 'resolved' } as UnlockStateResponse;
const LOCKED = { state: 'needs-passphrase' } as UnlockStateResponse;

/** What the start-up gate asks before it opens (A5): an open, settled instance with a user. */
const OPEN_GATE: Record<string, RouteAnswer> = {
  'GET /api/health': { status: 'ok' },
  'GET /api/v1/system/unlock': READY,
  'GET /api/v1/system/startup-status': { phase: 'complete', backgroundSettled: true, recentEvents: [] },
  'GET /api/v1/session': { user: { id: 'u1', email: 'writer@example.test' }, expires: '2099-01-01T00:00:00.000Z' },
  'GET /api/v1/characters?controlledBy=user&limit=1': { characters: [{ id: 'u1', name: 'Odalys Fenwick' }] },
};

/** How many of the routed page were ever created. */
let pagesCreated = 0;

@Component({
  selector: 'qt-test-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p data-testid="page">A page</p>`,
})
class Page {
  constructor() {
    pagesCreated += 1;
  }
}

describe('App', () => {
  let queryClient: QueryClient;
  let navigator: { path: string; pathAndSearch: string; go: ReturnType<typeof vi.fn>; reload: ReturnType<typeof vi.fn> };

  function render(routes: Record<string, RouteAnswer> = {}, path = '/page') {
    const { fetchImpl, requests } = routedFetch({ ...OPEN_GATE, ...routes });
    vi.stubGlobal('fetch', fetchImpl);
    navigator = { path, pathAndSearch: path, go: vi.fn(), reload: vi.fn() };
    configureQueryTestBed(queryClient, [
      provideRealtime(),
      provideRouter([{ path: 'page', component: Page }]),
      { provide: PageNavigator, useValue: navigator },
      // The gate's headless work has specs of its own; here it is stood down.
      { provide: ThemeService, useValue: {} },
      { provide: ThemeFallbackNotifier, useValue: {} },
      { provide: AutoLockService, useValue: {} },
      { provide: StartupNotices, useValue: { start: () => undefined } },
    ]);
    const fixture = TestBed.createComponent(App);
    document.body.appendChild(fixture.nativeElement as HTMLElement);
    fixture.detectChanges();
    void TestBed.inject(Router).navigateByUrl('/page');
    return { fixture, element: fixture.nativeElement as HTMLElement, requests };
  }

  beforeEach(() => {
    pagesCreated = 0;
    __resetRealtimeClientForTests();
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    queryClient = createTestQueryClient();
  });

  afterEach(() => {
    clearBody();
    TestBed.resetTestingModule();
    __resetRealtimeClientForTests();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it('draws the page the router chose once the start-up gate opens', async () => {
    const { fixture, element } = render();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[data-testid="page"]')?.textContent).toBe('A page');
    });
    // Inside the gate, not beside it.
    expect(element.querySelector('qt-startup-gate [data-testid="page"]')).not.toBeNull();
    expect(element.querySelector('qt-startup-progress')).toBeNull();
  });

  it('creates no page while the instance is locked: the gate is the outermost thing', async () => {
    const { fixture, element } = render({ 'GET /api/v1/system/unlock': LOCKED });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(navigator.go).toHaveBeenCalledWith('/unlock');
    });
    fixture.detectChanges();

    expect(element.querySelector('router-outlet')).toBeNull();
    expect(element.querySelector('[data-testid="page"]')).toBeNull();
    expect(element.querySelector('qt-startup-progress')).not.toBeNull();
    expect(pagesCreated).toBe(0);
  });

  it('shows a start-up page in the app\'s place, with no outlet under it', async () => {
    const { fixture, element } = render({ 'GET /api/v1/system/unlock': LOCKED }, '/unlock');
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('qt-unlock-page')).not.toBeNull();
    });
    expect(element.querySelector('router-outlet')).toBeNull();
    expect(pagesCreated).toBe(0);
  });

  it('mounts the one toast region beside the gate, whatever the gate shows', async () => {
    const { fixture, element } = render({ 'GET /api/v1/system/unlock': LOCKED });
    fixture.detectChanges();
    expect(element.querySelectorAll('qt-toast-region')).toHaveLength(1);
    expect(element.querySelector('qt-startup-gate qt-toast-region')).toBeNull();
    TestBed.inject(ToastService).info('The kettle is on.');
    TestBed.tick();
    expect(element.querySelector('qt-toast-region')?.textContent).toContain('The kettle is on.');
  });

  it('is configured with a router that knows the workspace and start-up\'s pages', () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [...appConfig.providers] });
    const paths = TestBed.inject(Router).config.map((route) => route.path);
    expect(paths).toEqual(expect.arrayContaining(['workspace', 'setup', 'unlock']));
  });
});
