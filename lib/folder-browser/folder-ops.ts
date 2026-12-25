/**
 * What a folder-of-items browser is given to change folders with, and how it
 * words doing so. Client-safe: pure.
 *
 * @module lib/folder-browser/folder-ops
 */

import { folderName } from '@/lib/mount-index/item-folders'
import { pluralize } from './view'

/** The folder writes a browser's own tier accepts. */
export interface ItemFolderOps {
  create: (path: string) => Promise<{ name: string }>
  rename: (path: string, name: string) => Promise<{ name: string }>
  /** Null when the person, asked something more on the way, kept the folder after all. */
  remove: (path: string) => Promise<{ movedItems: number } | null>
}

/** How a browser words its folder toasts and confirmation. */
export interface ItemFolderWording {
  /** The noun its items are counted in, e.g. `item`, `object`. */
  noun: string
  /** Where a deleted folder's contents go at the top, e.g. `the top of the wardrobe`. */
  rootPhrase: string
  created: (name: string) => string
  /** The toast after a delete that moved `count` (already pluralised) up. */
  movedUp: (count: string) => string
  /** Override the delete confirmation (the wardrobe mentions archived pieces). */
  deleteMessage?: (args: { name: string; count: number; parentLabel: string }) => string
}

/** What the confirmation says before the folder at `path`, holding `count` items, is removed into `parent`. */
export function folderDeleteMessage(wording: ItemFolderWording, path: string, parent: string, count: number): string {
  const parentLabel = parent ? `"${folderName(parent)}"` : wording.rootPhrase
  return wording.deleteMessage
    ? wording.deleteMessage({ name: folderName(path), count, parentLabel })
    : count > 0
      ? `Send its ${pluralize(count, wording.noun)} up to ${parentLabel}? Only the folder itself goes.`
      : `Remove the folder "${folderName(path)}"?`
}
