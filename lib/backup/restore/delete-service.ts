/**
 * User-data deletion. `deleteUserData` clears existing data ahead of a
 * replace-mode restore; `deleteAllUserData` extends that to API keys for a
 * full account reset. Stored files go with the document-store tables
 * (refactor 4.17 Phase 11: there are no `files` rows); character archive
 * bundles are files on disk with sidecars (`lib/characters/archive-bundles.ts`).
 * Both have count-only preview siblings.
 * Format-3 tables are truncated via raw DELETEs because per-row repository
 * cascades are too slow at chunk/vector scale.
 *
 * @module backup/restore/delete-service
 */

import type { DeleteSummary } from '@/lib/backup/delete-summary';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { retireMemories } from '@/lib/memory/retire';
import { rawQuery } from '@/lib/database/manager';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { clearLegacyFileRows } from '@/migrations/lib/legacy-file-rows';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import { deleteArchiveBundle, listArchiveBundles } from '@/lib/characters/archive-bundles';
import { readOwnedCharacters, readOwnedProjects, readOwnedGroups } from '../owned-rows';
import { deleteInstancePreferences } from '@/lib/instance-settings/restore-rows';
import { ensureBuiltInStoresOrWarning } from '@/lib/mount-index/built-in-stores';
import { publishRealtime } from '@/lib/realtime/bus';
import { getErrorMessage } from '@/lib/error-utils';

const moduleLogger = logger.child({ module: 'backup:restore-service' });

/**
 * Truncate the format-3 tables (mount-index + new main-DB tables) before a
 * replace-mode restore. Done via raw DELETEs because per-row repository
 * deletes are expensive at scale (especially conversation_chunks and
 * doc_mount_chunks). Each statement is independently guarded — if a table
 * doesn't exist on a very old database, the rest still run.
 *
 * Also clears `text_replacement_rules`: it's a global table (no userId), so
 * the per-row, userId-scoped deletion in `deleteUserData` never touches it.
 * Truncating it here lets a replace-mode restore re-insert the backup's rules
 * without colliding on the unique `(fromText, caseSensitive)` constraint.
 */
async function clearFormat3Entities(): Promise<void> {
  const mainTables = [
    'chat_documents',
    // Inform rows. No userId column (single-user), so the per-row scoped
    // deletion never reaches them; without this a replace-mode restore would
    // collide on the preserved primary keys, exactly as chat_documents does.
    'chat_informs',
    // Running histories and scene closes (no userId). A replace-mode restore
    // brings back the archive's own; the closes and cursors would go with
    // their chats, the histories and filings with nothing.
    'history_sweep_cursors',
    'history_filings',
    'histories',
    'chat_scene_closes',
    // Fold-pass extraction cursors (no userId). The chat delete's cascade would
    // remove them, but clearing them here keeps a restore from merging cursors
    // of a chat id it is about to recreate.
    'memory_extraction_cursors',
    'conversation_chunks',
    // Per-message annotations. On no delete path in v4, so "delete all my data"
    // left them behind (a privacy leak) and a restore into a migrated instance
    // hit `UNIQUE constraint failed: conversation_annotations` (Bug 10). Cleared
    // in bulk here — the UNIQUE(chatId,messageIndex,characterName) exists only on
    // migrated instances, so the leak-on-delete affects every instance.
    'conversation_annotations',
    'tfidf_vocabularies',
    'embedding_status',
    'text_replacement_rules',
    // The wardrobe wear ledger. Global like the rest of this list (no userId),
    // and its unique (itemId, wearer) index would otherwise make a
    // replace-mode restore merge into stale tallies rather than replace them.
    'wardrobe_wear_stats',
    // The outfit history. The chat delete's cascade would remove it, but
    // clearing it here keeps a restore from colliding on the timelines of
    // chat ids it is about to recreate (the per-timeline unique indexes).
    'chat_wardrobe_history',
    // The avatar timeline. Same reasoning as the outfit history: cleared here
    // so a replace-mode restore never meets stale rows for recreated chats.
    'chat_avatar_timeline',
    // The disguise ledger. Same reasoning again: cleared so a replace-mode
    // restore never meets stale rows for the chats it recreates.
    'chat_disguise_timeline',
    // Held mail. Instance-wide (no userId, no chat), so nothing else clears it.
    'held_mail',
    // Storyteller rounds. Never backed up (bids are not part of the record),
    // so a replace-mode restore simply drops whatever rounds were open.
    'storyteller_rounds',
  ];
  for (const table of mainTables) {
    try {
      await rawQuery(`DELETE FROM "${table}"`);
    } catch (error) {
      moduleLogger.debug('Skipping table truncate (table missing or empty)', {
        table,
        error: getErrorMessage(error),
      });
    }
  }

  // The retired `files` table, on an instance whose `drop-files-table-v1`
  // is still waiting (refactor 4.17 Phase 11): its rows describe the wiped
  // instance's files, and the drop's last pass must not move their facts
  // onto the restored links or count them. `ARCHIVE` rows stay, as archive
  // bundles may. Spelled in `migrations/lib/legacy-file-rows.ts`, the one
  // place that names the table.
  try {
    const mainDb = getRawDatabase();
    if (mainDb) {
      const cleared = clearLegacyFileRows(mainDb);
      if (cleared.tablePresent) moduleLogger.debug('Cleared the retired files table for the wipe', { ...cleared });
    }
  } catch (error) {
    moduleLogger.warn('Could not clear the retired files table', { error: getErrorMessage(error) });
  }

  // The Log lives in the LLM logs database (no userId). Without this a
  // replace-mode restore would collide on its preserved primary keys, and
  // "delete all my data" would leave every line behind.
  await getRepositories().logEntries.deleteAll();

  // instance_settings is special: we don't want to drop EVERYTHING since some
  // keys are written by startup migrations and aren't part of the backup. The
  // restore upserts each backup row by key, which is the right behavior. So
  // we leave the table alone here.

  if (isMountIndexDegraded()) return;
  const db = getRawMountIndexDatabase();
  if (!db) return;
  const mountTables = [
    'doc_mount_chunks',
    'doc_mount_blobs',
    'doc_mount_documents',
    'doc_mount_file_links',
    'doc_mount_files',
    'doc_mount_folders',
    'project_doc_mount_links',
    'group_doc_mount_links',
    'group_character_members',
    'doc_mount_link_aliases',
    'doc_mount_link_meta',
    'doc_mount_link_subjects',
    'doc_mount_points',
  ];
  for (const table of mountTables) {
    try {
      db.prepare(`DELETE FROM "${table}"`).run();
    } catch (error) {
      moduleLogger.debug('Skipping mount-index table truncate', {
        table,
        error: getErrorMessage(error),
      });
    }
  }
}

