/**
 * Mount-index case-collision repair
 *
 * Database-backed vaults treat names case-insensitively on the read side
 * (path lookups go through LOWER()/COLLATE NOCASE), so two siblings whose
 * names differ only by casing — `Lore` vs `lore`, `Notes.md` vs `notes.md` —
 * are ambiguous: readers resolve whichever row sorts first and the other is
 * shadowed. The uniqueness invariant is therefore case-INSENSITIVE:
 *
 *   - folder siblings: UNIQUE (mountPointId, parentId, name COLLATE NOCASE)
 *   - file links:      UNIQUE (mountPointId, relativePath COLLATE NOCASE)
 *   - store names:     UNIQUE (name COLLATE NOCASE) as the backstop, behind
 *                      the repository's own refusal of a taken name
 *                      (`foldStoreName`, which also folds non-ASCII case).
 *
 * The `ensure*NocaseUniqueIndex` helpers are called from the repositories'
 * lazy table-init blocks — once per process, i.e. effectively at every
 * startup. Each call renames any rows that violate the invariant (keep-oldest
 * wins, losers get the standard ` (2)`, ` (3)`, … suffix) and then makes sure
 * a *genuine* unique NOCASE index is in place, replacing the legacy
 * case-sensitive one or any tampered stand-in.
 *
 * The repair scan runs UNCONDITIONALLY, not just when the index is missing:
 * the index blocks violations while it is present and honest, but the
 * database is a file the operator can open directly, so rows can drift in
 * from outside — an index dropped and duplicates inserted, or an index
 * recreated under the right name with the wrong definition. The scan is one
 * narrow SELECT plus in-memory grouping — a no-op boot cost when the
 * invariant holds.
 *
 * Deliberately NOT wrapped in an explicit transaction: every rename is an
 * individually-consistent step (row + descendants + links together), the
 * whole pass is idempotent, and the new-index-exists check re-runs it on the
 * next boot if the process dies partway through.
 *
 * Folder and link paths are grouped by the store's own rule, `foldStorePath`:
 * ASCII `A`–`Z` only, exactly what `COLLATE NOCASE` folds. `Café.md` and
 * `CAFÉ.md` (or `Ärger` and `ärger`) are two rows to the index, to
 * `pathEquals` and to the writers, so they are two rows here too; grouping
 * them with `toLowerCase()` renamed one of a legal pair at every start
 * (#224). Store names are a different namespace with a different rule
 * (`foldStoreName`, which folds all of Unicode) and keep it.
 *
 * Nothing here writes through a handle that must not be written
 * ({@link isReadOnlyHandle}): these run on a repository's first table access,
 * which the job child reaches too, and the parent is the only writer. The
 * parent runs the same repair on its own first access.
 */

import * as posixPath from 'path/posix';
import { logger } from '@/lib/logger';
import { tableExists } from '@/lib/database/backends/sqlite/introspection';
import { nextUniqueMountPointName } from '@/lib/mount-index/unique-mount-point-name';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { foldStoreName } from '@/lib/mount-index/store-names';
import { isJobChild } from '@/lib/process/runtime';

/** Minimal structural view of the raw better-sqlite3 handle the repos hold. */
interface RawDb {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): unknown;
  };
  exec(sql: string): unknown;
  /** better-sqlite3's flag for a connection opened `{ readonly: true }`. */
  readonly?: boolean;
}

/**
 * True when this handle must not be written through: a connection opened
 * read-only, or any connection in the forked job child. Every connection the
 * child opens is read-only (#404: the main database through `child-client.ts`,
 * the mount index and the LLM logs through `sibling-client.ts`), so
 * `db.readonly` covers it; the child is still named outright so that a handle
 * reaching it by some other road cannot be written either. The parent is the
 * only writer, and it runs the same first-access work on its own connection.
 */
export function isReadOnlyHandle(db: { readonly?: boolean }): boolean {
  return db.readonly === true || isJobChild();
}

/** Say (at debug) that first-access work was left to the parent. */
function skippedOnReadOnlyHandle(db: RawDb, work: string): boolean {
  if (!isReadOnlyHandle(db)) return false;
  logger.debug('Mount-index: skipping first-access writes on a handle that must not be written', {
    work,
    readonlyConnection: db.readonly === true,
    jobChild: isJobChild(),
  });
  return true;
}

/**
 * True only when an index with this name exists AND its stored CREATE
 * statement declares both UNIQUE and NOCASE. A plain existence check would be
 * satisfiable by a hand-made non-unique (or non-NOCASE) index under the same
 * name, silently disabling the constraint.
 */
