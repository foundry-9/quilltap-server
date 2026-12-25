/**
 * Migration: Turn the standalone `.svg` blobs in database-backed stores into
 * text documents (#768)
 *
 * A diagram file is a text document a character reads and edits with the doc
 * tools. A database-backed store used to keep every `.svg` as a blob (an
 * image upload), out of the text tools' reach. From 5.0 a database store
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
 *   - **Left a blob**, and logged, when its link carries text
 *     (`extractedText`): it is a picture kept in an album, or one Quilltap
 *     described. The text is the save's record (who kept it, its tags, the
 *     scene it was kept in) and is stored nowhere else, and a document link
 *     has nowhere to keep it, so a write there leaves the file a blob. No `.svg` link's text is
 *     ever extracted from the file itself (`EXTRACTABLE_BLOB_EXTENSIONS`
 *     leaves `.svg` out), so any text there is such a record. A hard link of
 *     such a file stays with it, since a write through one member moves them
 *     all. `shouldRun` and `run` read one list ({@link listSvgBlobs}), so a
 *     kept picture is never counted as work: on an instance with nothing
 *     to convert the migration is not recorded, and is asked again at every
 *     start, over pictures saved since.
 *
 * A disabled store is converted too (`allowDisabledStore`): this is Quilltap
 * changing how it keeps the operator's bytes, not a write by anyone. A store
 * that is being converted refuses the write; that file is counted as a
 * failure, and as a `resumable` data pass the migration tries again at the
 * next boot. Folder-backed stores need nothing: their bytes on disk are
 * already the text.
 *
 * Hard links convert together: the write through one re-points them all, and
 * each is counted as converted.
 *
 * The write stamps `lastModified` on the link and its hard links, but the
 * contents did not change, so each converted link gets its own earlier
 * `lastModified` back. One that cannot be put back is logged and counted, and
 * its conversion stands.
 *
 * A pass over old references finds a file through its blob id, which this
 * migration can collect, so it waits for those passes (`dependsOn`,
 * `move-file-row-facts-onto-links-v1`).
 *
 * A repository read answers "nothing" when it fails (no bytes), so a run that
 * saw nothing to do proves nothing.
 * `run` ends by asking `shouldRun`'s own count again, on a connection whose
 * errors throw, and succeeds only when no convertible SVG is left: otherwise
 * it is not recorded, and the next boot tries again.
 *
 * Idempotent: a converted file is a document and no longer a candidate, and
 * one that fails the test or carries a record never was one, so `shouldRun` answers false once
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

/** One `.svg` link to a blob in a database-backed store: where it is, never its bytes. */
interface SvgBlobLink {
  linkId: string;
  blobId: string;
  mountPointId: string;
  relativePath: string;
  bytes: number;
  /** When its contents last changed, which the conversion must not move. */
  lastModified: string;
  /** It carries a record of its own, or is hard-linked to one that does: leave it alone. */
  hasRecord: boolean;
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
  return ['id', 'fileId', 'mountPointId', 'relativePath', 'extractedText', 'linkGroupId', 'lastModified'].every(c => links.has(c))
    && ['id', 'fileId', 'data'].every(c => blobs.has(c))
    && ['id', 'mountType'].every(c => points.has(c));
}

/** SQL: whether the link aliased `alias` carries text that is more than white space. */
const hasText = (alias: string): string =>
  `(${alias}.extractedText IS NOT NULL AND TRIM(${alias}.extractedText, char(9, 10, 13, 32)) <> '')`;

/**
 * The `.svg` links the conversion must leave alone: those that carry a record
 * of their own in `extractedText` (a picture kept in an album, one Quilltap
 * described), and the hard links bound to one.
 */
