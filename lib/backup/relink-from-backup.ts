/**
 * Relink stored-file references from an older backup.
 *
 * A stored reference (a chat's story background, a character's avatar, a
 * message attachment, …) holds a document-store link id. Some instances hold
 * references to `files` rows that were deleted before refactor 4.17 Phase 4
 * re-addressed everything to links, while their bytes were already in a
 * store: an old file watcher removed rows whose disk file had moved into a
 * project's store, without asking whether anything still named them. Those
 * references name nothing, so the picture does not load, though the same
 * bytes sit in a store under a link.
 *
 * An older main-database backup still has the deleted rows, and each row's
 * `sha256`. This repair reads them, and for every id that
 *
 *   - is no link or alias in the live instance (the live instance has no
 *     `files` table since refactor 4.17 Phase 11; only the backup's is read),
 *   - is named by a main-database reference holder (the retarget holders), and
 *   - has a row in the backup with a content hash
 *
 * it finds the links whose blob holds that content and picks one: the oldest
 * link outside `photos/`, or the oldest `photos/` link when the content lives
 * nowhere else. Each pick is recorded as an alias (`matchedBy: 'backup'`),
 * and the references are rewritten through those aliases by the same doors
 * the migration and the boot step use: `rewriteMainDbReferences` for the main
 * database, `rewriteStoreHeldReferences` for project backgrounds and item
 * pictures. An id whose content no link holds is reported and left alone.
 *
 * A dry run reads and plans only. A second run finds nothing: every
 * repaired reference now holds a link id. Runs in the main process (it is
 * the only database writer).
 *
 * @module backup/relink-from-backup
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import { stepsInUnitsOn } from '@/lib/database/unit-of-work';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { openMainDatabaseBackupReadonly } from '@/lib/database/backends/sqlite/physical-backup';
import { sqlInList } from '@/lib/database/backends/sqlite/in-list';
import { readAliases, readLinkIndex, type LegacyAliasLinkRow, type LinkIndex } from '@/lib/files/legacy-row-aliases';
import {
  buildReferenceRetargeter,
  collectReferencedIds,
  rewriteMainDbReferences,
  type HolderRewriteResult,
} from '@/lib/files/retarget-references';
import { DomainError } from '@/lib/domain-error';
import { isPhotosRelativePath } from '@/lib/photos/photos-paths';
import { publishRealtime } from '@/lib/realtime/bus';
import { rewriteStoreHeldReferences, type StoreHeldRewriteResult } from '@/lib/startup/settle-legacy-file-references';
import type {
  RelinkFromBackupMatch,
  RelinkFromBackupResult,
} from '@/lib/api/contract/responses/files';

const logger = createServiceLogger('Backup:RelinkFromBackup');

/** Most matches listed in the answer; the counts cover every one. */
const MATCH_LIST_LIMIT = 500;

/** Why a relink could not run at all. */
export class RelinkFromBackupError extends DomainError {
  constructor(
    message: string,
    readonly status: 503,
  ) {
    super(message, { status, code: 'RELINK_UNAVAILABLE' });
    this.name = 'RelinkFromBackupError';
  }
}

export interface RelinkFromBackupOptions {
  /** A main-database backup's file name in the backups folder. */
  backup: string;
  /** Plan and report; write nothing. */
  dryRun: boolean;
}

interface BackupFileRow {
  id: string;
  sha256: string;
}

