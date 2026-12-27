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
 * A second worklist is the uploads of folder-backed stores whose text was
 * extracted when they arrived and never chunked: until 5.0.4 the re-index after
 * the upload looked for them on disk. They are only chunked.
 *
 * Runs in the parent after the document-store scan (it writes the
 * mount-index DB and enqueues jobs). Never throws.
 *
 * @module startup/backfill-upload-blob-text
 */
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { extractBlobText } from '@/lib/mount-index/store-file';
import { EXTRACTABLE_BLOB_EXTENSIONS } from '@/lib/mount-index/path-utils';
import { reindexDatabaseStoreFile } from '@/lib/doc-edit/reindex-file';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('Startup:UploadBlobTextBackfill');

export interface UploadBlobTextBackfillResult {
  candidates: number;
  extracted: number;
  failed: number;
  storesTouched: number;
  /** Uploads with text already, given the chunks they never had. */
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

export async function backfillUploadBlobText(): Promise<UploadBlobTextBackfillResult> {
  const result: UploadBlobTextBackfillResult = { candidates: 0, extracted: 0, failed: 0, storesTouched: 0, chunked: 0 };

  try {
    const repos = getRepositories();
    const worklist = await repos.docMountBlobs.listUnextractedByExtensions([...EXTRACTABLE_BLOB_EXTENSIONS]);
    const unchunked = await repos.docMountBlobs.listExtractedWithoutChunks();
    result.candidates = worklist.length;
    if (worklist.length === 0 && unchunked.length === 0) {
      logger.debug('No unextracted text blobs; nothing to backfill');
      return result;
    }

    logger.info('Extracting text from uploaded blobs', { candidates: worklist.length, withoutChunks: unchunked.length });

    const touchedStores = new Set<string>();
    for (const blob of worklist) {
      const data = await repos.docMountBlobs.readData(blob.id);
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
    for (const blob of unchunked) {
      if (!(await chunkUpload(blob))) continue;
      result.chunked++;
      touchedStores.add(blob.mountPointId);
    }

    for (const mountPointId of touchedStores) {
      try {
        await enqueueEmbeddingJobsForMountPoint(mountPointId);
        await repos.docMountPoints.refreshStats(mountPointId);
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
