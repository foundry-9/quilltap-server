import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import {
  configureQueryTestBed,
  createTestQueryClient,
  jsonResponse,
  routedFetch,
  type RouteAnswer,
} from '../testing/query-harness';
import { ToastService } from '../ui/toast.service';
import { NOT_ANSWERING, SESSION_REFETCH_MS, SESSION_RETRY_MS, SessionService } from './session.service';

const UNLOCK = 'GET /api/v1/system/unlock';
const SESSION = 'GET /api/v1/session';
const READY = { state: 'resolved' };
const USER = { id: 'u1', email: 'keeper@example.test', name: 'Thaddeus Wren' };
const ANSWER = { user: USER, expires: '2027-01-01T00:00:00.000Z', instanceId: 'inst-7' };

describe('SessionService', () => {
  let queryClient: QueryClient;

  function start(routes: Record<string, RouteAnswer>) {
    const { fetchImpl, requests } = routedFetch(routes);
    vi.stubGlobal('fetch', fetchImpl);
    configureQueryTestBed(queryClient);
    const session = TestBed.inject(SessionService);
    const asked = () => requests.filter((request) => request.url === '/api/v1/session').length;
    return { session, requests, asked };
  }

  async function advance(ms: number) {
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(ms);
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    queryClient = createTestQueryClient();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    queryClient.clear();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('asks nothing and stays loading until the instance is ready', async () => {
    let state = 'needs-passphrase';
    const { session, asked } = start({ [UNLOCK]: () => ({ state }), [SESSION]: ANSWER });

    await advance(0);
    expect(session.status()).toBe('loading');
    expect(session.data()).toBeNull();
    expect(asked()).toBe(0);

    // The passphrase lands; the readiness poll notices, and the session is asked for.
    state = 'resolved';
    await advance(2000);
    expect(asked()).toBe(1);
    expect(session.status()).toBe('authenticated');
  });

  it('holds the one user once the route answers, asking with credentials', async () => {
    const seen: (RequestInit | undefined)[] = [];
    const { fetchImpl } = routedFetch({ [UNLOCK]: READY, [SESSION]: ANSWER });
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/v1/session') seen.push(init);
      return fetchImpl(input, init);
    });
    configureQueryTestBed(queryClient);
    const session = TestBed.inject(SessionService);

    await advance(0);

    expect(session.status()).toBe('authenticated');
    expect(session.data()).toEqual({ user: USER, expires: ANSWER.expires, instanceId: 'inst-7' });
    expect(seen).toEqual([{ credentials: 'include' }]);
  });

  it('keeps a null instance id when the route sends none', async () => {
    const { session } = start({ [UNLOCK]: READY, [SESSION]: { user: USER, expires: ANSWER.expires } });
    await advance(0);
    expect(session.data()?.instanceId).toBeNull();
  });

  it('is unauthenticated when the route answers with no user', async () => {
    const { session, asked } = start({ [UNLOCK]: READY, [SESSION]: { expires: ANSWER.expires } });
    await advance(0);

    expect(session.status()).toBe('unauthenticated');
    expect(session.data()).toBeNull();
    await advance(SESSION_RETRY_MS * 3);
    expect(asked()).toBe(1);
  });

  it('asks again every five minutes', async () => {
    const { asked } = start({ [UNLOCK]: READY, [SESSION]: ANSWER });
    await advance(0);
    expect(asked()).toBe(1);

    await advance(SESSION_REFETCH_MS - 1);
    expect(asked()).toBe(1);
    await advance(1);
    expect(asked()).toBe(2);
    await advance(SESSION_REFETCH_MS);
    expect(asked()).toBe(3);
  });

  for (const status of [423, 500, 503]) {
    it(`treats a ${status} as the server not being ready: loading, and asked again every five seconds`, async () => {
      let answer: RouteAnswer = jsonResponse({ error: 'Not ready' }, status);
      const { session, asked } = start({ [UNLOCK]: READY, [SESSION]: () => answer });

      await advance(0);
      expect(session.status()).toBe('loading');
      expect(session.data()).toBeNull();
      expect(asked()).toBe(1);

      await advance(SESSION_RETRY_MS);
      expect(asked()).toBe(2);
      expect(session.status()).toBe('loading');

      answer = ANSWER;
      await advance(SESSION_RETRY_MS);
      expect(asked()).toBe(3);
      expect(session.status()).toBe('authenticated');

      // Answered: the fast retry stops.
      await advance(SESSION_RETRY_MS * 4);
      expect(asked()).toBe(3);
    });
  }

  it.each([500, 502, 503, 504])('keeps a live session through a %i, says so once, and retries every five seconds', async (status) => {
    let answer: RouteAnswer = ANSWER;
    const { session, asked } = start({ [UNLOCK]: READY, [SESSION]: () => answer });
    const toasts = TestBed.inject(ToastService);
    const said = () => toasts.toasts().map((toast) => toast.message);
    await advance(0);
    const live = session.data();

    answer = jsonResponse({ error: 'Restarting' }, status);
    await advance(SESSION_REFETCH_MS);
    expect(session.status()).toBe('authenticated');
    expect(session.data()).toBe(live);
    expect(session.locked()).toBe(false);
    expect(said()).toEqual([NOT_ANSWERING]);
    expect(asked()).toBe(2);

    // Closed by hand, it stays closed for as long as the server is away.
    toasts.dismiss(toasts.toasts()[0].id);
    await advance(SESSION_RETRY_MS);
    expect(asked()).toBe(3);
    expect(said()).toEqual([]);
    expect(session.status()).toBe('authenticated');
  });

  it('takes the notice down when the server answers again, and gives it for the next outage', async () => {
    let answer: RouteAnswer = ANSWER;
    const { asked } = start({ [UNLOCK]: READY, [SESSION]: () => answer });
    const said = () => TestBed.inject(ToastService).toasts().map((toast) => toast.message);
    await advance(0);
    for (const outage of [1, 2]) {
      answer = jsonResponse({}, 502);
      await advance(SESSION_REFETCH_MS);
      expect(said(), `outage ${outage}`).toEqual([NOT_ANSWERING]);
      answer = ANSWER;
      await advance(SESSION_RETRY_MS);
      expect(said()).toEqual([]);
    }
    const settled = asked();
    await advance(SESSION_RETRY_MS * 3);
    expect(asked()).toBe(settled);
  });

  it('says nothing of a 5xx before there is a session: the start-up screen is up', async () => {
    start({ [UNLOCK]: READY, [SESSION]: jsonResponse({}, 503) });
    await advance(SESSION_RETRY_MS);
    expect(TestBed.inject(ToastService).toasts()).toEqual([]);
  });

  it('drops a live session on a 423, and says the instance is locked', async () => {
    let answer: RouteAnswer = ANSWER;
    const { session } = start({ [UNLOCK]: READY, [SESSION]: () => answer });
    await advance(0);
    expect(session.locked()).toBe(false);

    answer = jsonResponse({ error: 'Locked' }, 423);
    await advance(SESSION_REFETCH_MS);
    expect(session.status()).toBe('loading');
    expect(session.data()).toBeNull();
    expect(session.locked()).toBe(true);

    answer = ANSWER;
    await advance(SESSION_RETRY_MS);
    expect(session.status()).toBe('authenticated');
    expect(session.locked()).toBe(false);
  });

  it('keeps a live session through a 4xx, and does not ask faster for it (#683)', async () => {
    let answer: RouteAnswer = ANSWER;
    const { session, asked } = start({ [UNLOCK]: READY, [SESSION]: () => answer });
    await advance(0);

    answer = jsonResponse({ error: 'Forbidden' }, 403);
    await advance(SESSION_REFETCH_MS);
    expect(asked()).toBe(2);
    expect(session.status()).toBe('authenticated');
    expect(session.data()?.user).toEqual(USER);

    await advance(SESSION_RETRY_MS * 3);
    expect(asked()).toBe(2);
  });

  it('stays loading on a 4xx when there was no session yet', async () => {
    const { session, asked } = start({ [UNLOCK]: READY, [SESSION]: jsonResponse({ error: 'Forbidden' }, 403) });
    await advance(0);

    expect(session.status()).toBe('loading');
    await advance(SESSION_RETRY_MS * 3);
    expect(asked()).toBe(1);
  });

  it('keeps a live session when the request never arrives, and retries every five seconds', async () => {
    let down = false;
    const { session, asked } = start({
      [UNLOCK]: READY,
      [SESSION]: () => {
        if (down) throw new TypeError('Failed to fetch');
        return ANSWER;
      },
    });
    await advance(0);
    expect(session.status()).toBe('authenticated');

    down = true;
    await advance(SESSION_REFETCH_MS);
    expect(asked()).toBe(2);
    expect(session.status()).toBe('authenticated');
    expect(session.data()?.user).toEqual(USER);

    await advance(SESSION_RETRY_MS);
    expect(asked()).toBe(3);

    down = false;
    await advance(SESSION_RETRY_MS);
    expect(asked()).toBe(4);
    await advance(SESSION_RETRY_MS * 3);
    expect(asked()).toBe(4);
  });

  it('stays loading when the first request never arrives, then resolves on the retry', async () => {
    let down = true;
    const { session } = start({
      [UNLOCK]: READY,
      [SESSION]: () => {
        if (down) throw new TypeError('Failed to fetch');
        return ANSWER;
      },
    });
    await advance(0);
    expect(session.status()).toBe('loading');

    down = false;
    await advance(SESSION_RETRY_MS);
    expect(session.status()).toBe('authenticated');
  });

  it('update() asks now and answers the session', async () => {
    const { session, asked } = start({ [UNLOCK]: READY, [SESSION]: ANSWER });
    await advance(0);

    const answered = await session.update();

    expect(asked()).toBe(2);
    expect(answered).toEqual({ user: USER, expires: ANSWER.expires, instanceId: 'inst-7' });
  });
});