/**
 * Options for the destructive delete paths.
 */
export interface DeleteUserDataOptions {
  /**
   * When true (the default), archived character bundles
   * (`files/<archiveFileId>/character-archive.qtap` and their `bundle.json`
   * sidecars) are spared from the wipe. The character rows themselves are NOT
   * spared (they are ordinary rows), so what survives is a loose bundle:
   * importable, not rehydratable. The bundle is encrypted under the user
   * passphrase (or the internal constant), never under anything stored in a
   * database, so it stays openable after the wipe. The destructive choice
   * must be the explicit one — pass `false` to wipe archives too.
   */
  keepArchivedCharacterBundles?: boolean;
}

/**
 * The stored files the wipe removes: live links with meta (what the Library
 * lists; a file's record since refactor 4.17). Zero when the document-store
 * index is unavailable.
 */
function countStoredFiles(): number {
  if (isMountIndexDegraded()) return 0;
  const db = getRawMountIndexDatabase();
  if (!db) return 0;
  try {
    const row = db
      .prepare('SELECT COUNT(*) AS n FROM doc_mount_link_meta m JOIN doc_mount_file_links l ON l.id = m.linkId')
      .get() as { n: number } | undefined;
    return row?.n ?? 0;
  } catch (error) {
    moduleLogger.debug('Could not count stored files', { error: getErrorMessage(error) });
    return 0;
  }
}

/**
 * Deletes all user data before restore (for 'replace' mode)
 * Also used for the "delete all data" feature
 *
 * Call it inside `withJobsSuspended` (`lib/background-jobs/suspension.ts`): a
 * job that ran through the wipe would write its result afterwards.
 */
