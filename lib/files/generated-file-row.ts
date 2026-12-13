/**
 * What a generated picture's link records about it.
 *
 * Every image path ends the same way: a storage bridge puts the bytes in a
 * store (a character vault, the Lantern Backgrounds mount, a project store, a
 * wardrobe item's folder) and answers with what it actually stored and the
 * link it wrote. The picture's record is that link's meta and subjects,
 * written beside the link by the bridge in the parent. Since refactor 4.17
 * Phase 8 part 2 there is no `files` row: `linkMetaForGenerated` (this
 * module's one export besides its types) builds the meta from what the
 * writer knows, and the writer hands it to its bridge.
 *
 * Rules it keeps for every caller:
 *
 * - **Stored, not sent.** The bridges transcode bitmaps to WebP, so what is
 *   reported about the picture (type, size, hash) is the bridge's
 *   `storedMimeType` / `sizeBytes` / `sha256`, never the input's — a vision
 *   provider rejects bytes whose declared type is wrong ("media_type X but
 *   image is Y"), and a provider-bytes hash matches no vault copy.
 * - **No label on a generated picture.** The link's caption is what
 *   `describe_image` and the blind-model fallback read as "what this picture
 *   shows"; a stub such as "Story background for: <title>" shadowed the
 *   prompt and the vision path behind it (bug 132). The prompt in the meta is
 *   the account of record.
 *
 * Dimensions are the ones measured from the stored bytes (see
 * `decodeProviderImage`); providers often return a different shape than was
 * asked for, so a requested size is never recorded.
 *
 * @module files/generated-file-row
 */

import type { FileSource, GenerationModeration } from '@/lib/schemas/mount-index.types';
import type { LinkMetaInput } from '@/lib/schemas/mount-index.types';

/** What a storage bridge reports having written. */
export interface StoredImageBytes {
  storageKey: string;
  storedMimeType: string;
  sizeBytes: number;
  /**
   * Hash of the bytes the store kept — after any transcode. Never the
   * provider's input hash: the two differ whenever the bridge re-encodes, and
   * a row carrying the input hash matches no vault copy by sha256.
   */
  sha256: string;
  /** The document-store link the write created: the picture's identity. */
  linkId?: string;
}

/**
 * What a writer knows about a generated picture before it is stored: what
 * its link's meta records (refactor 4.17 Phase 7).
 */
export interface GeneratedPicture {
  width?: number | null;
  height?: number | null;
  linkedTo: string[];
  tags?: string[];
  /** Default `'GENERATED'`. */
  source?: FileSource;
  /** The provider-bound prompt, the model that answered, and its revision. */
  generation?: {
    prompt?: string | null;
    model?: string | null;
    revisedPrompt?: string | null;
  };
  /** The avatar configuration cache key; null on every other picture. */
  generationKey?: string | null;
  /**
   * How the picture's provider came to draw it (`generationModerationOf`).
   * Passed only by avatars, story backgrounds and the image tool; every other
   * picture leaves it null.
   */
  generationModeration?: GenerationModeration | null;
}

/**
 * The link meta and subjects of a generated picture, for the storage bridge
 * that writes it (refactor 4.17 file identity spec §5.6): category, source,
 * dimensions, generation record, cache key, moderation and tags, and
 * `linkedTo` as subjects. The bridge writes them beside the link in the
 * parent, over host-RPC when the writer is a job handler, so they are never a
 * buffered write. Since Phase 8 part 2 they are the picture's only record.
 */
export function linkMetaForGenerated(picture: GeneratedPicture): { meta: LinkMetaInput; subjects: string[] } {
  return {
    meta: {
      category: 'IMAGE',
      source: picture.source ?? 'GENERATED',
      width: picture.width ?? null,
      height: picture.height ?? null,
      generationPrompt: picture.generation?.prompt ?? null,
      generationModel: picture.generation?.model ?? null,
      generationRevisedPrompt: picture.generation?.revisedPrompt ?? null,
      generationKey: picture.generationKey ?? null,
      generationModeration: picture.generationModeration ?? null,
      tags: picture.tags ?? [],
    },
    subjects: [...picture.linkedTo],
  };
}
