/**
 * What the Inventory browser shows: the *Items / Kits / Archetypes* filter with
 * the search box and *Equipped only*, the tier an object sits in from a
 * character's view, and the words of its folder picker. Client-safe: pure.
 *
 * @module lib/inventory/browse
 */

import type { ItemFolderPickerWording } from '@/lib/folder-browser/item-filing'
import { OWN_TIER } from '@/lib/folder-browser/view'
import { describeInventoryRefusal } from '@/lib/inventory/refusal'
import { compareStarredFirst } from '@/lib/mount-index/item-rules'
import type { KitState, ResolvedInventoryItem } from '@/lib/schemas/inventory.types'
import { compareTitles } from '@/lib/utils/title-sort'
import { encodeWardrobeContainer } from '@/lib/wardrobe/wardrobe-container'

/** The object-kind tabs. */
export type InventoryKindFilter = 'items' | 'kits' | 'archetypes'

/** One cast member's carried objects and kit states in a chat. */
export interface CarriedEntry {
  equipped: ResolvedInventoryItem[]
  kits: Record<string, KitState>
}

export const INVENTORY_PICKER_WORDING: ItemFolderPickerWording = {
  rootLabel: 'Inventory (top level)',
  noun: 'object',
  rootPhrase: 'the top of the inventory',
  rests: ['sits', 'sit'],
  moveNote: 'Folders are for your browsing; what anyone carries stays exactly as it was.',
  copyNote: 'Each copy is a new object of its own; nobody carries it until it is equipped.',
  describeError: describeInventoryRefusal,
}

/** The tier an object sits in from the character's view: own, or the tier it is borrowed from. */
export function tierOfInventoryItem(item: ResolvedInventoryItem, manageable: boolean): string {
  if (manageable || !item.origin) return OWN_TIER
  return encodeWardrobeContainer({ scope: item.origin.scope, id: item.origin.scope === 'general' ? null : item.origin.id })
}

/** The Inventory browser's list orderings. `name` is the default. */
export type InventoryListSort = 'name' | 'newest'

export const INVENTORY_LIST_SORTS: ReadonlyArray<{ value: InventoryListSort; label: string }> = [
  { value: 'name', label: 'Name' },
  { value: 'newest', label: 'Newest' },
]

export interface InventoryFilter {
  sort: InventoryListSort
  /** The search box's text. */
  search: string
  kind: InventoryKindFilter
  /** A character's merged view with *Show shared* off: only what lives in the tier itself. */
  ownOnly: boolean
  canManage: (item: ResolvedInventoryItem) => boolean
  /** *Equipped only*: what the character carries in the chat; null when off, or out of a chat. */
  carriedOnly: CarriedEntry | null
}

/**
 * The objects the browser's filters let through, sorted. Starred objects lead
 * under either sort; the last key is always the label, so the rest read
 * alphabetically.
 */
export function filterInventory(items: readonly ResolvedInventoryItem[], filter: InventoryFilter): ResolvedInventoryItem[] {
  const term = filter.search.trim().toLowerCase()
  const carried = filter.carriedOnly
  const carriedIds = new Set((carried?.equipped ?? []).map((i) => i.id))
  const newestFirst = (a: ResolvedInventoryItem, b: ResolvedInventoryItem): number =>
    filter.sort === 'newest' ? (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0) : 0
  return items
    .filter((item) => {
      if (filter.ownOnly && !filter.canManage(item)) return false
      if (filter.kind === 'kits' && item.kind !== 'kit') return false
      if (filter.kind === 'archetypes' && !item.isArchetype) return false
      if (filter.kind === 'items' && (item.kind === 'kit' || item.isArchetype)) return false
      if (carried && !carriedIds.has(item.id) && !(item.kind === 'kit' && (carried.kits[item.id] ?? 'none') !== 'none')) {
        return false
      }
      if (term && !`${item.title ?? ''} ${item.name}`.toLowerCase().includes(term)) return false
      return true
    })
    .sort(
      (a, b) => compareStarredFirst(a, b) || newestFirst(a, b) || compareTitles(a.title || a.name, b.title || b.name),
    )
}
