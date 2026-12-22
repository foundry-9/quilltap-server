import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import type { SystemStatusResponse, UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';
import { __resetRealtimeClientForTests } from '@/lib/realtime/client';

import { App } from './app';
import { provideRealtime } from './data/realtime.service';
import { AutoLockService } from './startup/auto-lock.service';
import { PageNavigator } from './startup/page-navigator';
import { StartupNotices } from './startup/startup-notices.service';
import { ThemeFallbackNotifier } from './theme/theme-fallback-notifier';
import { ThemeService } from './theme/theme.service';
import { FakeWebSocket } from './testing/fake-web-socket';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from './testing/query-harness';

const STATUS: SystemStatusResponse = {
  service: 'quilltap',
  version: '5.0.0-test.1',
  uptimeSeconds: 12,
  ready: true,
  locked: false,
  lock: null,
};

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

describe('App', () => {
  let queryClient: QueryClient;
  let navigator: { path: string; pathAndSearch: string; go: ReturnType<typeof vi.fn>; reload: ReturnType<typeof vi.fn> };

  function render(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch({ ...OPEN_GATE, ...routes });
    vi.stubGlobal('fetch', fetchImpl);
    navigator = { path: '/', pathAndSearch: '/', go: vi.fn(), reload: vi.fn() };
    configureQueryTestBed(queryClient, [
      provideRealtime(),
      { provide: PageNavigator, useValue: navigator },
      // The gate's headless work has specs of its own; here it is stood down.
      { provide: ThemeService, useValue: {} },
      { provide: ThemeFallbackNotifier, useValue: {} },
      { provide: AutoLockService, useValue: {} },
      { provide: StartupNotices, useValue: { start: () => undefined } },
    ]);
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    return { fixture, element: fixture.nativeElement as HTMLElement, requests };
  }

  const names = (element: HTMLElement) => [...element.querySelectorAll('li')].map((item) => item.textContent?.trim());

  beforeEach(() => {
    __resetRealtimeClientForTests();
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    queryClient = createTestQueryClient();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    __resetRealtimeClientForTests();
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  describe('the version (A1)', () => {
    it('asks the status route and shows the version it answers', async () => {
      const { fixture, element, requests } = render({
        'GET /api/v1/system/status': STATUS,
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(element.textContent).toContain('Version 5.0.0-test.1');
      });
      const status = requests.filter((request) => request.url === '/api/v1/system/status');
      expect(status).toHaveLength(1);
      expect(status[0]?.signal).toBeInstanceOf(AbortSignal);
    });

    it('keeps the answer under the query key from the shared factory', async () => {
      const { fixture } = render({ 'GET /api/v1/system/status': STATUS });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(queryClient.getQueryData(queryKeys.system.status)).toEqual(STATUS);
      });
    });

    it('shows the sentence the server sent when the request is refused', async () => {
      const { fixture, element } = render({
        'GET /api/v1/system/status': jsonResponse({ error: 'Failed to get server status' }, 500),
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(element.querySelector('[role="alert"]')?.textContent).toContain('Failed to get server status');
      });
      expect(element.textContent).not.toContain('Version');
    });

    it('says what it could not learn when the refusal carries no sentence', async () => {
      const { fixture, element } = render({
        'GET /api/v1/system/status': new Response('nope', { status: 502 }),
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(element.querySelector('[role="alert"]')?.textContent).toContain(
          'The server would not say which version it is.',
        );
      });
    });
  });

  describe('the characters (A3)', () => {
    it('draws no shell and asks for no characters while the instance is locked: the gate sends the page to unlock (A5)', async () => {
      const { fixture, element, requests } = render({
        'GET /api/v1/system/status': STATUS,
        'GET /api/v1/system/unlock': LOCKED,
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(navigator.go).toHaveBeenCalledWith('/unlock');
      });
      fixture.detectChanges();

      expect(element.querySelector('main.qt-page-container')).toBeNull();
      expect(element.querySelector('qt-startup-progress')).not.toBeNull();
      expect(requests.some((request) => request.url === '/api/v1/characters')).toBe(false);
    });

    it('lists the characters by name once the instance is ready', async () => {
      const { fixture, element, requests } = render({
        'GET /api/v1/system/status': STATUS,
        'GET /api/v1/system/unlock': READY,
        'GET /api/v1/characters': {
          characters: [
            { id: 'c2', name: 'Peregrine Vole' },
            { id: 'c1', name: 'Hester Quillfeather' },
          ],
        },
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(names(element)).toEqual(['Hester Quillfeather', 'Peregrine Vole']);
      });
      const reads = requests.filter((request) => request.url === '/api/v1/characters');
      expect(reads).toHaveLength(1);
      expect(reads[0]?.signal).toBeInstanceOf(AbortSignal);
    });

    it('says so when there are none', async () => {
      const { fixture, element } = render({
        'GET /api/v1/system/status': STATUS,
        'GET /api/v1/system/unlock': READY,
        'GET /api/v1/characters': { characters: [] },
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(names(element)).toEqual(['Nobody has been engaged as yet.']);
      });
    });

    it('shows the server’s sentence when the list is refused', async () => {
      const { fixture, element } = render({
        'GET /api/v1/system/status': STATUS,
        'GET /api/v1/system/unlock': READY,
        'GET /api/v1/characters': jsonResponse({ error: 'The roster is under lock and key' }, 500),
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(element.textContent).toContain('The roster is under lock and key');
      });
    });

    it('shows a rename made elsewhere when the realtime socket says characters changed', async () => {
      let characters = [{ id: 'c1', name: 'Hester Quillfeather' }];
      const { fixture, element, requests } = render({
        'GET /api/v1/system/status': STATUS,
        'GET /api/v1/system/unlock': READY,
        'GET /api/v1/characters': () => ({ characters }),
      });
      FakeWebSocket.last.open();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(names(element)).toEqual(['Hester Quillfeather']);
      });
      const before = requests.filter((request) => request.url === '/api/v1/characters').length;

      // Another window renames her; the server publishes the row's topic and the collection's.
      characters = [{ id: 'c1', name: 'Hester Inkwell' }];
      FakeWebSocket.last.receive({ v: 1, topic: 'characters', at: 1 });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(names(element)).toEqual(['Hester Inkwell']);
      });
      expect(requests.filter((request) => request.url === '/api/v1/characters')).toHaveLength(before + 1);
    });
  });

  it('emits only qt-* classes in the shell', async () => {
    const { fixture, element } = render({ 'GET /api/v1/system/status': STATUS });
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('main.qt-page-container')).not.toBeNull();
    });
    const shell = element.querySelector('main.qt-page-container') as HTMLElement;
    const classes = [shell, ...shell.querySelectorAll('[class]')].flatMap((node) => [...node.classList]);

    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((name) => !name.startsWith('qt-'))).toEqual([]);
  });
});
