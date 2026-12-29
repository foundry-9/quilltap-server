/**
 * Point document-store links and folders at a folder row that exists.
 *
 * `doc_mount_file_links.folderId` and `doc_mount_folders.parentId` have no
 * foreign key, so either can name a folder row that is gone (#1110). This finds
 * such a row its folder from its own path, making the folder when there is none.
 *
 * Two callers: the migration `repair-doc-mount-missing-folder-refs-v1`, for the
 * rows an instance already has, and the repair a backup restore runs over the
 * rows it wrote (`migrations/lib/row-repairs/missing-folders.ts`, #1118).
 *
 * It works on a mount-index handle the caller holds, and logs nothing itself: a
 * migration must not load the app's logger, and a restore has its own.
 *
 * @module migrations/lib/missing-folder-refs
 */

import * as posixPath from 'path/posix';
import { randomUUID } from 'crypto';
import type { Database as DatabaseType, Statement } from 'better-sqlite3';

export function tableExists(db: DatabaseType, name: string): boolean {
  const row = db.prepare(
    `SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`
  ).get(name) as { name: string } | undefined;
  return row !== undefined;
}

/** A folder by its path in a store, whatever its case. */
export const FOLDER_FIND_SQL =
  'SELECT id, path FROM doc_mount_folders WHERE mountPointId = ? AND path = ? COLLATE NOCASE';

/** The insert `ensureFolderPathSync` uses for a folder that is not there. */
export const FOLDER_INSERT_SQL =
  `INSERT INTO doc_mount_folders (id, mountPointId, parentId, name, path, createdAt, updatedAt)
   VALUES (?, ?, ?, ?, ?, ?, ?)`;

/**
 * Walk every segment of `dir` (POSIX-style, no leading/trailing slash) and
 * find-or-create a doc_mount_folders row for each. Returns the leaf
 * folderId, or null when `dir` is empty / `.`.
 *
 * Mirrors `ensureLinkFolderId` in the repository file. Kept apart from it so
 * the migrations have no runtime dependency on the repositories.
 *
 * A folder is found whatever its case (`findStmt` compares `path` NOCASE):
 * the store's rule is one folder per name, case-insensitively, under a
 * parent, held by a unique index. A link at `notes/a.md` beside an existing
 * folder `Notes` used to miss the lookup, fail the insert on that index, miss
 * again, and throw, which stopped start-up (#753). The folder found is the
 * one used, and its own spelling of the path is what child paths are built on.
 */
export function ensureFolderPathSync(
  db: DatabaseType,
  findStmt: Statement<unknown[]>,
  insertStmt: Statement<unknown[]>,
  mountPointId: string,
  dir: string,
  now: string,
): string | null {
  if (!dir || dir === '.' || dir === '/') return null;
  const normalized = dir.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return null;
  const segments = normalized.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return null;

  let currentParentId: string | null = null;
  let currentPath = '';

  for (const segment of segments) {
    currentPath = currentPath ? `${currentPath}/${segment}` : segment;
    let row = findStmt.get(mountPointId, currentPath) as { id: string; path: string } | undefined;
    if (!row) {
      const id = randomUUID();
      try {
        insertStmt.run(id, mountPointId, currentParentId, segment, currentPath, now, now);
        currentParentId = id;
        continue;
      } catch (err) {
        row = findStmt.get(mountPointId, currentPath) as { id: string; path: string } | undefined;
        if (!row) throw err;
      }
    }
    currentParentId = row.id;
    currentPath = row.path;
  }

  return currentParentId;
}

const FOLDERS_WITHOUT_PARENT_SQL = `
  SELECT id, mountPointId, path FROM doc_mount_folders AS f
   WHERE f.parentId IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM doc_mount_folders AS p WHERE p.id = f.parentId)
   ORDER BY f.mountPointId, f.path`;

const LINKS_WITHOUT_FOLDER_SQL = `
  SELECT id, mountPointId, relativePath AS path FROM doc_mount_file_links AS l
   WHERE l.folderId IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM doc_mount_folders AS f WHERE f.id = l.folderId)
   ORDER BY l.mountPointId, l.relativePath`;

interface MisfiledRow {
  id: string;
  mountPointId: string;
  path: string;
}

export interface FolderRefRepairOptions {
  /**
   * Give each repaired row the current time as its `updatedAt`. A restore says
   * false: the rows keep the dates the backup gave them (#454). A folder row
   * made here is new, and takes the current time either way.
   */
  stampUpdatedAt: boolean;
  /** The rows to repair; all of them when it is left out. A restore names the ones it wrote. */
  inScope?: (kind: 'folders' | 'links', id: string) => boolean;
  /** Told of each row that could not be filed and was left as it was. */
  onSkipped?: (kind: 'folders' | 'links', id: string, error: unknown) => void;
  onProgress?: (done: number, total: number, kind: 'folders' | 'links') => void;
}

/** Repair every row in `db` that names a missing folder, in one transaction. */
export function repairMissingFolderRefs(
  db: DatabaseType,
  { stampUpdatedAt, inScope, onSkipped, onProgress }: FolderRefRepairOptions,
): { folders: number; links: number; skipped: number } {
  const find = db.prepare(FOLDER_FIND_SQL);
  const insert = db.prepare(FOLDER_INSERT_SQL);
  const now = new Date().toISOString();
  const stamp = stampUpdatedAt ? now : null;
  const counts = { folders: 0, links: 0, skipped: 0 };

  const refile = (misfiled: MisfiledRow[], updateSql: string, kind: 'folders' | 'links'): void => {
    const rows = inScope ? misfiled.filter((row) => inScope(kind, row.id)) : misfiled;
    const update = db.prepare(updateSql);
    rows.forEach((row, index) => {
      try {
        const folderId = ensureFolderPathSync(db, find, insert, row.mountPointId, posixPath.dirname(row.path), now);
        update.run(folderId, stamp, row.id);
        counts[kind]++;
      } catch (error) {
        counts.skipped++;
        onSkipped?.(kind, row.id, error);
      }
      onProgress?.(index + 1, rows.length, kind);
    });
  };

  db.transaction(() => {
    // Folders first, so a link's folder is found under a parent that is there.
    refile(
      db.prepare(FOLDERS_WITHOUT_PARENT_SQL).all() as MisfiledRow[],
      'UPDATE doc_mount_folders SET parentId = ?, updatedAt = COALESCE(?, updatedAt) WHERE id = ?',
      'folders',
    );
    refile(
      db.prepare(LINKS_WITHOUT_FOLDER_SQL).all() as MisfiledRow[],
      'UPDATE doc_mount_file_links SET folderId = ?, updatedAt = COALESCE(?, updatedAt) WHERE id = ?',
      'links',
    );
  })();
  return counts;
}

/** Whether any row in `db` names a missing folder. */
export function hasMissingFolderRefs(db: DatabaseType): boolean {
  if (!tableExists(db, 'doc_mount_file_links') || !tableExists(db, 'doc_mount_folders')) return false;
  return [FOLDERS_WITHOUT_PARENT_SQL, LINKS_WITHOUT_FOLDER_SQL]
    .some((sql) => db.prepare(`${sql} LIMIT 1`).get() !== undefined);
}