function nocaseUniqueIndexIsValid(db: RawDb, name: string): boolean {
  const row = db.prepare(
    `SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`
  ).get(name) as { sql?: string | null } | undefined;
  if (!row?.sql) return false;
  const sql = row.sql.toUpperCase();
  return sql.includes('UNIQUE') && sql.includes('NOCASE');
}

// Collision losers are renamed with `nextUniqueMountPointName` — the same
// ` (2)`, ` (3)`, … policy used when provisioning a store. A loser's own name
// is always in the taken-set (it collided with the keeper), so a suffix is
// always minted; each call site adds the chosen name back to the set so
// successive losers in the same sibling group stay mutually unique.

/**
 * Same policy for file names: the suffix goes before the extension.
 * `takenFoldedRel` holds the mount's paths under `foldStorePath`, the rule the
 * unique index applies to the name chosen here.
 */
function nextSuffixedFileName(takenFoldedRel: Set<string>, dir: string, fileName: string): string {
  const parsed = posixPath.parse(fileName);
  let n = 2;
  let candidate: string;
  let candidateRel: string;
  do {
    candidate = `${parsed.name} (${n})${parsed.ext}`;
    candidateRel = dir ? `${dir}/${candidate}` : candidate;
    n++;
  } while (takenFoldedRel.has(foldStorePath(candidateRel)));
  takenFoldedRel.add(foldStorePath(candidateRel));
  return candidate;
}

// ============================================================================
// Folders: UNIQUE (mountPointId, COALESCE(parentId,''), name COLLATE NOCASE)
// ============================================================================

export const FOLDER_NOCASE_INDEX = 'idx_doc_mount_folders_mp_parent_name_nocase';
const FOLDER_LEGACY_INDEX = 'idx_doc_mount_folders_mp_parent_name';

interface FolderRow {
  id: string;
  mountPointId: string;
  parentId: string | null;
  name: string;
  path: string;
  createdAt: string;
}

/**
 * Rename a folder row and repair everything that denormalises its path:
 * descendant folder rows (walked via parentId, NOT by path prefix, so exact
 * duplicate paths from very old databases can't cross-contaminate) and every
 * link row inside the subtree (matched by folderId, relativePath rebuilt from
 * the folder's repaired path).
 */
function renameFolderRow(db: RawDb, folder: FolderRow, newName: string): void {
  // Read the path as it stands now, not from the caller's snapshot: an
  // ancestor renamed earlier in the same repair has already rewritten it.
  const current = db.prepare(`SELECT path FROM doc_mount_folders WHERE id = ?`)
    .get(folder.id) as { path: string } | undefined;
  const currentPath = current?.path ?? folder.path;
  if (currentPath !== folder.path) {
    logger.debug('Mount-index case repair: folder path moved since the snapshot; renaming from its current path', {
      folderId: folder.id,
      snapshotPath: folder.path,
      currentPath,
    });
  }
  const dir = posixPath.dirname(currentPath);
  const newPath = dir === '.' ? newName : `${dir}/${newName}`;
  db.prepare(`UPDATE doc_mount_folders SET name = ?, path = ? WHERE id = ?`)
    .run(newName, newPath, folder.id);

  // Breadth-first walk of the subtree, repairing each child's path from its
  // parent's (already repaired) path.
  const childStmt = db.prepare(
    `SELECT id, name FROM doc_mount_folders WHERE mountPointId = ? AND parentId = ?`
  );
  const setPathStmt = db.prepare(`UPDATE doc_mount_folders SET path = ? WHERE id = ?`);
  const repaired: Array<{ id: string; path: string }> = [{ id: folder.id, path: newPath }];
  for (let i = 0; i < repaired.length; i++) {
    const parent = repaired[i];
    const children = childStmt.all(folder.mountPointId, parent.id) as Array<{ id: string; name: string }>;
    for (const child of children) {
      const childPath = `${parent.path}/${child.name}`;
      setPathStmt.run(childPath, child.id);
      repaired.push({ id: child.id, path: childPath });
    }
  }

  if (!tableExists(db, 'doc_mount_file_links')) return;
  const linkStmt = db.prepare(
    `SELECT id, fileName FROM doc_mount_file_links WHERE mountPointId = ? AND folderId = ?`
  );
  const setLinkStmt = db.prepare(`UPDATE doc_mount_file_links SET relativePath = ? WHERE id = ?`);
  for (const node of repaired) {
    const links = linkStmt.all(folder.mountPointId, node.id) as Array<{ id: string; fileName: string }>;
    for (const link of links) {
      setLinkStmt.run(`${node.path}/${link.fileName}`, link.id);
    }
  }
}

