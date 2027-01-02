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
 * {@link detachMountPoint} to keep watchers in sync with the database. The three
 * take a store's id, run one at a time per store, and read the row inside that
 * turn, so the last of several quick changes decides. A store that is being
 * converted has no watcher; the conversion asks for one when it ends.
 *
 * What changes the stores as a whole (start-up, a restore, Delete All Data)
 * calls {@link reconcileMountWatchers}, which brings every watcher in line with
 * the rows. Server process only: the job child holds no watcher.
 *
 * A watcher keeps no copy of the row. Its handlers read the store again before
 * they touch the index ({@link watchedStore}), and do nothing once the store has
 * another folder or kind: an event can arrive after either changed.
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
import { constants } from 'fs';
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
import { isWriteLeftover } from './write-leftovers';
import { publishMountChange } from './realtime';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { withTimeout } from '@/lib/promise-timeout';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { DocMountPoint } from '@/lib/schemas/mount-index.types';
import {
  createRecursiveWatcher,
  type PolledFile,
  type RecursiveWatcher,
} from '@/lib/files/recursive-watcher';
import { cancelDeferredWork, deferWork } from '@/lib/process/deferred-work';
import { runOperation } from '@/lib/process/open-operations';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const logger = createServiceLogger('MountIndex:Watcher');

// ============================================================================
// STATE
// ============================================================================

/**
 * The watching of one store, from its first watcher to the detach. A restart
 * hands it on to the next watcher, so ending it reaches the earlier ones too: a
 * closed watcher may still be waiting for the disk to say what an event was, and
 * calls its handler after that. A restart does not end it: a folder that is
 * being indexed is finished, each file for the store as it is by then.
 */
interface Watch {
  /** Set when the store is no longer to be watched; a handler then starts nothing more. */
  stopped: boolean;
}

