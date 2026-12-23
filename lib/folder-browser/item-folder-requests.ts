/**
 * How each kind of item container (the Wardrobe's, the Inventory's, the
 * Atlas's, Disguises') addresses, writes and refreshes its folders: the pure
 * half of `lib/hooks/use-item-folders.ts`, shared with the Angular app.
 * Client-safe.
 *
 * @module lib/folder-browser/item-folder-requests
 */

import type { QueryKey } from '@tanstack/query-core'
import { queryKeys } from '@/lib/query/keys'
import { fetchJson } from '@/lib/fetch-helpers'
import { inventoryRequest } from '@/lib/inventory/request'
import { inventoryActionUrl } from '@/lib/inventory/container'
import { atlasRequest } from '@/lib/atlas/request'
import { atlasActionUrl } from '@/lib/atlas/container'
import { disguiseRequest } from '@/lib/disguises/request'
import { disguiseActionUrl } from '@/lib/disguises/container'
import {
  encodeWardrobeContainer,
  wardrobeCollectionActionUrl,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container'
import type { WardrobeItem } from '@/lib/schemas/wardrobe.types'
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types'
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import type { ItemKind } from './item-kind'

/** A tier of either kind (the Inventory's container is the Wardrobe's shape). */
export type ItemContainer = WardrobeContainer

/** What travels with a Wardrobe outfit filed into a folder (mirrors the server's `components`). */
export type WardrobeFolderComponentMode = 'move' | 'copy' | 'none'

/** The item each kind's `move-items` / `copy-items` answers with. */
export interface ItemKindItem {
  wardrobe: WardrobeItem
  inventory: ResolvedInventoryItem
  atlas: AtlasEntryWithOrigin
  disguises: DisguiseWithOrigin
}

/** The kind-specific trailing arguments of `fileItems`: the Wardrobe's `components` mode. */
export type FileItemsExtra<K extends ItemKind> = K extends 'wardrobe'
  ? [components?: WardrobeFolderComponentMode]
  : []

export type ItemFolderAction = 'folders' | 'create-folder' | 'rename-folder' | 'delete-folder' | 'move-items' | 'copy-items'

export interface ItemFolderKind {
  actionUrl(container: ItemContainer, action: ItemFolderAction): string
  /** POST a JSON body, throwing the kind's refusal on failure. */
  post(url: string, body: unknown): Promise<Record<string, unknown>>
  /** What the kind's realtime topic refreshes — refreshed by hand only while the socket is down. */
  refreshKeys: readonly QueryKey[]
  folderKey(tierKey: string): QueryKey
  label: string
  /** The body key `move-items` / `copy-items` names the ids under, and the answer's list key. */
  idsKey: 'itemIds' | 'entryIds' | 'disguiseIds'
  itemsKey: 'items' | 'entries' | 'disguises'
}

export const ITEM_FOLDER_KINDS: Record<ItemKind, ItemFolderKind> = {
  wardrobe: {
    actionUrl: wardrobeCollectionActionUrl,
    async post(url, body) {
      const result = await fetchJson<Record<string, unknown>>(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!result.ok) throw new Error(result.error || 'The wardrobe would not oblige')
      return result.data ?? {}
    },
    refreshKeys: [queryKeys.wardrobe.folderLists, queryKeys.wardrobe.lists],
    folderKey: queryKeys.wardrobe.folders,
    label: 'wardrobe',
    idsKey: 'itemIds',
    itemsKey: 'items',
  },
  inventory: {
    actionUrl: (container, action) => inventoryActionUrl(container, action),
    post: async (url, body) => (await inventoryRequest<Record<string, unknown>>(url, 'POST', body)) ?? {},
    refreshKeys: [
      queryKeys.inventory.lists,
      queryKeys.inventory.folderLists,
      queryKeys.inventory.archetypeLists,
      queryKeys.inventory.equippedLists,
    ],
    folderKey: queryKeys.inventory.folders,
    label: 'inventory',
    idsKey: 'itemIds',
    itemsKey: 'items',
  },
  atlas: {
    actionUrl: (container, action) => atlasActionUrl(container, action),
    post: async (url, body) => (await atlasRequest<Record<string, unknown>>(url, 'POST', body)) ?? {},
    refreshKeys: [queryKeys.atlas.lists, queryKeys.atlas.folderLists, queryKeys.atlas.overlapLists],
    folderKey: queryKeys.atlas.folders,
    label: 'atlas',
    idsKey: 'entryIds',
    itemsKey: 'entries',
  },
  disguises: {
    actionUrl: (container, action) => disguiseActionUrl(container, action),
    post: async (url, body) => (await disguiseRequest<Record<string, unknown>>(url, 'POST', body)) ?? {},
    refreshKeys: [queryKeys.disguises.lists, queryKeys.disguises.folderLists, queryKeys.disguises.reachLists],
    folderKey: queryKeys.disguises.folders,
    label: 'disguises',
    idsKey: 'disguiseIds',
    itemsKey: 'disguises',
  },
}

/** The keys a kind's folder write refreshes (while the socket is down). */
export function itemFolderRefreshKeys(kind: ItemKind): readonly QueryKey[] {
  return ITEM_FOLDER_KINDS[kind].refreshKeys
}

/** The cache identity of a container's folder tree: its encoded `scope:id`. */
export function itemFolderTierKey(container: ItemContainer | null): string {
  return container ? encodeWardrobeContainer(container) : 'none'
}
