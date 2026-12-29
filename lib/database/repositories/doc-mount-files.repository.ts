/**
 * Document Mount Files Repository
 *
 * Backend-agnostic repository for DocMountFile entities — the **content row**
 * for files indexed by the mount-index DB. Identity is the bytes (sha256 is
 * UNIQUE). Location and per-link metadata live on doc_mount_file_links.
 *
 * Lives in the dedicated mount index database (quilltap-mount-index.db) via
 * `AbstractDedicatedDbRepository`. When the mount index DB is in degraded
 * mode, getCollection() throws and safeQuery fallbacks kick in.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import {
  DocMountFile,
  DocMountFileLinkWithContent,
} from '@/lib/schemas/mount-index.types';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import { TypedQueryFilter } from '../interfaces';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { LINK_FILE_COLUMNS, LINK_FILE_FROM, mapLinkFileRow, pathEquals, resolveLinkSources } from './doc-mount-link-projection';
import { docMountFiles } from '../tables/mount-index';

export class DocMountFilesRepository extends AbstractDedicatedDbRepository<DocMountFile> {
  constructor() {
    super(docMountFiles, { acquireDb: requireMountIndexDb });
  }

  /**
   * Extra DDL, run once after the generated statements on first access.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    // Sha256 lookup index. Not UNIQUE — existing instances may carry
    // duplicate sha rows that pre-date the content/link split (every
    // (mountPoint, relativePath) used to be its own file row, and the
    // migration deliberately keeps them rather than collapsing). Writers
    // check findBySha256 before creating so a matching row is reused.
    db.exec(`CREATE INDEX IF NOT EXISTS idx_doc_mount_files_sha256 ON doc_mount_files (sha256)`);
  }

  // ============================================================================
  // Content-addressable helpers
  // ============================================================================

  /**
   * Find one content row by sha256, whichever comes first. Returns null if no
   * row matches. The same bytes can have several (see `onTableEnsured`), so
   * whoever wants every link to them asks `docMountFileLinks.findBySha256`.
   */
  async findBySha256(sha256: string): Promise<DocMountFile | null> {
    return this.safeQuery(
      async () => this.findOneByFilter({ sha256 } as TypedQueryFilter<DocMountFile>),
      'Error finding file by sha256',
      { sha256 },
      null
    );
  }

  /**
   * The distinct byte sizes of the content some link holds — one cheap read
   * for a caller that only needs to know whether bytes of a given size could
   * be in a store at all (the stray-file survey hashes a loose file only when
   * its size is here). Empty when the mount index cannot be read.
   */
  async listLinkedContentSizes(): Promise<number[]> {
    return this.withRawDb(
      [] as number[],
      (db) => {
        const rows = db.prepare(`SELECT DISTINCT f.fileSizeBytes AS size ${LINK_FILE_FROM}`).all() as Array<{ size: number }>;
        logger.debug('[DocMountFiles] Listed the distinct sizes of linked content', { sizes: rows.length });
        return rows.map((row) => row.size);
      },
      'Error listing the sizes of linked content',
    );
  }

  // ============================================================================
  // Joined-view facades — most callers want "what files are at this mount?"
  // and naturally hit the file repo first. Delegate to the link table.
  // ============================================================================

  /**
   * Return joined link + content rows for a mount point. Mirrors the
   * legacy DocMountFile shape (with mountPointId, relativePath, fileName,
   * etc.) so existing callers continue to compile.
   */
  async findByMountPointId(mountPointId: string): Promise<DocMountFileLinkWithContent[]> {
    return this.withRawDb(
      [],
      async (db) => {
        return queryLinks(db, 'WHERE l.mountPointId = ?', [mountPointId]);
      },
      'Error finding files by mount point ID',
      { mountPointId }
    );
  }

  /**
   * A store's totals, counted in SQL: how many files (links) it holds, their
   * summed size, and the sum of the links' recorded `chunkCount`. The same
   * join as {@link findByMountPointId}, without building a row per file.
   *
   * The stats passes ask this after every write to a store. Hydrating every
   * row to take `.length` of the result is what made a Search & Replace over
   * a large database store run the parent out of memory: a burst of writes
   * starts one pass after another, and each pass built every link row again.
   *
   * Null when the mount index cannot be read, so a caller writes no zeros
   * over the stats it already has.
   */
  async countByMountPointId(
    mountPointId: string
  ): Promise<{ files: number; bytes: number; linkChunks: number } | null> {
    return this.withRawDb(
      null,
      (db) => {
        const row = db.prepare(
          `SELECT COUNT(*) AS files,
                  COALESCE(SUM(f.fileSizeBytes), 0) AS bytes,
                  COALESCE(SUM(l.chunkCount), 0) AS linkChunks
           ${LINK_FILE_FROM}
           WHERE l.mountPointId = ?`
        ).get(mountPointId) as { files: number; bytes: number; linkChunks: number };
        return { files: row.files, bytes: row.bytes, linkChunks: row.linkChunks };
      },
      'Error counting files by mount point ID',
      { mountPointId }
    );
  }

  /**
   * Joined link + content row for a (mountPointId, relativePath) pair.
   */
  async findByMountPointAndPath(
    mountPointId: string,
    relativePath: string
  ): Promise<DocMountFileLinkWithContent | null> {
    return this.withRawDb(
      null,
      async (db) => {
        const rows = queryLinks(
          db,
          `WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}`,
          [mountPointId, relativePath]
        );
        return rows[0] ?? null;
      },
      'Error finding file by mount point and path',
      { mountPointId, relativePath }
    );
  }
}

/**
 * SELECT joined link + content rows through the shared projection, so the
 * facade answers exactly what the link repository answers.
 */
function queryLinks(
  db: DatabaseType,
  whereClause: string,
  params: unknown[]
): DocMountFileLinkWithContent[] {
  const sql = `SELECT ${LINK_FILE_COLUMNS} ${LINK_FILE_FROM} ${whereClause}`;
  return resolveLinkSources(db, (db.prepare(sql).all(...params) as Array<Record<string, unknown>>).map(mapLinkFileRow));
}
