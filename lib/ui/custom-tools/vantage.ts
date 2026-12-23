/**
 * Whose wardrobe or inventory Pascal's Workbench is looking at, as a select
 * holds it and as the screen names it. Shared by both UIs (5.0 port).
 *
 * @module lib/ui/custom-tools/vantage
 */

import type { CustomToolDestinations } from '@/lib/pascal/workbench.types'
import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types'
import {
  GENERAL_WARDROBE_NAME,
  decodeWardrobeContainer,
  encodeWardrobeContainer,
  type WardrobeOrigin,
} from '@/lib/wardrobe/wardrobe-container'

export const NONE_VALUE = 'none'

/** A vantage as a `<select>` value: `none`, `char:<id>`, or an encoded container. */
export function encodeWardrobeVantage(vantage: WardrobeVantage): string {
  if (vantage.kind === 'character') return `char:${vantage.characterId}`
  if (vantage.kind === 'container') return encodeWardrobeContainer(vantage.container)
  return NONE_VALUE
}

/** Parse a `<select>` value back into a vantage; anything mangled reads as `none`. */
export function decodeWardrobeVantage(value: string): WardrobeVantage {
  if (value.startsWith('char:')) {
    const characterId = value.slice('char:'.length)
    return characterId ? { kind: 'character', characterId } : { kind: 'none' }
  }
  const container = value === NONE_VALUE ? null : decodeWardrobeContainer(value)
  return container ? { kind: 'container', container } : { kind: 'none' }
}

/**
 * The vantage as an origin — the character's or the store's name — so reach
 * and origin labels are spelled by the same functions the wardrobe dialog
 * uses. Null for `none`, or for an id the destinations no longer list.
 */
export function wardrobeVantageOrigin(
  vantage: WardrobeVantage,
  destinations: CustomToolDestinations | undefined,
): WardrobeOrigin | null {
  if (vantage.kind === 'none') return null
  if (vantage.kind === 'character') {
    const character = destinations?.characters.find((c) => c.characterId === vantage.characterId)
    return { scope: 'character', id: vantage.characterId, name: character?.characterName ?? '' }
  }
  const { container } = vantage
  switch (container.scope) {
    case 'general':
      return { scope: 'general', id: null, name: GENERAL_WARDROBE_NAME }
    case 'project': {
      const project = destinations?.projects.find((p) => p.projectId === container.id)
      return { scope: 'project', id: container.id, name: project?.projectName ?? 'this project' }
    }
    case 'group': {
      const group = destinations?.groups.find((g) => g.groupId === container.id)
      return { scope: 'group', id: container.id, name: group?.groupName ?? 'this group' }
    }
    case 'character':
      return { scope: 'character', id: container.id, name: '' }
  }
}

/** The vantage's display name: "Imogen", "Quilltap General", "Thornfield"… */
export function wardrobeVantageName(
  vantage: WardrobeVantage,
  destinations: CustomToolDestinations | undefined,
): string | null {
  const origin = wardrobeVantageOrigin(vantage, destinations)
  if (!origin) return null
  return origin.name || (origin.scope === 'character' ? 'this character' : null)
}

/** What the vantage is browsed for: garments, objects, or both (a tool with both kinds of effect). */
export type VantageBrowsing = 'wardrobe' | 'inventory' | 'both'

/** The nouns each kind of browsing is spoken of in. */
export const BROWSING_WORDS: Record<VantageBrowsing, { store: string; stores: string; things: string; shared: string }> = {
  wardrobe: { store: 'wardrobe', stores: 'wardrobes', things: 'garments', shared: 'Shared wardrobes' },
  inventory: { store: 'inventory', stores: 'inventories', things: 'objects', shared: 'Shared inventories' },
  both: { store: 'wardrobe and inventory', stores: 'wardrobes and inventories', things: 'garments and objects', shared: 'Shared stores' },
}

