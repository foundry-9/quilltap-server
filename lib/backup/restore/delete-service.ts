/**
 * User-data deletion. `deleteUserData` clears existing data ahead of a
 * replace-mode restore; `deleteAllUserData` is Delete All Data, which takes the
 * API keys as well. `previewDeleteAllUserData` counts what the second would take.
 *
 * What goes is decided table by table in `wipe-plan.ts` and done by `wipe.ts`
 * in one step, all or nothing. This module does what surrounds it: it stops the
 * folder watchers, ends the live shells, drops the copies kept in memory and,
 * when asked, deletes the character archive bundles, which are files on disk with
 * sidecars (`lib/characters/archive-bundles.ts`). The watchers start again and the
 * open windows are told at the end of the whole run, by `deleteAllUserData` here
 * and by `restore`, never by the wipe itself: a window told then would read lists
 * that are about to be filled again. No database is written here
 * after the wipe: a delete that failed then would report a failure with
 * everything already gone.
 *
 * @module backup/restore/delete-service
 */

import type { DeleteSummary } from '@/lib/backup/delete-summary';
import { assertJobsSuspended } from '@/lib/background-jobs/suspension';
import { logger } from '@/lib/logger';
import { memoryIndex } from '@/lib/memory/index-store';
import { invalidateAllFrozenArchives } from '@/lib/memory/recall/archive';
import { readTranscriptVersions } from '@/lib/database/repositories/chats-transcript.ops';
import { invalidateAll as invalidateMountChunkCache } from '@/lib/mount-index/mount-chunk-cache';
import { clearCompressionCache } from '@/lib/services/chat-message/compression-cache.service';
import { deleteArchiveBundle, listArchiveBundles } from '@/lib/characters/archive-bundles';
import { ensureBuiltInStoresOrWarning } from '@/lib/mount-index/built-in-stores';
import { reconcileMountWatchersOrWarning, stopMountWatchersForWipe } from '@/lib/mount-index/watcher';
import { publishRealtime } from '@/lib/realtime/bus';
import { getErrorMessage } from '@/lib/error-utils';
import { countWipe, runWipe, type WipeCounts } from './wipe';
import type { WipeDatabase, WipeKind } from './wipe-plan';

const moduleLogger = logger.child({ module: 'backup:restore-service' });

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
  /** Takes a sentence for the person about each thing that could not be deleted. */
  warnings?: string[];
  /**
   * Takes the transcript version each chat had when it was wiped. A restore
   * brings most chats back under the same ids, and one goes on from the version
   * it had, or a window that has it open would drop everything it is sent
   * afterwards.
   */
  transcriptVersions?: Map<string, number>;
}

const DATABASE_LABELS: Record<WipeDatabase, string> = {
  main: 'The main database',
  mountIndex: 'The document store database (the mount index)',
  llmLogs: 'The LLM logs database',
};

/** A sentence for the person about each database that is not open: `consequence` ends it. */
function unopenedWarnings(unopened: readonly WipeDatabase[], consequence: string): string[] {
  return unopened.map((database) => `${DATABASE_LABELS[database]} could not be opened, ${consequence}`);
}

/** End every live shell: its chat is about to go, and its transcript with it. */
async function endLiveShells(): Promise<void> {
  try {
    // Lazy: keeps node-pty out of everything that loads the backup service.
    const { ptyManager } = await import('@/lib/terminal/pty-manager');
    const ended = ptyManager.disposeAllSessions();
    moduleLogger.debug('Ended the live shells before a wipe', { ended });
  } catch (error) {
    moduleLogger.warn('Could not end the live shells before a wipe', { error: getErrorMessage(error) });
  }
}

/**
 * Note each chat's transcript version in `into`. An instance too damaged to say
 * must still be restorable, so a failed read is logged and the restore goes on:
 * the replay door puts a chat above the clock as well, and a window holds a
 * higher version than that only when the clock was set back.
 */
function noteTranscriptVersions(into: Map<string, number>): void {
  try {
    for (const [chatId, version] of readTranscriptVersions()) into.set(chatId, version);
  } catch (error) {
    moduleLogger.warn('Could not read the chats\' transcript versions before the wipe; the restored chats count on from the clock alone', {
      error: getErrorMessage(error),
    });
  }
}

/**
 * Wipe the databases, and see to what is kept outside them. `archiveBundles`
 * counts the bundles kept, or, when they go too, the ones deleted.
 */
