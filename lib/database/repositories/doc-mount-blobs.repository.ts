/**
 * Document Mount Blobs Repository
 *
 * Stores binary asset content inside quilltap-mount-index.db, keyed by
 * fileId. Each blob row mirrors one doc_mount_files row (1:1 by fileId).
 * Multiple hard links to the same file share a single blob — bytes never
 * get duplicated when a file appears in two mount points.
 *
 * Per-link metadata (relative path, original filename, description,
 * extracted text) lives on doc_mount_file_links so each consumer can keep
 * its own values.
 *
 * The `data` column holds the raw bytes as a SQLite BLOB; this repository
 * bypasses the generic SQLiteCollection machinery for the same reason as
 * before — JSON serialisation paths would mangle binary content.
 *
 * Callers normally use:
 *   - Metadata-only reads (findByFileId, listByMountPoint) — cheap.
 *   - readData() — only when serving bytes to a client or tool.
 *
 * A read that fails is logged and answers its fallback (`safeQuery`), except
 * inside `withStrictRepositoryFailures`, where it throws.
 *
 * Nothing here deletes. A blob leaves with its link, through the link
 * repository's `removeLinkTx` (`deleteWithGC`, or the document core's
 * `deleteDocument` above it), which collects the bytes once no link is left.
 */

import { logger } from '@/lib/logger';
import { DocMountBlobMetadata, DocMountBlobMetadataSchema, type DocMountFileLink } from '@/lib/schemas/mount-index.types';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { pathEquals, toldError } from './doc-mount-link-projection';
import { LIKE_ESCAPE_CHAR, escapeLikeLiteral } from './like-escape';
import { getRepositories } from '@/lib/repositories/locator';
import { getErrorMessage } from '@/lib/error-utils';
import { safeQuery } from './safe-query';

/**
 * Joined view: a blob row with the link metadata callers need to know where
 * this blob lives. Most legacy code paths want to enumerate blobs by mount
 * point and see their location, so we serve both in one shot.
 */
export interface DocMountBlobWithLink extends DocMountBlobMetadata {
  linkId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  folderId: string | null;
  originalFileName: string;
  originalMimeType: string;
  description: string;
  descriptionUpdatedAt: string | null;
  extractedText: string | null;
  extractedTextSha256: string | null;
  extractionStatus: 'none' | 'pending' | 'converted' | 'failed' | 'skipped';
  extractionError: string | null;
  lastModified: string;
}

export type ExtractionStatus = 'none' | 'pending' | 'converted' | 'failed' | 'skipped';

export interface UpdateExtractedTextInput {
  extractedText: string | null;
  extractedTextSha256: string | null;
  extractionStatus: ExtractionStatus;
  extractionError?: string | null;
  /**
   * What the link says of its conversion, written in the same statement. Its
   * chunks are then still to be made (`chunkCount` 0). Left out, as an import of
   * stored text leaves it out, the link keeps what it has.
   */
  conversion?: {
    status: DocMountFileLink['conversionStatus'];
    error: string | null;
    plainTextLength: number | null;
  };
}

const TABLE = 'doc_mount_blobs';

/**
 * The blob + link joined view, spelled once: blob metadata (never `data`)
 * with the link fields that say where it lives. Use with
 * {@link BLOB_WITH_LINK_FROM}.
 */
const BLOB_WITH_LINK_COLUMNS = `
  b.id, b.fileId, b.sha256, b.sizeBytes, b.storedMimeType,
  b.createdAt, b.updatedAt,
  l.id AS linkId, l.mountPointId, l.relativePath, l.fileName,
  l.folderId, l.originalFileName, l.originalMimeType,
  l.description, l.descriptionUpdatedAt,
  l.extractedText, l.extractedTextSha256, l.extractionStatus, l.extractionError,
  l.lastModified`;
const BLOB_WITH_LINK_FROM = 'FROM doc_mount_file_links l JOIN doc_mount_blobs b ON b.fileId = l.fileId';

/** Columns the link repository's raw insert and every reader depend on. */
const REQUIRED_COLUMNS = ['id', 'fileId', 'sha256', 'sizeBytes', 'storedMimeType', 'data', 'createdAt', 'updatedAt'];

/**
 * Legacy "give me a blob row at this (mount, path)" input — preserves the
 * old call shape on top of the new content/link split. Internally this
 * walks through docMountFileLinks.linkBlobContent to dedup by sha and
 * upsert the link row.
 */
