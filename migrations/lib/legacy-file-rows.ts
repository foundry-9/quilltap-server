/**
 * Read (and, for two migrations, change) the retired `files` table.
 *
 * Refactor 4.17 Phase 11 drops the table (`drop-files-table-v1`). Until it is
 * gone on an instance, the table is read only here, by:
 *
 * - the migrations that read it before the drop
 *   (`retarget-file-references-to-links-v1`, `copy-file-metadata-beside-links-v1`,
 *   `move-file-row-facts-onto-links-v1`, `drop-files-table-v1`);
 * - the start-up filing of loose pre-4.17 files (`settleLegacyFileReferences`,
 *   `lib/startup/settle-legacy-file-references.ts`), which an instance
 *   upgraded straight from before 4.17 needs before the drop can run, and the
 *   rehydrate re-address of a vault archived before 4.17
 *   (`readdressRehydratedVault`).
 *
 * Every reader answers nothing once the table is gone. No code under `lib/`,
 * `app/` or `components/` names the table (a grep-test holds it); this is the
 * one place that spells it for them, as `legacy-wardrobe-rows.ts` is for the
 * retired `wardrobe_items`.
 *
 * @module migrations/lib/legacy-file-rows
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { getRawDatabase } from '../../lib/database/backends/sqlite/client';
import { sqlInList } from '../../lib/database/backends/sqlite/in-list';
import { parseJsonOr } from '../../lib/utils/safe-json';
import { LegacyFileRowSchema, type LegacyFileRow } from '../../lib/files/legacy-file-row';
import { coerceLegacyFileRowValues, idsOnly, type FileRowForLinkMeta } from '../../lib/files/link-meta-backfill';
import type { MountBlobFileRow } from '../../lib/files/legacy-row-aliases';
import { collectReferencedIds } from '../../lib/files/retarget-references';
import { logger } from './logger';

const LOG_CONTEXT = 'migrations.legacy-file-rows';

/** The retired table's name, spelled once. */
export const LEGACY_FILES_TABLE = 'files';

