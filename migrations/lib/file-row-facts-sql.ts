/**
 * The two Phase 11 passes over the retired `files` table, in SQL: move what a
 * row still knew onto its link, and count the rows that are not accounted for.
 *
 * Shared by `move-file-row-facts-onto-links-v1` (moves the facts at the first
 * start of this release, so every reader can read the link alone from then
 * on) and `drop-files-table-v1` (counts, moves again for anything filed since,
 * and drops). The plan itself is pure and shared with restore and the
 * start-up filing: `planFileRowFacts` (`lib/files/file-row-facts.ts`).
 *
 * A row's link is its recorded `mountLinkId` while that link exists, else the
 * link its alias names while that link exists (as `copy-file-metadata-beside-links-v1`
 * reads it). What a row is, for the drop (refactor 4.17 spec §6 item 11, §8
 * decision 19, owner 2026-12-13):
 *
 * - **linked** — accounted for: its facts (caption, project subject,
 *   re-filed folder) are moved once, by this module's pass, which marks the
 *   row (`factsMovedAt`) so no later pass moves them again; the drop's own
 *   `run` makes that pass for any row not yet marked before it drops. A user
 *   who later clears the caption or takes the project off keeps that, and
 *   it never holds the drop;
 * - **`mount-blob:` with no live link in an archived character's vault** —
 *   accounted for once the row is carried in that character's archive
 *   sidecar (`legacyFileRows`), so a rehydrate can still match it to the
 *   link the bundle brings back, or when the bundle's bytes are gone. Until
 *   then it is **awaiting the last pass**, not unaccounted: the drop's own
 *   `run` carries it before it drops, making the bundle's sidecar from the
 *   bundle's bytes when it has none (#674);
 * - **`ARCHIVE`** — accounted for once its bundle has a sidecar
 *   (`files/<id>/bundle.json`), or when the bundle's bytes are gone; until
 *   then it too is awaiting the last pass, which writes the sidecar from the
 *   row or, failing that, from the bundle's bytes;
 * - **`BACKUP`** — always: nothing reads one (backups are downloads and
 *   `data/backups/`); a loose backup archive under `files/`, if any, is left
 *   for the Files page's stray-file tool;
 * - **any other `mount-blob:` row with no live link** — always: its bytes
 *   are in no store it names, so it names nothing; but never while the
 *   mount-index database is missing, when no link can be read at all;
 * - **disk-keyed** (a key under `files/`) with no live link — accounted for
 *   when its bytes are gone, or once the start-up filing has finished
 *   (`fileReferenceRetarget: "done"`): then nothing references it and its
 *   bytes are a stray for the stray-file tool. Until then it may still be
 *   filed and aliased (an instance upgraded straight from before 4.17).
 *   One whose bytes a 4.4 sweep archived (`sweep-archives.ts`, #721) is not
 *   accounted for until it has a link or the start-up filing has recorded
 *   its archive pass (`fileReferenceSweepArchive: "done"`), whether or not
 *   the filing itself has finished: the start-up filing runs again for it.
 *   After that marker a row left without a link (one the filing could not
 *   parse even repaired, or one whose recovered file the user deleted) is
 *   accounted for; its archived bytes stay on disk;
 * - **no key** — always.
 *
 * @module migrations/lib/file-row-facts-sql
 */

