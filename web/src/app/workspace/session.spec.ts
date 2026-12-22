import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { UnlockStateResponse } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';

import { INSTANCE_READY_POLL_MS } from '../data/instance-ready';
import { clearBody } from '../testing/dom';
import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RecordedRequest,
  type RouteAnswer,
} from '../testing/query-harness';
import { WorkspaceSession } from './session';

const UNLOCK = 'GET /api/v1/system/unlock';
const SESSION = 'GET /api/v1/session';

type State = UnlockStateResponse['state'];
const unlockBody = (state: State) => ({ state }) as UnlockStateResponse;

const USER = { id: 'u-1', name: 'Ottoline Vance', image: null };

describe('WorkspaceSession (the default, read from the server)', () => {
  let queryClient: QueryClient;
  let requests: RecordedRequest[];

  const start = (routes: Record<string, RouteAnswer>) => {
    const routed = routedFetch(routes);
    requests = routed.requests;
    vi.stubGlobal('fetch', routed.fetchImpl);
    const session = TestBed.inject(WorkspaceSession);
    TestBed.tick();
    return session;
  };
  const asked = (route: string) => requests.filter((request) => `${request.method} ${request.url}` === route);

  beforeEach(() => {
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
  });

  afterEach(() => {
    queryClient.clear();
    clearBody();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is loading, with no user and no instance, until the server answers', () => {
    const session = start({ [UNLOCK]: unlockBody('resolved'), [SESSION]: { user: USER, instanceId: 'inst-1' } });
    expect(session.status()).toBe('loading');
    expect(session.user()).toBeNull();
    expect(session.instanceId()).toBeNull();
  });

  it('is authenticated once the session names a user, with the instance’s scope id', async () => {
    const session = start({ [UNLOCK]: unlockBody('resolved'), [SESSION]: { user: USER, instanceId: 'inst-1' } });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(session.status()).toBe('authenticated');
    });
    expect(session.user()).toEqual(USER);
    expect(session.instanceId()).toBe('inst-1');
  });

  it('reads the session once, under the shared key, with the signal forwarded', async () => {
    const session = start({ [UNLOCK]: unlockBody('resolved'), [SESSION]: { user: USER, instanceId: 'inst-1' } });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(session.status()).toBe('authenticated');
    });
    expect(asked(SESSION)).toHaveLength(1);
    expect(asked(SESSION)[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(queryClient.getQueryData(queryKeys.session.current)).toEqual({ user: USER, instanceId: 'inst-1' });
  });

  it('has no instance id when the server could not make one', async () => {
    const session = start({ [UNLOCK]: unlockBody('resolved'), [SESSION]: { user: USER, instanceId: null } });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(session.status()).toBe('authenticated');
    });
    expect(session.instanceId()).toBeNull();
  });

  it('stays loading while the answer names no user', async () => {
    const session = start({ [UNLOCK]: unlockBody('resolved'), [SESSION]: { user: null, instanceId: 'inst-1' } });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(asked(SESSION)).toHaveLength(1);
      expect(session.instanceId()).toBe('inst-1');
    });
    expect(session.status()).toBe('loading');
    expect(session.user()).toBeNull();
  });

  it('does not ask for the session before the instance is ready, and asks once it is', async () => {
    vi.useFakeTimers();
    let state: State = 'needs-passphrase';
    const session = start({ [UNLOCK]: () => unlockBody(state), [SESSION]: { user: USER, instanceId: 'inst-1' } });

    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS);
    TestBed.tick();
    expect(asked(UNLOCK).length).toBeGreaterThan(0);
    expect(asked(SESSION)).toEqual([]);
    expect(session.status()).toBe('loading');

    // The key is given without a reload.
    state = 'resolved';
    await vi.advanceTimersByTimeAsync(INSTANCE_READY_POLL_MS);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
    expect(asked(SESSION)).toHaveLength(1);
    expect(session.status()).toBe('authenticated');
  });

  it('asks again every five seconds while there is no user, and every five minutes once there is', async () => {
    vi.useFakeTimers();
    let answer: { user: typeof USER | null; instanceId: string } = { user: null, instanceId: 'inst-1' };
    const session = start({ [UNLOCK]: unlockBody('resolved'), [SESSION]: () => answer });

    const advance = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      TestBed.tick();
      await vi.advanceTimersByTimeAsync(0);
      TestBed.tick();
    };

    await advance(0);
    expect(asked(SESSION)).toHaveLength(1);
    expect(session.status()).toBe('loading');

    await advance(5000);
    expect(asked(SESSION)).toHaveLength(2);

    answer = { user: USER, instanceId: 'inst-1' };
    await advance(5000);
    expect(asked(SESSION)).toHaveLength(3);
    expect(session.status()).toBe('authenticated');

    // A live session is not asked for again so soon.
    await advance(60 * 1000);
    expect(asked(SESSION)).toHaveLength(3);

    await advance(4 * 60 * 1000);
    expect(asked(SESSION)).toHaveLength(4);
  });

  it('keeps a live session through a refetch that fails', async () => {
    let fail = false;
    const session = start({
      [UNLOCK]: unlockBody('resolved'),
      [SESSION]: () => (fail ? jsonResponse({ error: 'The server is restarting' }, 503) : { user: USER, instanceId: 'inst-1' }),
    });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(session.status()).toBe('authenticated');
    });

    fail = true;
    await queryClient.refetchQueries({ queryKey: queryKeys.session.current });
    TestBed.tick();
    expect(asked(SESSION)).toHaveLength(2);
    expect(queryClient.getQueryState(queryKeys.session.current)?.status).toBe('error');
    expect(session.status()).toBe('authenticated');
    expect(session.user()).toEqual(USER);
    expect(session.instanceId()).toBe('inst-1');
  });

  it('is loading, not signed out, when the first read fails', async () => {
    const session = start({ [UNLOCK]: unlockBody('resolved'), [SESSION]: jsonResponse({ error: 'Not yet' }, 503) });
    await vi.waitFor(() => {
      TestBed.tick();
      expect(queryClient.getQueryState(queryKeys.session.current)?.status).toBe('error');
    });
    expect(session.status()).toBe('loading');
    expect(session.user()).toBeNull();
  });
});