export async function deleteUserData(
  options?: DeleteUserDataOptions
): Promise<void> {
  const keepArchives = options?.keepArchivedCharacterBundles !== false;
  moduleLogger.info('Deleting existing user data for replace mode', { keepArchives });

  const repos = getRepositories();
  const globalRepos = getRepositories();

  // The job queue first, whatever a job's status. Its rows name what is about
  // to go, and a restore under the same ids would let them run against the
  // restored data. If this fails, nothing has been deleted.
  const backgroundJobsDeleted = await repos.backgroundJobs.deleteAll();
  publishRealtime('jobs');

  // Get all entities to delete
  const storedFiles = countStoredFiles();
  const [characters, chats, tags, archiveBundles, connectionProfiles, imageProfiles, embeddingProfiles, promptTemplates, roleplayTemplates, projects, groups] =
    await Promise.all([
      readOwnedCharacters().then((owned) => owned.rows),
      repos.chats.findAll(),
      repos.tags.findAll(),
      listArchiveBundles(),
      repos.connections.findAll(),
      repos.imageProfiles.findAll(),
      repos.embeddingProfiles.findAll(),
      globalRepos.promptTemplates.findUserCreated(),
      globalRepos.roleplayTemplates.findUserCreated(),
      readOwnedProjects().then((owned) => owned.rows),
      readOwnedGroups().then((owned) => owned.rows),
    ]);

  // Delete memories for each character first, through the deletion chokepoint.
  // With the whole corpus in one doomed set the neighbour scrub is a no-op
  // (every candidate is itself doomed), so this degrades to per-character bulk
  // deletes instead of the old per-row loop.
  const memoryIds: string[] = [];
  for (const character of characters) {
    const memories = await repos.memories.findByCharacterId(character.id);
    for (const memory of memories) {
      memoryIds.push(memory.id);
    }
  }
  await retireMemories(memoryIds, { reason: 'restore-replace' });

  // Every LLM log of the user in one statement (#202).
  const llmLogsDeleted = await globalRepos.llmLogs.deleteAll();

  // Delete all entities (including user-created templates, projects, and LLM
  // logs), and the instance-wide preferences, which a replace restore writes
  // afresh from the archive (refactor 4.17 spec 6, §5.4).
  const [preferencesDeleted] = await Promise.all([
    deleteInstancePreferences(),
    ...characters.map((c) => repos.characters.delete(c.id)),
    ...chats.map((c) => repos.chats.delete(c.id, { syncVaults: false })),
    ...tags.map((t) => repos.tags.delete(t.id)),
    ...connectionProfiles.map((cp) => repos.connections.delete(cp.id)),
    ...imageProfiles.map((ip) => repos.imageProfiles.delete(ip.id)),
    ...embeddingProfiles.map((ep) => repos.embeddingProfiles.delete(ep.id)),
    ...promptTemplates.map((pt) => globalRepos.promptTemplates.delete(pt.id)),
    ...roleplayTemplates.map((rt) => globalRepos.roleplayTemplates.delete(rt.id)),
    ...projects.map((p) => repos.projects.delete(p.id)),
    // Group slim rows. Membership + additional-store links are cleared in bulk
    // by clearFormat3Entities (group_character_members / group_doc_mount_links);
    // the official store mount points go with doc_mount_points there too.
    ...groups.map((g) => repos.groups.delete(g.id)),
  ]);

  // Archived-character bundles are spared when `keepArchivedCharacterBundles`
  // (the default): bytes and sidecar both survive as loose, importable
  // bundles (spec §4.7). Every stored file goes with the document-store
  // tables below.
  let archiveBundlesDeleted = 0;
  if (keepArchives) {
    if (archiveBundles.length > 0) {
      moduleLogger.info('Spared archived character bundles from wipe', { archiveBundlesKept: archiveBundles.length });
    }
  } else {
    for (const bundle of archiveBundles) {
      try {
        if (await deleteArchiveBundle(bundle.id)) archiveBundlesDeleted++;
      } catch (error) {
        moduleLogger.warn('Failed to delete an archived character bundle during cleanup', {
          archiveFileId: bundle.id,
          error: getErrorMessage(error),
        });
      }
    }
  }

  // Bulk-delete format-3 entities so the restore can re-insert them with
  // their backup ids without colliding. Raw DELETEs because the row counts
  // (chunks, vectors, etc.) can be large and per-row cascades through the
  // repositories are slow.
  await clearFormat3Entities();

  moduleLogger.info('Deleted existing user data', {
    deletedCounts: {
      characters: characters.length,
      chats: chats.length,
      tags: tags.length,
      storedFiles,
      archiveBundlesKept: keepArchives ? archiveBundles.length : 0,
      archiveBundlesDeleted,
      connectionProfiles: connectionProfiles.length,
      imageProfiles: imageProfiles.length,
      embeddingProfiles: embeddingProfiles.length,
      promptTemplates: promptTemplates.length,
      roleplayTemplates: roleplayTemplates.length,
      projects: projects.length,
      groups: groups.length,
      llmLogs: llmLogsDeleted,
      backgroundJobs: backgroundJobsDeleted,
      instancePreferences: preferencesDeleted,
    },
  });
}

export type { DeleteSummary };

/**
 * Deletes all user data including API keys.
 * This is a complete account reset.
 */
