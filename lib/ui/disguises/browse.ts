/**
 * The Disguises browser's search and its folder picker's wording. Shared by
 * the React and the Angular Disguises. Client-safe: pure.
 *
 * @module lib/ui/disguises/browse
 */

import type { ItemFolderPickerWording } from '@/lib/folder-browser/item-filing'
import type { DisguiseWithOrigin } from '@/lib/schemas/disguise.types'
import { compareTitles } from '@/lib/utils/title-sort'
import { describeDisguiseRefusal } from './refusal'

export const DISGUISE_PICKER_WORDING: ItemFolderPickerWording = {
  rootLabel: 'Disguises (top level)',
  noun: 'disguise',
  rootPhrase: 'the front of the shelf',
  rests: ['hangs', 'hang'],
  moveNote: 'Folders are for your browsing; who may wear a disguise stays exactly as it was.',
  copyNote: 'Each copy is a new disguise of its own, under a fresh name.',
  describeError: describeDisguiseRefusal,
}

/** Every term a disguise answers to, and who it claims to be, for the search box. */
function haystackOf(disguise: DisguiseWithOrigin): string {
  return [disguise.name, ...(disguise.aliases ?? []), disguise.identity ?? ''].join(' ').toLowerCase()
}

/** The disguises `search` finds (all of them when it is blank), sorted by name. */
export function filterDisguises(disguises: readonly DisguiseWithOrigin[], search: string): DisguiseWithOrigin[] {
  const term = search.trim().toLowerCase()
  return disguises
    .filter((disguise) => !term || haystackOf(disguise).includes(term))
    .sort((a, b) => compareTitles(a.name, b.name))
}
