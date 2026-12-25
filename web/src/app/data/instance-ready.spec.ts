import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { ApiFetchError } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import {
  configureQueryTestBed,
  createTestQueryClient,
  inContext,
  jsonResponse,
  routedFetch,
} from '../testing/query-harness';
import {
  INSTANCE_READY_POLL_MS,
  injectInstanceReady,
  injectUnlockState,
  injectUnlockStateReader,
  isInstanceReadyState,
} from './instance-ready';

type State = UnlockStateResponse['state'];

function unlockBody(state: State): UnlockStateResponse {
  return { state } as UnlockStateResponse;
}

describe('instance readiness', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
  });

  afterEach(() => {
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('counts resolved and needs-vault-storage as ready, and nothing else', () => {
    expect(isInstanceReadyState('resolved')).toBe(true);
    expect(isInstanceReadyState('needs-vault-storage')).toBe(true);
    expect(isInstanceReadyState('needs-setup')).toBe(false);
    expect(isInstanceReadyState('needs-passphrase')).toBe(false);
    expect(isInstanceReadyState(undefined)).toBe(false);
    expect(isInstanceReadyState(null)).toBe(false);
  });

  it('injectUnlockState is the one read of the unlock route, under the shared key', async () => {
    const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/system/unlock': unlockBody('needs-passphrase') });
    vi.stubGlobal('fetch', fetchImpl);

    const first = inContext(() => injectUnlockState());
    const second = inContext(() => injectUnlockState());

    await vi.waitFor(() => {
      TestBed.tick();
      expect(first.data()?.state).toBe('needs-passphrase');
      expect(second.data()?.state).toBe('needs-passphrase');
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(queryClient.getQueryData(queryKeys.system.unlock)).toEqual(unlockBody('needs-passphrase'));
  });

  it('is false until the route reports ready, asks again on the poll, then stops asking', async () => {
    vi.useFakeTimers();
    let state: State = 'needs-setup';
    const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/system/unlock': () => unlockBody(state) });
    vi.stubGlobal('fetch', fetchImpl);

    const ready = inContext(() => injectInstanceReady());
    expect(ready()).toBe(false);

    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
    expect(requests).toHaveLength(1);
    expect(ready()).toBe(false);

    // Still in set-up: the next poll asks again.
    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS);
    TestBed.tick();
    expect(requests).toHaveLength(2);
    expect(ready()).toBe(false);

    // Set-up finishes without a reload.
    state = 'resolved';
    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS);
    TestBed.tick();
    expect(requests).toHaveLength(3);
    expect(ready()).toBe(true);

    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS * 5);
    TestBed.tick();
    expect(requests).toHaveLength(3);
  });

  it('is ready when the key came from the environment and only the key file is missing', async () => {
    vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/system/unlock': unlockBody('needs-vault-storage') }).fetchImpl);
    const ready = inContext(() => injectInstanceReady());
    await vi.waitFor(() => {
      TestBed.tick();
      expect(ready()).toBe(true);
    });
  });

  describe('injectUnlockStateReader', () => {
    it('reads the unlock route afresh on every call, never from the cache', async () => {
      let state: State = 'needs-setup';
      const seen: (RequestInit | undefined)[] = [];
      const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/system/unlock': () => unlockBody(state) });
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        seen.push(init);
        return fetchImpl(input, init);
      });
      const read = inContext(() => injectUnlockStateReader());

      expect(await read()).toEqual(unlockBody('needs-setup'));
      state = 'resolved';
      expect(await read()).toEqual(unlockBody('resolved'));

      expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
        'GET /api/v1/system/unlock',
        'GET /api/v1/system/unlock',
      ]);
      expect(seen.map((init) => init?.cache)).toEqual(['no-store', 'no-store']);
      expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
    });

    it('writes what it learns under the shared key, so the readiness answer hears it', async () => {
      vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/system/unlock': unlockBody('resolved') }).fetchImpl);
      // A watcher that never asks for itself: it only holds the cache entry.
      const watcher = inContext(() => injectUnlockState({ enabled: false }));
      const read = inContext(() => injectUnlockStateReader());
      TestBed.tick();
      expect(watcher.data()).toBeUndefined();

      await read();

      expect(queryClient.getQueryData(queryKeys.system.unlock)).toEqual(unlockBody('resolved'));
      await vi.waitFor(() => {
        TestBed.tick();
        expect(watcher.data()?.state).toBe('resolved');
      });
    });

    it('throws the refusal as an ApiFetchError, with its body, and leaves the retry to the caller', async () => {
      // A cache that would retry: the reader must not let it.
      queryClient.setDefaultOptions({ queries: { retry: 3, retryDelay: 0, gcTime: 0 } });
      const { fetchImpl, requests } = routedFetch({
        'GET /api/v1/system/unlock': jsonResponse({ error: 'The strongroom is being dusted' }, 503),
      });
      vi.stubGlobal('fetch', fetchImpl);
      const read = inContext(() => injectUnlockStateReader());

      const failure = await read().catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(ApiFetchError);
      expect((failure as ApiFetchError).status).toBe(503);
      expect((failure as ApiFetchError).info).toEqual({ error: 'The strongroom is being dusted' });
      expect(requests).toHaveLength(1);

      await read().catch(() => undefined);
      expect(requests).toHaveLength(2);
    });

    it('rejects when the request never arrives', async () => {
      vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
      const read = inContext(() => injectUnlockStateReader());

      await expect(read()).rejects.toBeInstanceOf(TypeError);
    });
  });
});
