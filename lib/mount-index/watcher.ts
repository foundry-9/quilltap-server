/**
 * Mount Point Filesystem Watcher
 *
 * Watches each enabled document mount point's basePath for real-time
 * filesystem changes. When a file is added, modified, or removed externally,
 * the watcher updates the mount index and schedules re-embedding for any
 * chunks that need it.
 *
 * One watcher is maintained per mount point so that enabling, disabling, or
 * reconfiguring a single mount point does not disturb the others. The API
 * routes that mutate mount points (POST/PATCH/DELETE) call
 * {@link attachMountPoint}, {@link refreshMountPoint}, and
 * {@link detachMountPoint} to keep watchers in sync with the database.
 *
 * Each store runs one {@link createRecursiveWatcher} (`lib/files/recursive-watcher.ts`),
 * which owns the native recursive `fs.watch`, the per-path debounce, the
 * resolution of each event against the disk, the cloud-placeholder guard and
 * the polling fallback. This module keeps only the document-store domain:
 * what a changed file, a vanished path or an arriving folder means for the
 * index.
 *
 * Whatever the watcher changes in the index (or a folder arriving or leaving)
 * is announced with {@link publishMountChange}, debounced per store, so an
 * open browser re-reads a store edited outside Quilltap.
 *
 * The initial startup scan (the `mount-point-scan` start-up phase) remains the
 * source of truth for baseline indexing; the watcher only reacts to events
 * that occur after it is running.
 *
 * Escape hatch for network filesystems (SMB, NFS) where native events may be
 * missed: `QUILLTAP_WATCHER_POLLING=1` walks the store every couple of seconds
 * and compares each indexable file's mtime and size with the previous walk
 * (see {@link snapshotStore}). A store whose filesystem refuses a recursive
 * watch falls back to the same polling on its own.
 *
 * @module mount-index/watcher
 */

import { processSingleton } from '@/lib/utils/process-singleton';
import path from 'path';
import fs from 'fs/promises';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import {
  detectFileType,
  isListedOnDiskNow,
  matchesPattern,
  keepRenamedFilesClosed,
  processMountFile,
  removeMountFile,
  staysClosedUnindexed,
  updateMountPointTotals,
  walkDirectory,
} from './scanner';
import { BasePathUnavailableError, checkBasePathAvailability } from './base-path-availability';
import { enqueueEmbeddingJobsForMountPoint } from './embedding-scheduler';
import {
  onDocumentWritten,
  onDocumentDeleted,
  onDocumentMoved,
} from './db-store-events';
import { reindexLinkGroupSiblings } from './link-groups';
import { publishMountChange } from './realtime';
import { DocMountPoint } from '@/lib/schemas/mount-index.types';
import {
  createRecursiveWatcher,
  type PolledFile,
  type RecursiveWatcher,
} from '@/lib/files/recursive-watcher';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:Watcher');

// ============================================================================
// STATE
// ============================================================================

interface MountWatcher {
  mountPoint: DocMountPoint;
  instance: RecursiveWatcher | null;
  embeddingTimer: NodeJS.Timeout | null;
  pendingEmbedding: boolean;
  /** Debounces the realtime hint across a burst of changes. */
  publishTimer: NodeJS.Timeout | null;
}

/**
 * Running watchers by mount point id, one map per process (#474): start-up
 * starts them in one bundle copy of this module and the Scriptorium's routes
 * stop and restart them through another, so a per-copy map would leave a
 * disabled or deleted store's watcher running.
 */
const watchers = processSingleton(
  'mount-index.watcher.watchers',
  () => new Map<string, MountWatcher>(),
);

/** Per-mount-point debounce — batches embedding enqueue after a burst of edits */
const EMBEDDING_DEBOUNCE_MS = 2000;

/** Per-mount-point debounce — one realtime hint for a burst of changes */
const PUBLISH_DEBOUNCE_MS = 250;

