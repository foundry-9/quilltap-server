/**
 * Which link each legacy `mount-blob:` `files` row's bytes sit in, planned
 * over raw database handles (refactor 4.17 file identity spec §5.4 step 1).
 *
 * Two callers plan the same way, so the rule lives once, here:
 *
 * - the migration `retarget-file-references-to-links-v1`, over every row, to
 *   write the alias table and rewrite the references;
 * - restore's pure fold (`foldLegacyFileRows`,
 *   `lib/backup/restore/legacy-migrations.ts`), over the rows a backup
 *   carries and the links it carries ({@link buildLinkIndex}), to build its
 *   `files.id → link id` map (`storedFiles`) when a backup made before that
 *   migration lands after it;
 * - the rehydrate re-address (`readdressRehydratedVault`), over a vault's rows.
 *
 * The rule, per row:
 *
 * - `recorded`: its `mountLinkId`, when that link still exists and holds the
 *   key's content;
 * - else `inferred`: the key's store's links to that content (`photos/` links
 *   only when the store holds no other), matched to the rows that name that
 *   store and content **one to one** by file name and nearest creation time
 *   (`matchLegacyRowsToLinks`), leaving out links another row has already
 *   recorded or been given. When there are more rows than links, a row left
 *   over shares the link it most likely made: every candidate holds the same
 *   bytes, so its references keep showing the same picture.
 *
 * A row whose blob is gone, or whose content no link in the key's store
 * holds, gets nothing. `files.mountLinkId` is never written from a match: a
 * guess is never recorded as fact (#401).
 *
 * Pure over its inputs apart from the reads; progress goes to an optional
 * callback (the migration's `reportProgress`).
 *
 * @module files/legacy-row-aliases
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { logger } from '@/lib/logger';
import { parseMountBlobStorageKey } from '@/lib/file-storage/mount-blob-key';
import { likelyLinkOf, matchLegacyRowsToLinks } from '@/lib/file-storage/legacy-row-link';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { sqlInList } from '@/lib/database/backends/sqlite/in-list';

const LOG_CONTEXT = 'files.legacy-row-aliases';

/** A link, as the matcher judges it. */
export interface LegacyAliasLinkRow {
  id: string;
  fileId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  originalFileName: string | null;
  createdAt: string;
}

/** A `files` row with a `mount-blob:` key. */
export interface MountBlobFileRow {
  id: string;
  storageKey: string;
  mountLinkId: string | null;
  originalFilename: string;
  createdAt: string;
}

/** Every link in the mount index, by id and by content. */
export interface LinkIndex {
  linkIds: Set<string>;
  byContent: Map<string, LegacyAliasLinkRow[]>;
  /** Content id → its oldest link (for content ids in attachments). */
  oldestByContent: Map<string, string>;
}

/** A row's planned link. */
export interface PlannedAlias {
  legacyFileId: string;
  linkId: string;
  matchedBy: 'recorded' | 'inferred';
}

/** What a plan found. */
export interface AliasPlanResult {
  rowsConsidered: number;
  alreadyAliased: number;
  recorded: number;
  inferred: number;
  /** Inferred rows sharing a link with another row (more rows than links). */
  shared: number;
  /** Rows whose blob is gone: nothing planned. */
  noBytes: number;
  /** Rows whose content no link in the key's store holds: nothing planned. */
  noLink: number;
}

/** Progress callback: rows examined so far, of how many. */
export type AliasPlanProgress = (done: number, total: number) => void;

function tableExists(db: DatabaseType, table: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

function columnExists(db: DatabaseType, table: string, column: string): boolean {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).some(c => c.name === column);
}

/**
 * Index links by id and by content, and each content's oldest link. Pure:
 * the migration and the boot step index the mount index's links
 * ({@link readLinkIndex}); restore's fold indexes the links a backup carries
 * (`foldLegacyFileRows`, `lib/backup/restore/legacy-migrations.ts`).
 */
export function buildLinkIndex(links: readonly LegacyAliasLinkRow[]): LinkIndex {
  const index: LinkIndex = { linkIds: new Set(), byContent: new Map(), oldestByContent: new Map() };
  for (const link of links) {
    index.linkIds.add(link.id);
    const group = index.byContent.get(link.fileId);
    if (group) group.push(link);
    else index.byContent.set(link.fileId, [link]);
  }
  for (const [contentId, group] of index.byContent) {
    const oldest = [...group].sort((a, b) =>
      String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id),
    )[0];
    index.oldestByContent.set(contentId, oldest.id);
  }
  return index;
}

/** Read every link once. An absent mount index (null) has none. */
export function readLinkIndex(mountDb: DatabaseType | null): LinkIndex {
  if (!mountDb || !tableExists(mountDb, 'doc_mount_file_links')) return buildLinkIndex([]);
  const links = mountDb
    .prepare(
      `SELECT id, fileId, mountPointId, relativePath, fileName, originalFileName, createdAt
         FROM doc_mount_file_links`,
    )
    .all() as LegacyAliasLinkRow[];
  const index = buildLinkIndex(links);
  logger.debug('Read the mount index\'s links', { context: LOG_CONTEXT, links: links.length, contents: index.byContent.size });
  return index;
}

/** Every alias already recorded, `legacyFileId → linkId`. */
export function readAliases(mountDb: DatabaseType | null): Map<string, string> {
  if (!mountDb || !tableExists(mountDb, 'doc_mount_link_aliases')) return new Map();
  const rows = mountDb.prepare('SELECT legacyFileId, linkId FROM doc_mount_link_aliases').all() as Array<{
    legacyFileId: string;
    linkId: string;
  }>;
  return new Map(rows.map(row => [row.legacyFileId, row.linkId]));
}