function repairFolderCaseCollisions(db: RawDb): number {
  const rows = db.prepare(
    `SELECT id, mountPointId, parentId, name, path, createdAt FROM doc_mount_folders`
  ).all() as FolderRow[];

  const groups = new Map<string, FolderRow[]>();
  for (const row of rows) {
    // Siblings collide when their names are one name to the index (ASCII fold).
    const key = `${row.mountPointId}\0${row.parentId ?? ''}\0${foldStorePath(row.name)}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  let renamed = 0;
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const [keeper, ...losers] = group;
    const siblingLower = new Set(
      rows
        .filter(r => r.mountPointId === keeper.mountPointId && (r.parentId ?? '') === (keeper.parentId ?? ''))
        .map(r => r.name.toLowerCase())
    );
    for (const loser of losers) {
      const newName = nextUniqueMountPointName(siblingLower, loser.name);
      siblingLower.add(newName.toLowerCase());
      renameFolderRow(db, loser, newName);
      renamed++;
      logger.warn('Mount-index case repair: renamed folder that collided with a sibling except for casing', {
        mountPointId: loser.mountPointId,
        keptFolder: keeper.name,
        oldName: loser.name,
        newName,
        oldPath: loser.path,
      });
    }
  }
  return renamed;
}

/**
 * Ensure the case-insensitive sibling-uniqueness index on doc_mount_folders,
 * repairing case-collisions first. Called from the folders repository's
 * table-init block, so this double-check runs at every startup: the repair
 * scan is unconditional (manual edits can slip past or remove the index — see
 * the module docs), and the index is recreated unless a genuine unique NOCASE
 * definition is already in place.
 */
export function ensureFolderNocaseUniqueIndex(db: RawDb): void {
  if (skippedOnReadOnlyHandle(db, 'folder case repair and index')) return;
  repairFolderCaseCollisions(db);
  if (nocaseUniqueIndexIsValid(db, FOLDER_NOCASE_INDEX)) return;
  db.exec(`DROP INDEX IF EXISTS "${FOLDER_LEGACY_INDEX}"`);
  db.exec(`DROP INDEX IF EXISTS "${FOLDER_NOCASE_INDEX}"`);
  // COALESCE because SQLite treats each NULL as distinct in UNIQUE indexes.
  db.exec(
    `CREATE UNIQUE INDEX "${FOLDER_NOCASE_INDEX}" ` +
    `ON "doc_mount_folders" ("mountPointId", COALESCE("parentId", ''), "name" COLLATE NOCASE)`
  );
}

// ============================================================================
// Folders: UNIQUE (mountPointId, path)
// ============================================================================

export const FOLDER_PATH_INDEX = 'idx_doc_mount_folders_mp_path';

const FOLDER_PATH_INDEX_COLUMNS = `"doc_mount_folders" ("mountPointId", "path")`;

function indexSql(db: RawDb, name: string): string | null {
  const row = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?`)
    .get(name) as { sql: string | null } | undefined;
  return row?.sql ?? null;
}

/**
 * Ensure the unique index on a folder's path within its store (#750).
 *
 * A store has one folder row per path: every writer resolves a path to the
 * row that already holds it (`ensureFolderPath`). The index is the backstop
 * and the fast path lookup. The provisioning migrations have always created
 * it UNIQUE, and they run before this repository on every start, so nearly
 * every instance already has that definition; this used to say `CREATE INDEX
 * IF NOT EXISTS` under the same name, which is a no-op beside it and
 * described an index no instance had.
 *
 * A database old enough to have the plain index instead is given the unique
 * one, unless it holds two folder rows with the same path (very old databases
 * did). Then the plain index stays, with a warning: a lookup still works, and
 * failing the table's init over it would take the whole store down.
 */