function linksWithARecord(db: DatabaseType): Set<string> {
  const rows = db.prepare(
    `SELECT l.id AS id
       FROM doc_mount_file_links l
      WHERE l.relativePath LIKE '%.svg'
        AND (${hasText('l')}
          OR (l.linkGroupId IS NOT NULL AND EXISTS (
                SELECT 1 FROM doc_mount_file_links s
                 WHERE s.linkGroupId = l.linkGroupId AND ${hasText('s')})))`
  ).all() as Array<{ id: string }>;
  return new Set(rows.map(row => row.id));
}

/** `ask` on a connection of its own; null when the mount index cannot be asked. */
function askMountIndex<T>(ask: (db: DatabaseType) => T): T | null {
  const db = openMountIndexDbIfPresent();
  if (!db) return null;
  try {
    return candidateQueryUsable(db) ? ask(db) : null;
  } finally {
    try { db.close(); } catch { /* ignore */ }
  }
}

/**
 * Every `.svg` link to a blob in a database-backed store, by store and path.
 * The one list `shouldRun`, `run` and its closing check all read. It holds ids,
 * paths, sizes and times only: `length()` of a blob reads its header, not its bytes.
 * `LIKE` folds ASCII case, as the store's paths do.
 */
function listSvgBlobs(db: DatabaseType): SvgBlobLink[] {
  const withARecord = linksWithARecord(db);
  const rows = db.prepare(
    `SELECT l.id AS linkId, b.id AS blobId, l.mountPointId AS mountPointId,
            l.relativePath AS relativePath, length(b.data) AS bytes, l.lastModified AS lastModified
       FROM doc_mount_file_links l
       JOIN doc_mount_blobs b ON b.fileId = l.fileId
       JOIN doc_mount_points m ON m.id = l.mountPointId
      WHERE m.mountType = 'database'
        AND l.relativePath LIKE '%.svg'
      ORDER BY l.mountPointId, l.relativePath`
  ).all() as Array<Omit<SvgBlobLink, 'hasRecord'>>;
  return rows
    .filter(row => isSvgFilePath(row.relativePath))
    .map(row => ({ ...row, hasRecord: withARecord.has(row.linkId) }));
}

/** How many of {@link listSvgBlobs} can be documents, reading one blob's bytes at a time. */
function countConvertibleSvgBlobs(db: DatabaseType): number {
  const readBytes = db.prepare('SELECT data FROM doc_mount_blobs WHERE id = ?');
  let count = 0;
  for (const link of listSvgBlobs(db)) {
    if (link.hasRecord || link.bytes > SVG_TEXT_DOCUMENT_MAX_BYTES) continue;
    const row = readBytes.get(link.blobId) as { data: Buffer | null } | undefined;
    if (row?.data && svgFitsAsTextDocument(Buffer.from(row.data))) count++;
  }
  return count;
}

/**
 * Put a converted link's own `lastModified` back over the one the write
 * stamped. False, with a warning, when it could not be: never a failure.
 */
