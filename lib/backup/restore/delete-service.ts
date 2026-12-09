/**
 * User-data deletion. `deleteUserData` clears existing data ahead of a
 * replace-mode restore; `deleteAllUserData` extends that to API keys and
 * backups for a full account reset. Both have count-only preview siblings.
 * Format-3 tables are truncated via raw DELETEs because per-row repository
 * cascades are too slow at chunk/vector scale.
 *
 * @module backup/restore/delete-service
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { retireMemories } from '@/lib/memory/retire';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { rawQuery } from '@/lib/database/manager';
import { getRawMountIndexDatabase, isMountIndexDegraded } from '@/lib/database/backends/sqlite/mount-index-client';
import type { FileEntry } from '@/lib/schemas/types';
import { readOwnedCharacters, readOwnedProjects, readOwnedGroups } from '../owned-rows';
import { deleteInstancePreferences } from '@/lib/instance-settings/restore-rows';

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
        error: error instanceof Error ? error.message : String(error),
      });
    }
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
    'doc_mount_points',
  ];
  for (const table of mountTables) {
    try {
      db.prepare(`DELETE FROM "${table}"`).run();
    } catch (error) {
      moduleLogger.debug('Skipping mount-index table truncate', {
        table,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}

/**
 * Options for the destructive delete paths.
 */
export interface DeleteUserDataOptions {
  /**
   * When true (the default), `files` rows of category `ARCHIVE` — archived
   * character bundles — and their on-disk bytes are spared from the wipe.
   * The character rows themselves are NOT spared (they are ordinary rows), so
   * what survives is a loose bundle: importable, not rehydratable. The bundle
   * is encrypted under the user passphrase (or the internal constant), never
   * under anything stored in a database, so it stays openable after the wipe.
   * The destructive choice must be the explicit one — pass `false` to wipe
   * archives too.
   */
  keepArchivedCharacterBundles?: boolean;
}

/** Is this `files` row an archived-character bundle? */
function isArchiveBundle(file: FileEntry): boolean {
  return file.category === 'ARCHIVE';
}

/**
 * Deletes all user data before restore (for 'replace' mode)
 * Also used for the "delete all data" feature
 */
