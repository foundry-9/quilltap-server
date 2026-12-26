/**
 * Document Mount Documents Repository
 *
 * Stores the text content of database-backed files inside
 * quilltap-mount-index.db. Content-addressable: keyed by fileId (UNIQUE),
 * mirroring the file row in doc_mount_files. Multiple hard links may
 * reference the same document via doc_mount_file_links.
 *
 * Path/mount lookups have moved to DocMountFileLinksRepository — consumers
 * that have a (mountPointId, relativePath) handle should resolve to a link
 * first and then call findByFileId here.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { DocMountDocument, DocMountDocumentSchema } from '@/lib/schemas/mount-index.types';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import { TypedQueryFilter } from '../interfaces';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { ensureLinkGroupColumn } from './mount-index-case-repair';
import { pathEquals } from './doc-mount-link-projection';
import { locationFileType } from '@/lib/mount-index/path-utils';

/**
 * Joined view: a document row with the link metadata callers need to know
 * "where this document lives." Most overlay code paths want to iterate
 * documents AND see their (mountPointId, relativePath, fileName) tuple, so
 * we serve both in one shot rather than forcing two queries.
 */
export interface DocMountDocumentWithLink extends DocMountDocument {
  linkId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  folderId: string | null;
  fileType: 'pdf' | 'docx' | 'markdown' | 'txt' | 'json' | 'jsonl' | 'blob';
  lastModified: string;
  /** Set when this link is part of a deliberate hard-link group. */
  linkGroupId: string | null;
}

/**
 * The document + link joined view, spelled once: the document row, the link
 * fields that say where it lives, and the content row's fileType. Use with
 * {@link DOCUMENT_WITH_LINK_FROM}.
 */
const DOCUMENT_WITH_LINK_COLUMNS = `
  d.id, d.fileId, d.content, d.contentSha256, d.plainTextLength,
  d.createdAt, d.updatedAt,
  l.id AS linkId, l.mountPointId, l.relativePath, l.fileName,
  l.folderId, l.lastModified, l.linkGroupId,
  f.fileType`;
const DOCUMENT_WITH_LINK_FROM = `FROM doc_mount_file_links l
  JOIN doc_mount_documents d ON d.fileId = l.fileId
  JOIN doc_mount_files f ON f.id = l.fileId`;

/**
 * A row of the joined view with the location's own file type: the content
 * row's type is shared by every location of the same text, and `notes.md`
 * and `notes.txt` holding it are still a markdown file and a plain-text one
 * (`locationFileType`, #398).
 */
function atLocation(row: DocMountDocumentWithLink): DocMountDocumentWithLink {
  return { ...row, fileType: locationFileType(row.relativePath, row.fileType) };
}

/** The document at a store path, or null when the store holds none there. */
function selectAtPath(db: DatabaseType, mountPointId: string, relativePath: string): DocMountDocumentWithLink | null {
  const row = db.prepare(
    `SELECT ${DOCUMENT_WITH_LINK_COLUMNS} ${DOCUMENT_WITH_LINK_FROM}
     WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}
     LIMIT 1`
  ).get(mountPointId, relativePath) as DocMountDocumentWithLink | undefined;
  return row ? atLocation(row) : null;
}

export class DocMountDocumentsRepository extends AbstractDedicatedDbRepository<DocMountDocument> {
  constructor() {
    super('doc_mount_documents', DocMountDocumentSchema, { dbTarget: 'mountIndex', acquireDb: requireMountIndexDb });
  }

  /**
   * Extra DDL, run once after the generated statements on first access.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    // fileId is the natural key; UNIQUE so one document per file row.
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS "idx_${this.collectionName}_fileId" ` +
      `ON "${this.collectionName}" ("fileId")`
    );

    // The joined views below select l.linkGroupId off doc_mount_file_links.
    // This repository's init is reachable without the links repository's
    // having run, so align that column here too rather than depending on
    // initialization order (a missing column reads as "document not found").
    ensureLinkGroupColumn(db);
  }

  // ============================================================================
  // Content-addressable queries
  // ============================================================================

  /**
   * Fetch the document content for a given file row.
   */
  async findByFileId(fileId: string): Promise<DocMountDocument | null> {
    return this.safeQuery(
      async () => this.findOneByFilter({ fileId } as TypedQueryFilter<DocMountDocument>),
      'Error finding document by file ID',
      { fileId },
      null
    );
  }

  // ============================================================================
  // Joined-view helpers (document + link metadata)
  // ============================================================================

  /**
   * Find a document at a (mountPointId, relativePath) location. Joins
   * through doc_mount_file_links to resolve the location; documents
   * themselves are no longer indexed by path. Returns the document content
   * with link metadata attached.
   *
   * Case-insensitive on relativePath (`pathEquals`, the store's NOCASE rule:
   * the vault-driven overlays depend on `manifesto.md` finding `Manifesto.md`).
   *
   * Null also when the read fails; a caller that must tell the two apart uses
   * {@link findByMountPointAndPathOrThrow}.
   */
  async findByMountPointAndPath(
    mountPointId: string,
    relativePath: string
  ): Promise<DocMountDocumentWithLink | null> {
    return this.withRawDb(
      null,
      (db) => selectAtPath(db, mountPointId, relativePath),
      'Error finding document by mount point and path',
      { mountPointId, relativePath }
    );
  }

