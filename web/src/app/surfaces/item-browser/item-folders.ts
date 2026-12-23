/**
 * One item container's folders (the Wardrobe's, the Inventory's, the Atlas's,
 * Disguises'), read and changed through the query cache, stated once for
 * every kind. The port of `lib/hooks/use-item-folders.ts`; what differs
 * between the kinds is `ITEM_FOLDER_KINDS`
 * (`lib/folder-browser/item-folder-requests.ts`), shared with React.
 *
 * No polling, and no refresh of its own while the realtime socket is up:
 * every one of these writes publishes the kind's topic, which refreshes the
 * lists and folder trees. While the socket is down a write refreshes them
 * itself.
 */

import { computed, effect, inject, type Signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import {
  ITEM_FOLDER_KINDS,
  itemFolderTierKey,
  type FileItemsExtra,
  type ItemContainer,
  type ItemFolderAction,
  type ItemKindItem,
  type WardrobeFolderComponentMode,
} from '@/lib/folder-browser/item-folder-requests';
import type { ItemKind } from '@/lib/folder-browser/item-kind';
import type { ItemFolder } from '@/lib/mount-index/item-folders';
import { apiFetch } from '@/lib/query/fetcher';
import { refreshUnlessRealtime } from '@/lib/query/refresh-unless-realtime';

import { readReactive, type Reactive } from '../../data/reactive';

export { itemFolderRefreshKeys } from '@/lib/folder-browser/item-folder-requests';
export type { ItemContainer, WardrobeFolderComponentMode } from '@/lib/folder-browser/item-folder-requests';

const EMPTY: ItemFolder[] = [];

export interface ItemFolders {
  /** Every folder in the container, sorted by path; empty until the read lands. */
  readonly folders: Signal<ItemFolder[]>;
  readonly loading: Signal<boolean>;
}

/** The folder tree of one container of `kind`; a null container skips the read. Call it in an injection context. */
export function injectItemFolders(kind: Reactive<ItemKind>, container: Reactive<ItemContainer | null>): ItemFolders {
  const query = injectQuery(() => {
    const spec = ITEM_FOLDER_KINDS[readReactive(kind)];
    const at = readReactive(container);
    return {
      queryKey: spec.folderKey(itemFolderTierKey(at)),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const data = await apiFetch<{ folders?: ItemFolder[] }>(spec.actionUrl(at as ItemContainer, 'folders'), { signal });
        return data?.folders ?? [];
      },
      enabled: at !== null,
    };
  });

  effect(() => {
    const error = query.error();
    if (error) {
      console.warn('[injectItemFolders] Failed to load folders', {
        kind: readReactive(kind),
        tierKey: itemFolderTierKey(readReactive(container)),
        error,
      });
    }
  });

  return { folders: computed(() => query.data() ?? EMPTY), loading: query.isLoading };
}

interface FolderRequest {
  container: ItemContainer;
  action: Exclude<ItemFolderAction, 'folders'>;
  body: unknown;
}

export interface ItemFolderMutations<K extends ItemKind> {
  createFolder(container: ItemContainer, path: string): Promise<ItemFolder>;
  renameFolder(container: ItemContainer, path: string, name: string): Promise<ItemFolder>;
  deleteFolder(container: ItemContainer, path: string): Promise<{ movedItems: number; movedFolders: number }>;
  /** Move or copy items into a folder of `container` (`''` is the root). */
  fileItems(
    mode: 'move' | 'copy',
    container: ItemContainer,
    itemIds: string[],
    folder: string,
    ...extra: FileItemsExtra<K>
  ): Promise<ItemKindItem[K][]>;
  readonly pending: Signal<boolean>;
}

/**
 * The folder mutations of `kind`, each against a container named per call (a
 * row's home may differ from the browsed container in a character's merged
 * view). Every call throws with the server's refusal on failure; for the
 * Inventory an `InventoryRequestError` carrying its `code`. Call it in an
 * injection context.
 */
export function injectItemFolderMutations<K extends ItemKind>(kind: Reactive<K>): ItemFolderMutations<K> {
  const queryClient = inject(QueryClient);
  const spec = () => ITEM_FOLDER_KINDS[readReactive<K>(kind)];
  const mutation = injectMutation(() => {
    const { post, actionUrl, refreshKeys } = spec();
    return {
      mutationFn: ({ container, action, body }: FolderRequest) => post(actionUrl(container, action), body),
      onSettled: () => refreshUnlessRealtime(queryClient, refreshKeys),
    };
  });
  const run = (request: FolderRequest) => mutation.mutateAsync(request);

  return {
    createFolder: async (container, path) =>
      (await run({ container, action: 'create-folder', body: { path } }))['folder'] as ItemFolder,
    renameFolder: async (container, path, name) =>
      (await run({ container, action: 'rename-folder', body: { path, name } }))['folder'] as ItemFolder,
    deleteFolder: async (container, path) => {
      const data = await run({ container, action: 'delete-folder', body: { path } });
      return { movedItems: Number(data['movedItems'] ?? 0), movedFolders: Number(data['movedFolders'] ?? 0) };
    },
    fileItems: async (mode, container, itemIds, folder, ...extra) => {
      const { idsKey, itemsKey } = spec();
      const components = (extra as (WardrobeFolderComponentMode | undefined)[])[0];
      const data = await run({
        container,
        action: mode === 'move' ? 'move-items' : 'copy-items',
        body: { [idsKey]: itemIds, folder, ...(components ? { components } : {}) },
      });
      return (data[itemsKey] as ItemKindItem[K][] | undefined) ?? [];
    },
    pending: mutation.isPending,
  };
}