import fs from 'fs';
import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import { sqlInList } from '../../lib/database/backends/sqlite/in-list';
import {
  ensureDocMountLinkMetaTables,
  DOC_MOUNT_LINK_SUBJECT_INSERT_SQL,
} from '../../lib/database/backends/sqlite/doc-mount-link-meta-ddl';
import {
  ensureDocMountLinkAliasesTable,
  DOC_MOUNT_LINK_ALIASES_INSERT_SQL,
} from '../../lib/database/backends/sqlite/doc-mount-link-aliases-ddl';
import { readAliases } from '../../lib/files/legacy-row-aliases';
import {
  planFileRowFacts,
  type FileRowFactsLink,
  type FileRowFactsResult,
  type FileRowFactsSource,
} from '../../lib/files/file-row-facts';
import { isLegacyMountBlobKey, parseLegacyMountBlobKey } from '../../lib/files/legacy-file-row';
import {
  archiveBundleExistsSync,
  archiveBundlePath,
  archiveSidecarFromBundleBytesSync,
  archiveSidecarFromLegacyRow,
  type ArchiveBundleSidecar,
  isArchiveBundleId,
  readArchiveSidecarSync,
  writeArchiveSidecarSync,
} from '../../lib/characters/archive-bundles';
import {
  FACTS_MOVED_COLUMN,
  ensureFactsMovedColumn,
  markLegacyFileRowsFactsMoved,
  readRawLegacyFileRows,
} from './legacy-file-rows';
import { logger } from './logger';
import { findSweepArchivedKey } from './sweep-archives';

const LOG_CONTEXT = 'migrations.file-row-facts-sql';

/** The instance setting the start-up filing records when it has finished. */
const RETARGET_DONE_KEY = 'fileReferenceRetarget';
/** The instance setting the start-up filing records when it has filed the rows a 4.4 sweep archived (#721). */
const SWEEP_ARCHIVE_DONE_KEY = 'fileReferenceSweepArchive';

function tableExists(db: DatabaseType, table: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(table);
}

