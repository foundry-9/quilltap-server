/**
 * How an Inventory object is shown: its display name and label, the letters
 * that stand for one with no glyph, and whether a Workbench effect may name
 * it. Shared by the server, the React and the Angular Inventory. Client-safe:
 * pure, and it reads the object's schema as types only.
 *
 * @module lib/inventory/display
 */

import type { InventoryItem, ResolvedInventoryItem } from '@/lib/schemas/inventory.types'
import { foldName as foldItemName } from '@/lib/utils/fold-name'

/** The display name: `Excalibur (sword)` when both differ, else the one there is. */
export function inventoryDisplayName(item: Pick<InventoryItem, 'name' | 'title'>): string {
  const title = item.title?.trim()
  if (title && foldItemName(title) !== foldItemName(item.name)) return `${title} (${item.name})`
  return title || item.name
}

/** The short label: title, else name. */
export function inventoryLabel(item: Pick<InventoryItem, 'name' | 'title'>): string {
  return item.title?.trim() || item.name
}

/** `Pocket Watch` → `PW`, `lantern` → `LA`: up to two letters for an object with no SVG or emoji. */
export function inventoryAbbreviation(label: string): string {
  const words = label.trim().split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w))
  if (words.length === 0) return '?'
  const initial = (w: string) => w.match(/[\p{L}\p{N}]/u)?.[0] ?? ''
  const letters = words.length === 1
    ? (words[0].match(/[\p{L}\p{N}]/gu) ?? []).slice(0, 2).join('')
    : initial(words[0]) + initial(words[1])
  return letters.toUpperCase()
}

/** Whether `action` may name this object, and why not when it may not. */
export function inventoryPickRule(item: ResolvedInventoryItem, action: 'pick_up' | 'equip' | 'unequip'): string | null {
  if (action === 'pick_up') return item.isArchetype ? null : 'Pick up names an archetype'
  if (item.isArchetype) return 'An archetype is picked up, not equipped'
  return null
}
