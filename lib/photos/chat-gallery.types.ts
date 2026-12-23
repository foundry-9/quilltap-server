/**
 * One picture of a conversation, and the gallery's whole answer.
 *
 * Types only, and no import from server code: the Angular app (5.0 port)
 * names these, and a type import of the module they serve would put the whole
 * server behind it into the browser's type-check. `chat-gallery.ts` re-exports every
 * one, so server code goes on importing them from there.
 *
 * @module photos/chat-gallery.types
 */

import type { GenerationModeration } from '@/lib/schemas/mount-index.types';
import type { PhotoLinkSummary } from './photo-link-summary.types';

/**
 * Which table owns the id an entry carries: always the stored file's link
 * (`doc_mount_file_links`) since refactor 4.17 Phase 8. Kept on the entry so a
 * client can say which kind of id it is sending back.
 */
export type ChatGalleryIdKind = 'link';

/**
 * Where the image came from, as far as the chat is concerned. These are the
 * reader-facing buckets the gallery's filter chips are built from, not a
 * one-to-one map of the nine mechanisms — `attachment` covers both a user's
 * upload and a Librarian attach, and `generated` covers both entry points to
 * image generation.
 */
export type ChatGallerySource =
  | 'attachment'        // a user upload, a linked library file, a Librarian attach
  | 'generated'         // generate_image, or either Generate Image dialog
  | 'story-background'  // a backdrop the Lantern painted for this chat
  | 'avatar'            // an Aurora repaint during this chat
  | 'portrait'          // a participant's standing portrait
  | 'kept'              // re-shown out of an album by show_image
  | 'inline';           // referenced by a Markdown ![](…) in message text

export interface ChatGalleryEntry {
  /** The stored file's link id (`doc_mount_file_links.id`). */
  id: string;
  idKind: ChatGalleryIdKind;
  /** Inline-served URL (`/api/v1/files/…` or a mount-point blob). */
  url: string;
  filename: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  sha256?: string;
  /** ISO timestamp; the sort key. */
  createdAt: string;
  source: ChatGallerySource;
  /** The character this image is *of* or *by*, when known. */
  characterId?: string;
  characterName?: string;
  /** The message it hangs beneath, when one exists. */
  messageId?: string;
  /** The background the chat is showing / the avatar a character is wearing. */
  isCurrent: boolean;
  /** Whether the chat itself owns the record and may delete it. */
  deletable: boolean;
  /** How many albums already hold these bytes. */
  linkSummary?: PhotoLinkSummary;
  /**
   * Set when an uncensored profile drew these bytes (`findUncensoredImages`,
   * by sha256); null otherwise. Drives the gallery's Uncensored badge.
   */
  generationModeration?: GenerationModeration | null;
}

export interface ChatGalleryResult {
  entries: ChatGalleryEntry[];
  counts: Record<ChatGallerySource, number>;
  total: number;
}
