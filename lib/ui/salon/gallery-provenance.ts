/**
 * The line under an enlarged picture of a chat's gallery: where it came from,
 * whose it is, and when it was painted. Shared by React's
 * `ChatGalleryImageViewModal` and the Angular app's.
 *
 * Client-safe.
 *
 * @module lib/ui/salon/gallery-provenance
 */

import type { ChatGalleryEntry, ChatGallerySource } from '@/lib/photos/chat-gallery.types'

/** How each source describes itself in the line under the picture. */
const SOURCE_PHRASE: Record<ChatGallerySource, string> = {
  'story-background': 'Story background',
  avatar: 'Avatar, repainted during this conversation',
  portrait: 'Standing portrait',
  generated: 'Generated in this conversation',
  attachment: 'Attached beneath a message',
  kept: 'Brought out of a photo album',
  inline: 'Woven into the prose',
}

function formatDay(iso: string): string | null {
  const ms = new Date(iso).getTime()
  // Portraits and inline references can carry a placeholder date; a nonsense
  // day in the provenance line is worse than no day at all.
  if (!Number.isFinite(ms) || ms <= 0) return null
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/** "Generated in this conversation · Ada · painted 3 Nov · current". */
export function galleryProvenance(
  entry: Pick<ChatGalleryEntry, 'source' | 'characterName' | 'createdAt' | 'isCurrent'>,
): string {
  const day = formatDay(entry.createdAt)
  return [
    SOURCE_PHRASE[entry.source],
    entry.characterName ?? null,
    day ? `painted ${day}` : null,
    entry.isCurrent ? 'current' : null,
  ]
    .filter(Boolean)
    .join(' · ')
}
