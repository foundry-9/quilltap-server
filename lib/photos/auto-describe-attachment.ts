/**
 * Auto-describe chat image attachments.
 *
 * When a user uploads an image into a chat, this orchestrator runs it
 * through the configured vision profile (with the uncensored fallback wired
 * up in `generateImageDescription`) and persists the result so the
 * description is later useful to:
 *
 *  - **doc_mount_file_links.description** — every "blank" link to the same
 *    bytes (chat upload, project upload, etc.) gets the description as its
 *    caption and its per-link text. A link that has a caption keeps it, and
 *    kept-image links carry rich Markdown: both are left alone. An SVG its
 *    store keeps as a document gets the caption only. The caption is the
 *    stored file's description (refactor 4.17 file identity spec §5.5); no
 *    `files` row is written (Phase 8 part 2).
 *  - **chunks + embeddings** — the description is chunked, written into the
 *    mount-index chunks table, and queued for embedding so search ("the
 *    photo of the kettle on the windowsill") surfaces the image even though
 *    it's not a text document. A diagram file is never chunked, so an SVG kept
 *    as a document is left out.
 *
 * The function is fire-and-forget from the upload path: callers should
 * `void autoDescribeChatImageAttachment(...)` and not await the result —
 * vision calls take 5-15 seconds and shouldn't block the upload response.
 *
 * A picture that is closed to embedding (`isPictureClosed`) is not sent unless
 * somebody asked for its description (`askedFor`).
 *
 * @module photos/auto-describe-attachment
 */

import { storeTakesWrites } from '@/lib/mount-index/store-write-guard';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback';
import { findStoredFilesByLinkIds, storedFileNameOf, storedMimeTypeOf } from '@/lib/files/stored-file-records';
import { storedFileCaption } from '@/lib/files/stored-file-caption';
import { readStoredFileBytes, storedFileUrl } from '@/lib/files/stored-file-ref';
import { chunkAndInsertExtractedText } from './chunk-extracted-text';
import { sha256OfString } from './keep-image-markdown';
import { isPictureClosed } from '@/lib/doc-edit/document-policy';
import { isStoredSvgDocument } from '@/lib/mount-index/path-utils';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import type { getRepositories } from '@/lib/database/repositories';
import { readOr } from '@/lib/database/repositories/read-or';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import type { FileAttachment } from '@/lib/llm/base';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('Photos:AutoDescribe');

export interface AutoDescribeInput {
  /** The stored file to describe: its link id. */
  linkId: string;
  userId: string;
  /** The chat the image arrived in, if any — its Concierge state decides whether the uncensored vision fallback may stand in. */
  chatId?: string | null;
  repos: ReturnType<typeof getRepositories>;
  /**
   * Put the bytes to the vision model even when a generation prompt or
   * caption is on file (`describe_image` with `look: true`, #661). Without
   * it the describer reuses what is on file, as the upload path always has.
   */
  freshLook?: boolean;
  /**
   * Write the result onto the blank links to these bytes (default true).
   * False returns what the vision model saw and writes nothing — the caption
   * guard below protects the write, so it is skipped too. `describe_image`
   * passes false for a picture whose caption is a label (#661): an existing
   * description is never overwritten.
   */
  save?: boolean;
  /**
   * A person or a character asked for this picture to be described
   * (`describe_image`). Left out, Quilltap does it of its own accord, and a
   * closed picture is not sent.
   */
  askedFor?: boolean;
}

export interface AutoDescribeOutput {
  linksUpdated: number;
  description: string | null;
  /** Reason a non-success result returned without persisting anything. */
  skipReason?:
    | 'not-found'
    | 'not-image'
    | 'no-sha'
    | 'no-bytes'
    | 'describe-failed'
    /** Every blank link to the bytes is in a store that takes no write now: nobody was asked. */
    | 'store-shut'
    /** The picture is closed to embedding, and nobody asked for its description. */
    | 'closed'
    | 'already-described';
}