// ============================================================================
// DATABASE-BACKED STORE EVENT BRIDGE
// ============================================================================
//
// Database-backed stores have no filesystem watcher — they emit events from
// database-store.ts when documents are written/deleted/moved. Bridge those
// events into the same embedding-enqueue debounce semantics the filesystem
// watcher uses, so downstream behaviour stays uniform.
//
// The same debounce refreshes the store's cached stats (fileCount, chunkCount,
// totalSizeBytes), once per burst. Writers that go straight through
// `writeDatabaseDocument` — the character vault scaffold, prompts, wardrobe,
// scenarios — never refreshed them, so a new character's vault showed 0 files
// until something else did (#395). Skipped in the job child, whose writes are
// buffered to the parent: a count read there would not see them.
//
// Chunking itself is NOT done here: `writeDatabaseDocument` re-chunks inline on
// write (and store-file / doc-edit chunk on their own paths), so by the time the
// debounce fires the chunks already exist and only need embedding. Doing the
// chunk here as well would delete and rebuild chunks those writers just created,
// needlessly discarding their embeddings.

interface DatabaseStoreDebouncer {
  timer: NodeJS.Timeout | null;
  pending: boolean;
}
/** One debounce per database-backed store per process, whichever copy schedules it. */
const databaseStoreDebouncers = processSingleton(
  'mount-index.watcher.databaseStoreDebouncers',
  () => new Map<string, DatabaseStoreDebouncer>(),
);

function scheduleDatabaseStoreFollowUp(mountPointId: string): void {
  let state = databaseStoreDebouncers.get(mountPointId);
  if (!state) {
    state = { timer: null, pending: false };
    databaseStoreDebouncers.set(mountPointId, state);
  }
  state.pending = true;
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(async () => {
    state!.timer = null;
    if (!state!.pending) return;
    state!.pending = false;
    if (!isJobChild()) {
      try {
        await getRepositories().docMountPoints.refreshStats(mountPointId);
        logger.debug('Refreshed database-backed store stats after changes', { mountPointId });
      } catch (err) {
        logger.warn('Failed to refresh stats for database-backed store', {
          mountPointId,
          error: getErrorMessage(err),
        });
      }
    }
    try {
      const enqueued = await enqueueEmbeddingJobsForMountPoint(mountPointId);
    } catch (err) {
      logger.warn('Failed to enqueue embedding jobs for database-backed store', {
        mountPointId,
        error: getErrorMessage(err),
      });
    }
  }, EMBEDDING_DEBOUNCE_MS);
}

// Subscribe once per process, whichever bundle loads this module first: the
// emitter is process-wide, so a second bundle subscribing again would run
// every follow-up twice.
processSingleton('mount-index.watcher.dbStoreEventBridge', () => {
  onDocumentWritten(event => scheduleDatabaseStoreFollowUp(event.mountPointId));
  onDocumentDeleted(event => scheduleDatabaseStoreFollowUp(event.mountPointId));
  onDocumentMoved(event => scheduleDatabaseStoreFollowUp(event.mountPointId));
  logger.debug('Subscribed the database-backed store follow-up to document events');
  return true;
});

// ============================================================================
// HELPERS
// ============================================================================

function scheduleEmbedding(watcher: MountWatcher): void {
  watcher.pendingEmbedding = true;
  if (watcher.embeddingTimer) {
    clearTimeout(watcher.embeddingTimer);
  }
  watcher.embeddingTimer = setTimeout(async () => {
    watcher.embeddingTimer = null;
    if (!watcher.pendingEmbedding) return;
    watcher.pendingEmbedding = false;
    try {
      const enqueued = await enqueueEmbeddingJobsForMountPoint(watcher.mountPoint.id);
    } catch (err) {
      logger.warn('Failed to enqueue embedding jobs after watcher changes', {
        mountPointId: watcher.mountPoint.id,
        error: getErrorMessage(err),
      });
    }
  }, EMBEDDING_DEBOUNCE_MS);
}

/** Tell open browsers this store changed on disk, once per burst. */
function schedulePublish(watcher: MountWatcher): void {
  if (watcher.publishTimer) clearTimeout(watcher.publishTimer);
  watcher.publishTimer = setTimeout(() => {
    watcher.publishTimer = null;
    logger.debug('Mount watcher announcing an outside change', { mountPointId: watcher.mountPoint.id });
    publishMountChange(watcher.mountPoint.id);
  }, PUBLISH_DEBOUNCE_MS);
}

