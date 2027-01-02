/**
 * Restore orchestrator. Extracts the archive once, optionally deletes existing
 * data (replace mode, with background jobs stopped) or remaps every UUID
 * (new-account mode), then re-inserts every entity in dependency order with
 * its backup/remapped id preserved so cross-references stay valid. Per-entity
 * failures are collected as warnings rather than aborting the whole restore.
 *
 * @module backup/restore/restore
 */

import { takeBundleCursors, restoreBundleCursors } from '@/lib/memory/extraction/cursor-bundle';
import fs from 'fs';
import path from 'path';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { persistPluginEnablement } from '@/lib/plugins/enablement';
import { reloadPlugins } from '@/lib/plugins/loader';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { applyRestoredFileFold, type ReplayedFileRow } from './stored-file-map';
import { restoreLegacyProjectFiles } from '../legacy-project-files';
import { foldLegacyFileRows } from './legacy-migrations';
import { stripScenarioSeededSummary } from '@/lib/chat/scenario-seeded-summary';
import { withConciergeModeFromLegacy } from '@/lib/concierge/chat-override';
import { makeCarriedStoreRowsResolver } from './carried-store-rows';
import { isLegacyMountBlobKey, parseLegacyMountBlobKey, type LegacyFileRow } from '@/lib/files/legacy-file-row';
import { recordedFolderOf } from '@/lib/files/file-row-facts';
import {
  archiveBundleExistsSync,
  readArchiveSidecar,
  writeArchiveBundleBytes,
  writeArchiveSidecar,
} from '@/lib/characters/archive-bundles';
import { getFilesDir, getThemesDir } from '@/lib/paths';
import { mergeRestoredThemesIntoIndex, placeRestoredThemeFolder } from '@/lib/themes/bundle-loader';
import { mergeRestoredSources } from '@/lib/themes/registry-client';
import { initializeThemeRegistry, themeRegistry } from '@/lib/themes/theme-registry';
import { isLLMLogsDegraded } from '@/lib/database/backends/sqlite/llm-logs-client';
import { holdsOnlyStandIns, readNamedStores } from '@/lib/database/backends/sqlite/mount-index-file';
import { requireMainDb } from '@/lib/database/repositories/main-db';
import {
  HEADSHOULDERS_OWED,
  headShouldersOwedByArchive,
  oweHeadShoulders,
} from '@/lib/characters/headshoulders-owed';
import { clearRestoreUnfinished, markRestoreUnfinished } from '@/lib/instance-settings/unfinished-restore';
import { restoreInstanceSettingRows } from '@/lib/instance-settings/restore-rows';
import {
  getRawMountIndexDatabase,
  isMountIndexDegraded,
} from '@/lib/database/backends/sqlite/mount-index-client';
import { TextReplacementRuleConflictError } from '@/lib/database/repositories/text-replacement-rules.repository';
import { archivedPluginData } from '@/lib/database/repositories/character-plugin-data-codec';
import { PROFILE_KINDS, type ProfileKind } from '@/lib/profiles/kinds';
import { profileKindBase } from '@/lib/profiles/kind-descriptors';
import { restoreProfilesOfKind } from '@/lib/profiles/transfer';
import type { DefaultableProfile } from '@/lib/database/repositories/defaultable-profile.repository';
import { memoryIndex } from '@/lib/memory/index-store';
import { dropChildMemoryIndex } from '@/lib/memory/index-store/child-cache';
import { reconcileEmbeddingDimensions } from '@/lib/startup/reconcile-embedding-dimensions';
import { scanStoresAfterRestore } from './scan-stores';
import { repairWokenMemoriesAfterRestore, requireWokenMemoryRepair } from '@/lib/startup/repair-woken-memories';
import { reconcileConversationRendering } from '@/lib/startup/reconcile-conversation-rendering';
import {
  requireCommonplaceMirrorRewrite,
  rewriteCommonplaceMirrorsAfterRestore,
} from '@/lib/startup/rewrite-commonplace-mirrors';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { writingThrough } from '@/lib/mount-index/write-through';
import { queueFullReembed } from '@/lib/background-jobs/reembed-all';
import { getDefaultEmbeddingProfile } from '@/lib/embedding/embedding-service';
import { findEmbeddingProfilesLackingKey } from '@/lib/embedding/profile-key';
import type { BackupData, RestoreOptions, RestoreSummary } from '../types';
import { UuidRemapper } from '../uuid-remapper';
import { parseBackupZip, getFileFromExtractedBackup, getArchiveBundleFromExtractedBackup, cleanupDir } from './archive';
import { readArchiveFile, listNpmPluginsInExtractedBackup } from './archive-guard';
import { withJobsSuspended } from '@/lib/background-jobs/suspension';
import { deleteUserData } from './delete-service';
import { instanceSettingRowsOfArchive } from './archived-settings';
import {
  instanceSettingValueRemapper,
  planCommonplaceReaddress,
  planItemImagePointerFixes,
  remapBackupData,
} from './uuid-remap';
import { coerceDocMountPointRow, coerceDocMountFileLinkRow } from './mount-index-coercion';
import {
  DocMountLinkAliasSchema,
  DocMountLinkMetaSchema,
  DocMountLinkSubjectSchema,
} from '@/lib/schemas/mount-index.types';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import { withoutLegacyOwner } from '@/lib/database/legacy-owner-columns';
import { insertUnderPolicy, OutcomeTally, type InsertOutcome } from '../insert-policy';
import { RESTORED_ITEM_PICTURES } from '../item-picture-kinds';
import { repointItemPictures, type PlannedItemPictures } from './repoint-item-pictures';
import { settleArrivedRoom } from '../arrival/room';
import { matchBackupTags } from '../arrival/tags';
import { tagNameKey } from '@/lib/tags/name';
import { archivedRotationOf } from '../chat-rotation';
import { replayWhatLands } from '@/lib/chat/lines/replay-transcript';
import { assertReplaceKeepsNothingUnread } from '../unread-parts';
import { assertBackupNotNewer } from '../newer-version';
import { withoutRowsOfAbsentChats } from './absent-chats';
import { decodeIndexKeyedEmbedding } from './index-keyed-embedding';
import { makeStoreClaimMap, type StoreClaim, type StoreOwnerKind } from './store-claims';
import { nextUniqueMountPointName } from '@/lib/mount-index/unique-mount-point-name';
import { ensureBuiltInStoresOrWarning, restoredFrozenBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { resolveInstanceStore } from '@/lib/file-storage/store-blob';
import { getGeneralMountPointId, getStoredTimeZoneOrThrow } from '@/lib/instance-settings';
import type { WrittenRows } from '@/migrations/lib/row-repairs';
import { repairFileRows, repairWrittenRows } from '../row-repairs';
import { memoryTimeZoneFor } from '@/lib/memory/time/calendar';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { convertWrittenSvgBlobs, svgConversionWarning } from '@/lib/mount-index/svg-blob-conversion';
import { reconcileStoreNames } from '@/lib/mount-index/reconcile-store-names';
import { reconcileChatDocumentStores } from '@/lib/chat-documents/store-ref';
import { publishRealtime } from '@/lib/realtime/bus';
import { reconcileMountWatchersOrWarning } from '@/lib/mount-index/watcher';
import type { Character } from '@/lib/schemas/types';
import { isRetiredChatEventType } from '@/lib/schemas/types';

const moduleLogger = logger.child({ module: 'backup:restore-service' });

/**
 * Tells the store files and folders this restore writes, from now on, from the
 * ones the instance holds now. Null when those cannot be listed: that is not
 * "none were here", and a repair of what a restore wrote must not take it so.
 */
function storeRowsWrittenFromNow(): WrittenRows | null {
  try {
    const db = isMountIndexDegraded() ? null : getRawMountIndexDatabase();
    if (!db) return null;
    const idsIn = (table: string) =>
      new Set((db.prepare(`SELECT id FROM ${table}`).all() as Array<{ id: string }>).map((row) => row.id));
    const links = idsIn('doc_mount_file_links');
    const folders = idsIn('doc_mount_folders');
    return { link: (id) => !links.has(id), folder: (id) => !folders.has(id) };
  } catch (error) {
    moduleLogger.warn('Could not list the store files held before the restore', { error: getErrorMessage(error) });
    return null;
  }
}

/**
 * The bytes of an older backup's `files.json` row whose bytes are in no store
 * the backup carries: from the backup's own `files/` directory, else from
 * this instance (the row's disk key under `files/`, or the store blob its
 * `mount-blob:` key names, when this instance still holds it: a new-account
 * restore beside the instance the backup came from). Null when they are
 * nowhere.
 */
async function readReplayBytes(
  rootPath: string,
  row: LegacyFileRow,
  backupFormat: number | undefined,
): Promise<Buffer | null> {
  const fromBackup = await getFileFromExtractedBackup(rootPath, row, backupFormat);
  if (fromBackup) return fromBackup;
  const key = row.storageKey;
  if (!key) return null;
  try {
    if (isLegacyMountBlobKey(key)) {
      const blob = parseLegacyMountBlobKey(key);
      const bytes = blob ? await getRepositories().docMountBlobs.readData(blob.blobId) : null;
      if (bytes) moduleLogger.debug('Backup file row\'s bytes found in a store blob here', { fileId: row.id });
      return bytes;
    }
    const bytes = await readArchiveFile(getFilesDir(), key);
    moduleLogger.debug('Backup file row\'s bytes found on disk here', { fileId: row.id });
    return bytes;
  } catch (error) {
    moduleLogger.debug('Backup file row\'s bytes are not on this instance either', { fileId: row.id, error: getErrorMessage(error) });
    return null;
  }
}

/**
 * The one warning about an older backup's `files.json` rows a restore left
 * out, or null when it left none: rows whose bytes were nowhere (not in the
 * backup, not on this instance), and carried rows no archived link held (the
 * file was deleted from its store on the instance the backup came from, while
 * its row stayed).
 */
function filesLeftOutWarning(withoutBytes: number, unmatched: number): string | null {
  const total = withoutBytes + unmatched;
  if (total === 0) return null;
  const reasons = [
    ...(withoutBytes > 0 ? [`${withoutBytes} had their contents neither in the backup nor on this instance`] : []),
    ...(unmatched > 0 ? [`${unmatched} named a file the instance the backup came from no longer had`] : []),
  ];
  return `${total} file(s) the backup listed were left out: ${reasons.join(', and ')}`;
}

/**
 * The archived row's own `createdAt` / `updatedAt`, shaped for a repository's
 * `CreateOptions` (#454). A restore puts back the instance as it was, so a
 * memory written a week ago must come back a week old — recency weighting,
 * episodic recall and every "N days ago" read these columns. A value the
 * archive lacks or holds as a non-string is left out, and the repository
 * stamps the restore time as before.
 */
function archivedTimestamps(row: { createdAt?: unknown; updatedAt?: unknown }): { createdAt?: string; updatedAt?: string } {
  const kept: { createdAt?: string; updatedAt?: string } = {};
  if (typeof row.createdAt === 'string' && row.createdAt) kept.createdAt = row.createdAt;
  if (typeof row.updatedAt === 'string' && row.updatedAt) kept.updatedAt = row.updatedAt;
  return kept;
}

/**
 * The time zone the memory calendar will have here once the restore's settings
 * are in (`restoreInstanceSettingRows`). The backup's own, unless the restore
 * goes beside what is here and this instance has a row for the setting, which
 * then stays, even one that names no zone. A row that cannot be read throws, so
 * that no date is written by a guess.
 */
async function timeZoneOnceRestored(data: BackupData, mode: RestoreOptions['mode']): Promise<string> {
  const kept = mode === 'new-account' ? await getStoredTimeZoneOrThrow() : null;
  if (kept) {
    const zone = memoryTimeZoneFor(kept.timeZone);
    moduleLogger.debug('Dating memories by this instance\'s time zone', { zone, set: kept.timeZone !== null });
    return zone;
  }
  const row = instanceSettingRowsOfArchive(data).find(({ key }) => key === 'timezone');
  const setting = row ? parseJsonOr<unknown>(row.value, null) : null;
  const zone = memoryTimeZoneFor(typeof setting === 'string' ? setting : null);
  moduleLogger.debug('Dating memories by the backup\'s time zone', { zone, set: typeof setting === 'string', mode });
  return zone;
}

/**
 * The modes `restore()` knows. Anything else is refused at the door (#662):
 * the body branches only on these two, so an unknown mode would neither wipe
 * nor remap and would quietly restore on top of existing data under the
 * archive's own ids — a path no real restore takes.
 */
const RESTORE_MODES: ReadonlySet<string> = new Set<RestoreOptions['mode']>(['replace', 'new-account']);

/**
 * Restores data from a backup ZIP file on disk
 */
export async function restore(
  zipPath: string,
  options: RestoreOptions
): Promise<RestoreSummary> {
  const { mode } = options;

  if (!RESTORE_MODES.has(mode)) {
    moduleLogger.error('Refusing restore with an unknown mode', { mode });
    throw new Error(`Unknown restore mode "${String(mode)}"; expected "replace" or "new-account"`);
  }

  moduleLogger.info('Starting restore operation', { mode });

  // Extract zip to temp directory once — all file reads come from disk
  const archive = await parseBackupZip(zipPath);

  try {
    // A replace with a backup from a newer Quilltap is refused, before anything is touched.
    const newerWarning = assertBackupNotNewer(archive.data.manifest, mode);
    if (mode !== 'replace') {
      const summary = await restoreAndAnnounce(archive, options);
      if (newerWarning) summary.warnings.unshift(newerWarning);
      return summary;
    }

    // What the backup says it could not read would be deleted with nothing to
    // put in its place, so such a restore is refused here, before the wipe,
    // unless the operator has accepted the loss (#1001).
    assertReplaceKeepsNothingUnread(archive.data.manifest, options.acceptMissingData === true);

    // No job runs from before the wipe to the last step: one that did would
    // write what it made of the old data into the restored data. The jobs the
    // restore queues itself run once it ends.
    return await withJobsSuspended('restore', () => restoreAndAnnounce(archive, options));
  } finally {
    // Always clean up the extracted temp directory
    await cleanupDir(archive.extractDir);
  }
}

/**
 * {@link restoreArchive}, and then, done or failed: the folder watchers are brought
 * in line with the stores, which the wipe of a replace stopped, and the open windows
 * are told to read everything again. In that order, so that a window that reads a
 * store then is told of the next change in its folder.
 */
async function restoreAndAnnounce(
  archive: Awaited<ReturnType<typeof parseBackupZip>>,
  options: RestoreOptions,
): Promise<RestoreSummary> {
  let summary: RestoreSummary | undefined;
  try {
    summary = await restoreArchive(archive, options);
    return summary;
  } finally {
    const watchersWarning = await reconcileMountWatchersOrWarning();
    if (watchersWarning) summary?.warnings.push(watchersWarning);
    // The last act, done or failed: the rows' own hints told the open windows of
    // a state that was half made, and many rows send none.
    moduleLogger.debug('Announcing that a restore has ended', { mode: options.mode });
    publishRealtime('all');
  }
}

/**
 * Take the mark of an unfinished restore off. It stays when the restore ended
 * without the characters' vaults, or with the mount index closed: a start would
 * take that for a mount index that was lost, and stop. Never throws: the
 * restore itself is done.
 */
function noteRestoreEnded(): void {
  try {
    const mountIndex = isMountIndexDegraded() ? null : getRawMountIndexDatabase();
    if (!mountIndex || holdsOnlyStandIns(readNamedStores(requireMainDb('Restore')), mountIndex)) {
      moduleLogger.warn('A restore ended without the characters\' vaults; it stays marked as unfinished', { mountIndexOpen: mountIndex !== null });
      return;
    }
    clearRestoreUnfinished();
    moduleLogger.debug('The restore is no longer marked as unfinished');
  } catch (error) {
    moduleLogger.warn('Could not take the mark of an unfinished restore off', { error: getErrorMessage(error) });
  }
}

/**
 * Everything after the archive has been read and checked: the wipe of a
 * replace (or the new ids of an import as new data), then every row and file.
 */
async function restoreArchive(
  archive: Awaited<ReturnType<typeof parseBackupZip>>,
  options: RestoreOptions,
): Promise<RestoreSummary> {
  const { mode } = options;
  const { extractDir, rootFolder } = archive;
  const rootPath = rootFolder ? path.join(extractDir, rootFolder) : extractDir;
  const warnings: string[] = [];

  // What the backup itself could not carry whole (#202) is worth repeating.
  const manifest = archive.data.manifest;
  for (const note of manifest?.warnings ?? []) {
    warnings.push(`The backup noted: ${note}`);
  }

  // A restore runs no migrations: what an older version left wrong in the
  // backup's rows is put right in memory, before anything is written.
  const parsedData = await repairFileRows(archive.data, manifest, {
    timeZone: () => timeZoneOnceRestored(archive.data, mode),
    warnings,
  });
  let data = parsedData;

  // For replace mode, delete existing data first. Archived-character
  // bundles survive by default (spec §4.7) — the restore replaces the
  // tombstone rows, so what's kept is a loose, importable bundle.
  const transcriptVersions = new Map<string, number>();
  if (mode === 'replace') {
    await deleteUserData({
      keepArchivedCharacterBundles: options.keepArchivedCharacterBundles !== false,
      warnings,
      transcriptVersions,
    });
  }

  // Which store rows are the restore's own, for the repairs at 22d-i and 22q-bis.
  // After a replace the wipe has just run, and whatever is there afterwards is the
  // restore's; beside what is here, a list that could not be made leaves it unknown.
  const written = storeRowsWrittenFromNow() ?? (mode === 'replace' ? { link: () => true, folder: () => true } : null);

  // For new-account mode, remap all UUIDs
  let itemPictureFixes: PlannedItemPictures[] = [];
  // Kept for the instance settings, whose ids are remapped as they are
  // written (22o), after every row the backup carries has its new id.
  let remapper: UuidRemapper | null = null;
  /** As new data: the ids of the tags to write. The others are here already. */
  let tagsToWrite: Set<string> | null = null;
  if (mode === 'new-account') {
    remapper = new UuidRemapper();
    // Before any row is remapped, so that every reference gets the id that is here.
    tagsToWrite = await matchBackupTags(data.tags, remapper, getRepositories().tags);
    // Planned against the original data with the same remapper, so each
    // pointer resolves to the id its link (or an older backup's row) receives.
    const original = data;
    const ids = remapper;
    itemPictureFixes = RESTORED_ITEM_PICTURES.map((kind) => ({ kind, fixes: planItemImagePointerFixes(original, ids, kind) }));
    data = remapBackupData(data, remapper);
    // A replace is marked by its wipe. Nothing was deleted here, so an import
    // that cannot be marked goes on.
    try {
      markRestoreUnfinished();
    } catch (error) {
      moduleLogger.warn('Could not mark the restore as unfinished; it goes on', { error: getErrorMessage(error) });
    }
  }

  const repos = getRepositories();
  const globalRepos = getRepositories();

  // Bug 185: a character's vault and a project's or group's official store
  // travel in the archive beside the entity, and come back at 22a–22f. The
  // entities' create paths would mint a fresh store and leave the archive's
  // orphaned, so each entity whose archived pointer names a carried store is
  // written bound to it instead (first claim wins; see store-claims.ts). In
  // new-account mode the pointers were remapped with the stores' own ids.
  const storeClaims = makeStoreClaimMap(data.docMountPoints || []);
  // Entities bound to an archived store, kept so a store whose own row fails
  // to restore at 22a can be replaced before anything reads through it.
  const boundCharacters: Array<{ character: Character; mountPointId: string }> = [];
  const boundProjects: Array<{ project: Awaited<ReturnType<typeof globalRepos.projects.createBoundToStore>>; mountPointId: string }> = [];
  const boundGroups: Array<{ group: Awaited<ReturnType<typeof globalRepos.groups.createBoundToStore>>; mountPointId: string }> = [];
  const noteStoreFallback = (kind: StoreOwnerKind, id: string, name: string, claim: StoreClaim): void => {
    if (claim.bound || claim.reason === 'no-pointer') return;
    const why =
      claim.reason === 'not-carried'
        ? 'the backup does not carry the store it pointed at'
        : claim.reason === 'wrong-kind'
          ? 'the store it pointed at is the wrong kind'
          : `its store is already claimed by ${claim.claimedBy?.kind} ${claim.claimedBy?.id}`;
    warnings.push(`The ${kind} "${name}" was given a fresh, empty store because ${why}`);
    moduleLogger.warn('Restored entity falls back to a fresh store', { kind, id, reason: claim.reason, claimedBy: claim.claimedBy });
  };

  // Restore in dependency order
  // All entities preserve their backup/remapped IDs via CreateOptions.id,
  // so cross-references (characterId in participants, tags, etc.) are already correct.
  //
  // Every row goes in through the one insert policy (`lib/backup/insert-policy.ts`)
  // under its backup id, and every count in the summary is a tally of
  // outcomes — never the length of the array the backup carried.
  const restoreRow = async (
    tally: OutcomeTally,
    kind: string,
    label: string,
    id: string,
    create: () => Promise<unknown>,
    findExisting?: () => Promise<{ id: string } | null>,
  ): Promise<InsertOutcome> =>
    tally.add(await insertUnderPolicy({
      kind,
      label,
      incomingId: id,
      strategy: 'skip',
      preserveIds: true,
      findExisting,
      create: async () => {
        await create();
        return { id };
      },
      warnings,
      action: 'restore',
    }));

  // 1. Tags (no dependencies)
  const tagTally = new OutcomeTally();
  for (const tag of data.tags) {
    const { createdAt, updatedAt, ...tagData } = withoutLegacyOwner(tag);
    if (tagsToWrite && !tagsToWrite.delete(tag.id)) {
      tagTally.add({ status: 'skipped', id: tag.id });
      continue;
    }
    // In place, `nameLower` stays as it was, so that two older tags whose names are now one stay two.
    const nameLower = (tagsToWrite ? null : tagData.nameLower) || tagNameKey(tagData.name);
    await restoreRow(tagTally, 'tag', tag.name, tag.id, () =>
      repos.tags.create({ ...tagData, nameLower }, { id: tag.id, ...archivedTimestamps(tag) }));
  }

  // 2–4. Connection, image and embedding profiles (no entity dependencies,
  // but have tag refs): the one profile restore loop, per kind in order.
  const profileTallies = {} as Record<ProfileKind, OutcomeTally>;
  for (const kind of PROFILE_KINDS) {
    const base = profileKindBase(kind);
    const tally = new OutcomeTally();
    profileTallies[kind] = tally;
    await restoreProfilesOfKind(base, data[base.bundleKey] as DefaultableProfile[], mode, {
      repos,
      restoreRow: (label, id, create) => restoreRow(tally, base.noun, label, id, create),
      archivedTimestamps,
    });
  }

  // 5. Files — DEFERRED to step 22a-bis (after doc-store mounts exist).
  // Every user file now lands in a document store: project-bound files go
  // through the project-store bridge, project-less files through the Quilltap
  // Uploads bridge. Neither target can resolve at this point in the restore —
  // projects arrive at 13, and the mount-point rows (including the Quilltap
  // Uploads mount, which `deleteUserData` truncates in replace mode while
  // deliberately leaving its `instance_settings` pointer dangling) arrive at
  // 22a. Restoring here worked only when the target instance happened to
  // already hold those stores; into a fresh or wiped instance — the
  // disaster-recovery case — not one byte landed.

  // 6. Characters. One bound to its archived vault is written as a slim row
  // only; its vault arrives at 22a–22f, so nothing may read it through the
  // overlay before then (memories below check ownership by id for that
  // reason). Anything else is created with a fresh vault, as before.
  const restoredCharacterIds = new Set<string>();
  // Who of them the head-and-shoulders pass has still to look at, recorded before
  // the first is written: a restore that is cut short leaves it owed.
  const headShouldersOwed = headShouldersOwedByArchive(
    instanceSettingRowsOfArchive(data),
    data.characters.map((character) => character.id),
    (id) => (remapper ? remapper.lookup(id) : id),
  );
  try {
    oweHeadShoulders(headShouldersOwed, mode === 'replace' ? 'instead' : 'beside');
  } catch (error) {
    warnings.push(`Failed to note which characters may need a head-and-shoulders description: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Could not record who is owed the head-and-shoulders pass', { owed: headShouldersOwed.length, error: getErrorMessage(error) });
  }
  const characterTally = new OutcomeTally();
  for (const character of data.characters) {
    const outcome = await restoreRow(characterTally, 'character', character.name, character.id, async () => {
      const { createdAt, updatedAt, ...charData } = withoutLegacyOwner(character);
      const claim = storeClaims.claim('character', character.id, character.characterDocumentMountPointId);
      if (claim.bound) {
        const created = await globalRepos.characters.createBoundToStore(
          charData,
          claim.mountPointId,
          { id: character.id, ...archivedTimestamps(character) }
        );
        // Keep the backup's own record: it carries the content, which the
        // fallback at 22a-i needs if the vault fails to arrive.
        boundCharacters.push({ character: { ...created, ...charData, id: created.id }, mountPointId: claim.mountPointId });
      } else {
        noteStoreFallback('character', character.id, character.name, claim);
        await repos.characters.create(charData, { id: character.id, ...archivedTimestamps(character) });
      }
    });
    if (outcome.status === 'created') restoredCharacterIds.add(character.id);
  }

  // 7. Chats (with messages)
  let messagesRestored = 0;
  let systemEventsRestored = 0;
  const chatTally = new OutcomeTally();
  for (const chat of data.chats) {
    await restoreRow(chatTally, 'chat', chat.title, chat.id, async () => {
      const { createdAt, updatedAt, messages, ...bundledChat } = withoutLegacyOwner(chat);
      // Cursors travel on the chat under their legacy names; they are written
      // to memory_extraction_cursors once the chat exists.
      const { chat: chatData, cursors } = takeBundleCursors(bundledChat);
      // A backup taken before bug 158 holds the chat's scenario in
      // `contextSummary` as well as `scenarioText`. Restoring the instance
      // exactly would restore the defect with it, and the migration that
      // cleared those rows will not run again — so it is corrected on the way
      // in. The scenario itself is untouched.
      // A backup from before the three Concierge states carries only the
      // legacy pair; derive the state so the restored chat keeps its behaviour.
      const { chat: settledChat, warning: roomWarning } = settleArrivedRoom(
        withConciergeModeFromLegacy(stripScenarioSeededSummary(chatData)),
        mode === 'new-account' ? 'copy' : 'replace',
      );
      const createdChat = await repos.chats.create(settledChat, { id: chat.id, ...archivedTimestamps(chat) });
      await restoreBundleCursors(createdChat.id, cursors);

      // Add messages to the chat. A backup from a version that still wrote
      // retired event rows (`context-summary`) may carry them; they are
      // skipped, not failed.
      const keptMessages = messages.filter((message) => !isRetiredChatEventType(message.type));
      if (keptMessages.length < messages.length) {
        moduleLogger.debug('Skipping retired chat event rows in the backup', {
          chatId: chat.id,
          skipped: messages.length - keptMessages.length,
        });
      }
      // The lines go in through the replay door, which counts and dates the
      // chat from them and puts the archived turn order and `updatedAt` on its
      // row (#454). A system event (what a background task spent) goes in
      // beside the messages and is not counted as one (#989). The server gets
      // a turn meanwhile, so the chat can be opened, and a line posted to it,
      // before the last one is in. If it is deleted meanwhile this throws, so
      // that it is neither counted nor taken for a chat that came back.
      const replay = await replayWhatLands(
        repos.chats,
        { id: createdChat.id, title: chat.title },
        keptMessages,
        {
          dates: { kind: 'archive', updatedAt: archivedTimestamps(chat).updatedAt },
          rotation: archivedRotationOf(chat),
          versionFloor: transcriptVersions.get(createdChat.id),
        },
        'restore',
        warnings,
      );
      if (roomWarning) warnings.push(roomWarning);
      messagesRestored += replay.messages;
      systemEventsRestored += replay.landed.length - replay.messages;
    });
  }
  // The rows attached to a chat come much later; those of one that is not here
  // are left out now. Asked every time: a chat deleted after its own lines went
  // in, while those of the next were going in, is not among the failed.
  data = await withoutRowsOfAbsentChats(data, repos.chats);
  moduleLogger.debug('Restored chat transcripts', { messages: messagesRestored, systemEvents: systemEventsRestored });

  // 9. Memories
  // IDs are preserved during creation, so characterId/aboutCharacterId already point
  // to the correct (preserved) character IDs — no remapping needed.
  //
  // Ownership is checked against the characters just restored rather than by
  // a hydrated character read, which goes through the vault overlay
  // and would throw for a character bound to a vault not yet restored (22a).
  //
  // The memory's own id is preserved too, and that matters: memories reference
  // each other through `relatedMemoryIds`, which uuid-remap rewrites in lockstep
  // with `id` for new-account restores. Letting the repository mint a fresh id
  // here would leave every one of those edges pointing at a memory that no longer
  // exists, quietly flattening the Commonplace Book's graph on restore.
  const memoryTally = new OutcomeTally();
  // A character this restore wrote is the target user's; any other must
  // already exist, read raw (no overlay) and remembered.
  const memoryOwnerChecks = new Map<string, boolean>();
  const memoryOwnerIsTargetUser = async (characterId: string): Promise<boolean> => {
    if (restoredCharacterIds.has(characterId)) return true;
    let owned = memoryOwnerChecks.get(characterId);
    if (owned === undefined) {
      owned = (await globalRepos.characters.findByIdRaw(characterId)) !== null;
      memoryOwnerChecks.set(characterId, owned);
    }
    return owned;
  };
  // An archive written before Phase B of the memory refactor carries the
  // retired vector mirror beside the rows. The row is the only copy now, so
  // a memory that arrived without an embedding takes the mirror's.
  const legacyVectors = new Map((data.vectorEntries || []).map((e) => [e.id, e.embedding]));
  let legacyVectorsAdopted = 0;
  const charactersWithRestoredMemories = new Set<string>();
  for (const memory of data.memories) {
    await restoreRow(memoryTally, 'memory', memory.id, memory.id, async () => {
      const { id, createdAt, updatedAt, ...memoryData } = memory;

      // Strip legacy personaId from old backups (column no longer exists)
      const { personaId: _legacyPersonaId, ...cleanMemoryData } = memoryData as Record<string, unknown>;
      // Pre-fix backups wrote embeddings as index-keyed objects (bug 181).
      const decodedEmbedding = decodeIndexKeyedEmbedding(cleanMemoryData.embedding);
      if (decodedEmbedding !== cleanMemoryData.embedding) {
        moduleLogger.debug('Decoded index-keyed memory embedding', {
          memoryId: id,
          dimensions: (decodedEmbedding as number[]).length,
        });
        cleanMemoryData.embedding = decodedEmbedding;
      }
      const legacy = legacyVectors.get(id);
      const hasEmbedding = Array.isArray(cleanMemoryData.embedding) && cleanMemoryData.embedding.length > 0;
      const adoptsLegacyVector = !hasEmbedding && Array.isArray(legacy) && legacy.length > 0;
      if (adoptsLegacyVector) {
        cleanMemoryData.embedding = legacy;
      }
      if (!(await memoryOwnerIsTargetUser(cleanMemoryData.characterId as string))) {
        throw new Error('Character not found or access denied');
      }
      await globalRepos.memories.create(cleanMemoryData as Parameters<typeof globalRepos.memories.create>[0], { id, ...archivedTimestamps(memory) });
      charactersWithRestoredMemories.add(memory.characterId);
      if (adoptsLegacyVector) legacyVectorsAdopted++;
    });
  }
  // The index is the rows just written; drop any cached copy so the next
  // search reads them. The job child keeps its own copies, and jobs go on
  // running while a backup is imported as new data: one that searched while
  // the rows were being written cached a partial index, so the child is told
  // as well (#1012).
  memoryIndex.reloadAll();
  for (const characterId of charactersWithRestoredMemories) {
    dropChildMemoryIndex(characterId);
  }
  moduleLogger.debug('Restored memories', {
    total: data.memories.length,
    restored: memoryTally.written,
    characters: charactersWithRestoredMemories.size,
    legacyVectorsAdopted,
  });

  // 10–11. Prompt and roleplay templates (user-created only). Restored
  // under their backup ids like every other row, so the chats, characters,
  // projects and settings that name a template still find it (#190). A row
  // already holding the id is kept and the backup's skipped.
  const promptTemplateTally = new OutcomeTally();
  for (const template of data.promptTemplates) {
    const { id, createdAt, updatedAt, ...templateData } = withoutLegacyOwner(template);
    await restoreRow(promptTemplateTally, 'prompt template', template.name, template.id,
      () => globalRepos.promptTemplates.create(templateData, { id: template.id, ...archivedTimestamps(template) }),
      () => globalRepos.promptTemplates.findById(template.id));
  }
  const roleplayTemplateTally = new OutcomeTally();
  for (const template of data.roleplayTemplates) {
    const { id, createdAt, updatedAt, ...templateData } = withoutLegacyOwner(template);
    await restoreRow(roleplayTemplateTally, 'roleplay template', template.name, template.id,
      () => globalRepos.roleplayTemplates.create(templateData, { id: template.id, ...archivedTimestamps(template) }),
      () => globalRepos.roleplayTemplates.findById(template.id));
  }

  // 12. Provider Models (global cache)
  const providerModelsTally = new OutcomeTally();
  for (const model of data.providerModels) {
    await restoreRow(providerModelsTally, 'provider model', String(model.modelId), model.id, async () => {
      const { id, createdAt, updatedAt, ...modelData } = model;
      await globalRepos.providerModels.upsertModel(modelData);
    });
  }

  // 13. Projects. Bound to the archived official store when the archive
  // carries it (bug 185) — slim row only, no fresh store and no link; the
  // archive's link rows arrive at 22h. Otherwise a fresh store, as before.
  const projectTally = new OutcomeTally();
  for (const project of data.projects) {
    await restoreRow(projectTally, 'project', project.name, project.id, async () => {
      // userId no longer exists on Project (projects are global).
      const { createdAt, updatedAt, ...projectData } = project;
      const claim = storeClaims.claim('project', project.id, project.officialMountPointId);
      if (claim.bound) {
        const created = await globalRepos.projects.createBoundToStore(projectData, claim.mountPointId, { id: project.id, ...archivedTimestamps(project) });
        boundProjects.push({ project: created, mountPointId: claim.mountPointId });
      } else {
        noteStoreFallback('project', project.id, project.name, claim);
        await repos.projects.create(projectData, { id: project.id, ...archivedTimestamps(project) });
      }
    });
  }

  // 13a. Groups — parallel to projects: a slim row bound to the archived
  // official store when the archive carries it, otherwise `groups.create`
  // provisions a fresh store and writes the hydrated description /
  // instructions / state / properties into it. Membership and
  // additional-store links are restored later (22h-i / 22h-ii), once
  // doc-mount points exist.
  const groupTally = new OutcomeTally();
  for (const group of data.groups || []) {
    await restoreRow(groupTally, 'group', group.name, group.id, async () => {
      const { createdAt, updatedAt, ...groupData } = group;
      const claim = storeClaims.claim('group', group.id, group.officialMountPointId);
      if (claim.bound) {
        const created = await globalRepos.groups.createBoundToStore(groupData, claim.mountPointId, { id: group.id, ...archivedTimestamps(group) });
        boundGroups.push({ group: created, mountPointId: claim.mountPointId });
      } else {
        noteStoreFallback('group', group.id, group.name, claim);
        await repos.groups.create(groupData, { id: group.id, ...archivedTimestamps(group) });
      }
    });
  }

  // 14. LLM Logs
  const llmLogTally = new OutcomeTally();
  if (isLLMLogsDegraded()) {
    moduleLogger.warn('Skipping LLM logs restore — logs database is in degraded mode');
    warnings.push('LLM logs were not restored because the logs database is in degraded mode');
  } else {
    for (const log of data.llmLogs) {
      const { id, createdAt, ...logData } = withoutLegacyOwner(log);
      await restoreRow(llmLogTally, 'LLM log', log.id, log.id, () => repos.llmLogs.create(logData, { id, createdAt }));
    }
  }

  // 15. Plugin Configs
  let pluginConfigsRestored = 0;
  let pluginChoicesRestored = 0;
  for (const config of data.pluginConfigs || []) {
    try {
      const { id, createdAt, updatedAt, _redactedKeys, ...configData } = config;
      // The on/off choice goes through its one writer, on as well as off:
      // without it a plugin the user had switched off silently came back
      // on after a restore (#609). The plugins are reloaded once below.
      if (typeof configData.enabled === 'boolean') {
        await persistPluginEnablement(configData.pluginName, configData.enabled);
        pluginChoicesRestored++;
      }
      // Use upsert to merge with existing configs or create new ones.
      await globalRepos.pluginConfigs.upsertForPlugin(configData.pluginName, configData.config as Record<string, unknown>);
      pluginConfigsRestored++;
      const redacted = _redactedKeys ?? [];
      if (redacted.length > 0) {
        moduleLogger.debug('Restored plugin config without its secrets', { pluginName: config.pluginName, redacted });
        warnings.push(
          redacted.includes('*')
            ? `Plugin "${config.pluginName}" was backed up without its settings because its manifest was unavailable; re-enter them.`
            : `Plugin "${config.pluginName}" was restored without these secret settings: ${redacted.join(', ')}. Re-enter them.`
        );
      }
    } catch (error) {
      warnings.push(`Failed to restore plugin config for "${config.pluginName}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore plugin config', { pluginName: config.pluginName, error });
    }
  }

  // 15a. Reload the plugins once, so the restored on/off choices take
  // effect without a restart, as the switch in Settings does (#609).
  if (pluginChoicesRestored > 0) {
    moduleLogger.debug('Reloading plugins after restoring their on/off choices', { pluginChoicesRestored });
    try {
      const reload = await reloadPlugins();
      if (reload.kind === 'failed') {
        const detail = reload.errors.map((e) => e.error).join('; ');
        moduleLogger.warn('Could not reload the plugins after restoring their on/off choices', {
          errors: reload.errors,
        });
        warnings.push(
          detail
            ? `Plugin on/off choices were restored but could not be applied at once (${detail}); they take effect after a restart.`
            : 'Plugin on/off choices were restored but could not be applied at once; they take effect after a restart.',
        );
      }
    } catch (error) {
      // The choices are saved; they take effect at the next reload or restart.
      moduleLogger.warn('Could not reload the plugins after restoring their on/off choices', {
        error: getErrorMessage(error),
      });
      warnings.push('Plugin on/off choices were restored but could not be applied at once; they take effect after a restart.');
    }
  }

  // 16. Chat settings: the preferences are instance-settings keys now,
  // restored with the other keys at 22o (an archive of format 1–4 carries
  // them as a row, folded into keys there).

  // 17. Folders: the legacy folders table was dropped in 4.17. A backup
  // that carries its rows has them ignored (parseBackupZip no longer reads
  // data/folders.json).

  // 19. Wardrobe Items — DEFERRED to steps 22f-bis (a character's own) and
  // 22o-iii (shared ones), after the doc-store mounts exist.
  // Wardrobe is vault-only: `wardrobe.create` writes into the character's
  // Character Vault / Quilltap General document store and now refuses a
  // SQL-row fallback. At this point in the restore those mounts haven't been
  // recreated yet (they land at 22a), so resolving the vault would fail.
  // Items from a post-cutover backup already restore as `Wardrobe/*.md`
  // documents via 22c–22e. `data.wardrobeItems` holds the items of LEGACY
  // (pre-cutover) backups, and the ones an upgrade had not yet put into a
  // vault; those are seeded into the stores at those steps.
  const wardrobeItemTally = new OutcomeTally();

  // 20. Outfit Presets — REMOVED: presets are now composite WardrobeItems and
  // were folded into data.wardrobeItems at parse time for back-compat with
  // older backups. Nothing to restore here.

  // 21. Character Plugin Data (depends on characters)
  const characterPluginDataTally = new OutcomeTally();
  moduleLogger.debug('Restoring character plugin data', {
    entries: data.characterPluginData?.length ?? 0,
    valuesAreDecoded: data.manifest?.characterPluginDataDecoded === true,
  });
  for (const cpd of data.characterPluginData || []) {
    await restoreRow(characterPluginDataTally, 'character plugin data for plugin', String(cpd.pluginName), cpd.id, async () => {
      const { id, createdAt, updatedAt, ...cpdData } = cpd;
      const value = archivedPluginData(cpdData.data, data.manifest);
      await globalRepos.characterPluginData.create({ ...cpdData, data: value }, { id: cpd.id, ...archivedTimestamps(cpd) });
    });
  }

  // 22. Conversation Annotations (depends on chats). The writers' seats a
  // backup made before 5.0.3 does not name were filled in with the repairs of
  // the file's rows, where they are certain (#1017).
  const conversationAnnotationsTally = new OutcomeTally();
  moduleLogger.debug('Restoring conversation annotations', {
    annotations: data.conversationAnnotations?.length ?? 0,
  });
  for (const annotation of data.conversationAnnotations || []) {
    await restoreRow(conversationAnnotationsTally, 'conversation annotation', String(annotation.id), annotation.id, async () => {
      const { id, createdAt, updatedAt, ...annotationData } = annotation;
      const participantId = annotation.participantId ?? null;
      await globalRepos.conversationAnnotations.create({ ...annotationData, participantId }, { id: annotation.id, ...archivedTimestamps(annotation) });
    });
  }

  // ========================================================================
  // Format-3 entities (depend on the entities created above)
  // ========================================================================

  // 22a. Document store mount points. The archive carries these rows as the
  // raw `SELECT *` gave them up — pattern arrays as JSON text, `enabled` as
  // INTEGER 0/1 — so coerce back to domain shape or every row is rejected by
  // the repository schema and the stores come back unreachable.
  //
  // Store names are one case-insensitive namespace (bug 186): a store keeps
  // its archived name when it is free, otherwise takes the next ` (N)` —
  // the case in new-account mode, where the archive's stores arrive beside
  // the instance's own. The archive's createdAt is kept, since a retired
  // vault's name is stamped with it. The reconcile at the end of the
  // restore then names each live vault after its character.
  let docMountPointsRestored = 0;
  const restoredMountPointIds = new Set<string>();
  const takenStoreNames = new Set((await globalRepos.docMountPoints.findAll()).map((mp) => mp.name));
  for (const mp of data.docMountPoints || []) {
    try {
      const { id, createdAt, updatedAt, ...mpData } = coerceDocMountPointRow(mp);
      const name = nextUniqueMountPointName(takenStoreNames, mpData.name);
      if (name !== mpData.name) {
        moduleLogger.debug('Restored document store under a free name', { mountPointId: mp.id, archived: mpData.name, name });
      }
      // A scan that was running when the backup was made does not run here, and
      // its claim would keep the scan at the end (28) from the store.
      const scanStatus = mpData.scanStatus === 'scanning' ? 'idle' : mpData.scanStatus;
      // A frozen store that reads a folder is put out of sight: the path is the
      // archive's, and may be another folder here. A person unfreezes it once they
      // have looked at the path, and the scan that starts then makes it readable.
      const unopened = !mpData.enabled && mpData.mountType !== 'database';
      await globalRepos.docMountPoints.create(
        { ...mpData, name, scanStatus, ...(unopened ? { lastScannedAt: null } : {}) },
        { id: mp.id, ...(createdAt ? { createdAt } : {}) },
      );
      if (unopened) {
        moduleLogger.debug('Restored a frozen folder store out of sight', { mountPointId: mp.id, mountType: mpData.mountType });
        warnings.push(`Document store "${name}" reads a folder (${mpData.basePath || 'no path'}) and was frozen in the backup, so nothing in the folder can be read yet. Check its path, and unfreeze the store in the Scriptorium to open it.`);
      }
      takenStoreNames.add(name);
      restoredMountPointIds.add(mp.id);
      docMountPointsRestored++;
    } catch (error) {
      warnings.push(`Failed to restore document store "${mp.name}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore doc mount point', { mountPointId: mp.id, error });
    }
  }

  // 22a-i. An entity bound to an archived store (6 / 13 / 13a) whose store
  // row just failed to restore would point at nothing, and every read of it
  // would throw. Give it a fresh store populated from its backup row — what
  // the create path would have done.
  for (const { character, mountPointId } of boundCharacters) {
    if (restoredMountPointIds.has(mountPointId)) continue;
    // An archived character is a tombstone: never provision it a vault.
    if (character.archivedAt) {
      warnings.push(`The archived character "${character.name}" could not be restored readable, because its vault could not be restored`);
      moduleLogger.warn('Archived character vault failed to restore; tombstone left unhealed', { characterId: character.id, mountPointId });
      continue;
    }
    try {
      // The backup's own record carries the content; a fresh vault gets it
      // (the same provisioning a create performs — never a raw row, #148).
      await writingThrough('restore', () => globalRepos.characters.provisionOfficialStore({ ...character, characterDocumentMountPointId: null }));
      warnings.push(`The character "${character.name}" was given a fresh vault because its own could not be restored`);
      moduleLogger.warn('Re-provisioned a character vault whose archived store failed to restore', { characterId: character.id, mountPointId });
    } catch (error) {
      warnings.push(`Failed to give the character "${character.name}" a vault: ${publicErrorMessage(error)}`);
      moduleLogger.error('Failed to re-provision character vault after restore', { characterId: character.id, mountPointId }, toError(error));
    }
  }
  const reprovisionStores = [
    ...boundProjects.map(({ project, mountPointId }) => ({ kind: 'project', entity: project, mountPointId, provision: () => globalRepos.projects.provisionOfficialStore(project) })),
    ...boundGroups.map(({ group, mountPointId }) => ({ kind: 'group', entity: group, mountPointId, provision: () => globalRepos.groups.provisionOfficialStore(group) })),
  ];
  for (const { kind, entity, mountPointId, provision } of reprovisionStores) {
    if (restoredMountPointIds.has(mountPointId)) continue;
    try {
      await writingThrough('restore', provision);
      warnings.push(`The ${kind} "${entity.name}" was given a fresh store because its own could not be restored`);
      moduleLogger.warn('Re-provisioned an official store whose archived store failed to restore', { kind, id: entity.id, mountPointId });
    } catch (error) {
      warnings.push(`Failed to give the ${kind} "${entity.name}" a store: ${publicErrorMessage(error)}`);
      moduleLogger.error('Failed to re-provision official store after restore', { kind, id: entity.id, mountPointId }, toError(error));
    }
  }
  moduleLogger.info('Restored entities bound to their archived stores', {
    characters: boundCharacters.length,
    projects: boundProjects.length,
    groups: boundGroups.length,
    storesCarried: (data.docMountPoints || []).length,
    storesRestored: restoredMountPointIds.size,
  });

  // 22a-bis. Files (deferred from step 5). The mount points now exist, so a
  // project's file can go into its official store (13). One for Quilltap
  // Uploads waits longer: the pointer still names the store this instance had
  // before the restore, until 22o.
  //
  // Only a backup made before 4.19 carries `files.json` (the retired
  // `files` table; refactor 4.17 Phase 11). Its rows are folded into the
  // links, meta and aliases the backup carries, and no `files` row is
  // written for any of them. In new-account mode, file IDs are remapped but
  // on-disk filenames use original IDs: `parsedFiles` (original) for disk
  // lookup, `legacyFiles` (remapped) for everything written.
  //
  // Bug 12: a second-generation archive (a backup of an instance that was
  // itself restored) already carries the doc-store rows (file/link/blob) for
  // a project-less user file — its storageKey points at an archived mount
  // blob that 22c–22f restore verbatim, and its link already sits at
  // `restored/<name>`. Re-ingesting it below would mint a *new* blob + link
  // at that same path (the replay gets there first), so 22d's archived link
  // then collides on UNIQUE(mountPointId, relativePath) and loses its id, and
  // the store rows duplicate one more copy per generation. So detect the
  // carried rows and skip the replay: the fold maps each to the archived
  // link that holds its bytes. First-generation archives are unaffected —
  // their files' bytes aren't yet in a mount blob, so the storageKey isn't a
  // `mount-blob:` key and the replay runs as before.
  const legacyFiles = data.files ?? [];
  const parsedFiles = parsedData.files ?? [];
  const carriedStorageKeyFor = makeCarriedStoreRowsResolver(
    parsedData.docMountBlobs || [],
    data.docMountBlobs || [],
    parsedData.docMountPoints || [],
    data.docMountPoints || [],
  );

  // Each row's carried key (null: its bytes are in no store the backup
  // carries, so the replay re-ingests them), by index.
  const carriedStorageKeys = legacyFiles.map((_file, i) => carriedStorageKeyFor(parsedFiles[i]?.storageKey));

  // The archived files.json folded into link identity (refactor 4.17 file
  // identity §5.9, Phase 10), before anything is written: each carried row
  // matched to the archived link that holds its bytes, by the 4.17
  // migration's rule, with the aliases and link meta that gives. Pure over
  // the backup's own rows, links, blobs, aliases and meta, as about to be
  // written (remapped in new-account mode). Its meta lands at 22d-ter, its
  // map, aliases and the rows' captions, projects and folders at 22p.
  const foldInput = {
    rows: legacyFiles.map((file, i) => ({
      row: file,
      archivedId: parsedFiles[i]?.id ?? file.id,
      carriedStorageKey: carriedStorageKeys[i],
    })),
    links: (data.docMountFileLinks || []).map(link => ({
      id: link.id,
      fileId: link.fileId,
      mountPointId: link.mountPointId,
      relativePath: link.relativePath,
      fileName: link.fileName,
      originalFileName: link.originalFileName ?? null,
      createdAt: link.createdAt,
    })),
    blobs: (data.docMountBlobs || []).map(blob => ({ id: blob.id, fileId: blob.fileId })),
    aliases: (data.docMountLinkAliases || []).filter(alias => DocMountLinkAliasSchema.safeParse(alias).success),
    linkIdsWithMeta: (data.docMountLinkMeta || []).map(meta => meta.linkId),
  };
  let fileFold: ReturnType<typeof foldLegacyFileRows>;
  try {
    fileFold = foldLegacyFileRows(foldInput);
    moduleLogger.debug('Folded the backup\'s file rows into link identity', fileFold.result);
    if (fileFold.result.unmatched > 0) {
      // A carried row no archived link holds: its upload was deleted from
      // its store while the row stayed, so it named nothing the source
      // instance showed. There is no `files` row to restore it as; it is
      // counted in the one warning about files left out (22o-ii).
      moduleLogger.debug('Left out backup file rows no stored copy holds', { unmatched: fileFold.result.unmatched });
    }
  } catch (error) {
    // A backup whose rows the fold cannot read still restores; only the
    // replayed rows are re-addressed then.
    warnings.push(`Failed to match the backup's files to their stored copies: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Failed to fold the backup\'s file rows; carried rows keep their ids', { error });
    fileFold = foldLegacyFileRows({ rows: [], links: [], blobs: [], aliases: [], linkIdsWithMeta: [] });
  }

  // The rows the replay re-ingested, with the links their writes made, for 22p.
  const replayedFileRows: ReplayedFileRow[] = [];
  // Rows whose bytes are nowhere: not in the backup, not on this instance.
  let filesWithoutBytes = 0;
  // Rows filed for a project that is not here (the backup did not carry it,
  // or it failed to restore): replayed into Uploads `restored/` instead.
  let filesOfAbsentProjects = 0;
  // Whether each project a replayed row names is here (restored at 13, or
  // already present), read once per project. The raw row: a project bound
  // to its archived store has no store content to overlay until 22e.
  const projectHereMemo = new Map<string, boolean>();
  const isProjectHere = async (projectId: string): Promise<boolean> => {
    let here = projectHereMemo.get(projectId);
    if (here === undefined) {
      here = !!(await repos.projects.findByIdRaw(projectId));
      projectHereMemo.set(projectId, here);
    }
    return here;
  };

  // Re-ingest one user file's bytes through the bridges, with what its row
  // knew beside the new link (meta, subjects, caption, the project it was
  // filed for, and for a project-less file the folder it recorded, since
  // `restored/` is flat); no `files` row is written. The bridges may
  // transcode bytes (bitmaps → WebP); the link records what was stored.
  const replayFile = async (file: (typeof legacyFiles)[number], originalFile: (typeof parsedFiles)[number]): Promise<void> => {
    const fileBuffer = await readReplayBytes(rootPath, originalFile, data.manifest?.backupFormat);
    if (!fileBuffer) {
      filesWithoutBytes++;
      moduleLogger.debug('Backup file row has its bytes nowhere; leaving it out', { fileId: file.id, name: file.originalFilename });
      return;
    }
    // Project-bound files restore into the project mount (via FSM →
    // project-store-bridge). Project-less files land in the Quilltap
    // Uploads mount under restored/, not the catch-all _general/. A row
    // filed for a project that is not here has no store to go to and must
    // not name the project as a subject (it would name nothing): it lands
    // under restored/ too, as the carried rows' facts do (22p).
    let projectId = file.projectId ?? null;
    if (projectId && !(await isProjectHere(projectId))) {
      filesOfAbsentProjects++;
      moduleLogger.debug('Backup file row\'s project is not here; replaying it into Uploads', { fileId: file.id, projectId });
      projectId = null;
    }
    const written = linkMetaFromFileRow(file);
    const refiledFromFolder = projectId ? null : recordedFolderOf(file.folderPath);
    const subjects = [...(written?.subjects ?? []), ...(projectId ? [projectId] : [])];
    const { linkId: restoredLinkId } = await writingThrough('restore', () => writeLibraryFileBytes({
      filename: file.originalFilename,
      content: fileBuffer,
      contentType: file.mimeType,
      projectId,
      folderPath: file.folderPath,
      subfolder: 'restored',
      ...(file.description ? { description: file.description } : {}),
      ...(written
        ? {
            meta: { ...written.meta, ...(refiledFromFolder ? { refiledFromFolder } : {}) },
            subjects: Array.from(new Set(subjects)),
          }
        : {}),
    }));
    replayedFileRows.push({ id: file.id, archivedId: originalFile.id, linkId: restoredLinkId });
    moduleLogger.debug('Replayed a backup file row as a stored file', {
      fileId: file.id,
      linkId: restoredLinkId,
      projectId,
      refiledFromFolder,
    });
  };

  // A project bound to its archived store (13) has no link to it until 22h,
  // and the bridge finds a project's store through its links — so a file of
  // that project that still needs its bytes re-ingested waits until then,
  // when it lands as an ordinary write into the populated store.
  const boundProjectIds = new Set(boundProjects.map(({ project }) => project.id));
  const deferredFileIndices: number[] = [];
  // Files that go into Quilltap Uploads, replayed once its pointer names a
  // store that is there (22o-ii).
  const uploadsFileIndices: number[] = [];

  for (let i = 0; i < legacyFiles.length; i++) {
    const file = legacyFiles[i];
    const originalFile = parsedFiles[i]; // original IDs for disk lookup
    try {
      // Carried store rows (Bug 12): skip the replay. The fold maps the row
      // to the archived link that holds its bytes. This covers
      // project-bound files too: with the project bound to its archived
      // store (bug 185), a replay would write into the very store whose
      // archived link for the file lands at 22d and would collide with it.
      if (carriedStorageKeys[i]) continue;

      if (file.projectId && boundProjectIds.has(file.projectId)) {
        deferredFileIndices.push(i);
        continue;
      }

      if (!file.projectId || !(await isProjectHere(file.projectId))) {
        uploadsFileIndices.push(i);
        continue;
      }

      await replayFile(file, originalFile);
    } catch (error) {
      warnings.push(`Failed to restore file "${file.originalFilename}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore file', { fileId: file.id, error });
    }
  }

  // 22a-ter. Character archive bundles: each bundle's encrypted bytes and its
  // `bundle.json` sidecar back under `files/<id>/` (refactor 4.17 Phase 11).
  // A 4.19 backup carries them as such; an older one as `ARCHIVE` rows,
  // read into sidecars when the backup was parsed. In new-account mode the
  // bundle took a new id, which `characters.archiveFileId` followed. A
  // bundle already here under that id (one a replace restore spared) is
  // kept as it is.
  let archiveBundlesRestored = 0;
  let archiveBundlesWithoutBytes = 0;
  for (const bundle of data.archiveBundles ?? []) {
    const id = bundle.sidecar.id;
    try {
      if (archiveBundleExistsSync(id)) {
        if (!(await readArchiveSidecar(id))) await writeArchiveSidecar(bundle.sidecar);
        moduleLogger.debug('Archive bundle already here; kept', { archiveFileId: id });
        continue;
      }
      const bytes = await getArchiveBundleFromExtractedBackup(rootPath, bundle);
      if (!bytes) {
        archiveBundlesWithoutBytes++;
        continue;
      }
      await writeArchiveBundleBytes(id, bytes);
      await writeArchiveSidecar(bundle.sidecar);
      archiveBundlesRestored++;
    } catch (error) {
      warnings.push(`Failed to restore the archived character bundle "${bundle.sidecar.originalFilename}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore an archive bundle', { archiveFileId: id, error });
    }
  }
  if (archiveBundlesWithoutBytes > 0) {
    warnings.push(`${archiveBundlesWithoutBytes} archived character bundle(s) were described in the backup without their contents and were left out`);
  }
  moduleLogger.debug('Restored archive bundles', {
    carried: data.archiveBundles?.length ?? 0,
    restored: archiveBundlesRestored,
    withoutBytes: archiveBundlesWithoutBytes,
  });

  // 22b. Document store folders — sort by path length so parents precede
  // children (parentId is a self-FK into the same table).
  const docMountFolderTally = new OutcomeTally();
  const sortedFolders = [...(data.docMountFolders || [])].sort(
    (a, b) => (a.path?.length ?? 0) - (b.path?.length ?? 0)
  );
  for (const folder of sortedFolders) {
    const { id, createdAt, updatedAt, ...folderData } = folder;
    await restoreRow(docMountFolderTally, 'doc-store folder', folder.name, folder.id, () => globalRepos.docMountFolders.create(folderData, { id: folder.id, ...archivedTimestamps(folder) }));
  }

  // 22c. Document store file content rows (content-addressed by sha256).
  const docMountFilesTally = new OutcomeTally();
  for (const file of data.docMountFiles || []) {
    await restoreRow(docMountFilesTally, 'doc-store file row', String(file.id), file.id, async () => {
      const { id, createdAt, updatedAt, ...fileData } = file;
      await globalRepos.docMountFiles.create(fileData, { id: file.id, ...archivedTimestamps(file) });
    });
  }

  // 22d. Document store file links (hard links to file content). Same
  // storage-type coercion as 22a — the three policy flags arrive as
  // INTEGER 0/1 and the schema demands booleans.
  // `chunkCount` goes in as the archive holds it, and is checked in 22g.
  const docMountFileLinksTally = new OutcomeTally();
  for (const link of data.docMountFileLinks || []) {
    await restoreRow(docMountFileLinksTally, 'doc-store file link', String(link.relativePath), link.id, async () => {
      const { id, createdAt, updatedAt, ...linkData } = coerceDocMountFileLinkRow(link);
      await globalRepos.docMountFileLinks.create(linkData, { id: link.id, ...archivedTimestamps(link) });
    });
  }

  // 22d-i. The repairs that go straight after the links: a link or a folder
  // whose folder row is gone is filed by its path (#1110, #1118), before any
  // later step finds a file's folder.
  await repairWrittenRows('links-in', manifest, { written, warnings });

  // 22d-bis. Link aliases: each retired files.id the 4.17 reference rewrite
  // re-addressed, and its link (refactor 4.17 file identity §5.4). Put back
  // as they were (`INSERT OR IGNORE`: an alias already here is kept); restore
  // never translates ids through them. In new-account mode the link follows
  // its remap and the retired id stays verbatim, since the text that quotes
  // it is not rewritten.
  let docMountLinkAliasesRestored = 0;
  const carriedAliases = data.docMountLinkAliases || [];
  if (carriedAliases.length > 0) {
    try {
      const validAliases = carriedAliases.filter(alias => DocMountLinkAliasSchema.safeParse(alias).success);
      if (validAliases.length < carriedAliases.length) {
        warnings.push(`${carriedAliases.length - validAliases.length} link alias(es) in the backup were malformed and were skipped`);
      }
      docMountLinkAliasesRestored = await globalRepos.docMountLinkAliases.addAliases(validAliases);
      moduleLogger.debug('Restored link aliases', {
        carried: carriedAliases.length,
        valid: validAliases.length,
        restored: docMountLinkAliasesRestored,
      });
    } catch (error) {
      warnings.push(`Failed to restore link aliases: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore link aliases', { error });
    }
  }

  // 22d-ter. Link meta and subjects: what a files row knew, beside its link
  // (refactor 4.17 file identity §5.5, Phase 7). Put back as they were
  // (`INSERT OR IGNORE`), for links this restore brought back; a row whose
  // link did not land names nothing and is skipped. In new-account mode
  // the link, the tags and the subject ids have followed their remaps. A
  // backup made before 4.18 carries none: the file fold's meta, planned
  // from its rows for the links it matched, lands right after.
  let docMountLinkMetaRestored = 0;
  let docMountLinkSubjectsRestored = 0;
  const carriedLinkMeta = data.docMountLinkMeta || [];
  const carriedLinkSubjects = data.docMountLinkSubjects || [];
  if (carriedLinkMeta.length > 0 || carriedLinkSubjects.length > 0) {
    try {
      const validMeta = carriedLinkMeta.flatMap(row => {
        const parsed = DocMountLinkMetaSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      });
      const validSubjects = carriedLinkSubjects.flatMap(row => {
        const parsed = DocMountLinkSubjectSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      });
      const malformed = (carriedLinkMeta.length - validMeta.length) + (carriedLinkSubjects.length - validSubjects.length);
      if (malformed > 0) {
        warnings.push(`${malformed} link meta or subject row(s) in the backup were malformed and were skipped`);
      }
      const added = await globalRepos.docMountLinkMeta.addRows(validMeta, validSubjects);
      docMountLinkMetaRestored = added.meta;
      docMountLinkSubjectsRestored = added.subjects;
      moduleLogger.debug('Restored link meta and subjects', {
        carriedMeta: carriedLinkMeta.length,
        carriedSubjects: carriedLinkSubjects.length,
        restoredMeta: added.meta,
        restoredSubjects: added.subjects,
      });
    } catch (error) {
      warnings.push(`Failed to restore link meta: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore link meta', { error });
    }
  }
  let foldedLinkMetaWritten = 0;
  if (fileFold.meta.length > 0 || fileFold.subjects.length > 0) {
    try {
      const added = await globalRepos.docMountLinkMeta.addRows(fileFold.meta, fileFold.subjects);
      foldedLinkMetaWritten = added.meta;
      moduleLogger.debug('Wrote link meta for the backup\'s file rows', {
        plannedMeta: fileFold.meta.length,
        plannedSubjects: fileFold.subjects.length,
        written: added,
      });
    } catch (error) {
      warnings.push(`Failed to record link meta for restored files: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to record link meta for restored files', { error });
    }
  }

  // 22e. Document store text documents (database-backed text content).
  const docMountDocumentsTally = new OutcomeTally();
  for (const doc of data.docMountDocuments || []) {
    await restoreRow(docMountDocumentsTally, 'doc-store document', String(doc.id), doc.id, async () => {
      const { id, createdAt, updatedAt, ...docData } = doc;
      await globalRepos.docMountDocuments.create(docData, { id: doc.id, ...archivedTimestamps(doc) });
    });
  }

  // 22f. Document store binary blobs (metadata rows + bytes from disk).
  // Bytes were staged in mount-blobs/<blobId> at backup time. We restore
  // them by writing the metadata row + bytes directly to the mount-index
  // DB so we preserve the original blob id (a UNIQUE column on fileId).
  let docMountBlobsRestored = 0;
  if ((data.docMountBlobs || []).length > 0) {
    // In new-account mode the metadata id is remapped but the bytes on
    // disk are still keyed by the *original* id. Pair them by index, the
    // same trick used for user files higher up.
    const originalBlobs = parsedData.docMountBlobs || [];
    const blobsDir = path.join(rootPath, 'mount-blobs');
    const mountIndexDb = isMountIndexDegraded() ? null : getRawMountIndexDatabase();
    if (!mountIndexDb) {
      warnings.push('Doc-store blobs were not restored — mount-index database is unavailable');
    } else {
      const insert = mountIndexDb.prepare(
        `INSERT INTO "doc_mount_blobs" (id, fileId, sha256, sizeBytes, storedMimeType, data, createdAt, updatedAt)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (let i = 0; i < (data.docMountBlobs || []).length; i++) {
        const blob = (data.docMountBlobs || [])[i];
        const original = originalBlobs[i] ?? blob;
        try {
          // The id comes from the archive's own JSON; the read is held
          // inside mount-blobs/ and must be a regular file.
          const bytes = await readArchiveFile(blobsDir, original.id);
          insert.run(
            blob.id,
            blob.fileId,
            blob.sha256,
            blob.sizeBytes,
            blob.storedMimeType,
            bytes,
            blob.createdAt,
            blob.updatedAt
          );
          docMountBlobsRestored++;
        } catch (error) {
          warnings.push(`Failed to restore doc-store blob ${blob.id}: ${publicErrorMessage(error)}`);
          moduleLogger.warn('Failed to restore doc mount blob', { blobId: blob.id, error });
        }
      }
    }
  }

  // 22f-bis. Legacy wardrobe items (deferred from step 19). The doc-store
  // mounts, folders, and file rows now exist (22a–22f), so each character's
  // Character Vault resolves. `wardrobe.create` therefore writes these
  // straight into the vault document store (its sole home); it no longer
  // falls back to a SQL `wardrobe_items` row. Post-cutover backups carry
  // their wardrobe as `Wardrobe/*.md` documents (already restored above), so
  // this loop only fires for older, pre-cutover backups and for items an
  // upgrade had not yet put into a vault. A shared item (no character) goes into Quilltap
  // General, whose pointer still names the store this instance had before the
  // restore, so those wait for 22o-iii.
  const restoreWardrobeItem = async (item: NonNullable<typeof data.wardrobeItems>[number]): Promise<void> => {
    const { id, createdAt, updatedAt, ...itemData } = item;
    await restoreRow(wardrobeItemTally, 'wardrobe item', item.title, item.id, async () => {
      // `wardrobe.create` refuses when General is gone, but not when it is
      // kept in a folder, where the item would be lost without an error.
      if (item.characterId == null && !(await resolveInstanceStore(getGeneralMountPointId, 'Quilltap General'))) {
        throw new Error('Quilltap General is not there');
      }
      return writingThrough('restore', () => globalRepos.wardrobe.create(itemData, { id: item.id, ...archivedTimestamps(item) }));
    });
  };
  const sharedWardrobeItems: NonNullable<typeof data.wardrobeItems> = [];
  for (const item of data.wardrobeItems || []) {
    if (item.characterId == null) sharedWardrobeItems.push(item);
    else await restoreWardrobeItem(item);
  }

  // 22f-ter. Item picture pointers (new-account mode). The stores and the
  // picture links are in place; each item's own file still names its picture by
  // the id from before the remap.
  const tombstonedVaults = new Set(
    data.characters
      .filter((c) => c.archivedAt && c.characterDocumentMountPointId)
      .map((c) => c.characterDocumentMountPointId as string)
  );
  if (itemPictureFixes.length > 0) {
    warnings.push(...await writingThrough('restore', () => repointItemPictures(itemPictureFixes, tombstonedVaults)));
  }

  // 22g. Document store embedded chunks. The repo's create() accepts the
  // chunk in serialised form; the schema rehydrates embedding as Float32Array.
  const docMountChunksTally = new OutcomeTally();
  for (const chunk of data.docMountChunks || []) {
    await restoreRow(docMountChunksTally, 'doc-store chunk', String(chunk.id), chunk.id, async () => {
      const { id, createdAt, updatedAt, ...chunkData } = chunk;
      await globalRepos.docMountChunks.create(chunkData as unknown as Parameters<typeof globalRepos.docMountChunks.create>[0], { id: chunk.id, ...archivedTimestamps(chunk) });
    });
  }

  // A link whose chunks did not all come (a compact backup, one that could not
  // read them, a row refused above) must not say that it has them, or no scan
  // makes them again. The stores are scanned at the end (28).
  let linksWithoutChunks = 0;
  try {
    linksWithoutChunks = await globalRepos.docMountFileLinks.settleChunkCounts();
  } catch (error) {
    warnings.push(`Failed to check which restored files lack their search data; the next start checks again: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Failed to check the chunk counts of restored links', { error: getErrorMessage(error) });
  }

  // 22h. Project ↔ document-store links.
  const projectDocMountLinksTally = new OutcomeTally();
  for (const link of data.projectDocMountLinks || []) {
    await restoreRow(projectDocMountLinksTally, 'project↔store link', String(link.id), link.id, async () => {
      const { id, createdAt, updatedAt, ...linkData } = link;
      await globalRepos.projectDocMountLinks.create(linkData, { id: link.id, ...archivedTimestamps(link) });
    });
  }

  // 22h-bis. Files of projects bound to their archived stores whose bytes
  // still needed re-ingesting (deferred from 22a-bis). The links just
  // restored let the bridge find each project's store.
  for (const i of deferredFileIndices) {
    const file = legacyFiles[i];
    try {
      await replayFile(file, parsedFiles[i]);
    } catch (error) {
      warnings.push(`Failed to restore file "${file.originalFilename}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore deferred project file', { fileId: file.id, projectId: file.projectId, error });
    }
  }
  if (deferredFileIndices.length > 0) {
    moduleLogger.debug('Replayed deferred project files', { count: deferredFileIndices.length });
  }

  // 22h-ter. The legacy files/<projectId>/ directories of projects that
  // named no official store when the backup was made (4.19 on; an older
  // backup carried them as files.json rows, replayed above). Every restored
  // project has a store now (13: a fresh one for a project the backup gave
  // none), so each file goes into its project's store at the same relative
  // path, where the doc tools read the project's files; a taken name gets
  // a numbered suffix, never an overwrite (`legacy-project-files.ts`).
  let legacyProjectFilesRestored = 0;
  if ((data.legacyProjectFiles?.length ?? 0) > 0) {
    const legacy = await writingThrough('restore', () => restoreLegacyProjectFiles(rootPath, data.legacyProjectFiles ?? [], warnings));
    legacyProjectFilesRestored = legacy.restored;
  }

  // 22h-i. Group ↔ document-store links (a group's *additional* linked stores;
  // the official store rides on the group row). Mirror of projectDocMountLinks.
  const groupDocMountLinksTally = new OutcomeTally();
  for (const link of data.groupDocMountLinks || []) {
    await restoreRow(groupDocMountLinksTally, 'group↔store link', String(link.id), link.id, async () => {
      const { id, createdAt, updatedAt, ...linkData } = link;
      await globalRepos.groupDocMountLinks.create(linkData, { id: link.id, ...archivedTimestamps(link) });
    });
  }

  // 22h-ii. Group ↔ character membership. groupId/characterId both reference
  // main-DB rows already restored above (groups at 13a, characters at 6).
  const groupCharacterMembersTally = new OutcomeTally();
  for (const member of data.groupCharacterMembers || []) {
    await restoreRow(groupCharacterMembersTally, 'group membership', String(member.id), member.id, async () => {
      const { id, createdAt, updatedAt, ...memberData } = member;
      await globalRepos.groupCharacterMembers.create(memberData, { id: member.id, ...archivedTimestamps(member) });
    });
  }

  // 22i. Chat documents (Document Mode pane state per chat).
  const chatDocumentsTally = new OutcomeTally();
  for (const cd of data.chatDocuments || []) {
    await restoreRow(chatDocumentsTally, 'chat document', String(cd.id), cd.id, async () => {
      const { id, createdAt, updatedAt, ...cdData } = cd;
      await globalRepos.chatDocuments.create(cdData, { id: cd.id, ...archivedTimestamps(cd) });
    });
  }

  // 22i-ii. Inform rows. Consumed rows come back too: the row a past turn
  // consumed is what lets a swipe of that turn re-apply the same passage.
  // Must follow the chats (13/14) and their replayed transcripts, since the
  // row points at a seat, at the Host record message and, once consumed, at
  // the assistant message that carried it.
  const chatInformsTally = new OutcomeTally();
  for (const inform of data.chatInforms || []) {
    await restoreRow(chatInformsTally, 'inform', String(inform.id), inform.id, async () => {
      const { id, createdAt, updatedAt, ...informData } = inform;
      await globalRepos.chatInforms.create(informData, { id: inform.id, ...archivedTimestamps(inform) });
    });
  }
  moduleLogger.debug('Restored chat informs', {
    total: (data.chatInforms || []).length,
    restored: chatInformsTally.written,
  });

  // 22i-iii. Running histories, the scene-close ledger, filings and sweep
  // cursors. After the projects, groups and chats they point at; the
  // cursors carry over so a restored instance does not sweep the same
  // messages again. An owner keeps one history (the unique owner index):
  // when the instance already has one for the backup history's owner (the
  // General history, on a new-account restore) the backup's merges onto it,
  // and its filings and cursors follow through `historyIds`.
  const historiesTally = new OutcomeTally();
  const historyIds = new Map<string, string>();
  for (const history of data.histories || []) {
    const outcome = await restoreRow(historiesTally, 'history', String(history.id), history.id, async () => {
      const { id, createdAt, updatedAt, ...row } = history;
      await globalRepos.histories.create(row, { id: history.id, ...archivedTimestamps(history) });
    }, () => globalRepos.histories.findByOwner(history.ownerKind, history.ownerId ?? null));
    if (outcome.id && outcome.id !== history.id) {
      historyIds.set(history.id, outcome.id);
      moduleLogger.debug('Backup history merged onto the instance\'s history of the same owner', {
        backupHistoryId: history.id,
        historyId: outcome.id,
        ownerKind: history.ownerKind,
      });
    }
  }
  const historyIdOf = (id: string) => historyIds.get(id) ?? id;
  const chatSceneClosesTally = new OutcomeTally();
  for (const close of data.chatSceneCloses || []) {
    await restoreRow(chatSceneClosesTally, 'scene close', String(close.id), close.id, async () => {
      const { id, createdAt, updatedAt, ...row } = close;
      await globalRepos.chatSceneCloses.create(row, { id: close.id, ...archivedTimestamps(close) });
    });
  }
  const historyFilingsTally = new OutcomeTally();
  for (const filing of data.historyFilings || []) {
    await restoreRow(historyFilingsTally, 'history filing', String(filing.id), filing.id, async () => {
      const { id, createdAt, updatedAt, ...row } = filing;
      await globalRepos.historyFilings.create({ ...row, historyId: historyIdOf(row.historyId) }, { id: filing.id, ...archivedTimestamps(filing) });
    });
  }
  const historySweepCursorsTally = new OutcomeTally();
  for (const cursor of data.historySweepCursors || []) {
    await restoreRow(historySweepCursorsTally, 'history sweep cursor', String(cursor.id), cursor.id, async () => {
      await globalRepos.historySweepCursors.setCursor(historyIdOf(cursor.historyId), cursor.chatId, cursor.lastMessageId, cursor.lastMessageAt);
    });
  }
  moduleLogger.debug('Restored histories and scene closes', {
    histories: historiesTally.written,
    chatSceneCloses: chatSceneClosesTally.written,
    historyFilings: historyFilingsTally.written,
    historySweepCursors: historySweepCursorsTally.written,
  });

  // 22k. Conversation chunks (semantic chunks with embeddings).
  const conversationChunksTally = new OutcomeTally();
  for (const chunk of data.conversationChunks || []) {
    await restoreRow(conversationChunksTally, 'conversation chunk', String(chunk.id), chunk.id, async () => {
      const { id, createdAt, updatedAt, ...chunkData } = chunk;
      // The repo's create accepts ConversationChunkInput; embeddings come
      // through as number[] and the Zod transform rehydrates them.
      await globalRepos.conversationChunks.create(
        chunkData as unknown as Parameters<typeof globalRepos.conversationChunks.create>[0],
        { id: chunk.id, ...archivedTimestamps(chunk) }
      );
    });
  }

  // 22l. TF-IDF vocabularies (one per BUILTIN embedding profile).
  const tfidfVocabulariesTally = new OutcomeTally();
  for (const voc of data.tfidfVocabularies || []) {
    await restoreRow(tfidfVocabulariesTally, 'TF-IDF vocabulary', String(voc.id), voc.id, async () => {
      const { id, createdAt, updatedAt, ...vocData } = withoutLegacyOwner(voc);
      await globalRepos.tfidfVocabularies.create(
        vocData,
        { id: voc.id, ...archivedTimestamps(voc) }
      );
    });
  }

  // 22m. Embedding status flags.
  const embeddingStatusTally = new OutcomeTally();
  for (const es of data.embeddingStatus || []) {
    await restoreRow(embeddingStatusTally, 'embedding status', String(es.id), es.id, async () => {
      const { id, createdAt, updatedAt, ...esData } = withoutLegacyOwner(es);
      await globalRepos.embeddingStatus.create(
        esData,
        { id: es.id, ...archivedTimestamps(es) }
      );
    });
  }

  // 22n. Text replacement rules (global; no userId, no FKs). Insert each row
  // through the repository so its unique-conflict guard applies. Replace mode
  // truncates the table first (delete-service), so conflicts here only arise
  // in new-account mode against pre-existing rules — swallow those and keep going,
  // matching the tolerance of the other restore loops.
  let textReplacementRulesRestored = 0;
  for (const rule of data.textReplacementRules || []) {
    try {
      const { id, createdAt, updatedAt, ...ruleData } = rule;
      await globalRepos.textReplacementRules.create(ruleData, { id: rule.id, ...archivedTimestamps(rule) });
      textReplacementRulesRestored++;
    } catch (error) {
      if (error instanceof TextReplacementRuleConflictError) {
        moduleLogger.debug('Skipping duplicate text replacement rule on restore', {
          fromText: rule.fromText,
          caseSensitive: rule.caseSensitive,
        });
        continue;
      }
      warnings.push(`Failed to restore text replacement rule: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore text replacement rule', { ruleId: rule.id, error });
    }
  }
  if (textReplacementRulesRestored > 0) {
    moduleLogger.debug('Restored text replacement rules', { count: textReplacementRulesRestored });
  }

  // 22n-bis. Wardrobe wear ledger (global; keyed by item id, no FKs). Written
  // as given through the repository's import/restore path — no increment.
  // Replace mode truncated the table first (delete-service); a collision on
  // (item, wearer) in any other mode takes the backup's tally. The backup's
  // rows are unique on that key already, so no pre-merge is needed.
  let wardrobeWearRestored = 0;
  const wardrobeWearRows = data.wardrobeWear || [];
  if (wardrobeWearRows.length > 0) {
    try {
      await globalRepos.wardrobeWear.upsertRows(wardrobeWearRows);
      wardrobeWearRestored = wardrobeWearRows.length;
    } catch (error) {
      warnings.push(`Failed to restore the wardrobe wear ledger: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore wardrobe wear ledger', { rowCount: wardrobeWearRows.length, error });
    }
  }
  moduleLogger.debug('Restored wardrobe wear ledger', {
    total: wardrobeWearRows.length,
    restored: wardrobeWearRestored,
  });

  // 22n-ter. Outfit history. After the chats it cascades from. Rows go in
  // whole (ids, indices, cursor); `upsertRows` logs and skips any row that
  // would break a timeline (a hand-edited second current row) rather than
  // failing the restore.
  let wardrobeHistoryRestored = 0;
  const wardrobeHistoryRows = data.wardrobeHistory || [];
  if (wardrobeHistoryRows.length > 0) {
    try {
      wardrobeHistoryRestored = await globalRepos.wardrobeHistory.upsertRows(wardrobeHistoryRows);
    } catch (error) {
      warnings.push(`Failed to restore the outfit history: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore outfit history', { rowCount: wardrobeHistoryRows.length, error });
    }
  }
  moduleLogger.debug('Restored outfit history', {
    total: wardrobeHistoryRows.length,
    restored: wardrobeHistoryRestored,
  });

  // 22n-ter-bis. Salon avatar timeline. After the chats it cascades from;
  // rows go in whole (ids preserved); a failing row is logged and skipped.
  let avatarTimelineRestored = 0;
  const avatarTimelineRows = data.avatarTimeline || [];
  if (avatarTimelineRows.length > 0) {
    try {
      avatarTimelineRestored = await globalRepos.avatarTimeline.upsertRows(avatarTimelineRows);
    } catch (error) {
      warnings.push(`Failed to restore the avatar timeline: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore avatar timeline', { rowCount: avatarTimelineRows.length, error });
    }
  }
  moduleLogger.debug('Restored avatar timeline', {
    total: avatarTimelineRows.length,
    restored: avatarTimelineRestored,
  });

  // 22n-ter-ter. The disguise ledger. After the chats it cascades from; rows
  // go in whole (ids preserved); a failing row is logged and skipped.
  let disguiseTimelineRestored = 0;
  const disguiseTimelineRows = data.disguiseTimeline || [];
  if (disguiseTimelineRows.length > 0) {
    try {
      disguiseTimelineRestored = await globalRepos.disguiseTimeline.upsertRows(disguiseTimelineRows);
    } catch (error) {
      warnings.push(`Failed to restore the disguise ledger: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore disguise ledger', { rowCount: disguiseTimelineRows.length, error });
    }
  }
  moduleLogger.debug('Restored disguise ledger', {
    total: disguiseTimelineRows.length,
    restored: disguiseTimelineRestored,
  });

  // 22n-ter-quater. Held mail. Instance-wide, no foreign keys; rows go in
  // whole (ids preserved); a failing row is logged and skipped.
  let heldMailRestored = 0;
  const heldMailRows = data.heldMail || [];
  if (heldMailRows.length > 0) {
    try {
      heldMailRestored = await globalRepos.heldMail.upsertRows(heldMailRows);
    } catch (error) {
      warnings.push(`Failed to restore held mail: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore held mail', { rowCount: heldMailRows.length, error });
    }
  }
  moduleLogger.debug('Restored held mail', {
    total: heldMailRows.length,
    restored: heldMailRestored,
  });

  // 22n-quater. The Log. Lives in the LLM logs database, so it is skipped
  // with the LLM logs when that database is degraded. Lines are written once
  // and never edited, so each keeps its id and both timestamps.
  const logEntryTally = new OutcomeTally();
  const logEntryRows = data.logEntries || [];
  if (logEntryRows.length > 0) {
    if (isLLMLogsDegraded()) {
      moduleLogger.warn('Skipping Log restore — logs database is in degraded mode', { rowCount: logEntryRows.length });
      warnings.push('Log entries were not restored because the logs database is in degraded mode');
    } else {
      for (const entry of logEntryRows) {
        const { id, createdAt, updatedAt, ...entryData } = entry;
        await restoreRow(logEntryTally, 'Log entry', entry.id, entry.id, () => globalRepos.logEntries.create(entryData, { id, createdAt, updatedAt }));
      }
    }
  }
  moduleLogger.debug('Restored Log entries', {
    total: logEntryRows.length,
    restored: logEntryTally.written,
  });

  // 22o. Instance settings — applied last because the mount-point keys
  // reference doc_mount_points that we just restored above. The archive's
  // preferences come as keys, or from a format-1–4 archive's settings row;
  // under the key classes, a replace restore writes the preferences (the
  // delete service cleared the instance's) and the settings, and a new-account
  // restore keeps the instance's own preferences and upserts the settings. The
  // state keys are put right by whose fact each is (`applyStateFacts`): with no
  // settings in the archive, too. A store pointer moves only to a store that
  // 22a really wrote.
  let instanceSettingsRestored = 0;
  const instanceSettingRows = instanceSettingRowsOfArchive(data);
  try {
    // The list of 6 goes in again as the archive's own, which a replace takes.
    const stillOwed = headShouldersOwed.filter((id) => restoredCharacterIds.has(id));
    const rowsToRestore = [
      ...instanceSettingRows.filter(({ key }) => key !== HEADSHOULDERS_OWED),
      ...(stillOwed.length > 0 ? [{ key: HEADSHOULDERS_OWED, value: JSON.stringify(stillOwed) }] : []),
    ];
    const restored = await restoreInstanceSettingRows(rowsToRestore, {
      mode,
      remapper: remapper ? instanceSettingValueRemapper(remapper) : undefined,
      restoredStoreIds: restoredMountPointIds,
    });
    instanceSettingsRestored = restored.written;
    for (const failure of restored.failed) {
      warnings.push(`Failed to restore instance setting "${failure.key}": ${failure.error}`);
    }
    moduleLogger.debug('Restored instance settings', {
      rows: instanceSettingRows.length,
      written: restored.written,
      keptExisting: restored.kept,
      skippedState: restored.skippedState,
      clearedState: restored.clearedState,
      failed: restored.failed.length,
    });
  } catch (error) {
    warnings.push(`Failed to restore the instance settings: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Failed to restore the instance settings', { rows: instanceSettingRows.length, error });
  }

  // 22o-i. The built-in stores (General, Uploads, Lantern Backgrounds). An
  // archive may carry none, or not the one its pointer names. Made only now:
  // before the archive's rows a new one would take the name theirs needs.
  const builtInStoresWarning = await writingThrough('restore', ensureBuiltInStoresOrWarning);
  if (builtInStoresWarning) warnings.push(builtInStoresWarning);
  // One that the backup has frozen comes back frozen, and the report says so.
  warnings.push(...(await restoredFrozenBuiltInStores(restoredMountPointIds)));

  // 22o-ii. The files that go into Quilltap Uploads (deferred from 22a-bis).
  // Written any sooner they failed on an instance whose Uploads store was not
  // the archive's own.
  for (const i of uploadsFileIndices) {
    const file = legacyFiles[i];
    try {
      await replayFile(file, parsedFiles[i]);
    } catch (error) {
      warnings.push(`Failed to restore file "${file.originalFilename}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore a file into Quilltap Uploads', { fileId: file.id, error });
    }
  }
  if (uploadsFileIndices.length > 0) {
    moduleLogger.debug('Replayed the files that go into Quilltap Uploads', { count: uploadsFileIndices.length });
  }
  if (filesOfAbsentProjects > 0) {
    warnings.push(`${filesOfAbsentProjects} file(s) the backup filed for a project that is not here were put in Quilltap Uploads, under restored/`);
  }
  const fileWarning = filesLeftOutWarning(filesWithoutBytes, fileFold.result.unmatched);
  if (fileWarning) {
    warnings.push(fileWarning);
    moduleLogger.warn('Backup file rows left out', { filesWithoutBytes, unmatched: fileFold.result.unmatched });
  }

  // 22o-iii. The shared legacy wardrobe items (deferred from 22f-bis), now
  // that General's pointer names a store that is there. Before 22p, which
  // re-addresses the pictures the items name.
  for (const item of sharedWardrobeItems) await restoreWardrobeItem(item);
  if (sharedWardrobeItems.length > 0) {
    moduleLogger.debug('Replayed the shared wardrobe items into Quilltap General', { count: sharedWardrobeItems.length });
  }

  // 22o-bis. The vaults' Commonplace files came from the archive too. In
  // new-account mode each names its subject by the archive's id, and one that
  // names somebody else is neither read nor rewritten, so they are readdressed
  // first. An archived character's vault is never written.
  const readdressed = remapper ? planCommonplaceReaddress(data, remapper) : [];
  let readdressFailures = 0;
  for (const { mountPointId, relativePath, content } of readdressed) {
    if (tombstonedVaults.has(mountPointId)) continue;
    try {
      await writingThrough('restore', () => writeDatabaseDocument(mountPointId, relativePath, content));
    } catch (error) {
      readdressFailures++;
      moduleLogger.warn('Failed to readdress a restored Commonplace file', { mountPointId, relativePath, error: getErrorMessage(error) });
    }
  }
  if (readdressed.length > 0) {
    moduleLogger.debug('Readdressed the restored Commonplace files', { files: readdressed.length, failed: readdressFailures });
  }
  if (readdressFailures > 0) {
    warnings.push(`${readdressFailures} memory digest ${readdressFailures === 1 ? 'file' : 'files'} in the characters' Commonplace folders could not be updated for the new copies`);
  }

  // One written before 5.0 may hold its digests out of date, one written before
  // 5.1 may name a character by an id it no longer has, and this
  // instance's marker speaks for the files it had before, so the rewrite is due
  // again unless the archive says its files were already done. It starts at the
  // end (27).
  let commonplaceMirrorsDue = false;
  try {
    commonplaceMirrorsDue = requireCommonplaceMirrorRewrite(instanceSettingRows);
  } catch (error) {
    warnings.push(`Failed to mark the characters' Commonplace files for a rewrite: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Failed to clear the Commonplace mirror marker', { error: getErrorMessage(error) });
  }

  // 22o-ter. The memories came from the archive too, and one made before 5.1 may
  // hold some that a wake had stripped, with the bundle to mend them from. The
  // repair of those is due again unless the archive says it was done. It starts
  // at the end (27a). With new ids there is no bundle that knows a row.
  let wokenMemoriesDue = false;
  if (mode === 'replace') {
    try {
      wokenMemoriesDue = requireWokenMemoryRepair(instanceSettingRows);
    } catch (error) {
      warnings.push(`Failed to mark the memories of woken characters for a repair: ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to clear the marker of the woken-memory repair', { error: getErrorMessage(error) });
    }
  }

  // 22p. Stored-file references (refactor 4.17 Phases 5 and 10). A backup
  // made before the 4.17 reference rewrite holds `files.id`s where
  // references now hold link ids, and no migration will re-address them
  // here: the file fold's map (each carried row's archived link) and the
  // replayed rows' new links are recorded as aliases, and every holder
  // (main database, project backgrounds, item pictures) is rewritten
  // through them. A newer backup holds link ids already and is unchanged.
  let refoldLinkMetaWritten = 0;
  try {
    const settled = await writingThrough('restore', () => applyRestoredFileFold(fileFold, replayedFileRows));
    warnings.push(...settled.warnings);
    refoldLinkMetaWritten = settled.linkMetaWritten;
    moduleLogger.debug('Re-addressed restored stored-file references', {
      files: legacyFiles.length,
      ...fileFold.result,
      mapped: settled.mapped,
      replayed: settled.replayed,
      notLanded: settled.notLanded,
      rematched: settled.rematched,
      aliasesWritten: settled.aliasesWritten,
      captionsWritten: settled.captionsWritten,
      projectSubjectsWritten: settled.projectSubjectsWritten,
      refiledFoldersWritten: settled.refiledFoldersWritten,
      rowsRewritten: settled.rowsRewritten,
      linkMetaWritten: foldedLinkMetaWritten + settled.linkMetaWritten,
      projectsUpdated: settled.projectsUpdated,
      itemsUpdated: settled.itemsUpdated,
    });
  } catch (error) {
    warnings.push(`Failed to re-address restored file references: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Failed to re-address restored file references', { error });
  }

  // 22q. SVG drawings. A backup made before 5.0 holds every `.svg` as a
  // picture; the ones that are plain text become documents, as the upgrade
  // makes them, since its migration will not run again for these (#1002).
  // After 22p, whose fold still finds files through their blob ids, which
  // the conversion can collect. Only the links this restore wrote are asked
  // about; a newer backup has none to convert.
  const svgs = await writingThrough('restore', () => convertWrittenSvgBlobs([
    ...(data.docMountFileLinks || []).map((link) => link.id),
    ...replayedFileRows.map((row) => row.linkId),
  ]));
  const svgWarning = svgConversionWarning(svgs.failed);
  if (svgWarning) warnings.push(svgWarning);

  // 22q-bis. The repairs that need every row and file, after the last step that
  // writes a store file: what characters may do with the files whose own text
  // closes them, which an older backup can hold open.
  await repairWrittenRows('all-in', manifest, { written, warnings });

  // 23. NPM plugins. A restore never installs plugin code: the backup's
  // plugins/npm/ directory is left in the archive, and the operator is told
  // which plugins it held so they can reinstall them from the Foundry.
  const npmPluginsInBackup = await listNpmPluginsInExtractedBackup(rootPath);
  if (npmPluginsInBackup.length > 0) {
    warnings.push(
      `Plugins were not reinstalled from the backup; reinstall them from the Foundry if you still want them: ${npmPluginsInBackup.join(', ')}`
    );
    moduleLogger.info('Backup carried npm plugins; not installed by restore', {
      plugins: npmPluginsInBackup,
    });
  } else {
    moduleLogger.debug('No npm plugins in backup');
  }

  // 24. User-installed theme bundles and theme registries
  let userInstalledThemesRestored = 0;
  const copiedThemeFolders: string[] = [];
  const themesSrcDir = path.join(rootPath, 'themes');
  const themesDir = getThemesDir();

  let themeEntries: fs.Dirent[] | null = null;
  try {
    themeEntries = await fs.promises.readdir(themesSrcDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      moduleLogger.debug('No themes directory in backup');
    } else {
      moduleLogger.warn('Could not read themes directory in backup', { error: getErrorMessage(error) });
      warnings.push(`Could not read theme bundles from backup: ${publicErrorMessage(error)}`);
    }
  }

  if (themeEntries !== null) {
    const themeDirs = themeEntries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'));
    if (themeDirs.length > 0) {
      let themesDirReady = true;
      try {
        await fs.promises.mkdir(themesDir, { recursive: true });
      } catch (error) {
        themesDirReady = false;
        moduleLogger.warn('Could not prepare themes directory for restore', { error: getErrorMessage(error) });
        warnings.push(`Could not restore theme bundles: ${publicErrorMessage(error)}`);
      }

      if (themesDirReady) {
        for (const entry of themeDirs) {
          const srcPath = path.join(themesSrcDir, entry.name);
          const destPath = path.join(themesDir, entry.name);
          if (mode === 'new-account') {
            // Only "not there" lets the backup's copy in: a folder that could
            // not be looked at may hold the theme this mode promises to keep.
            let exists = true;
            try {
              await fs.promises.lstat(destPath);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
                exists = false;
              } else {
                moduleLogger.warn('Could not look for an installed theme; leaving it alone', {
                  themeId: entry.name,
                  error: getErrorMessage(error),
                });
                warnings.push(`Theme "${entry.name}" was not restored: ${publicErrorMessage(error)}`);
                continue;
              }
            }
            if (exists) {
              moduleLogger.debug('Theme already installed; keeping existing copy in new-account mode', { themeId: entry.name });
              continue;
            }
          }
          try {
            await placeRestoredThemeFolder(srcPath, entry.name);
            copiedThemeFolders.push(entry.name);
            userInstalledThemesRestored++;
            moduleLogger.debug('Restored theme bundle', { themeId: entry.name });
          } catch (error) {
            warnings.push(`Failed to restore theme bundle "${entry.name}": ${publicErrorMessage(error)}`);
            moduleLogger.warn('Failed to restore theme bundle', { themeId: entry.name, error });
          }
        }
      }
    }

    if (copiedThemeFolders.length > 0) {
      try {
        await mergeRestoredThemesIntoIndex(themesSrcDir, copiedThemeFolders);
      } catch (error) {
        moduleLogger.warn('Failed to merge restored themes into themes-index.json', { error: getErrorMessage(error) });
        warnings.push(`Restored themes could not be recorded in the theme index: ${publicErrorMessage(error)}`);
      }
    }
  }

  // Merge theme registries from the backup in both modes, whether or not any
  // theme folder was copied.
  try {
    await mergeRestoredSources(themesSrcDir);
  } catch (error) {
    moduleLogger.warn('Failed to merge theme registries from backup', { error: getErrorMessage(error) });
    warnings.push(`The theme registries in the backup could not be added: ${publicErrorMessage(error)}`);
  }

  // Load restored themes into the live registry immediately so they can be
  // chosen without a restart.
  if (copiedThemeFolders.length > 0) {
    try {
      const restoredThemeIds: Array<{ themeId: string; folder: string }> = [];
      for (const folder of copiedThemeFolders) {
        let themeId = folder;
        try {
          const rawManifest = await fs.promises.readFile(path.join(themesDir, folder, 'theme.json'), 'utf-8');
          const parsed = parseJsonOr<Record<string, unknown> | null>(rawManifest, null);
          if (parsed && typeof parsed.id === 'string' && parsed.id.length > 0) themeId = parsed.id;
        } catch {
          // Fall back to folder name.
        }
        restoredThemeIds.push({ themeId, folder });
        // The reload below adds and replaces themes but drops none. Take the
        // copy that was loaded before out first: its folder has been
        // replaced, and if the restored one does not load, the registry must
        // not go on serving the old one as though it had.
        const loadedBefore = themeRegistry.get(themeId);
        if (loadedBefore && loadedBefore.source === 'bundle') {
          themeRegistry.unregisterTheme(themeId);
        }
        themeRegistry.forgetRefused(themeId);
      }
      await initializeThemeRegistry();
      for (const { themeId, folder } of restoredThemeIds) {
        if (!themeRegistry.has(themeId) && !themeRegistry.getRefusedTheme(themeId)) {
          moduleLogger.warn('Restored theme was not loaded into the theme registry', { themeId, folder });
          warnings.push(`Theme "${themeId}" was restored but could not be loaded.`);
        }
      }
    } catch (error) {
      moduleLogger.warn('Failed to reload theme registry after restoring themes', { error: getErrorMessage(error) });
      warnings.push(`Restored themes could not be loaded at once; they take effect after a restart: ${publicErrorMessage(error)}`);
    }

    moduleLogger.info('Restored user-installed theme bundles', {
      count: userInstalledThemesRestored,
    });
  }

  moduleLogger.info('All entities restored with preserved IDs - no reconciliation needed');

  // 23a. Store names (bug 186): each live vault named after its character,
  // every vault no character points at retired, no two stores alike.
  try {
    const nameResult = await reconcileStoreNames('restore');
    moduleLogger.debug('Post-restore store-name reconcile complete', {
      renamed: nameResult.renamed.length,
      skippedReason: nameResult.skippedReason,
    });
  } catch (error) {
    warnings.push(`Failed to tidy document-store names after restore: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Post-restore store-name reconcile failed', { error });
  }

  // 23b. Open-document rows from an older backup name their store by name;
  // point them at the store's id now that the names are settled, so a later
  // rename cannot orphan them.
  try {
    const docResult = await reconcileChatDocumentStores('restore');
    moduleLogger.debug('Post-restore chat-document store reconcile complete', { ...docResult });
  } catch (error) {
    warnings.push(`Failed to point open documents at their stores after restore: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Post-restore chat-document store reconcile failed', { error });
  }

  // 24a. Compact archives arrive with no vectors at all: memory embeddings
  // are NULL and every derived collection (conversation chunks, TF-IDF
  // vocabularies, doc-mount chunks) was omitted at backup
  // time. The reconcile below deliberately ignores *absent* chunk rows — it
  // only repairs non-conforming ones — so without this the instance would
  // come back with search quietly cold. Enqueued before the reconcile so the
  // reconcile's own dedup sees this job and doesn't stack a second one.
  if (parsedData.manifest?.compact) {
    try {
      const profile = await getDefaultEmbeddingProfile();
      if (profile) {
        const { queued } = await queueFullReembed(profile);
        moduleLogger.debug('Asked for a full re-index after a compact backup restore', {
          profileId: profile.id,
          queued,
        });
        warnings.push(
          queued === 'nothing'
            ? 'This was a compact backup without memories, and the built-in embedding profile learns its ' +
                'vocabulary from memories, so search cannot be rebuilt yet. It will be once there are some.'
            : 'This was a compact backup, so search indexes were rebuilt rather than restored — ' +
                'search will warm back up as re-indexing completes.'
        );
      } else {
        warnings.push(
          'This was a compact backup, but no default embedding profile is configured, so ' +
            'search cannot be rebuilt yet. Configure one and re-index from the Commonplace Book.'
        );
      }
    } catch (error) {
      warnings.push(
        `Failed to queue re-indexing after compact restore: ${
          publicErrorMessage(error)
        }`
      );
      moduleLogger.warn('Failed to enqueue reindex after compact restore', { error });
    }
  }

  // 25. Embedding reconcile. Restore is the one moment a corpus can arrive
  // whose vectors were produced under a different embedding standard than
  // this instance's default profile — new-account mode, or simply a machine
  // configured differently from the one the backup came off. Until now the
  // only repair was the *next boot's* sweep, which is fine for an in-place
  // restore and wrong for everything else.
  //
  // The reconcile takes no arguments, never throws (it catches into a null
  // result), resolves the default profile itself and dedupes its own
  // reindex enqueue — so in the ordinary conforming case this is a cheap
  // no-op.
  const reconcileResult = await reconcileEmbeddingDimensions();
  moduleLogger.debug('Post-restore embedding reconcile complete', {
    targetDimensions: reconcileResult.targetDimensions,
    skippedReason: reconcileResult.skippedReason,
    reindexEnqueued: reconcileResult.reindexEnqueued,
    mismatched: reconcileResult.mismatched,
  });
  if (reconcileResult.skippedReason) {
    warnings.push(
      `Embedding reconcile was skipped after restore (${reconcileResult.skippedReason}); ` +
        'semantic search will be repaired on the next startup.'
    );
  } else if (reconcileResult.reindexEnqueued) {
    // The help pages are this instance's own, never the backup's: when they
    // alone are out of step, nothing restored was (#990).
    const { memories, conversationChunks, mountChunks } = reconcileResult.mismatched;
    warnings.push(
      memories + conversationChunks + mountChunks > 0
        ? 'Some restored embeddings did not match this instance\'s embedding profile; ' +
            're-indexing has been queued and search will warm back up as it completes.'
        : 'This instance\'s own help pages are being re-indexed to match its embedding profile; ' +
            'searching the help will warm back up as that completes.'
    );
  }

  // 25a. Conversation search. A chat whose chunks the archive left out (every
  // chat of a compact backup) has none, and nothing above makes them. This
  // queues a render, in the backfill lane, for each chat that lacks them; with
  // the chunks in the archive it finds nothing to do. After the embedding
  // check, so that a chunk is embedded once under the settled profile. It
  // never throws, and what it could not queue the daily sweep finds.
  const renderResult = await reconcileConversationRendering();
  moduleLogger.debug('Post-restore conversation render reconcile complete', { ...renderResult });

  // 26. Embedding profiles left without the key they need (#648): a backup
  // leaves keys out, so in another instance a restored profile has none.
  // Its embedding jobs wait, held, until one is saved; the summary names it.
  let embeddingProfilesNeedingKey: string[] = [];
  try {
    embeddingProfilesNeedingKey = (await findEmbeddingProfilesLackingKey(repos)).map((profile) => profile.name);
    moduleLogger.debug('Embedding profiles needing an API key after restore', {
      count: embeddingProfilesNeedingKey.length,
    });
  } catch (error) {
    moduleLogger.warn('Could not list the embedding profiles that need an API key after restore', {
      error: getErrorMessage(error),
    });
  }

  const summary: RestoreSummary = {
    characters: characterTally.written,
    chats: chatTally.written,
    messages: messagesRestored,
    tags: tagTally.written,
    // Stored files: links that came back with meta (the backup's, or meta
    // planned from an older backup's rows) and the rows replayed.
    files: docMountLinkMetaRestored + foldedLinkMetaWritten + refoldLinkMetaWritten + replayedFileRows.length + legacyProjectFilesRestored,
    archiveBundles: archiveBundlesRestored,
    memories: memoryTally.written,
    profiles: {
      connection: profileTallies.connection.written,
      image: profileTallies.image.written,
      embedding: profileTallies.embedding.written,
    },
    templates: {
      prompt: promptTemplateTally.written,
      roleplay: roleplayTemplateTally.written,
    },
    providerModels: providerModelsTally.written,
    projects: projectTally.written,
    groups: groupTally.written,
    llmLogs: llmLogTally.written,
    pluginConfigs: pluginConfigsRestored,
    wardrobeItems: wardrobeItemTally.written,
    npmPlugins: 0,
    npmPluginNames: npmPluginsInBackup,
    characterPluginData: characterPluginDataTally.written,
    conversationAnnotations: conversationAnnotationsTally.written,
    userInstalledThemes: userInstalledThemesRestored,
    chatDocuments: chatDocumentsTally.written,
    chatInforms: chatInformsTally.written,
    histories: historiesTally.written,
    historySweepCursors: historySweepCursorsTally.written,
    historyFilings: historyFilingsTally.written,
    chatSceneCloses: chatSceneClosesTally.written,
    instanceSettings: instanceSettingsRestored,
    embeddingStatus: embeddingStatusTally.written,
    conversationChunks: conversationChunksTally.written,
    tfidfVocabularies: tfidfVocabulariesTally.written,
    legacyVectorsAdopted,
    docMountPoints: docMountPointsRestored,
    docMountFolders: docMountFolderTally.written,
    docMountFiles: docMountFilesTally.written,
    docMountFileLinks: docMountFileLinksTally.written,
    docMountChunks: docMountChunksTally.written,
    docMountDocuments: docMountDocumentsTally.written,
    docMountBlobs: docMountBlobsRestored,
    projectDocMountLinks: projectDocMountLinksTally.written,
    groupDocMountLinks: groupDocMountLinksTally.written,
    groupCharacterMembers: groupCharacterMembersTally.written,
    docMountLinkAliases: docMountLinkAliasesRestored,
    docMountLinkMeta: docMountLinkMetaRestored,
    docMountLinkSubjects: docMountLinkSubjectsRestored,
    textReplacementRules: textReplacementRulesRestored,
    wardrobeWear: wardrobeWearRestored,
    wardrobeHistory: wardrobeHistoryRestored,
    avatarTimeline: avatarTimelineRestored,
    disguiseTimeline: disguiseTimelineRestored,
    heldMail: heldMailRestored,
    logEntries: logEntryTally.written,
    embeddingReconcile: {
      targetDimensions: reconcileResult.targetDimensions,
      skippedReason: reconcileResult.skippedReason,
      reindexEnqueued: reconcileResult.reindexEnqueued,
    },
    embeddingProfilesNeedingKey,
    warnings,
  };

  moduleLogger.info('Restore operation completed', {
    mode,
    summary,
    warningCount: warnings.length,
  });

  // 26a. The rows are in, so a start need make no allowance for this restore.
  noteRestoreEnded();

  // 27. Everything is written: rewrite the restored vaults' Commonplace files
  // from the restored digests, behind the answer.
  if (commonplaceMirrorsDue) rewriteCommonplaceMirrorsAfterRestore();

  // 27a. Give memories that a wake had stripped their chat, project, subject and
  // dates back from the restored bundles, behind the answer.
  if (wokenMemoriesDue) repairWokenMemoriesAfterRestore();

  // 28. The files that came without their chunks are chunked again, and queued
  // for their vectors, behind the answer.
  if (linksWithoutChunks > 0) scanStoresAfterRestore(linksWithoutChunks);

  return summary;
}
