/**
 * Uploaded-Blob Text Backfill
 *
 * Until bug 260, the upload bridges (project store, Quilltap Uploads) stored
 * every chat upload as a blob with text extraction off, so an uploaded
 * `CHANGELOG.md` sat in the project store where `doc_read_file`, `doc_grep`
 * and search could not see it, and an uploaded PDF or DOCX was no better.
 * New uploads are now extracted at ingest (`extractBlobText`, called from
 * `storeMountFile`); this pass brings the old ones up to the same state.
 *
 * Worklist: every blob link whose bytes are in the database, still at
 * `extractionStatus = 'none'`, whose path is an extractable type
 * (`EXTRACTABLE_BLOB_EXTENSIONS`): the blobs of a database-backed store, and
 * the uploads a folder-backed store keeps in the database. Each is extracted,
 * chunked from the text the index holds (`reindexDatabaseStoreFile`, for both
 * kinds of store: no upload is on disk for the scanner to read) and, per
 * store, queued for embedding. A file
 * leaves the worklist once it is `converted` or `failed`, so the pass is
 * idempotent and a steady-state boot is a query or two that return
 * nothing — no flag needed, and anything a future write path leaves
 * unextracted is healed on the next boot.
 *
 * A second worklist is the links that hold text and have no chunks, which no
 * scan sees to: an upload kept in the database, whose text was extracted when it
 * arrived (until 5.0.4 the re-index after the upload looked for a folder-backed
 * store's on disk), and a picture with an album's record or a description, which
 * is not a type the indexers read. An import of a store leaves a picture so, and
 * a restore of a compact backup leaves both. They are only chunked.
 *
 * A store that is switched off is left alone, as the scans leave it. No scan
 * reaches these files, so `updateStore` runs the pass for a store that is
 * switched on again.
 *
 * Runs in the parent (it writes the mount-index DB and enqueues jobs): at
 * start-up and after a restore behind the document-store scan, and for one store
 * as above. Passes run one at a time, so none chunks what another is at. Never
 * throws.
 *
 * @module mount-index/backfill-upload-blob-text
 */
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { readOr } from '@/lib/database/repositories/read-or';
import { extractBlobText } from '@/lib/mount-index/store-file';
import { EXTRACTABLE_BLOB_EXTENSIONS } from '@/lib/mount-index/path-utils';
import { reindexDatabaseStoreFile } from '@/lib/doc-edit/reindex-file';
import { detectFileType } from '@/lib/mount-index/scanner';
import { rechunkPictureText } from '@/lib/photos/chunk-extracted-text';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { getErrorMessage } from '@/lib/error-utils';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { yieldToEventLoop } from '@/lib/utils/sleep';

const logger = createServiceLogger('MountIndex:UploadBlobTextBackfill');

const onePassAtATime = createKeyedLock('mount-index.uploadBlobTextBackfill');

export interface UploadBlobTextBackfillResult {
  candidates: number;
  extracted: number;
  failed: number;
  storesTouched: number;
  /** Uploads and pictures with text already, given the chunks they did not have. */
  chunked: number;
}

/** Chunk an upload from the text the index holds. False when it got no chunks. */
async function chunkUpload({ mountPointId, relativePath }: { mountPointId: string; relativePath: string }): Promise<boolean> {
  try {
    const store = await getRepositories().docMountPoints.findById(mountPointId);
    const outcome = store ? await reindexDatabaseStoreFile(store, relativePath) : null;
    logger.debug('Backfilled the chunks of an uploaded blob', {
      mountPointId, relativePath, mountType: store?.mountType, status: outcome?.status ?? 'no-store',
    });
    return outcome?.status === 'rechunked' && outcome.chunks > 0;
  } catch (err) {
    logger.warn('Chunking a backfilled blob failed; its text is still readable', {
      mountPointId, relativePath, error: getErrorMessage(err),
    });
    return false;
  }
}

/** Chunk the text a picture's link holds. False when it got no chunks. */
async function chunkPictureText(link: { id: string; mountPointId: string; relativePath: string }): Promise<boolean> {
  try {
    return (await rechunkPictureText(link, getRepositories())) === 'chunked';
  } catch (err) {
    logger.warn('Chunking the text of a picture failed; the picture is as it was', {
      mountPointId: link.mountPointId, relativePath: link.relativePath, error: getErrorMessage(err),
    });
    return false;
  }
}