function tableExists(db: DatabaseType, table: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

function columnsOf(db: DatabaseType, table: string): Set<string> {
  return new Set((db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(c => c.name));
}

function parseIdArray(value: unknown): string[] {
  const list: unknown[] = Array.isArray(value)
    ? value
    : parseJsonOr<unknown[]>(typeof value === 'string' ? value : null, [], Array.isArray);
  return list.filter((v): v is string => typeof v === 'string');
}

/** True while the retired `files` table exists in `db`. */
export function legacyFilesTableExists(db: DatabaseType): boolean {
  return tableExists(db, LEGACY_FILES_TABLE);
}

// ============================================================================
// Whole rows
// ============================================================================

/** What a whole-row read found. */
export interface LegacyFileRowsRead {
  rows: LegacyFileRow[];
  /** Rows that parsed only once their legacy values were repaired (included in `rows`). */
  repaired: number;
  /** Rows that do not parse as a retired row even repaired (left out, counted). */
  malformed: number;
}

/**
 * A candidate row with an older writer's values repaired by the link-meta
 * backfill's rule (#740, `coerceLegacyFileRowValues`): a category or source in
 * the wrong case or an older word, a timestamp the schema refuses, a
 * dimension, generation field or moderation verdict of the wrong type, a tag
 * or `linkedTo` entry that is not an id.
 */
function repairedCandidate(candidate: Record<string, unknown>): Record<string, unknown> {
  const { coerced: _coerced, ...values } = coerceLegacyFileRowValues(candidate);
  const out: Record<string, unknown> = { ...candidate, ...values };
  for (const [key, value] of Object.entries(values)) {
    if (value === null) delete out[key];
  }
  out.tags = idsOnly(candidate.tags as unknown[]);
  out.linkedTo = idsOnly(candidate.linkedTo as unknown[]);
  return out;
}

/**
 * Every retired row, oldest first, parsed as a {@link LegacyFileRow}: JSON
 * columns decoded, an integer flag read as a boolean, a column an older
 * database lacks read as absent. A row the strict schema refuses is parsed
 * again with its legacy values repaired (see {@link repairedCandidate}), so
 * the start-up filing files it as `accountFileRows` counts it; a row that
 * still does not parse is left out and counted. No table: nothing.
 */
export function readLegacyFileRows(db: DatabaseType): LegacyFileRowsRead {
  if (!legacyFilesTableExists(db)) return { rows: [], repaired: 0, malformed: 0 };
  const present = columnsOf(db, LEGACY_FILES_TABLE);
  const order = present.has('createdAt') ? 'ORDER BY "createdAt", "id"' : 'ORDER BY "id"';
  const raw = db.prepare(`SELECT * FROM "files" ${order}`).all() as Array<Record<string, unknown>>;
  const rows: LegacyFileRow[] = [];
  let repaired = 0;
  let malformed = 0;
  for (const row of raw) {
    const candidate: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(row)) {
      if (value === null || value === undefined) continue;
      candidate[key] = value;
    }
    candidate.linkedTo = parseIdArray(row.linkedTo);
    candidate.tags = parseIdArray(row.tags);
    if (typeof row.isPlainText === 'number') candidate.isPlainText = row.isPlainText !== 0;
    if (!candidate.updatedAt && candidate.createdAt) candidate.updatedAt = candidate.createdAt;
    const parsed = LegacyFileRowSchema.safeParse(candidate);
    if (parsed.success) {
      rows.push(parsed.data);
      continue;
    }
    const reparsed = LegacyFileRowSchema.safeParse(repairedCandidate(candidate));
    if (reparsed.success) {
      rows.push(reparsed.data);
      repaired++;
      logger.debug('Repaired legacy values on a retired files row so it parses', { context: LOG_CONTEXT, fileId: String(row.id) });
    } else {
      malformed++;
      logger.debug('A retired files row does not parse even repaired', {
        context: LOG_CONTEXT,
        fileId: String(row.id),
        error: reparsed.error.message,
      });
    }
  }
  if (malformed > 0) {
    logger.warn('Some retired files rows do not parse; left out', { context: LOG_CONTEXT, rows: raw.length, malformed });
  }
  logger.debug('Read retired files rows', { context: LOG_CONTEXT, rows: rows.length, repaired, malformed });
  return { rows, repaired, malformed };
}

/**
 * {@link readLegacyFileRows} on the server's own main connection: what the
 * start-up filing reads. Nothing once the table is gone or before the
 * database is open.
 */
export function readLiveLegacyFileRows(): LegacyFileRowsRead {
  const db = getRawDatabase() as DatabaseType | null;
  if (!db) return { rows: [], repaired: 0, malformed: 0 };
  return readLegacyFileRows(db);
}

// ============================================================================
// The narrow reads the 4.17 migrations and their planners take
// ============================================================================

const LINK_META_COLUMNS = [
  'category',
  'source',
  'createdAt',
  'updatedAt',
  'width',
  'height',
  'generationPrompt',
  'generationModel',
  'generationRevisedPrompt',
  'generationKey',
  'generationModeration',
  'tags',
  'linkedTo',
  'mountLinkId',
] as const;

/**
 * Read `files` rows for the link-meta backfill, oldest first: every row, or
 * only the rows whose ids are in `ids`. A column an older database lacks
 * reads as null (or empty; a row with no category is skipped by the plan).
 * No `files` table: none.
 */
export function readFileRowsForLinkMeta(db: DatabaseType, ids?: ReadonlySet<string>): FileRowForLinkMeta[] {
  if (!legacyFilesTableExists(db)) return [];
  if (ids && ids.size === 0) return [];
  const present = columnsOf(db, LEGACY_FILES_TABLE);
  const columns = ['id', ...LINK_META_COLUMNS.filter(c => present.has(c))];
  const select = `SELECT ${columns.map(c => `"${c}"`).join(', ')} FROM "files"`;
  const order = present.has('createdAt') ? 'ORDER BY "createdAt", "id"' : 'ORDER BY "id"';
  let raw: Array<Record<string, unknown>>;
  if (ids) {
    const list = sqlInList(Array.from(ids));
    raw = db.prepare(`${select} WHERE "id" IN ${list.sql} ${order}`).all(...list.params) as Array<Record<string, unknown>>;
  } else {
    raw = db.prepare(`${select} ${order}`).all() as Array<Record<string, unknown>>;
  }
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return raw.map(row => ({
    id: String(row.id),
    category: String(row.category ?? ''),
    source: String(row.source ?? ''),
    width: num(row.width),
    height: num(row.height),
    generationPrompt: str(row.generationPrompt),
    generationModel: str(row.generationModel),
    generationRevisedPrompt: str(row.generationRevisedPrompt),
    generationKey: str(row.generationKey),
    generationModeration: str(row.generationModeration),
    tags: parseIdArray(row.tags),
    linkedTo: parseIdArray(row.linkedTo),
    mountLinkId: str(row.mountLinkId),
    createdAt: String(row.createdAt ?? ''),
    updatedAt: String(row.updatedAt ?? row.createdAt ?? ''),
  }));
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
  if (!legacyFilesTableExists(db)) return [];
  const mountLinkId = columnsOf(db, LEGACY_FILES_TABLE).has('mountLinkId') ? '"mountLinkId"' : 'NULL';
  const select = `SELECT id, storageKey, ${mountLinkId} AS mountLinkId, originalFilename, createdAt
                    FROM "files" WHERE storageKey LIKE 'mount-blob:%'`;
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

/** {@link readMountBlobFileRows} on the server's own main connection (the rehydrate re-address). */
export function readLiveMountBlobFileRows(opts: { mountPointId?: string } = {}): MountBlobFileRow[] {
  const db = getRawDatabase() as DatabaseType | null;
  if (!db) return [];
  return readMountBlobFileRows(db, undefined, opts);
}

// ============================================================================
// retarget-file-references-to-links-v1's one write
// ============================================================================

/** Every id a character holds in `archivedAvatarFileId`; empty when the column is gone. */
export function archivedAvatarFileIds(db: DatabaseType): Set<string> {
  if (!columnsOf(db, 'characters').has('archivedAvatarFileId')) return new Set();
  return new Set(
    (db.prepare('SELECT "archivedAvatarFileId" AS id FROM "characters" WHERE "archivedAvatarFileId" IS NOT NULL').all() as Array<{ id: string }>)
      .map(row => row.id),
  );
}

/**
 * The archived-avatar ids some other holder names (a portrait, a chat's
 * avatar, an attachment), directly or through the id's alias. Call it BEFORE
 * the holders are rewritten, and hand the answer to
 * {@link retireArchivedAvatarFiles}.
 *
 * `aliases` is the `files.id` → link id map the retarget wrote before any
 * holder was rewritten. A pass cut off after the `characters` holder
 * committed leaves a portrait holding X's link id while X is still the
 * archived thumbnail; the resumed pass asks here before its own rewrite, but
 * the holder already names alias(X), not X. Counting X as named when alias(X)
 * is named keeps its row. When several rows share one link this can keep a
 * row that could have gone, which is the safe direction.
 */
export function archivedAvatarIdsNamedByHolders(
  db: DatabaseType,
  aliases: ReadonlyMap<string, string> = new Map(),
): Set<string> {
  const ids = archivedAvatarFileIds(db);
  const asked = new Set(ids);
  for (const id of ids) {
    const linkId = aliases.get(id);
    if (linkId) asked.add(linkId);
  }
  const namedIds = collectReferencedIds(db, asked);
  const named = new Set<string>();
  for (const id of ids) {
    const linkId = aliases.get(id);
    if (namedIds.has(id) || (linkId !== undefined && namedIds.has(linkId))) named.add(id);
  }
  logger.debug('Found the archived-avatar ids a holder names, aliases followed', {
    context: LOG_CONTEXT,
    archived: ids.size,
    aliased: asked.size - ids.size,
    named: named.size,
  });
  return named;
}

/** What {@link retireArchivedAvatarFiles} did. */
export interface ArchivedAvatarRetirement {
  /** Characters whose `archivedAvatarFileId` was nulled. */
  cleared: number;
  /** Thumbnail `files` rows deleted (no holder named them). */
  rowsDeleted: number;
  /** Thumbnail rows kept because a holder still names them. */
  rowsKept: number;
}

/**
 * Retire `characters.archivedAvatarFileId` (spec §8 item 9): nothing has
 * written it since the archive revision, and a rehydrate only cleared it.
 * Each id's `files` row (a thumbnail) is deleted, unless another holder still
 * names it, and every value is nulled, in one transaction. The thumbnail's
 * bytes on disk are left; they become a stray. Deleting the row is what keeps
 * the 4.17 boot step from filing old thumbnails into Quilltap Uploads.
 *
 * `namedElsewhere` is the ids a holder named before the caller rewrote the
 * holders (see {@link archivedAvatarIdsNamedByHolders}). A store-held
 * thumbnail that is also a portrait has its `files.id` turned into a link id
 * by that rewrite, so a look at the holders afterwards no longer finds it,
 * and its row, with the category, tags, caption and project the later copy
 * passes carry to the link, was deleted (#756).
 */
export function retireArchivedAvatarFiles(
  db: DatabaseType,
  namedElsewhere: ReadonlySet<string> = new Set(),
): ArchivedAvatarRetirement {
  const result: ArchivedAvatarRetirement = { cleared: 0, rowsDeleted: 0, rowsKept: 0 };
  const ids = archivedAvatarFileIds(db);
  if (ids.size === 0) return result;
  const named = collectReferencedIds(db, ids);
  for (const id of namedElsewhere) named.add(id);
  const deleteRow = legacyFilesTableExists(db) ? db.prepare('DELETE FROM "files" WHERE "id" = ?') : null;
  db.transaction(() => {
    for (const id of ids) {
      if (named.has(id)) result.rowsKept++;
      else if (deleteRow) result.rowsDeleted += deleteRow.run(id).changes;
    }
    result.cleared = db
      .prepare('UPDATE "characters" SET "archivedAvatarFileId" = NULL WHERE "archivedAvatarFileId" IS NOT NULL')
      .run().changes;
  })();
  logger.debug('Retired archived-avatar file ids', { context: LOG_CONTEXT, ...result });
  return result;
}

// ============================================================================
// Clearing the rows a wipe leaves behind
// ============================================================================

/** What {@link clearLegacyFileRows} did. */
export interface LegacyFileRowsCleared {
  /** False when the table is already gone (nothing to clear). */
  tablePresent: boolean;
  /** Rows deleted. */
  deleted: number;
  /** `ARCHIVE` rows kept: they describe character bundles a wipe may spare. */
  archiveRowsKept: number;
}

/**
 * Delete the retired `files` table's rows, except its `ARCHIVE` rows, when
 * the table still exists: part of a replace-mode restore's wipe (and of
 * Delete All Data), on an instance whose `drop-files-table-v1` is still
 * waiting. The wiped instance's rows describe files that are no longer its
 * own, and the drop's last pass (moving each row's facts onto its link,
 * counting what is accounted for) must not act on them against the restored
 * links. An `ARCHIVE` row stays: the wipe spares archive bundles by default,
 * and the drop writes a bundle's sidecar from its row; a row whose bundle the
 * wipe removed is counted as accounted for (no bundle bytes). A no-op once
 * the table is gone.
 */
export function clearLegacyFileRows(db: DatabaseType): LegacyFileRowsCleared {
  if (!legacyFilesTableExists(db)) {
    logger.debug('No retired files table to clear', { context: LOG_CONTEXT });
    return { tablePresent: false, deleted: 0, archiveRowsKept: 0 };
  }
  const hasCategory = columnsOf(db, LEGACY_FILES_TABLE).has('category');
  const deleted = hasCategory
    ? db.prepare(`DELETE FROM "${LEGACY_FILES_TABLE}" WHERE "category" IS NOT 'ARCHIVE'`).run().changes
    : db.prepare(`DELETE FROM "${LEGACY_FILES_TABLE}"`).run().changes;
  const archiveRowsKept = hasCategory
    ? (db.prepare(`SELECT COUNT(*) AS n FROM "${LEGACY_FILES_TABLE}"`).get() as { n: number }).n
    : 0;
  logger.debug('Cleared the retired files table\'s rows', { context: LOG_CONTEXT, deleted, archiveRowsKept });
  return { tablePresent: true, deleted, archiveRowsKept };
}

// ============================================================================
// Which rows' facts have moved onto their links
// ============================================================================

/** The column `move-file-row-facts-onto-links-v1` adds to mark a row whose facts moved. */
export const FACTS_MOVED_COLUMN = 'factsMovedAt';

/** Add the facts-moved marker column when the table lacks it. A no-op without the table. */
export function ensureFactsMovedColumn(db: DatabaseType): void {
  if (!legacyFilesTableExists(db)) return;
  if (columnsOf(db, LEGACY_FILES_TABLE).has(FACTS_MOVED_COLUMN)) return;
  db.exec(`ALTER TABLE "${LEGACY_FILES_TABLE}" ADD COLUMN "${FACTS_MOVED_COLUMN}" TEXT`);
  logger.debug('Added the facts-moved marker to the retired files table', { context: LOG_CONTEXT });
}

/**
 * Mark rows whose caption, project and re-filed folder have been moved onto
 * their links, so no later pass moves them again (a user who then clears the
 * caption or removes the project keeps that). A no-op without the table.
 */
export function markLegacyFileRowsFactsMoved(db: DatabaseType, ids: readonly string[], at: string = new Date().toISOString()): number {
  if (ids.length === 0 || !legacyFilesTableExists(db)) return 0;
  ensureFactsMovedColumn(db);
  let marked = 0;
  for (let i = 0; i < ids.length; i += 500) {
    const list = sqlInList(Array.from(ids.slice(i, i + 500)));
    marked += db
      .prepare(`UPDATE "${LEGACY_FILES_TABLE}" SET "${FACTS_MOVED_COLUMN}" = ? WHERE "id" IN ${list.sql} AND "${FACTS_MOVED_COLUMN}" IS NULL`)
      .run(at, ...list.params).changes;
  }
  logger.debug('Marked retired files rows whose facts moved', { context: LOG_CONTEXT, asked: ids.length, marked });
  return marked;
}

/** {@link markLegacyFileRowsFactsMoved} on the server's own main connection (the start-up filing). */
export function markLiveLegacyFileRowsFactsMoved(ids: readonly string[]): number {
  const db = getRawDatabase() as DatabaseType | null;
  if (!db) return 0;
  return markLegacyFileRowsFactsMoved(db, ids);
}

/**
 * Every retired row read leniently, oldest first: each column as SQLite holds
 * it, JSON columns (`tags`, `linkedTo`) decoded. Nothing is refused, so a row
 * the strict schema would drop still has its caption and project moved and
 * is still counted (refactor 4.17 Phase 11 review, F4). No table: none.
 */
export function readRawLegacyFileRows(db: DatabaseType): Array<Record<string, unknown> & { id: string }> {
  if (!legacyFilesTableExists(db)) return [];
  const present = columnsOf(db, LEGACY_FILES_TABLE);
  const order = present.has('createdAt') ? 'ORDER BY "createdAt", "id"' : 'ORDER BY "id"';
  const raw = db.prepare(`SELECT * FROM "${LEGACY_FILES_TABLE}" ${order}`).all() as Array<Record<string, unknown>>;
  return raw
    .filter(row => typeof row.id === 'string' && row.id.length > 0)
    .map(row => ({
      ...row,
      id: row.id as string,
      ...(present.has('tags') ? { tags: parseIdArray(row.tags) } : {}),
      ...(present.has('linkedTo') ? { linkedTo: parseIdArray(row.linkedTo) } : {}),
    }));
}