export async function deleteUserData(
  userId: string,
  options?: DeleteUserDataOptions
): Promise<void> {
  const keepArchives = options?.keepArchivedCharacterBundles !== false;
  moduleLogger.info('Deleting existing user data for replace mode', { userId, keepArchives });

  const repos = getRepositories();
  const globalRepos = getRepositories();

  // Get all entities to delete
  const [characters, chats, tags, files, connectionProfiles, imageProfiles, embeddingProfiles, promptTemplates, roleplayTemplates, projects, groups, folders] =
    await Promise.all([
      readOwnedCharacters(userId).then((owned) => owned.rows),
      repos.chats.findByUserId(userId),
      repos.tags.findByUserId(userId),
      repos.files.findByUserId(userId),
      repos.connections.findByUserId(userId),
      repos.imageProfiles.findByUserId(userId),
      repos.embeddingProfiles.findByUserId(userId),
      globalRepos.promptTemplates.findByUserId(userId),
      globalRepos.roleplayTemplates.findByUserId(userId),
      readOwnedProjects(userId).then((owned) => owned.rows),
      readOwnedGroups(userId).then((owned) => owned.rows),
      globalRepos.folders.findByUserId(userId),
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
  const llmLogsDeleted = await globalRepos.llmLogs.deleteByUserId(userId);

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
    ...folders.map((f) => globalRepos.folders.delete(f.id)),
  ]);

  // Delete files from storage. Archived-character bundles are spared when
  // `keepArchivedCharacterBundles` (the default) — row and bytes both survive
  // as loose, importable bundles (spec §4.7).
  let archiveBundlesKept = 0;
  for (const file of files) {
    if (keepArchives && isArchiveBundle(file)) {
      archiveBundlesKept++;
      continue;
    }
    try {
      if (file.storageKey) {
        await fileStorageManager.deleteFile(file);
      }
      await repos.files.delete(file.id);
    } catch (error) {
      moduleLogger.warn('Failed to delete file during cleanup', {
        fileId: file.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  if (archiveBundlesKept > 0) {
    moduleLogger.info('Spared archived character bundles from wipe', {
      userId,
      archiveBundlesKept,
    });
  }

  // Bulk-delete format-3 entities so the restore can re-insert them with
  // their backup ids without colliding. Raw DELETEs because the row counts
  // (chunks, vectors, etc.) can be large and per-row cascades through the
  // repositories are slow.
  await clearFormat3Entities();

  moduleLogger.info('Deleted existing user data', {
    userId,
    deletedCounts: {
      characters: characters.length,
      chats: chats.length,
      tags: tags.length,
      files: files.length - archiveBundlesKept,
      archiveBundlesKept,
      connectionProfiles: connectionProfiles.length,
      imageProfiles: imageProfiles.length,
      embeddingProfiles: embeddingProfiles.length,
      promptTemplates: promptTemplates.length,
      roleplayTemplates: roleplayTemplates.length,
      projects: projects.length,
      groups: groups.length,
      llmLogs: llmLogsDeleted,
      instancePreferences: preferencesDeleted,
      folders: folders.length,
    },
  });
}

/**
 * Summary of deleted data counts
 */
export interface DeleteSummary {
  characters: number;
  chats: number;
  tags: number;
  files: number;
  memories: number;
  apiKeys: number;
  backups: number;
  /**
   * Archived-character bundles (`files` rows of category `ARCHIVE`) present at
   * the time of the operation. In a preview this is the count on hand; after a
   * deletion it is the count kept (when `keepArchivedCharacterBundles`) or
   * wiped (when not) — read alongside `archiveBundlesKept`.
   */
  archiveBundles: number;
  /** True when the operation spared the archive bundles (files count excludes them). */
  archiveBundlesKept: boolean;
  projects: number;
  profiles: {
    connection: number;
    image: number;
    embedding: number;
  };
  templates: {
    prompt: number;
    roleplay: number;
  };
}

/**
 * Deletes all user data including API keys and backups
 * This is a complete account reset
 */
export async function deleteAllUserData(
  userId: string,
  options?: DeleteUserDataOptions
): Promise<DeleteSummary> {
  const keepArchives = options?.keepArchivedCharacterBundles !== false;
  moduleLogger.info('Starting complete user data deletion', { userId, keepArchives });

  const repos = getRepositories();
  const globalRepos = getRepositories();

  // First, count everything before deletion
  const [characters, chats, tags, files, connectionProfiles, imageProfiles, embeddingProfiles, apiKeys, promptTemplates, roleplayTemplates, projects] =
    await Promise.all([
      readOwnedCharacters(userId).then((owned) => owned.rows),
      repos.chats.findByUserId(userId),
      repos.tags.findByUserId(userId),
      repos.files.findByUserId(userId),
      repos.connections.findByUserId(userId),
      repos.imageProfiles.findByUserId(userId),
      repos.embeddingProfiles.findByUserId(userId),
      repos.connections.getApiKeysByUserId(userId),
      globalRepos.promptTemplates.findByUserId(userId),
      globalRepos.roleplayTemplates.findByUserId(userId),
      readOwnedProjects(userId).then((owned) => owned.rows),
    ]);

  // Count memories
  let memoriesCount = 0;
  for (const character of characters) {
    const memories = await repos.memories.findByCharacterId(character.id);
    memoriesCount += memories.length;
  }

  // List and count backups
  const allBackupFiles = files.filter(
    (f: FileEntry) => f.folderPath === '/backups' || f.originalFilename?.endsWith('.zip')
  );
  const backupsCount = allBackupFiles.length;

  // Archived-character bundles, counted before deletion so the summary can
  // report how many were kept (or wiped).
  const archiveBundlesCount = files.filter(isArchiveBundle).length;

  // Now delete everything using the existing function (includes templates)
  await deleteUserData(userId, options);

  // Delete API keys
  for (const apiKey of apiKeys) {
    try {
      await repos.connections.deleteApiKey(apiKey.id);
    } catch (error) {
      moduleLogger.warn('Failed to delete API key', {
        apiKeyId: apiKey.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Delete backups from storage (note: already deleted by deleteUserData above)
  // but we log for clarity
  moduleLogger.info('Backups deleted with other files', {
    backupsCount,
  });

  const summary: DeleteSummary = {
    characters: characters.length,
    chats: chats.length,
    tags: tags.length,
    files: keepArchives ? files.length - archiveBundlesCount : files.length,
    memories: memoriesCount,
    apiKeys: apiKeys.length,
    backups: backupsCount,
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
  };

  moduleLogger.info('Complete user data deletion finished', { userId, summary });

  return summary;
}

/**
 * Preview what will be deleted (counts only, no actual deletion)
 */
export async function previewDeleteAllUserData(userId: string): Promise<DeleteSummary> {
  const repos = getRepositories();
  const globalRepos = getRepositories();

  const [characters, chats, tags, files, connectionProfiles, imageProfiles, embeddingProfiles, apiKeys, promptTemplates, roleplayTemplates, projects] =
    await Promise.all([
      readOwnedCharacters(userId).then((owned) => owned.rows),
      repos.chats.findByUserId(userId),
      repos.tags.findByUserId(userId),
      repos.files.findByUserId(userId),
      repos.connections.findByUserId(userId),
      repos.imageProfiles.findByUserId(userId),
      repos.embeddingProfiles.findByUserId(userId),
      repos.connections.getApiKeysByUserId(userId),
      globalRepos.promptTemplates.findByUserId(userId),
      globalRepos.roleplayTemplates.findByUserId(userId),
      readOwnedProjects(userId).then((owned) => owned.rows),
    ]);

  // Count memories
  let memoriesCount = 0;
  for (const character of characters) {
    const memories = await repos.memories.findByCharacterId(character.id);
    memoriesCount += memories.length;
  }

  // List and count backups from files
  const backupFiles = files.filter(
    (f: FileEntry) => f.folderPath === '/backups' || f.originalFilename?.endsWith('.zip')
  );

  return {
    characters: characters.length,
    chats: chats.length,
    tags: tags.length,
    files: files.length,
    memories: memoriesCount,
    apiKeys: apiKeys.length,
    backups: backupFiles.length,
    // Preview reports what's on hand; whether they survive is the caller's
    // checkbox, so `kept` here just states the default.
    archiveBundles: files.filter(isArchiveBundle).length,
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