export function ensureFolderPathUniqueIndex(db: RawDb): void {
  if (skippedOnReadOnlyHandle(db, 'folder path index')) return;
  const existing = indexSql(db, FOLDER_PATH_INDEX);
  if (existing && /^\s*CREATE\s+UNIQUE\s+INDEX/i.test(existing)) return;

  const duplicate = db
    .prepare(
      `SELECT "mountPointId" AS mountPointId, "path" AS path FROM "doc_mount_folders"
        GROUP BY "mountPointId", "path" HAVING COUNT(*) > 1 LIMIT 1`
    )
    .get() as { mountPointId: string; path: string } | undefined;
  if (duplicate) {
    logger.warn('Two folder rows in one store share a path; keeping the folder path index non-unique', {
      context: 'mount-index-case-repair',
      mountPointId: duplicate.mountPointId,
      path: duplicate.path,
    });
    db.exec(`CREATE INDEX IF NOT EXISTS "${FOLDER_PATH_INDEX}" ON ${FOLDER_PATH_INDEX_COLUMNS}`);
    return;
  }
  if (existing) {
    logger.info('Replacing the non-unique folder path index with the unique one', {
      context: 'mount-index-case-repair',
    });
  }
  db.exec(`DROP INDEX IF EXISTS "${FOLDER_PATH_INDEX}"`);
  db.exec(`CREATE UNIQUE INDEX "${FOLDER_PATH_INDEX}" ON ${FOLDER_PATH_INDEX_COLUMNS}`);
}

// ============================================================================
// File links: UNIQUE (mountPointId, relativePath COLLATE NOCASE)
// ============================================================================

export const LINK_NOCASE_INDEX = 'idx_doc_mount_file_links_mp_path_nocase';
const LINK_LEGACY_INDEX = 'idx_doc_mount_file_links_mp_path';

interface LinkRow {
  id: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  createdAt: string;
}

function repairLinkCaseCollisions(db: RawDb): number {
  const rows = db.prepare(
    `SELECT id, mountPointId, relativePath, fileName, createdAt FROM doc_mount_file_links`
  ).all() as LinkRow[];

  const groups = new Map<string, LinkRow[]>();
  for (const row of rows) {
    // Paths collide when they are one path to the index (ASCII fold).
    const key = `${row.mountPointId}\0${foldStorePath(row.relativePath)}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  let renamed = 0;
  const setStmt = db.prepare(
    `UPDATE doc_mount_file_links SET relativePath = ?, fileName = ? WHERE id = ?`
  );
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const [keeper, ...losers] = group;
    const takenFoldedRel = new Set(
      rows.filter(r => r.mountPointId === keeper.mountPointId).map(r => foldStorePath(r.relativePath))
    );
    for (const loser of losers) {
      const dir = posixPath.dirname(loser.relativePath);
      const normalDir = dir === '.' ? '' : dir;
      const newFileName = nextSuffixedFileName(takenFoldedRel, normalDir, loser.fileName);
      const newRel = normalDir ? `${normalDir}/${newFileName}` : newFileName;
      setStmt.run(newRel, newFileName, loser.id);
      renamed++;
      logger.warn('Mount-index case repair: renamed file that collided with a sibling except for casing', {
        mountPointId: loser.mountPointId,
        keptPath: keeper.relativePath,
        oldPath: loser.relativePath,
        newPath: newRel,
      });
    }
  }
  return renamed;
}

/**
 * Ensure the case-insensitive one-file-per-location index on
 * doc_mount_file_links, repairing case-collisions first. Called from the
 * file-links repository's table-init block, so this double-check runs at
 * every startup: the repair scan is unconditional, and the index is recreated
 * unless a genuine unique NOCASE definition is already in place (see the
 * module docs for why existence alone is not trusted).
 */
export function ensureLinkNocaseUniqueIndex(db: RawDb): void {
  if (skippedOnReadOnlyHandle(db, 'link case repair and index')) return;
  repairLinkCaseCollisions(db);
  if (nocaseUniqueIndexIsValid(db, LINK_NOCASE_INDEX)) return;
  db.exec(`DROP INDEX IF EXISTS "${LINK_LEGACY_INDEX}"`);
  db.exec(`DROP INDEX IF EXISTS "${LINK_NOCASE_INDEX}"`);
  db.exec(
    `CREATE UNIQUE INDEX "${LINK_NOCASE_INDEX}" ` +
    `ON "doc_mount_file_links" ("mountPointId", "relativePath" COLLATE NOCASE)`
  );
}

const LINK_GROUP_INDEX = 'idx_doc_mount_file_links_linkGroupId';

/**
 * Ensure `doc_mount_file_links.linkGroupId` (deliberate hard-link groups)
 * exists, along with its partial index.
 *
 * This duplicates `add-doc-mount-link-groups-v1` on purpose. `generateDDL`
 * only ever emits CREATE TABLE, so on an existing database the column arrives
 * solely from that migration — and migrations run once at startup, while code
 * can reach this table long before or entirely without them: a dev-server hot
 * reload onto an un-migrated database, a migration that failed, an instance
 * restored from a backup taken mid-upgrade.
 *
 * Getting that wrong is not a loud failure, which is why it is guarded here.
 * Every link query names the column, and the repositories wrap their reads in
 * `safeQuery`, which turns the resulting "no such column" into a null result —
 * so a missing column presents as *every document silently not existing*,
 * while writes to those paths look like first-time creates. Both repositories
 * that touch the column (links, and documents through its joined view) call
 * this before reading.
 *
 * Idempotent; one PRAGMA on the happy path.
 */
export function ensureLinkGroupColumn(db: RawDb): void {
  // On a fresh database the links table may not exist yet — whichever
  // repository initializes first calls this, and only the links repository
  // creates the table (with the column already in it, from the Zod schema).
  if (!tableExists(db, 'doc_mount_file_links')) return;
  if (skippedOnReadOnlyHandle(db, 'link group column and index')) return;

  const columns = db.prepare('PRAGMA table_info("doc_mount_file_links")').all() as Array<{ name: string }>;
  if (!columns.some(c => c.name === 'linkGroupId')) {
    db.exec('ALTER TABLE "doc_mount_file_links" ADD COLUMN "linkGroupId" TEXT DEFAULT NULL');
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS "${LINK_GROUP_INDEX}" ` +
    `ON "doc_mount_file_links" ("linkGroupId") WHERE "linkGroupId" IS NOT NULL`
  );
}

