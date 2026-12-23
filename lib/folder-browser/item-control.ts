/**
 * The words of the tiered control dialogs (the Wardrobe's, the Inventory's,
 * the Atlas's, Disguises') and the display name of the container one is
 * browsing. Shared by the React and the Angular dialogs. Client-safe: pure.
 *
 * @module lib/folder-browser/item-control
 */

import { GENERAL_WARDROBE_NAME, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container'
import type { ContainerCatalogue } from './container-catalogue'
import type { ItemKind } from './item-kind'

export interface ItemControlCopy {
  title: string
  selectLabel: string
  placeholder: string
  /** The browsed container's label when it is a character's. */
  characterLabel: (name: string | null) => string
  project: string
  group: string
  /** The note under the select for a shared (non-character) container. */
  sharedNote: (reach: string) => string
}

export const ITEM_CONTROL_COPY: Record<ItemKind, ItemControlCopy> = {
  wardrobe: {
    title: 'Wardrobe',
    selectLabel: 'Wardrobe:',
    placeholder: 'Select a wardrobe',
    characterLabel: (name) => name ?? '',
    project: 'This project',
    group: 'This group',
    sharedNote: (reach) =>
      `Browsing a shared wardrobe — items here can be worn by every character who can reach this ${reach}. ` +
      'Edit, duplicate, or delete them freely; pick a character above to dress someone.',
  },
  inventory: {
    title: 'Inventory',
    selectLabel: 'Inventory:',
    placeholder: 'Select an inventory',
    characterLabel: (name) => `${name ?? 'this character'}'s inventory`,
    project: 'this project',
    group: 'this group',
    sharedNote: (reach) =>
      `A shared inventory — every character who can reach this ${reach} can carry what is here, ` +
      'and its archetypes can be instantiated by any of them.',
  },
  atlas: {
    title: 'The Atlas',
    selectLabel: 'Atlas:',
    placeholder: 'Select an atlas',
    characterLabel: (name) => `${name ?? 'this character'}'s private atlas`,
    project: 'this project',
    group: 'this group',
    sharedNote: (reach) =>
      `A shared atlas — every character who can reach this ${reach} is told what is written here ` +
      'whenever one of its entries is spoken of, and the painters consult it before they draw.',
  },
  disguises: {
    title: 'Disguises',
    selectLabel: 'Disguises:',
    placeholder: 'Select a shelf of disguises',
    characterLabel: (name) => `${name ?? 'this character'}'s own disguises`,
    project: 'this project',
    group: 'this group',
    sharedNote: (reach) =>
      `A shared shelf — the operator may put these disguises on any character who can reach this ${reach}. ` +
      'No character can read them.',
  },
}

/** The display name of a container, as an editor's "kept in" note spells it. */
export function itemContainerLabel(
  kind: ItemKind,
  container: WardrobeContainer | null,
  catalogue: Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>,
): string {
  if (!container) return ''
  const copy = ITEM_CONTROL_COPY[kind]
  switch (container.scope) {
    case 'character':
      return copy.characterLabel(catalogue.characters.find((c) => c.id === container.id)?.name ?? null)
    case 'general':
      return GENERAL_WARDROBE_NAME
    case 'project':
      return catalogue.projects.find((p) => p.id === container.id)?.name ?? copy.project
    case 'group':
      return catalogue.groups.find((g) => g.id === container.id)?.name ?? copy.group
  }
}