async function restoreLastModified(link: SvgBlobLink): Promise<boolean> {
  let reason = 'no link was updated';
  try {
    const links = getRepositories().docMountFileLinks;
    if (await links.setLinkTimestamps(link.linkId, { lastModified: link.lastModified })) return true;
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error);
  }
  logger.warn('Converted an SVG, but could not put its modified time back', {
    ...LOG_CONTEXT,
    linkId: link.linkId,
    error: reason,
  });
  return false;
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
  introducedInVersion: '5.0.0',
  // A store mid-conversion refuses the write; the next boot tries again.
  resumable: true,
  dependsOn: [
    'add-doc-mount-file-links-v1',
    'add-doc-mount-file-policy-flags-v1',
    'add-doc-mount-link-groups-v1',
    // The last of the passes that find a file through its blob id. It depends
    // on `retarget-file-references-to-links-v1`, so this waits for that too.
    'move-file-row-facts-onto-links-v1',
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
    let leftWithRecord = 0;
    let timesNotKept = 0;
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

      // Read before anything is written, and nothing is written without it.
      const svgBlobs = askMountIndex(listSvgBlobs);
      if (!svgBlobs) {
        const message = 'Could not tell which SVGs carry a saved record; no SVG was converted';
        logger.error(message, LOG_CONTEXT);
        return result(startTime, false, 0, message, 'mount index unreadable');
      }

      const repos = getRepositories();
      const candidates: SvgBlobLink[] = [];
      let sorted = 0;
      for (const link of svgBlobs) {
        sorted++;
        reportProgress(sorted, svgBlobs.length, 'drawings sorted');
        if (!link.hasRecord) {
          candidates.push(link);
          continue;
        }
        leftWithRecord++;
        logger.info('Leaving an SVG as a blob: it is a kept or described picture', {
          ...LOG_CONTEXT,
          mountPointId: link.mountPointId,
          relativePath: link.relativePath,
          linkId: link.linkId,
        });
      }
      logger.info('Converting SVG blobs in database-backed stores to documents', {
        ...LOG_CONTEXT,
        candidates: candidates.length,
        leftWithRecord,
      });

      let index = 0;
      for (const candidate of candidates) {
        index++;
        reportProgress(index, candidates.length, 'drawings');
        try {
          const tooLarge = candidate.bytes > SVG_TEXT_DOCUMENT_MAX_BYTES;
          const data = tooLarge ? null : await repos.docMountBlobs.readData(candidate.blobId);
          if (!tooLarge && !data) {
            // The blob is gone when a hard link converted earlier in this run
            // took this one with it.
            const link = await repos.docMountFileLinks.findByIdWithContent(candidate.linkId);
            if (link && link.fileType !== 'blob') {
              converted++;
              if (!(await restoreLastModified(candidate))) timesNotKept++;
              logger.debug('An SVG was converted with its hard link', {
                ...LOG_CONTEXT,
                mountPointId: candidate.mountPointId,
                relativePath: candidate.relativePath,
                linkId: candidate.linkId,
              });
            } else {
              // Counted below, by what is left to convert.
              logger.warn('Could not read the bytes of an SVG blob', {
                ...LOG_CONTEXT,
                mountPointId: candidate.mountPointId,
                relativePath: candidate.relativePath,
                linkId: candidate.linkId,
              });
            }
            continue;
          }
          if (!data || !svgFitsAsTextDocument(data)) {
            leftAsBlobs++;
            logger.info('Leaving an SVG as a blob: too large, or not UTF-8 XML', {
              ...LOG_CONTEXT,
              mountPointId: candidate.mountPointId,
              relativePath: candidate.relativePath,
              bytes: candidate.bytes,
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
          if (!(await restoreLastModified(candidate))) timesNotKept++;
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

      // What is left must be only what failed above. Anything more was not seen.
      const remaining = askMountIndex(countConvertibleSvgBlobs);
      if (remaining === null) throw new Error('the mount index could not be read after the conversion');
      const unseen = Math.max(0, remaining - errors);
      if (unseen > 0) {
        logger.error('SVG blobs that can be documents were not reached: a blob could not be read', {
          ...LOG_CONTEXT,
          unseen,
        });
      }

      const message =
        `Converted ${converted} SVG blob(s) to documents, left ${leftAsBlobs} as blobs (too large or not text) ` +
        `and ${leftWithRecord} kept or described picture(s) as they were, ` +
        `${errors} failure(s), ${unseen} not reached` +
        (timesNotKept > 0 ? `; ${timesNotKept} converted without keeping the modified time` : '');
      const notConverted = errors + unseen;
      if (notConverted > 0) {
        logger.warn(message, LOG_CONTEXT);
      } else {
        logger.info(message, LOG_CONTEXT);
      }
      return result(
        startTime,
        notConverted === 0,
        converted,
        message,
        notConverted > 0 ? `${notConverted} SVG(s) not converted; the next boot tries again` : undefined,
      );
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Converting the SVG blobs aborted', { ...LOG_CONTEXT, error: errorMessage });
      return result(startTime, false, converted, 'Converting the SVG blobs aborted', errorMessage);
    }
  },
};