async function wipe(
  kind: WipeKind,
  options: DeleteUserDataOptions | undefined,
): Promise<{ counts: WipeCounts; archiveBundles: number }> {
  assertJobsSuspended(`A wipe (${kind})`);
  const keepArchives = options?.keepArchivedCharacterBundles !== false;
  const warnings = options?.warnings ?? [];
  moduleLogger.info('Deleting existing user data', { kind, keepArchives });

  // Read before anything goes: a files folder that cannot be listed stops here.
  const archiveBundles = await listArchiveBundles();
  await stopMountWatchersForWipe();
  await endLiveShells();

  // No wait from here to the end of the wipe: the server answers other requests
  // during one, and a line posted then would raise a version already read.
  if (options?.transcriptVersions) noteTranscriptVersions(options.transcriptVersions);
  const counts = runWipe(kind);

  // The copies this process keeps of what is gone. The job child has none: it
  // was stopped for the wipe (`withJobsSuspended`).
  memoryIndex.reloadAll();
  invalidateAllFrozenArchives();
  invalidateMountChunkCache();
  clearCompressionCache();

  warnings.push(...unopenedWarnings(counts.unopened, 'so nothing in it was deleted. Restart Quilltap and try again.'));

  // Archived-character bundles are spared when `keepArchivedCharacterBundles`
  // (the default): bytes and sidecar both survive as loose, importable
  // bundles (spec §4.7). Files cannot be put back, so they go last.
  let archiveBundlesDeleted = 0;
  if (!keepArchives) {
    let failed = 0;
    for (const bundle of archiveBundles) {
      try {
        if (await deleteArchiveBundle(bundle.id)) archiveBundlesDeleted++;
      } catch (error) {
        failed++;
        moduleLogger.warn('Failed to delete an archived character bundle during cleanup', {
          archiveFileId: bundle.id,
          error: getErrorMessage(error),
        });
      }
    }
    if (failed > 0) {
      warnings.push(
        `${failed} archived-character ${failed === 1 ? 'bundle' : 'bundles'} could not be deleted from the files folder.`,
      );
    }
  }

  moduleLogger.info('Deleted existing user data', {
    kind,
    deletedCounts: counts.rows,
    storedFiles: counts.storedFiles,
    unopened: counts.unopened,
    archiveBundlesKept: keepArchives ? archiveBundles.length : 0,
    archiveBundlesDeleted,
    instancePreferences: counts.preferences,
  });
  return { counts, archiveBundles: keepArchives ? archiveBundles.length : archiveBundlesDeleted };
}

/**
 * Deletes all user data before a restore (for 'replace' mode). The API keys
 * stay, because a backup holds none.
 *
 * Runs only inside `withJobsSuspended` (`lib/background-jobs/suspension.ts`),
 * and throws before it deletes anything when it is not: a job that ran through
 * the wipe would write its result afterwards. Throws too, with the databases as
 * they were, when a table cannot be cleared. Either way the folder watchers are
 * stopped by then: the caller ends with `reconcileMountWatchersOrWarning`.
 */
export async function deleteUserData(
  options?: DeleteUserDataOptions
): Promise<void> {
  await wipe('replace', options);
}

export type { DeleteSummary };

function summaryOf(counts: WipeCounts, archiveBundles: number, archiveBundlesKept: boolean): DeleteSummary {
  const rows = (table: string): number => counts.rows[table] ?? 0;
  return {
    characters: rows('characters'),
    chats: rows('chats'),
    tags: rows('tags'),
    files: counts.storedFiles,
    memories: rows('memories'),
    apiKeys: rows('api_keys'),
    archiveBundles,
    archiveBundlesKept,
    projects: rows('projects'),
    profiles: {
      connection: rows('connection_profiles'),
      image: rows('image_profiles'),
      embedding: rows('embedding_profiles'),
    },
    templates: {
      prompt: rows('prompt_templates'),
      roleplay: rows('roleplay_templates'),
    },
  };
}

/**
 * Deletes all user data including API keys.
 * This is a complete account reset. The counts are of the rows it deleted.
 * Runs only inside `withJobsSuspended`, as {@link deleteUserData} does. Done or
 * failed, it ends by having the folders watched that the stores now ask for, and
 * then tells the open windows to read everything again.
 */
export async function deleteAllUserData(
  options?: Omit<DeleteUserDataOptions, 'warnings'>
): Promise<DeleteSummary> {
  let summary: DeleteSummary | undefined;
  try {
    summary = await deleteEverything(options);
    return summary;
  } finally {
    const watchersWarning = await reconcileMountWatchersOrWarning();
    if (summary && watchersWarning) summary.warnings = [...(summary.warnings ?? []), watchersWarning];
    moduleLogger.debug('Announcing that all data was deleted');
    publishRealtime('all');
  }
}

async function deleteEverything(options?: Omit<DeleteUserDataOptions, 'warnings'>): Promise<DeleteSummary> {
  const warnings: string[] = [];
  const { counts, archiveBundles } = await wipe('delete-data', { ...options, warnings });

  // The three built-in stores went with the rest, and an instance without them
  // cannot take an upload. A replace restore makes its own check, once the
  // archive's stores are in.
  const storesWarning = await ensureBuiltInStoresOrWarning();
  if (storesWarning) warnings.push(storesWarning);

  const summary: DeleteSummary = {
    ...summaryOf(counts, archiveBundles, options?.keepArchivedCharacterBundles !== false),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  moduleLogger.info('Complete user data deletion finished', { summary });
  return summary;
}

/**
 * Preview what will be deleted (counts only, no actual deletion). A database
 * that is not open cannot be counted and will not be wiped, and `warnings` says so.
 */
export async function previewDeleteAllUserData(): Promise<DeleteSummary> {
  const archiveBundles = await listArchiveBundles();
  // Whether the bundles survive is the caller's checkbox, so `kept` here just
  // states the default.
  const counts = countWipe('delete-data');
  const warnings = unopenedWarnings(
    counts.unopened,
    'so what is in it is not counted here and will not be deleted. Restart Quilltap first if it should go too.',
  );
  moduleLogger.debug('Previewed the deletion of all data', { archiveBundles: archiveBundles.length, unopened: counts.unopened });
  return { ...summaryOf(counts, archiveBundles.length, true), ...(warnings.length > 0 ? { warnings } : {}) };
}
