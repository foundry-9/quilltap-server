import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import type { ItemKind } from '@/lib/folder-browser/item-kind';
import { InventoryRequestError } from '@/lib/inventory/request';
import { queryKeys } from '@/lib/query/keys';

import { configureQueryTestBed, createTestQueryClient, inContext, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { injectItemFolderMutations, injectItemFolders } from './item-folders';

// Mirrors `__tests__/unit/lib/hooks/use-item-folders.test.tsx`.

const GENERAL = { scope: 'general', id: null } as const;
let queryClient: QueryClient;

function serve(routes: Record<string, RouteAnswer>) {
  const routed = routedFetch(routes);
  vi.stubGlobal('fetch', routed.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient);
  return routed.requests;
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('injectItemFolders', () => {
  it('reads one container’s tree under the kind’s key', async () => {
    serve({ 'GET /api/v1/inventory?action=folders': { folders: [{ path: 'Tools', name: 'Tools', itemCount: 2 }] } });
    const tree = inContext(() => injectItemFolders('inventory', GENERAL));
    TestBed.tick();
    await vi.waitFor(() => expect(tree.folders().map((folder) => folder.path)).toEqual(['Tools']));
    expect(queryClient.getQueryData(queryKeys.inventory.folders('general:'))).toBeDefined();
  });

  it('reads nothing with no container', async () => {
    const requests = serve({});
    const tree = inContext(() => injectItemFolders('atlas', null));
    TestBed.tick();
    expect(tree.folders()).toEqual([]);
    expect(tree.loading()).toBe(false);
    expect(requests).toEqual([]);
  });
});

describe('injectItemFolderMutations', () => {
  it.each([
    ['inventory', '/api/v1/inventory', 'itemIds', 'items'],
    ['atlas', '/api/v1/atlas', 'entryIds', 'entries'],
    ['disguises', '/api/v1/disguises', 'disguiseIds', 'disguises'],
  ] as const)('files %s in the kind’s own words', async (kind, base, idsKey, itemsKey) => {
    const requests = serve({ [`POST ${base}?action=move-items`]: { [itemsKey]: [{ id: 'a', folder: 'Tools' }] } });
    const folders = inContext(() => injectItemFolderMutations<ItemKind>(kind));
    expect(await folders.fileItems('move', GENERAL, ['a'], 'Tools')).toEqual([{ id: 'a', folder: 'Tools' }]);
    expect(requests[0].body).toEqual({ [idsKey]: ['a'], folder: 'Tools' });
  });

  it('sends what travels with a wardrobe outfit', async () => {
    const requests = serve({ 'POST /api/v1/wardrobe?action=copy-items': { items: [] } });
    const folders = inContext(() => injectItemFolderMutations('wardrobe'));
    await folders.fileItems('copy', GENERAL, ['a'], '', 'none');
    expect(requests[0].body).toEqual({ itemIds: ['a'], folder: '', components: 'none' });
  });

  it('makes, renames and removes a folder, and refreshes the lists while the socket is down', async () => {
    const requests = serve({
      'POST /api/v1/inventory?action=create-folder': { folder: { path: 'Tools', name: 'Tools' } },
      'POST /api/v1/inventory?action=rename-folder': { folder: { path: 'Lamps', name: 'Lamps' } },
      'POST /api/v1/inventory?action=delete-folder': { movedItems: 3 },
    });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const folders = inContext(() => injectItemFolderMutations('inventory'));
    expect((await folders.createFolder(GENERAL, 'Tools')).name).toBe('Tools');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.folderLists });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.lists });
    expect((await folders.renameFolder(GENERAL, 'Tools', 'Lamps')).name).toBe('Lamps');
    expect(await folders.deleteFolder(GENERAL, 'Lamps')).toEqual({ movedItems: 3, movedFolders: 0 });
    expect(requests.map((request) => request.body)).toEqual([
      { path: 'Tools' },
      { path: 'Tools', name: 'Lamps' },
      { path: 'Lamps' },
    ]);
  });

  it('rejects with the kind’s refusal and its code', async () => {
    serve({
      'POST /api/v1/inventory?action=copy-items': () => jsonResponse({ error: 'No copies', details: { code: 'NOT_COPYABLE' } }, 409),
    });
    const folders = inContext(() => injectItemFolderMutations('inventory'));
    const refusal = await folders.fileItems('copy', GENERAL, ['a'], '').catch((error: unknown) => error);
    expect(refusal).toBeInstanceOf(InventoryRequestError);
    expect((refusal as InventoryRequestError).code).toBe('NOT_COPYABLE');
  });
});