/** Whether a one-time marker of the start-up filing holds `"done"`. */
function isFilingMarkerDone(mainDb: DatabaseType, key: string): boolean {
  if (!tableExists(mainDb, 'instance_settings')) return false;
  const row = mainDb.prepare('SELECT value FROM instance_settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  if (!row) return false;
  try {
    return JSON.parse(row.value) === 'done';
  } catch {
    return row.value === 'done';
  }
}

/** Whether the start-up filing of loose pre-4.17 files has finished (`fileReferenceRetarget: "done"`). */
export function isRetargetDone(mainDb: DatabaseType): boolean {
  return isFilingMarkerDone(mainDb, RETARGET_DONE_KEY);
}

/**
 * Whether the start-up filing has filed the rows whose bytes a 4.4 sweep
 * archived, or found none (`fileReferenceSweepArchive: "done"`, #721).
 */
export function isSweepArchiveFilingDone(mainDb: DatabaseType): boolean {
  return isFilingMarkerDone(mainDb, SWEEP_ARCHIVE_DONE_KEY);
}

/** Each link's facts state, for the links the rows map to. */
interface LinkFactsState {
  links: Map<string, FileRowFactsLink>;
  subjects: Set<string>;
}

type RawRow = Record<string, unknown> & { id: string };

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function factsSourceOf(row: RawRow): FileRowFactsSource {
  return {
    id: row.id,
    category: str(row.category),
    description: str(row.description),
    projectId: str(row.projectId),
    folderPath: str(row.folderPath),
    createdAt: str(row.createdAt),
  };
}

function readLinkFactsState(mountDb: DatabaseType | null, linkIds: readonly string[]): Map<string, FileRowFactsLink> {
  const out = new Map<string, FileRowFactsLink>();
  if (!mountDb || linkIds.length === 0 || !tableExists(mountDb, 'doc_mount_file_links')) return out;
  const hasMeta = tableExists(mountDb, 'doc_mount_link_meta');
  const metaHasFolder = hasMeta
    && (mountDb.prepare('PRAGMA table_info("doc_mount_link_meta")').all() as Array<{ name: string }>).some(c => c.name === 'refiledFromFolder');
  const unique = Array.from(new Set(linkIds));
  for (let i = 0; i < unique.length; i += 500) {
    const list = sqlInList(unique.slice(i, i + 500));
    const rows = mountDb
      .prepare(
        `SELECT l.id, l.relativePath, l.description,
                ${hasMeta ? 'm.linkId' : 'NULL'} AS metaLinkId,
                ${metaHasFolder ? 'm.refiledFromFolder' : 'NULL'} AS refiledFromFolder
           FROM doc_mount_file_links l
           ${hasMeta ? 'LEFT JOIN doc_mount_link_meta m ON m.linkId = l.id' : ''}
          WHERE l.id IN ${list.sql}`,
      )
      .all(...list.params) as Array<{ id: string; relativePath: string; description: string | null; metaLinkId: string | null; refiledFromFolder: string | null }>;
    for (const row of rows) {
      out.set(row.id, {
        linkId: row.id,
        relativePath: row.relativePath,
        description: row.description,
        hasMeta: row.metaLinkId !== null,
        refiledFromFolder: row.refiledFromFolder,
      });
    }
  }
  return out;
}

/** Every live link id, as a set (one read). */
function readLiveLinkIds(mountDb: DatabaseType | null): Set<string> {
  if (!mountDb || !tableExists(mountDb, 'doc_mount_file_links')) return new Set();
  return new Set((mountDb.prepare('SELECT id FROM doc_mount_file_links').all() as Array<{ id: string }>).map(r => r.id));
}

/** The live link a row maps to: its recorded link, else its alias's, while that link exists. */
function linkIdOfRow(row: RawRow, live: ReadonlySet<string>, aliases: ReadonlyMap<string, string>): string | null {
  const recorded = str(row.mountLinkId);
  if (recorded && live.has(recorded)) return recorded;
  const aliased = aliases.get(row.id);
  return aliased && live.has(aliased) ? aliased : null;
}

/** Whether a disk-keyed row's bytes are under `files/`. */
function diskBytesExist(filesDir: string, storageKey: string): boolean {
  try {
    const resolved = path.resolve(filesDir, storageKey);
    if (!resolved.startsWith(path.resolve(filesDir) + path.sep)) return false;
    return fs.statSync(resolved).isFile();
  } catch {
    return false;
  }
}

/** Store id → archive bundle id, for every archived character with a vault and a bundle. */
function readArchivedVaults(mainDb: DatabaseType): Map<string, string> {
  const out = new Map<string, string>();
  if (!tableExists(mainDb, 'characters')) return out;
  const columns = new Set((mainDb.prepare('PRAGMA table_info("characters")').all() as Array<{ name: string }>).map(c => c.name));
  if (!['archivedAt', 'archiveFileId', 'characterDocumentMountPointId'].every(c => columns.has(c))) return out;
  const rows = mainDb
    .prepare(`SELECT "characterDocumentMountPointId" AS storeId, "archiveFileId" AS bundleId FROM "characters"
               WHERE "archivedAt" IS NOT NULL AND "archiveFileId" IS NOT NULL AND "characterDocumentMountPointId" IS NOT NULL`)
    .all() as Array<{ storeId: string; bundleId: string }>;
  for (const row of rows) out.set(row.storeId, row.bundleId);
  return out;
}

/**
 * Write the sidecar of a bundle that has none from its own bytes (#674): the
 * last resort when no usable `ARCHIVE` row describes it. Null when the bytes
 * are gone or the write fails (logged).
 */
function writeSidecarFromBundleBytes(bundleId: string, filesDir: string): ArchiveBundleSidecar | null {
  try {
    const sidecar = archiveSidecarFromBundleBytesSync(bundleId, filesDir);
    if (!sidecar) return null;
    writeArchiveSidecarSync(sidecar, filesDir);
    logger.info('Wrote an archive bundle\'s missing sidecar from its own bytes', { context: LOG_CONTEXT, archiveFileId: bundleId, size: sidecar.size });
    return sidecar;
  } catch (error) {
    logger.warn('An archive bundle has no sidecar and none could be made from its bytes', {
      context: LOG_CONTEXT,
      archiveFileId: bundleId,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** The archived vault's bundle a `mount-blob:` row with no live link belongs to, or null. */
function archivedBundleOf(row: RawRow, archivedVaults: ReadonlyMap<string, string>): string | null {
  const key = parseLegacyMountBlobKey(str(row.storageKey));
  return key ? archivedVaults.get(key.mountPointId) ?? null : null;
}

// ============================================================================
// Moving the facts
// ============================================================================

export interface MoveFileRowFactsResult {
  facts: FileRowFactsResult;
  captionsWritten: number;
  subjectsWritten: number;
  foldersWritten: number;
  /** Linked rows marked as moved (`factsMovedAt`) by this pass. */
  rowsMarked: number;
  /** Sidecars written for `ARCHIVE` rows whose bundle had none. */
  sidecarsWritten: number;
  /** Sidecars written from a bundle's own bytes, for a bundle no usable `ARCHIVE` row describes. */
  sidecarsFromBytes: number;
  /** `ARCHIVE` rows whose bundle's bytes are gone (no sidecar written). */
  archivesWithoutBytes: number;
  /** `ARCHIVE` rows that cannot make a sidecar (an odd id, hash or size). */
  archivesMalformed: number;
  /** Rows of archived characters' vaults carried into their bundle's sidecar. */
  archivedVaultRowsCarried: number;
  /** Aliases written for a row whose recorded link is not live (a vault a rehydrate brings back). */
  recordedAliasesWritten: number;
}

export interface MoveFileRowFactsOptions {
  filesDir: string;
  /** Also write an alias for each row whose recorded link is not live (the drop's last pass). */
  aliasRecordedDeadLinks?: boolean;
  onProgress?: (done: number, total: number, unit: string) => void;
}

/**
 * Move the facts of every linked row not yet marked, mark it, write the
 * sidecar of every `ARCHIVE` row's bundle that has none, and carry the rows
 * of archived characters' vaults that no live link holds into their bundle's
 * sidecar. Idempotent.
 */
export function moveFileRowFacts(
  mainDb: DatabaseType,
  mountDb: DatabaseType | null,
  options: MoveFileRowFactsOptions,
): MoveFileRowFactsResult {
  const rows = readRawLegacyFileRows(mainDb);
  const live = readLiveLinkIds(mountDb);
  const aliases = readAliases(mountDb);
  const result: MoveFileRowFactsResult = {
    facts: { rows: rows.length, linked: 0, skippedCategory: 0, captions: 0, projectSubjects: 0, refiledFolders: 0, refiledWithoutMeta: 0 },
    captionsWritten: 0,
    subjectsWritten: 0,
    foldersWritten: 0,
    rowsMarked: 0,
    sidecarsWritten: 0,
    sidecarsFromBytes: 0,
    archivesWithoutBytes: 0,
    archivesMalformed: 0,
    archivedVaultRowsCarried: 0,
    recordedAliasesWritten: 0,
  };
  ensureFactsMovedColumn(mainDb);

  // Archive bundles: a sidecar from the row, beside bytes that are there.
  const archives = rows.filter(row => row.category === 'ARCHIVE');
  archives.forEach((row, i) => {
    options.onProgress?.(i + 1, archives.length, 'archive bundles');
    if (!isArchiveBundleId(row.id)) {
      result.archivesMalformed++;
      return;
    }
    if (readArchiveSidecarSync(row.id, options.filesDir)) return;
    if (!archiveBundleExistsSync(row.id, options.filesDir)) {
      // A bundle written under another key: move it where the sidecar's
      // reader looks, inside `files/`, before giving up on it.
      const legacyKey = str(row.storageKey);
      if (legacyKey && diskBytesExist(options.filesDir, legacyKey)) {
        const target = archiveBundlePath(row.id, options.filesDir);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.renameSync(path.resolve(options.filesDir, legacyKey), target);
        logger.info('Moved an archive bundle to where its sidecar is read', { context: LOG_CONTEXT, archiveFileId: row.id, from: legacyKey });
      } else {
        result.archivesWithoutBytes++;
        return;
      }
    }
    try {
      writeArchiveSidecarSync(
        archiveSidecarFromLegacyRow({
          id: row.id,
          sha256: String(row.sha256 ?? ''),
          size: Number(row.size),
          originalFilename: String(row.originalFilename ?? ''),
          mimeType: str(row.mimeType),
          createdAt: String(row.createdAt ?? ''),
          updatedAt: str(row.updatedAt),
        }),
        options.filesDir,
      );
      result.sidecarsWritten++;
    } catch (error) {
      logger.warn('An archive row cannot make a sidecar; making it from the bundle\'s bytes instead', {
        context: LOG_CONTEXT,
        archiveFileId: row.id,
        error: error instanceof Error ? error.message : String(error),
      });
      if (writeSidecarFromBundleBytes(row.id, options.filesDir)) result.sidecarsFromBytes++;
      else result.archivesMalformed++;
    }
  });

  if (!mountDb) {
    logger.debug('No mount index; no link to move facts onto', { context: LOG_CONTEXT, rows: rows.length });
    return result;
  }
  ensureDocMountLinkMetaTables(mountDb);

  // Facts: linked rows not yet marked.
  const linkIdByRow = new Map<string, string>();
  for (const row of rows) {
    if (row.category === 'ARCHIVE' || row.category === 'BACKUP' || str(row[FACTS_MOVED_COLUMN])) continue;
    const linkId = linkIdOfRow(row, live, aliases);
    if (linkId) linkIdByRow.set(row.id, linkId);
  }
  const unmarked = rows.filter(row => linkIdByRow.has(row.id));
  const state = readLinkFactsState(mountDb, Array.from(linkIdByRow.values()));
  const plan = planFileRowFacts(unmarked.map(factsSourceOf), (row) => {
    const linkId = linkIdByRow.get(row.id);
    return linkId ? state.get(linkId) ?? null : null;
  });
  result.facts = { ...plan.result, rows: rows.length };

  const now = new Date().toISOString();
  // The statements are compiled only when there is something to write.
  // SQLite resolves table names when a statement is prepared, and a mount
  // index created this boot has no `doc_mount_file_links` yet (its
  // repository creates it on first access, after the migrations); with no
  // links table no row has a link, so the plan is empty.
  const factCount = plan.captions.size + plan.projectSubjects.length + plan.refiledFolders.size;
  if (factCount === 0) {
    logger.debug('No facts to move onto links', { context: LOG_CONTEXT, rows: rows.length, unmarked: unmarked.length });
  } else {
    const setCaption = mountDb.prepare(
      `UPDATE doc_mount_file_links SET description = ?, descriptionUpdatedAt = ?
        WHERE id = ? AND (description IS NULL OR trim(description) = '')`,
    );
    const insertSubject = mountDb.prepare(DOC_MOUNT_LINK_SUBJECT_INSERT_SQL);
    const setFolder = mountDb.prepare(
      `UPDATE doc_mount_link_meta SET refiledFromFolder = ?, updatedAt = ? WHERE linkId = ? AND refiledFromFolder IS NULL`,
    );
    const work: Array<() => void> = [
      ...Array.from(plan.captions).map(([linkId, caption]) => () => { result.captionsWritten += setCaption.run(caption, now, linkId).changes; }),
      ...plan.projectSubjects.map(s => () => { result.subjectsWritten += insertSubject.run(s.linkId, s.subjectId, now, s.linkId).changes; }),
      ...Array.from(plan.refiledFolders).map(([linkId, folder]) => () => { result.foldersWritten += setFolder.run(folder, now, linkId).changes; }),
    ];
    const BATCH = 500;
    for (let i = 0; i < work.length; i += BATCH) {
      const batch = work.slice(i, i + BATCH);
      mountDb.transaction(() => batch.forEach(step => step()))();
      options.onProgress?.(Math.min(i + BATCH, work.length), work.length, 'facts moved');
    }
  }
  // Marked after the writes: a pass cut off before this repeats only these.
  result.rowsMarked = markLegacyFileRowsFactsMoved(mainDb, unmarked.map(row => row.id), now);

  // Rows of archived characters' vaults that no live link holds: carried
  // into the bundle's sidecar, so a rehydrate can match them after the drop.
  const archivedVaults = readArchivedVaults(mainDb);
  if (archivedVaults.size > 0) {
    const byBundle = new Map<string, RawRow[]>();
    for (const row of rows) {
      if (row.category === 'ARCHIVE' || row.category === 'BACKUP') continue;
      if (!isLegacyMountBlobKey(str(row.storageKey)) || linkIdOfRow(row, live, aliases)) continue;
      const bundleId = archivedBundleOf(row, archivedVaults);
      if (!bundleId) continue;
      const list = byBundle.get(bundleId);
      if (list) list.push(row);
      else byBundle.set(bundleId, [row]);
    }
    for (const [bundleId, carried] of byBundle) {
      // A bundle with no sidecar (no `ARCHIVE` row, or one that could not
      // make one) gets one from its own bytes, so its rows can be carried
      // and the bundle can be rehydrated at all (#674). Bytes gone: the rows
      // are accounted for already, and there is nothing to carry them into.
      let sidecar = readArchiveSidecarSync(bundleId, options.filesDir);
      if (!sidecar && archiveBundleExistsSync(bundleId, options.filesDir)) {
        sidecar = writeSidecarFromBundleBytes(bundleId, options.filesDir);
        if (sidecar) result.sidecarsFromBytes++;
      }
      if (!sidecar) {
        logger.debug('Archived vault rows not carried: their bundle has no sidecar', { context: LOG_CONTEXT, archiveFileId: bundleId, rows: carried.length });
        continue;
      }
      const held = new Set((sidecar.legacyFileRows ?? []).map(r => String(r.id)));
      const added = carried.filter(row => !held.has(row.id));
      if (added.length === 0) continue;
      writeArchiveSidecarSync({ ...sidecar, legacyFileRows: [...(sidecar.legacyFileRows ?? []), ...added] }, options.filesDir);
      result.archivedVaultRowsCarried += added.length;
    }
  }

  if (options.aliasRecordedDeadLinks) {
    ensureDocMountLinkAliasesTable(mountDb);
    const insertAlias = mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL);
    const dead = rows.filter(row => {
      const recorded = str(row.mountLinkId);
      return recorded && !live.has(recorded) && !aliases.has(row.id) && row.category !== 'ARCHIVE' && row.category !== 'BACKUP';
    });
    mountDb.transaction(() => {
      for (const row of dead) result.recordedAliasesWritten += insertAlias.run(row.id, row.mountLinkId, 'recorded', now).changes;
    })();
  }

  logger.debug('Moved retired file rows\' facts onto their links', { context: LOG_CONTEXT, ...result });
  return result;
}

// ============================================================================
// Accounting
// ============================================================================

export interface FileRowAccounting {
  rows: number;
  /** Rows that hold the drop: `looseNotYetFiled` + `sweepArchivedNotYetFiled` + `noMountIndex`. */
  unaccounted: number;
  /**
   * Rows the drop's own last pass settles before it drops (`moveFileRowFacts`
   * writes the sidecar or carries the row): `archiveWithoutSidecar` +
   * `archivedVaultRowNotCarried`. They do not hold `shouldRun` — only `run`
   * settles them, so holding it on them would wait forever (#674) — but `run`
   * refuses to drop while any is left after its pass.
   */
  awaitingLastPass: number;
  /** Not yet accounted for, by why. */
  reasons: {
    /** An `ARCHIVE` row whose bundle is on disk without a sidecar (awaiting the last pass). */
    archiveWithoutSidecar: number;
    /** A disk-keyed row with bytes, no live link, while the start-up filing has not finished. */
    looseNotYetFiled: number;
    /** A disk-keyed row with no live link whose bytes a 4.4 sweep archived (#721), until the start-up filing records its archive pass. */
    sweepArchivedNotYetFiled: number;
    /** A `mount-blob:` row while the mount-index database is missing: no link can be read. */
    noMountIndex: number;
    /** A row of an archived character's vault no live link holds, not yet carried in its bundle's sidecar (awaiting the last pass). */
    archivedVaultRowNotCarried: number;
  };
}

/** Count the rows not accounted for (the module note says what that means). Read-only. */
export function accountFileRows(
  mainDb: DatabaseType,
  mountDb: DatabaseType | null,
  filesDir: string,
): FileRowAccounting {
  const rows = readRawLegacyFileRows(mainDb);
  const live = readLiveLinkIds(mountDb);
  const aliases = readAliases(mountDb);
  const retargetDone = isRetargetDone(mainDb);
  const sweepArchiveDone = isSweepArchiveFilingDone(mainDb);
  const archivedVaults = readArchivedVaults(mainDb);
  const carriedByBundle = new Map<string, Set<string> | null>();
  const carriedIn = (bundleId: string): Set<string> | null => {
    if (!carriedByBundle.has(bundleId)) {
      const sidecar = readArchiveSidecarSync(bundleId, filesDir);
      carriedByBundle.set(bundleId, sidecar ? new Set((sidecar.legacyFileRows ?? []).map(r => String(r.id))) : null);
    }
    return carriedByBundle.get(bundleId) ?? null;
  };
  const out: FileRowAccounting = {
    rows: rows.length,
    unaccounted: 0,
    awaitingLastPass: 0,
    reasons: { archiveWithoutSidecar: 0, looseNotYetFiled: 0, sweepArchivedNotYetFiled: 0, noMountIndex: 0, archivedVaultRowNotCarried: 0 },
  };

  for (const row of rows) {
    if (row.category === 'BACKUP') continue;
    if (row.category === 'ARCHIVE') {
      if (isArchiveBundleId(row.id) && !readArchiveSidecarSync(row.id, filesDir) && archiveBundleExistsSync(row.id, filesDir)) {
        out.reasons.archiveWithoutSidecar++;
      }
      continue;
    }
    const storageKey = str(row.storageKey);
    if (isLegacyMountBlobKey(storageKey)) {
      if (!mountDb) {
        out.reasons.noMountIndex++;
        continue;
      }
      // Linked: its facts move in the drop's own pass if they have not yet.
      if (linkIdOfRow(row, live, aliases)) continue;
      const bundleId = archivedBundleOf(row, archivedVaults);
      if (bundleId && archiveBundleExistsSync(bundleId, filesDir) && !carriedIn(bundleId)?.has(row.id)) {
        out.reasons.archivedVaultRowNotCarried++;
      }
      continue;
    }
    if (!storageKey) continue;
    if (mountDb && linkIdOfRow(row, live, aliases)) continue;
    if (!retargetDone && diskBytesExist(filesDir, storageKey)) out.reasons.looseNotYetFiled++;
    else if (!sweepArchiveDone && findSweepArchivedKey(filesDir, storageKey)) out.reasons.sweepArchivedNotYetFiled++;
  }
  const r = out.reasons;
  out.unaccounted = r.looseNotYetFiled + r.sweepArchivedNotYetFiled + r.noMountIndex;
  out.awaitingLastPass = r.archiveWithoutSidecar + r.archivedVaultRowNotCarried;
  logger.debug('Accounted for retired file rows', { context: LOG_CONTEXT, ...out, retargetDone, sweepArchiveDone });
  return out;
}
