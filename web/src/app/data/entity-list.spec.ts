import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { configureQueryTestBed, createTestQueryClient, inContext, routedFetch } from '../testing/query-harness';
import { injectEnvelopeListQuery, injectFixedListQuery } from './entity-list';

interface Row {
  id: string;
  name: string;
}
interface Envelope {
  things?: Row[];
}

const unwrapThings = (data: Envelope) => data.things;
const KEY = ['spec', 'things'] as const;
const ROWS: Row[] = [
  { id: 'a', name: 'Ambrose' },
  { id: 'b', name: 'Beatrix' },
];

describe('injectEnvelopeListQuery', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
  });

  afterEach(() => {
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  async function settled(assertion: () => void) {
    await vi.waitFor(() => {
      TestBed.tick();
      assertion();
    });
  }

  it('reads the address once, forwards the signal and unwraps the envelope', async () => {
    const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/things': { things: ROWS } });
    vi.stubGlobal('fetch', fetchImpl);

    const query = inContext(() =>
      injectFixedListQuery<Envelope, Row, Row[]>({ queryKey: KEY, url: '/api/v1/things', unwrap: unwrapThings }),
    );

    await settled(() => expect(query.data()).toEqual(ROWS));
    expect(requests).toHaveLength(1);
    expect(requests[0]?.signal).toBeInstanceOf(AbortSignal);
    // The cache holds the envelope; the unwrap is the query's `select`.
    expect(queryClient.getQueryData(KEY)).toEqual({ things: ROWS });
  });

  it('gives an empty list for an envelope without the field', async () => {
    vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/things': {} }).fetchImpl);
    const query = inContext(() =>
      injectFixedListQuery<Envelope, Row, Row[]>({ queryKey: KEY, url: '/api/v1/things', unwrap: unwrapThings }),
    );
    await settled(() => expect(query.data()).toEqual([]));
  });

  it("narrows with the caller's select, at no second fetch for a second reader", async () => {
    const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/things': { things: ROWS } });
    vi.stubGlobal('fetch', fetchImpl);
    const names = (rows: Row[]) => rows.map((row) => row.name);

    const all = inContext(() =>
      injectFixedListQuery<Envelope, Row, Row[]>({ queryKey: KEY, url: '/api/v1/things', unwrap: unwrapThings }),
    );
    const narrowed = inContext(() =>
      injectFixedListQuery<Envelope, Row, string[]>(
        { queryKey: KEY, url: '/api/v1/things', unwrap: unwrapThings },
        { select: names },
      ),
    );

    await settled(() => {
      expect(all.data()).toEqual(ROWS);
      expect(narrowed.data()).toEqual(['Ambrose', 'Beatrix']);
    });
    expect(requests).toHaveLength(1);
  });

  it('keeps the selected value identical across a refetch of equal data', async () => {
    vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/things': { things: ROWS } }).fetchImpl);
    const names = (rows: Row[]) => rows.map((row) => row.name);
    const query = inContext(() =>
      injectFixedListQuery<Envelope, Row, string[]>(
        { queryKey: KEY, url: '/api/v1/things', unwrap: unwrapThings },
        { select: names },
      ),
    );
    await settled(() => expect(query.data()).toEqual(['Ambrose', 'Beatrix']));
    const first = query.data();

    await queryClient.invalidateQueries({ queryKey: KEY });
    await settled(() => expect(query.isFetching()).toBe(false));
    expect(query.data()).toBe(first);
  });

  it('waits while a signal read in the options says not yet', async () => {
    const { fetchImpl, requests } = routedFetch({ 'GET /api/v1/things': { things: ROWS } });
    vi.stubGlobal('fetch', fetchImpl);
    const open = signal(false);

    const query = inContext(() =>
      injectFixedListQuery<Envelope, Row, Row[]>({ queryKey: KEY, url: '/api/v1/things', unwrap: unwrapThings }, () => ({
        enabled: open(),
      })),
    );

    TestBed.tick();
    await Promise.resolve();
    expect(requests).toHaveLength(0);
    expect(query.fetchStatus()).toBe('idle');

    open.set(true);
    await settled(() => expect(query.data()).toEqual(ROWS));
    expect(requests).toHaveLength(1);
  });

  it('re-keys when a signal read in the spec changes, and lets the binding gate the read', async () => {
    const { fetchImpl, requests } = routedFetch({
      'GET /api/v1/owners/one/things': { things: [ROWS[0]] },
      'GET /api/v1/owners/two/things': { things: [ROWS[1]] },
    });
    vi.stubGlobal('fetch', fetchImpl);
    const owner = signal('');

    const query = inContext(() =>
      injectEnvelopeListQuery<Envelope, Row, Row[]>(() => ({
        queryKey: [...KEY, owner()],
        url: `/api/v1/owners/${owner()}/things`,
        unwrap: unwrapThings,
        enabled: !!owner(),
      })),
    );

    TestBed.tick();
    expect(requests).toHaveLength(0);

    owner.set('one');
    await settled(() => expect(query.data()).toEqual([ROWS[0]]));
    owner.set('two');
    await settled(() => expect(query.data()).toEqual([ROWS[1]]));
    expect(requests.map((request) => request.url)).toEqual([
      '/api/v1/owners/one/things',
      '/api/v1/owners/two/things',
    ]);
  });

  it('carries the refusal for apiErrorMessage to word', async () => {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/v1/things': new Response(JSON.stringify({ error: 'The things are locked away' }), { status: 500 }),
      }).fetchImpl,
    );
    const query = inContext(() =>
      injectFixedListQuery<Envelope, Row, Row[]>({ queryKey: KEY, url: '/api/v1/things', unwrap: unwrapThings }),
    );
    await settled(() => expect(query.isError()).toBe(true));
    expect((query.error() as { status?: number }).status).toBe(500);
  });
});
