/**
 * The Atlas browser's search and its folder picker's wording. Shared by the
 * React and the Angular Atlas. Client-safe: pure.
 *
 * @module lib/atlas/browse
 */

import { describeAtlasRefusal } from '@/lib/atlas/refusal'
import type { ItemFolderPickerWording } from '@/lib/folder-browser/item-filing'
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types'
import { compareTitles } from '@/lib/utils/title-sort'

export const ATLAS_PICKER_WORDING: ItemFolderPickerWording = {
  rootLabel: 'Atlas (top level)',
  noun: 'entry',
  rootPhrase: 'the front of the atlas',
  rests: ['rests', 'rest'],
  moveNote: 'Folders are for your browsing; who is told of an entry stays exactly as it was.',
  copyNote: 'Each copy is a new entry of its own, under a fresh name.',
  describeError: describeAtlasRefusal,
}

/** Every term an entry answers to, and how it looks, for the search box. */
function haystackOf(entry: AtlasEntryWithOrigin): string {
  return [entry.name, ...(entry.aliases ?? []), entry.graphicPrompt ?? ''].join(' ').toLowerCase()
}

/** The entries `search` finds (all of them when it is blank), sorted by name. */
export function filterAtlasEntries(entries: readonly AtlasEntryWithOrigin[], search: string): AtlasEntryWithOrigin[] {
  const term = search.trim().toLowerCase()
  return entries
    .filter((entry) => !term || haystackOf(entry).includes(term))
    .sort((a, b) => compareTitles(a.name, b.name))
}
