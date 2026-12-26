/**
 * Turning the standalone `.svg` blobs of database-backed stores into text
 * documents (#768, #1002).
 *
 * From 5.0 a database store keeps a standalone `.svg` as a document, which a
 * character can read and edit, when its bytes are UTF-8 XML no larger than
 * `SVG_TEXT_DOCUMENT_MAX_BYTES` (`svgFitsAsTextDocument`), the test
 * `storeMountFile` applies on every write. Older versions kept every `.svg` as
 * a blob, and the storage bridges still write one first. These callers bring
 * such blobs up to the rule, and this is the one conversion they share:
 *
 *   - the migration `convert-svg-blobs-to-documents-v1`, for every store of an
 *     instance that upgrades;
 *   - a restore and a document-store import (a character rehydrated from its
 *     archive among them), for the links they themselves wrote
 *     ({@link convertWrittenSvgBlobs}): the migration does not run again for
 *     what an older backup, `.qtap` file or archive brings in later;
 *   - `writeStoreBlob` with `svgAsDocument`, for the one link a chat
 *     attachment, an upload or a file import has just written (#1014), and
 *     `storeConsoleAttachment` for one attached in a console.
 *
 * What the conversion does to one link:
 *
 *   - **Converted** when its bytes pass the test: re-stored at the same path
 *     through `storeMountFile`, the store's one write door, as an overwrite.
 *     The link keeps its id, its caption, its folder and its `lastModified`;
 *     it is re-pointed at a document holding the same bytes, and the blob is
 *     collected when nothing else holds it.
 *   - **Left a blob** when they do not (too large, not UTF-8, not XML).
 *   - **Left a blob** when the link carries text (`extractedText`): it is a
 *     picture kept in an album, or one Quilltap described. That text is the
 *     save's only record, and a document link has nowhere to keep it. A hard
 *     link of such a file stays with it, since a write through one member
 *     moves them all.
 *
 * A disabled store is converted too (`allowDisabledStore`): this is Quilltap
 * changing how it keeps the operator's bytes, not a write by anyone. A store
 * that is being converted refuses the write, which counts as an error here.
 *
 * Runs in the parent process, like `storeMountFile`.
 *
 * @module mount-index/svg-blob-conversion
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { storeMountFile } from './store-file';
import { svgFitsAsTextDocument } from './path-utils';
import { SVG_TEXT_DOCUMENT_MAX_BYTES, isSvgFilePath } from './text-file-types';

const LOG_CONTEXT = { context: 'mount-index.svg-blob-conversion' };

/** One `.svg` link to a blob in a database-backed store: where it is, never its bytes. */
export interface SvgBlobLink {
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

type LogLine = (message: string, context?: Record<string, unknown>) => void;

export interface SvgConversionOptions {
  /** Where to log: a migration has a logger of its own. */
  log: { debug: LogLine; info: LogLine; warn: LogLine; error: LogLine };
  /** Added to every line logged. */
  context: Record<string, unknown>;
  /** Told of each link as it is reached. */
  onProgress?: (current: number, total: number, unit: string) => void;
}

export interface SvgConversionResult {
  /** Links now pointing at a document, hard links included. */
  converted: number;
  /** Too large, or not UTF-8 XML. */
  leftAsBlobs: number;
  /** Kept or described pictures, and their hard links. */
  leftWithRecord: number;
  /** Converted, but the write's own `lastModified` stands. */
  timesNotKept: number;
  /** The write failed; the file is still a blob. */
  errors: number;
  /** The bytes could not be read; the file is still a blob. */
  unreadable: number;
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

/**
 * Every `.svg` link to a blob in a database-backed store, by store and path.
 * It holds ids, paths, sizes and times only: `length()` of a blob reads its
 * header, not its bytes. `LIKE` folds ASCII case, as the store's paths do.
 */
export function listSvgBlobs(db: DatabaseType): SvgBlobLink[] {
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
export function countConvertibleSvgBlobs(db: DatabaseType): number {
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
async function restoreLastModified(link: SvgBlobLink, { log, context }: SvgConversionOptions): Promise<boolean> {
  let reason = 'no link was updated';
  try {
    const links = getRepositories().docMountFileLinks;
    if (await links.setLinkTimestamps(link.linkId, { lastModified: link.lastModified })) return true;
  } catch (error) {
    reason = getErrorMessage(error);
  }
  log.warn('Converted an SVG, but could not put its modified time back', {
    ...context,
    linkId: link.linkId,
    error: reason,
  });
  return false;
}

/**
 * Convert each of `links` ({@link listSvgBlobs}) that may be a document. One
 * link's failure is logged and counted, and the rest go on.
 */
export async function convertSvgBlobLinks(
  links: readonly SvgBlobLink[],
  options: SvgConversionOptions,
): Promise<SvgConversionResult> {
  const { log, context, onProgress } = options;
  const result: SvgConversionResult = {
    converted: 0, leftAsBlobs: 0, leftWithRecord: 0, timesNotKept: 0, errors: 0, unreadable: 0,
  };
  const repos = getRepositories();

  const candidates: SvgBlobLink[] = [];
  let sorted = 0;
  for (const link of links) {
    sorted++;
    onProgress?.(sorted, links.length, 'drawings sorted');
    if (!link.hasRecord) {
      candidates.push(link);
      continue;
    }
    result.leftWithRecord++;
    log.info('Leaving an SVG as a blob: it is a kept or described picture', {
      ...context,
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
      linkId: link.linkId,
    });
  }
  log.info('Converting SVG blobs in database-backed stores to documents', {
    ...context,
    candidates: candidates.length,
    leftWithRecord: result.leftWithRecord,
  });

  let index = 0;
  for (const candidate of candidates) {
    index++;
    onProgress?.(index, candidates.length, 'drawings');
    const where = {
      ...context,
      mountPointId: candidate.mountPointId,
      relativePath: candidate.relativePath,
      linkId: candidate.linkId,
    };
    try {
      const tooLarge = candidate.bytes > SVG_TEXT_DOCUMENT_MAX_BYTES;
      const data = tooLarge ? null : await repos.docMountBlobs.readData(candidate.blobId);
      if (!tooLarge && !data) {
        // The blob is gone when a hard link converted earlier in this run
        // took this one with it.
        const link = await repos.docMountFileLinks.findByIdWithContent(candidate.linkId);
        if (link && link.fileType !== 'blob') {
          result.converted++;
          if (!(await restoreLastModified(candidate, options))) result.timesNotKept++;
          log.debug('An SVG was converted with its hard link', where);
        } else {
          result.unreadable++;
          log.warn('Could not read the bytes of an SVG blob', where);
        }
        continue;
      }
      if (!data || !svgFitsAsTextDocument(data)) {
        result.leftAsBlobs++;
        log.info('Leaving an SVG as a blob: too large, or not UTF-8 XML', { ...where, bytes: candidate.bytes });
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
        result.errors++;
        log.warn('An SVG that passed the test was stored as a blob again', { ...where, kind: stored.kind });
        continue;
      }
      result.converted++;
      if (!(await restoreLastModified(candidate, options))) result.timesNotKept++;
      log.debug('Converted an SVG blob to a document', where);
    } catch (error) {
      result.errors++;
      log.error('Could not convert an SVG blob; it stays a blob for now', { ...where, error: getErrorMessage(error) });
    }
  }
  return result;
}

/**
 * Convert the `.svg` blobs among the links a restore, an import or an upload
 * has just written, and no others: a link that was already here is not this
 * caller's to change. Call it once every row the links lean on is in place,
 * their `extractedText` above all, since that is what marks a picture to leave
 * alone.
 *
 * Never throws. Returns how many files should have been converted and could
 * not be: they are pictures still, and lose nothing.
 */
export async function convertWrittenSvgBlobs(linkIds: Iterable<string>): Promise<{ converted: number; failed: number }> {
  const written = new Set(linkIds);
  if (written.size === 0) return { converted: 0, failed: 0 };
  try {
    const db = isMountIndexDegraded() ? null : getRawMountIndexDatabase();
    if (!db) return { converted: 0, failed: 0 };
    const links = listSvgBlobs(db).filter(link => written.has(link.linkId));
    if (links.length === 0) {
      logger.debug('No SVG blob among the links just written', { ...LOG_CONTEXT, written: written.size });
      return { converted: 0, failed: 0 };
    }
    const result = await convertSvgBlobLinks(links, { log: logger, context: LOG_CONTEXT });
    logger.info('Converted the SVG blobs just written', { ...LOG_CONTEXT, ...result });
    return { converted: result.converted, failed: result.errors + result.unreadable };
  } catch (error) {
    logger.warn('Could not look for SVG blobs among the links just written; they stay pictures', {
      ...LOG_CONTEXT,
      error: getErrorMessage(error),
    });
    return { converted: 0, failed: 1 };
  }
}

/** The one sentence a restore or an import says of files {@link convertWrittenSvgBlobs} could not convert, or null. */
export function svgConversionWarning(failed: number): string | null {
  if (failed === 0) return null;
  return `${failed} SVG file${failed === 1 ? '' : 's'} from an older version could not be made editable as text and ${failed === 1 ? 'is' : 'are'} kept as ${failed === 1 ? 'a picture' : 'pictures'}`;
}
