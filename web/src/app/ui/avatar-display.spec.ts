import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { DataFeedback } from '../data/feedback';
import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse, routedFetch, type RouteAnswer } from '../testing/query-harness';
import { injectAvatarDisplay } from './avatar-display';

const READY = { 'GET /api/v1/system/unlock': { state: 'resolved' } };

describe('injectAvatarDisplay', () => {
  let queryClient: QueryClient;
  const reported: string[] = [];

  function start(routes: Record<string, RouteAnswer>) {
    const routed = routedFetch(routes);
    vi.stubGlobal('fetch', routed.fetchImpl);
    return { display: inContext(() => injectAvatarDisplay()), requests: routed.requests };
  }

  async function loaded(display: ReturnType<typeof injectAvatarDisplay>) {
    await vi.waitFor(() => {
      TestBed.tick();
      expect(display.loading()).toBe(false);
    });
  }

  beforeEach(() => {
    reported.length = 0;
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient, [
      { provide: DataFeedback, useValue: { success: () => {}, error: (message: string) => reported.push(message) } },
    ]);
  });

  afterEach(() => {
    queryClient.clear();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty('--qt-avatar-radius');
  });

  it('loads avatar style from chat settings', async () => {
    const { display } = start({ ...READY, 'GET /api/v1/settings/chat': { avatarDisplayStyle: 'RECTANGULAR' } });
    expect(display.loading()).toBe(true);
    expect(display.style()).toBe('CIRCULAR');

    await loaded(display);
    expect(display.style()).toBe('RECTANGULAR');
    expect(display.error()).toBeNull();
  });

  it('defaults to circular style on unauthorized response', async () => {
    const { display } = start({ ...READY, 'GET /api/v1/settings/chat': jsonResponse({}, 401) });

    await loaded(display);
    expect(display.style()).toBe('CIRCULAR');
    expect(display.error()).toBeNull();
  });

  it('reports any other failed read as an error, and stays circular', async () => {
    const { display } = start({ ...READY, 'GET /api/v1/settings/chat': jsonResponse({ error: 'The ledger is shut' }, 500) });

    await loaded(display);
    expect(display.style()).toBe('CIRCULAR');
    expect(display.error()).toEqual(expect.any(String));
    expect(display.error()).not.toBe('');
  });

  it('updates avatar style via PUT request', async () => {
    const { display, requests } = start({
      ...READY,
      'GET /api/v1/settings/chat': { avatarDisplayStyle: 'CIRCULAR' },
      'PUT /api/v1/settings/chat': { avatarDisplayStyle: 'RECTANGULAR' },
    });
    await loaded(display);

    await display.updateAvatarDisplayStyle('RECTANGULAR');

    const put = requests.find((request) => request.method === 'PUT');
    expect(put?.url).toBe('/api/v1/settings/chat');
    expect(put?.body).toEqual({ avatarDisplayStyle: 'RECTANGULAR' });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(display.style()).toBe('RECTANGULAR');
    });
  });

  it('rolls a refused update back and reports it', async () => {
    const { display } = start({
      ...READY,
      'GET /api/v1/settings/chat': { avatarDisplayStyle: 'CIRCULAR' },
      'PUT /api/v1/settings/chat': jsonResponse({}, 500),
    });
    await loaded(display);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await display.updateAvatarDisplayStyle('RECTANGULAR');

    expect(reported).toEqual(['Failed to update avatar display style']);
    await vi.waitFor(() => {
      TestBed.tick();
      expect(display.style()).toBe('CIRCULAR');
    });
    error.mockRestore();
  });

  it('follows a change written to the shared settings row elsewhere', async () => {
    const { display } = start({ ...READY, 'GET /api/v1/settings/chat': { avatarDisplayStyle: 'CIRCULAR' } });
    await loaded(display);
    expect(display.style()).toBe('CIRCULAR');

    // The settings card's write lands in the same cache entry.
    queryClient.setQueryData(queryKeys.settings.chat, { avatarDisplayStyle: 'RECTANGULAR' });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(display.style()).toBe('RECTANGULAR');
    });
  });

  it('does not read the row until the instance is ready (#649)', async () => {
    const { display, requests } = start({
      'GET /api/v1/system/unlock': { state: 'needs-passphrase' },
      'GET /api/v1/settings/chat': { avatarDisplayStyle: 'RECTANGULAR' },
    });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(requests.some((request) => request.url === '/api/v1/system/unlock')).toBe(true);
    });
    TestBed.tick();
    expect(requests.some((request) => request.url === '/api/v1/settings/chat')).toBe(false);
    expect(display.style()).toBe('CIRCULAR');
    expect(display.loading()).toBe(true);
  });

  it('mirrors the style into the CSS variable the avatar frames read', async () => {
    const { display } = start({ ...READY, 'GET /api/v1/settings/chat': { avatarDisplayStyle: 'CIRCULAR' } });
    await loaded(display);
    await vi.waitFor(() => {
      TestBed.tick();
      expect(document.documentElement.style.getPropertyValue('--qt-avatar-radius')).toBe('9999px');
    });

    queryClient.setQueryData(queryKeys.settings.chat, { avatarDisplayStyle: 'RECTANGULAR' });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(document.documentElement.style.getPropertyValue('--qt-avatar-radius')).toBe('var(--radius-md)');
    });
  });
});
