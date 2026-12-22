import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';

import { configureQueryTestBed, createTestQueryClient, inContext, routedFetch } from '../testing/query-harness';
import { INSTANCE_READY_POLL_MS, injectInstanceReady, injectUnlockState, isInstanceReadyState } from './instance-ready';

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
});
