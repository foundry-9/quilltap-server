/**
 * Document Mount File Links Repository
 *
 * Manages doc_mount_file_links — the join between doc_mount_files (content)
 * and doc_mount_points (location). One row per visible file at a given
 * (mountPointId, relativePath). Multiple link rows may reference the same
 * file row (hard linking).
 *
 * Most consumer queries want a joined view that bundles link-level state
 * with content fields (sha256, fileSizeBytes, fileType, source); the
 * find* methods here return DocMountFileLinkWithContent for that reason.
 *
 * Cleanup: `removeLinkTx` / `removeLinksTx` are the one way a link and
 * everything hanging from it leave the index — chunks, aliases, link meta and
 * subjects, a hard-link group of
 * one, and the content row with its document/blob payload once no link is
 * left. All explicit: no foreign-key cascade is assumed. `deleteWithGC` runs
 * one in a transaction; the store cascade empties a store through
 * `removeMountLinksTx`.
 *
 * Moving: `moveLink` is the one way a link changes store. It takes the
 * link's chunks along (their `mountPointId` is denormalised off the link) in
 * the same transaction.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { randomUUID } from 'crypto';
import * as posixPath from 'path/posix';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import {
  DocMountBrowserEntry,
  DocMountFile,
  DocMountFileLink,
  DocMountFileLinkWithContent,
  EDITABLE_TEXT_FILE_TYPES,
  GenerationModerationEnum,
  type LinkMetaSummary,
  type LinkMetaWrite,
} from '@/lib/schemas/mount-index.types';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { CreateOptions } from './base.repository';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import { requireMountIndexDb } from '../backends/sqlite/mount-index-guard';
import { unitOfWork } from '../unit-of-work';
import { filingOfLink, isFiledAs, type LinkFiling } from './link-filing';
import { writeLinkCaption, type RewriteAlbumRecord, type WrittenCaption } from './link-caption-write';
import { RepositoryReadError } from '../repository-errors';
import { loggedUnreadable } from '../log-unreadable';
import { HeldUploadError } from './held-upload-error';
import { normalizeLinkBlobImage } from '@/lib/mount-index/normalize-blob-image';
import { invalidateAll, invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { ensureLinkNocaseUniqueIndex, ensureLinkGroupColumn } from './mount-index-case-repair';
import { isClosedBeyondPath, policyFor, strictestPolicy, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { isUnderDisguisesFolder } from '@/lib/disguises/folders';
import { LIKE_ESCAPE_CHAR, escapeLikeLiteral, likeContainsPattern } from './like-escape';
import { tableExists } from '../backends/sqlite/introspection';
import { sqlInList } from '../backends/sqlite/in-list';
import { isJsonList, jsonItems } from '../backends/sqlite/json-list';
import { DOC_MOUNT_LINK_META_COPY_SQL } from '../backends/sqlite/doc-mount-link-meta-ddl';
import { refileReplacedLinkTx, writeLinkMetaTx, type RefiledAs } from './doc-mount-link-meta.repository';
import { contentKindTypes, detectNativeText, isExtractableBlobPath, locationFileType, mimeForExtension } from '@/lib/mount-index/path-utils';
import {
  coerceAllow,
  LINK_FILE_COLUMNS,
  LINK_FILE_COLUMNS_WITHOUT_TEXT,
  LINK_FILE_FROM,
  mapLinkFileRow,
  pathEquals,
  resolveLinkSources,
} from './doc-mount-link-projection';
import { pathInside, pathInsideArg } from './store-path-sql';
import {
  gcOrphanedFileRow,
  reapOrphanedStoreChildren,
  type OrphanedStoreChildrenSwept,
} from '@/lib/mount-index/orphan-store-reaper';
import { foldStorePath, isInsideStoreFolder, sameStorePath } from '@/lib/mount-index/store-path-fold';
import { storeWriteRefusal, type StoreOwner, type StoreStanding } from '@/lib/mount-index/capabilities';
import { linkedStoreShutError } from '@/lib/mount-index/file-op-error';
import { writeThroughReason } from '@/lib/mount-index/write-through';
import { docMountFileLinks } from '../tables/mount-index';
import { archivedVaultsAmong } from './archived-vaults';

// Minimal subset of better-sqlite3's Database that the inline folder helper
// uses. Avoids dragging the type into every link* method signature.
type SyncDb = {
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number };
  };
};

/** Identity of a link, enough to re-index it. */
export interface GroupSibling {
  id: string;
  mountPointId: string;
  relativePath: string;
}

/**
 * Where a link sits: its store, its path there, and the folder row that path
 * names. `moveLink` and `addLinkAt` find that row themselves and do not store `folderId`.
 */
export interface LinkLocation {
  mountPointId: string;
  relativePath: string;
  fileName: string;
  folderId: string | null;
}

/**
 * What `moveDatabaseFile` knows of the file it moves, sent along with the move.
 * The move itself uses none of it. In the job child the move is only buffered,
 * and by the time the parent makes it the link may have been deleted, taking
 * its old path and policy with it; the parent needs both to tell the chat that
 * the file was not moved (`refuseLostMove`, job dispatcher, #1120).
 */
export interface MovedFileOrigin {
  mountPointId: string;
  relativePath: string;
  /** Whether characters may read the file, as the mover saw it. */
  characterRead: boolean;
  /**
   * Folder rows made for this move alone, outermost first. In the job child
   * `ensureFolder` takes one off again if the job asks for it later, so the
   * list must reach the buffered write as it is, not as a copy.
   */
  madeFolderIds: string[];
}

/** A file that {@link DocMountFileLinksRepository.moveFolderTree} has moved. */
export interface MovedTreeFile {
  from: string;
  to: string;
  /** Of its content row; null when that is missing. */
  fileType: FileType | null;
}

/**
 * What {@link DocMountFileLinksRepository.moveFolderTree} did, or why it did
 * nothing: there is no such folder, the destination is inside it, `path` has a
 * folder or a file of the same name already (`taken`), or `path` is a file where
 * a folder was to go or the other way round (`no-room`).
 */
export type FolderTreeMove =
  | { moved: MovedTreeFile[]; folders: number; path: string }
  | { refused: 'no-folder' | 'inside-itself' }
  | { refused: 'taken'; path: string }
  | { refused: 'no-room'; path: string; reason: 'folder-there' | 'file-there' | 'below-file' };

/**
 * Who deletes a file with {@link DocMountFileLinksRepository.deleteWithGC}, when
 * the chats that have it open are to be told. In the job child the delete is only
 * buffered, so the parent tells them once it has made it (`closeDeletedDocuments`,
 * job dispatcher, #1151). Without it their documents are closed without a word.
 */
export interface RemovedFileOrigin {
  deletedBy?: { kind: 'by-user' } | { kind: 'by-character'; characterName: string };
}

/**
 * What a caller read of a link before it asks for the link's delete: a move that
 * has copied the file somewhere else. The content id names the bytes (every save
 * of other bytes gives the link another), and the caption's time its caption.
 */
export interface ReadOfLink {
  fileId: string;
  descriptionUpdatedAt: string | null;
  /** What was filed with it, when the caller asks for that too ({@link LinkFiling}). */
  filed?: Partial<LinkFiling>;
}

/**
 * {@link ReadOfLink}, and where the link was. A move or a rename keeps the link's
 * id, content and caption, so without its place a file moved since would pass for
 * the one that was read.
 */
export interface ReadOfLinkAt extends ReadOfLink {
  mountPointId: string;
  relativePath: string;
}

/** Whether a link's row is as it was read. A name in another case is the same path ({@link pathEquals}). */
function isAsRead(db: SyncDb, linkId: string, read: ReadOfLinkAt): boolean {
  const stands = db.prepare(
    `SELECT 1 FROM doc_mount_file_links
      WHERE id = ? AND fileId = ? AND descriptionUpdatedAt IS ? AND mountPointId = ? AND ${pathEquals('relativePath')}`,
  ).get(linkId, read.fileId, read.descriptionUpdatedAt ?? null, read.mountPointId, read.relativePath) !== undefined;
  if (!stands || !read.filed) return stands;
  const filed = filingOfLink(db, linkId);
  return filed !== null && isFiledAs(filed, read.filed);
}

/** {@link DocMountFileLinksRepository.deleteWithGC}'s answer. `changed`: refused by `onlyIf`, nothing deleted. */
export interface DeletedLink {
  fileId: string | null;
  fileGC: boolean;
  changed?: true;
}

/**
 * Delete every chunk row belonging to `linkIds`; returns how many went.
 *
 * Tolerates a mount index whose `doc_mount_chunks` table has not been created
 * yet: this repository's tables are minted lazily on first use, so a store
 * written to before anything has ever chunked has no such table, and a
 * missing table means there are no stale chunks to retire anyway. Anything
 * else is a real failure and rolls the enclosing write back.
 */
function dropChunksForLinks(db: SyncDb, linkIds: string[]): number {
  if (linkIds.length === 0) return 0;
  // `sqlInList` keeps a whole store's links under SQLite's bound-parameter cap.
  const list = sqlInList(linkIds);
  try {
    return db.prepare(`DELETE FROM doc_mount_chunks WHERE linkId IN ${list.sql}`).run(...list.params).changes;
  } catch (err) {
    if (!/no such table/i.test(getErrorMessage(err))) throw err;
    return 0;
  }
}

/**
 * Delete every alias (`doc_mount_link_aliases`) naming one of `linkIds`;
 * returns how many went. An alias names a link a retired `files.id` was
 * re-addressed to, and goes with that link, so an old prose URL naming the
 * deleted file answers nothing rather than a stranger's link.
 *
 * Tolerates a mount index that has no alias table yet (it is made on first
 * use, and a missing table holds no aliases). Anything else rolls the
 * enclosing write back.
 */
function dropAliasesForLinks(db: SyncDb, linkIds: string[]): number {
  if (linkIds.length === 0) return 0;
  const list = sqlInList(linkIds);
  try {
    return db.prepare(`DELETE FROM doc_mount_link_aliases WHERE linkId IN ${list.sql}`).run(...list.params).changes;
  } catch (err) {
    if (!/no such table/i.test(getErrorMessage(err))) throw err;
    return 0;
  }
}

/**
 * The meta summary a browser row carries, from the `meta*` columns
 * {@link DocMountFileLinksRepository.listForBrowser} joins in; null when the
 * link has none. Values the schema would refuse are dropped to null rather
 * than failing the listing.
 */
function browserMetaOf(row: Record<string, unknown>): LinkMetaSummary | null {
  if (row.metaLinkId == null) return null;
  const tags = typeof row.metaTags === 'string'
    ? parseJsonOr<unknown[]>(row.metaTags, [], Array.isArray).filter((t): t is string => typeof t === 'string')
    : [];
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const moderation = GenerationModerationEnum.safeParse(row.metaGenerationModeration);
  return {
    category: String(row.metaCategory) as LinkMetaSummary['category'],
    source: String(row.metaSource) as LinkMetaSummary['source'],
    width: num(row.metaWidth),
    height: num(row.metaHeight),
    generationModeration: moderation.success ? moderation.data : null,
    tags,
    isAvatarRoll: typeof row.metaGenerationKey === 'string' && row.metaGenerationKey.length > 0,
  };
}

/**
 * Delete the meta (`doc_mount_link_meta`) and subjects
 * (`doc_mount_link_subjects`) of every link in `linkIds`; returns how many
 * rows of each went. What a `files` row knew about a file lives beside its
 * link (refactor 4.17 Phase 7) and leaves with it, so none outlives its link
 * or is left for a stranger's link to inherit.
 *
 * Tolerates a mount index that has no meta tables yet (they are made on first
 * use, and a missing table holds nothing). Anything else rolls the enclosing
 * write back.
 */
function dropMetaForLinks(db: SyncDb, linkIds: string[]): { meta: number; subjects: number } {
  const out = { meta: 0, subjects: 0 };
  if (linkIds.length === 0) return out;
  const list = sqlInList(linkIds);
  for (const [key, table] of [['meta', 'doc_mount_link_meta'], ['subjects', 'doc_mount_link_subjects']] as const) {
    try {
      out[key] = db.prepare(`DELETE FROM ${table} WHERE linkId IN ${list.sql}`).run(...list.params).changes;
    } catch (err) {
      if (!/no such table/i.test(getErrorMessage(err))) throw err;
    }
  }
  return out;
}

/**
 * Clear what blob links derived from bytes they no longer point at: the
 * extracted text, the extraction and conversion state, the text length, and
 * the chunks built from that text. The link's caption (`description`) is not
 * derived and is left alone. `conversionStatus` is the file type's starting
 * state, so the conversion pass (or the start-up backfill, for
 * `extractionStatus = 'none'`) picks the link up again.
 *
 * Only for links whose path the pipeline extracts text from
 * (`isExtractableBlobPath`): on any other blob the link's text is not derived
 * from the bytes (bug 155) and must be kept. Synchronous, inside the caller's
 * transaction; returns how many chunks went.
 */
function retireDerivedBlobState(
  db: SyncDb,
  linkIds: string[],
  conversionStatus: DocMountFileLink['conversionStatus'],
): number {
  if (linkIds.length === 0) return 0;
  const chunks = dropChunksForLinks(db, linkIds);
  const list = sqlInList(linkIds);
  db.prepare(
    `UPDATE doc_mount_file_links SET
       extractedText = NULL, extractedTextSha256 = NULL,
       extractionStatus = 'none', extractionError = NULL,
       conversionStatus = ?, conversionError = NULL,
       plainTextLength = NULL, chunkCount = 0
     WHERE id IN ${list.sql}`
  ).run(conversionStatus, ...list.params);
  logger.debug('Retired derived blob state', { links: linkIds.length, chunks });
  return chunks;
}

/**
 * Dissolve a hard-link group that has at most one member left. A group of one
 * is not a hard link any more: the survivor becomes an ordinary independent
 * file rather than keeping a dangling group id that a future link could join
 * by accident. Called wherever a link leaves a group (a delete, an unlink, a
 * link that joins another group).
 * Synchronous, inside the caller's transaction; returns whether the group
 * was dissolved.
 */
function dissolveGroupOfOne(db: SyncDb, groupId: string, now: string): boolean {
  const members = db.prepare(
    'SELECT id FROM doc_mount_file_links WHERE linkGroupId = ? LIMIT 2'
  ).all(groupId) as { id: string }[];
  if (members.length > 1) return false;
  db.prepare(
    'UPDATE doc_mount_file_links SET linkGroupId = NULL, updatedAt = ? WHERE linkGroupId = ?'
  ).run(now, groupId);
  return true;
}

/**
 * Take a link out of its hard-link group, inside the caller's transaction. Null
 * when it was in none, or is gone.
 */
function leaveLinkGroupTx(db: SyncDb, linkId: string, now: string): { groupId: string; dissolved: boolean } | null {
  const link = db.prepare(
    'SELECT linkGroupId FROM doc_mount_file_links WHERE id = ?'
  ).get(linkId) as { linkGroupId: string | null } | undefined;
  if (!link?.linkGroupId) return null;
  db.prepare(
    'UPDATE doc_mount_file_links SET linkGroupId = NULL, updatedAt = ? WHERE id = ?'
  ).run(now, linkId);
  const left = { groupId: link.linkGroupId, dissolved: dissolveGroupOfOne(db, link.linkGroupId, now) };
  logger.debug('Took a link out of its hard-link group', { linkId, ...left });
  return left;
}

/** What {@link removeLinksTx} removed for one link. */
export interface RemovedLink {
  linkId: string;
  fileId: string;
  mountPointId: string;
  /** True when this was its content row's last link and the row was collected. */
  fileCollected: boolean;
}

/** Rows removed by {@link removeLinksTx}, per table, beside the per-link list. */
export interface RemovedLinksCounts {
  chunks: number;
  links: number;
  files: number;
  documents: number;
  blobs: number;
}

/**
 * Remove links and everything that hangs from them; the shared body of
 * {@link removeLinkTx}, {@link removeLinksTx} and {@link removeMountLinksTx}.
 */
function removeLinksWithCounts(
  db: SyncDb,
  linkIds: string[],
): { removed: RemovedLink[]; counts: RemovedLinksCounts } {
  const counts: RemovedLinksCounts = { chunks: 0, links: 0, files: 0, documents: 0, blobs: 0 };
  if (linkIds.length === 0) return { removed: [], counts };
  const select = db.prepare(
    'SELECT id, fileId, mountPointId, linkGroupId FROM doc_mount_file_links WHERE id = ?'
  );
  const rows: Array<{ id: string; fileId: string; mountPointId: string; linkGroupId: string | null }> = [];
  for (const id of new Set(linkIds)) {
    const row = select.get(id) as (typeof rows)[number] | undefined;
    if (row) rows.push(row);
  }
  if (rows.length === 0) return { removed: [], counts };

  // Chunks first, explicitly: tables the schema translator built carry no
  // foreign keys, so nothing cascades (#189).
  counts.chunks = dropChunksForLinks(db, rows.map(r => r.id));
  const aliases = dropAliasesForLinks(db, rows.map(r => r.id));
  const meta = dropMetaForLinks(db, rows.map(r => r.id));
  const deleteLink = db.prepare('DELETE FROM doc_mount_file_links WHERE id = ?');
  for (const row of rows) counts.links += deleteLink.run(row.id).changes;

  const now = new Date().toISOString();
  for (const groupId of new Set(rows.map(r => r.linkGroupId).filter((g): g is string => !!g))) {
    dissolveGroupOfOne(db, groupId, now);
  }

  // Content rows are ref-counted once every link is gone, so two links of one
  // file removed together collect it once; content another store still links
  // is left alone (#191).
  const collected = new Set<string>();
  for (const fileId of new Set(rows.map(r => r.fileId))) {
    const gc = gcOrphanedFileRow(db, fileId);
    if (!gc) continue;
    collected.add(fileId);
    counts.files += gc.files;
    counts.documents += gc.documents;
    counts.blobs += gc.blobs;
  }

  // A content row shared by several removed links is reported on the last.
  const removed = rows.map((r, i) => ({
    linkId: r.id,
    fileId: r.fileId,
    mountPointId: r.mountPointId,
    fileCollected: collected.has(r.fileId) && !rows.slice(i + 1).some(later => later.fileId === r.fileId),
  }));
  logger.debug('Removed doc-mount links', { ...counts, aliases, linkMeta: meta.meta, linkSubjects: meta.subjects, mountPointIds: Array.from(new Set(rows.map(r => r.mountPointId))) });
  return { removed, counts };
}

/**
 * Remove one link and everything that hangs from it: the one way a file
 * leaves a store. Deletes the link's chunks, its aliases
 * (`doc_mount_link_aliases`), its meta and subjects (`doc_mount_link_meta`,
 * `doc_mount_link_subjects`), the link, dissolves a hard-link
 * group left with one member, and collects the content row with its
 * document/blob payload when no link is left (`gcOrphanedFileRow`).
 *
 * Synchronous; runs inside the caller's unit of work. Invalidating
 * the mount-chunk cache (and any delete event) is the caller's, after the
 * transaction commits. Returns null when no such link exists.
 */
export function removeLinkTx(
  db: SyncDb,
  linkId: string,
): { fileId: string; fileCollected: boolean; mountPointId: string } | null {
  const [removed] = removeLinksWithCounts(db, [linkId]).removed;
  return removed
    ? { fileId: removed.fileId, fileCollected: removed.fileCollected, mountPointId: removed.mountPointId }
    : null;
}

/**
 * Bulk form of {@link removeLinkTx} for store-level deletes. Ids naming no
 * link are skipped. Synchronous, inside the caller's transaction; the caller
 * invalidates each returned mount afterwards.
 */
export function removeLinksTx(db: SyncDb, linkIds: string[]): RemovedLink[] {
  return removeLinksWithCounts(db, linkIds).removed;
}

/**
 * Empty a store: every link the mount holds goes through
 * {@link removeLinksTx}, and so does any chunk still filed under the mount
 * whose link is already gone (a chunk's denormalised `mountPointId` can
 * outlive its link). A chunk filed under the mount whose link is alive in
 * another store is NOT one of those: it belongs to that link, and the
 * maintenance sweep re-files it. Tolerates absent tables. Synchronous;
 * `deleteStoreCascade` and `swapStoreContents` run it in a transaction.
 */
