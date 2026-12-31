/**
 * Mount-index reindex helper
 *
 * The operator's reindex over a scoped set of doc_mount_file_links rows. It
 * is not an indexer: it picks the links (the path scope, and which of them
 * need work), hands each to the store's one indexer, and counts what came
 * back. A file on disk is indexed by `processMountFile`
 * (`lib/mount-index/scanner.ts`); a database store's file by
 * `reindexDatabaseStoreFile` (`lib/doc-edit/reindex-file.ts`), after its
 * blob's text is derived again by `extractBlobText`
 * (`lib/mount-index/store-file.ts`); a picture's text by `rechunkPictureText`
 * (`lib/photos/chunk-extracted-text.ts`). The link's type, policy flags, checksum
 * and size are theirs to write (#426).
 *
 * Synchronous within the request, in the parent process — the scanner is
 * synchronous too, so this matches the established pattern and avoids
 * introducing a new background-job type.
 *
 * @module mount-index/reindex
 */

import { guardStoreWriteById } from './store-write-guard';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { reindexDatabaseStoreFile } from '@/lib/doc-edit/reindex-file';
import { chunksToEmbed, storeTakesVectors } from './chunks-to-embed';
import { resolveFsAbsolute } from './file-ops';
import { findUploadApartFromDisk, isUploadWithoutFile } from './indexed-place';
import { FileOpError } from './file-op-error';
import { isExtractableBlobPath, normaliseRelativePath } from './path-utils';
import { detectFileType, indexedFileType, processMountFile } from './scanner';
import { rechunkPictureText } from '@/lib/photos/chunk-extracted-text';
import { extractBlobText } from './store-file';
import { isInsideStoreFolder, sameStorePath } from './store-path-fold';
import type {
  DocMountPoint,
  DocMountFileLinkWithContent,
} from '@/lib/schemas/mount-index.types';
import { isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:Reindex');

export interface ReindexOptions {
  /**
   * Optional path scope. Matches the link exactly (single file) or — if it
   * names a folder — every link beneath it, compared as the store compares
   * paths (ASCII case folded). Normalised by `normaliseRelativePath`.
   */
  path?: string;
  /**
   * Without `force`, only links in `none`, `pending`, `failed`, or `skipped`
   * extraction state are processed. Text-native files (already their own
   * plaintext), and any file or picture whose text is on its link, are
   * skipped unless the link has no chunks yet. With `force`,
   * everything in scope is re-extracted.
   */
  force?: boolean;
}

export interface ReindexResult {
  processed: number;
  succeeded: number;
  failed: number;
  skipped: number;
  errors: Array<{ relativePath: string; error: string }>;
}

/**
 * The scope as a store path (`normaliseRelativePath`; the root is no scope).
 * A traversing scope is a FileOpError('INVALID_PATH').
 */
function normalisePathScope(p: string | undefined): string | null {
  if (!p) return null;
  const scope = normaliseRelativePath(p, { allowRoot: true });
  return scope === '' ? null : scope;
}

/**
 * The link is the scope, or inside it, by the store's fold: a row stored as
 * `lore/notes.md` is in the scope `Lore`.
 */
function linkMatchesScope(link: DocMountFileLinkWithContent, scope: string | null): boolean {
  if (scope == null) return true;
  return sameStorePath(link.relativePath, scope) || isInsideStoreFolder(link.relativePath, scope);
}

/**
 * A picture that holds text: an album's record or a description. No indexer
 * reads its type, and its text is on the link, whichever store it is in.
 */
const isPictureWithText = (link: DocMountFileLinkWithContent): boolean =>
  detectFileType(link.relativePath) === null && !!link.extractedText?.trim();

/**
 * Whether the reindex takes this link. The type is the store's own gate
 * (`indexedFileType`), read from the path as every indexer reads it, never
 * the type the link was last indexed as. A picture's text is taken when it has
 * no chunks, as a text file is.
 */
function shouldProcess(
  mountPoint: DocMountPoint,
  link: DocMountFileLinkWithContent,
  force: boolean,
): boolean {
  if (isPictureWithText(link)) return force || (link.chunkCount ?? 0) === 0;
  const fileType = indexedFileType(mountPoint, link.relativePath);
  if (!fileType) return false;
  if (force) return true;
  // Text-native: only if no chunks exist yet (rare; usually they're chunked at scan time).
  if (isTextDocumentFileType(fileType)) {
    return (link.chunkCount ?? 0) === 0;
  }
  // PDF / DOCX: those whose text has not been extracted, or was and has no chunks.
  if (link.extractedText?.trim() && (link.chunkCount ?? 0) === 0) return true;
  const status = link.extractionStatus;
  return status === 'none' || status === 'pending' || status === 'failed' || status === 'skipped';
}

/** One link's reindex: done, left alone, or why it failed. */
type LinkOutcome = { status: 'done' } | { status: 'skipped' } | { status: 'failed'; error: string };

const EMPTY_TEXT = 'extractor returned empty text';

/**
 * A file in a folder-backed store: the scanner's own pass
 * (`processMountFile`, indexing lock included), at the store's own door to
 * its folder (`resolveFsAbsolute`). It reads the bytes, and writes the
 * chunks, the policy flags, the SHA-256 and the size.
 *
 * Unchanged bytes are indexed again when the operator forces it, and when
 * the link has no chunks: the checksum says the bytes are known, not that
 * they were ever chunked.
 */
async function reindexFolderLink(
  mountPoint: DocMountPoint,
  link: DocMountFileLinkWithContent,
  force: boolean,
): Promise<LinkOutcome> {
  const reread = force || (link.chunkCount ?? 0) === 0;
  const outcome = await processMountFile(
    mountPoint,
    resolveFsAbsolute(mountPoint, link.relativePath),
    link.relativePath,
    { force: reread },
  );
  logger.debug('Reindexed a file on disk', {
    mountPointId: mountPoint.id,
    relativePath: link.relativePath,
    forced: reread,
    status: outcome.status,
  });
  switch (outcome.status) {
    case 'new':
    case 'modified':
      return outcome.chunksCreated > 0 ? { status: 'done' } : { status: 'failed', error: EMPTY_TEXT };
    case 'unchanged':
      return { status: 'done' };
    case 'empty':
      return { status: 'failed', error: EMPTY_TEXT };
    case 'in-cloud':
    case 'unsupported':
    case 'names-unknown':
    case 'closure-kept':
    case 'beside-upload':
      // Not indexed: a cloud placeholder is not downloaded for a reindex, and
      // the gate is the indexer's to apply.
      return { status: 'skipped' };
  }
}

/**
 * A file in a database-backed store, or an upload a folder-backed store keeps in
 * the database. A blob's text (a PDF, a DOCX, an
 * uploaded text file) is derived from its bytes again where it is missing or
 * the operator forces it — `extractBlobText`, the one place that happens —
 * and then the store's one indexer chunks the text the index holds and sets
 * the link's policy flags (`reindexDatabaseStoreFile`).
 */
async function reindexDatabaseLink(
  mountPoint: DocMountPoint,
  link: DocMountFileLinkWithContent,
  force: boolean,
): Promise<LinkOutcome> {
  const repos = getRepositories();
  const relativePath = link.relativePath;

  if ((force || link.extractionStatus !== 'converted') && isExtractableBlobPath(relativePath)) {
    const blob = await repos.docMountBlobs.findByMountPointAndPath(mountPoint.id, relativePath);
    if (blob) {
      const data = await repos.docMountBlobs.readData(blob.id);
      if (!data) return { status: 'failed', error: `No blob bytes for ${relativePath}` };
      const hasText = await extractBlobText({
        blobId: blob.id,
        linkId: link.id,
        relativePath,
        data,
        mountPointId: mountPoint.id,
      });
      logger.debug('Derived the text of a blob again for a reindex', {
        mountPointId: mountPoint.id,
        relativePath,
        hasText,
      });
      if (!hasText) {
        // extractBlobText records why on the link and never throws; the
        // file's old chunks describe text that is gone, so the indexer
        // retires them below.
        const now = await reindexDatabaseStoreFile(mountPoint, relativePath);
        const after = await repos.docMountBlobs.findByMountPointAndPath(mountPoint.id, relativePath);
        if (after && after.id !== blob.id && now.status === 'rechunked') {
          logger.debug('The file was replaced while its text was derived; the new one is indexed', {
            mountPointId: mountPoint.id, relativePath,
          });
          return { status: 'done' };
        }
        return { status: 'failed', error: after?.extractionError || EMPTY_TEXT };
      }
    }
  }

  const outcome = await reindexDatabaseStoreFile(mountPoint, relativePath);
  logger.debug('Reindexed a database-backed file', {
    mountPointId: mountPoint.id,
    relativePath,
    status: outcome.status,
  });
  switch (outcome.status) {
    case 'rechunked':
      return { status: 'done' };
    case 'textless':
      return { status: 'failed', error: EMPTY_TEXT };
    case 'no-link':
      return { status: 'failed', error: 'the file has no link row' };
    case 'theme-draft':
    case 'unsupported':
      return { status: 'skipped' };
  }
}

/**
 * Whether a link's text is read from the database. In a folder-backed store that
 * is an upload with nothing on disk at its path, or whose path now leads to another
 * file. The entry's `source` alone does not say so: in earlier versions the conversion of
 * another store re-pointed a hard link's entry at the database, though its file stays on disk here.
 */
async function isReadFromDatabase(mountPoint: DocMountPoint, link: DocMountFileLinkWithContent): Promise<boolean> {
  if (mountPoint.mountType === 'database') return true;
  if (link.source !== 'database') return false;
  if (await findUploadApartFromDisk(mountPoint, link.relativePath)) return true;
  let absolutePath = '';
  try {
    absolutePath = resolveFsAbsolute(mountPoint, link.relativePath);
  } catch (err) {
    // The path leads nowhere in the store, so no file on disk stands in for the upload.
    if (!(err instanceof FileOpError) || err.code !== 'INVALID_PATH') throw err;
  }
  const held = await isUploadWithoutFile(mountPoint.id, link.relativePath, absolutePath);
  logger.debug('Asked the disk about an entry that says its bytes are in the database', {
    mountPointId: mountPoint.id, relativePath: link.relativePath, held,
  });
  return held;
}

/** Refuse to index the files of a store that takes no write now. */
async function refuseWhenShut(mountPointId: string, relativePath?: string): Promise<void> {
  await guardStoreWriteById(mountPointId, 'index', { door: 'reindexLinks', relativePath });
}

/**
 * Hand one link to its store's indexer. A folder-backed store's files are on
 * disk, but for the uploads it keeps in the database, which are read from there
 * as a database store's are. Each indexer takes the file's indexing
 * lock itself, so it is not taken here.
 */
async function reindexLink(
  mountPoint: DocMountPoint,
  link: DocMountFileLinkWithContent,
  force: boolean,
): Promise<LinkOutcome> {
  // Asked again for each: a large store takes a while, and may be switched off meanwhile.
  await refuseWhenShut(mountPoint.id, link.relativePath);
  try {
    if (isPictureWithText(link)) {
      const outcome = await rechunkPictureText(link, getRepositories(), { force });
      return outcome === 'no-text' ? { status: 'skipped' } : { status: 'done' };
    }
    return await isReadFromDatabase(mountPoint, link)
      ? await reindexDatabaseLink(mountPoint, link, force)
      : await reindexFolderLink(mountPoint, link, force);
  } catch (err) {
    logger.warn('Reindex failed for link', {
      mountPointId: mountPoint.id,
      linkId: link.id,
      relativePath: link.relativePath,
      error: getErrorMessage(err),
    });
    return { status: 'failed', error: publicErrorMessage(err) };
  }
}

/**
 * Make the search chunks of a store's files again, or of those in `path`.
 *
 * @throws StoreShutError when the store is switched off or being converted, also
 *   when that happens on the way; what was indexed by then stays
 */
export async function reindexLinks(
  mountPoint: DocMountPoint,
  options: ReindexOptions = {},
): Promise<ReindexResult> {
  const repos = getRepositories();
  const scope = normalisePathScope(options.path);
  const force = !!options.force;
  logger.debug('Reindexing links', { mountPointId: mountPoint.id, scope, force });

  const allLinks = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(mountPoint.id));
  const inScope = allLinks.filter(l => linkMatchesScope(l, scope));

  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let skipped = 0;
  const errors: ReindexResult['errors'] = [];

  await refuseWhenShut(mountPoint.id, scope || undefined);

  for (const link of inScope) {
    if (!shouldProcess(mountPoint, link, force)) {
      skipped++;
      continue;
    }
    const outcome = await reindexLink(mountPoint, link, force);
    if (outcome.status === 'skipped') {
      skipped++;
      continue;
    }
    processed++;
    if (outcome.status === 'done') {
      succeeded++;
    } else {
      failed++;
      errors.push({ relativePath: link.relativePath, error: outcome.error });
    }
  }

  logger.info('Reindex complete', {
    mountPointId: mountPoint.id,
    inScope: inScope.length,
    processed,
    succeeded,
    failed,
    skipped,
  });

  return { processed, succeeded, failed, skipped, errors };
}

