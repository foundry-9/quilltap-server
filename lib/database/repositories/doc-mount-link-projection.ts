/**
 * The joined link + file row of the mount index, spelled once.
 *
 * A link (`doc_mount_file_links`, alias `l`) joined to its content row
 * (`doc_mount_files`, alias `f`) is what most mount-index readers want. The
 * SELECT list and its row mapper used to be hand-written in each repository
 * that served it, and a column missing from one copy is how hard-linked
 * siblings served stale chunks (Bug 15). Every reader of the joined row
 * selects {@link LINK_FILE_COLUMNS} and maps through {@link mapLinkFileRow}.
 *
 * {@link pathEquals} is the one spelling of "same path in a store": SQLite's
 * `COLLATE NOCASE`, which is the rule the unique `(mountPointId, relativePath
 * COLLATE NOCASE)` index enforces and the only form that index can serve.
 * `LOWER(a) = LOWER(b)` folds the same ASCII letters but cannot use it, and a
 * bare `=` is case-sensitive where the namespace is not (#147). JavaScript
 * that must agree with it folds through `foldStorePath`.
 *
 * Two of the joined row's fields describe a location, not the content row
 * every location of the same bytes shares (#398):
 *
 * - `fileType` is the location's own: a text row's link reports the text type
 *   its name says (`locationFileType`), so `notes.md` and `notes.txt` holding
 *   the same text are a markdown file and a plain-text one.
 * - `source` says where the location's bytes are read from. A database-backed
 *   store keeps every file's bytes in the database, whatever an older content
 *   row says; a folder-backed store reads from disk, except a blob uploaded
 *   into it through the blob route, which sits on a database content row.
 *   {@link resolveLinkSources} applies the store half after a read.
 *
 * @module database/repositories/doc-mount-link-projection
 */

import { logger } from '@/lib/logger';
import { withoutDiskPaths } from '@/lib/public-error-text';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { locationFileType } from '@/lib/mount-index/path-utils';
import { sqlInList } from '../backends/sqlite/in-list';
import { getErrorMessage } from '@/lib/error-utils';

/** Link columns of the joined row, in order, under alias `l`. */
const LINK_COLUMN_NAMES = [
  'id', 'fileId', 'mountPointId', 'relativePath', 'fileName',
  'folderId', 'originalFileName', 'originalMimeType',
  'description', 'descriptionUpdatedAt',
  'conversionStatus', 'conversionError', 'plainTextLength',
  'extractedText', 'extractedTextSha256', 'extractionStatus', 'extractionError',
  'chunkCount', 'allowEmbed', 'allowCharacterRead', 'allowCharacterWrite',
  'linkGroupId',
  'lastModified', 'createdAt', 'updatedAt',
] as const;

/** Content columns of the joined row, under alias `f`. */
const FILE_COLUMN_NAMES = ['sha256', 'fileSizeBytes', 'fileType', 'source'] as const;

function columnList(linkColumns: readonly string[]): string {
  return [
    ...linkColumns.map(c => `l.${c}`),
    ...FILE_COLUMN_NAMES.map(c => `f.${c}`),
  ].join(', ');
}

/**
 * The SELECT list of the joined link + file row. Use with
 * `FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId`.
 */
export const LINK_FILE_COLUMNS = columnList(LINK_COLUMN_NAMES);

/**
 * {@link LINK_FILE_COLUMNS} without `l.extractedText`, the heavy column, for
 * listings that fetch a file's text only when it is opened.
 */
export const LINK_FILE_COLUMNS_WITHOUT_TEXT = columnList(
  LINK_COLUMN_NAMES.filter(c => c !== 'extractedText'),
);

/** The `FROM` clause both column lists are written against. */
export const LINK_FILE_FROM = 'FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId';

/**
 * Coerce a SQLite `allow*` policy column (stored 0/1, occasionally absent on a
 * pre-migration row) into a boolean. Absent/unknown → permissive (true), which
 * matches both the SQL default and the frontmatter default.
 */
