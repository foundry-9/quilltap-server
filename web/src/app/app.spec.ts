import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import type { SystemStatusResponse, UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';
import { __resetRealtimeClientForTests } from '@/lib/realtime/client';

import { App } from './app';
import { provideRealtime } from './data/realtime.service';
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

describe('App', () => {
  let queryClient: QueryClient;

  function render(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient, [provideRealtime()]);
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
        'GET /api/v1/system/unlock': LOCKED,
      });

      expect(element.querySelector('[role="status"]')?.textContent).toContain('Enquiring after the version');

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(element.textContent).toContain('Version 5.0.0-test.1');
      });
      const status = requests.filter((request) => request.url === '/api/v1/system/status');
      expect(status).toHaveLength(1);
      expect(status[0]?.signal).toBeInstanceOf(AbortSignal);
    });

    it('keeps the answer under the query key from the shared factory', async () => {
      const { fixture } = render({ 'GET /api/v1/system/status': STATUS, 'GET /api/v1/system/unlock': LOCKED });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(queryClient.getQueryData(queryKeys.system.status)).toEqual(STATUS);
      });
    });

    it('shows the sentence the server sent when the request is refused', async () => {
      const { fixture, element } = render({
        'GET /api/v1/system/status': jsonResponse({ error: 'Failed to get server status' }, 500),
        'GET /api/v1/system/unlock': LOCKED,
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
        'GET /api/v1/system/unlock': LOCKED,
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
    it('asks for no characters while the instance is not ready', async () => {
      const { fixture, element, requests } = render({
        'GET /api/v1/system/status': STATUS,
        'GET /api/v1/system/unlock': LOCKED,
      });

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(queryClient.getQueryData(queryKeys.system.unlock)).toEqual(LOCKED);
      });
      fixture.detectChanges();

      expect(element.textContent).toContain('The house is not yet open');
      expect(requests.some((request) => request.url.startsWith('/api/v1/characters'))).toBe(false);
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

  it('emits only qt-* classes', () => {
    const { element } = render({ 'GET /api/v1/system/status': STATUS, 'GET /api/v1/system/unlock': LOCKED });
    const classes = [...element.querySelectorAll('[class]')].flatMap((node) => [...node.classList]);

    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((name) => !name.startsWith('qt-'))).toEqual([]);
  });
});