interface MountWatcher {
  mountPointId: string;
  /** The folder this watcher watches, which the store may have left since. */
  basePath: string;
  /** The settings it was started with ({@link watchedSettings}). */
  settings: string;
  watch: Watch;
  instance: RecursiveWatcher | null;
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

/** The watch each store is under, until {@link endWatch}. */
const watches = processSingleton('mount-index.watcher.watches', () => new Map<string, Watch>());

/**
 * The handlers at work, by store. Apart from the running watchers, because a
 * handler outlives its own: closing one ends its events and not the file being
 * indexed.
 */
const runningHandlers = processSingleton(
  'mount-index.watcher.runningHandlers',
  () => new Map<string, Set<Promise<void>>>(),
);

/** How often every watcher was stopped, so that one still starting is not left behind. */
const lifecycle = processSingleton('mount-index.watcher.lifecycle', () => ({ stops: 0 }));

/** Starting, restarting and stopping a store's watcher, one at a time per store. */
const oneAtATime = createKeyedLock('mount-index.watcher');

/**
 * The longest wait for a running handler, and for a folder that does not
 * answer (a stalled share). It ends every wait behind {@link oneAtATime}.
 */
const WAIT_LIMIT_MS = 30_000;

/** A store's watcher is stopped, but a file it was indexing has not finished. */
export class WatcherStillWorkingError extends Error {
  constructor(readonly mountPointId: string) {
    super('Quilltap is still indexing a file that changed in this store. Try again in a minute.');
    this.name = 'WatcherStillWorkingError';
  }
}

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

/**
 * The follow-up is deferred work, so a shutdown runs it at once and a lock
 * finishes it before the databases close (`lib/process/deferred-work.ts`).
 */
function scheduleDatabaseStoreFollowUp(mountPointId: string): void {
  deferWork(
    `document store follow-up:${mountPointId}`,
    EMBEDDING_DEBOUNCE_MS,
    () => runOperation('document store: count and embed', () => followUpDatabaseStore(mountPointId)),
  );
}

/** What a burst of changes to a database-backed store is followed by. Never throws. */
async function followUpDatabaseStore(mountPointId: string): Promise<void> {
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

const embeddingKey = (mountPointId: string) => `folder watcher embed:${mountPointId}`;

/** Deferred work of the store and not of the watcher: a restart of the watcher does not lose it. */
function scheduleEmbedding({ mountPointId }: MountWatcher): void {
  deferWork(embeddingKey(mountPointId), EMBEDDING_DEBOUNCE_MS, async () => {
    try {
      await runOperation('folder watcher: embed', () => enqueueEmbeddingJobsForMountPoint(mountPointId));
    } catch (err) {
      logger.warn('Failed to enqueue embedding jobs after watcher changes', {
        mountPointId,
        error: getErrorMessage(err),
      });
    }
  });
}

/** Tell open browsers this store changed on disk, once per burst. */
function schedulePublish(watcher: MountWatcher): void {
  if (watcher.publishTimer) clearTimeout(watcher.publishTimer);
  watcher.publishTimer = setTimeout(() => {
    watcher.publishTimer = null;
    logger.debug('Mount watcher announcing an outside change', { mountPointId: watcher.mountPointId });
    publishMountChange(watcher.mountPointId);
  }, PUBLISH_DEBOUNCE_MS);
}

// ============================================================================
// EVENT HANDLERS
// ============================================================================

/**
 * The store as it is now, or null when this watcher has nothing more to say
 * about it: it was stopped, or the store is gone, switched off, in the database
 * or in another folder. A store that could not be read throws; the event is then
 * logged and left to the next scan.
 */
async function watchedStore(watcher: MountWatcher): Promise<DocMountPoint | null> {
  const store = watcher.watch.stopped ? null : await readStore(watcher.mountPointId);
  if (!watcher.watch.stopped && store?.enabled && store.mountType !== 'database' && store.basePath === watcher.basePath) {
    return store;
  }
  logger.debug('Mount watcher left an event alone: the store changed, or its watcher was stopped', {
    mountPointId: watcher.mountPointId,
    stopped: watcher.watch.stopped,
    mountType: store?.mountType,
  });
  return null;
}

/** Run a handler on the store as it is now, and count it as running (and mark it open) until it ends. */
function handle(watcher: MountWatcher, work: (store: DocMountPoint) => Promise<void>): Promise<void> {
  const { mountPointId } = watcher;
  const running = runningHandlers.get(mountPointId) ?? new Set<Promise<void>>();
  runningHandlers.set(mountPointId, running);
  const run = runOperation('folder watcher: index', async () => {
    const store = await watchedStore(watcher);
    if (store) await work(store);
  });
  running.add(run);
  return run.finally(() => {
    running.delete(run);
    if (running.size === 0 && runningHandlers.get(mountPointId) === running) runningHandlers.delete(mountPointId);
  });
}

async function handleAddOrChange(
  watcher: MountWatcher,
  mountPoint: DocMountPoint,
  absolutePath: string,
  relativePath: string
): Promise<void> {
  // What the store indexes is `processMountFile`'s to decide, for every type:
  // it also keeps the entry of a picture a Deconvert left behind (#1032).
  const outcome = await processMountFile(mountPoint, absolutePath, relativePath);

  switch (outcome.status) {
    case 'unchanged':
    case 'unsupported':
      return;
    case 'empty':
    // The indexer has logged why; the next scan comes back for it.
    case 'names-unknown':
    case 'closure-kept':
    // Both the file and the upload stay; a scan names the path.
    case 'beside-upload':
      return;
    case 'in-cloud':
      // iCloud / OneDrive evicting a file fires a change event. Reading it
      // would download it straight back; the download that brings it home
      // fires another, which indexes it.
      logger.debug('Mount watcher left a cloud-evicted file unread', {
        mountPointId: watcher.mountPointId,
        relativePath,
      });
      return;
    case 'new':
    case 'modified':
      logger.info('Mount watcher processed file change', {
        mountPointId: watcher.mountPointId,
        relativePath,
        status: outcome.status,
        chunksCreated: outcome.chunksCreated,
      });
      await updateMountPointTotals(watcher.mountPointId);
      scheduleEmbedding(watcher);
      schedulePublish(watcher);
      if (outcome.status === 'modified') {
        // A hard-linked file's other names hold the same new bytes, but the OS
        // may report the edit for this name only (#1036). Re-indexing writes
        // nothing to disk, and an event that does come for a sibling finds it
        // unchanged, so this cannot go round in circles.
        const siblings = await reindexLinkGroupSiblings(watcher.mountPointId, relativePath);
        logger.debug('Mount watcher carried an outside edit to the hard-linked names', {
          mountPointId: watcher.mountPointId,
          relativePath,
          siblings,
        });
      }
      return;
  }
}

async function handleUnlink(
  watcher: MountWatcher,
  mountPoint: DocMountPoint,
  relativePath: string
): Promise<void> {
  if (!detectFileType(relativePath)) return;

  const leaving = await getRepositories().docMountFileLinks.findByMountPointAndPath(watcher.mountPointId, relativePath);
  const [removed] = await dropGoneFiles(watcher, mountPoint, leaving ? [leaving] : []);
  if (removed) {
    logger.info('Mount watcher removed file from index', {
      mountPointId: watcher.mountPointId,
      relativePath,
    });
    await updateMountPointTotals(watcher.mountPointId);
    schedulePublish(watcher);
  }
}

/**
 * Drop the entries of files the watcher found gone; answers the ones that went.
 * One closed to characters may have to stay (`keepRenamedFilesClosed`), and the
 * look for that takes time, in which a file can come back (a sync client, a git
 * checkout). Its own event may have been handled by then, so the disk is asked
 * again just before an entry goes, as a scan asks it. An entry that cannot be
 * deleted is left to the next scan and holds up no other. When the store cannot be
 * read, the rest are left to the next scan, and the answer still has the ones that went.
 */
async function dropGoneFiles<T extends Parameters<typeof staysClosedUnindexed>[1] & { id: string; source: string }>(
  watcher: MountWatcher,
  mountPoint: DocMountPoint,
  leaving: readonly T[],
): Promise<T[]> {
  // The database holds the only copy of an upload's bytes, whatever left the disk at its path.
  const onDisk = leaving.filter((entry) => entry.source !== 'database');
  if (onDisk.length === 0) return [];
  const keptForNow = await keepRenamedFilesClosed(mountPoint, onDisk);
  const dropped: T[] = [];
  for (const [index, entry] of onDisk.entries()) {
    // A departed folder can hold many: each goes for the store as it is by then.
    let now: DocMountPoint | null;
    try {
      now = await watchedStore(watcher);
    } catch (error) {
      logger.warn('Mount watcher could not read the store while it dropped files that are gone; the next scan drops the rest', {
        mountPointId: watcher.mountPointId, dropped: dropped.length, left: onDisk.length - index, error: getErrorMessage(error),
      });
      break;
    }
    if (!now) break;
    if (keptForNow.has(entry.id) || await staysClosedUnindexed(now, entry)) {
      logger.debug('Mount watcher kept the entry of a closed file', { mountPointId: now.id, relativePath: entry.relativePath });
      continue;
    }
    try {
      if (await removeMountFile(now.id, entry, {
        unless: () => isListedOnDiskNow(now, entry.relativePath),
      })) dropped.push(entry);
    } catch (error) {
      logger.warn('Mount watcher could not remove a file that is gone from the index', {
        mountPointId: now.id, relativePath: entry.relativePath, error: getErrorMessage(error),
      });
    }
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
  mountPoint: DocMountPoint,
  relativePath: string,
  sawRename: boolean,
): Promise<void> {
  const root = await checkBasePathAvailability(mountPoint.basePath);
  if (!root.available) {
    logger.debug('Mount watcher kept a path in the index: the store folder is unavailable', {
      mountPointId: watcher.mountPointId,
      relativePath,
      reason: root.reason,
    });
    return;
  }
  await handleUnlink(watcher, mountPoint, relativePath);
  if (sawRename && !detectFileType(relativePath)) {
    await removeIndexedBeneath(watcher, mountPoint, relativePath);
    // A folder that left, even an empty one, changes the listing.
    schedulePublish(watcher);
  }
}

/**
 * A folder appeared by rename: index every file in it, since a folder moved
 * in also sends a single event.
 */
async function handleDirArrived(watcher: MountWatcher, mountPoint: DocMountPoint, relativePath: string): Promise<void> {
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
    // A large folder takes a while: each file is indexed for the store as it is by then.
    const now = await watchedStore(watcher);
    if (!now) return;
    await handleAddOrChange(watcher, now, file.absolutePath, file.relativePath);
  }
  // A folder that arrived, even an empty one, changes the listing.
  schedulePublish(watcher);
}

/** Drop every indexed file under a folder that has left the store. */
async function removeIndexedBeneath(
  watcher: MountWatcher,
  mountPoint: DocMountPoint,
  folderRelativePath: string,
): Promise<void> {
  const prefix = folderRelativePath + path.sep;
  const indexed = await getRepositories().docMountFiles.findByMountPointId(watcher.mountPointId);
  const doomed = indexed.filter(f => f.relativePath.startsWith(prefix));
  if (doomed.length === 0) return;

  const dropped = await dropGoneFiles(watcher, mountPoint, doomed);
  if (dropped.length === 0) return;
  logger.info('Mount watcher removed a departed folder from index', {
    mountPointId: watcher.mountPointId,
    relativePath: folderRelativePath,
    removed: dropped.length,
  });
  await updateMountPointTotals(watcher.mountPointId);
}

// ============================================================================
// WATCHER LIFECYCLE
// ============================================================================

/**
 * The store's row, or null when there is none. A row that could not be read
 * throws: taken for "no such store", it would end a watcher that is wanted.
 */
function readStore(mountPointId: string): Promise<DocMountPoint | null> {
  return withStrictRepositoryFailures(() => getRepositories().docMountPoints.findById(mountPointId));
}

/** What of a store's row its watcher is made from: a change of it asks for another. */
function watchedSettings({ basePath, includePatterns, excludePatterns }: DocMountPoint): string {
  return JSON.stringify([basePath, includePatterns, excludePatterns]);
}

/**
 * Whether a store's folder can be watched: `closed` is a folder that is there and
 * that Quilltap may not read.
 *
 * @throws when it is not there, is no folder, or does not answer in time
 */
async function lookAtFolder(basePath: string): Promise<'open' | 'closed'> {
  const look = async () => {
    const folder = await checkBasePathAvailability(basePath);
    if (!folder.available) throw new BasePathUnavailableError(basePath, folder);
    return fs.access(basePath, constants.R_OK | constants.X_OK).then(() => 'open' as const, () => 'closed' as const);
  };
  return withTimeout(look(), WAIT_LIMIT_MS, 'The folder did not answer.');
}

/**
 * Start the store's watcher, if it is to have one. Only behind {@link oneAtATime}.
 * Answers false when it is to have one and its folder could not be opened.
 */
async function startWatcherFor(mountPointId: string, stopsBefore: number): Promise<boolean> {
  const mountPoint = await readStore(mountPointId);
  // Database-backed stores have no filesystem to watch — content changes
  // flow through db-store-events, which the module-level subscription in the
  // bridge above translates into the same embedding-scheduler enqueues the
  // filesystem watcher triggers. A store being converted is about to change
  // kind; the conversion settles its watcher when it ends.
  if (
    !mountPoint?.enabled ||
    mountPoint.mountType === 'database' ||
    mountPoint.conversionStatus === 'converting' ||
    mountPoint.conversionStatus === 'deconverting'
  ) {
    logger.debug('No mount watcher for this store as it is', {
      mountPointId,
      enabled: mountPoint?.enabled,
      mountType: mountPoint?.mountType,
      conversionStatus: mountPoint?.conversionStatus,
    });
    return true;
  }

  let folder: 'open' | 'closed';
  try {
    folder = await lookAtFolder(mountPoint.basePath);
  } catch (err) {
    logger.warn('Skipping watcher for inaccessible mount point', {
      mountPointId: mountPoint.id,
      basePath: mountPoint.basePath,
      error: getErrorMessage(err),
    });
    return false;
  }
  if (lifecycle.stops !== stopsBefore) {
    logger.debug('Mount watcher not started: every watcher was stopped meanwhile', { mountPointId });
    return true;
  }
  if (folder === 'closed') {
    // Watched all the same: once the folder is opened to Quilltap, events can arrive.
    logger.warn('Watching a mount point whose folder may not be read', { mountPointId, basePath: mountPoint.basePath });
  }

  const watch = watches.get(mountPoint.id) ?? { stopped: false };
  watches.set(mountPoint.id, watch);
  const watcher: MountWatcher = {
    mountPointId: mountPoint.id,
    basePath: mountPoint.basePath,
    settings: watchedSettings(mountPoint),
    watch,
    instance: null,
    publishTimer: null,
  };

  watcher.instance = createRecursiveWatcher({
    root: mountPoint.basePath,
    normalize: filename => path.normalize(filename),
    // Every save makes and removes one of the latter, and none of them is a document.
    ignore: rel => isExcluded(rel, mountPoint) || isWriteLeftover(rel),
    polling: { snapshot: () => snapshotStore(mountPoint) },
    on: {
      file: rel => handle(watcher, store => handleAddOrChange(watcher, store, path.join(store.basePath, rel), rel)),
      gone: (rel, sawRename) => handle(watcher, store => handleGone(watcher, store, rel, sawRename)),
      dirArrived: rel => handle(watcher, store => handleDirArrived(watcher, store, rel)),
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
  return folder === 'open';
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

  if (watcher.publishTimer) clearTimeout(watcher.publishTimer);
  watcher.instance?.close();
  watchers.delete(mountPointId);

  logger.info('Mount watcher stopped', { mountPointId });
}

/**
 * Close the store's watcher for good: no handler, this watcher's or an earlier
 * one's, starts anything more. A later attach begins a new watch.
 */
function endWatch(mountPointId: string): void {
  const watch = watches.get(mountPointId);
  if (watch) watch.stopped = true;
  watches.delete(mountPointId);
  stopWatcherFor(mountPointId);
}

/**
 * Wait for the handlers still at work on the store, once its watcher is closed.
 *
 * @throws {WatcherStillWorkingError} when one has not finished in time
 */
async function settleHandlers(mountPointId: string): Promise<void> {
  const running = runningHandlers.get(mountPointId);
  if (!running?.size) return;
  logger.debug('Waiting for the mount watcher to finish what it is indexing', { mountPointId, handlers: running.size });
  await withTimeout(
    Promise.allSettled([...running]),
    WAIT_LIMIT_MS,
    () => new WatcherStillWorkingError(mountPointId),
  );
}

// ============================================================================
// PUBLIC API
// ============================================================================

/** What {@link reconcileMountWatchers} could not do. */
export interface WatcherReconcileResult {
  /** The names of the stores whose watcher could not be seen to. Each keeps what it had. */
  failed: string[];
  /**
   * The names of the stores that were to get a watcher and whose folder is not there,
   * may not be read or does not answer. A watcher that was already running is not asked.
   */
  unreachable: string[];
  /** The ids of the stores whose rows are damaged and that have no watcher. */
  unread: string[];
}

/**
 * Bring the watchers in line with the stores as they are: start each one that is
 * missing, and stop or restart each one whose store is gone, switched off, kept in
 * the database, or has another folder or other patterns. One that is right is left
 * running, and so is that of a store whose row is damaged, since nothing says that
 * it is not wanted.
 *
 * Every store is read again in its own turn, so one that changes meanwhile ends
 * as its row says. When all the watchers are stopped meanwhile, it starts no more.
 *
 * @throws when the stores cannot be listed, with every watcher as it was; and in
 *   the job child, which holds none
 */
export async function reconcileMountWatchers(): Promise<WatcherReconcileResult> {
  if (isJobChild()) throw new Error('The folder watchers run in the server process only');
  const stopsBefore = lifecycle.stops;
  const { stores, unread } = await withStrictRepositoryFailures(() => getRepositories().docMountPoints.findEnabledWithUnread());
  if (unread.length > 0) {
    logger.warn('A damaged store row says nothing of its watcher, which stays as it is', { mountPointIds: unread });
  }

  const inFolders = new Map(stores.filter((store) => store.mountType !== 'database').map((store) => [store.id, store]));
  const outOfLine = [...watchers.values()].filter(({ mountPointId, settings }) => {
    const store = inFolders.get(mountPointId);
    return store ? watchedSettings(store) !== settings : !unread.includes(mountPointId);
  }).map((watcher) => watcher.mountPointId);
  const missing = [...inFolders.keys()].filter((id) => !watchers.has(id));
  logger.info('Bringing the mount watchers in line with the stores', {
    folderStores: inFolders.size, running: watchers.size, outOfLine: outOfLine.length, missing: missing.length,
  });

  const failed: string[] = [];
  const unreachable: string[] = [];
  const seeTo = async (ids: string[], bring: (id: string, stopsBefore: number) => Promise<boolean>) => {
    for (const id of ids) {
      const name = inFolders.get(id)?.name ?? id;
      try {
        if (!await bring(id, stopsBefore)) unreachable.push(name);
      } catch (err) {
        logger.warn('Failed to bring a mount watcher in line with its store', { mountPointId: id, error: getErrorMessage(err) });
        failed.push(name);
      }
    }
  };
  await seeTo(outOfLine, refresh);
  await seeTo(missing, attach);
  logger.debug('Brought the mount watchers in line with the stores', {
    running: watchers.size, failed: failed.length, unreachable: unreachable.length,
  });
  return { failed, unreachable, unread: unread.filter((id) => !watchers.has(id)) };
}

/**
 * {@link reconcileMountWatchers} for a wipe or a restore, whose own work is done
 * whatever happens here: null when {@link WatcherReconcileResult} has nothing in it,
 * else what the person should know and do. Never throws.
 */
export async function reconcileMountWatchersOrWarning(): Promise<string | null> {
  const until = 'Until Quilltap is restarted, it may not notice files that other programs change there';
  try {
    const { failed, unreachable, unread } = await reconcileMountWatchers();
    const said = [
      failed.length > 0 && `Quilltap could not start watching the folders of these document stores again: ${failed.join(', ')}. ${until}.`,
      unreachable.length > 0 && `Quilltap could not open the folders of these document stores: ${unreachable.join(', ')}. ${until}. Before you restart it, check that each folder is on this computer and can be opened.`,
      unread.length > 0 && `Quilltap could not read the records of these document stores: ${unread.join(', ')}. If one of them reads a folder, Quilltap does not notice files that other programs change there.`,
    ].filter(Boolean);
    return said.length > 0 ? said.join(' ') : null;
  } catch (error) {
    logger.warn('The mount watchers could not be brought in line with the stores', { error: getErrorMessage(error) });
    return `Quilltap could not start watching the folders of your document stores again. ${until}. ${publicErrorMessage(error)}`;
  }
}

/**
 * Start the watchers at start-up: {@link reconcileMountWatchers}, which finds none
 * running. Throws when the stores cannot be read.
 */
export async function startMountWatchers(): Promise<void> {
  await reconcileMountWatchers();
}

/**
 * Stop every running watcher, and any that is still starting. Synchronous, so
 * the shutdown hook registered beside the start call (the
 * `schedulers-and-watchers` start-up phase, `lib/startup/phases/server.ts`)
 * finishes before the database handlers close the connections a pending timer
 * would reach for. It does not wait for a handler that is running.
 */
export function stopMountWatchers(): void {
  logger.info('Stopping all mount watchers', { count: watchers.size });
  lifecycle.stops += 1;
  for (const id of Array.from(watches.keys())) endWatch(id);
}

/**
 * {@link stopMountWatchers} ahead of a wipe, and wait for the files that are being
 * indexed: an entry written after the wipe would belong to a store that is gone,
 * or be in the way of one that a restore brings back. One that does not finish in
 * thirty seconds does not hold up the wipe, as it does not hold up the delete of a
 * store. Whoever wipes calls {@link reconcileMountWatchersOrWarning} at the end.
 */
export async function stopMountWatchersForWipe(): Promise<void> {
  stopMountWatchers();
  await Promise.all([...runningHandlers.keys()].map((mountPointId) => settleHandlers(mountPointId).catch((err) => {
    logger.warn('Wiping while a mount watcher still indexes a file', { mountPointId, error: getErrorMessage(err) });
  })));
}

/** {@link startWatcherFor} in the store's turn, unless it has a watcher. */
function attach(mountPointId: string, stopsBefore: number): Promise<boolean> {
  return oneAtATime(mountPointId, async () => {
    if (watchers.has(mountPointId)) return true;
    return startWatcherFor(mountPointId, stopsBefore);
  });
}

/**
 * Begin watching a newly-created mount point, if it is one to watch. A watcher
 * that is already running is left as it is.
 */
export async function attachMountPoint(mountPointId: string): Promise<void> {
  await attach(mountPointId, lifecycle.stops);
}

/**
 * Stop watching a mount point (deletion or conversion). When this resolves,
 * nothing the watcher started is still writing to the index, and an event it was
 * still looking into starts nothing.
 *
 * @throws {WatcherStillWorkingError} when a handler has not finished within
 *   thirty seconds; the watcher is stopped all the same
 */
export async function detachMountPoint(mountPointId: string): Promise<void> {
  await oneAtATime(mountPointId, async () => {
    endWatch(mountPointId);
    try {
      await settleHandlers(mountPointId);
    } finally {
      cancelDeferredWork(embeddingKey(mountPointId));
    }
  });
}

/**
 * Bring a store's watcher in line with its row, after its folder, patterns or
 * enabled flag changed or a conversion ended: stop the one there is, and start
 * one if the store is to have it. A store whose row cannot be read keeps the
 * watcher it has.
 */
export async function refreshMountPoint(mountPointId: string): Promise<void> {
  await refresh(mountPointId, lifecycle.stops);
}

/** {@link startWatcherFor} in the store's turn, once the watcher it has is stopped. */
function refresh(mountPointId: string, stopsBefore: number): Promise<boolean> {
  return oneAtATime(mountPointId, async () => {
    await readStore(mountPointId);
    stopWatcherFor(mountPointId);
    // One that takes longer reads the store again before its next file.
    await settleHandlers(mountPointId).catch((err) => {
      logger.warn('Restarting a mount watcher while its last file is still being indexed', {
        mountPointId,
        error: getErrorMessage(err),
      });
    });
    return startWatcherFor(mountPointId, stopsBefore);
  });
}