// ============================================================================
// EVENT HANDLERS
// ============================================================================

async function handleAddOrChange(
  watcher: MountWatcher,
  absolutePath: string,
  relativePath: string
): Promise<void> {
  // What the store indexes is `processMountFile`'s to decide, for every type:
  // it also keeps the entry of a picture a Deconvert left behind (#1032).
  const outcome = await processMountFile(watcher.mountPoint, absolutePath, relativePath);

  switch (outcome.status) {
    case 'unchanged':
    case 'unsupported':
      return;
    case 'empty':
    // The indexer has logged why; the next scan comes back for it.
    case 'names-unknown':
    case 'closure-kept':
      return;
    case 'in-cloud':
      // iCloud / OneDrive evicting a file fires a change event. Reading it
      // would download it straight back; the download that brings it home
      // fires another, which indexes it.
      logger.debug('Mount watcher left a cloud-evicted file unread', {
        mountPointId: watcher.mountPoint.id,
        relativePath,
      });
      return;
    case 'new':
    case 'modified':
      logger.info('Mount watcher processed file change', {
        mountPointId: watcher.mountPoint.id,
        relativePath,
        status: outcome.status,
        chunksCreated: outcome.chunksCreated,
      });
      await updateMountPointTotals(watcher.mountPoint.id);
      scheduleEmbedding(watcher);
      schedulePublish(watcher);
      if (outcome.status === 'modified') {
        // A hard-linked file's other names hold the same new bytes, but the OS
        // may report the edit for this name only (#1036). Re-indexing writes
        // nothing to disk, and an event that does come for a sibling finds it
        // unchanged, so this cannot go round in circles.
        const siblings = await reindexLinkGroupSiblings(watcher.mountPoint.id, relativePath);
        logger.debug('Mount watcher carried an outside edit to the hard-linked names', {
          mountPointId: watcher.mountPoint.id,
          relativePath,
          siblings,
        });
      }
      return;
  }
}

async function handleUnlink(
  watcher: MountWatcher,
  relativePath: string
): Promise<void> {
  if (!detectFileType(relativePath)) return;

  const leaving = await getRepositories().docMountFileLinks.findByMountPointAndPath(watcher.mountPoint.id, relativePath);
  const [removed] = await dropGoneFiles(watcher, leaving ? [leaving] : []);
  if (removed) {
    logger.info('Mount watcher removed file from index', {
      mountPointId: watcher.mountPoint.id,
      relativePath,
    });
    await updateMountPointTotals(watcher.mountPoint.id);
    schedulePublish(watcher);
  }
}

/**
 * Drop the entries of files the watcher found gone; answers the ones that went.
 * One closed to characters may have to stay (`keepRenamedFilesClosed`), and the
 * look for that takes time, in which a file can come back (a sync client, a git
 * checkout). Its own event may have been handled by then, so the disk is asked
 * again just before an entry goes, as a scan asks it.
 */
async function dropGoneFiles<T extends Parameters<typeof staysClosedUnindexed>[1] & { id: string; source: string }>(
  { mountPoint }: MountWatcher,
  leaving: readonly T[],
): Promise<T[]> {
  // The database holds the only copy of an upload's bytes, whatever left the disk at its path.
  const onDisk = leaving.filter((entry) => entry.source !== 'database');
  if (onDisk.length === 0) return [];
  const keptForNow = await keepRenamedFilesClosed(mountPoint, onDisk);
  const dropped: T[] = [];
  for (const entry of onDisk) {
    if (keptForNow.has(entry.id) || await staysClosedUnindexed(mountPoint, entry)) {
      logger.debug('Mount watcher kept the entry of a closed file', { mountPointId: mountPoint.id, relativePath: entry.relativePath });
      continue;
    }
    if (await removeMountFile(mountPoint.id, entry.relativePath, {
      unless: () => isListedOnDiskNow(mountPoint, entry.relativePath),
    })) dropped.push(entry);
  }
  return dropped;
}

/**
 * A path the watcher found gone. Drop it from the index; after a rename of a
 * path with no indexable extension, also drop everything indexed beneath it,
 * since a folder deleted or moved out of the store sends a single event for
 * the folder alone.
 *
 * When the store's own folder is not there (an unplugged drive, a share that
 * dropped, a folder moved away) every path in it is gone, and that says
 * nothing about the files: the index keeps them, as a scan does.
 */
