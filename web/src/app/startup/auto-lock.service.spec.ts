import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { configureQueryTestBed, createTestQueryClient, routedFetch, type RouteAnswer } from '../testing/query-harness';
import { ToastService } from '../ui/toast.service';
import { ACTIVITY_THROTTLE_MS, AutoLockService, IDLE_CHECK_MS } from './auto-lock.service';
import { PageNavigator } from './page-navigator';

const STATE = 'GET /api/v1/system/unlock';
const LOCK = 'POST /api/v1/system/unlock?action=lock';
const RETURN_KEY = 'quilltap-autolock-return';
const ACTIVITY_KEY = 'quilltap-autolock-last-activity';
const WARNING =
  'Auto-Lock Warning: Quilltap will lock in approximately one minute due to inactivity. Move the mouse or press a key to remain.';

function lockSettings(hasUserPassphrase: boolean, autoLockMinutes: number | null) {
  return { state: 'resolved', hasUserPassphrase, autoLockMinutes };
}

describe('AutoLockService', () => {
  let queryClient: QueryClient;
  const go = vi.fn();

  async function start(path: string, routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(Object.assign({ [LOCK]: { success: true } }, routes));
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient, [
      { provide: PageNavigator, useValue: { path, pathAndSearch: path, go, reload: vi.fn() } },
    ]);
    TestBed.inject(AutoLockService);
    const toasts = TestBed.inject(ToastService);
    await advance(0);
    const locks = () => requests.filter((request) => request.method === 'POST');
    return { requests, toasts, locks };
  }

  async function advance(ms: number) {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = createTestQueryClient();
    go.mockClear();
    sessionStorage.clear();
    localStorage.clear();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    queryClient.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    sessionStorage.clear();
    localStorage.clear();
  });

  for (const path of ['/setup', '/setup/profile', '/unlock']) {
    it(`is inactive on ${path}: reads no settings and never locks`, async () => {
      const { requests } = await start(path, { [STATE]: lockSettings(true, 1) });

      await advance(IDLE_CHECK_MS * 5);

      expect(requests).toEqual([]);
      expect(go).not.toHaveBeenCalled();
      expect(localStorage.getItem(ACTIVITY_KEY)).toBeNull();
    });
  }

  it('reads the lock settings from the unlock route and records that a tab opened', async () => {
    const { requests } = await start('/', { [STATE]: lockSettings(true, 10) });

    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([STATE]);
    expect(Number(localStorage.getItem(ACTIVITY_KEY))).toBe(Date.now());
  });

  it('never locks when the user has no passphrase', async () => {
    const { toasts, locks } = await start('/', { [STATE]: lockSettings(false, 1) });

    await advance(IDLE_CHECK_MS * 5);

    expect(locks()).toEqual([]);
    expect(toasts.toasts()).toEqual([]);
    expect(go).not.toHaveBeenCalled();
  });

  it('never locks when auto-lock is off', async () => {
    const { toasts, locks } = await start('/', { [STATE]: lockSettings(true, null) });

    await advance(IDLE_CHECK_MS * 5);

    expect(locks()).toEqual([]);
    expect(toasts.toasts()).toEqual([]);
    expect(go).not.toHaveBeenCalled();
  });

  it('warns a minute before, then locks: the address is kept, the server is told, and /unlock is loaded', async () => {
    const { toasts, locks } = await start('/', { [STATE]: lockSettings(true, 2) });

    await advance(IDLE_CHECK_MS);
    expect(toasts.toasts().map((toast) => [toast.type, toast.message, toast.duration])).toEqual([
      ['warning', WARNING, 30000],
    ]);
    expect(locks()).toEqual([]);

    await advance(IDLE_CHECK_MS);
    expect(locks()).toHaveLength(1);
    expect(locks()[0]?.url).toBe('/api/v1/system/unlock?action=lock');
    // Said to be the idle timer's, so the server waits for what must finish.
    expect(locks()[0]?.body).toEqual({ auto: true });
    expect(sessionStorage.getItem(RETURN_KEY)).toBe(location.pathname + location.search);
    expect(go.mock.calls).toEqual([['/unlock']]);

    // Once is enough.
    await advance(IDLE_CHECK_MS * 2);
    expect(locks()).toHaveLength(1);
    expect(go).toHaveBeenCalledTimes(1);
  });

  it('still loads /unlock when the lock request never arrives', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await start('/', {
      [STATE]: lockSettings(true, 1),
      [LOCK]: () => {
        throw new TypeError('Failed to fetch');
      },
    });

    await advance(IDLE_CHECK_MS);

    expect(go.mock.calls).toEqual([['/unlock']]);
  });

  it('activity puts the lock off, and is noted at most once in thirty seconds', async () => {
    const { toasts, locks } = await start('/', { [STATE]: lockSettings(true, 2) });
    const opened = Date.now();

    await advance(50_000);
    document.dispatchEvent(new MouseEvent('mousemove'));
    const noted = Date.now();
    expect(Number(localStorage.getItem(ACTIVITY_KEY))).toBe(noted);

    // A second movement inside the throttle is not noted.
    await advance(5_000);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    expect(Number(localStorage.getItem(ACTIVITY_KEY))).toBe(noted);
    expect(noted - opened).toBe(50_000);

    // 60 s after opening: only 10 s idle.
    await advance(5_000);
    expect(toasts.toasts()).toEqual([]);

    // 120 s: 70 s idle, inside the last minute.
    await advance(IDLE_CHECK_MS);
    expect(toasts.toasts()).toHaveLength(1);
    expect(locks()).toEqual([]);

    // 180 s: 130 s idle.
    await advance(IDLE_CHECK_MS);
    expect(locks()).toHaveLength(1);
    expect(go.mock.calls).toEqual([['/unlock']]);
  });

  it('notes activity again once the throttle has run out', async () => {
    await start('/', { [STATE]: lockSettings(true, 30) });

    document.dispatchEvent(new MouseEvent('mousedown'));
    const first = Number(localStorage.getItem(ACTIVITY_KEY));
    await advance(ACTIVITY_THROTTLE_MS);
    document.dispatchEvent(new Event('scroll'));

    expect(Number(localStorage.getItem(ACTIVITY_KEY))).toBe(first + ACTIVITY_THROTTLE_MS);
  });

  it('counts activity another tab recorded', async () => {
    const { toasts, locks } = await start('/', { [STATE]: lockSettings(true, 1) });

    // Another tab was busy 50 s after this one opened.
    await advance(50_000);
    localStorage.setItem(ACTIVITY_KEY, String(Date.now()));
    await advance(10_000);
    expect(locks()).toEqual([]);

    // 120 s: 70 s since anyone stirred.
    await advance(IDLE_CHECK_MS);
    expect(locks()).toHaveLength(1);
    expect(toasts.toasts().length).toBeLessThanOrEqual(1);
  });

  it('stops watching when it is destroyed', async () => {
    const { locks } = await start('/', { [STATE]: lockSettings(true, 1) });

    TestBed.resetTestingModule();
    await vi.advanceTimersByTimeAsync(IDLE_CHECK_MS * 3);

    expect(locks()).toEqual([]);
    expect(go).not.toHaveBeenCalled();
  });
});
