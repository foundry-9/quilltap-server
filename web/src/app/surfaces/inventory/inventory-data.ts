/**
 * The Inventory's client data: one tier's objects and folders, the archetypes
 * a tier can reach, and what a chat's cast carries, each a query under
 * `queryKeys.inventory`, with the writes as mutations. The port of
 * `lib/hooks/use-inventory.ts` and `lib/hooks/use-inventory-vantage-items.ts`.
 *
 * No polling: the chat read refetches on the `chats` realtime topic, and the
 * lists, folders, archetype pickers and carried sets on the `inventory` topic,
 * which every object write publishes. A write refreshes what it changed
 * itself only while the socket is down.
 *
 * Every write rejects with an `InventoryRequestError` carrying the server's
 * refusal `code` (`ARCHETYPE_IN_USE`, `CAP_EXCEEDED`, …), so a surface can
 * open the right warning instead of a bare toast.
 *
 * Every `inject…` function is called in an injection context, and follows the
 * signals its arguments read.
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import type { CarriedEntry } from '@/lib/inventory/browse';
import {
  encodeInventoryContainer,
  inventoryActionUrl,
  inventoryCollectionUrl,
  inventoryItemUrl,
  isInContainer,
  type InventoryContainer,
} from '@/lib/inventory/container';
import type { InventoryItemBody } from '@/lib/inventory/item-draft';
import type { ResolvedInventoryPool } from '@/lib/inventory/refs';
import { inventoryRequest } from '@/lib/inventory/request';
import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { refreshUnlessRealtime } from '@/lib/query/refresh-unless-realtime';
import type { InventoryInheritableField, ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { readReactive, type Reactive } from '../../data/reactive';
import { injectItemFolderMutations, injectItemFolders, itemFolderRefreshKeys, type ItemFolders } from '../item-browser/item-folders';

export type { CarriedEntry } from '@/lib/inventory/browse';
export type { InventoryItemBody } from '@/lib/inventory/item-draft';

/** The tier key a container's reads are cached under. */
function inventoryTierKey(container: InventoryContainer, shared = false): string {
  return `${encodeInventoryContainer(container)}${shared ? '|shared' : ''}`;
}

const NO_ITEMS: ResolvedInventoryItem[] = [];

export interface InventoryListOptions {
  includeArchived: boolean;
  /** A character's whole reachable pool, each object tagged with its tier. */
  shared?: boolean;
  /** The project tier for a character's pool. */
  projectId?: string | null;
}

export interface InventoryList {
  readonly items: Signal<ResolvedInventoryItem[]>;
  readonly loading: Signal<boolean>;
}

/** One tier's objects (resolved). A null container skips the read. */
export function injectInventoryList(
  container: Reactive<InventoryContainer | null>,
  options: Reactive<InventoryListOptions>,
): InventoryList {
  const query = injectQuery(() => {
    const at = readReactive(container);
    const { includeArchived, shared: wantShared, projectId } = readReactive(options);
    const shared = !!wantShared && at?.scope === 'character';
     
    return {
      queryKey: queryKeys.inventory.list(at ? inventoryTierKey(at, shared) : 'none', {
        includeArchived,
        projectId: projectId ?? null,
      }),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const params = new URLSearchParams();
        if (includeArchived) params.set('includeArchived', 'true');
        if (shared) params.set('shared', 'true');
        if (projectId) params.set('projectId', projectId);
        const search = params.toString();
        const url = `${inventoryCollectionUrl(at as InventoryContainer)}${search ? `?${search}` : ''}`;
        const data = await apiFetch<{ items?: ResolvedInventoryItem[] }>(url, { signal });
        return data?.items ?? [];
      },
      enabled: at !== null,
    };
  });
  return { items: computed(() => query.data() ?? NO_ITEMS), loading: query.isLoading };
}

/** One tier's folder tree. */
export function injectInventoryFolders(container: Reactive<InventoryContainer | null>): ItemFolders {
  return injectItemFolders('inventory', container);
}

