import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { configureQueryTestBed, createTestQueryClient, inContext } from '../../testing/query-harness';
import {
  injectChatCarriedItems,
  injectChatInventory,
  injectInventoryList,
  injectInventoryMutations,
  injectInventoryVantageItems,
} from './inventory-data';
import { BOW, LAMP, RING, inventoryFetch } from './inventory-fixtures';

const C1 = { scope: 'character', id: 'c1' } as const;
let server: ReturnType<typeof inventoryFetch>;
let queryClient: QueryClient;

function serve(answers: Record<string, unknown> = {}) {
  server = inventoryFetch(answers);
  vi.stubGlobal('fetch', server.fetchImpl);
  queryClient = createTestQueryClient();
  configureQueryTestBed(queryClient);
}

afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
});

describe('injectInventoryList', () => {
  it('reads a character’s whole pool, but a shared tier only as itself', async () => {
    serve();
    const container = signal<{ scope: 'character' | 'general'; id: string | null }>(C1);
    inContext(() => injectInventoryList(container, { includeArchived: true, shared: true, projectId: 'p1' }));
    TestBed.tick();
    await vi.waitFor(() =>
      expect(server.requests.map((request) => request.url)).toEqual([
        '/api/v1/characters/c1/inventory?includeArchived=true&shared=true&projectId=p1',
      ]),
    );
    container.set({ scope: 'general', id: null });
    TestBed.tick();
    await vi.waitFor(() =>
      expect(server.requests.at(-1)!.url).toBe('/api/v1/inventory?includeArchived=true&projectId=p1'),
    );
  });
});

describe('injectInventoryMutations', () => {
  it('names the project a kit may borrow from, and refreshes the lists while the socket is down', async () => {
    serve({ 'POST /api/v1/characters/c1/inventory': { item: LAMP } });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const mutations = inContext(() => injectInventoryMutations());
    expect(await mutations.create(C1, { name: 'lantern' }, 'p 1')).toEqual(LAMP);
    expect(server.writes()[0].url).toBe('/api/v1/characters/c1/inventory?projectId=p%201');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.lists });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.equippedLists });
  });
});

describe('a chat’s carried sets', () => {
  const answer = { 'GET /api/v1/chats/chat1?action=inventory': { inventory: { c1: { equipped: [RING], kits: {} } }, projectId: 'p1' } };

  it('cost one request however many read them', async () => {
    serve(answer);
    const { carried, nobody, chat } = inContext(() => ({
      carried: injectChatCarriedItems('chat1', 'c1'),
      nobody: injectChatCarriedItems('chat1', 'c9'),
      chat: injectChatInventory('chat1'),
    }));
    TestBed.tick();
    await vi.waitFor(() => expect(carried().map((item) => item.id)).toEqual(['ring']));
    expect(nobody()).toEqual([]);
    expect(chat.projectId()).toBe('p1');
    expect(chat.seatedCharacterIds()).toEqual(['c1']);
    expect(chat.carriedBy('c9')).toEqual({ equipped: [], kits: {} });
    expect(server.requests).toHaveLength(1);
  });

  it('are not read outside a chat', () => {
    serve(answer);
    const { chat } = inContext(() => ({ carried: injectChatCarriedItems('chat1', null), chat: injectChatInventory(null) }));
    TestBed.tick();
    expect(chat.inventory()).toEqual({});
    expect(server.requests).toEqual([]);
  });

  it('a gesture refreshes them and the tools they gate', async () => {
    serve(answer);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const chat = inContext(() => injectChatInventory('chat1'));
    await chat.equip('c1', ['lamp']);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.inventory.equipped('chat1') });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.customTools.byChat('chat1') });
  });
});

describe('injectInventoryVantageItems', () => {
  it('owns what lives in the vantage’s own tier', async () => {
    serve({ 'GET /api/v1/characters/c1/inventory': { items: [LAMP, BOW] } });
    const reach = inContext(() => injectInventoryVantageItems({ kind: 'character', characterId: 'c1' }));
    TestBed.tick();
    await vi.waitFor(() => expect(reach.fetched()).toBe(true));
    expect(reach.pool().owns('lamp')).toBe(true);
    expect(reach.pool().owns('bow')).toBe(false);
  });
});