/** Every `files` row in the backup that recorded a content hash. */
function readBackupFileRows(backupDb: DatabaseType): BackupFileRow[] {
  const hasTable = backupDb
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'files'`)
    .get();
  if (!hasTable) return [];
  // Reads the backup's own `files` table, never the live instance's.
  return backupDb
    .prepare(`SELECT id, sha256 FROM files WHERE sha256 IS NOT NULL AND sha256 != ''`)
    .all() as BackupFileRow[];
}

/** Content ids (`doc_mount_blobs.fileId`, the links' `fileId`) for each hash asked about. */
function readContentIdsBySha(mountDb: DatabaseType, shas: readonly string[]): Map<string, string[]> {
  const bySha = new Map<string, string[]>();
  if (shas.length === 0) return bySha;
  const inList = sqlInList(shas);
  const rows = mountDb
    .prepare(`SELECT DISTINCT sha256, fileId FROM doc_mount_blobs WHERE sha256 IN ${inList.sql}`)
    .all(...inList.params) as Array<{ sha256: string; fileId: string }>;
  for (const row of rows) {
    const group = bySha.get(row.sha256);
    if (group) group.push(row.fileId);
    else bySha.set(row.sha256, [row.fileId]);
  }
  return bySha;
}

/** The link to point at: the oldest outside `photos/`, else the oldest `photos/` link. */
function pickLink(links: readonly LegacyAliasLinkRow[]): LegacyAliasLinkRow | null {
  if (links.length === 0) return null;
  const byAge = [...links].sort((a, b) =>
    String(a.createdAt).localeCompare(String(b.createdAt)) || a.id.localeCompare(b.id),
  );
  return byAge.find(link => !isPhotosRelativePath(link.relativePath)) ?? byAge[0];
}

/** The links holding any of these contents. */
function linksForContents(index: LinkIndex, contentIds: readonly string[]): LegacyAliasLinkRow[] {
  return contentIds.flatMap(contentId => index.byContent.get(contentId) ?? []);
}

/**
 * Plan, and unless `dryRun`, apply the relink. Throws
 * {@link RelinkFromBackupError} when it cannot run; a store-held rewrite
 * failure is counted in the answer, not thrown.
 */
export async function relinkFromBackup(
  options: RelinkFromBackupOptions,
  repos: RepositoryContainer = getRepositories(),
): Promise<RelinkFromBackupResult> {
  const { backup, dryRun } = options;
  logger.debug('Relink from backup requested', { backup, dryRun });

  if (isMountIndexDegraded()) {
    throw new RelinkFromBackupError('The document-store index is degraded; nothing can be relinked until it opens', 503);
  }
  const mountDb = getRawMountIndexDatabase();
  if (!mountDb) {
    throw new RelinkFromBackupError('The document-store index is not open', 503);
  }
  const db = requireMainDb('Relinking stored-file references from a backup');

  let backupRows: BackupFileRow[];
  const backupDb = openMainDatabaseBackupReadonly(backup);
  try {
    backupRows = readBackupFileRows(backupDb);
  } finally {
    backupDb.close();
  }

  const index = readLinkIndex(mountDb);
  const aliases = readAliases(mountDb);
  const gone = new Map<string, string>();
  for (const row of backupRows) {
    if (index.linkIds.has(row.id) || aliases.has(row.id)) continue;
    gone.set(row.id, row.sha256);
  }
  logger.debug('Backup rows no live link or alias names', { backup, backupRows: backupRows.length, gone: gone.size });
  const referenced = collectReferencedIds(db, new Set(gone.keys()));

  const contentIdsBySha = readContentIdsBySha(mountDb, [...new Set([...referenced].map(id => gone.get(id)!))]);
  const matches: RelinkFromBackupMatch[] = [];
  const unmatched: string[] = [];
  for (const id of [...referenced].sort()) {
    const sha256 = gone.get(id)!;
    const link = pickLink(linksForContents(index, contentIdsBySha.get(sha256) ?? []));
    if (link) matches.push({ fileId: id, linkId: link.id, relativePath: link.relativePath });
    else unmatched.push(id);
  }

  const result: RelinkFromBackupResult = {
    backup,
    dryRun,
    backupRows: backupRows.length,
    goneRows: gone.size,
    referenced: referenced.size,
    matched: matches.length,
    unmatched: unmatched.length,
    matches: matches.slice(0, MATCH_LIST_LIMIT),
    unmatchedIds: unmatched.slice(0, MATCH_LIST_LIMIT),
    aliasesWritten: 0,
    referencesRewritten: 0,
    holders: [],
    storeHeld: null,
  };
  logger.info('Planned a relink from backup', {
    backup,
    dryRun,
    backupRows: result.backupRows,
    goneRows: result.goneRows,
    referenced: result.referenced,
    matched: result.matched,
    unmatched: result.unmatched,
  });
  if (dryRun || matches.length === 0) return result;
  try {
    await applyRelink(result, matches, index, db, repos);
  } finally {
    // References are rewritten in plain SQL, which no repository announces.
    logger.debug('Announcing that a relink has ended', { backup });
    publishRealtime('all');
  }
  return result;
}

/** Record the aliases and rewrite what names the lost files, counting into `result`. */
async function applyRelink(
  result: RelinkFromBackupResult,
  matches: readonly RelinkFromBackupMatch[],
  index: LinkIndex,
  db: DatabaseType,
  repos: RepositoryContainer,
): Promise<void> {
  const { backup } = result;
  result.aliasesWritten = await repos.docMountLinkAliases.addAliases(
    matches.map(m => ({ legacyFileId: m.fileId, linkId: m.linkId, matchedBy: 'backup' as const })),
  );
  const retargeter = buildReferenceRetargeter({
    isLink: (id) => index.linkIds.has(id),
    aliases: new Map(matches.map(m => [m.fileId, m.linkId])),
  });
  const holders: HolderRewriteResult[] = rewriteMainDbReferences(db, retargeter, stepsInUnitsOn('main', 'Relink from backup'));
  result.holders = holders.map(h => ({ holder: h.holder, scanned: h.scanned, rewritten: h.rewritten }));
  result.referencesRewritten = holders.reduce((sum, h) => sum + h.rewritten, 0);
  try {
    const storeHeld: StoreHeldRewriteResult = await rewriteStoreHeldReferences(retargeter, repos);
    result.storeHeld = { ...storeHeld };
  } catch (error) {
    logger.warn('Store-held references were not re-addressed', { backup, error: getErrorMessage(error) });
  }
  logger.info('Relinked stored-file references from a backup', {
    backup,
    aliasesWritten: result.aliasesWritten,
    referencesRewritten: result.referencesRewritten,
    storeHeld: result.storeHeld,
  });
}