/** The archetypes a tier can reach (the instantiate picker). */
export function injectInventoryArchetypes(
  container: Reactive<InventoryContainer | null>,
  projectId?: Reactive<string | null | undefined>,
) {
  const query = injectQuery(() => {
    const at = readReactive(container);
    const project = readReactive(projectId);
     
    return {
      queryKey: queryKeys.inventory.archetypes(at ? inventoryTierKey(at) : 'none', project),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await apiFetch<{ items?: ResolvedInventoryItem[] }>(
          inventoryActionUrl(at as InventoryContainer, 'archetypes', { projectId: project }),
          { signal },
        );
        return data?.items ?? [];
      },
      enabled: at !== null,
    };
  });
  return { archetypes: computed(() => query.data() ?? NO_ITEMS), loading: query.isLoading };
}

/** A collection or item URL with the project context a kit's pool reads. */
function withProjectContext(url: string, projectId?: string | null): string {
  return projectId ? `${url}?projectId=${encodeURIComponent(projectId)}` : url;
}

interface InventoryWrite {
  url: string;
  method: string;
  body?: unknown;
}

/**
 * Every object and folder write, each against a container named per call (an
 * object seen in a character's merged view lives in its own tier).
 */
export function injectInventoryMutations() {
  const queryClient = inject(QueryClient);
  const folders = injectItemFolderMutations('inventory');
  const mutation = injectMutation(() => ({
    mutationFn: ({ url, method, body }: InventoryWrite) => inventoryRequest<Record<string, unknown>>(url, method, body),
    onSettled: () => refreshUnlessRealtime(queryClient, itemFolderRefreshKeys('inventory')),
  }));
  const run = (write: InventoryWrite) => mutation.mutateAsync(write);
  const item = async (write: InventoryWrite) => (await run(write))['item'] as ResolvedInventoryItem;

  return {
    pending: computed(() => mutation.isPending() || folders.pending()),
    // `projectId` names the project a character's kit may borrow members from.
    create: (container: InventoryContainer, body: InventoryItemBody, projectId?: string | null) =>
      item({ url: withProjectContext(inventoryCollectionUrl(container), projectId), method: 'POST', body }),
    update: (container: InventoryContainer, itemId: string, body: InventoryItemBody, projectId?: string | null) =>
      item({ url: withProjectContext(inventoryItemUrl(container, itemId), projectId), method: 'PUT', body }),
    clearOverrides: (container: InventoryContainer, itemId: string, fields: InventoryInheritableField[]) =>
      item({ url: `${inventoryItemUrl(container, itemId)}?action=clear-override`, method: 'PUT', body: { fields } }),
    detach: (container: InventoryContainer, itemId: string) =>
      item({ url: `${inventoryItemUrl(container, itemId)}?action=detach`, method: 'PUT', body: {} }),
    remove: (container: InventoryContainer, itemId: string, force = false) =>
      run({ url: `${inventoryItemUrl(container, itemId)}${force ? '?force=true' : ''}`, method: 'DELETE' }),
    instantiate: (
      container: InventoryContainer,
      body: { archetypeId: string; folder?: string; projectId?: string | null; chatId?: string | null },
    ) => item({ url: inventoryActionUrl(container, 'instantiate'), method: 'POST', body }),
    duplicate: (container: InventoryContainer, itemId: string) =>
      item({ url: inventoryActionUrl(container, 'duplicate'), method: 'POST', body: { itemId } }),
    createFolder: folders.createFolder,
    renameFolder: folders.renameFolder,
    deleteFolder: folders.deleteFolder,
    fileItems: folders.fileItems,
    transfer: ({
      action,
      ...body
    }: {
      action: 'move' | 'copy';
      itemId: string;
      from: InventoryContainer;
      to: InventoryContainer;
    }) => item({ url: `/api/v1/inventory?action=${action}-to-tier`, method: 'POST', body }),
  };
}

export type InventoryMutations = ReturnType<typeof injectInventoryMutations>;

/** The one read of a chat's carried sets, shared by every reader of it. */
function chatInventoryQuery(chatId: string | null) {
  return {
    queryKey: queryKeys.inventory.equipped(chatId ?? 'none'),
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const data = await apiFetch<{ inventory?: Record<string, CarriedEntry>; projectId?: string | null }>(
        `/api/v1/chats/${chatId}?action=inventory`,
        { signal },
      );
      return { inventory: data?.inventory ?? {}, projectId: data?.projectId ?? null };
    },
    enabled: chatId !== null,
  };
}

const NO_CAST_INVENTORY: Record<string, CarriedEntry> = {};

/**
 * What one character carries in a chat, read-only: the Salon's avatar column
 * shows it. Shares the cache entry with {@link injectChatInventory}, so every
 * avatar in the transcript costs one request.
 */