async function handleGone(
  watcher: MountWatcher,
  relativePath: string,
  sawRename: boolean,
): Promise<void> {
  const root = await checkBasePathAvailability(watcher.mountPoint.basePath);
  if (!root.available) {
    logger.debug('Mount watcher kept a path in the index: the store folder is unavailable', {
      mountPointId: watcher.mountPoint.id,
      relativePath,
      reason: root.reason,
    });
    return;
  }
  await handleUnlink(watcher, relativePath);
  if (sawRename && !detectFileType(relativePath)) {
    await removeIndexedBeneath(watcher, relativePath);
    // A folder that left, even an empty one, changes the listing.
    schedulePublish(watcher);
  }
}

/**
 * A folder appeared by rename: index every file in it, since a folder moved
 * in also sends a single event.
 */
async function handleDirArrived(watcher: MountWatcher, relativePath: string): Promise<void> {
  const { mountPoint } = watcher;
  const files = await walkDirectory(
    mountPoint.basePath,
    mountPoint.includePatterns,
    mountPoint.excludePatterns,
    relativePath,
  );
  logger.debug('Mount watcher indexing a folder that arrived', {
    mountPointId: mountPoint.id,
    relativePath,
    files: files.length,
  });
  for (const file of files) {
    await handleAddOrChange(watcher, file.absolutePath, file.relativePath);
  }
  // A folder that arrived, even an empty one, changes the listing.
  schedulePublish(watcher);
}

/** Drop every indexed file under a folder that has left the store. */
async function removeIndexedBeneath(
  watcher: MountWatcher,
  folderRelativePath: string,
): Promise<void> {
  const prefix = folderRelativePath + path.sep;
  const indexed = await getRepositories().docMountFiles.findByMountPointId(watcher.mountPoint.id);
  const doomed = indexed.filter(f => f.relativePath.startsWith(prefix));
  if (doomed.length === 0) return;

  const dropped = await dropGoneFiles(watcher, doomed);
  if (dropped.length === 0) return;
  logger.info('Mount watcher removed a departed folder from index', {
    mountPointId: watcher.mountPoint.id,
    relativePath: folderRelativePath,
    removed: dropped.length,
  });
  await updateMountPointTotals(watcher.mountPoint.id);
}

// ============================================================================
// WATCHER LIFECYCLE
// ============================================================================

async function startWatcherFor(mountPoint: DocMountPoint): Promise<void> {
  // Database-backed stores have no filesystem to watch — content changes
  // flow through db-store-events, which the module-level subscription in the
  // bridge above translates into the same embedding-scheduler enqueues the
  // filesystem watcher triggers.
  if (mountPoint.mountType === 'database') {
    return;
  }

  // Guard: basePath must exist and be accessible
  try {
    await fs.access(mountPoint.basePath);
  } catch {
    logger.warn('Skipping watcher for inaccessible mount point', {
      mountPointId: mountPoint.id,
      basePath: mountPoint.basePath,
    });
    return;
  }

  const watcher: MountWatcher = {
    mountPoint,
    instance: null,
    embeddingTimer: null,
    pendingEmbedding: false,
    publishTimer: null,
  };

  watcher.instance = createRecursiveWatcher({
    root: mountPoint.basePath,
    normalize: filename => path.normalize(filename),
    ignore: rel => isExcluded(rel, mountPoint),
    polling: { snapshot: () => snapshotStore(mountPoint) },
    on: {
      file: rel => handleAddOrChange(watcher, path.join(mountPoint.basePath, rel), rel),
      gone: (rel, sawRename) => handleGone(watcher, rel, sawRename),
      dirArrived: rel => handleDirArrived(watcher, rel),
      inCloud: rel => {
        logger.debug('Mount watcher left a cloud-evicted file unread', {
          mountPointId: mountPoint.id,
          relativePath: rel,
        });
      },
    },
    log: logger,
    logContext: { mountPointId: mountPoint.id },
  });
  watchers.set(mountPoint.id, watcher);

  logger.info('Mount watcher started', {
    mountPointId: mountPoint.id,
    name: mountPoint.name,
    basePath: mountPoint.basePath,
    polling: watcher.instance.mode === 'polling',
  });
}

