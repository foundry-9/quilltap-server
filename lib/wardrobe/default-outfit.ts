/**
 * Build a per-slot equipped snapshot from the items marked `isDefault: true`.
 *
 * Used both by the wardrobe dialog (to seed the Outfit Builder when there's
 * no chat context) and by the chat-start outfit composer (when the user
 * picks `Compose outfit`).
 *
 * @module lib/wardrobe/default-outfit
 */

import { dissolveCompositesInSlots } from '@/lib/wardrobe/slot-ops'
import { makeEmptyEquippedSlots } from '@/lib/schemas/wardrobe.types'
import type { EquippedSlots, WardrobeItem } from '@/lib/schemas/wardrobe.types'

/**
 * Deterministic layer order for a default outfit: oldest first, items lacking
 * `createdAt` last.
 *
 * Ordering is observable now that personal and shared defaults can occupy the
 * same slot — slot arrays are read inner-to-outer. Both sides of the wire apply
 * this so the composer's preview and the chat that opens agree.
 */
function sortForDefaultOutfit(items: WardrobeItem[]): WardrobeItem[] {
  return [...items].sort((a, b) => {
    const aTime = a.createdAt ? Date.parse(a.createdAt) : Number.POSITIVE_INFINITY
    const bTime = b.createdAt ? Date.parse(b.createdAt) : Number.POSITIVE_INFINITY
    return aTime - bTime
  })
}

export function buildDefaultOutfit(
  items: WardrobeItem[],
  reachable: Iterable<WardrobeItem> = [],
): EquippedSlots {
  return buildDefaultOutfitWithCredit(items, reachable).slots
}

/**
 * {@link buildDefaultOutfit}, also returning the `isDefault` bundles it
 * dissolved and the leaves each contributed — the wear ledger credits an
 * outfit only when its caller says one was put on.
 *
 * `items` are the candidates: what may be worn. `reachable` is everything the
 * character can reach, archived items included, and is only looked things up
 * in. An archived piece has to be found to be known as archived: a bundle whose
 * parts are all missing from the lookup is worn whole (its parts may live in a
 * store this caller cannot see), while one whose parts are all archived is not
 * worn at all.
 */
export function buildDefaultOutfitWithCredit(
  items: WardrobeItem[],
  reachable: Iterable<WardrobeItem> = [],
): { slots: EquippedSlots; wornBundles: Array<{ id: string; leafIds: string[] }> } {
  const next: EquippedSlots = makeEmptyEquippedSlots()
  for (const item of sortForDefaultOutfit(items)) {
    if (!item.isDefault || item.archivedAt) continue
    for (const slot of item.types) next[slot].push(item.id)
  }
  // A bundle marked default goes on as its parts, like every other put-on
  // gesture — the wardrobe should never open onto a card over empty slots.
  // The candidates go in last: a live item beats an archived copy of the same
  // id from a stronger tier.
  const lookup = new Map<string, WardrobeItem>()
  for (const item of reachable) lookup.set(item.id, item)
  for (const item of items) lookup.set(item.id, item)
  return dissolveCompositesInSlots(next, lookup)
}
