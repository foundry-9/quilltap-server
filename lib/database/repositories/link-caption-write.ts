/**
 * The one statement that writes a link's caption, and with it the album record
 * that says the same caption.
 *
 * What an album keeps about a picture is Markdown in its link's `extractedText`,
 * and the caption is a sentence of it. How that sentence is written is the
 * caller's to know (`withCaption`, `lib/photos/keep-image-markdown.ts`), so the
 * caller hands in the function and the record is read and written here, in one
 * unit of work with the caption.
 *
 * @module database/repositories/link-caption-write
 */

import { logger } from '@/lib/logger';
import { sha256OfString } from '@/lib/utils/sha256';
import { unitOfWork } from '../unit-of-work';

/** What the link has when the caption is written, for the album record to be rewritten from. */
export interface TextBeforeCaption {
  relativePath: string;
  extractedText: string;
}

/** Answer the album record with the new caption in it, or null to leave the link's text as it is. */
export type RewriteAlbumRecord = (before: TextBeforeCaption) => string | null;

/** What the write left on the link. */
export interface WrittenCaption {
  mountPointId: string;
  relativePath: string;
  descriptionUpdatedAt: string;
  extractedText: string | null;
  extractedTextSha256: string | null;
}

/**
 * Write the caption of a link while it holds the file `fileId`. Null, with
 * nothing written, when the link is gone or holds another file by now.
 * `rewriteRecord` is asked only when the link has text; whether that text is a
 * record is for it to say.
 */
export function writeLinkCaption(
  linkId: string,
  fileId: string,
  description: string,
  rewriteRecord?: RewriteAlbumRecord,
): WrittenCaption | null {
  return unitOfWork('mountIndex', 'Caption', ({ db }) => {
    const link = db.prepare(
      `SELECT mountPointId, relativePath, extractedText, extractedTextSha256
         FROM doc_mount_file_links WHERE id = ? AND fileId = ?`
    ).get(linkId, fileId) as Omit<WrittenCaption, 'descriptionUpdatedAt'> | undefined;
    if (!link) {
      logger.debug('The link holds another file by now; its caption was not written', { linkId, fileId });
      return null;
    }

    const { mountPointId, relativePath } = link;
    const record = link.extractedText?.trim()
      ? rewriteRecord?.({ relativePath, extractedText: link.extractedText }) ?? null
      : null;
    const extractedText = record ?? link.extractedText;
    const extractedTextSha256 = record === null ? link.extractedTextSha256 : sha256OfString(record);
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE doc_mount_file_links
          SET description = ?, descriptionUpdatedAt = ?, updatedAt = ?
              ${record === null ? '' : ', extractedText = ?, extractedTextSha256 = ?'}
        WHERE id = ?`
    ).run(description, now, now, ...(record === null ? [] : [extractedText, extractedTextSha256]), linkId);
    logger.debug('Wrote the caption of a link', {
      linkId, fileId, length: description.length, recordRewritten: record !== null,
    });
    return { mountPointId, relativePath, descriptionUpdatedAt: now, extractedText, extractedTextSha256 };
  });
}