export function injectChatCarriedItems(
  chatId: Reactive<string | null | undefined>,
  characterId: Reactive<string | null | undefined>,
): Signal<ResolvedInventoryItem[]> {
  const query = injectQuery(() => {
    const chat = readReactive(chatId);
    return chatInventoryQuery(chat && readReactive(characterId) ? chat : null);
  });
  return computed(() => {
    const id = readReactive(characterId);
    return (id && query.data()?.inventory[id]?.equipped) || NO_ITEMS;
  });
}

/** What a chat's cast carries, and the gestures that change it. */
export function injectChatInventory(chatId: Reactive<string | null>) {
  const queryClient = inject(QueryClient);
  const query = injectQuery(() => chatInventoryQuery(readReactive(chatId)));
  const mutation = injectMutation(() => {
    const chat = readReactive(chatId);
    return {
      mutationFn: ({ action, body }: { action: string; body: unknown }) =>
        inventoryRequest<Record<string, unknown>>(`/api/v1/chats/${chat}?action=${action}`, 'POST', body),
      // A carried-set write publishes `chats` (this chat's carried set); a kit's
      // archetype members instantiated into the vault publish `inventory`.
      onSettled: () =>
        refreshUnlessRealtime(queryClient, [
          queryKeys.inventory.equipped(chat ?? 'none'),
          queryKeys.inventory.lists,
          // What the cast carries answers custom-tool gates (`inventory`).
          ...(chat ? [queryKeys.customTools.byChat(chat)] : []),
        ]),
    };
  });
  const run = (action: string, body: unknown) => mutation.mutateAsync({ action, body });
  const inventory = computed(() => query.data()?.inventory ?? NO_CAST_INVENTORY);
  return {
    inventory,
    /** The chat's project, for the project tier of a character's pool. */
    projectId: computed(() => query.data()?.projectId ?? null),
    loading: query.isLoading,
    pending: mutation.isPending,
    /** The characters seated in the chat. */
    seatedCharacterIds: computed(() => Object.keys(inventory())),
    carriedBy: (characterId: string | null): CarriedEntry =>
      (characterId && inventory()[characterId]) || { equipped: [], kits: {} },
    equip: (characterId: string, ids: string[]) => run('inventory-equip', { characterId, ids }),
    unequip: (characterId: string, ids: string[]) => run('inventory-unequip', { characterId, ids }),
    resetToDefaults: (characterId: string) => run('inventory-reset-defaults', { characterId }),
    /** Hand one of a character's own objects to another seated character (the `inventory_give` tool's give). */
    give: (characterId: string, itemId: string, toCharacterId: string) =>
      run('inventory-give', { characterId, itemId, toCharacterId }),
  };
}

export interface InventoryVantageItems {
  readonly items: Signal<ResolvedInventoryItem[]>;
  /** The pool as `resolveInventoryRef` reads it: own = the vantage's own tier. */
  readonly pool: Signal<ResolvedInventoryPool>;
  readonly loading: Signal<boolean>;
  /** True once the read has settled; false for the `none` vantage. */
  readonly fetched: Signal<boolean>;
}

/**
 * The Inventory a Workbench vantage looks at. A character vantage reads that
 * character's whole reachable pool (no project tier: the Workbench has no
 * chat); a container vantage reads that one shared tier. Archived objects are
 * always included, flagged, so a reference to a retired object still resolves
 * and can say so. `null` (or the `none` vantage) reads nothing.
 */
export function injectInventoryVantageItems(vantage: Reactive<WardrobeVantage | null>): InventoryVantageItems {
  const container = computed<InventoryContainer | null>(() => {
    const from = readReactive(vantage);
    if (from?.kind === 'character') return from.characterId ? { scope: 'character', id: from.characterId } : null;
    return from?.kind === 'container' ? from.container : null;
  });
  const list = injectInventoryList(container, () => ({
    includeArchived: true,
    shared: container()?.scope === 'character' && readReactive(vantage)?.kind === 'character',
  }));
  const pool = computed<ResolvedInventoryPool>(() => {
    const at = container();
    const items = list.items();
    const own = new Set(at ? items.filter((item) => isInContainer(item, at)).map((item) => item.id) : []);
    return { items, owns: (id) => own.has(id) };
  });
  return {
    items: list.items,
    pool,
    loading: list.loading,
    fetched: computed(() => container() !== null && !list.loading()),
  };
}
