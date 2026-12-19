/**
 * Migration: Turn the standalone `.svg` blobs in database-backed stores into
 * text documents (#768)
 *
 * A diagram file is a text document a character reads and edits with the doc
 * tools. A database-backed store used to keep every `.svg` as a blob (an
 * image upload), out of the text tools' reach. From 4.21 a database store
 * keeps a standalone `.svg` as a document when its bytes are UTF-8 XML no
 * larger than `SVG_TEXT_DOCUMENT_MAX_BYTES` (`svgFitsAsTextDocument`,
 * `lib/mount-index/path-utils.ts`), the same test `storeMountFile` applies on
 * every write. This migration applies it to the blobs written before.
 *
 * For every link to a blob whose name ends in `.svg`, in a database-backed
 * store:
 *
 *   - **Converted** when its bytes pass the test: re-stored at the same path
 *     through `storeMountFile`, the store's one write door, as an overwrite.
 *     The link keeps its id (so every reference to the picture still finds
 *     it), its caption and its folder; it is re-pointed at a document holding
 *     the same bytes, and the blob is collected when nothing else holds it.
 *     The bytes served for it are unchanged (`image/svg+xml`).
 *   - **Left a blob**, and logged, when they do not (too large, not UTF-8, not
 *     XML): such a file is an image, and stays one.
 *
 * A disabled store is converted too (`allowDisabledStore`): this is Quilltap
 * changing how it keeps the operator's bytes, not a write by anyone. A store
 * that is being converted refuses the write; that file is counted as a
 * failure, and as a `resumable` data pass the migration tries again at the
 * next boot. Folder-backed stores need nothing: their bytes on disk are
 * already the text.
 *
 * Idempotent: a converted file is a document and no longer a candidate, and
 * one that fails the test never was one, so `shouldRun` answers false once
 * every SVG that could be converted has been.
 *
 * Migration ID: convert-svg-blobs-to-documents-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import { isSQLiteBackend, openMountIndexDbIfPresent } from '../lib/database-utils';
import { openMountIndexForRepositories } from '../lib/mount-index-repositories';
import { getRepositories } from '../../lib/repositories/factory';
import { storeMountFile } from '../../lib/mount-index/store-file';
import { svgFitsAsTextDocument } from '../../lib/mount-index/path-utils';
import { SVG_TEXT_DOCUMENT_MAX_BYTES, isSvgFilePath } from '../../lib/mount-index/text-file-types';

const MIGRATION_ID = 'convert-svg-blobs-to-documents-v1';
const LOG_CONTEXT = { context: `migration.${MIGRATION_ID}` };

/** One `.svg` blob in a database-backed store. */
interface SvgBlobCandidate {
  blobId: string;
  mountPointId: string;
  relativePath: string;
}

function tableExists(db: DatabaseType, table: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

function columnsOf(db: DatabaseType, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(c => c.name));
}

/**
 * Whether the tables and columns the candidate query names are all there. A
 * `shouldRun` is asked against whatever schema a database has, and never
 * throws.
 */
function candidateQueryUsable(db: DatabaseType): boolean {
  if (!['doc_mount_points', 'doc_mount_file_links', 'doc_mount_blobs'].every(t => tableExists(db, t))) return false;
  const links = columnsOf(db, 'doc_mount_file_links');
  const blobs = columnsOf(db, 'doc_mount_blobs');
  const points = columnsOf(db, 'doc_mount_points');
  return ['fileId', 'mountPointId', 'relativePath'].every(c => links.has(c))
    && ['id', 'fileId', 'data'].every(c => blobs.has(c))
    && ['id', 'mountType'].every(c => points.has(c));
}

/**
 * Every `.svg` blob in a database-backed store small enough to be a document,
 * with its bytes read only to apply the rest of the test. `LIKE` folds ASCII
 * case, as the store's paths do.
 */
function countConvertibleSvgBlobs(db: DatabaseType): number {
  const rows = db.prepare(
    `SELECT b.data AS data, l.relativePath AS relativePath
       FROM doc_mount_file_links l
       JOIN doc_mount_blobs b ON b.fileId = l.fileId
       JOIN doc_mount_points m ON m.id = l.mountPointId
      WHERE m.mountType = 'database'
        AND l.relativePath LIKE '%.svg'
        AND length(b.data) <= ?`
  ).iterate(SVG_TEXT_DOCUMENT_MAX_BYTES) as IterableIterator<{ data: Buffer | null; relativePath: string }>;
  let count = 0;
  for (const row of rows) {
    if (row.data && isSvgFilePath(row.relativePath) && svgFitsAsTextDocument(Buffer.from(row.data))) count++;
  }
  return count;
}

function result(
  startTime: number,
  success: boolean,
  itemsAffected: number,
  message: string,
  error?: string,
): MigrationResult {
  return {
    id: MIGRATION_ID,
    success,
    itemsAffected,
    message,
    ...(error ? { error } : {}),
    durationMs: Date.now() - startTime,
    timestamp: new Date().toISOString(),
  };
}

