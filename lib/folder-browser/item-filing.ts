/**
 * Filing items of one tier into a folder of it: how the picker names what is
 * being filed, the folder it all already sits in, and what is said once it is
 * done. Shared by the React and the Angular pickers. Client-safe: pure.
 *
 * @module lib/folder-browser/item-filing
 */

import { folderCrumb, isSameFolder } from '@/lib/mount-index/item-folders'
import { pluralWord, pluralize as plural } from './view'

/** What the picker needs from a row: enough to name it and find its folder. */
export interface FileableItem {
  id: string
  title?: string | null
  name?: string | null
  folder?: string | null
}

/** The wording that makes the picker a kind's own. */
export interface ItemFolderPickerWording {
  /** The root row, e.g. `Wardrobe (top level)`. */
  rootLabel: string
  /** The noun for a count, e.g. `item` → `3 items`. */
  noun: string
  /** Where the root is, e.g. `the top of the wardrobe`. */
  rootPhrase: string
  /** How a filed thing rests, singular and plural: `hangs` / `hang`. */
  rests: [string, string]
  moveNote: string
  copyNote: string
  /** The toast for a refusal. */
  describeError: (error: unknown, fallback: string) => string
}

/** What is being filed, for the title: the one item's name, or a count. */
export function filingSubject(items: readonly FileableItem[], noun: string): string {
  return items.length === 1 ? `"${items[0].title || items[0].name || ''}"` : plural(items.length, noun)
}

/** The folder every item already sits in, or null when they differ. */
export function sharedFolder(items: readonly FileableItem[]): string | null {
  const first = items[0]?.folder ?? ''
  return items.every((i) => isSameFolder(i.folder ?? '', first)) ? first : null
}

/** What is said once items are filed in `folder`; `filed` is what the server answered. */
export function filedMessage(
  mode: 'move' | 'copy',
  items: readonly FileableItem[],
  folder: string,
  filed: ReadonlyArray<{ folder?: string | null }>,
  wording: ItemFolderPickerWording,
): string {
  const one = items.length === 1
  const subject = filingSubject(items, wording.noun)
  const where = folder ? `"${folderCrumb(filed[0]?.folder || folder)}"` : wording.rootPhrase
  const rests = wording.rests[one ? 0 : 1]
  return mode === 'copy'
    ? `${one ? 'A copy' : 'Copies'} of ${subject} now ${rests} in ${where}`
    : `${subject} now ${rests} in ${where}`
}

/** What is said when filing failed and the server gave no words of its own. */
export function filingFailure(mode: 'move' | 'copy', wording: ItemFolderPickerWording): string {
  return `The ${pluralWord(wording.noun)} would not be ${mode === 'copy' ? 'copied' : 'moved'}`
}