  /**
   * {@link findByMountPointAndPath} without the fallback: null only when the
   * store holds no document at the path. A query that fails throws, and so does
   * a mount-index database that cannot be opened (`withRawDb`'s `'rethrow'`
   * mode still answers the fallback for that one). For an editor, which would
   * otherwise open empty and save over the stored text (#1059).
   *
   * Not for a job handler: the job child's read-your-writes overlay covers
   * only the lenient read.
   *
   * @throws whatever opening the database or the query threw
   */
  async findByMountPointAndPathOrThrow(
    mountPointId: string,
    relativePath: string
  ): Promise<DocMountDocumentWithLink | null> {
    return this.safeQuery(
      async () => selectAtPath(await this.ensureRawDb(), mountPointId, relativePath),
      'Error finding document by mount point and path (strict)',
      { mountPointId, relativePath }
    );
  }

  /**
   * Batch resolve documents at the same relativePath across many mount
   * points. Used by overlay loaders (character properties.json, etc.) to
   * hydrate bulk character lists without N+1 queries.
   */
  async findManyByMountPointsAndPath(
    mountPointIds: string[],
    relativePath: string
  ): Promise<DocMountDocumentWithLink[]> {
    if (mountPointIds.length === 0) return [];
    return this.withRawDb(
      [],
      async (db) => {
        const placeholders = mountPointIds.map(() => '?').join(',');
        return (db.prepare(
          `SELECT ${DOCUMENT_WITH_LINK_COLUMNS} ${DOCUMENT_WITH_LINK_FROM}
           WHERE l.mountPointId IN (${placeholders})
             AND ${pathEquals('l.relativePath')}`
        ).all(...mountPointIds, relativePath) as DocMountDocumentWithLink[]).map(atLocation);
      },
      'Error finding documents by mount point IDs and path',
      { mountPointIdCount: mountPointIds.length, relativePath }
    );
  }

  /**
   * Find documents with a specific extension inside a named folder, across
   * many mount points. Used by overlay loaders that enumerate directories
   * (Prompts/*.md, Scenarios/*.md) to avoid N+1 queries.
   *
   * Default behavior (`options.recursive = false`) returns only top-level
   * files — nested folders are excluded so existing overlay loaders see the
   * same shape as before. Pass `recursive: true` to include nested files
   * (e.g. `Core/manifesto.md` + `Core/desires/love.md`).
   */
  async findManyByMountPointsInFolder(
    mountPointIds: string[],
    folder: string,
    extension: string = '.md',
    options: { recursive?: boolean } = {}
  ): Promise<DocMountDocumentWithLink[]> {
    if (mountPointIds.length === 0) return [];
    const prefix = `${folder}/`;
    const prefixLower = prefix.toLowerCase();
    const extensionLower = extension.toLowerCase();
    const recursive = options.recursive === true;
    return this.withRawDb(
      [],
      async (db) => {
        const placeholders = mountPointIds.map(() => '?').join(',');
        const rows = db.prepare(
          `SELECT ${DOCUMENT_WITH_LINK_COLUMNS} ${DOCUMENT_WITH_LINK_FROM}
           WHERE l.mountPointId IN (${placeholders})
             AND LOWER(l.relativePath) LIKE ?`
        ).all(...mountPointIds, `${prefixLower}%`) as DocMountDocumentWithLink[];
        return rows.filter((doc) => {
          const pathLower = doc.relativePath.toLowerCase();
          if (!pathLower.startsWith(prefixLower)) return false;
          const rest = pathLower.slice(prefixLower.length);
          if (rest.length === 0) return false;
          if (!recursive && rest.includes('/')) return false;
          return rest.endsWith(extensionLower);
        }).map(atLocation);
      },
      'Error finding documents by mount point IDs and folder',
      { mountPointIdCount: mountPointIds.length, folder, extension, recursive }
    );
  }

  /**
   * Documents under a named folder (any depth, any mount point) with the
   * given extension whose content contains at least one of `needles`
   * (plain substring match). Lets a caller that wants a few records by an id
   * kept inside the file — an Inventory archetype named by an instance —
   * fetch the candidates instead of every file in the instance. Callers still
   * parse and match exactly: a substring hit is only a candidate.
   */
  async findManyInFolderContaining(
    folder: string,
    extension: string,
    needles: readonly string[],
  ): Promise<DocMountDocumentWithLink[]> {
    const wanted = needles.filter((needle) => needle.length > 0);
    if (wanted.length === 0) return [];
    const prefixLower = `${folder}/`.toLowerCase();
    const extensionLower = extension.toLowerCase();
    return this.withRawDb(
      [],
      async (db) => {
        const contains = wanted.map(() => 'instr(d.content, ?) > 0').join(' OR ');
        const rows = db.prepare(
          `SELECT ${DOCUMENT_WITH_LINK_COLUMNS} ${DOCUMENT_WITH_LINK_FROM}
           WHERE LOWER(l.relativePath) LIKE ?
             AND (${contains})`
        ).all(`${prefixLower}%`, ...wanted) as DocMountDocumentWithLink[];
        return rows.filter((doc) => {
          const pathLower = doc.relativePath.toLowerCase();
          return pathLower.startsWith(prefixLower) && pathLower.endsWith(extensionLower);
        }).map(atLocation);
      },
      'Error finding documents in a folder by content',
      { folder, extension, needleCount: wanted.length }
    );
  }

  /**
   * Joined-view list of every document at a mount point. Uses the link
   * table to drive enumeration so the returned rows carry mountPointId,
   * relativePath, fileName, etc.
   */
  async findByMountPointId(mountPointId: string): Promise<DocMountDocumentWithLink[]> {
    return this.withRawDb(
      [],
      async (db) => {
        return (db.prepare(
          `SELECT ${DOCUMENT_WITH_LINK_COLUMNS} ${DOCUMENT_WITH_LINK_FROM}
           WHERE l.mountPointId = ?`
        ).all(mountPointId) as DocMountDocumentWithLink[]).map(atLocation);
      },
      'Error finding documents by mount point ID',
      { mountPointId }
    );
  }
}
