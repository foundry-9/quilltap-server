/**
 * What a listed file's row and tile say, for both UIs: the glyph for its
 * kind, the ⋮ labels, the Avatar Rolls note and the modified-date format.
 *
 * @module lib/library/document-item
 */

import type { IconName } from '@/lib/icons/registry'
import type { PreviewKind } from '@/lib/folder-browser/preview-kind'
import type { LibraryItemAction } from '@/lib/library/views'
import type { LibraryEntry } from '@/lib/library/source'

export const KIND_ICONS: Record<PreviewKind, IconName> = {
  image: 'image',
  pdf: 'file',
  docx: 'file',
  markdown: 'book',
  diagram: 'layers',
  text: 'file',
  unsupported: 'file',
}

export const ACTION_LABELS: Record<LibraryItemAction, string> = {
  open: 'Open',
  'set-avatar': 'Set as avatar',
  'keep-in-album': 'Keep in the photo album',
  rename: 'Rename',
  move: 'Move to…',
  copy: 'Copy to…',
  link: 'Hard link to…',
  'show-links': 'Where else this appears…',
  unlink: 'Unlink from its twins',
  describe: 'Edit description…',
  workbench: "Open in Pascal's Workbench",
  download: 'Download',
  share: 'Share…',
  delete: 'Delete',
}

/**
 * What a row or tile says of an Avatar Rolls entry under its name: whether
 * it is the portrait, kept in the album, and shown in chats. Null elsewhere.
 */
export function rollNote(entry: LibraryEntry): string | null {
  if (!entry.roll) return null
  const parts: string[] = []
  if (entry.roll.isPortrait) parts.push('Portrait')
  if (entry.roll.inAlbum) parts.push('In the album')
  if (entry.roll.usedInChatCount > 0) {
    parts.push(`Shown in ${entry.roll.usedInChatCount} chat${entry.roll.usedInChatCount === 1 ? '' : 's'}`)
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

export function formatModified(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