/**
 * Scope-aware embedding enqueue: enqueues EMBEDDING_GENERATE jobs for chunks
 * that fall under the path scope. Without `force`, only chunks where
 * `embedding IS NULL` are queued. A chunk whose file may not be embedded is
 * counted as skipped, with `force` too, and so is every chunk of a store that is
 * switched off, is being converted or whose folder is away.
 */
export async function enqueueEmbeddingJobsScoped(
  mountPoint: DocMountPoint,
  options: ReindexOptions = {},
): Promise<{ jobs: Array<{ id: string; kind: 'embed'; status: 'queued' }>; queued: number; skipped: number }> {
  const { enqueueEmbeddingGenerate } = await import('@/lib/background-jobs/queue-service');
  const repos = getRepositories();
  const scope = normalisePathScope(options.path);
  const force = !!options.force;

  const allLinks = await withStrictRepositoryFailures(() => repos.docMountFileLinks.findByMountPointId(mountPoint.id));
  const inScopeLinkIds = new Set(
    allLinks.filter(l => linkMatchesScope(l, scope)).map(l => l.id),
  );

  const allChunks = await repos.docMountChunks.findByMountPointId(mountPoint.id);
  const candidates = allChunks.filter(c => inScopeLinkIds.has(c.linkId));
  const { open: needEmbedding } = await chunksToEmbed(mountPoint.id, force
    ? candidates
    : candidates.filter(c => !c.embedding || c.embedding.length === 0));

  if (needEmbedding.length === 0 || !(await storeTakesVectors(mountPoint))) {
    logger.debug('No embedding job to queue for this scope', {
      mountPointId: mountPoint.id, enabled: mountPoint.enabled, conversionStatus: mountPoint.conversionStatus, candidates: candidates.length,
    });
    return { jobs: [], queued: 0, skipped: candidates.length };
  }

  // Default profile only — never an arbitrary fallback: every vector in the
  // instance must come from the same profile.
  const profiles = await repos.embeddingProfiles.findAll();
  const defaultProfile = profiles.find(p => p.isDefault);
  if (!defaultProfile) {
    throw new Error('No default embedding profile configured');
  }

  const users = await repos.users.findAll();
  const userId = users[0]?.id;
  if (!userId) throw new Error('No user found');

  const jobs: Array<{ id: string; kind: 'embed'; status: 'queued' }> = [];
  let queued = 0;
  let skipped = candidates.length - needEmbedding.length;

  for (const chunk of needEmbedding) {
    try {
      const result = await enqueueEmbeddingGenerate({
        entityType: 'MOUNT_CHUNK',
        entityId: chunk.id,
        profileId: defaultProfile.id,
      });
      if (result.isNew) {
        queued++;
        jobs.push({ id: result.jobId, kind: 'embed', status: 'queued' });
      } else {
        skipped++;
      }
    } catch (err) {
      logger.warn('Failed to enqueue embedding job for chunk', {
        chunkId: chunk.id,
        error: getErrorMessage(err),
      });
      skipped++;
    }
  }

  logger.info('Scoped embedding enqueue complete', {
    mountPointId: mountPoint.id,
    scope,
    queued,
    skipped,
    total: candidates.length,
  });

  return { jobs, queued, skipped };
}