export interface CreateBlobInput {
  mountPointId: string;
  relativePath: string;
  originalFileName: string;
  originalMimeType: string;
  storedMimeType: string;
  sha256: string;
  data: Buffer;
  description?: string;
  fileName?: string;
  folderId?: string | null;
  /** A blob's own kinds only; text held in the database is a document. */
  fileType?: 'pdf' | 'docx' | 'blob';
  /**
   * Explicit row ids for `preserveIds` imports (archive/rehydrate, spec F4).
   * Forwarded to linkBlobContent, which honors each only when the row in
   * question is actually being created — existing rows keep their own ids.
   */
  fileId?: string;
  linkId?: string;
  blobId?: string;
  /**
   * Forwarded to linkBlobContent. Defaults to `true` (normalize images to
   * WebP). Set `false` ONLY for byte-fidelity restores — `.qtap` import and
   * archive rehydrate — where the bytes must return exactly as archived.
   */
  normalizeImages?: boolean;
  /** Forwarded to linkBlobContent: `false` closes the link in the same write. */
  allowEmbed?: boolean;
  allowCharacterRead?: boolean;
  allowCharacterWrite?: boolean;
}

const GENERIC_MIME_TYPE = 'application/octet-stream';

/**
 * The type of the bytes at one location. The blob row is shared by every file
 * with the same bytes and keeps the type the first of them was stored with, so
 * a file later uploaded with its proper type was served as the first one's.
 * The link has the type its own file was given. A bitmap is the exception: the
 * store may have converted it to WebP, which only the blob row records, and a
 * bitmap's type is a fact of its bytes. A link that was given no type, or the
 * one that says nothing, takes the blob row's.
 */
function storedTypeAtLink(row: Pick<DocMountBlobWithLink, 'storedMimeType' | 'originalMimeType'>): string {
  const isBitmap = row.storedMimeType.startsWith('image/') && !row.storedMimeType.startsWith('image/svg');
  if (isBitmap || !row.originalMimeType || row.originalMimeType === GENERIC_MIME_TYPE) return row.storedMimeType;
  return row.originalMimeType;
}

/**
 * A joined row as it is read: typed as its own location has it
 * ({@link storedTypeAtLink}), and the failure stored on it told without a path
 * on disk (`toldError`).
 */
function asRead(row: DocMountBlobWithLink): DocMountBlobWithLink {
  const storedMimeType = storedTypeAtLink(row);
  if (storedMimeType !== row.storedMimeType) {
    logger.debug('A file shares its bytes with one stored under another type; answering with its own', {
      linkId: row.linkId, sharedType: row.storedMimeType, storedMimeType,
    });
  }
  return {
    ...row,
    storedMimeType,
    extractionError: row.extractionError ? toldError(row.extractionError) : row.extractionError,
  };
}

function rowToMetadata(row: Record<string, unknown>): DocMountBlobMetadata {
  // Drop the `data` column if it leaked in — metadata queries should never
  // hydrate the blob bytes, but this guards against programmer error.
  const { data: _data, ...metadata } = row as Record<string, unknown> & { data?: Buffer };
  return DocMountBlobMetadataSchema.parse(metadata);
}

export class DocMountBlobsRepository {
  /**
   * The database this repository's table lives in — declared here as the
   * `AbstractBaseRepository` family declares it, so the background-job
   * write partitioner's key set can be checked against every repository.
   */
  readonly dbTarget = 'mountIndex' as const;
  private tableInitialized = false;

