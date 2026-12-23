/**
 * What the full-screen item picture viewer needs of each kind (a Wardrobe
 * item's, an Inventory object's, an Atlas entry's, a disguise's): the
 * filename a picture is saved under, and how a picture whose bytes are gone
 * is removed. Shared by the React and the Angular viewers. Client-safe.
 *
 * @module lib/folder-browser/item-picture
 */

import type { QueryKey } from '@tanstack/query-core'
import { queryKeys } from '@/lib/query/keys'
import { deleteWardrobeItemImage } from '@/lib/wardrobe/item-images-client'
import { inventoryImagesUrl } from '@/lib/inventory/container'
import { inventoryRequest } from '@/lib/inventory/request'
import { atlasImagesUrl } from '@/lib/atlas/container'
import { atlasRequest } from '@/lib/atlas/request'
import { disguiseImagesUrl } from '@/lib/disguises/container'
import { disguiseRequest } from '@/lib/disguises/request'
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container'
import type { ItemKind } from './item-kind'

export interface ItemPictureKind {
  /** The filename stem when a title has nothing usable in it. */
  fallbackStem: string
  /** What the console calls the picture. */
  label: string
  /** Remove a picture whose bytes are gone, through the kind's own route. */
  deleteMissing(itemId: string, container: WardrobeContainer, fileId: string): Promise<unknown>
  /** What to refresh once it is gone. */
  refreshKey: QueryKey
}

export const ITEM_PICTURE_KINDS: Record<ItemKind, ItemPictureKind> = {
  wardrobe: {
    fallbackStem: 'wardrobe_item',
    label: 'wardrobe picture',
    deleteMissing: deleteWardrobeItemImage,
    refreshKey: queryKeys.wardrobe.all,
  },
  inventory: {
    fallbackStem: 'inventory_object',
    label: 'inventory picture',
    deleteMissing: (itemId, container, fileId) =>
      inventoryRequest(inventoryImagesUrl(container, itemId, 'delete-image'), 'POST', { linkId: fileId }),
    refreshKey: queryKeys.inventory.all,
  },
  atlas: {
    fallbackStem: 'atlas_entry',
    label: 'atlas picture',
    deleteMissing: (entryId, container, fileId) =>
      atlasRequest(atlasImagesUrl(container, entryId, 'delete-image'), 'POST', { linkId: fileId }),
    refreshKey: queryKeys.atlas.all,
  },
  disguises: {
    fallbackStem: 'disguise',
    label: 'disguise portrait',
    deleteMissing: (disguiseId, container, fileId) =>
      disguiseRequest(disguiseImagesUrl(container, disguiseId, 'delete-image'), 'POST', { linkId: fileId }),
    refreshKey: queryKeys.disguises.all,
  },
}

/** `Blue Velvet Gown` → `Blue_Velvet_Gown.webp` — the stored pictures are WebP. */
export function pictureFilename(title: string, fallbackStem: string): string {
  const stem = title.replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return `${stem || fallbackStem}.webp`
}