const EMPTY_RESULT: AutoDescribeOutput = {
  linksUpdated: 0,
  description: null,
};

/** Whether a link's store takes a write now. One that cannot be asked is left, and keeps nothing from the others. */
async function takesDescription(link: DocMountFileLinkWithContent): Promise<boolean> {
  try {
    return await storeTakesWrites(link.mountPointId, 'photos.autoDescribe');
  } catch (error) {
    logger.warn('auto-describe: could not ask the store of a link; the link is left as it is', {
      linkId: link.id, mountPointId: link.mountPointId, error: getErrorMessage(error),
    });
    return false;
  }
}

/**
 * The "blank" links to a picture's bytes, parted by whether their store takes a
 * write now. A link with a caption or a text of its own is in neither.
 *
 * An SVG kept as a document and a blob of the same bytes have content rows of
 * their own, and the lookup by hash finds one of them: the described file's own
 * row is always asked too.
 */
async function blankLinksTo(described: { id: string; fileId: string; sha256: string }, repos: AutoDescribeInput['repos']) {
  const sameBytes = await readOr(null, () => repos.docMountFiles.findBySha256(described.sha256), 'the description goes to one kind of copy only');
  const writable: DocMountFileLinkWithContent[] = [];
  let shut = 0;
  for (const contentId of new Set([described.fileId, ...(sameBytes ? [sameBytes.id] : [])])) {
    // The description may be paid for by now, and its caller uses it either way.
    const links = await readOr([], () => repos.docMountFileLinks.findByFileId(contentId), 'the description is answered and not stored');
    for (const link of links) {
      const hasExtractedText = (link.extractedText ?? '').trim().length > 0;
      if (hasExtractedText || storedFileCaption(link)) {
        logger.debug('auto-describe: left a link that has its own caption or text', {
          describedLinkId: described.id,
          linkId: link.id,
          hasExtractedText,
        });
      } else if (await takesDescription(link)) {
        writable.push(link);
      } else {
        shut++;
        logger.debug('auto-describe: left a link whose store takes no write', { describedLinkId: described.id, linkId: link.id, mountPointId: link.mountPointId });
      }
    }
  }
  return { writable, shut };
}

/**
 * Run the describe pipeline for a single stored file. Safe to call repeatedly
 * — when the file already carries a caption (its link's, or for a file stored
 * before refactor 4.17 Phase 8 part 2 its `files` row's), the call
 * short-circuits before invoking the vision LLM. With `save: false` it always
 * describes and never writes.
 */