  private db() {
    const db = requireMountIndexDb();

    if (!this.tableInitialized) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS "${TABLE}" (
          "id" TEXT PRIMARY KEY,
          "fileId" TEXT NOT NULL,
          "sha256" TEXT NOT NULL,
          "sizeBytes" INTEGER NOT NULL,
          "storedMimeType" TEXT NOT NULL,
          "data" BLOB NOT NULL,
          "createdAt" TEXT NOT NULL,
          "updatedAt" TEXT NOT NULL,
          FOREIGN KEY ("fileId") REFERENCES "doc_mount_files" ("id") ON DELETE CASCADE
        )
      `);
      db.exec(
        `CREATE UNIQUE INDEX IF NOT EXISTS "idx_${TABLE}_fileId" ` +
        `ON "${TABLE}" ("fileId")`
      );

      this.tableInitialized = true;
    }

    return db;
  }

  /**
   * Boot-time structural check (bug 176), run by `verifyStructuralTables`.
   * Creating the table here matters as much as checking it: the link
   * repository writes `doc_mount_blobs` with raw SQL, so on a brand-new
   * instance nothing had created it before first-startup seeding linked the
   * sample characters' avatars, and every one failed with "no such table".
   * Returns the problem, or null. Never throws.
   */
  async verifyStructure(): Promise<string | null> {
    try {
      const db = this.db();
      const columns = new Set(
        (db.prepare(`PRAGMA table_info("${TABLE}")`).all() as Array<{ name: string }>).map(c => c.name),
      );
      const missing = REQUIRED_COLUMNS.filter(c => !columns.has(c));
      logger.debug('Verified doc-mount blob table structure', { table: TABLE, ok: missing.length === 0 });
      return missing.length === 0 ? null : `${TABLE} in mount-index database is missing columns: ${missing.join(', ')}`;
    } catch (error) {
      return `${TABLE} in mount-index database: ${getErrorMessage(error)}`;
    }
  }

  async findById(id: string): Promise<DocMountBlobMetadata | null> {
    return safeQuery(
      async () => {
        const row = this.db().prepare(
          `SELECT id, fileId, sha256, sizeBytes, storedMimeType, createdAt, updatedAt
           FROM "${TABLE}" WHERE id = ?`
        ).get(id) as Record<string, unknown> | undefined;
        return row ? rowToMetadata(row) : null;
      },
      'Failed to find blob by id',
      { id },
      null,
    );
  }

  async findByFileId(fileId: string): Promise<DocMountBlobMetadata | null> {
    return safeQuery(
      async () => {
        const row = this.db().prepare(
          `SELECT id, fileId, sha256, sizeBytes, storedMimeType, createdAt, updatedAt
           FROM "${TABLE}" WHERE fileId = ?`
        ).get(fileId) as Record<string, unknown> | undefined;
        return row ? rowToMetadata(row) : null;
      },
      'Failed to find blob by fileId',
      { fileId },
      null,
    );
  }

  /**
   * Read the raw bytes for a blob row. Resolves either an id or a fileId
   * (the latter is more common now since callers usually hold a file
   * reference, not a blob row).
   */
  async readData(id: string): Promise<Buffer | null> {
    return safeQuery(
      async () => {
        const row = this.db().prepare(
          `SELECT data FROM "${TABLE}" WHERE id = ?`
        ).get(id) as { data: Buffer } | undefined;
        return row ? row.data : null;
      },
      'Failed to read blob data',
      { id },
      null,
    );
  }

  async readDataByFileId(fileId: string): Promise<Buffer | null> {
    return safeQuery(
      async () => {
        const row = this.db().prepare(
          `SELECT data FROM "${TABLE}" WHERE fileId = ?`
        ).get(fileId) as { data: Buffer } | undefined;
        return row ? row.data : null;
      },
      'Failed to read blob data by fileId',
      { fileId },
      null,
    );
  }

  /**
   * Legacy facade for callers that hold a (mountPointId, relativePath)
   * tuple and want one-call write semantics. Delegates to
   * docMountFileLinks.linkBlobContent, returning the resulting blob row
   * (with link metadata attached via the joined view for compatibility
   * with old call sites that read mountPointId / relativePath / etc).
   *
   * One caller is left, the `.qtap` importer, which restores rows with their
   * ids and bytes as they were. Nothing else may use it: it skips the byte
   * pipeline (`storeMountFile`), so what it writes has no extracted text, no
   * chunks and no store event (#427). A grep-test holds the line
   * (`blob-facade-chokepoint.test.ts`).
   */
  async create(input: CreateBlobInput): Promise<DocMountBlobWithLink> {
    const path = await import('path');
    const repos = getRepositories();
    const { link } = await repos.docMountFileLinks.linkBlobContent({
      mountPointId: input.mountPointId,
      relativePath: input.relativePath,
      fileName: input.fileName ?? path.posix.basename(input.relativePath),
      folderId: input.folderId ?? null,
      fileType: input.fileType ?? 'blob',
      originalFileName: input.originalFileName,
      originalMimeType: input.originalMimeType,
      storedMimeType: input.storedMimeType,
      sha256: input.sha256,
      data: input.data,
      description: input.description,
      fileId: input.fileId,
      linkId: input.linkId,
      blobId: input.blobId,
      normalizeImages: input.normalizeImages,
      allowEmbed: input.allowEmbed,
      allowCharacterRead: input.allowCharacterRead,
      allowCharacterWrite: input.allowCharacterWrite,
    });

    const found = await this.findByMountPointAndPath(link.mountPointId, link.relativePath);
    if (!found) {
      throw new Error(
        `Blob row not visible after upsert: ${link.mountPointId}/${link.relativePath}`
      );
    }
    return found;
  }

  // ============================================================================
  // Joined-view helpers (blob + link metadata)
  // ============================================================================

  /**
   * Find a blob at a (mountPointId, relativePath) location. Joins through
   * doc_mount_file_links to resolve the location. Returns the blob
   * metadata with link fields attached.
   */
  async findByMountPointAndPath(
    mountPointId: string,
    relativePath: string
  ): Promise<DocMountBlobWithLink | null> {
    return safeQuery(
      async () => {
        const db = this.db();
        const row = db.prepare(
          `SELECT ${BLOB_WITH_LINK_COLUMNS} ${BLOB_WITH_LINK_FROM}
           WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}`
        ).get(mountPointId, relativePath) as DocMountBlobWithLink | undefined;
        return row ? asRead(row) : null;
      },
      'Failed to find blob by path',
      { mountPointId, relativePath },
      null,
    );
  }

  /**
   * The blob behind one link, with that link's metadata attached; null when
   * the link is gone or carries no blob bytes.
   */
  async findByLinkId(linkId: string): Promise<DocMountBlobWithLink | null> {
    return safeQuery(
      async () => {
        const row = this.db().prepare(
          `SELECT ${BLOB_WITH_LINK_COLUMNS} ${BLOB_WITH_LINK_FROM} WHERE l.id = ?`
        ).get(linkId) as DocMountBlobWithLink | undefined;
        return row ? asRead(row) : null;
      },
      'Failed to find blob by link id',
      { linkId },
      null,
    );
  }

  /**
   * List every blob visible at a mount point (joined through links).
   * Honors an optional folder filter — when set, results are limited to
   * blobs whose relativePath sits inside that folder prefix, taken literally
   * (LIKE wildcards in the name are escaped) and without regard to ASCII case.
   */
  async listByMountPoint(
    mountPointId: string,
    options: { folder?: string } = {}
  ): Promise<DocMountBlobWithLink[]> {
    return safeQuery(
      async () => {
        const db = this.db();
        const baseSelect = `SELECT ${BLOB_WITH_LINK_COLUMNS} ${BLOB_WITH_LINK_FROM} WHERE l.mountPointId = ?`;

        let rows: DocMountBlobWithLink[];
        if (options.folder !== undefined) {
          // The folder is a literal prefix: `_` and `%` in its name are
          // characters, not wildcards (`my_photos` must not list `myXphotos/`).
          const folderPrefix = options.folder.endsWith('/') ? options.folder : `${options.folder}/`;
          rows = db.prepare(
            `${baseSelect} AND l.relativePath LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}' ORDER BY l.relativePath ASC`
          ).all(mountPointId, `${escapeLikeLiteral(folderPrefix)}%`) as DocMountBlobWithLink[];
          logger.debug('Listed blobs under a folder', { mountPointId, folder: options.folder, count: rows.length });
        } else {
          rows = db.prepare(
            `${baseSelect} ORDER BY l.relativePath ASC`
          ).all(mountPointId) as DocMountBlobWithLink[];
        }
        return rows.map(asRead);
      },
      'Failed to list blobs by mount point',
      { mountPointId },
      [],
    );
  }

  /**
   * Every blob link whose bytes are in the database, still marked
   * `extractionStatus = 'none'`, whose path ends in one of `extensions`
   * (lower-case, with the dot). The startup backfill's worklist (bug 260):
   * uploads that predate text extraction. That is every blob of a
   * database-backed store, and the uploads a folder-backed store keeps in the
   * database; the rest of such a store is on disk, where the scan reads it.
   * Extension matching is case-insensitive.
   */
  async listUnextractedByExtensions(extensions: string[]): Promise<DocMountBlobWithLink[]> {
    if (extensions.length === 0) return [];
    return safeQuery(
      async () => {
        const likes = extensions.map(() => 'LOWER(l.relativePath) LIKE ?').join(' OR ');
        const rows = this.db().prepare(
          `SELECT ${BLOB_WITH_LINK_COLUMNS} ${BLOB_WITH_LINK_FROM}
           JOIN doc_mount_points m ON m.id = l.mountPointId
           JOIN doc_mount_files f ON f.id = l.fileId
           WHERE (m.mountType = 'database' OR f.source = 'database')
             AND COALESCE(l.extractionStatus, 'none') = 'none' AND (${likes})
           ORDER BY l.mountPointId, l.relativePath`
        ).all(...extensions.map(ext => `%${ext.toLowerCase()}`)) as DocMountBlobWithLink[];
        logger.debug('Listed the uploads whose text was never extracted', { count: rows.length });
        return rows.map(asRead);
      },
      'Failed to list unextracted blobs',
      { extensions },
      [],
    );
  }

  /**
   * The uploads a folder-backed store keeps in the database whose text was
   * extracted and never chunked, so that search and recall cannot find them. In a
   * database-backed store the rescan picks such a file up.
   */
  async listExtractedWithoutChunks(): Promise<DocMountBlobWithLink[]> {
    return safeQuery(
      async () => {
        const rows = this.db().prepare(
          `SELECT ${BLOB_WITH_LINK_COLUMNS} ${BLOB_WITH_LINK_FROM}
           JOIN doc_mount_points m ON m.id = l.mountPointId
           JOIN doc_mount_files f ON f.id = l.fileId
           WHERE m.mountType <> 'database' AND f.source = 'database'
             AND l.extractionStatus = 'converted' AND l.chunkCount = 0
             AND l.extractedText IS NOT NULL
           ORDER BY l.mountPointId, l.relativePath`
        ).all() as DocMountBlobWithLink[];
        logger.debug('Listed the uploads with extracted text and no chunks', { count: rows.length });
        return rows.map(asRead);
      },
      'Failed to list uploads with extracted text and no chunks',
      {},
      [],
    );
  }

  /**
   * Update the description on one link to a blob row. Blobs themselves don't
   * carry per-link metadata; the description is a property of the
   * (mountPoint, path) link, and content-addressing means one blob row can
   * carry several links — a character vault holds every avatar at both
   * `photos/` and `images/history/`, byte-identical, on one file row.
   *
   * `linkId` is therefore **required**: there is no such thing as "the"
   * link for a blob. It used to be optional, and the two-argument form
   * resolved the target with `WHERE fileId = ? LIMIT 1`, which wrote the
   * caption to an arbitrary one of the sharing locations (bug 157). Callers
   * that hold a path already hold the link — `findByMountPointAndPath`
   * returns `linkId` on the joined view.
   */
  async updateDescription(
    id: string,
    description: string,
    linkId: string
  ): Promise<DocMountBlobWithLink | null> {
    try {
      const db = this.db();
      const now = new Date().toISOString();

      const blob = await this.findById(id);
      if (!blob) return null;

      const { changes } = db.prepare(
        `UPDATE doc_mount_file_links
         SET description = ?, descriptionUpdatedAt = ?, updatedAt = ?
         WHERE id = ? AND fileId = ?`
      ).run(description, now, now, linkId, blob.fileId);
      if (changes === 0) {
        logger.debug('The link holds another file by now; its caption was not written', { id, linkId });
        return null;
      }

      // Return the joined view so callers can pick up the new metadata.
      return this.findByLinkId(linkId);
    } catch (error) {
      logger.warn('Failed to update blob description', {
        id,
        error: getErrorMessage(error),
      });
      return null;
    }
  }

  /**
   * Update the extracted-text / extraction-status fields on one link to a
   * blob row. Same per-link semantics as updateDescription, `linkId`
   * included: the extracted text of a shared blob belongs to a location,
   * not to the bytes.
   *
   * Null, with nothing written, when the link no longer holds this blob: a
   * conversion takes long, and a file can be replaced under its id meanwhile.
   * Null too when the write failed, which is logged.
   */
  async updateExtractedText(
    id: string,
    input: UpdateExtractedTextInput,
    linkId: string
  ): Promise<DocMountBlobWithLink | null> {
    try {
      const db = this.db();
      const now = new Date().toISOString();

      const blob = await this.findById(id);
      if (!blob) return null;

      const { conversion } = input;
      const { changes } = db.prepare(
        `UPDATE doc_mount_file_links SET
           extractedText = ?, extractedTextSha256 = ?,
           extractionStatus = ?, extractionError = ?,
           ${conversion ? 'conversionStatus = ?, conversionError = ?, plainTextLength = ?, chunkCount = 0,' : ''}
           updatedAt = ?
         WHERE id = ? AND fileId = ?`
      ).run(
        input.extractedText,
        input.extractedTextSha256,
        input.extractionStatus,
        input.extractionError ?? null,
        ...(conversion ? [conversion.status, conversion.error, conversion.plainTextLength] : []),
        now,
        linkId,
        blob.fileId
      );
      if (changes === 0) {
        logger.debug('The link holds another file by now; its extracted text was not written', { id, linkId });
        return null;
      }

      return this.findByLinkId(linkId);
    } catch (error) {
      logger.warn('Failed to update blob extracted text', {
        id,
        error: getErrorMessage(error),
      });
      return null;
    }
  }
}