/** Whether the store is switched on now: the worklists were read before the first file. */
async function isSwitchedOn(mountPointId: string): Promise<boolean> {
  const store = await readOr(null, () => getRepositories().docMountPoints.findById(mountPointId), 'the uploads of this store wait for the next pass');
  const on = store?.enabled === true;
  if (!on) logger.debug('Backfill left a store that is switched off or gone', { mountPointId });
  return on;
}

/** The pass, over every store or over `only.mountPointId`, once any that is running has ended. */
export function backfillUploadBlobText(only: { mountPointId?: string } = {}): Promise<UploadBlobTextBackfillResult> {
  return onePassAtATime('instance', () => runPass(only.mountPointId));
}

async function runPass(onlyStore: string | undefined): Promise<UploadBlobTextBackfillResult> {
  const result: UploadBlobTextBackfillResult = { candidates: 0, extracted: 0, failed: 0, storesTouched: 0, chunked: 0 };

  try {
    const repos = getRepositories();
    const inScope = (link: { mountPointId: string }): boolean => onlyStore === undefined || link.mountPointId === onlyStore;
    const worklist = (await repos.docMountBlobs.listUnextractedByExtensions([...EXTRACTABLE_BLOB_EXTENSIONS])).filter(inScope);
    const isPicture = (link: { relativePath: string }): boolean => detectFileType(link.relativePath) === null;
    // A readable file on disk is the folder scan's.
    const unchunked = (await repos.docMountFileLinks.listTextWithoutChunks()).filter((link) => inScope(link) && (isPicture(link) || link.source === 'database'));
    result.candidates = worklist.length;
    // A store switched off during an earlier pass can have chunks that were
    // never queued for their vectors.
    const touchedStores = new Set<string>(onlyStore === undefined ? [] : [onlyStore]);
    if (worklist.length === 0 && unchunked.length === 0) {
      logger.debug('No unextracted text blobs; nothing to backfill', { onlyStore });
      if (onlyStore === undefined) return result;
    } else {
      logger.info('Extracting text from uploaded blobs', { onlyStore, candidates: worklist.length, withoutChunks: unchunked.length });
    }

    for (const blob of worklist) {
      if (!(await isSwitchedOn(blob.mountPointId))) continue;
      let data: Buffer | null = null;
      try {
        data = await repos.docMountBlobs.readData(blob.id);
      } catch (err) {
        // One damaged upload must not keep the rest from their text, at this
        // start and at every later one.
        logger.warn('Blob bytes could not be read; its text backfill waits for the next pass', {
          mountPointId: blob.mountPointId,
          relativePath: blob.relativePath,
          error: getErrorMessage(err),
        });
        result.failed++;
        continue;
      }
      if (!data) {
        logger.warn('Blob bytes missing; skipping text backfill', {
          mountPointId: blob.mountPointId,
          relativePath: blob.relativePath,
        });
        result.failed++;
        continue;
      }

      const ok = await extractBlobText({
        blobId: blob.id,
        linkId: blob.linkId,
        relativePath: blob.relativePath,
        data,
        mountPointId: blob.mountPointId,
      });
      if (!ok) {
        result.failed++;
        continue;
      }
      result.extracted++;
      touchedStores.add(blob.mountPointId);

      await chunkUpload(blob);
    }
    for (const link of unchunked) {
      // After a restore this runs while the server answers requests.
      await yieldToEventLoop();
      if (!(await isSwitchedOn(link.mountPointId))) continue;
      if (!(await (isPicture(link) ? chunkPictureText(link) : chunkUpload(link)))) continue;
      result.chunked++;
      touchedStores.add(link.mountPointId);
    }

    for (const mountPointId of touchedStores) {
      // Two steps, each with its own catch: a recount that fails does not keep
      // the vectors from being asked for, nor the other way round.
      try {
        if (!(await isSwitchedOn(mountPointId))) continue;
        await repos.docMountPoints.refreshStats(mountPointId);
      } catch (err) {
        logger.warn('Recounting a backfilled store failed', {
          mountPointId,
          error: getErrorMessage(err),
        });
      }
      try {
        await enqueueEmbeddingJobsForMountPoint(mountPointId);
      } catch (err) {
        logger.warn('Queueing embeddings for a backfilled store failed', {
          mountPointId,
          error: getErrorMessage(err),
        });
      }
    }
    result.storesTouched = touchedStores.size;

    logger.info('Uploaded-blob text backfill finished', { ...result });
  } catch (err) {
    logger.warn('Uploaded-blob text backfill failed', {
      error: getErrorMessage(err),
      ...result,
    });
  }

  return result;
}