/** Excluded by the store's patterns, on any path segment. */
function isExcluded(relativePath: string, mountPoint: DocMountPoint): boolean {
  return mountPoint.excludePatterns.some(p => matchesPattern(relativePath, p));
}

/**
 * The polling snapshot: walk the store and stat every file the scanner would
 * index. Files it would never index are left out, so they cost nothing per
 * walk; an edit to a picture that has an index entry waits for the next scan
 * here. Throws when the store's folder is missing or unreadable: an empty
 * answer would say that every file had been deleted. The polling loop then
 * keeps the walk before and tries again.
 */
async function snapshotStore(mountPoint: DocMountPoint): Promise<Map<string, PolledFile>> {
  const unreadable: string[] = [];
  const files = await walkDirectory(
    mountPoint.basePath,
    mountPoint.includePatterns,
    mountPoint.excludePatterns,
    '',
    unreadable,
  );
  // Asked after the walk, which may have been under way when the folder went.
  const root = await checkBasePathAvailability(mountPoint.basePath);
  if (!root.available) throw new BasePathUnavailableError(mountPoint.basePath, root);
  if (unreadable.includes('')) throw new Error("The store's folder could not be read.");
  const snapshot = new Map<string, PolledFile>();
  for (const file of files) {
    if (!detectFileType(file.relativePath)) continue;
    try {
      const stat = await fs.stat(file.absolutePath);
      snapshot.set(file.relativePath, { mtimeMs: stat.mtimeMs, size: stat.size });
    } catch {
      // Gone between the walk and the stat; the next walk reports it.
    }
  }
  return snapshot;
}

function stopWatcherFor(mountPointId: string): void {
  const watcher = watchers.get(mountPointId);
  if (!watcher) {
    logger.debug('No mount watcher running to stop', { mountPointId });
    return;
  }

  if (watcher.embeddingTimer) clearTimeout(watcher.embeddingTimer);
  if (watcher.publishTimer) clearTimeout(watcher.publishTimer);
  watcher.instance?.close();
  watchers.delete(mountPointId);

  logger.info('Mount watcher stopped', { mountPointId });
}

// ============================================================================
// PUBLIC API
// ============================================================================

/**
 * Start watchers for every enabled mount point. Safe to call multiple
 * times — existing watchers are left in place.
 */
export async function startMountWatchers(): Promise<void> {
  try {
    const repos = getRepositories();
    const enabled = await repos.docMountPoints.findEnabled();

    logger.info('Starting mount watchers', { count: enabled.length });

    for (const mp of enabled) {
      if (watchers.has(mp.id)) continue;
      await startWatcherFor(mp);
    }
  } catch (err) {
    logger.error('Failed to start mount watchers', {
      error: getErrorMessage(err),
    });
  }
}

/**
 * Stop every running watcher. Synchronous, so the shutdown hook registered
 * beside the start call (the `schedulers-and-watchers` start-up phase,
 * `lib/startup/phases/server.ts`) finishes before the database
 * handlers close the connections a pending timer would reach for.
 */
export function stopMountWatchers(): void {
  logger.info('Stopping all mount watchers', { count: watchers.size });
  for (const id of Array.from(watchers.keys())) stopWatcherFor(id);
}

/**
 * Begin watching a newly-created or newly-enabled mount point.
 */
export async function attachMountPoint(mountPoint: DocMountPoint): Promise<void> {
  if (!mountPoint.enabled) return;
  if (watchers.has(mountPoint.id)) return;
  await startWatcherFor(mountPoint);
}

/**
 * Stop watching a mount point (deletion or disablement).
 */
export async function detachMountPoint(mountPointId: string): Promise<void> {
  stopWatcherFor(mountPointId);
}

/**
 * Restart a watcher after the mount point's configuration changed
 * (basePath, patterns, or enabled flag toggled).
 */
export async function refreshMountPoint(mountPoint: DocMountPoint): Promise<void> {
  stopWatcherFor(mountPoint.id);
  if (mountPoint.enabled) {
    await startWatcherFor(mountPoint);
  }
}

