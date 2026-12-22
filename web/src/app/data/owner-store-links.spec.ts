import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import {
  configureQueryTestBed,
  createTestQueryClient,
  inContext,
  routedFetch,
  type RecordedRequest,
} from '../testing/query-harness';
import { injectOwnerStoreLinks, injectOwnerStores, type StoreOwner } from './owner-store-links';

const ATLAS = { id: 'store-atlas', name: 'Atlas of the Marches' };
const LEDGER = { id: 'store-ledger', name: 'The Quartermaster’s Ledger' };

describe('the stores linked to a project or a group', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
  });

  afterEach(() => {
    queryClient.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function settled(assertion: () => void) {
    await vi.waitFor(() => {
      TestBed.tick();
      assertion();
    });
  }

  it('a link through one view updates a second view of the same owner', async () => {
    let linked = [ATLAS];
    const { fetchImpl, requests } = routedFetch({
      'GET /api/v1/projects/p1/mount-points': () => ({ mountPoints: linked, officialMountPointId: null }),
      'GET /api/v1/mount-points': { mountPoints: [ATLAS, LEDGER] },
      'POST /api/v1/projects/p1/mount-points': (request: RecordedRequest) => {
        expect(request.body).toEqual({ mountPointId: LEDGER.id });
        linked = [ATLAS, LEDGER];
        return { ok: true };
      },
    });
    vi.stubGlobal('fetch', fetchImpl);

    const card = inContext(() => injectOwnerStoreLinks('project', 'p1'));
    const browser = inContext(() => injectOwnerStores({ kind: 'project', id: 'p1' }));
    await settled(() => {
      expect(card.linkedStores()).toEqual([ATLAS]);
      expect(card.allStores()).toEqual([ATLAS, LEDGER]);
      expect(card.loading()).toBe(false);
    });

    expect(await card.linkStore(LEDGER.id)).toBe(true);

    await settled(() => {
      expect(card.linkedStores()).toEqual([ATLAS, LEDGER]);
      expect(browser.data()?.mountPoints).toEqual([ATLAS, LEDGER]);
    });
    // One read of the owner's list for both views, then one after the link.
    expect(requests.filter((r) => r.method === 'GET' && r.url === '/api/v1/projects/p1/mount-points')).toHaveLength(2);
  });

  it('reads a group through its own route and key', async () => {
    const { fetchImpl } = routedFetch({
      'GET /api/v1/groups/g1/mount-points': { mountPoints: [LEDGER], officialMountPointId: LEDGER.id },
      'GET /api/v1/mount-points': { mountPoints: [LEDGER] },
    });
    vi.stubGlobal('fetch', fetchImpl);

    const links = inContext(() => injectOwnerStoreLinks('group', 'g1'));

    await settled(() => expect(links.linkedStores()).toEqual([LEDGER]));
    expect(queryClient.getQueryData(queryKeys.groups.stores('g1'))).toEqual({
      mountPoints: [LEDGER],
      officialMountPointId: LEDGER.id,
    });
  });

  it('unlinks by query parameter and refreshes the store’s own reads', async () => {
    let linked = [ATLAS];
    const { fetchImpl, requests } = routedFetch({
      'GET /api/v1/projects/p1/mount-points': () => ({ mountPoints: linked, officialMountPointId: null }),
      'GET /api/v1/mount-points': { mountPoints: [ATLAS] },
      [`DELETE /api/v1/projects/p1/mount-points?mountPointId=${ATLAS.id}`]: () => {
        linked = [];
        return { ok: true };
      },
    });
    vi.stubGlobal('fetch', fetchImpl);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    const links = inContext(() => injectOwnerStoreLinks('project', 'p1'));
    await settled(() => expect(links.linkedStores()).toEqual([ATLAS]));

    expect(await links.unlinkStore(ATLAS.id)).toBe(true);

    await settled(() => expect(links.linkedStores()).toEqual([]));
    expect(requests.some((r) => r.method === 'DELETE')).toBe(true);
    expect(invalidate.mock.calls.map((call) => call[0]?.queryKey)).toEqual([
      queryKeys.projects.stores('p1'),
      queryKeys.mountPoints.store(ATLAS.id),
    ]);
  });

  it('resolves false on a refused link', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fetchImpl } = routedFetch({
      'GET /api/v1/projects/p1/mount-points': { mountPoints: [], officialMountPointId: null },
      'GET /api/v1/mount-points': { mountPoints: [ATLAS] },
      'POST /api/v1/projects/p1/mount-points': new Response(JSON.stringify({ error: 'No such store' }), {
        status: 404,
      }),
    });
    vi.stubGlobal('fetch', fetchImpl);

    const links = inContext(() => injectOwnerStoreLinks('project', 'p1'));

    expect(await links.linkStore('missing')).toBe(false);
    expect(logged).toHaveBeenCalledWith(
      'injectOwnerStoreLinks: link error',
      expect.objectContaining({ owner: 'project', ownerId: 'p1', mountPointId: 'missing' }),
    );
  });

  it('asks nothing while the owner has no id, and follows the owner when it changes', async () => {
    const { fetchImpl, requests } = routedFetch({
      'GET /api/v1/projects/p2/mount-points': { mountPoints: [LEDGER], officialMountPointId: null },
    });
    vi.stubGlobal('fetch', fetchImpl);
    const owner = signal<StoreOwner>({ kind: 'project', id: '' });

    const stores = inContext(() => injectOwnerStores(owner));
    TestBed.tick();
    await Promise.resolve();
    expect(requests).toHaveLength(0);

    owner.set({ kind: 'project', id: 'p2' });
    await settled(() => expect(stores.data()?.mountPoints).toEqual([LEDGER]));
  });
});