// ============================================================================
// Store (mount-point) names: UNIQUE (name COLLATE NOCASE)
// ============================================================================

export const MOUNT_POINT_NAME_NOCASE_INDEX = 'idx_doc_mount_points_name_nocase';

/**
 * Repair surviving name collisions, then make sure the unique name index is in
 * place. Every write chokepoint already refuses a taken name
 * (`DocMountPointsRepository.create` / `update`), and a restore picks free
 * names before inserting; the index is the backstop for anything that slips
 * past them. NOCASE folds ASCII only — the JS checks fold the rest.
 */
export function ensureMountPointNameUniqueIndex(db: RawDb): void {
  if (skippedOnReadOnlyHandle(db, 'store name repair and index')) return;
  repairMountPointNameCollisions(db);
  if (nocaseUniqueIndexIsValid(db, MOUNT_POINT_NAME_NOCASE_INDEX)) return;
  db.exec(`DROP INDEX IF EXISTS "${MOUNT_POINT_NAME_NOCASE_INDEX}"`);
  db.exec(
    `CREATE UNIQUE INDEX "${MOUNT_POINT_NAME_NOCASE_INDEX}" ` +
    `ON "doc_mount_points" ("name" COLLATE NOCASE)`
  );
  logger.info('Mount-index: created the unique document-store name index');
}

interface MountPointNameRow {
  id: string;
  name: string;
  createdAt: string;
}

/**
 * Rename stores whose names collide with a peer's except for casing (or
 * exactly — legacy rows predate any uniqueness at all). Keep-oldest wins;
 * losers get the standard ` (N)` suffix. Cheap no-op scan when the invariant
 * already holds; runs on every table init ahead of the unique index, which
 * cannot be created over a collision. The character-aware naming (live vault
 * names, retired vaults) is `reconcileStoreNames`, which needs the main
 * database and so runs later in boot.
 */
export function repairMountPointNameCollisions(db: RawDb): number {
  if (!tableExists(db, 'doc_mount_points')) return 0;
  const rows = db.prepare(
    `SELECT id, name, createdAt FROM doc_mount_points`
  ).all() as MountPointNameRow[];

  const groups = new Map<string, MountPointNameRow[]>();
  for (const row of rows) {
    const key = foldStoreName(row.name);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  let renamed = 0;
  const takenLower = new Set(rows.map(r => foldStoreName(r.name)));
  const setStmt = db.prepare(`UPDATE doc_mount_points SET name = ? WHERE id = ?`);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const [keeper, ...losers] = group;
    for (const loser of losers) {
      const newName = nextUniqueMountPointName(takenLower, loser.name.trim());
      takenLower.add(foldStoreName(newName));
      setStmt.run(newName, loser.id);
      renamed++;
      logger.warn('Mount-index case repair: renamed document store whose name collided with a peer except for casing', {
        mountPointId: loser.id,
        keptMountPointId: keeper.id,
        oldName: loser.name,
        newName,
      });
    }
  }
  return renamed;
}