/**
 * The `files` rows with a `mount-blob:` key: every one, or only those whose
 * ids are in `ids`, or only those keyed to one store (`mountPointId`).
 */
export function readMountBlobFileRows(
  db: DatabaseType,
  ids?: ReadonlySet<string>,
  opts: { mountPointId?: string } = {},
): MountBlobFileRow[] {
  if (!tableExists(db, 'files')) return [];
  const mountLinkId = columnExists(db, 'files', 'mountLinkId') ? '"mountLinkId"' : 'NULL';
  const select = `SELECT id, storageKey, ${mountLinkId} AS mountLinkId, originalFilename, createdAt
                    FROM files WHERE storageKey LIKE 'mount-blob:%'`;
  if (opts.mountPointId) {
    // `instr` rather than LIKE: a store id is matched literally.
    const inStore = db
      .prepare(`${select} AND instr(storageKey, ?) = 1`)
      .all(`mount-blob:${opts.mountPointId}:`) as MountBlobFileRow[];
    return ids ? inStore.filter(row => ids.has(row.id)) : inStore;
  }
  if (!ids) return db.prepare(select).all() as MountBlobFileRow[];
  if (ids.size === 0) return [];
  const inList = sqlInList([...ids]);
  return db.prepare(`${select} AND id IN ${inList.sql}`).all(...inList.params) as MountBlobFileRow[];
}

/** The content a blob holds, or null when the blob is gone. */
export function contentOfBlob(mountDb: DatabaseType | null): (blobId: string) => string | null {
  if (!mountDb || !tableExists(mountDb, 'doc_mount_blobs')) return () => null;
  const select = mountDb.prepare('SELECT fileId FROM doc_mount_blobs WHERE id = ?');
  return (blobId) => (select.get(blobId) as { fileId: string } | undefined)?.fileId ?? null;
}

/**
 * The inferred links for rows that name one content in one store: one to one
 * from the links nobody has recorded or been given yet; a row left over (or
 * every row, when all are taken) shares the link it most likely made.
 */
function inferForGroup(
  rows: MountBlobFileRow[],
  inStore: LegacyAliasLinkRow[],
  claimed: ReadonlySet<string>,
): Map<string, { linkId: string; shared: boolean }> {
  const outsidePhotos = inStore.filter(link => !isPhotosRelativePath(link.relativePath));
  const pool = outsidePhotos.length > 0 ? outsidePhotos : inStore;
  const available = pool.filter(link => !claimed.has(link.id));
  const out = new Map<string, { linkId: string; shared: boolean }>();
  for (const [rowId, match] of matchLegacyRowsToLinks(rows, available)) {
    out.set(rowId, { linkId: match.link.id, shared: match.shared });
  }
  for (const row of rows) {
    if (out.has(row.id)) continue;
    const link = likelyLinkOf(row, pool);
    if (link) out.set(row.id, { linkId: link.id, shared: true });
  }
  return out;
}

/**
 * Plan each row's link (see the module note). `existing` is the rows already
 * given a link, keyed by row id: they are skipped, and their links are out of
 * the inferred pool, as are the links in `claimed`.
 */
export function planLegacyRowAliases(
  rows: readonly MountBlobFileRow[],
  existing: ReadonlyMap<string, string>,
  index: LinkIndex,
  contentOf: (blobId: string) => string | null,
  opts: { claimed?: Iterable<string>; onProgress?: AliasPlanProgress } = {},
): { aliases: PlannedAlias[]; result: AliasPlanResult } {
  const result: AliasPlanResult = {
    rowsConsidered: rows.length, alreadyAliased: 0, recorded: 0, inferred: 0, shared: 0, noBytes: 0, noLink: 0,
  };
  const aliases: PlannedAlias[] = [];
  // Links already somebody's: earlier aliases, then this plan's recorded ones.
  const claimed = new Set([...existing.values(), ...(opts.claimed ?? [])]);
  const groups = new Map<string, { rows: MountBlobFileRow[]; mountPointId: string; contentId: string }>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    opts.onProgress?.(i + 1, rows.length);
    if (existing.has(row.id)) {
      result.alreadyAliased++;
      continue;
    }
    const key = parseMountBlobStorageKey(row.storageKey);
    const contentId = key ? contentOf(key.blobId) : null;
    if (!key || !contentId) {
      result.noBytes++;
      continue;
    }
    const links = index.byContent.get(contentId) ?? [];
    if (row.mountLinkId && links.some(link => link.id === row.mountLinkId)) {
      aliases.push({ legacyFileId: row.id, linkId: row.mountLinkId, matchedBy: 'recorded' });
      claimed.add(row.mountLinkId);
      result.recorded++;
      continue;
    }
    const groupKey = `${key.mountPointId}\u0000${contentId}`;
    const group = groups.get(groupKey);
    if (group) group.rows.push(row);
    else groups.set(groupKey, { rows: [row], mountPointId: key.mountPointId, contentId });
  }

  for (const group of groups.values()) {
    const inStore = (index.byContent.get(group.contentId) ?? []).filter(link => link.mountPointId === group.mountPointId);
    const matched = inferForGroup(group.rows, inStore, claimed);
    for (const row of group.rows) {
      const match = matched.get(row.id);
      if (!match) {
        result.noLink++;
        continue;
      }
      aliases.push({ legacyFileId: row.id, linkId: match.linkId, matchedBy: 'inferred' });
      result.inferred++;
      if (match.shared) result.shared++;
    }
    for (const { linkId } of matched.values()) claimed.add(linkId);
  }
  logger.debug('Planned the links of legacy file rows', { context: LOG_CONTEXT, ...result });
  return { aliases, result };
}