export function removeMountLinksTx(db: SyncDb, mountPointId: string): RemovedLinksCounts {
  const hasLinks = tableExists(db, 'doc_mount_file_links');
  const linkIds = hasLinks
    ? (db.prepare('SELECT id FROM doc_mount_file_links WHERE mountPointId = ?').all(mountPointId) as { id: string }[])
        .map(r => r.id)
    : [];
  const { counts } = removeLinksWithCounts(db, linkIds);
  let stranded = 0;
  if (tableExists(db, 'doc_mount_chunks')) {
    // With no links table there is no link for any chunk to belong to.
    const linkless = hasLinks ? ' AND linkId NOT IN (SELECT id FROM doc_mount_file_links)' : '';
    stranded = db
      .prepare(`DELETE FROM doc_mount_chunks WHERE mountPointId = ?${linkless}`)
      .run(mountPointId).changes;
    counts.chunks += stranded;
  }
  logger.debug('Removed a store\'s links', { mountPointId, links: counts.links, strandedChunks: stranded });
  return counts;
}

/** What is asked of the store of a hard link's other name. */
type StoreOfName = StoreStanding & StoreOwner & { inFolder: boolean };

/** The stores with these ids. None where the store table is not there yet. */
function storesAmong(db: SyncDb, mountPointIds: string[]): Map<string, StoreOfName> {
  if (!tableExists(db, 'doc_mount_points')) return new Map();
  const list = sqlInList([...new Set(mountPointIds)]);
  const rows = db.prepare(
    `SELECT id, name, mountType, storeType, enabled, conversionStatus, scanStatus FROM doc_mount_points WHERE id IN ${list.sql}`
  ).all(...list.params) as (Omit<StoreStanding, 'enabled'> & { id: string; mountType: string; storeType: string; enabled: number })[];
  const archived = archivedVaultsAmong(rows);
  return new Map(rows.map(({ id, mountType, storeType: _storeType, enabled, ...row }) =>
    [id, { ...row, enabled: enabled !== 0, inFolder: mountType !== 'database', ownerArchived: archived.has(id) }]));
}

/** Another name of a hard-linked file, in a database-backed store that takes no write right now. */
export interface ShutHardLink {
  mountPointId: string;
  relativePath: string;
  /** The guard's sentence, which names the store. */
  why: string;
}

type StoresOfGroup = ReadonlyMap<string, StoreOfName>;

/** Why a member's database-backed store, another than the writer's, takes no write now; null when it does. */
function whyShut(member: GroupSibling, stores: StoresOfGroup, writerMountPointId: string): string | null {
  const store = stores.get(member.mountPointId);
  if (!store || store.inFolder || member.mountPointId === writerMountPointId) return null;
  return storeWriteRefusal(
    writeThroughReason(member.mountPointId, 'frozen') ? { ...store, enabled: true } : store,
    'write',
    { ownerArchived: store.ownerArchived && !writeThroughReason(member.mountPointId, 'archived') },
  );
}

/**
 * The first member whose bytes a write would change in another store than the
 * writer's that is switched off or being converted (#1507), or is the vault of an
 * archived character. A member that holds
 * the same bytes already is not changed: a conversion and an import write those.
 */
function findShutMember(
  members: ReadonlyArray<GroupSibling & { sha256: string | null }>,
  stores: StoresOfGroup,
  writerMountPointId: string,
  sha256: string,
): ShutHardLink | null {
  for (const member of members) {
    const why = member.sha256 === sha256 ? null : whyShut(member, stores, writerMountPointId);
    if (why) return { mountPointId: member.mountPointId, relativePath: member.relativePath, why };
  }
  return null;
}

/** The members of a hard-link group beside one of them, with the hash each holds. */
function otherGroupMembers(db: SyncDb, groupId: string, linkId: string): (GroupSibling & { fileId: string; sha256: string | null })[] {
  return db.prepare(
    `SELECT l.id, l.mountPointId, l.relativePath, l.fileId, f.sha256 AS sha256
       FROM doc_mount_file_links l LEFT JOIN doc_mount_files f ON f.id = l.fileId
      WHERE l.linkGroupId = ? AND l.id <> ?`
  ).all(groupId, linkId) as (GroupSibling & { fileId: string; sha256: string | null })[];
}

/**
 * Fan a content repoint out to the rest of a deliberate hard-link group.
 *
 * This is what makes `docs link` behave like a POSIX hard link: a write
 * through any member moves EVERY member onto the new content row, so no
 * member can silently drift to stale bytes. Callers pass the group id read
 * off the link they just wrote; a null group is a no-op (an ordinary,
 * independent link — including one that merely shares a content-addressed
 * fileId with an unrelated file of identical bytes).
 *
 * Per-link metadata is deliberately NOT propagated. Two consumers of the same
 * bytes may keep their own `description` and their own extracted text /
 * caption — that independence is a documented property of the link model, and
 * only the bytes are shared. Chunks are keyed by linkId and are re-built by
 * the caller (see reindexGroupSiblings), not here.
 *
 * What a member had DERIVED from the old bytes is another matter: it is
 * retired for each member whose bytes actually changed — a document member's
 * chunks (and, whether they changed or not, the text extracted while it was an
 * upload: a document's content is its text), and a blob member's extracted text,
 * conversion state and chunks where the pipeline extracts text from its path
 * ({@link retireDerivedBlobState}).
 * Bytes, not content rows: a member moved onto another row holding the same
 * bytes (a store converted between disk and database) keeps what it derived.
 *
 * A member in a folder-backed store is passed over. It is a file on disk, which
 * cannot share its bytes with a database row: the two were one file until the
 * other's store was converted into the database, and its entry goes on following
 * its own file.
 *
 * Runs synchronously inside the caller's unit of work.
 *
 * @throws ReachesElsewhereError when a member in another store would get new bytes
 *   and that store takes no write; the unit is rolled back with nothing written
 * @returns `siblings`: the members that were repointed (excluding
 *   `excludeLinkId`); `retired`: the blob members whose derived state was
 *   cleared, whose stores' cached chunks the caller must drop
 */
function fanOutGroupFileId(
  db: SyncDb,
  groupId: string | null,
  excludeLinkId: string,
  /** Where the writer's own link is: its caller has asked for that store. */
  writtenAt: { mountPointId: string; relativePath: string },
  newFile: { id: string; sha256: string },
  /** Per-location mtime to stamp on the siblings (the writer's, not the clock's). */
  lastModified: string,
  now: string,
  /** Text-shaped columns to carry along; omit for blobs. */
  textState: { plainTextLength: number } | null,
  /**
   * What the new bytes say of a member's policy at its own path: a member under
   * `Disguises/` stays closed whatever the writer's own link is, and the other
   * way round. Null leaves the member's flags as they are.
   */
  policyAt: (relativePath: string) => DocumentPolicy | null,
  /** For blobs: the starting conversion state of the file type being written. */
  blobConversionStatus: DocMountFileLink['conversionStatus'] = 'skipped',
): { siblings: GroupSibling[]; retired: GroupSibling[] } {
  if (!groupId) return { siblings: [], retired: [] };
  const newFileId = newFile.id;

  const members = otherGroupMembers(db, groupId, excludeLinkId);
  if (members.length === 0) return { siblings: [], retired: [] };
  const stores = storesAmong(db, members.map(member => member.mountPointId));
  const shut = findShutMember(members, stores, writtenAt.mountPointId, newFile.sha256);
  if (shut) {
    logger.debug('Refused a write that a hard link would carry into a store that takes none', {
      groupId, writer: excludeLinkId, ...writtenAt, otherMountPointId: shut.mountPointId, otherPath: shut.relativePath, why: shut.why,
    });
    throw linkedStoreShutError(writtenAt.relativePath, shut.relativePath, shut.why);
  }
  // One in a store that takes no write holds these bytes already, and keeps its entry as it is.
  const siblings = members.filter(member =>
    !stores.get(member.mountPointId)?.inFolder && whyShut(member, stores, writtenAt.mountPointId) === null);
  if (siblings.length < members.length) {
    logger.debug('Passed over hard-link group members that are files on disk, or in a store that takes no write', {
      groupId, writer: excludeLinkId, passedOver: members.length - siblings.length, siblings: siblings.length,
    });
  }
  if (siblings.length === 0) return { siblings: [], retired: [] };
  const list = sqlInList(siblings.map(sib => sib.id));

  const asSibling = ({ id, mountPointId, relativePath }: GroupSibling): GroupSibling => ({ id, mountPointId, relativePath });
  const bytesChanged = (sib: { sha256: string | null }) => sib.sha256 !== newFile.sha256;
  let retired: GroupSibling[] = [];

  if (textState) {
    // Bug 156, the sibling half: each member keeps its own chunks, so a
    // repointed sibling's chunks are as stale as the writer's own. Drop them
    // and zero the count for exactly the members whose bytes changed, so
    // `reindexLinkGroupSiblings` (parent) or the next rescan (child) rebuilds
    // them rather than leaving the previous revision answering searches.
    const moved = siblings.filter(bytesChanged).map(sib => sib.id);
    if (moved.length > 0) {
      dropChunksForLinks(db, moved);
      const movedList = sqlInList(moved);
      db.prepare(
        `UPDATE doc_mount_file_links SET chunkCount = 0 WHERE id IN ${movedList.sql}`
      ).run(...movedList.params);
    }
    db.prepare(
      `UPDATE doc_mount_file_links SET
         fileId = ?, plainTextLength = ?,
         conversionStatus = 'converted', conversionError = NULL,
         lastModified = ?, updatedAt = ?
       WHERE id IN ${list.sql}`
    ).run(
      newFileId, textState.plainTextLength,
      lastModified, now, ...list.params
    );
    // The text once extracted from an upload goes from its other names as it
    // does from the writer's own: the document is the text now. A picture's
    // album record is not derived from the bytes, and stays (bug 155).
    const derived = siblings.filter(sib => isExtractableBlobPath(sib.relativePath)).map(sib => sib.id);
    if (derived.length > 0) {
      const derivedList = sqlInList(derived);
      const cleared = db.prepare(
        `UPDATE doc_mount_file_links SET
           extractedText = NULL, extractedTextSha256 = NULL,
           extractionStatus = 'none', extractionError = NULL
         WHERE id IN ${derivedList.sql} AND (extractedText IS NOT NULL OR extractionStatus <> 'none')`
      ).run(...derivedList.params).changes;
      if (cleared > 0) {
        logger.debug('Cleared the extracted text of hard links that are a document now', { groupId, writer: excludeLinkId, cleared });
      }
    }
  } else {
    // The blob half of the same rule: a member keeps its caption, but the
    // text a member derived from the old bytes (and the chunks built from it)
    // is as stale as the writer's own once the bytes move.
    const stale = siblings.filter(sib => bytesChanged(sib) && isExtractableBlobPath(sib.relativePath));
    retireDerivedBlobState(db, stale.map(sib => sib.id), blobConversionStatus);
    retired = stale.map(asSibling);
    db.prepare(
      `UPDATE doc_mount_file_links SET fileId = ?, lastModified = ?, updatedAt = ?
       WHERE id IN ${list.sql}`
    ).run(newFileId, lastModified, now, ...list.params);
  }

  for (const sib of siblings) {
    const policy = policyAt(sib.relativePath);
    if (policy) writePolicyFlags(db, sib.id, policy);
  }

  // A member that sat on a content row of its own leaves it behind; collect
  // it once nothing links it (the writer collects the row it left itself).
  for (const oldFileId of new Set(siblings.map(sib => sib.fileId).filter(id => id !== newFileId))) {
    gcOrphanedFileRow(db, oldFileId);
  }

  return { siblings: siblings.map(asSibling), retired };
}

/**
 * Walk every segment of `folderPath` (relative, POSIX-style) and find-or-create
 * a `doc_mount_folders` row for each, returning the leaf folder's id (or null
 * when `folderPath` is empty / `.` / `/`).
 *
 * Runs inline against the raw mount-index DB handle so it can be invoked
 * inside the units of work below without crossing an async
 * boundary — folder creation participates in the same transaction as the
 * link write, so a failed link insert rolls the folder rows back too.
 *
 * Mirrors the segment-by-segment idempotent walk in
 * `lib/mount-index/folder-paths.ts#ensureFolderPath`, plus an
 * `ON CONFLICT`-style fallback for races.
 *
 * Folder matching is case-insensitive and case-preserving: a segment that
 * matches an existing folder except for casing reuses that folder, and the
 * walk continues under the folder's STORED casing. `canonicalDir` is the
 * resulting stored-casing directory path ('' for root) so callers can keep
 * the link's relativePath consistent with the folder rows.
 */