export async function deleteAllUserData(
  options?: DeleteUserDataOptions
): Promise<DeleteSummary> {
  const keepArchives = options?.keepArchivedCharacterBundles !== false;
  moduleLogger.info('Starting complete user data deletion', { keepArchives });

  const repos = getRepositories();
  const globalRepos = getRepositories();

  // First, count everything before deletion
  const storedFiles = countStoredFiles();
  const [characters, chats, tags, archiveBundles, connectionProfiles, imageProfiles, embeddingProfiles, apiKeys, promptTemplates, roleplayTemplates, projects] =
    await Promise.all([
      readOwnedCharacters().then((owned) => owned.rows),
      repos.chats.findAll(),
      repos.tags.findAll(),
      listArchiveBundles(),
      repos.connections.findAll(),
      repos.imageProfiles.findAll(),
      repos.embeddingProfiles.findAll(),
      repos.connections.getApiKeys(),
      globalRepos.promptTemplates.findUserCreated(),
      globalRepos.roleplayTemplates.findUserCreated(),
      readOwnedProjects().then((owned) => owned.rows),
    ]);

  // Count memories
  let memoriesCount = 0;
  for (const character of characters) {
    const memories = await repos.memories.findByCharacterId(character.id);
    memoriesCount += memories.length;
  }

  // Archived-character bundles, counted before deletion so the summary can
  // report how many were kept (or wiped).
  const archiveBundlesCount = archiveBundles.length;

  // Now delete everything using the existing function (includes templates)
  await deleteUserData(options);

  // Delete API keys
  for (const apiKey of apiKeys) {
    try {
      await repos.connections.deleteApiKey(apiKey.id);
    } catch (error) {
      moduleLogger.warn('Failed to delete API key', {
        apiKeyId: apiKey.id,
        error: getErrorMessage(error),
      });
    }
  }

  // The three built-in stores went with the rest, and an instance without them
  // cannot take an upload. A replace restore makes its own check, once the
  // archive's stores are in.
  const storesWarning = await ensureBuiltInStoresOrWarning();

  const summary: DeleteSummary = {
    characters: characters.length,
    chats: chats.length,
    tags: tags.length,
    files: storedFiles,
    memories: memoriesCount,
    apiKeys: apiKeys.length,
    archiveBundles: archiveBundlesCount,
    archiveBundlesKept: keepArchives,
    projects: projects.length,
    profiles: {
      connection: connectionProfiles.length,
      image: imageProfiles.length,
      embedding: embeddingProfiles.length,
    },
    templates: {
      prompt: promptTemplates.length,
      roleplay: roleplayTemplates.length,
    },
    ...(storesWarning ? { warnings: [storesWarning] } : {}),
  };

  moduleLogger.info('Complete user data deletion finished', { summary });

  return summary;
}

/**
 * Preview what will be deleted (counts only, no actual deletion)
 */
export async function previewDeleteAllUserData(): Promise<DeleteSummary> {
  const repos = getRepositories();
  const globalRepos = getRepositories();

  const storedFiles = countStoredFiles();
  const [characters, chats, tags, archiveBundles, connectionProfiles, imageProfiles, embeddingProfiles, apiKeys, promptTemplates, roleplayTemplates, projects] =
    await Promise.all([
      readOwnedCharacters().then((owned) => owned.rows),
      repos.chats.findAll(),
      repos.tags.findAll(),
      listArchiveBundles(),
      repos.connections.findAll(),
      repos.imageProfiles.findAll(),
      repos.embeddingProfiles.findAll(),
      repos.connections.getApiKeys(),
      globalRepos.promptTemplates.findUserCreated(),
      globalRepos.roleplayTemplates.findUserCreated(),
      readOwnedProjects().then((owned) => owned.rows),
    ]);

  // Count memories
  let memoriesCount = 0;
  for (const character of characters) {
    const memories = await repos.memories.findByCharacterId(character.id);
    memoriesCount += memories.length;
  }

  return {
    characters: characters.length,
    chats: chats.length,
    tags: tags.length,
    files: storedFiles,
    memories: memoriesCount,
    apiKeys: apiKeys.length,
    // Preview reports what's on hand; whether they survive is the caller's
    // checkbox, so `kept` here just states the default.
    archiveBundles: archiveBundles.length,
    archiveBundlesKept: true,
    projects: projects.length,
    profiles: {
      connection: connectionProfiles.length,
      image: imageProfiles.length,
      embedding: embeddingProfiles.length,
    },
    templates: {
      prompt: promptTemplates.length,
      roleplay: roleplayTemplates.length,
    },
  };
}