export function coerceAllow(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'boolean') return value;
  return value !== 0;
}

/** A stored failure without a path on the server's disk: a row an earlier version wrote holds the raw error. */
export function toldError(text: string | null | undefined): string | null {
  return text ? withoutDiskPaths(text) : null;
}

/** Map one row selected with {@link LINK_FILE_COLUMNS} (or the text-less list). */
export function mapLinkFileRow(row: Record<string, unknown>): DocMountFileLinkWithContent {
  const r = row as unknown as DocMountFileLinkWithContent;
  return {
    id: r.id,
    fileId: r.fileId,
    mountPointId: r.mountPointId,
    relativePath: r.relativePath,
    fileName: r.fileName,
    folderId: r.folderId ?? null,
    originalFileName: r.originalFileName ?? null,
    originalMimeType: r.originalMimeType ?? null,
    description: r.description ?? '',
    descriptionUpdatedAt: r.descriptionUpdatedAt ?? null,
    conversionStatus: r.conversionStatus,
    conversionError: toldError(r.conversionError),
    plainTextLength: r.plainTextLength ?? null,
    extractedText: r.extractedText ?? null,
    extractedTextSha256: r.extractedTextSha256 ?? null,
    extractionStatus: r.extractionStatus,
    extractionError: toldError(r.extractionError),
    chunkCount: r.chunkCount ?? 0,
    // SQLite stores these as 0/1; absent (pre-migration drift before the
    // align guard runs) → permissive.
    allowEmbed: coerceAllow(row.allowEmbed),
    allowCharacterRead: coerceAllow(row.allowCharacterRead),
    allowCharacterWrite: coerceAllow(row.allowCharacterWrite),
    // Hard-link group id. Without it every joined read reported
    // linkGroupId: undefined and hard-linked siblings served stale chunks
    // (Bug 15).
    linkGroupId: r.linkGroupId ?? null,
    lastModified: r.lastModified,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    sha256: r.sha256,
    fileSizeBytes: r.fileSizeBytes,
    fileType: locationFileType(r.relativePath, r.fileType),
    source: r.source,
  };
}

/** What {@link resolveLinkSources} needs of a synchronous SQLite handle. */
interface StoreKindDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
}

/**
 * Correct `source` on joined rows by the store each link sits in: a link in a
 * database-backed store reads its bytes from the database, whatever content
 * row it points at. A link on a database content row already says so; the
 * rest are looked up, one query for their stores. A mount index whose store
 * table cannot be read (one not yet created, a test double) leaves the rows
 * as their content rows describe them.
 */
export function resolveLinkSources<T extends Pick<DocMountFileLinkWithContent, 'mountPointId' | 'source'>>(
  db: StoreKindDb,
  rows: T[],
): T[] {
  const askAbout = Array.from(new Set(rows.filter(r => r.source !== 'database').map(r => r.mountPointId)));
  if (askAbout.length === 0) return rows;

  let databaseStores: Set<string>;
  try {
    const list = sqlInList(askAbout);
    databaseStores = new Set(
      (db.prepare(`SELECT id FROM doc_mount_points WHERE mountType = 'database' AND id IN ${list.sql}`)
        .all(...list.params) as Array<{ id: string }>).map(r => r.id),
    );
  } catch (error) {
    logger.debug('Store kinds unreadable; links keep the source their content rows give', {
      stores: askAbout.length,
      error: getErrorMessage(error),
    });
    return rows;
  }
  if (databaseStores.size === 0) return rows;

  logger.debug('Links in database-backed stores read as database-sourced', {
    stores: databaseStores.size,
  });
  return rows.map(r => (r.source !== 'database' && databaseStores.has(r.mountPointId) ? { ...r, source: 'database' } : r));
}

/**
 * `<column> = ? COLLATE NOCASE` — the one path-equality fragment for the
 * mount index. Binds one parameter.
 */
export function pathEquals(column: string): string {
  return `${column} = ? COLLATE NOCASE`;
}