function ensureLinkFolderId(
  db: SyncDb,
  mountPointId: string,
  relativePath: string,
  now: string,
): { folderId: string | null; canonicalDir: string } {
  const dir = posixPath.dirname(relativePath || '');
  if (!dir || dir === '.' || dir === '/') return { folderId: null, canonicalDir: '' };

  const normalized = dir.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '');
  if (!normalized) return { folderId: null, canonicalDir: '' };

  const segments = normalized.split('/').filter((s) => s.length > 0);
  if (segments.length === 0) return { folderId: null, canonicalDir: '' };

  // Exact match wins; the NOCASE fallback rides the case-insensitive unique
  // index on (mountPointId, parentId, name)-equivalent paths.
  const findStmt = db.prepare(
    `SELECT id, path FROM doc_mount_folders WHERE mountPointId = ? AND ${pathEquals('path')}
     ORDER BY (path = ?) DESC LIMIT 1`
  );
  const insertStmt = db.prepare(
    `INSERT INTO doc_mount_folders (id, mountPointId, parentId, name, path, createdAt, updatedAt)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );

  let currentParentId: string | null = null;
  let currentPath = '';

  for (const segment of segments) {
    const requestedPath = currentPath ? `${currentPath}/${segment}` : segment;
    let row = findStmt.get(mountPointId, requestedPath, requestedPath) as
      | { id: string; path: string }
      | undefined;
    if (!row) {
      const id = randomUUID();
      try {
        insertStmt.run(id, mountPointId, currentParentId, segment, requestedPath, now, now);
        currentParentId = id;
        currentPath = requestedPath;
        continue;
      } catch (err) {
        // Re-look up after conflict (UNIQUE(mountPointId, parentId, name NOCASE)).
        row = findStmt.get(mountPointId, requestedPath, requestedPath) as
          | { id: string; path: string }
          | undefined;
        if (!row) throw err;
      }
    }
    currentParentId = row.id;
    currentPath = row.path;
  }

  return { folderId: currentParentId, canonicalDir: currentPath };
}

/** What {@link DocMountFileLinksRepository.moveFolderTree} reads before it writes, shallowest first. */
interface FolderTreeListing {
  folders: Array<{ id: string; path: string }>;
  links: Array<{ id: string; relativePath: string; fileType: FileType | null }>;
}

/**
 * Every folder row of a store, and its links below `from` and `to`, and at `to`
 * and the folders above it. No text of a file is read.
 */
function listForFolderMove(db: SyncDb, mountPointId: string, from: string, to: string): FolderTreeListing {
  const toAndAbove = to.split('/').map((_, depth, segments) => segments.slice(0, depth + 1).join('/'));
  return {
    folders: db.prepare(
      'SELECT id, path FROM doc_mount_folders WHERE mountPointId = ? ORDER BY length(path)'
    ).all(mountPointId) as FolderTreeListing['folders'],
    links: db.prepare(
      `SELECT l.id, l.relativePath, f.fileType
         FROM doc_mount_file_links l LEFT JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.mountPointId = ?
          AND (${[pathInside('l.relativePath'), pathInside('l.relativePath'), ...toAndAbove.map(() => pathEquals('l.relativePath'))].join(' OR ')})
        ORDER BY length(l.relativePath)`
    ).all(mountPointId, pathInsideArg(from), pathInsideArg(to), ...toAndAbove) as FolderTreeListing['links'],
  };
}

/**
 * What keeps a folder from moving to `to` with all that is below it, or null.
 * What stays is held against what moves: one path is a file or a folder, and one
 * of them (S8.P7). `to` may have files and no folder row, as an earlier version
 * could leave it; the two folders then become one, unless both have a name.
 */
function folderMoveRefusal(
  { folders, links }: FolderTreeListing,
  source: { id: string; path: string },
  to: string,
): Exclude<FolderTreeMove, { moved: unknown }> | null {
  if (isInsideStoreFolder(to, source.path)) return { refused: 'inside-itself' };
  // A change of the letter case alone leaves everything where it is.
  if (sameStorePath(to, source.path)) return null;

  const isMoving = (at: string) => sameStorePath(at, source.path) || isInsideStoreFolder(at, source.path);
  if (folders.some((folder) => sameStorePath(folder.path, to))) return { refused: 'taken', path: to };
  const staying = links.filter((link) => !isInsideStoreFolder(link.relativePath, source.path)).map((link) => link.relativePath);
  const inTheWay = staying.find((at) => sameStorePath(at, to) || isInsideStoreFolder(to, at));
  if (inTheWay !== undefined) {
    return { refused: 'no-room', path: inTheWay, reason: sameStorePath(inTheWay, to) ? 'file-there' : 'below-file' };
  }

  const files = new Set(staying.filter((at) => isInsideStoreFolder(at, to)).map(foldStorePath));
  const rows = new Set(folders.filter((folder) => isInsideStoreFolder(folder.path, to) && !isMoving(folder.path)).map((folder) => foldStorePath(folder.path)));
  if (files.size === 0 && rows.size === 0) return null;
  const foldersAbove = (at: string): string[] => {
    const above: string[] = [];
    for (let dir = posixPath.dirname(at); isInsideStoreFolder(dir, to); dir = posixPath.dirname(dir)) above.push(foldStorePath(dir));
    return above;
  };
  const filled = new Set([...rows, ...[...files].flatMap(foldersAbove)]);
  const rebase = (at: string) => `${to}${at.slice(source.path.length)}`;
  for (const folder of folders) {
    if (!isInsideStoreFolder(folder.path, source.path)) continue;
    const path = rebase(folder.path);
    if (rows.has(foldStorePath(path))) return { refused: 'taken', path };
    if (files.has(foldStorePath(path))) return { refused: 'no-room', path, reason: 'file-there' };
  }
  for (const link of links) {
    if (!isInsideStoreFolder(link.relativePath, source.path)) continue;
    const path = rebase(link.relativePath);
    if (files.has(foldStorePath(path))) return { refused: 'taken', path };
    if (filled.has(foldStorePath(path))) return { refused: 'no-room', path, reason: 'folder-there' };
    // The folder of a file may have no row, and a file may still have its path.
    const above = foldersAbove(path).find((dir) => files.has(dir));
    if (above !== undefined) return { refused: 'no-room', path: above, reason: 'file-there' };
  }
  return null;
}

export type FileType = DocMountFile['fileType'];

/** A link {@link DocMountFileLinksRepository.listTextWithoutChunks} answers. */
export interface LinkWithoutChunks {
  id: string;
  mountPointId: string;
  relativePath: string;
  source: DocMountFile['source'];
}
export type FileSource = DocMountFile['source'];
/** What a blob's content row may say it is: text goes to a document. */
export type BlobFileType = Extract<FileType, 'pdf' | 'docx' | 'blob'>;

/**
 * The content row a writer reuses for some bytes: the one with this sha256,
 * held in the same place (`source`: on disk, or in the database) and of the
 * same kind (`contentKindTypes`: text, or bytes kept whole). Each writer asks
 * for its own place and kind, so a database link never adopts a row whose
 * bytes are on disk (and whose payload would then live as long as the file),
 * a file on disk never adopts a database row, and a document and a blob of
 * the same bytes keep rows of their own (#398). Older databases may hold more
 * than one row for a sha; the oldest wins, deterministically.
 */
function findContentRow(db: SyncDb, sha256: string, source: FileSource, fileType: FileType): DocMountFile | undefined {
  const kinds = contentKindTypes(fileType);
  return db.prepare(
    `SELECT id, sha256, fileSizeBytes, fileType, source, createdAt, updatedAt
       FROM doc_mount_files
      WHERE sha256 = ? AND source = ? AND fileType IN (${kinds.map(() => '?').join(', ')})
      ORDER BY createdAt, id
      LIMIT 1`
  ).get(sha256, source, ...kinds) as DocMountFile | undefined;
}

interface LinkAtPath {
  id: string;
  fileId: string;
  linkGroupId: string | null;
  sha256: string | null;
  source: FileSource | null;
  lastModified: string | null;
}

/** The link at a store path (NOCASE), with the sha256 of the bytes it holds now. */
function findLinkAtPath(
  db: SyncDb,
  mountPointId: string,
  relativePath: string,
): LinkAtPath | undefined {
  return db.prepare(
    `SELECT l.id, l.fileId, l.linkGroupId, f.sha256 AS sha256, f.source AS source, l.lastModified
       FROM doc_mount_file_links l LEFT JOIN doc_mount_files f ON f.id = l.fileId
      WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}`
  ).get(mountPointId, relativePath) as LinkAtPath | undefined;
}

/**
 * The link an upload is written onto, while it is still where the writer read
 * it. One that is written at another path than its own needs that path free.
 *
 * @throws PathGoneRollback when it was deleted, renamed or moved since
 * @throws PathTakenRollback when another file has the new path
 */
function findReplacedLink(db: SyncDb, onto: ReplacedLink, mountPointId: string, newPath: string) {
  const link = findLinkAtPath(db, mountPointId, onto.relativePath);
  if (link?.id !== onto.linkId) throw new PathGoneRollback();
  const holder = findLinkAtPath(db, mountPointId, newPath);
  if (holder && holder.id !== onto.linkId) throw new PathTakenRollback();
  return { link, renamed: !holder };
}

/** Clear the captions of links whose bytes have gone, inside the caller's transaction. */
function clearCaptions(db: SyncDb, linkIds: string[]): void {
  const list = sqlInList(linkIds);
  db.prepare(`UPDATE doc_mount_file_links SET description = '', descriptionUpdatedAt = NULL WHERE id IN ${list.sql}`).run(...list.params);
}

/** What a text write over a picture with a record needs to know of the link it lands on. */
interface PictureRecordLink {
  originalFileName: string | null;
  originalMimeType: string | null;
}

/**
 * The link at a store path when it is a picture whose record would be lost to
 * a document write; null otherwise.
 *
 * A kept picture's album record (who kept it, its tags, the scene) lives in
 * its link's `extractedText` and nowhere else (`lib/photos/keep-image-markdown.ts`).
 * An `.svg` is the one kind of picture that is also a text file. Text on a
 * link whose path the pipeline extracts nothing from (`isExtractableBlobPath`)
 * cannot have been derived from the bytes, so there it is always a record. The
 * record of any hard link in the file's group counts, since a write moves the
 * whole group.
 */
function findPictureRecordLink(db: SyncDb, mountPointId: string, relativePath: string): PictureRecordLink | null {
  if (isExtractableBlobPath(relativePath)) return null;
  const link = db.prepare(
    `SELECT id, linkGroupId, originalFileName, originalMimeType FROM doc_mount_file_links
      WHERE mountPointId = ? AND ${pathEquals('relativePath')}`
  ).get(mountPointId, relativePath) as (PictureRecordLink & { id: string; linkGroupId: string | null }) | undefined;
  if (!link) return null;
  const members = db.prepare(
    `SELECT relativePath, extractedText FROM doc_mount_file_links
      WHERE (id = ? OR linkGroupId = ?) AND extractedText IS NOT NULL`
  ).all(link.id, link.linkGroupId) as { relativePath: string; extractedText: string }[];
  const held = members.some(m => m.extractedText.trim() !== '' && !isExtractableBlobPath(m.relativePath));
  return held ? { originalFileName: link.originalFileName, originalMimeType: link.originalMimeType } : null;
}

/** Set a link's three policy columns, inside the caller's transaction. */
function writePolicyFlags(db: SyncDb, linkId: string, policy: DocumentPolicy): void {
  db.prepare(
    `UPDATE doc_mount_file_links
        SET allowEmbed = ?, allowCharacterRead = ?, allowCharacterWrite = ?
      WHERE id = ?`
  ).run(policy.embed ? 1 : 0, policy.characterRead ? 1 : 0, policy.characterWrite ? 1 : 0, linkId);
}

/** What a blob's writer closes the link to ({@link LinkBlobInput.allowEmbed}), as a policy. */
const closedByCaller = (
  { allowEmbed, allowCharacterRead, allowCharacterWrite }: Pick<LinkBlobInput, 'allowEmbed' | 'allowCharacterRead' | 'allowCharacterWrite'>,
): DocumentPolicy => ({ embed: allowEmbed !== false, characterRead: allowCharacterRead !== false, characterWrite: allowCharacterWrite !== false });

/** Close a link that is there already as its writer asks ({@link closedByCaller}), inside the caller's transaction. */
function closeAsAsked(db: SyncDb, linkId: string, input: Parameters<typeof closedByCaller>[0]): void {
  const { embed, characterRead, characterWrite } = closedByCaller(input);
  if (embed && characterRead && characterWrite) return;
  db.prepare(
    `UPDATE doc_mount_file_links
        SET allowEmbed = min(coalesce(allowEmbed, 1), ?), allowCharacterRead = min(coalesce(allowCharacterRead, 1), ?), allowCharacterWrite = min(coalesce(allowCharacterWrite, 1), ?)
      WHERE id = ?`
  ).run(embed ? 1 : 0, characterRead ? 1 : 0, characterWrite ? 1 : 0, linkId);
  logger.debug('Closed a stored file as its writer asks', { linkId, embed, characterRead, characterWrite });
}

/**
 * The policy of a file stored as bytes. An uploaded Markdown file has
 * frontmatter like any other, though its content row says `blob`, so it is read
 * for what the file asks (`policyFor`); any other upload goes by its path.
 */
function policyOfBlob(relativePath: string, fileType: BlobFileType, data: Buffer): DocumentPolicy {
  return detectNativeText(relativePath) === 'markdown'
    ? policyFor(relativePath, 'markdown', data.toString('utf-8'))
    : policyFor(relativePath, fileType, null);
}

/** Whether a path or its text can close a file: elsewhere new bytes change no flag. */
function pathHasPolicy(relativePath: string): boolean {
  return isUnderDisguisesFolder(relativePath) || detectNativeText(relativePath) === 'markdown';
}

/**
 * Whether new text for a link is read for frontmatter whatever its name: its
 * hard-link group has a Markdown member, or it (or a member, which holds the same
 * text) is closed as a file that was Markdown. A hard link converted without its
 * Markdown name has only its flags to say so, and a save that did not ask them
 * opened it. The person opens such a file as any other: by saving it without the
 * line that closes it.
 */
function textHasFrontmatter(db: SyncDb, linkId: string | undefined, groupId: string | null | undefined): boolean {
  if (!linkId) return false;
  if (groupHasMarkdown(db, groupId)) return true;
  const names = db.prepare(
    `SELECT relativePath, allowEmbed, allowCharacterRead, allowCharacterWrite FROM doc_mount_file_links
      WHERE id = ? OR (linkGroupId IS NOT NULL AND linkGroupId = ?)`
  ).all(linkId, groupId ?? null) as Array<{ relativePath: string; allowEmbed: number; allowCharacterRead: number; allowCharacterWrite: number }>;
  const closed = names.some((name) => detectNativeText(name.relativePath) !== null && isClosedBeyondPath(name.relativePath, {
    embed: name.allowEmbed !== 0, characterRead: name.allowCharacterRead !== 0, characterWrite: name.allowCharacterWrite !== 0,
  }));
  if (closed) logger.debug('Reading new text for frontmatter: the file is closed as one that was Markdown', { linkId, linkGroupId: groupId ?? null });
  return closed;
}

/** Whether a hard-link group has a member that is Markdown by its name, so that its text has frontmatter. */
function groupHasMarkdown(db: SyncDb, groupId: string | null | undefined): boolean {
  if (!groupId) return false;
  const members = db.prepare('SELECT relativePath FROM doc_mount_file_links WHERE linkGroupId = ?').all(groupId) as { relativePath: string }[];
  return members.some((member) => detectNativeText(member.relativePath) === 'markdown');
}

/**
 * What new text says of a hard-link member's policy. A path with a policy of its
 * own (`own`) keeps to that. One with none (`notes.txt`) holds the same text as
 * the group's Markdown members, so what closes it for them closes it here: left
 * open, it would be the way round `character_read: false`. Where nothing says
 * that the text has frontmatter ({@link textHasFrontmatter}), the answer is null:
 * no opinion.
 */
function memberPolicy(relativePath: string, own: DocumentPolicy, text: string, hasFrontmatter: boolean): DocumentPolicy | null {
  if (pathHasPolicy(relativePath)) return own;
  if (!hasFrontmatter) return null;
  return strictestPolicy(own, policyFor(relativePath, 'markdown', text));
}

/**
 * The text the database holds for a link: its document's, or an upload's own
 * bytes. Null for a file on disk.
 */
function heldTextOf(db: SyncDb, linkId: string): string | null {
  const from = (table: string, column: string): string | Buffer | null => {
    if (!tableExists(db, table)) return null;
    const row = db.prepare(
      `SELECT t.${column} AS held FROM doc_mount_file_links l JOIN ${table} t ON t.fileId = l.fileId WHERE l.id = ?`
    ).get(linkId) as { held: string | Buffer | null } | undefined;
    return row?.held ?? null;
  };
  const held = from('doc_mount_documents', 'content') ?? from('doc_mount_blobs', 'data');
  return held === null || typeof held === 'string' ? held : held.toString('utf-8');
}

/**
 * Close the members of a link's hard-link group that have no policy of their own
 * as the group's text asks ({@link memberPolicy}). For a group that has just got
 * a member: its text is Markdown as soon as one name says so, whichever name
 * came last. It only closes flags. A group on disk holds no text here, and the
 * scanner does the same for it. Runs inside the caller's transaction.
 */
function closeGroupMembersByText(db: SyncDb, linkId: string): void {
  const link = db.prepare('SELECT linkGroupId FROM doc_mount_file_links WHERE id = ?').get(linkId) as { linkGroupId: string | null } | undefined;
  if (!link || !groupHasMarkdown(db, link.linkGroupId)) return;
  const text = heldTextOf(db, linkId);
  if (text === null) return;
  const members = db.prepare(
    'SELECT id, relativePath, allowEmbed, allowCharacterRead, allowCharacterWrite FROM doc_mount_file_links WHERE linkGroupId = ?'
  ).all(link.linkGroupId) as Array<{ id: string; relativePath: string; allowEmbed: number; allowCharacterRead: number; allowCharacterWrite: number }>;
  for (const member of members) {
    if (pathHasPolicy(member.relativePath)) continue;
    const own: DocumentPolicy = {
      embed: member.allowEmbed !== 0, characterRead: member.allowCharacterRead !== 0, characterWrite: member.allowCharacterWrite !== 0,
    };
    const policy = memberPolicy(member.relativePath, own, text, true);
    if (!policy || (policy.embed === own.embed && policy.characterRead === own.characterRead && policy.characterWrite === own.characterWrite)) continue;
    writePolicyFlags(db, member.id, policy);
    logger.debug('Closed a hard-link member as the text of its group asks', { linkId: member.id, linkGroupId: link.linkGroupId, ...policy });
  }
}

/**
 * Put two links in one hard-link group, the source's when it has one. A group the
 * destination leaves for it with a single member is dissolved. Answers the group,
 * or null with nothing changed when either link is gone. A link bound to itself
 * changes nothing either, and answers the group it is in, if any. Runs inside the
 * caller's transaction.
 */
function bindLinkGroupTx(db: SyncDb, sourceLinkId: string, destLinkId: string, now: string): string | null {
  const find = db.prepare('SELECT linkGroupId FROM doc_mount_file_links WHERE id = ?');
  const source = find.get(sourceLinkId) as { linkGroupId: string | null } | undefined;
  const dest = find.get(destLinkId) as { linkGroupId: string | null } | undefined;
  if (!source || !dest) return null;
  if (sourceLinkId === destLinkId) {
    logger.debug('A link bound to itself makes no hard-link group', { linkId: sourceLinkId, linkGroupId: source.linkGroupId });
    return source.linkGroupId;
  }

  const groupId = source.linkGroupId ?? randomUUID();
  const join = db.prepare('UPDATE doc_mount_file_links SET linkGroupId = ?, updatedAt = ? WHERE id = ?');
  if (!source.linkGroupId) join.run(groupId, now, sourceLinkId);
  join.run(groupId, now, destLinkId);
  if (dest.linkGroupId && dest.linkGroupId !== groupId) {
    const dissolved = dissolveGroupOfOne(db, dest.linkGroupId, now);
    logger.debug('A link left its hard-link group for another', { linkId: destLinkId, formerGroupId: dest.linkGroupId, groupId, dissolved });
  }
  closeGroupMembersByText(db, destLinkId);
  return groupId;
}

/**
 * Re-derive a link's policy flags after it changed path (`policyFor`): a file
 * moved or copied under `Disguises/` is closed, one moved out takes what its
 * content says, and so does one that is Markdown by its new name, since
 * `notes.txt` has no frontmatter and the same bytes as `notes.md` do. The text
 * is read from the content row, an upload's from its bytes. A Markdown file
 * whose text is not held here (one on disk) and that leaves `Disguises/`
 * is re-opened by its path alone (#429; `moveFileLink` reads one on disk): under
 * `Disguises/` all three flags are closed whatever the file says, so the link
 * holds no record of what its frontmatter asked for, and leaving it closed
 * left it closed for good — an unchanged file's scan never re-opens a flag.
 * A file that leaves `Disguises/` is read for frontmatter whatever its new name
 * is: `letter.md` moved out as `letter.txt` still says `character_read: false`,
 * and its flags cannot say whether the folder or the text closed it.
 * The frontmatter of a Markdown file is applied when an indexer next reads its
 * text (`processMountFile` on changed bytes). Anywhere else the flags already
 * say what the content says, and are left alone. Returns whether it wrote.
 * Runs inside the caller's transaction.
 */
function rederivePolicyForMove(db: SyncDb, linkId: string, fromPath: string, toPath: string): boolean {
  const into = isUnderDisguisesFolder(toPath);
  const outOf = isUnderDisguisesFolder(fromPath);
  const markdown = detectNativeText(toPath) === 'markdown';
  if (!into && !outOf && !markdown) return false;
  let policy: DocumentPolicy;
  // Markdown moved out of `Disguises/` with no text held here: the path is
  // all there is to go on.
  let pathOnly = false;
  if (into) {
    policy = policyFor(toPath, null, null);
  } else {
    const row = db.prepare(
      `SELECT f.fileType AS fileType
         FROM doc_mount_file_links l
         JOIN doc_mount_files f ON f.id = l.fileId
        WHERE l.id = ?`
    ).get(linkId) as { fileType: FileType } | undefined;
    if (!row) return false;
    const text = heldTextOf(db, linkId);
    pathOnly = markdown && text === null;
    // A file on disk that never was under `Disguises/`: its flags are the ones
    // the scanner read from it.
    if (pathOnly && !outOf) return false;
    policy = policyFor(toPath, locationFileType(toPath, row.fileType), text);
    if (text !== null) policy = strictestPolicy(policy, policyFor(toPath, 'markdown', text));
  }
  writePolicyFlags(db, linkId, policy);
  // A name that is Markdown now gives the text of the whole group frontmatter,
  // and one that is not still has the group's.
  closeGroupMembersByText(db, linkId);
  logger.debug('Re-derived a link\'s policy from its new path', {
    linkId,
    fromPath,
    toPath,
    characterRead: policy.characterRead,
    embed: policy.embed,
    frontmatterUnread: pathOnly,
  });
  return true;
}

/** The three per-document policy flags, in their positive-sense column form. */
export interface LinkPolicyFlags {
  allowEmbed: boolean;
  allowCharacterRead: boolean;
  allowCharacterWrite: boolean;
}

/**
 * What `conversionError` says of an entry that an unfinished Convert has moved into
 * the database: its file is still in the store's folder, and it is no upload. Only a
 * conversion writes it, in the transaction that moves the entry, and any other write
 * of the entry's content takes it away. `lib/mount-index/converted-entries.ts` reads it.
 */
const MOVED_BY_CONVERSION = 'Moved into the database by a conversion that has not finished';

function markMovedByConversion(db: SyncDb, linkId: string): void {
  db.prepare('UPDATE doc_mount_file_links SET conversionError = ? WHERE id = ?').run(MOVED_BY_CONVERSION, linkId);
}

interface LinkBlobInput {
  mountPointId: string;
  relativePath: string;
  fileName: string;
  folderId: string | null;
  /**
   * File-row fileType. Defaults to `'blob'` (no chunkable text). PDFs and
   * DOCX files store bytes in doc_mount_blobs as well, but declare their
   * fileType so the conversion pipeline picks them up for text extraction.
   * Never a text type: text held in the database is a document
   * (`linkDocumentContent`), and a blob's row is found among blob rows.
   */
  fileType?: BlobFileType;
  originalFileName: string;
  originalMimeType: string;
  storedMimeType: string;
  /**
   * Advisory only. The content-addressed store is authoritative about its
   * own hashes: linkBlobContent recomputes sha256 from `data` and uses the
   * computed value for dedup and both inserts, warning on any mismatch.
   */
  sha256: string;
  /** Bytes destined for doc_mount_blobs. */
  data: Buffer;
  /**
   * Normalize image bytes to WebP before storing (default `true`).
   *
   * This is the chokepoint: transcoding at the call sites was optional and
   * eight of them skipped it, which is how untranscoded PNGs and oversized
   * lossless WebP reached the store. Normalizing here means no write path can
   * bypass it. `storedMimeType`, `relativePath` and `fileName` are rewritten
   * to match whatever is actually stored.
   *
   * Set `false` ONLY for byte-fidelity restores — importing a `.qtap` bundle
   * or rehydrating an archive, where the bytes must come back exactly as they
   * went in. Never set it false to "save time" on an upload.
   */
  normalizeImages?: boolean;
  /**
   * Omitted means "no opinion", NOT "blank it" (bug 155). On a fresh insert an
   * omitted `description` / `extractedText` / `extractionStatus` takes the
   * empty default; on an upsert over an existing link the stored value is
   * kept. An explicit `''` still clears the description — that is a `set`.
   *
   * One thing is not kept: when an upsert changes the bytes at a path the
   * pipeline extracts text from (a PDF, a DOCX, a native-text upload —
   * `isExtractableBlobPath`) and the caller supplies no `extractedText`, the
   * text that was extracted from the OLD bytes is retired with them, along
   * with the conversion state and chunks built from it. That text was
   * derived, not said; the caption never is, and is kept as above.
   */
  description?: string;
  conversionStatus?: DocMountFileLink['conversionStatus'];
  /** Set when the caller has already extracted text (e.g. PDF). */
  extractedText?: string | null;
  extractedTextSha256?: string | null;
  extractionStatus?: DocMountFileLink['extractionStatus'];
  /**
   * Per-location timestamps. Callers that are restoring or mirroring a file
   * whose times are known — the document-store sync — supply them so the two
   * sides converge; every other caller omits them and gets `now`.
   * `createdAt` is honoured on INSERT only.
   */
  lastModified?: string;
  createdAt?: string;
  /**
   * `false` closes the link in the same write, whatever its name and bytes say
   * (`flagsToClose`, `lib/mount-index/hard-link-names.ts`): closed afterwards, a
   * failure in between left a closed file's bytes open. It never opens a flag.
   */
  allowEmbed?: boolean;
  allowCharacterRead?: boolean;
  allowCharacterWrite?: boolean;
  /**
   * Write this location alone: the names it is hard-linked to, here and in other
   * stores, keep their bytes and their dates. When the bytes are other ones the
   * link leaves its group in the same transaction; with the same bytes it stays
   * in it. For bytes that say what one path held, as an import's do, and not
   * that the file was changed.
   */
  thisLinkOnly?: boolean;
  /**
   * Explicit row ids for `preserveIds` imports (archive/rehydrate, spec F4).
   * Honored only when the row in question is actually being *created*; an
   * existing row found by sha256 or (mountPointId, relativePath) keeps its
   * own id — the content-addressed dedup and path-upsert invariants win.
   */
  fileId?: string;
  blobId?: string;
  linkId?: string;
  /** For a Convert only: the entry is marked as one whose file is still in the folder ({@link MOVED_BY_CONVERSION}). */
  movedByConversion?: boolean;
}

/** What a blob write hands back. */
interface LinkedBlob {
  link: DocMountFileLinkWithContent;
  file: DocMountFile;
  blobId: string;
  /** Hard-link group members repointed by this write. */
  groupSiblings: GroupSibling[];
  /**
   * Those of them whose text, taken from the old bytes, went with this write. The
   * writer takes it from the new ones (`extractBlobText`'s `hardLinks`), or they
   * have none until the next start (L337).
   */
  retiredSiblings: GroupSibling[];
}

interface LinkDocumentInput {
  mountPointId: string;
  relativePath: string;
  fileName: string;
  folderId: string | null;
  fileType: Extract<FileType, 'markdown' | 'txt' | 'json' | 'jsonl'>;
  content: string;
  contentSha256: string;
  plainTextLength: number;
  fileSizeBytes: number;
  /** Per-document policy parsed from markdown frontmatter. Defaults permissive. */
  allowEmbed?: boolean;
  allowCharacterRead?: boolean;
  allowCharacterWrite?: boolean;
  /**
   * The location's caption and what it was handed as, for a document that has
   * them: a standalone SVG (`carriesCaption`). As in {@link LinkBlobInput},
   * omitted means "no opinion": an upsert keeps what the link holds, and an
   * explicit `''` clears the caption.
   */
  description?: string;
  originalFileName?: string;
  originalMimeType?: string;
  /**
   * Per-location timestamps. See {@link LinkBlobInput.lastModified}.
   * `createdAt` is honoured on INSERT only.
   */
  lastModified?: string;
  createdAt?: string;
  /**
   * Explicit row ids for `preserveIds` imports (archive/rehydrate, spec F4).
   * Honored only when the row in question is actually being *created*; an
   * existing row found by sha256 or (mountPointId, relativePath) keeps its
   * own id — the content-addressed dedup and path-upsert invariants win.
   */
  fileId?: string;
  documentId?: string;
  linkId?: string;
  /** For a Convert only: the entry is marked as one whose file is still in the folder ({@link MOVED_BY_CONVERSION}). */
  movedByConversion?: boolean;
  /**
   * Changes nothing here. The first write of a projection that gave records
   * other file names (`projectArrayIntoVaultFolder`) carries the paths they left
   * and took, all of them. In the job child the parent has nothing else to know
   * the renames by: a projection always buffers a write, and a delete only when
   * no other record took the old path (#1159, #1163). It follows them once the
   * writes are made (`followRenamedRecords`, job dispatcher).
   */
  renames?: ReadonlyArray<{ from: string; to: string }>;
  /**
   * The mtime (ms) the writer read the document at. When the path is held by
   * a link whose `lastModified` differs, nothing is written and the write is
   * answered `{ mtimeConflict: true }`. Checked inside the write's own
   * transaction, so two writers holding the same mtime cannot both land
   * (#443). A path that holds nothing is written, unless `mergeBase` is
   * given too.
   */
  expectedMtime?: number;
  /**
   * Its value is not read here. It rides a write buffered in the job child to
   * the parent, whose replay reads it when the document changed meanwhile
   * (#869): see `DocumentWriteOptions.mergeBase` and `applyDocumentWrite` in
   * the job dispatcher. Given at all (null included) beside `expectedMtime`,
   * it says the write was made from something read at the path, so a path that
   * holds nothing by now is answered `{ pathGone: true }` with nothing
   * written: a deleted or moved document is not brought back (#1007).
   */
  mergeBase?: string | null;
  /**
   * Neither is read here. They ride a create buffered in the job child to the
   * parent's replay (#1101, #1111): see `CreateDocumentOptions` and
   * `applyDocumentWrite` in the job dispatcher.
   */
  neverReplace?: boolean;
  announced?: boolean;
  /**
   * Not read here either. The write is of Quilltap's own, and the Librarian had told
   * nobody of it, so the parent's replay has her say nothing when it refuses it.
   */
  quiet?: boolean;
}

/** What a document write hands back. */
interface LinkedDocument {
  link: DocMountFileLinkWithContent;
  file: DocMountFile;
  /** Null when the text was written into a picture that stays a blob ({@link findPictureRecordLink}). */
  documentId: string | null;
  /** Hard-link group members repointed by this write; each needs re-chunking. */
  groupSiblings: GroupSibling[];
}

/**
 * What a writer may ask of the path, checked inside its own transaction:
 * `createOnly`, that nothing is there; `expectedMtime`, that a file there still
 * has the `lastModified` (ms) the writer read.
 */
interface LinkWritePrecondition {
  createOnly?: boolean;
  expectedMtime?: number;
}

/** The stored file an upload replaces (`linkBlobContent`'s `onto`). */
export interface ReplacedLink {
  linkId: string;
  /** Where the writer read the link. It is written onto only while it is still there. */
  relativePath: string;
  filedAs: RefiledAs;
}

/** A blob write that gives the path a new link (`linkBlobContent`'s `mintNewLink`). */
type NewLinkWrite =
  | { mintNewLink?: undefined; linkMeta?: undefined }
  /** `linkMeta`: the new link's meta and subjects. */
  | { mintNewLink: true; linkMeta?: LinkMetaWrite };

/**
 * Take away the link at a path for a new one, inside the caller's transaction.
 * Answers its flags, so that the new link stays as closed as it was, or null
 * when nothing is there.
 */
function removeForNewLink(db: SyncDb, mountPointId: string, relativePath: string): { linkId: string; policy: DocumentPolicy } | null {
  const row = db.prepare(
    `SELECT id, allowEmbed, allowCharacterRead, allowCharacterWrite FROM doc_mount_file_links
      WHERE mountPointId = ? AND ${pathEquals('relativePath')}`
  ).get(mountPointId, relativePath) as
    { id: string; allowEmbed: number; allowCharacterRead: number; allowCharacterWrite: number } | undefined;
  if (!row) return null;
  removeLinkTx(db, row.id);
  return {
    linkId: row.id,
    policy: { embed: row.allowEmbed !== 0, characterRead: row.allowCharacterRead !== 0, characterWrite: row.allowCharacterWrite !== 0 },
  };
}

/** What a create-only write is answered when something holds its path. Nothing was written. */
export interface PathTaken {
  pathTaken: true;
}

/**
 * Thrown inside a writer's transaction (`linkDocumentContent`,
 * `linkBlobContent`) to roll it back when a create-only write finds the path
 * held. Never leaves the method.
 */
class PathTakenRollback extends Error {}

/**
 * Thrown inside a writer's transaction (`linkDocumentContent`,
 * `linkBlobContent`) to roll it back when the file at the path was changed since the writer read it
 * (`expectedMtime`). Never leaves the method.
 */
class MtimeConflictRollback extends Error {}

/**
 * Thrown inside a writer's transaction to roll it back when the document an edit
 * was made from (`linkDocumentContent`), or the file an upload replaces
 * (`linkBlobContent`), is no longer at its path, or the source of a hard link has
 * gone (`addLinkAt`). Never leaves the method.
 */
class PathGoneRollback extends Error {}

/**
 * The mtime precondition both writers check inside their transaction: a held
 * path whose link has another `lastModified` than the writer read throws
 * {@link MtimeConflictRollback}, carrying the current one.
 */
function assertExpectedMtime(existing: { lastModified: string | null } | undefined, expectedMtime: number | undefined): void {
  if (!existing || expectedMtime === undefined) return;
  const currentMtime = existing.lastModified ? new Date(existing.lastModified).getTime() : NaN;
  if (currentMtime !== expectedMtime) throw new MtimeConflictRollback(String(currentMtime));
}

/** What a write that found the document changed under it is answered. */
export interface MtimeConflict {
  mtimeConflict: true;
  /** The document's mtime (ms) when the write was refused. */
  currentMtime: number;
}

/** What an edit is answered whose document was deleted or moved since it was read. */
export interface PathGone {
  pathGone: true;
}

interface LinkFilesystemFileInput {
  mountPointId: string;
  relativePath: string;
  fileName: string;
  folderId?: string | null;
  fileType: FileType;
  sha256: string;
  fileSizeBytes: number;
  lastModified: string;
  /** Defaults to 'filesystem' — set 'database' for files whose bytes live in doc_mount_documents/blobs. */
  source?: FileSource;
  conversionStatus?: DocMountFileLink['conversionStatus'];
  conversionError?: string | null;
  plainTextLength?: number | null;
  chunkCount?: number;
  /** Per-document policy parsed from markdown frontmatter. Defaults permissive. */
  allowEmbed?: boolean;
  allowCharacterRead?: boolean;
  allowCharacterWrite?: boolean;
  /**
   * The caller means the file on disk to take the place of an upload whose only
   * bytes are in the database. Without it that is a {@link HeldUploadError}.
   */
  replacesUpload?: boolean;
}

/**
 * A link row matched by {@link DocMountFileLinksRepository.searchByNameOrPath}.
 * Deliberately narrow — the global search only needs identity, location and a
 * sort key, not the joined content columns.
 */
export interface DocMountLinkTextMatch {
  id: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  updatedAt: string;
}

/**
 * A link row matched by {@link DocMountFileLinksRepository.searchFilesRanked},
 * with the tier it matched in: 0 an exact file name, 1 a file-name prefix,
 * 2 a file-name substring, 3 a path substring.
 */
export interface DocMountLinkRankedMatch {
  id: string;
  fileId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  matchRank: 0 | 1 | 2 | 3;
}

/**
 * One link as the research kit's document scan sees it (`scanForResearch`):
 * its location, its content identity, and its text — the database document's
 * content, else the link's extracted text (an upload), else null (a
 * filesystem-backed file, read through the document core by the caller).
 */
export interface DocMountResearchRow {
  linkId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  fileId: string;
  fileType: string;
  fileSizeBytes: number;
  lastModified: string;
  text: string | null;
}

/** Whether link `l` is filed under one id: a tag is in its meta, a project among its subjects. */
const FILED_UNDER = {
  tag: `EXISTS (SELECT 1 FROM doc_mount_link_meta m, ${jsonItems('m.tags')} t WHERE m.linkId = l.id AND t.value = ?)`,
  project: `EXISTS (SELECT 1 FROM doc_mount_link_subjects s WHERE s.linkId = l.id AND s.subjectId = ?)`,
} as const;

export class DocMountFileLinksRepository extends AbstractDedicatedDbRepository<DocMountFileLink> {
  constructor() {
    super(docMountFileLinks, { acquireDb: requireMountIndexDb });
  }

  /**
   * Extra DDL, run once after the generated statements on first access.
   */
  protected override onTableEnsured(db: DatabaseType): void {
    // Align linkGroupId before anything reads the table — a missing column
    // presents as every document silently not existing. See the helper.
    ensureLinkGroupColumn(db);

    // Case-insensitive (mountPointId, relativePath) uniqueness: one file
    // per location, where `Notes.md` and `notes.md` are the same location
    // (all path lookups compare through `pathEquals`). Runs a repair scan
    // every init (catching out-of-band edits, and swapping out the legacy
    // case-sensitive index on older databases) before guaranteeing the
    // NOCASE index.
    ensureLinkNocaseUniqueIndex(db);
    db.exec(
      `CREATE INDEX IF NOT EXISTS "idx_${this.collectionName}_fileId" ` +
      `ON "${this.collectionName}" ("fileId")`
    );
    db.exec(
      `CREATE INDEX IF NOT EXISTS "idx_${this.collectionName}_mountPointId" ` +
      `ON "${this.collectionName}" ("mountPointId")`
    );
  }

  // ============================================================================
  // Abstract method implementations
  // ============================================================================

  /**
   * Insert a link row as given: the restore's replay of a backed-up link
   * (`lib/backup/restore/restore.ts`, step 22d). Ordinary writes go through the
   * `link*` writers below. A content row is content, not a file, so any
   * number of links may share one: two identical files in a folder-backed
   * store are two links on one `filesystem` row, and a restore brings both
   * back (#398).
   */
  async create(
    data: Omit<DocMountFileLink, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<DocMountFileLink> {
    logger.debug('Creating a doc-mount link row', {
      fileId: data.fileId,
      mountPointId: data.mountPointId,
      relativePath: data.relativePath,
      presetId: options?.id ?? null,
    });
    return this._create(data, options);
  }

  /**
   * Delete a link: {@link deleteWithGC} under the base class's name. There is
   * no bare row delete on this repository, so the inherited door cannot skip
   * `removeLinkTx` and leave the link's chunks, a hard-link group of one or
   * unreferenced content behind. Returns whether a link was removed.
   */
  async delete(id: string): Promise<boolean> {
    const { fileId } = await this.deleteWithGC(id);
    logger.debug('Deleted file link through the base delete', { linkId: id, removed: fileId !== null });
    return fileId !== null;
  }

  /**
   * Overwrite the three per-document policy columns for a link. Source of
   * truth is the document's markdown frontmatter, re-derived at index time;
   * callers (reindex / scanner) pass the freshly-parsed {@link LinkPolicyFlags}.
   * Stored as 0/1; the rest of the code sees booleans (see `coerceAllow`).
   */
  async updatePolicyFlags(linkId: string, policy: LinkPolicyFlags): Promise<void> {
    await this.withRawDb(
      undefined,
      async (db) => {
        db.prepare(
          `UPDATE doc_mount_file_links
             SET allowEmbed = ?, allowCharacterRead = ?, allowCharacterWrite = ?, updatedAt = ?
           WHERE id = ?`
        ).run(
          policy.allowEmbed ? 1 : 0,
          policy.allowCharacterRead ? 1 : 0,
          policy.allowCharacterWrite ? 1 : 0,
          new Date().toISOString(),
          linkId
        );
      },
      'Error updating document policy flags',
      { linkId },
      'write'
    );
  }

  /**
   * Write the caption of a link that has no blob of its own to go by (an SVG
   * kept as a document, a picture on disk), while it still holds the file
   * `fileId`: `docMountBlobs.updateDescription` for those. Product code writes a
   * caption through `writeCaption` (`lib/mount-index/link-caption.ts`). Null, with
   * nothing written, when the link is gone or holds another file by now.
   *
   * @throws when the caption could not be written
   */
  async updateDescription(
    linkId: string,
    fileId: string,
    description: string,
    rewriteRecord?: RewriteAlbumRecord,
  ): Promise<WrittenCaption | null> {
    return this.withRawDb(
      null,
      () => writeLinkCaption(linkId, fileId, description, rewriteRecord),
      'Error updating the caption of a link',
      { linkId, fileId },
      'write',
    );
  }

  /**
   * Take subjects (`doc_mount_link_subjects`, what was `files.linkedTo`) off a
   * link that stays: every subject, or only those in `subjectIds`. Refactor
   * 4.17 Phase 8: dissociating a file before a delete, and a delete that finds
   * only stale subjects, clear them here, since raw deletes from the mount
   * index stay in this repository. A link that is itself removed loses its
   * subjects in `removeLinkTx`. Tolerates a mount index with no subjects
   * table yet (nothing to remove). Returns how many went.
   */
  async removeSubjects(linkId: string, subjectIds?: readonly string[]): Promise<number> {
    if (!linkId) return 0;
    if (subjectIds && subjectIds.length === 0) return 0;
    const removed = await this.withRawDb(
      0,
      async (db) => {
        try {
          if (!subjectIds) {
            return db.prepare('DELETE FROM doc_mount_link_subjects WHERE linkId = ?').run(linkId).changes;
          }
          const list = sqlInList(Array.from(new Set(subjectIds)));
          return db
            .prepare(`DELETE FROM doc_mount_link_subjects WHERE linkId = ? AND subjectId IN ${list.sql}`)
            .run(linkId, ...list.params).changes;
        } catch (err) {
          if (!/no such table/i.test(getErrorMessage(err))) throw err;
          return 0;
        }
      },
      'Error removing link subjects',
      { linkId, subjects: subjectIds?.length ?? 'all' },
      'write'
    );
    logger.debug('Removed link subjects', { linkId, asked: subjectIds?.length ?? 'all', removed });
    return removed;
  }

  /**
   * The stores with a file that carries the id of a tag (in its meta) or of a project
   * (among its subjects). A file whose tags are damaged cannot be asked: it is passed
   * over, and logged.
   *
   * @throws when they cannot be read
   */
  async findStoresFiledUnder(kind: 'tag' | 'project', id: string): Promise<string[]> {
    return this.safeQuery(async () => {
      const db = await this.ensureRawDb();
      const rows = db.prepare(
        `SELECT DISTINCT l.mountPointId AS store FROM doc_mount_file_links l WHERE ${FILED_UNDER[kind]} ORDER BY store`,
      ).all(id) as Array<{ store: string }>;
      if (kind === 'tag') {
        const damaged = db.prepare(`SELECT linkId FROM doc_mount_link_meta WHERE tags IS NOT NULL AND NOT ${isJsonList('tags')}`).all() as Array<{ linkId: string }>;
        if (damaged.length > 0) {
          logger.warn('The tags of some files are damaged, so an id could not be looked for on them', { id, files: damaged.length, linkIds: damaged.slice(0, 10).map(({ linkId }) => linkId) });
        }
      }
      logger.debug('Read the stores with files filed under an id', { kind, id, stores: rows.length });
      return rows.map(({ store }) => store);
    }, 'Error finding the stores with files filed under an id', { kind, id });
  }

  /**
   * Take the id of a deleted tag or project off every file of one store that carries
   * it, in one statement; the files stay where they are. Answers how many files
   * carried it. Whether the store may be changed is the caller's to ask
   * (`takeIdOffFiles`, `lib/file-storage/deleted-ids.ts`).
   */
  async removeFiledUnder(kind: 'tag' | 'project', id: string, mountPointId: string): Promise<number> {
    const removed = await this.withRawDb(
      0,
      async (db) => {
        const ofStore = `IN (SELECT l.id FROM doc_mount_file_links l WHERE l.mountPointId = ? AND ${FILED_UNDER[kind]})`;
        return kind === 'project'
          ? db.prepare(`DELETE FROM doc_mount_link_subjects WHERE linkId ${ofStore} AND subjectId = ?`).run(mountPointId, id, id).changes
          : db.prepare(
            `UPDATE doc_mount_link_meta SET updatedAt = ?,
               tags = (SELECT json_group_array(t.value) FROM ${jsonItems('doc_mount_link_meta.tags')} t WHERE t.value <> ?)
             WHERE linkId ${ofStore}`,
          ).run(new Date().toISOString(), id, mountPointId, id).changes;
      },
      'Error taking an id off the files of a store',
      { kind, id, mountPointId },
      'write'
    );
    logger.debug('Took an id off the files of a store', { kind, id, mountPointId, removed });
    return removed;
  }

  /**
   * What is filed with a link beside its content and caption, or null when there is no such link.
   *
   * @throws when it cannot be read
   */
  async findFiling(linkId: string): Promise<LinkFiling | null> {
    return this.safeQuery(async () => {
      const filed = filingOfLink(await this.ensureRawDb(), linkId);
      logger.debug('Read what is filed with a link', { linkId, found: filed !== null, subjects: filed?.subjects.length });
      return filed;
    }, 'Error reading what is filed with a link', { linkId });
  }

  // ============================================================================
  // Joined-view query helpers — these are what most consumers call
  // ============================================================================

  /**
   * Fetch all link rows for a mount point with content fields joined in.
   */
  async findByMountPointId(mountPointId: string): Promise<DocMountFileLinkWithContent[]> {
    return this.safeQuery(
      async () => this.queryJoined('WHERE l.mountPointId = ?', [mountPointId]),
      'Error finding file links by mount point ID',
      { mountPointId },
      []
    );
  }

  /**
   * What every link of a store says about embedding, and the ids of the links
   * that cannot say it: the row is damaged, or its content row is missing. Such
   * a link costs itself and not the rest of the store. With `linkId`, of that
   * link only. Throws when they cannot be read.
   */
  async findEmbeddingFlagsWithUnread(
    mountPointId: string,
    { linkId }: { linkId?: string } = {},
  ): Promise<{ links: Array<{ id: string; relativePath: string; allowEmbed: boolean }>; unread: string[] }> {
    return this.safeQuery(
      async () => {
        const db = await this.ensureRawDb();
        const rows = db.prepare(
          `SELECT l.id, l.relativePath, l.allowEmbed, f.id AS contentId
             FROM doc_mount_file_links l LEFT JOIN doc_mount_files f ON f.id = l.fileId
            WHERE l.mountPointId = ?${linkId === undefined ? '' : ' AND l.id = ?'}`
        ).all(...(linkId === undefined ? [mountPointId] : [mountPointId, linkId])) as Array<{ id: string; relativePath: unknown; allowEmbed: unknown; contentId: string | null }>;
        const links: Array<{ id: string; relativePath: string; allowEmbed: boolean }> = [];
        const unread: string[] = [];
        for (const { id, relativePath, allowEmbed, contentId } of rows) {
          const isFlag = allowEmbed === null || typeof allowEmbed === 'number';
          if (contentId === null || typeof relativePath !== 'string' || !isFlag) unread.push(id);
          else links.push({ id, relativePath, allowEmbed: coerceAllow(allowEmbed) });
        }
        return { links, unread };
      },
      'Error reading what the links of a store say about embedding',
      { mountPointId, linkId },
    );
  }

  /**
   * Fetch a single link row for a (mountPointId, relativePath) with content
   * fields joined in. relativePath comparison is the store's NOCASE rule
   * (`pathEquals`), served by the unique NOCASE index.
   */
  async findByMountPointAndPath(
    mountPointId: string,
    relativePath: string
  ): Promise<DocMountFileLinkWithContent | null> {
    return this.safeQuery(
      async () => {
        const rows = await this.queryJoined(
          `WHERE l.mountPointId = ? AND ${pathEquals('l.relativePath')}`,
          [mountPointId, relativePath]
        );
        return rows[0] ?? null;
      },
      'Error finding file link by mount point and path',
      { mountPointId, relativePath },
      null
    );
  }

  /**
   * Find every link that references a single file (the inverse of the FK).
   * Useful for ref-counting and for displaying "this file appears in N
   * places" to the user.
   */
  async findByFileId(fileId: string): Promise<DocMountFileLinkWithContent[]> {
    return this.safeQuery(
      async () => this.queryJoined('WHERE l.fileId = ?', [fileId]),
      'Error finding file links by file ID',
      { fileId },
      []
    );
  }

  /**
   * Every link in one store whose content has one of these SHA-256 hashes.
   * The 4.17 reference settle asks it before filing a loose file, so bytes a
   * store already holds are aliased rather than written twice.
   */
  async findInStoreBySha256(mountPointId: string, sha256s: readonly string[]): Promise<DocMountFileLinkWithContent[]> {
    const hashes = Array.from(new Set(sha256s.filter(Boolean)));
    if (hashes.length === 0) return [];
    return this.safeQuery(
      async () => {
        const list = sqlInList(hashes);
        return this.queryJoined(`WHERE l.mountPointId = ? AND f.sha256 IN ${list.sql}`, [mountPointId, ...list.params]);
      },
      'Error finding a store\'s links by content hash',
      { mountPointId, hashes: hashes.length },
      []
    );
  }

  /**
   * Every link, in any store, whose content has this SHA-256 hash, oldest
   * first. The content lookup (#659): `findStoredFilesBySha256` asks it, and
   * through that the chat-upload and image-upload dedupe.
   */
  async findBySha256(sha256: string): Promise<DocMountFileLinkWithContent[]> {
    if (!sha256) return [];
    return this.safeQuery(
      async () => this.queryJoined('WHERE f.sha256 = ? ORDER BY l.createdAt, l.id', [sha256]),
      'Error finding links by content hash',
      { sha256 },
      []
    );
  }

  /**
   * Find one link by its primary key, joined with content fields.
   */
  async findByIdWithContent(id: string): Promise<DocMountFileLinkWithContent | null> {
    return this.safeQuery(
      async () => {
        const rows = await this.queryJoined('WHERE l.id = ?', [id]);
        return rows[0] ?? null;
      },
      'Error finding file link by id',
      { id },
      null
    );
  }

  /**
   * The door for a link whose `chunkCount` was not written with its chunks: a
   * link that claims more chunks than it has is put at none, so that the next
   * pass over it makes them all again. Every pass trusts the count, and every
   * other writer changes it with the rows ({@link resetLinkChunksTx}), so this is
   * asked where rows come in as they were stored elsewhere (a restore), and once
   * at each start, for what an earlier version left. A write that is cut off
   * between a link and its chunks is healed the same way.
   *
   * Every store, in one statement. Throws when the index cannot be written.
   *
   * @returns how many links were put at none
   */
  async settleChunkCounts(): Promise<number> {
    return this.safeWrite(
      async () => {
        const db = requireMountIndexDb();
        // A table that has not been made yet holds no chunks.
        const held = tableExists(db, 'doc_mount_chunks')
          ? '(SELECT COUNT(*) FROM doc_mount_chunks c WHERE c.linkId = doc_mount_file_links.id)'
          : '0';
        const { changes } = db
          .prepare(`UPDATE doc_mount_file_links SET chunkCount = 0 WHERE chunkCount > 0 AND chunkCount > ${held}`)
          .run();
        logger.debug('Checked what links say of their chunks', { putAtNone: changes });
        return changes;
      },
      'Error checking what links say of their chunks',
    );
  }

  /**
   * The links, in every store that is switched on, that hold extracted text and
   * have no chunks, so that search cannot find them, each with where its bytes
   * are kept. Which of them a scan sees to, and how the rest are chunked, is the
   * caller's to say
   * (`lib/mount-index/backfill-upload-blob-text.ts`).
   */
  async listTextWithoutChunks(): Promise<LinkWithoutChunks[]> {
    return this.safeQuery(
      async () => {
        const rows = requireMountIndexDb()
          .prepare(
            `SELECT l.id, l.mountPointId, l.relativePath, f.source
               FROM doc_mount_file_links l
               JOIN doc_mount_files f ON f.id = l.fileId
               JOIN doc_mount_points m ON m.id = l.mountPointId
              WHERE m.enabled = 1 AND l.extractionStatus = 'converted' AND l.chunkCount = 0
                AND TRIM(COALESCE(l.extractedText, '')) <> ''
              ORDER BY l.mountPointId, l.relativePath`,
          )
          .all() as LinkWithoutChunks[];
        logger.debug('Listed the links with extracted text and no chunks', { count: rows.length });
        return rows;
      },
      'Error listing the links with extracted text and no chunks',
      {},
      [],
    );
  }

  /**
   * Batched variant of {@link findByIdWithContent}. Returns one query result
   * per unique id — duplicates and missing ids are squashed. Used by the
   * chat-list enrichment hot path so we don't fan out per-character avatar
   * lookups across hundreds of chats.
   */
  async findByIdsWithContent(ids: string[]): Promise<DocMountFileLinkWithContent[]> {
    if (ids.length === 0) return [];
    const unique = Array.from(new Set(ids));
    return this.safeQuery(
      async () => {
        const list = sqlInList(unique);
        return this.queryJoined(`WHERE l.id IN ${list.sql}`, list.params);
      },
      'Error finding file links by ids',
      { count: unique.length },
      []
    );
  }

  /**
   * {@link findByIdsWithContent}, or a throw when the links cannot be read:
   * for a caller that must not mistake "could not be read" for "none" (an
   * export, a delete, a sweep).
   *
   * @throws whatever opening the database or the query threw
   */
  async findByIdsWithContentOrThrow(ids: string[]): Promise<DocMountFileLinkWithContent[]> {
    if (ids.length === 0) return [];
    const unique = Array.from(new Set(ids));
    return this.safeQuery(
      async () => {
        const list = sqlInList(unique);
        const links = await this.queryJoined(`WHERE l.id IN ${list.sql}`, list.params);
        logger.debug('Read file links by ids (strict)', { requested: unique.length, found: links.length });
        return links;
      },
      'Error finding file links by ids (strict)',
      { count: unique.length },
    );
  }

  /**
   * Substring-search link rows by file name or relative path across a set of
   * mount points. Powers the global search bar's Documents chip
   * ({@link ../../mount-index/document-text-search}); the companion
   * content search lives on the chunks repository.
   *
   * Scoped to {@link EDITABLE_TEXT_FILE_TYPES} — the search surface only
   * offers documents Document Mode can actually open, so PDFs, DOCX and
   * blobs are out. Matching is case-insensitive via `LOWER()` (SQLite's bare
   * `LIKE` only folds ASCII), and `%`/`_` in the user's query are escaped so
   * they match literally.
   */
  async searchByNameOrPath(
    query: string,
    mountPointIds: string[],
    limit: number
  ): Promise<DocMountLinkTextMatch[]> {
    if (mountPointIds.length === 0 || query.length === 0) return [];
    return this.withRawDb(
      [],
      async (db) => {
        const placeholders = mountPointIds.map(() => '?').join(',');
        const typePlaceholders = EDITABLE_TEXT_FILE_TYPES.map(() => '?').join(',');
        const pattern = likeContainsPattern(query);

        const rows = db.prepare(
          `SELECT l.id, l.mountPointId, l.relativePath, l.fileName, l.updatedAt
             FROM doc_mount_file_links l
             JOIN doc_mount_files f ON f.id = l.fileId
            WHERE l.mountPointId IN (${placeholders})
              AND f.fileType IN (${typePlaceholders})
              AND (LOWER(l.fileName) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'
                OR LOWER(l.relativePath) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}')
            ORDER BY l.updatedAt DESC
            LIMIT ?`
        ).all(
          ...mountPointIds,
          ...EDITABLE_TEXT_FILE_TYPES,
          pattern,
          pattern,
          limit
        ) as DocMountLinkTextMatch[];

        return rows;
      },
      'Error searching file links by name or path',
      { mountPointIdCount: mountPointIds.length, queryLength: query.length }
    );
  }

  /**
   * Rank link rows by how well their file name or relative path matches a
   * typed fragment, across a set of mount points. Powers the composer's `#`
   * document menu ({@link ../../mount-index/document-file-search}).
   *
   * Unlike {@link searchByNameOrPath} this is not scoped by file type (the
   * operator may point at any file in a store) and it orders by match
   * strength, not recency, with the limit applied after the ordering: an
   * exact file name, then a file-name prefix, then a file-name substring,
   * then a path substring. Ties go to the shorter path, then alphabetically.
   * Matching is case-insensitive via `LOWER()`; `%`/`_` in the query match
   * literally.
   */
  async searchFilesRanked(
    query: string,
    mountPointIds: string[],
    limit: number
  ): Promise<DocMountLinkRankedMatch[]> {
    if (mountPointIds.length === 0 || query.length === 0) return [];
    return this.withRawDb(
      [],
      async (db) => {
        const placeholders = mountPointIds.map(() => '?').join(',');
        const exact = query.toLowerCase();
        const literal = escapeLikeLiteral(exact);
        const prefix = `${literal}%`;
        const contains = `%${literal}%`;

        const rows = db.prepare(
          `SELECT l.id, l.fileId, l.mountPointId, l.relativePath, l.fileName,
                  CASE
                    WHEN LOWER(l.fileName) = ? THEN 0
                    WHEN LOWER(l.fileName) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}' THEN 1
                    WHEN LOWER(l.fileName) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}' THEN 2
                    ELSE 3
                  END AS matchRank
             FROM doc_mount_file_links l
            WHERE l.mountPointId IN (${placeholders})
              AND (LOWER(l.fileName) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}'
                OR LOWER(l.relativePath) LIKE ? ESCAPE '${LIKE_ESCAPE_CHAR}')
            ORDER BY matchRank ASC, LENGTH(l.relativePath) ASC, LOWER(l.relativePath) ASC, l.id ASC
            LIMIT ?`
        ).all(
          exact,
          prefix,
          contains,
          ...mountPointIds,
          contains,
          contains,
          limit
        ) as DocMountLinkRankedMatch[];

        return rows;
      },
      'Error ranking file links by name or path',
      { mountPointIdCount: mountPointIds.length, queryLength: query.length }
    );
  }

  /**
   * The research kit's document scan (`lib/research/documents.ts`): every link
   * in `mountPointIds` with its text, in one query. Text comes from the
   * database document (`doc_mount_documents.content`) or, for an upload, the
   * link's `extractedText`; a filesystem-backed file comes back with `text:
   * null`. `modifiedSince` (ISO) bounds `lastModified`. Matching, ranking and
   * snippets happen in JavaScript on these rows — a whole year-old instance's
   * text is a few megabytes and scans in milliseconds. When that stops being
   * true (research kit §5.3: 200 MB of text, or a p95 over 300 ms) the scan is
   * replaced by an FTS index with the same contract.
   */
  async scanForResearch(
    mountPointIds: string[],
    opts: { modifiedSince?: string; withText: boolean }
  ): Promise<DocMountResearchRow[]> {
    if (mountPointIds.length === 0) return [];
    return this.withRawDb(
      [],
      async (db) => {
        const placeholders = mountPointIds.map(() => '?').join(',');
        const textColumn = opts.withText ? 'COALESCE(d.content, l.extractedText)' : 'NULL';
        const params: unknown[] = [...mountPointIds];
        let since = '';
        if (opts.modifiedSince) {
          since = ' AND l.lastModified >= ?';
          params.push(opts.modifiedSince);
        }
        const rows = db.prepare(
          `SELECT l.id AS linkId, l.mountPointId, l.relativePath, l.fileName, l.fileId,
                  f.fileType, f.fileSizeBytes, l.lastModified, ${textColumn} AS text
             FROM doc_mount_file_links l
             JOIN doc_mount_files f ON f.id = l.fileId
             LEFT JOIN doc_mount_documents d ON d.fileId = l.fileId
            WHERE l.mountPointId IN (${placeholders})${since}`
        ).all(...params) as DocMountResearchRow[];
        // The location's own type, as every joined read reports it (#398).
        return rows.map(row => ({ ...row, fileType: locationFileType(row.relativePath, row.fileType as FileType) }));
      },
      'Error scanning file links for research',
      { mountPointIdCount: mountPointIds.length, withText: opts.withText }
    );
  }

  // ============================================================================
  // Deliberate hard-link groups
  // ============================================================================

  /**
   * Enrol two links in the same hard-link group, so a write through either one
   * repoints both (see {@link fanOutGroupFileId}). Reuses the source's existing
   * group when it already has one, so linking a third location to an
   * already-linked file extends the group rather than splitting it.
   *
   * For links that exist: two names of one file on disk, and an import's. A hard
   * link between database-backed stores is made and bound at once, by
   * {@link addLinkAt}. A copy is in no group: one that happens to share a content
   * row through sha dedup must still fork on the next write.
   *
   * A member with no policy of its own is closed at once by what the text says
   * for the group's Markdown names ({@link closeGroupMembersByText}).
   *
   * @returns the group id both links now carry, or null if either link is gone,
   *   or both are one link that is in no group: the two are then no hard link, and
   *   the caller has to say so
   * @throws when the write failed; neither link has then changed
   */
  async bindLinkGroup(sourceLinkId: string, destLinkId: string): Promise<string | null> {
    return this.withRawDb(
      null,
      () => {
        const groupId = unitOfWork('mountIndex', 'Hard-link group', ({ db }) =>
          bindLinkGroupTx(db, sourceLinkId, destLinkId, new Date().toISOString()));
        if (groupId) {
          logger.debug('Bound links into hard-link group', { sourceLinkId, destLinkId, groupId });
        }
        return groupId;
      },
      'Error binding hard-link group',
      { sourceLinkId, destLinkId },
      'write',
    );
  }

  /**
   * Where a write of other bytes at a path would also change the file's other
   * name in a store that takes no write, or null. {@link fanOutGroupFileId} asks
   * the same inside a write; this is for the job child, whose writes are only
   * buffered.
   */
  async findShutStoreOfHardLink(mountPointId: string, relativePath: string, sha256: string): Promise<ShutHardLink | null> {
    const db = await this.ensureRawDb();
    const link = findLinkAtPath(db, mountPointId, relativePath);
    if (!link?.linkGroupId) return null;
    const members = otherGroupMembers(db, link.linkGroupId, link.id);
    return findShutMember(members, storesAmong(db, members.map(member => member.mountPointId)), mountPointId, sha256);
  }

  /**
   * Every link in a hard-link group, joined with content fields. Used to
   * re-chunk the siblings a write just repointed.
   */
  async findByLinkGroupId(linkGroupId: string): Promise<DocMountFileLinkWithContent[]> {
    return this.safeQuery(
      async () => this.queryJoined('WHERE l.linkGroupId = ?', [linkGroupId]),
      'Error finding file links by link group ID',
      { linkGroupId },
      []
    );
  }

  /**
   * A store browser's listing: every link in a mount joined with its content
   * fields, WITHOUT `extractedText` (the heavy column — a browser fetches it
   * per file), and with `linkCount`, the number of links anywhere sharing the
   * link's content row.
   */
  async listForBrowser(mountPointId: string): Promise<DocMountBrowserEntry[]> {
    return this.withRawDb(
      [],
      (db) => {
        // The link's meta rides in the same query (refactor 4.17 Phase 8); a
        // mount index whose meta table is not made yet lists every row with
        // none.
        const withMeta = tableExists(db, 'doc_mount_link_meta');
        const metaColumns = withMeta
          ? `, m.linkId AS metaLinkId, m.category AS metaCategory, m.source AS metaSource,
              m.width AS metaWidth, m.height AS metaHeight, m.generationModeration AS metaGenerationModeration,
              m.tags AS metaTags, m.generationKey AS metaGenerationKey`
          : '';
        const metaJoin = withMeta ? 'LEFT JOIN doc_mount_link_meta m ON m.linkId = l.id' : '';
        const rows = db.prepare(`
          SELECT ${LINK_FILE_COLUMNS_WITHOUT_TEXT},
            (SELECT COUNT(*) FROM doc_mount_file_links s WHERE s.fileId = l.fileId) AS linkCount
            ${metaColumns}
          ${LINK_FILE_FROM}
          ${metaJoin}
          WHERE l.mountPointId = ?
        `).all(mountPointId) as Array<Record<string, unknown>>;
        logger.debug('Listed file links for browser', {
          mountPointId,
          count: rows.length,
          withMeta: rows.filter(row => row.metaLinkId != null).length,
          metaTable: withMeta,
        });
        return resolveLinkSources(db, rows.map((row): DocMountBrowserEntry => {
          const { extractedText: _extractedText, ...entry } = mapLinkFileRow(row);
          return {
            ...entry,
            linkGroupId: entry.linkGroupId ?? null,
            linkCount: Number(row.linkCount) || 1,
            meta: browserMetaOf(row),
          };
        }));
      },
      'Error listing file links for browser',
      { mountPointId },
    );
  }

  /**
   * Take a link out of its hard-link group. The link keeps its content row
   * (so it reads exactly as before), and the next write through it forks a
   * row of its own, as an ungrouped dedup share does. A group left with one
   * member is dissolved, as `deleteWithGC` does. Returns the group the link
   * left, or null when it was in none (or is gone). Throws when it could not be
   * taken out.
   */
  async clearLinkGroup(linkId: string): Promise<{ groupId: string | null; dissolved: boolean }> {
    return this.withRawDb(
      { groupId: null, dissolved: false },
      () => {
        const result = unitOfWork('mountIndex', 'Hard-link group leave', ({ db }) =>
          leaveLinkGroupTx(db, linkId, new Date().toISOString()) ?? { groupId: null, dissolved: false });
        logger.debug('Cleared hard-link group from link', { linkId, ...result });
        return result;
      },
      'Error clearing hard-link group',
      { linkId },
      'write',
    );
  }

  // ============================================================================
  // Timestamps
  // ============================================================================

  /**
   * Set a link's per-location timestamps without touching its content.
   *
   * The mirror half of `lastModified` / `createdAt` on the two `link*Content`
   * writers: a document-store sync that finds both sides byte-identical but
   * differently dated copies the winner's clock across rather than the bytes.
   * `updatedAt` is the row's own audit column and always moves to now — it is
   * not the file's mtime.
   *
   * Returns false when no such link exists (or nothing was asked for), and
   * throws when they could not be set.
   */
  async setLinkTimestamps(
    linkId: string,
    times: { lastModified?: string; createdAt?: string }
  ): Promise<boolean> {
    return this.withRawDb(
      false,
      async (db) => {
        const sets: string[] = [];
        const values: unknown[] = [];
        if (times.lastModified !== undefined) {
          sets.push('lastModified = ?');
          values.push(times.lastModified);
        }
        if (times.createdAt !== undefined) {
          sets.push('createdAt = ?');
          values.push(times.createdAt);
        }
        if (sets.length === 0) return false;

        sets.push('updatedAt = ?');
        values.push(new Date().toISOString(), linkId);

        const result = db.prepare(
          `UPDATE doc_mount_file_links SET ${sets.join(', ')} WHERE id = ?`
        ).run(...values as never[]);
        return result.changes > 0;
      },
      'Error setting file link timestamps',
      { linkId },
      'write',
    );
  }

  // ============================================================================
  // Moving a link
  // ============================================================================

  /**
   * Move a link to another location: the one way a link changes store. The
   * link row and its chunks' denormalised `mountPointId` change in one
   * transaction, so a chunk is never filed under a store its link has left
   * (both searches select chunks by that column, and emptying a store drops
   * the chunks filed under it). Once the move has committed, both stores'
   * cached chunks are dropped; a rename inside one store changes nothing the
   * cache holds.
   *
   * The destination must be free: a taken path fails on the unique
   * `(mountPointId, relativePath NOCASE)` index and nothing moves. The link
   * keeps its id, content row, hard-link group and `lastModified`.
   *
   * The folder row comes from the destination path, made if it is missing, as
   * for the content writers; `dest.folderId` is not stored. A move replayed from
   * the job child may name a folder that is gone by now (#1110).
   *
   * `origin` changes nothing here; see {@link MovedFileOrigin}.
   *
   * With `onlyIf` the link moves only while it is as it was read: one that has
   * been saved, captioned, tagged, filed or moved since stays, as though it were not there.
   *
   * Returns the moved link, or null when there is no such link.
   */
  async moveLink(
    linkId: string,
    dest: LinkLocation,
    origin?: MovedFileOrigin,
    onlyIf?: ReadOfLinkAt,
  ): Promise<DocMountFileLinkWithContent | null> {
    if (!dest.relativePath || !dest.fileName) {
      throw new Error(`moveLink: a destination needs a path and a file name (link ${linkId})`);
    }
    await this.ensureRawDb();

    const moved = await this.safeWrite(
      async () => unitOfWork('mountIndex', 'File link move', ({ db }) => {
        const before = db.prepare(
          'SELECT mountPointId, relativePath FROM doc_mount_file_links WHERE id = ?'
        ).get(linkId) as { mountPointId: string; relativePath: string } | undefined;
        if (!before || (onlyIf && !isAsRead(db, linkId, onlyIf))) return null;

        const now = new Date().toISOString();
        const { folderId } = ensureLinkFolderId(db, dest.mountPointId, dest.relativePath, now);
        if (folderId !== dest.folderId) {
          logger.debug('moveLink: caller folderId disagrees with relativePath; using derived', {
            linkId,
            toRelativePath: dest.relativePath,
            callerFolderId: dest.folderId,
            derivedFolderId: folderId,
          });
        }
        db.prepare(
          `UPDATE doc_mount_file_links
              SET mountPointId = ?, relativePath = ?, fileName = ?, folderId = ?, updatedAt = ?
            WHERE id = ?`
        ).run(dest.mountPointId, dest.relativePath, dest.fileName, folderId, now, linkId);

        // The policy follows the path: into `Disguises/` closes the file, out
        // of it re-derives the flags from what the file says.
        const repoliced = rederivePolicyForMove(db, linkId, before.relativePath, dest.relativePath);

        // The chunks table is minted lazily; a store nothing has chunked yet
        // has none to move.
        const chunks = tableExists(db, 'doc_mount_chunks')
          ? db.prepare(
              'UPDATE doc_mount_chunks SET mountPointId = ? WHERE linkId = ? AND mountPointId <> ?'
            ).run(dest.mountPointId, linkId, dest.mountPointId).changes
          : 0;
        return { fromMountPointId: before.mountPointId, chunks, repoliced };
      }),
      'Error moving file link',
      { linkId, toMountPointId: dest.mountPointId, toRelativePath: dest.relativePath },
    );

    if (!moved) {
      logger.debug('moveLink: no such link', { linkId, from: origin?.relativePath });
      return null;
    }
    if (moved.fromMountPointId !== dest.mountPointId) {
      invalidateMountPoint(moved.fromMountPointId);
      invalidateMountPoint(dest.mountPointId);
    }
    logger.debug('Moved file link', {
      linkId,
      fromMountPointId: moved.fromMountPointId,
      toMountPointId: dest.mountPointId,
      toRelativePath: dest.relativePath,
      chunksRefiled: moved.chunks,
      policyRederived: moved.repoliced,
    });
    return this.findByIdWithContent(linkId);
  }

  /**
   * Move a folder inside a database store with all that is below it: its row,
   * the folder rows and the links, and the folders its new place needs, in one
   * unit of work. It is all at the new path, or all as it was (S8.P11).
   *
   * What it moves, and whether there is room, is read inside the unit, once, so
   * nothing can come to the destination or into the folder in between. The rows
   * keep their ids and all else they hold; a link gets its folder's row, made if
   * it was missing. The unit cannot give the thread away, so it reads nothing
   * for a file: a file keeps its name, so only a move into or out of
   * `Disguises/` can change its policy, and only for that is a text read.
   *
   * It says nothing to anybody: the caller sends the events once it has
   * returned. Parent only. In the job child `moveDatabaseFolder` buffers the
   * single moves, which the parent applies with the rest of the job's writes.
   *
   * @returns the files that moved, or why nothing did
   * @throws RepositoryReadError when the folder could not be listed, and the
   *   write's error when it could not be moved; nothing has moved then
   */
  async moveFolderTree(mountPointId: string, from: string, to: string): Promise<FolderTreeMove> {
    if (!from || !to) throw new Error('moveFolderTree: the root of a store is not a folder that moves');
    await this.ensureRawDb();

    const outcome = await this.safeWrite(
      async () => unitOfWork('mountIndex', 'Folder move', ({ db }): FolderTreeMove => {
        let listing: FolderTreeListing;
        try {
          listing = listForFolderMove(db, mountPointId, from, to);
        } catch (cause) {
          throw loggedUnreadable(
            new RepositoryReadError(this.collectionName, 'Error listing a folder that is to move', { cause }),
            'A folder could not be listed; it does not move', { mountPointId },
          );
        }
        const source = listing.folders.find((folder) => folder.path === from) ?? listing.folders.find((folder) => sameStorePath(folder.path, from));
        if (!source) return { refused: 'no-folder' };
        const refusal = folderMoveRefusal(listing, source, to);
        if (refusal) return refusal;

        const now = new Date().toISOString();
        const { folderId: parentId, canonicalDir } = ensureLinkFolderId(db, mountPointId, to, now);
        const name = posixPath.basename(to);
        const path = canonicalDir ? `${canonicalDir}/${name}` : name;
        const rebase = (at: string) => `${path}${at.slice(source.path.length)}`;

        // Shallowest first: when a folder goes to the path of the one above it,
        // a row frees the path that a deeper one is to have.
        db.prepare('UPDATE doc_mount_folders SET parentId = ?, name = ?, path = ?, updatedAt = ? WHERE id = ?')
          .run(parentId, name, path, now, source.id);
        const moveFolder = db.prepare('UPDATE doc_mount_folders SET path = ?, updatedAt = ? WHERE id = ?');
        const folderIdAt = new Map<string, string | null>([[foldStorePath(path), source.id]]);
        for (const folder of listing.folders) {
          if (!isInsideStoreFolder(folder.path, source.path)) continue;
          moveFolder.run(rebase(folder.path), now, folder.id);
          folderIdAt.set(foldStorePath(rebase(folder.path)), folder.id);
        }

        const moveFile = db.prepare(
          'UPDATE doc_mount_file_links SET relativePath = ?, fileName = ?, folderId = ?, updatedAt = ? WHERE id = ?'
        );
        const moved: MovedTreeFile[] = [];
        for (const link of listing.links) {
          if (!isInsideStoreFolder(link.relativePath, source.path)) continue;
          const at = rebase(link.relativePath);
          const dir = foldStorePath(posixPath.dirname(at));
          if (!folderIdAt.has(dir)) folderIdAt.set(dir, ensureLinkFolderId(db, mountPointId, at, now).folderId);
          moveFile.run(at, posixPath.basename(at), folderIdAt.get(dir) ?? null, now, link.id);
          if (isUnderDisguisesFolder(link.relativePath) || isUnderDisguisesFolder(at)) {
            rederivePolicyForMove(db, link.id, link.relativePath, at);
          }
          moved.push({ from: link.relativePath, to: at, fileType: link.fileType });
        }
        return { moved, folders: folderIdAt.size, path };
      }),
      'Error moving a folder',
      { mountPointId, from, to },
    );

    logger.debug('refused' in outcome ? 'moveFolderTree: refused; nothing moved' : 'Moved a folder with all that is in it', {
      mountPointId,
      ...('refused' in outcome ? { refused: outcome.refused } : { folders: outcome.folders, files: outcome.moved.length }),
    });
    return outcome;
  }

  // ============================================================================
  // A second link to the same content
  // ============================================================================

  /**
   * Add a link at another location that shares `sourceLinkId`'s content row:
   * the store half of a copy or a hard link between database-backed stores.
   *
   * The new link carries everything the source link knows about the file:
   * its caption, its extracted text and conversion state, its descriptive
   * meta (`doc_mount_link_meta`, less `generationKey`; never its subjects),
   * and above all its three policy flags. A copy of a document its author hid from characters
   * (`character_read: false`) is hidden too; minted with the column defaults
   * it was readable, writable and embeddable until something re-read its
   * frontmatter, and for a file with no frontmatter that was never.
   *
   * It carries no chunks (they are keyed by link); the caller chunks it.
   * `lastModified` is the source's: the bytes have not changed. With
   * `bindGroup` it is a hard link: the two links are in one group. Without, it
   * is a copy, in no group.
   *
   * All of it is one unit, the folder rows of the new path (from the path, as
   * for {@link moveLink}), the flags the new path asks for and the group
   * included. So the new link is there whole, or nothing was made (S8.P10).
   *
   * @returns the new link's id; null when there is no such source link; or
   *   `{ pathTaken: true }` when another file has the destination, in any casing
   * @throws when it could not be written
   */
  async addLinkAt(
    sourceLinkId: string,
    dest: LinkLocation,
    { bindGroup = false }: { bindGroup?: boolean } = {},
  ): Promise<string | null | PathTaken> {
    if (!dest.relativePath || !dest.fileName) {
      throw new Error(`addLinkAt: a destination needs a path and a file name (link ${sourceLinkId})`);
    }
    await this.ensureRawDb();
    const linkId = randomUUID();
    const now = new Date().toISOString();
    const where = { sourceLinkId, toMountPointId: dest.mountPointId, toRelativePath: dest.relativePath, bindGroup };

    const added = await this.safeWrite(
      async () => {
        try {
          return unitOfWork('mountIndex', 'File link copy', ({ db }) => {
            const source = db.prepare('SELECT relativePath FROM doc_mount_file_links WHERE id = ?')
              .get(sourceLinkId) as { relativePath: string } | undefined;
            if (!source) return null;
            if (findLinkAtPath(db, dest.mountPointId, dest.relativePath)) return { pathTaken: true as const };

            const { folderId } = ensureLinkFolderId(db, dest.mountPointId, dest.relativePath, now);
            db.prepare(
              `INSERT INTO doc_mount_file_links (
                 id, fileId, mountPointId, relativePath, fileName, folderId,
                 originalFileName, originalMimeType, description, descriptionUpdatedAt,
                 conversionStatus, conversionError, plainTextLength,
                 extractedText, extractedTextSha256, extractionStatus, extractionError,
                 chunkCount, allowEmbed, allowCharacterRead, allowCharacterWrite,
                 lastModified, createdAt, updatedAt
               )
               SELECT ?, fileId, ?, ?, ?, ?,
                      originalFileName, originalMimeType, description, descriptionUpdatedAt,
                      conversionStatus, NULLIF(conversionError, ?), plainTextLength,
                      extractedText, extractedTextSha256, extractionStatus, extractionError,
                      0, allowEmbed, allowCharacterRead, allowCharacterWrite,
                      lastModified, ?, ?
                 FROM doc_mount_file_links
                WHERE id = ?`
            ).run(linkId, dest.mountPointId, dest.relativePath, dest.fileName, folderId, MOVED_BY_CONVERSION, now, now, sourceLinkId);
            // The descriptive meta travels with the copy (refactor 4.17 Phase 7):
            // not `generationKey` (a roll is one link) and not the subjects (a
            // copy filed in an album is not the chat's attachment). A mount
            // index with no meta table yet has none to copy.
            const metaCopied = tableExists(db, 'doc_mount_link_meta')
              ? db.prepare(DOC_MOUNT_LINK_META_COPY_SQL).run(linkId, now, now, sourceLinkId).changes
              : 0;
            // The copy carries the source's flags; its own path may say otherwise
            // (a copy into `Disguises/` is closed, one out of it re-derives).
            rederivePolicyForMove(db, linkId, source.relativePath, dest.relativePath);
            const groupId = bindGroup ? bindLinkGroupTx(db, sourceLinkId, linkId, now) : null;
            if (bindGroup && groupId === null) throw new PathGoneRollback();
            return { metaCopied: metaCopied > 0, groupId };
          });
        } catch (error) {
          if (error instanceof PathGoneRollback) return null;
          throw error;
        }
      },
      'Error adding a link to existing content',
      where,
    );

    if (added === null) {
      logger.debug('addLinkAt: no such source link; nothing added', where);
      return null;
    }
    if (added.pathTaken) {
      logger.debug('addLinkAt: another file has the path; nothing added', where);
      return { pathTaken: true };
    }
    logger.debug('Added a link to existing content', { ...where, linkId, ...added });
    return linkId;
  }

  // ============================================================================
  // Deletion with garbage-collection of the underlying file
  // ============================================================================

  /**
   * Delete a link and everything hanging from it ({@link removeLinkTx}: its
   * chunks, a group of one, the content row when this was its last link) in
   * one transaction, then drop the mount's cached chunks. Nothing here relies
   * on a foreign-key cascade.
   *
   * Returns the fileId of the deleted link (so callers can react), and a
   * boolean indicating whether the underlying file was garbage-collected.
   * A null fileId means that there was no such link. A delete that fails throws,
   * and nothing has then gone; a buffered one fails the batch it is replayed in.
   *
   * `origin` changes nothing here; see {@link RemovedFileOrigin}.
   *
   * With `onlyIf`, a link that holds other bytes or another caption by now, or is
   * at another path or in another store, is kept and the answer is `changed`,
   * checked inside the delete's transaction. It is an answer
   * and not an error, so a delete that is refused cannot fail the batch of the
   * job that buffered it.
   *
   * `forGoneFile` is for a caller that found no file on disk at the link's path.
   * That says nothing of an upload whose bytes are in the database, so for one it
   * throws a {@link HeldUploadError} and nothing is deleted.
   */
  async deleteWithGC(
    linkId: string,
    origin?: RemovedFileOrigin,
    { onlyIf, forGoneFile = false }: { onlyIf?: ReadOfLinkAt; forGoneFile?: boolean } = {},
  ): Promise<DeletedLink> {
    let heldAt: string | null = null;
    const deleted = await this.withRawDb<DeletedLink>(
      { fileId: null, fileGC: false },
      async () => {
        const removed = unitOfWork('mountIndex', 'File link delete', ({ db }) => {
          if (onlyIf) {
            const stands = db.prepare('SELECT 1 FROM doc_mount_file_links WHERE id = ?').get(linkId) !== undefined;
            if (stands && !isAsRead(db, linkId, onlyIf)) return 'changed' as const;
          }
          if (forGoneFile) {
            const held = db.prepare(
              `SELECT l.relativePath FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId
                WHERE l.id = ? AND f.source = 'database'`,
            ).get(linkId) as { relativePath: string } | undefined;
            if (held) {
              heldAt = held.relativePath;
              return null;
            }
          }
          return removeLinkTx(db, linkId);
        });
        if (removed === 'changed') {
          logger.debug('deleteWithGC: the file, its caption or its place changed after it was read; kept', { linkId });
          return { fileId: null, fileGC: false, changed: true };
        }
        if (heldAt !== null) {
          logger.debug('deleteWithGC: no file on disk, but the bytes are in the database; kept', { linkId, relativePath: heldAt });
          return { fileId: null, fileGC: false };
        }
        if (!removed) {
          logger.debug('deleteWithGC: no such link', { linkId, deletedBy: origin?.deletedBy?.kind });
          return { fileId: null, fileGC: false };
        }
        invalidateMountPoint(removed.mountPointId);
        return { fileId: removed.fileId, fileGC: removed.fileCollected };
      },
      'Error deleting file link with GC',
      { linkId },
      'write',
    );
    if (heldAt !== null) throw new HeldUploadError(heldAt);
    return deleted;
  }

  // ============================================================================
  // High-level writers (file + link + bytes in one transaction)
  // ============================================================================

  /**
   * Write a binary asset into a database-backed mount as a hard-linkable
   * resource. Dedups by sha256: if another link already references the
   * same bytes, the existing file row is reused (and its blob is preserved
   * — no rewrite). Otherwise a new file + blob is minted.
   *
   * The link row carries the per-mount metadata (relativePath, fileName,
   * folderId, description) and per-consumer extraction state. A second
   * caller hard-linking the same bytes into another mount gets a fresh
   * link row pointing at the same fileId.
   *
   * With neither precondition a file at the path is written over, whatever it
   * is. With `createOnly`, a path that any file holds is answered
   * `{ pathTaken: true }`; with `expectedMtime`, a path whose link has changed
   * since is answered `{ mtimeConflict: true }`. Nothing is then written. Both
   * are checked inside the write's own transaction, after the image has been
   * converted, as {@link linkDocumentContent} checks them. A path that holds
   * nothing is written whatever `expectedMtime` says.
   *
   * With `onto`, the bytes replace the file that link is, and the link keeps its
   * id, whatever `relativePath` says: when that is another path than the link's
   * own, the link moves there in the same transaction, if no other file has it
   * (`{ pathTaken: true }`). A link that was deleted, renamed or moved since it
   * was read is answered `{ pathGone: true }`. A replaced file is another file, so
   * unlike an overwrite of its path this takes away all that described the old
   * bytes, on the link and on its hard links: caption, extracted text, chunks,
   * dimensions and generation record ({@link refileReplacedLinkTx}). A file that
   * is closed to characters stays closed, unless the new text is one that says.
   *
   * With `mintNewLink`, a file at the path is replaced by a new one: the link
   * there goes with all that hangs from it, and the bytes get a link of their
   * own, with `linkMeta`, in the one transaction. A write that fails leaves the
   * old file as it was. It is for a caller whose readers tell the new file from
   * the old one by its id (the main portrait); hard links of the old one keep the
   * old bytes. A file closed to characters stays closed here too.
   */
  async linkBlobContent(rawInput: LinkBlobInput & NewLinkWrite & { createOnly?: undefined; expectedMtime?: undefined; onto?: undefined }): Promise<LinkedBlob>;
  async linkBlobContent(rawInput: LinkBlobInput & { onto: ReplacedLink }): Promise<LinkedBlob | PathTaken | PathGone>;
  async linkBlobContent(rawInput: LinkBlobInput & { createOnly: true }): Promise<LinkedBlob | PathTaken>;
  async linkBlobContent(rawInput: LinkBlobInput & { expectedMtime: number }): Promise<LinkedBlob | MtimeConflict>;
  async linkBlobContent(rawInput: LinkBlobInput & { createOnly?: boolean }): Promise<LinkedBlob | PathTaken>;
  async linkBlobContent(rawInput: LinkBlobInput & NewLinkWrite & LinkWritePrecondition & { onto?: ReplacedLink }): Promise<LinkedBlob | PathTaken | MtimeConflict | PathGone> {
    const db = await this.ensureRawDb();
    const { createOnly, expectedMtime, onto, mintNewLink, linkMeta } = rawInput;

    // Normalize image bytes BEFORE the hash is computed, so the stored sha256
    // describes the bytes that actually land in the row.
    const input = await normalizeLinkBlobImage(rawInput);

    const now = new Date().toISOString();
    const sizeBytes = input.data.length;

    // The content-addressed store is authoritative about its own hashes:
    // recompute sha256 from the actual bytes rather than trusting the caller.
    // This keeps the invariant sha256 == sha256(stored bytes) — a wrong value
    // (e.g. an upstream input-bytes hash that pre-dates a transcode) would
    // silently defeat dedup and advertise a hash that won't match the bytes.
    const computed = sha256OfBuffer(input.data);
    logger.debug('linkBlobContent: computed content hash', {
      mountPointId: input.mountPointId,
      relativePath: input.relativePath,
      passedSha: input.sha256,
      computedSha: computed,
      sizeBytes,
    });
    if (input.sha256 !== computed) {
      logger.warn('linkBlobContent: caller sha256 disagrees with stored bytes; using computed', {
        mountPointId: input.mountPointId,
        relativePath: input.relativePath,
        passedSha: input.sha256,
        computedSha: computed,
        sizeBytes,
      });
    }

    const fileType: BlobFileType = input.fileType ?? 'blob';

    // Find-or-create the content row: these bytes, held in the database, as a
    // blob (`findContentRow`). UUID stability invariant: if such a row exists,
    // reuse its id.
    let fileRow = findContentRow(db, computed, 'database', fileType);
    // Default per-link conversion lifecycle: blob fileType has no chunkable
    // text (skipped), pdf/docx start out pending and the conversion runner
    // picks them up later.
    const conversionStatus =
      input.conversionStatus ?? (fileType === 'blob' ? 'skipped' : 'pending');

    const writeBlob = () => unitOfWork('mountIndex', 'Blob write', ({ db }) => {
      // Derive folderId from relativePath as the single source of truth.
      // Any caller-supplied input.folderId is informational and ignored —
      // the relativePath wins, and missing folder rows are created here so
      // doc_mount_folders stays in sync with what the link table claims.
      // canonicalRel carries the stored folder casing so the link's path
      // never disagrees with the folder rows except in the leaf name.
      const { folderId, canonicalDir } = ensureLinkFolderId(db, input.mountPointId, input.relativePath, now);
      const canonicalRel = canonicalDir ? `${canonicalDir}/${input.fileName}` : input.fileName;
      if (input.folderId !== undefined && input.folderId !== folderId) {
        logger.warn('linkBlobContent: caller folderId disagrees with relativePath; using derived', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
          callerFolderId: input.folderId,
          derivedFolderId: folderId,
        });
      }

      // The unique index on the path lets the new link in only once the old one
      // is out. The bytes may have gone with it, when they are the same ones.
      const replacedLink = mintNewLink ? removeForNewLink(db, input.mountPointId, canonicalRel) : null;
      if (replacedLink) fileRow = findContentRow(db, computed, 'database', fileType);

      if (!fileRow) {
        const id = input.fileId ?? randomUUID();
        db.prepare(
          `INSERT INTO doc_mount_files (id, sha256, fileSizeBytes, fileType, source, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, 'database', ?, ?)`
        ).run(id, computed, sizeBytes, fileType, now, now);
        fileRow = {
          id,
          sha256: computed,
          fileSizeBytes: sizeBytes,
          fileType,
          source: 'database',
          createdAt: now,
          updatedAt: now,
        };
      }

      // Upsert the blob bytes for this fileId. If the blob already exists
      // (because the content row was reused), we keep the existing bytes
      // — they're identical by sha. Only insert if missing.
      const existingBlob = db.prepare(
        `SELECT id FROM doc_mount_blobs WHERE fileId = ?`
      ).get(fileRow.id) as { id: string } | undefined;
      let blobId: string;
      if (existingBlob) {
        blobId = existingBlob.id;
      } else {
        blobId = input.blobId ?? randomUUID();
        db.prepare(
          `INSERT INTO doc_mount_blobs (id, fileId, sha256, sizeBytes, storedMimeType, data, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(blobId, fileRow.id, computed, sizeBytes, input.storedMimeType, input.data, now, now);
      }

      // Upsert the link row. The UNIQUE(mountPointId, relativePath NOCASE)
      // index means a second write to the same path — in any casing —
      // overwrites the existing link's metadata in place rather than
      // creating a duplicate. Case-preserving: the existing row keeps its
      // relativePath/fileName casing. NOCASE folds ASCII only; JS code that
      // must agree with this lookup compares through `foldStorePath`
      // (`lib/mount-index/store-path-fold.ts`), never `toLowerCase()` (#224).
      const target = onto ? findReplacedLink(db, onto, input.mountPointId, canonicalRel) : null;
      const existingLink = target ? target.link : findLinkAtPath(db, input.mountPointId, canonicalRel);
      // Each of these rolls back the content rows and folders made above.
      if (existingLink && createOnly === true) throw new PathTakenRollback();
      assertExpectedMtime(existingLink, expectedMtime);

      const description = input.description ?? '';
      const descriptionUpdatedAt = description ? now : null;
      const extractionStatus = input.extractionStatus ?? 'none';
      const extractedText = input.extractedText ?? null;
      const extractedTextSha256 = input.extractedTextSha256 ?? null;
      const linkModified = input.lastModified ?? now;

      let linkId: string;
      let groupSiblings: GroupSibling[] = [];
      let retiredSiblings: GroupSibling[] = [];
      let derivedRetired = false;
      if (existingLink) {
        linkId = existingLink.id;
        // Bug 155: an overwrite is a write of BYTES. A caller that says
        // nothing about the caption has no opinion about it, and blanking it
        // here is silent data loss — `docs write --force` over a described
        // image, a re-upload onto the same path, a mirror push from disk. So
        // the metadata columns join the SET clause only when their input field
        // is actually present; an explicit `''` still clears.
        const sets: string[] = [
          'fileId = ?', 'folderId = ?',
          'originalFileName = ?', 'originalMimeType = ?',
          // An upload with the very bytes a conversion had moved is an upload all the same.
          'conversionError = NULLIF(conversionError, ?)',
        ];
        const values: unknown[] = [
          fileRow.id, folderId,
          input.originalFileName, input.originalMimeType, MOVED_BY_CONVERSION,
        ];
        if (input.description !== undefined) {
          sets.push('description = ?', 'descriptionUpdatedAt = ?');
          values.push(description, descriptionUpdatedAt);
        }
        if (input.extractedText !== undefined) {
          sets.push('extractedText = ?', 'extractedTextSha256 = ?');
          values.push(extractedText, extractedTextSha256);
        }
        if (input.extractionStatus !== undefined) {
          sets.push('extractionStatus = ?');
          values.push(extractionStatus);
        }
        // The other half of "an overwrite is a write of BYTES": text the
        // pipeline extracted from the old bytes (a PDF, a DOCX, a native-text
        // upload) describes a revision this link no longer points at, and so
        // do its conversion state and chunks. A caller that supplied no text
        // of its own gets them retired, before the UPDATE below so anything
        // the caller did name still wins. Blobs the pipeline extracts nothing
        // from are untouched: their link text was never derived from the
        // bytes (bug 155).
        // "Old bytes" is a different sha256, not a different content row: a
        // link moved onto another row holding the same bytes (a store
        // converted from disk) keeps the text it extracted.
        if (
          existingLink.sha256 !== fileRow.sha256 &&
          input.extractedText === undefined &&
          (onto || isExtractableBlobPath(canonicalRel))
        ) {
          retireDerivedBlobState(db, [linkId], conversionStatus);
          derivedRetired = true;
        }
        if (target?.renamed) {
          sets.push('relativePath = ?', 'fileName = ?');
          values.push(canonicalRel, input.fileName);
        }
        sets.push('lastModified = ?', 'updatedAt = ?');
        values.push(linkModified, now, linkId);
        db.prepare(
          `UPDATE doc_mount_file_links SET ${sets.join(', ')} WHERE id = ?`
        ).run(...values as never[]);
        // The new bytes say what characters may do with the file, as a
        // document's new text does.
        const hasFrontmatter = textHasFrontmatter(db, existingLink.id, existingLink.linkGroupId);
        const heldText = hasFrontmatter ? input.data.toString('utf-8') : '';
        const policyAt = (at: string) => memberPolicy(at, policyOfBlob(at, fileType, input.data), heldText, hasFrontmatter);
        const ownPolicy = policyAt(canonicalRel);
        if (ownPolicy) writePolicyFlags(db, linkId, ownPolicy);
        closeAsAsked(db, linkId, input);
        // Bytes are shared, so the whole group moves; each member keeps its own
        // description, and loses only what it had derived from the old bytes.
        const apart = input.thisLinkOnly === true;
        if (apart && existingLink.sha256 !== fileRow.sha256) leaveLinkGroupTx(db, linkId, now);
        const fanned = fanOutGroupFileId(
          db, apart ? null : existingLink.linkGroupId, linkId, { mountPointId: input.mountPointId, relativePath: canonicalRel }, fileRow, linkModified, now, null, policyAt, conversionStatus,
        );
        groupSiblings = fanned.siblings;
        retiredSiblings = fanned.retired;
        if (onto) {
          const replaced = existingLink.sha256 !== fileRow.sha256;
          const others = replaced ? groupSiblings.map(sib => sib.id) : [];
          if (replaced) {
            clearCaptions(db, [linkId, ...others]);
            retireDerivedBlobState(db, others, conversionStatus);
            retiredSiblings = groupSiblings;
          }
          refileReplacedLinkTx(db, linkId, others, onto.filedAs, now);
        }
        if (existingLink.fileId !== fileRow.id) {
          gcOrphanedFileRow(db, existingLink.fileId);
        }
      } else {
        linkId = input.linkId ?? randomUUID();
        const ownPolicy = strictestPolicy(policyOfBlob(canonicalRel, fileType, input.data), closedByCaller(input));
        // New bytes that cannot say otherwise leave the path as closed as it was.
        const blobPolicy = replacedLink && !pathHasPolicy(canonicalRel) ? strictestPolicy(ownPolicy, replacedLink.policy) : ownPolicy;
        db.prepare(
          `INSERT INTO doc_mount_file_links (
             id, fileId, mountPointId, relativePath, fileName, folderId,
             originalFileName, originalMimeType,
             description, descriptionUpdatedAt,
             conversionStatus, conversionError, plainTextLength,
             extractedText, extractedTextSha256, extractionStatus, extractionError,
             chunkCount, allowEmbed, allowCharacterRead, allowCharacterWrite,
             lastModified, createdAt, updatedAt
           ) VALUES (
             ?, ?, ?, ?, ?, ?,
             ?, ?,
             ?, ?,
             ?, NULL, NULL,
             ?, ?, ?, NULL,
             0, ?, ?, ?,
             ?, ?, ?
           )`
        ).run(
          linkId, fileRow.id, input.mountPointId, canonicalRel, input.fileName, folderId,
          input.originalFileName, input.originalMimeType,
          description, descriptionUpdatedAt,
          conversionStatus,
          extractedText, extractedTextSha256, extractionStatus,
          blobPolicy.embed ? 1 : 0, blobPolicy.characterRead ? 1 : 0, blobPolicy.characterWrite ? 1 : 0,
          linkModified, input.createdAt ?? now, now
        );
      }
      if (linkMeta) writeLinkMetaTx(db, linkId, linkMeta, now);

      if (input.movedByConversion) markMovedByConversion(db, linkId);
      return { fileRow: fileRow!, blobId, linkId, groupSiblings, derivedRetired, retiredSiblings, replacedLinkId: replacedLink?.linkId };
    });

    let written: ReturnType<typeof writeBlob>;
    try {
      written = writeBlob();
    } catch (error) {
      if (error instanceof PathTakenRollback) {
        logger.debug('linkBlobContent: create-only write found the path held; nothing written', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
        });
        return { pathTaken: true };
      }
      if (error instanceof PathGoneRollback) {
        logger.debug('linkBlobContent: the file to replace was deleted, renamed or moved since the writer read it; nothing written', {
          mountPointId: input.mountPointId,
          relativePath: onto?.relativePath,
          linkId: onto?.linkId,
        });
        return { pathGone: true };
      }
      if (error instanceof MtimeConflictRollback) {
        logger.debug('linkBlobContent: the file changed since the writer read it; nothing written', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
          expectedMtime,
          currentMtime: error.message,
        });
        return { mtimeConflict: true, currentMtime: Number(error.message) };
      }
      throw error;
    }
    const { fileRow: finalFile, blobId, linkId, groupSiblings, derivedRetired, retiredSiblings, replacedLinkId } = written;

    if (replacedLinkId) {
      // Its chunks went with it.
      invalidateMountPoint(input.mountPointId);
      logger.debug('linkBlobContent: a new link took the place of the one at the path', {
        linkId, replacedLinkId, mountPointId: input.mountPointId, relativePath: input.relativePath,
      });
    }

    if (derivedRetired || retiredSiblings.length > 0) {
      // Chunks went with the retired text, and they are cached per store (a
      // hard-link sibling may live in another one).
      const stores = new Set(retiredSiblings.map(sib => sib.mountPointId));
      if (derivedRetired) stores.add(input.mountPointId);
      for (const mountId of stores) {
        invalidateMountPoint(mountId);
      }
      logger.debug('linkBlobContent: retired state derived from the previous bytes', {
        linkId,
        mountPointId: input.mountPointId,
        relativePath: input.relativePath,
        writer: derivedRetired,
        siblings: retiredSiblings.length,
      });
    }

    if (groupSiblings.length > 0) {
      logger.debug('linkBlobContent: fanned write out to hard-link group', {
        linkId,
        siblings: groupSiblings.length,
        fileId: finalFile.id,
      });
    }

    const link = await this.findByIdWithContent(linkId);
    if (!link) {
      throw new Error(`Link disappeared immediately after upsert: ${linkId}`);
    }
    return { link, file: finalFile, blobId, groupSiblings, retiredSiblings };
  }

  /**
   * What `linkBlobContent`'s `onto` does beside the bytes, for a file whose bytes
   * an upload has just replaced on disk: its caption goes, with a picture's
   * described text, and it is filed for what the upload names. The text of a
   * document or a PDF there is the indexer's, which has read the new bytes.
   * `otherLinkIds` are the entries of the file's other names on disk, which hold the
   * new bytes too: what described the old ones goes from them, and they are filed as they were.
   * Answers false when there is no such link.
   */
  async updateReplacedFile(linkId: string, filedAs: RefiledAs, otherLinkIds: readonly string[] = []): Promise<boolean> {
    await this.ensureRawDb();
    const now = new Date().toISOString();
    const stores = unitOfWork('mountIndex', 'Replaced file', ({ db }) => {
      const select = db.prepare('SELECT mountPointId, relativePath, conversionStatus FROM doc_mount_file_links WHERE id = ?');
      const rowOf = (id: string) => select.get(id) as Pick<DocMountFileLink, 'mountPointId' | 'relativePath' | 'conversionStatus'> | undefined;
      if (!rowOf(linkId)) return null;
      const found = new Set<string>();
      for (const id of [linkId, ...otherLinkIds]) {
        const row = rowOf(id);
        if (!row) continue;
        found.add(row.mountPointId);
        clearCaptions(db, [id]);
        if (!isExtractableBlobPath(row.relativePath)) retireDerivedBlobState(db, [id], row.conversionStatus);
      }
      refileReplacedLinkTx(db, linkId, otherLinkIds, filedAs, now);
      return found;
    });
    for (const mountPointId of stores ?? []) invalidateMountPoint(mountPointId);
    logger.debug('updateReplacedFile: re-filed a file replaced on disk', { linkId, found: stores !== null, otherNames: otherLinkIds.length });
    return stores !== null;
  }

  /**
   * Write a text document into a database-backed mount as a hard-linkable
   * resource. Same dedup-by-sha rules as linkBlobContent.
   *
   * With `createOnly`, the write lands only when no link (a document or an
   * uploaded blob) holds the path. The check is made inside the write's own
   * transaction, so nothing can take the path between the check and the
   * insert. A held path is answered `{ pathTaken: true }` with nothing
   * written; it is an answer and not an error, so a create buffered in the
   * job child and applied here later cannot fail its batch.
   *
   * Text written over a picture whose link holds a record of it (an `.svg`
   * kept in an album, {@link findPictureRecordLink}) changes the picture's
   * bytes and leaves it a blob, with its record, caption and chunks: the
   * record has no other home, and a document link has nowhere to keep it.
   */
  async linkDocumentContent(input: LinkDocumentInput & { createOnly: true }): Promise<LinkedDocument | PathTaken>;
  async linkDocumentContent(input: LinkDocumentInput & { expectedMtime: number }): Promise<LinkedDocument | MtimeConflict | PathGone>;
  async linkDocumentContent(input: Omit<LinkDocumentInput, 'expectedMtime'> & { createOnly: boolean | undefined }): Promise<LinkedDocument | PathTaken>;
  async linkDocumentContent(input: Omit<LinkDocumentInput, 'expectedMtime'>): Promise<LinkedDocument>;
  async linkDocumentContent(input: LinkDocumentInput & { createOnly?: boolean }): Promise<LinkedDocument | PathTaken | MtimeConflict | PathGone> {
    const db = await this.ensureRawDb();

    const picture = findPictureRecordLink(db, input.mountPointId, input.relativePath);
    if (picture) return this.writeTextIntoPicture(input, picture);

    const now = new Date().toISOString();

    // These bytes, held in the database, as text (`findContentRow`): never a
    // blob's row or a file on disk that happens to hold the same bytes.
    let fileRow = findContentRow(db, input.contentSha256, 'database', input.fileType);

    const writeDocument = () => unitOfWork('mountIndex', 'Document write', ({ db }) => {
      if (!fileRow) {
        const id = input.fileId ?? randomUUID();
        db.prepare(
          `INSERT INTO doc_mount_files (id, sha256, fileSizeBytes, fileType, source, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, 'database', ?, ?)`
        ).run(id, input.contentSha256, input.fileSizeBytes, input.fileType, now, now);
        fileRow = {
          id,
          sha256: input.contentSha256,
          fileSizeBytes: input.fileSizeBytes,
          fileType: input.fileType,
          source: 'database',
          createdAt: now,
          updatedAt: now,
        };
      }

      const existingDoc = db.prepare(
        `SELECT id FROM doc_mount_documents WHERE fileId = ?`
      ).get(fileRow.id) as { id: string } | undefined;
      let documentId: string;
      if (existingDoc) {
        documentId = existingDoc.id;
      } else {
        documentId = input.documentId ?? randomUUID();
        db.prepare(
          `INSERT INTO doc_mount_documents (
             id, fileId, content, contentSha256, plainTextLength, createdAt, updatedAt
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(documentId, fileRow.id, input.content, input.contentSha256, input.plainTextLength, now, now);
      }

      // Derive folderId from relativePath (see linkBlobContent for rationale,
      // including the canonical stored-casing directory).
      const { folderId, canonicalDir } = ensureLinkFolderId(db, input.mountPointId, input.relativePath, now);
      const canonicalRel = canonicalDir ? `${canonicalDir}/${input.fileName}` : input.fileName;
      if (input.folderId !== undefined && input.folderId !== folderId) {
        logger.warn('linkDocumentContent: caller folderId disagrees with relativePath; using derived', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
          callerFolderId: input.folderId,
          derivedFolderId: folderId,
        });
      }

      // Case-insensitive, case-preserving upsert: a write to `NOTES.md`
      // updates the row stored as `notes.md` and keeps its casing. ASCII-only
      // (NOCASE); the JS twin of this rule is `foldStorePath` (#224).
      const existingLink = findLinkAtPath(db, input.mountPointId, canonicalRel);
      if (existingLink && input.createOnly === true) {
        // Rolls back the content rows and folders made above.
        throw new PathTakenRollback();
      }
      // Rolls back the content rows and folders made above on a mismatch.
      assertExpectedMtime(existingLink, input.expectedMtime);
      if (!existingLink && input.expectedMtime !== undefined && input.mergeBase !== undefined) {
        throw new PathGoneRollback();
      }

      // Per-document policy (`policyFor`): closed under `Disguises/` whatever
      // the caller says; for markdown elsewhere, the frontmatter in `content`
      // unless the caller passed explicit flags; other native text (txt/json)
      // carries no policy frontmatter → permissive, unless it is closed as a
      // file that was Markdown (`textHasFrontmatter`). This keeps every database
      // write self-correcting, including in-child autonomous writes that never
      // reach the reindex pass.
      const hasFrontmatter = textHasFrontmatter(db, existingLink?.id, existingLink?.linkGroupId);
      const policyAt = (at: string) =>
        memberPolicy(at, policyFor(at, locationFileType(at, input.fileType), input.content), input.content, hasFrontmatter);
      const parsedPolicy = policyAt(canonicalRel) ?? policyFor(canonicalRel, input.fileType, input.content);
      const pathClosed = isUnderDisguisesFolder(canonicalRel);
      const allowEmbed = (pathClosed ? false : input.allowEmbed ?? parsedPolicy.embed) ? 1 : 0;
      const allowCharacterRead = (pathClosed ? false : input.allowCharacterRead ?? parsedPolicy.characterRead) ? 1 : 0;
      const allowCharacterWrite = (pathClosed ? false : input.allowCharacterWrite ?? parsedPolicy.characterWrite) ? 1 : 0;

      const linkModified = input.lastModified ?? now;

      let linkId: string;
      let groupSiblings: GroupSibling[] = [];
      let contentChanged = false;
      if (existingLink) {
        linkId = existingLink.id;
        // Bug 156: repointing the link at different content invalidates every
        // chunk built from the old revision. Chunks are keyed by linkId and
        // cascade only on link *deletion*, so without this the stale rows
        // survive an overwrite and keep answering semantic search — and the
        // link would claim `chunkCount > 0, converted`, which is exactly the
        // predicate `rescanDatabaseMountPoint` uses to decide it has nothing
        // to do. Dropping the rows and zeroing the count makes the overwrite
        // announce itself: writers that re-chunk immediately
        // (`writeDatabaseDocument` on the parent) set the real count back
        // moments later; writers that do not — the byte-preserving file-ops
        // path, and every in-child `doc_write_file` — are caught by the next
        // rescan instead of never.
        //
        // "Different content" is different bytes. A link moved onto another
        // row holding the same bytes (a store converted from disk, an uploaded
        // text blob saved as a document) keeps its chunks and embeddings.
        contentChanged = existingLink.sha256 !== fileRow.sha256;
        const repointed = existingLink.fileId !== fileRow.id;
        if (contentChanged) {
          dropChunksForLinks(db, [linkId]);
        }
        // A document link carries no derived text (its content is the text),
        // so the extraction fields are always cleared. Text that was never
        // derived (a kept picture's record) does not reach this branch
        // (`findPictureRecordLink`, above). Without this, a write
        // over an uploaded text blob at the same path kept the blob's
        // `extractedText` — read first by `docs grep` and the blob readers —
        // describing the old revision.
        const given: Array<[column: string, value: string | null]> = [];
        if (input.description !== undefined) {
          given.push(['description', input.description], ['descriptionUpdatedAt', input.description ? now : null]);
        }
        if (input.originalFileName !== undefined) given.push(['originalFileName', input.originalFileName]);
        if (input.originalMimeType !== undefined) given.push(['originalMimeType', input.originalMimeType]);
        db.prepare(
          `UPDATE doc_mount_file_links SET
             ${given.map(([column]) => `${column} = ?, `).join('')}fileId = ?, folderId = ?,
             plainTextLength = ?,
             conversionStatus = 'converted', conversionError = NULL,
             extractedText = NULL, extractedTextSha256 = NULL,
             extractionStatus = 'none', extractionError = NULL,
             allowEmbed = ?, allowCharacterRead = ?, allowCharacterWrite = ?,
             ${contentChanged ? 'chunkCount = 0,' : ''}
             lastModified = ?, updatedAt = ?
           WHERE id = ?`
        ).run(
          ...given.map(([, value]) => value),
          fileRow.id, folderId,
          input.plainTextLength,
          allowEmbed, allowCharacterRead, allowCharacterWrite,
          linkModified, now, linkId
        );
        // Deliberate hard links move together, then the abandoned content row
        // (if this write orphaned it) is collected.
        groupSiblings = fanOutGroupFileId(db, existingLink.linkGroupId, linkId, { mountPointId: input.mountPointId, relativePath: canonicalRel }, fileRow, linkModified, now, {
          plainTextLength: input.plainTextLength,
        }, (at) => {
          const own = policyAt(at);
          return !own || isUnderDisguisesFolder(at) ? own : {
            embed: input.allowEmbed ?? own.embed,
            characterRead: input.allowCharacterRead ?? own.characterRead,
            characterWrite: input.allowCharacterWrite ?? own.characterWrite,
          };
        }).siblings;
        if (repointed) {
          gcOrphanedFileRow(db, existingLink.fileId);
        }
      } else {
        linkId = input.linkId ?? randomUUID();
        const description = input.description ?? '';
        db.prepare(
          `INSERT INTO doc_mount_file_links (
             id, fileId, mountPointId, relativePath, fileName, folderId,
             originalFileName, originalMimeType,
             description, descriptionUpdatedAt,
             conversionStatus, plainTextLength,
             allowEmbed, allowCharacterRead, allowCharacterWrite,
             chunkCount, lastModified, createdAt, updatedAt
           ) VALUES (
             ?, ?, ?, ?, ?, ?,
             ?, ?,
             ?, ?,
             'converted', ?,
             ?, ?, ?,
             0, ?, ?, ?
           )`
        ).run(
          linkId, fileRow.id, input.mountPointId, canonicalRel, input.fileName, folderId,
          input.originalFileName ?? null, input.originalMimeType ?? null,
          description, description ? now : null,
          input.plainTextLength,
          allowEmbed, allowCharacterRead, allowCharacterWrite,
          linkModified, input.createdAt ?? now, now
        );
      }

      if (input.movedByConversion) markMovedByConversion(db, linkId);
      return { fileRow: fileRow!, documentId, linkId, groupSiblings, chunksDropped: contentChanged };
    });

    let written: ReturnType<typeof writeDocument>;
    try {
      written = writeDocument();
    } catch (error) {
      if (error instanceof PathTakenRollback) {
        logger.debug('linkDocumentContent: create-only write found the path held; nothing written', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
        });
        return { pathTaken: true };
      }
      if (error instanceof PathGoneRollback) {
        logger.debug('linkDocumentContent: the document was deleted or moved since the writer read it; nothing written', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
          expectedMtime: input.expectedMtime,
        });
        return { pathGone: true };
      }
      if (error instanceof MtimeConflictRollback) {
        logger.debug('linkDocumentContent: the document changed since the writer read it; nothing written', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
          expectedMtime: input.expectedMtime,
          currentMtime: error.message,
        });
        return { mtimeConflict: true, currentMtime: Number(error.message) };
      }
      throw error;
    }
    const { fileRow: finalFile, documentId, linkId, groupSiblings, chunksDropped } = written;

    if (chunksDropped) {
      // The rows this write deleted are cached per mount (and a fanned-out
      // sibling may live in another one), so drop every affected mount's
      // cached chunk set or search keeps serving the old revision from memory.
      invalidateMountPoint(input.mountPointId);
      for (const mountId of new Set(groupSiblings.map(sib => sib.mountPointId))) {
        invalidateMountPoint(mountId);
      }
    }

    if (groupSiblings.length > 0) {
      logger.debug('linkDocumentContent: fanned write out to hard-link group', {
        linkId,
        siblings: groupSiblings.length,
        fileId: finalFile.id,
      });
    }

    const link = await this.findByIdWithContent(linkId);
    if (!link) {
      throw new Error(`Link disappeared immediately after upsert: ${linkId}`);
    }
    return { link, file: finalFile, documentId, groupSiblings };
  }

  /**
   * {@link linkDocumentContent} over a picture that holds a record: the text
   * becomes the picture's new bytes, byte for byte. Nothing is said about the
   * extracted text, so `linkBlobContent` keeps the record and its chunks on
   * this link and on every hard link beside it (bug 155).
   */
  private async writeTextIntoPicture(
    input: LinkDocumentInput & { createOnly?: boolean },
    picture: PictureRecordLink,
  ): Promise<LinkedDocument | PathTaken | MtimeConflict> {
    const where = { mountPointId: input.mountPointId, relativePath: input.relativePath };
    if (input.createOnly === true) {
      logger.debug('linkDocumentContent: create-only write found the path held; nothing written', where);
      return { pathTaken: true };
    }
    const mimeType = mimeForExtension(input.relativePath);
    logger.debug('linkDocumentContent: the picture here has an album record; writing its bytes and keeping the record', where);
    const blob: LinkBlobInput = {
      ...where,
      fileName: input.fileName,
      folderId: input.folderId,
      fileType: 'blob',
      originalFileName: input.originalFileName ?? picture.originalFileName ?? input.fileName,
      originalMimeType: input.originalMimeType ?? picture.originalMimeType ?? mimeType,
      storedMimeType: mimeType,
      sha256: input.contentSha256,
      data: Buffer.from(input.content, 'utf-8'),
      // The writer's text, exactly: it is read back as the document it edits.
      normalizeImages: false,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.lastModified !== undefined ? { lastModified: input.lastModified } : {}),
    };
    const written = input.expectedMtime === undefined
      ? await this.linkBlobContent(blob)
      : await this.linkBlobContent({ ...blob, expectedMtime: input.expectedMtime });
    if ('mtimeConflict' in written) return written;
    return { link: written.link, file: written.file, documentId: null, groupSiblings: written.groupSiblings };
  }

  /**
   * Register (or update) a link for a filesystem-source file. Used by the
   * scanner: the bytes already live on disk under the mount's basePath, so
   * we only record the file row + link row. Identical files on disk share
   * one content row (`findContentRow`), each with its own link; a link that
   * moves to another row (its file changed, or a deconverted store's link
   * adopting its file on disk) leaves the old row to be collected once
   * nothing links it.
   *
   * A link whose bytes are in the database is an upload, and they may be the only
   * copy. A file on disk with the same bytes takes its entry over, since nothing
   * is lost; one with other bytes only when the caller says so (`replacesUpload`).
   *
   * @throws HeldUploadError when it does not; nothing is changed
   */
  async linkFilesystemFile(input: LinkFilesystemFileInput): Promise<DocMountFileLinkWithContent> {
    const db = await this.ensureRawDb();

    const now = new Date().toISOString();

    const source: FileSource = input.source ?? 'filesystem';
    let fileRow = findContentRow(db, input.sha256, source, input.fileType);

    const linkId = unitOfWork('mountIndex', 'Scanned file', ({ db }) => {
      if (!fileRow) {
        const id = randomUUID();
        db.prepare(
          `INSERT INTO doc_mount_files (id, sha256, fileSizeBytes, fileType, source, createdAt, updatedAt)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(id, input.sha256, input.fileSizeBytes, input.fileType, source, now, now);
        fileRow = {
          id,
          sha256: input.sha256,
          fileSizeBytes: input.fileSizeBytes,
          fileType: input.fileType,
          source,
          createdAt: now,
          updatedAt: now,
        };
      }

      // Derive folderId from relativePath (see linkBlobContent for rationale).
      // The scanner calls this without passing folderId at all, so this
      // derivation is the only place new filesystem-scan rows get a sensible
      // folderId.
      const { folderId } = ensureLinkFolderId(db, input.mountPointId, input.relativePath, now);
      if (input.folderId !== undefined && input.folderId !== null && input.folderId !== folderId) {
        logger.warn('linkFilesystemFile: caller folderId disagrees with relativePath; using derived', {
          mountPointId: input.mountPointId,
          relativePath: input.relativePath,
          callerFolderId: input.folderId,
          derivedFolderId: folderId,
        });
      }

      // NOCASE match so a case-only rename on disk updates the existing row
      // instead of minting a case-variant duplicate. Unlike the database-store
      // writers, the update below ADOPTS the scanned casing — the filesystem
      // is the source of truth for these rows.
      const existingLink = findLinkAtPath(db, input.mountPointId, input.relativePath);
      if (existingLink?.source === 'database' && source === 'filesystem'
        && existingLink.sha256 !== input.sha256 && !input.replacesUpload) {
        logger.debug('linkFilesystemFile: the path is an upload\'s, whose bytes only the database has; kept', {
          mountPointId: input.mountPointId, relativePath: input.relativePath, linkId: existingLink.id,
        });
        // Rolls back the content row and folders made above.
        throw new HeldUploadError(input.relativePath);
      }

      let linkId: string;
      const conversionStatus = input.conversionStatus ?? 'pending';
      const plainTextLength = input.plainTextLength ?? null;
      const chunkCount = input.chunkCount ?? 0;
      // Per-document policy (markdown frontmatter). Default permissive; the
      // scanner/reindex passes parsed flags for markdown, nothing for others.
      const allowEmbed = input.allowEmbed === false ? 0 : 1;
      const allowCharacterRead = input.allowCharacterRead === false ? 0 : 1;
      const allowCharacterWrite = input.allowCharacterWrite === false ? 0 : 1;

      if (existingLink) {
        linkId = existingLink.id;
        db.prepare(
          `UPDATE doc_mount_file_links SET
             fileId = ?, relativePath = ?, fileName = ?, folderId = ?,
             conversionStatus = ?, conversionError = ?,
             plainTextLength = ?, chunkCount = ?,
             allowEmbed = ?, allowCharacterRead = ?, allowCharacterWrite = ?,
             lastModified = ?, updatedAt = ?
           WHERE id = ?`
        ).run(
          fileRow.id, input.relativePath, input.fileName, folderId,
          conversionStatus, input.conversionError ?? null,
          plainTextLength, chunkCount,
          allowEmbed, allowCharacterRead, allowCharacterWrite,
          input.lastModified, now, linkId
        );
        // The row this link left (the file's previous bytes, or the database
        // copy a deconverted store's link pointed at) goes once nothing else
        // links it, as the other two writers' do (#398).
        if (existingLink.fileId !== fileRow.id) {
          const collected = gcOrphanedFileRow(db, existingLink.fileId);
          logger.debug('linkFilesystemFile: re-pointed a link at another content row', {
            mountPointId: input.mountPointId,
            relativePath: input.relativePath,
            fromFileId: existingLink.fileId,
            toFileId: fileRow.id,
            previousRowCollected: collected !== null,
          });
        }
      } else {
        linkId = randomUUID();
        db.prepare(
          `INSERT INTO doc_mount_file_links (
             id, fileId, mountPointId, relativePath, fileName, folderId,
             conversionStatus, conversionError, plainTextLength,
             allowEmbed, allowCharacterRead, allowCharacterWrite,
             chunkCount, lastModified, createdAt, updatedAt
           ) VALUES (
             ?, ?, ?, ?, ?, ?,
             ?, ?, ?,
             ?, ?, ?,
             ?, ?, ?, ?
           )`
        ).run(
          linkId, fileRow.id, input.mountPointId, input.relativePath, input.fileName, folderId,
          conversionStatus, input.conversionError ?? null, plainTextLength,
          allowEmbed, allowCharacterRead, allowCharacterWrite,
          chunkCount, input.lastModified, now, now
        );
      }

      return linkId;
    });
    const link = await this.findByIdWithContent(linkId);
    if (!link) {
      throw new Error(`Link disappeared immediately after upsert: ${linkId}`);
    }
    return link;
  }

  /**
   * The entries of a store that an unfinished Convert has moved into the database.
   * Throws when they cannot be read: "none" would leave them to be taken for uploads.
   */
  async findMovedByConversion(mountPointId: string): Promise<Array<{ id: string; relativePath: string }>> {
    return this.withRawDb<Array<{ id: string; relativePath: string }>>(
      [],
      (db) => db.prepare(
        'SELECT id, relativePath FROM doc_mount_file_links WHERE mountPointId = ? AND conversionError = ? ORDER BY relativePath',
      ).all(mountPointId, MOVED_BY_CONVERSION) as Array<{ id: string; relativePath: string }>,
      'Error finding entries moved by a conversion',
      { mountPointId },
      'rethrow',
    );
  }

  /**
   * Make an entry that an unfinished Convert moved into the database its file's
   * again, as it was before: the same entry, caption, flags and chunks, on a content
   * row that says the bytes are on disk. The row keeps the hash of the bytes the
   * conversion read, so a file edited since is found changed like any other. A PDF
   * whose bytes were new to the conversion has lost its text, and no text was taken
   * from the new ones: its status says that the next scan has to. The caller has seen that a file is there. An entry that is an upload's by now has
   * lost its mark and is left alone.
   *
   * @returns whether the entry was given back
   */
  async returnToDisk(linkId: string, fileType: FileType | null): Promise<boolean> {
    return this.withRawDb<boolean>(
      false,
      () => unitOfWork('mountIndex', 'Converted entry given back', ({ db }) => {
        const moved = db.prepare(
          `SELECT l.fileId, l.conversionStatus, l.chunkCount, l.plainTextLength, f.sha256, f.fileSizeBytes, f.fileType
             FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId
            WHERE l.id = ? AND l.conversionError = ? AND f.source = 'database'`,
        ).get(linkId, MOVED_BY_CONVERSION) as
          Pick<DocMountFileLinkWithContent, 'fileId' | 'conversionStatus' | 'chunkCount' | 'plainTextLength' | 'sha256' | 'fileSizeBytes' | 'fileType'> | undefined;
        if (!moved) return false;
        const lostItsText = moved.conversionStatus === 'pending' && !moved.chunkCount && moved.plainTextLength === null;
        const now = new Date().toISOString();
        const type = fileType ?? moved.fileType;
        let rowId = findContentRow(db, moved.sha256, 'filesystem', type)?.id;
        if (!rowId) {
          rowId = randomUUID();
          db.prepare(
            `INSERT INTO doc_mount_files (id, sha256, fileSizeBytes, fileType, source, createdAt, updatedAt)
             VALUES (?, ?, ?, ?, 'filesystem', ?, ?)`
          ).run(rowId, moved.sha256, moved.fileSizeBytes, type, now, now);
        }
        db.prepare(
          'UPDATE doc_mount_file_links SET fileId = ?, conversionStatus = ?, conversionError = NULL, updatedAt = ? WHERE id = ?',
        ).run(rowId, lostItsText ? 'failed' : moved.conversionStatus, now, linkId);
        gcOrphanedFileRow(db, moved.fileId);
        logger.debug('returnToDisk: an entry a conversion had moved is its file\'s again', { linkId, toFileId: rowId });
        return true;
      }),
      'Error giving a converted entry back to its file',
      { linkId },
      'write',
    );
  }

  /** Let the database keep what a Convert moved: every such entry of a store, or one of them. */
  async keepMovedByConversion(mountPointId: string, linkId?: string): Promise<number> {
    return this.withRawDb<number>(
      0,
      (db) => db.prepare(
        `UPDATE doc_mount_file_links SET conversionError = NULL
          WHERE mountPointId = ? AND conversionError = ?${linkId ? ' AND id = ?' : ''}`,
      ).run(mountPointId, MOVED_BY_CONVERSION, ...(linkId ? [linkId] : [])).changes,
      'Error clearing the marks of a conversion',
      { mountPointId, linkId },
      'write',
    );
  }

  /**
   * Reconciliation sweep: delete any doc_mount_files row that has no
   * surviving links. Run on demand from the scan runner or the CLI when we
   * suspect a writer bypassed deleteWithGC. Throws when it failed: 0 is "none
   * found".
   */
  async sweepOrphanedFiles(): Promise<number> {
    return this.withRawDb(
      0,
      async (db) => {
        // Each orphan goes through the one collector, so its document/blob
        // payload leaves with it (a bare row delete stranded the payload on
        // tables that carry no foreign key).
        const orphans = (db.prepare(
          `SELECT id FROM doc_mount_files
           WHERE id NOT IN (SELECT DISTINCT fileId FROM doc_mount_file_links)`
        ).all() as { id: string }[]).map(r => r.id);
        const swept = unitOfWork('mountIndex', 'Orphaned file sweep', ({ db }) =>
          orphans.reduce((n, fileId) => n + (gcOrphanedFileRow(db, fileId)?.files ?? 0), 0)
        );
        if (swept > 0) {
          logger.info('Swept orphaned doc_mount_files rows', { count: swept });
        } else {
          logger.debug('Swept orphaned doc_mount_files rows (none found)');
        }
        return swept;
      },
      'Error sweeping orphaned files',
      {},
      'write',
    );
  }

  /**
   * Reaper for store children stranded when their mount point vanished — the
   * orphans a pre-Bug-9 non-atomic store delete (or a hand-built index) minted.
   * Read connections keep foreign keys off, so these `doc_mount_file_links` /
   * `doc_mount_folders` / `doc_mount_documents` rows sit silent until a backup
   * carries them into a restore where constraints are live, which then fails
   * with `FOREIGN KEY constraint failed`. Runs at boot and joined to the daily
   * maintenance sweep.
   *
   * Healthy rows (whose mount point still exists) are untouched. Documents are
   * keyed by fileId, not mountPointId, so they are reaped once their file has
   * no surviving link — which the link reap above may have just caused.
   *
   * The same pass re-files any chunk filed under a store its link is not in
   * (`chunksRefiled`): `moveLink` keeps the two in step now, and this heals
   * the rows a move made before it left behind. Throws when it failed; the
   * zeros mean that nothing was found.
   */
  async sweepOrphanedStoreChildren(): Promise<OrphanedStoreChildrenSwept> {
    return this.withRawDb(
      { links: 0, folders: 0, documents: 0, chunks: 0, chunksRefiled: 0 },
      async (db) => {
        const swept = reapOrphanedStoreChildren(db, removeMountLinksTx);
        if (swept.chunks > 0 || swept.chunksRefiled > 0) {
          // The sweep says how many chunks went or moved, not from which
          // stores, and a re-filed chunk changes two. Drop them all; the
          // sweep has committed, and each store reloads on its next search.
          invalidateAll();
          logger.debug('Dropped every store\'s cached chunks after the sweep', {
            chunks: swept.chunks,
            chunksRefiled: swept.chunksRefiled,
          });
        }
        if (Object.values(swept).some(n => n > 0)) {
          logger.info('Swept orphaned doc-store children', swept);
        } else {
          logger.debug('Swept orphaned doc-store children (none found)');
        }
        return swept;
      },
      'Error sweeping orphaned store children',
      {},
      'write',
    );
  }

  // ============================================================================
  // Internal helpers
  // ============================================================================

  /**
   * Run a SELECT against the joined link+file view. Caller supplies the
   * WHERE clause (relative to aliases `l` for links and `f` for files) and
   * the bound parameters.
   *
   * Throws when the database cannot be opened or the query fails, and logs
   * nothing: every caller runs it inside its own `safeQuery`, which logs the
   * failure once and decides between a fallback and a throw. A fallback here
   * would reach the strict caller as "no such file".
   */
  private async queryJoined(whereClause: string, params: unknown[]): Promise<DocMountFileLinkWithContent[]> {
    const db = await this.ensureRawDb();
    const rows = db
      .prepare(`SELECT ${LINK_FILE_COLUMNS} ${LINK_FILE_FROM} ${whereClause}`)
      .all(...params) as Array<Record<string, unknown>>;
    return resolveLinkSources(db, rows.map(mapLinkFileRow));
  }

}

/**
 * Clear one link's chunks and set its `chunkCount` to the number about to
 * take their place. Synchronous, inside the caller's transaction: the chunk
 * repository's `replaceForLink` inserts the new chunks in the same one, so a
 * link's chunks and its count change together or not at all (#400). The
 * caller drops the mount's cached chunks after the commit. Returns how many
 * chunks went.
 */
export function resetLinkChunksTx(db: SyncDb, linkId: string, chunkCount: number): number {
  const dropped = dropChunksForLinks(db, [linkId]);
  db.prepare('UPDATE doc_mount_file_links SET chunkCount = ? WHERE id = ?').run(chunkCount, linkId);
  return dropped;
}