export const convertSvgBlobsToDocumentsMigration: Migration = {
  id: MIGRATION_ID,
  description:
    'Turn the standalone .svg blobs in database-backed stores that are UTF-8 XML within the size cap into text documents, so characters can read and edit them (#768)',
  introducedInVersion: '4.21.0',
  // A store mid-conversion refuses the write; the next boot tries again.
  resumable: true,
  dependsOn: [
    'add-doc-mount-file-links-v1',
    'add-doc-mount-file-policy-flags-v1',
    'add-doc-mount-link-groups-v1',
  ],

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    let db: DatabaseType | null = null;
    try {
      db = openMountIndexDbIfPresent();
      if (!db || !candidateQueryUsable(db)) return false;
      const convertible = countConvertibleSvgBlobs(db);
      logger.debug('SVG blobs in database stores that can be documents', { ...LOG_CONTEXT, convertible });
      return convertible > 0;
    } catch (error) {
      logger.warn('Could not look for SVG blobs to convert; leaving them for another start', {
        ...LOG_CONTEXT,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    } finally {
      if (db) {
        try { db.close(); } catch { /* ignore */ }
      }
    }
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let converted = 0;
    let leftAsBlobs = 0;
    let errors = 0;

    try {
      // The store write door reaches the mount index through its repositories,
      // whose connection the app normally opens after migrations.
      const mountIndex = await openMountIndexForRepositories(LOG_CONTEXT);
      if (!mountIndex.ok) {
        const message = `${mountIndex.reason[0].toUpperCase()}${mountIndex.reason.slice(1)}; no SVG was converted`;
        logger.error(message, LOG_CONTEXT);
        return result(startTime, false, 0, message, 'mount index unavailable');
      }

      const repos = getRepositories();
      const stores = (await repos.docMountPoints.findAll()).filter(store => store.mountType === 'database');
      const candidates: SvgBlobCandidate[] = [];
      let storeIndex = 0;
      for (const store of stores) {
        storeIndex++;
        reportProgress(storeIndex, stores.length, 'stores searched');
        const blobs = await repos.docMountBlobs.listByMountPoint(store.id);
        for (const blob of blobs) {
          if (isSvgFilePath(blob.relativePath)) {
            candidates.push({ blobId: blob.id, mountPointId: store.id, relativePath: blob.relativePath });
          }
        }
      }
      logger.info('Converting SVG blobs in database-backed stores to documents', {
        ...LOG_CONTEXT,
        stores: stores.length,
        candidates: candidates.length,
      });

      let index = 0;
      for (const candidate of candidates) {
        index++;
        reportProgress(index, candidates.length, 'drawings');
        try {
          const data = await repos.docMountBlobs.readData(candidate.blobId);
          if (!data || !svgFitsAsTextDocument(data)) {
            leftAsBlobs++;
            logger.info('Leaving an SVG as a blob: too large, or not UTF-8 XML', {
              ...LOG_CONTEXT,
              mountPointId: candidate.mountPointId,
              relativePath: candidate.relativePath,
              bytes: data?.length ?? null,
            });
            continue;
          }
          const stored = await storeMountFile({
            mountPointId: candidate.mountPointId,
            relativePath: candidate.relativePath,
            data,
            originalMimeType: 'image/svg+xml',
            collisionStrategy: 'overwrite',
            allowDisabledStore: true,
            enqueueEmbedding: false,
          });
          if (stored.kind !== 'document') {
            // storeMountFile applies the same test; a disagreement is a bug, not data loss.
            errors++;
            logger.warn('An SVG that passed the test was stored as a blob again', {
              ...LOG_CONTEXT,
              mountPointId: candidate.mountPointId,
              relativePath: candidate.relativePath,
              kind: stored.kind,
            });
            continue;
          }
          converted++;
          logger.debug('Converted an SVG blob to a document', {
            ...LOG_CONTEXT,
            mountPointId: candidate.mountPointId,
            relativePath: stored.relativePath,
            linkId: stored.linkId,
          });
        } catch (error) {
          errors++;
          logger.error('Could not convert an SVG blob; it stays a blob for now', {
            ...LOG_CONTEXT,
            mountPointId: candidate.mountPointId,
            relativePath: candidate.relativePath,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }

      const message =
        `Converted ${converted} SVG blob(s) to documents, left ${leftAsBlobs} as blobs (too large or not text), ` +
        `${errors} failure(s)`;
      if (errors > 0) {
        logger.warn(message, LOG_CONTEXT);
      } else {
        logger.info(message, LOG_CONTEXT);
      }
      return result(
        startTime,
        errors === 0,
        converted,
        message,
        errors > 0 ? `${errors} SVG(s) not converted; the next boot tries again` : undefined,
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Converting the SVG blobs aborted', { ...LOG_CONTEXT, error: errorMessage });
      return result(startTime, false, converted, 'Converting the SVG blobs aborted', errorMessage);
    }
  },
};
