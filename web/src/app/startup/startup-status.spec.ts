import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import { POLL_INTERVAL_MS, type StartupStatus } from '@/lib/ui/startup/startup-status';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse, routedFetch } from '../testing/query-harness';
import { injectStartupPhase, injectStartupStatus } from './startup-status';

const STATUS_ROUTE = 'GET /api/v1/system/startup-status';

function status(change: Partial<StartupStatus>): StartupStatus {
  return Object.assign(
    {
      phase: 'migrations',
      isReady: false,
      backgroundSettled: false,
      isLockedMode: false,
      startedAt: 1,
      readyAt: null,
      errorMessage: null,
      currentLabel: null,
      currentRawLabel: null,
      currentSubProgress: null,
      recentEvents: [],
    },
    change,
  );
}

describe('the start-up status', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function advance(ms: number) {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
  }

  it('injectStartupStatus reads the status route under the shared key, and two readers share each poll', async () => {
    const { fetchImpl, requests } = routedFetch({ [STATUS_ROUTE]: status({ phase: 'plugins' }) });
    vi.stubGlobal('fetch', fetchImpl);

    const first = inContext(() => injectStartupStatus(POLL_INTERVAL_MS));
    const second = inContext(() => injectStartupStatus(false));
    await advance(0);

    expect(first.data()?.phase).toBe('plugins');
    expect(second.data()?.phase).toBe('plugins');
    expect(requests).toHaveLength(1);
    expect(requests[0]?.url).toBe('/api/v1/system/startup-status');
    expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(queryClient.getQueryData(queryKeys.system.startupStatus)).toEqual(status({ phase: 'plugins' }));

    await advance(POLL_INTERVAL_MS);
    expect(requests).toHaveLength(2);
  });

  it('a failed poll is not retried early: the next tick is the retry', async () => {
    const { fetchImpl, requests } = routedFetch({ [STATUS_ROUTE]: jsonResponse({ error: 'Not yet' }, 503) });
    vi.stubGlobal('fetch', fetchImpl);

    const query = inContext(() => injectStartupStatus(POLL_INTERVAL_MS));
    await advance(0);
    expect(query.isError()).toBe(true);
    expect(requests).toHaveLength(1);

    await advance(POLL_INTERVAL_MS - 1);
    expect(requests).toHaveLength(1);
    await advance(1);
    expect(requests).toHaveLength(2);
  });

  it('injectStartupPhase knows nothing before the first poll answers', () => {
    vi.stubGlobal('fetch', routedFetch({ [STATUS_ROUTE]: status({}) }).fetchImpl);

    const gate = inContext(() => injectStartupPhase());

    expect(gate.phase()).toBeNull();
    expect(gate.settled()).toBe(false);
    expect(gate.everSettling()).toBe(false);
  });

  it('holds through `complete` until the background work settles, remembers that it held, then stops polling', async () => {
    let current = status({ phase: 'migrations' });
    const { fetchImpl, requests } = routedFetch({ [STATUS_ROUTE]: () => current });
    vi.stubGlobal('fetch', fetchImpl);

    const gate = inContext(() => injectStartupPhase());
    await advance(0);
    expect(gate.phase()).toBe('migrations');
    expect(gate.settled()).toBe(false);
    expect(gate.everSettling()).toBe(true);

    current = status({ phase: 'complete', isReady: true });
    await advance(POLL_INTERVAL_MS);
    expect(gate.phase()).toBe('complete');
    expect(gate.settled()).toBe(false);

    current = status({ phase: 'complete', isReady: true, backgroundSettled: true });
    await advance(POLL_INTERVAL_MS);
    expect(gate.settled()).toBe(true);
    expect(gate.everSettling()).toBe(true);

    const asked = requests.length;
    await advance(POLL_INTERVAL_MS * 5);
    expect(requests).toHaveLength(asked);
  });

  it('never held when the first poll finds the server already settled', async () => {
    const { fetchImpl, requests } = routedFetch({
      [STATUS_ROUTE]: status({ phase: 'complete', isReady: true, backgroundSettled: true }),
    });
    vi.stubGlobal('fetch', fetchImpl);

    const gate = inContext(() => injectStartupPhase());
    await advance(0);

    expect(gate.phase()).toBe('complete');
    expect(gate.settled()).toBe(true);
    expect(gate.everSettling()).toBe(false);
    await advance(POLL_INTERVAL_MS * 3);
    expect(requests).toHaveLength(1);
  });

  it('a failed start-up is not a held gate, and stops the poll', async () => {
    const { fetchImpl, requests } = routedFetch({
      [STATUS_ROUTE]: status({ phase: 'failed', errorMessage: 'The boiler burst' }),
    });
    vi.stubGlobal('fetch', fetchImpl);

    const gate = inContext(() => injectStartupPhase());
    await advance(0);

    expect(gate.phase()).toBe('failed');
    expect(gate.settled()).toBe(false);
    expect(gate.everSettling()).toBe(false);
    await advance(POLL_INTERVAL_MS * 3);
    expect(requests).toHaveLength(1);
  });
});
