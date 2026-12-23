/**
 * The Wardrobe browser's filters and its words for folders. Pure; shared by
 * both UIs.
 *
 * @module lib/ui/wardrobe/browse
 */

import { getErrorMessage } from '@/lib/error-utils'
import type { ItemFolderPickerWording } from '@/lib/folder-browser/item-filing'
import { WARDROBE_SLOT_TYPES, isComposite, type WardrobeItem, type WardrobeItemType } from '@/lib/schemas/wardrobe.types'
import { sortAndFilterWardrobeItems, type WardrobeListSort } from '@/lib/wardrobe/wear-display'
import type { TierItem } from './tier-item.types'

export type SlotFilter = 'all' | WardrobeItemType
export const SLOT_FILTERS: SlotFilter[] = ['all', ...WARDROBE_SLOT_TYPES]
export type WardrobeKindFilter = 'items' | 'outfits'

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export const WARDROBE_PICKER_WORDING: ItemFolderPickerWording = {
  rootLabel: 'Wardrobe (top level)',
  noun: 'item',
  rootPhrase: 'the top of the wardrobe',
  rests: ['hangs', 'hang'],
  moveNote: 'Folders are for your browsing; what anyone can wear stays exactly as it was.',
  copyNote: 'Each copy is a new item with its own ID and a "(copy)" title, filed in the folder you choose.',
  describeError: (error, fallback) => getErrorMessage(error, fallback),
}

/** What the browser's filter strip is set to. */
export interface WardrobeBrowseFilters {
  sort: WardrobeListSort
  neverWornOnly: boolean
  slot: SlotFilter
  kind: WardrobeKindFilter
  /** The search box. */
  title: string
  /** Leave out what the view may not manage (a character's *Show shared*, off). */
  ownOnly: boolean
  canManage: (item: WardrobeItem) => boolean
}

/**
 * The rows the filters let through, sorted. There is no archived filter here
 * on purpose: the read already omitted them unless "Show archived" is ticked.
 * Shared items are the other way round — the one rule for "is this shared" is
 * `canManage`, the same predicate that badges the row.
 */
export function filterWardrobeItems(items: TierItem[], filters: WardrobeBrowseFilters): TierItem[] {
  const { sort, neverWornOnly, slot, kind, title, ownOnly, canManage } = filters
  const term = title.trim().toLowerCase()
  return sortAndFilterWardrobeItems(items, { sort, neverWornOnly }).filter((i) => {
    if (ownOnly && !canManage(i)) return false
    const composite = isComposite(i)
    if (kind === 'items' && composite) return false
    if (kind === 'outfits' && !composite) return false
    if (slot !== 'all' && !i.types.includes(slot)) return false
    if (term && !i.title.toLowerCase().includes(term)) return false
    return true
  })
}

/**
 * The folder-delete question. The list holds archived pieces only when "Show
 * archived" is ticked, but the server moves them all; say so rather than
 * understate the move.
 */
export function wardrobeFolderDeleteMessage(
  { name, count, parentLabel }: { name: string; count: number; parentLabel: string },
  showArchived: boolean,
): string {
  const archivedNote = showArchived ? '' : ' (and any archived pieces filed there)'
  return count > 0
    ? `Send its ${plural(count, 'item')}${archivedNote} up to ${parentLabel}? Only the folder itself goes.`
    : showArchived
      ? `Remove the empty folder "${name}"?`
      : `Remove the folder "${name}"? Anything archived in it goes up to ${parentLabel}.`
}

/** The legend over "what about the components?" when `outfits` are filed. */
export function outfitComponentsLegend(outfits: readonly WardrobeItem[]): string {
  const componentCount = outfits.reduce((n, o) => n + o.componentItemIds.length, 0)
  return outfits.length === 1
    ? `This outfit bundles ${plural(componentCount, 'component')}`
    : `${outfits.length} of these are outfits, bundling ${plural(componentCount, 'component')} between them`
}