export async function autoDescribeChatImageAttachment(
  input: AutoDescribeInput
): Promise<AutoDescribeOutput> {
  const { linkId, userId, repos, chatId } = input;
  const freshLook = input.freshLook ?? false;
  const save = input.save ?? true;

  const [record] = await findStoredFilesByLinkIds([linkId], repos);
  if (!record) {
    logger.debug('auto-describe: no stored file under this link id', { linkId });
    return { ...EMPTY_RESULT, skipReason: 'not-found' };
  }
  const { link } = record;
  const mimeType = storedMimeTypeOf(link);
  if (!mimeType.startsWith('image/')) {
    return { ...EMPTY_RESULT, skipReason: 'not-image' };
  }
  if (!link.sha256) {
    return { ...EMPTY_RESULT, skipReason: 'no-sha' };
  }
  if (!input.askedFor && isPictureClosed(link)) {
    logger.info('auto-describe: not described; the picture is closed to embedding', { linkId });
    return { ...EMPTY_RESULT, skipReason: 'closed' };
  }
  const caption = storedFileCaption(link);
  if (save && caption && caption.trim().length > 0) {
    logger.debug('auto-describe: the stored file already has a caption', { linkId });
    return { ...EMPTY_RESULT, skipReason: 'already-described' };
  }

  // Nobody is paid for a description that no copy could keep: the next question
  // about the picture would pay again.
  if (save) {
    const { writable, shut } = await blankLinksTo(link, repos);
    if (writable.length === 0 && shut > 0) {
      logger.info('auto-describe: not described; no store of the picture takes a write now', { linkId, shut });
      return { ...EMPTY_RESULT, skipReason: 'store-shut' };
    }
  }

  const bytes = await readStoredFileBytes(link);
  if (!bytes || bytes.bytes.length === 0) {
    logger.warn('auto-describe: failed to read bytes for the stored file', { linkId });
    return { ...EMPTY_RESULT, skipReason: 'no-bytes' };
  }
  const buffer = bytes.bytes;

  const fileAttachment: FileAttachment = {
    id: linkId,
    filepath: storedFileUrl(linkId),
    filename: storedFileNameOf(link),
    mimeType,
    size: buffer.length,
    data: buffer.toString('base64'),
  };

  logger.debug('auto-describe: sending the picture to the describer', { linkId, freshLook, save });
  const result = await generateImageDescription(fileAttachment, repos, userId, { chatId, freshLook });
  if (result.type !== 'image_description' || !result.imageDescription) {
    logger.info('auto-describe: vision describe did not produce a description', {
      linkId,
      type: result.type,
      error: result.error,
    });
    return { ...EMPTY_RESULT, skipReason: 'describe-failed' };
  }

  const description = result.imageDescription.trim();

  if (!save) {
    logger.info('auto-describe: described without saving', {
      linkId,
      descriptionLength: description.length,
      usedUncensoredFallback: result.processingMetadata?.usedUncensoredFallback ?? false,
    });
    return { linksUpdated: 0, description };
  }

  // Update every "blank" hard link to these bytes — chat uploads, project
  // uploads, etc. — with the description as both per-mount metadata
  // (`description`) and per-mount text (`extractedText`). Kept-image links
  // already carry rich Markdown and are left untouched, and so is a link with
  // a caption: a person may have typed it, on another copy or on this one
  // while the picture was being described, so the links are read again here. A
  // link in a store that is switched off or being converted is left as well.
  let linksUpdated = 0;
  const touchedMountPoints = new Set<string>();
  const extractedTextSha256 = sha256OfString(description);
  const now = new Date().toISOString();
  for (const link of (await blankLinksTo(record.link, repos)).writable) {
    try {
      if (isStoredSvgDocument(link)) {
        // The caption only. Text on an SVG's link marks a picture with a
        // record: the next edit would turn the document back into a blob
        // (`findPictureRecordLink`). Its own text is its code.
        await repos.docMountFileLinks.update(link.id, { description, descriptionUpdatedAt: now });
        linksUpdated += 1;
        logger.debug('auto-describe: captioned an SVG kept as a document', { describedLinkId: linkId, linkId: link.id });
        continue;
      }
      await repos.docMountFileLinks.update(link.id, {
        description,
        descriptionUpdatedAt: now,
        extractedText: description,
        extractedTextSha256,
        extractionStatus: 'converted',
      });
      await chunkAndInsertExtractedText({
        linkId: link.id,
        mountPointId: link.mountPointId,
        relativePath: link.relativePath,
        extractedText: description,
        repos,
      });
      touchedMountPoints.add(link.mountPointId);
      linksUpdated += 1;
    } catch (error) {
      logger.warn('auto-describe: failed to update link', {
        describedLinkId: linkId,
        linkId: link.id,
        error: getErrorMessage(error),
      });
    }
  }

  // Queue embedding generation for every mount we wrote chunks into so the
  // new text becomes searchable.
  for (const mountPointId of touchedMountPoints) {
    try {
      await enqueueEmbeddingJobsForMountPoint(mountPointId);
    } catch (error) {
      logger.warn('auto-describe: failed to enqueue embedding for mount', {
        mountPointId,
        error: getErrorMessage(error),
      });
    }
  }

  logger.info('auto-describe: completed', {
    linkId,
    linksUpdated,
    descriptionLength: description.length,
    usedUncensoredFallback: result.processingMetadata?.usedUncensoredFallback ?? false,
  });

  return {
    linksUpdated,
    description,
  };
}
