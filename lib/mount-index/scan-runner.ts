/**
 * Mount Point Scan Runner
 *
 * Orchestrates scanning all enabled document mount points. Iterates
 * sequentially to avoid disk I/O contention and enqueues embedding jobs
 * for newly created chunks after each scan completes. A store whose
 * basePath is not there is refused by `scanMountPoint` itself.
 *
 * @module mount-index/scan-runner
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { readEach } from '@/lib/database/repositories/read-each';
import { scanMountPoint, emptyScanResult, ScanResult } from './scanner';
import { enqueueEmbeddingJobsForMountPoint } from './embedding-scheduler';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('MountIndex:ScanRunner');

export interface ScanAllOptions {
  /**
   * Which stores to scan. Boot scans the database-backed stores inside the
   * startup gate and folders on disk after it, since a folder's scan time is
   * bounded only by the folder (and by iCloud, if it lives there).
   */
  only?: 'database' | 'filesystem';
  /** Publish start/complete/sub-progress to the startup screen. */
  reportStartupProgress?: boolean;
}

/**
 * Scan enabled mount points sequentially.
 *
 * For each enabled mount point:
 *  1. Read it again and claim it (`docMountPoints.beginScan`); a store that
 *     was deleted, disabled, converted or claimed since the list was read is
 *     skipped
 *  2. Run the scanner (walk, hash, convert, chunk, persist) under the claim
 *  3. Enqueue embedding jobs for any new chunks
 *
 * A store whose row cannot be read is not scanned; its result says why. One
 * that was damaged when the list was read is named by the 'database' pass (or
 * by a scan of everything), never by the 'filesystem' one as well.
 *
 * @returns Array of ScanResult, one per mount point attempted
 */
export async function scanAllMountPoints(options: ScanAllOptions = {}): Promise<ScanResult[]> {
  const { only, reportStartupProgress = true } = options;
  const repos = getRepositories();
  const results: ScanResult[] = [];

  const { stores: enabled, unread: damaged } = await repos.docMountPoints.findEnabledWithUnread();
  // A damaged row does not say what backs its store, so of the two passes the
  // database one, which runs first, names it.
  if (damaged.length > 0 && only !== 'filesystem') {
    const { unread } = await readEach(damaged, (id) => repos.docMountPoints.findById(id));
    for (const { key, error } of unread) results.push(emptyScanResult(key, [publicErrorMessage(error)]));
    logger.debug('Stores were not scanned because their rows could not be read', {
      only: only ?? 'all',
      mountPointIds: unread.map(({ key }) => key),
    });
  }
  const mountPoints = only
    ? enabled.filter(mp => (mp.mountType === 'database') === (only === 'database'))
    : enabled;

  if (mountPoints.length === 0) {
    logger.debug('No enabled mount points to scan', { only: only ?? 'all' });
    return results;
  }

  const startupProgress = reportStartupProgress
    ? (await import('@/lib/startup/progress')).startupProgress
    : null;
  startupProgress?.setCurrent('subsystem:mount-index:start', {
    detail: `${mountPoints.length} mount ${mountPoints.length === 1 ? 'point' : 'points'}`,
  });

  logger.info('Starting mount point scan for all enabled mount points', {
    only: only ?? 'all',
    count: mountPoints.length,
    names: mountPoints.map(mp => mp.name),
  });

  // Scan each mount point sequentially to avoid disk I/O contention
  let mountIndex = 0;
  for (const mountPoint of mountPoints) {
    mountIndex++;
    startupProgress?.setSubProgress([
      { current: mountIndex, total: mountPoints.length, unit: 'mount points' },
    ]);
    // The list above is a snapshot taken before the first scan; a store may
    // have been converted, disabled, deleted or claimed since. Read it again
    // and claim it, as an operator's scan does, so a store converted mid-run
    // is never walked as the folder it used to be.
    const { rows, unread } = await readEach([mountPoint.id], (id) => repos.docMountPoints.findById(id));
    if (unread.length > 0) {
      results.push(emptyScanResult(mountPoint.id, [publicErrorMessage(unread[0].error)]));
      continue;
    }
    const current = rows.get(mountPoint.id);
    const skip = !current
      ? 'deleted'
      : !current.enabled
        ? 'disabled'
        : (current.mountType === 'database') !== (mountPoint.mountType === 'database')
          ? 'changed kind'
          : current.conversionStatus === 'converting' || current.conversionStatus === 'deconverting'
            ? 'being converted'
            : null;
    if (skip || !current) {
      logger.debug('Boot scan skipped a store that changed since the list was read', {
        mountPointId: mountPoint.id,
        name: mountPoint.name,
        reason: skip,
      });
      continue;
    }
    if (!(await repos.docMountPoints.beginScan(current.id))) {
      logger.debug('Boot scan skipped a store another operation holds', {
        mountPointId: current.id,
        name: current.name,
      });
      continue;
    }
    try {
      const result = await scanMountPoint(current, { claimed: true });
      results.push(result);

      // After scanning, enqueue embedding jobs for new chunks without embeddings
      if (result.chunksCreated > 0) {
        await enqueueEmbeddingJobs(mountPoint.id);
      }

    } catch (error) {
      const errorMsg = getErrorMessage(error);
      logger.error('Error scanning mount point', {
        mountPointId: mountPoint.id,
        name: mountPoint.name,
        error: errorMsg,
      });
      results.push(emptyScanResult(mountPoint.id, [publicErrorMessage(error)]));
      // The scanner settles the claim on every path it handles; a throw it
      // did not handle must not leave the store marked as scanning.
      await repos.docMountPoints.updateScanStatus(mountPoint.id, 'error', publicErrorMessage(error)).catch((statusError: unknown) => {
        logger.warn('A store whose scan failed could not be marked so', { mountPointId: mountPoint.id, error: getErrorMessage(statusError) });
      });
    }
  }

  const totalNew = results.reduce((s, r) => s + r.filesNew, 0);
  const totalModified = results.reduce((s, r) => s + r.filesModified, 0);
  const totalDeleted = results.reduce((s, r) => s + r.filesDeleted, 0);
  const totalInCloud = results.reduce((s, r) => s + r.filesInCloud, 0);
  const totalChunks = results.reduce((s, r) => s + r.chunksCreated, 0);
  const totalErrors = results.reduce((s, r) => s + r.errors.length, 0);

  logger.info('All mount point scans completed', {
    only: only ?? 'all',
    totalMountPoints: mountPoints.length,
    totalNew,
    totalModified,
    totalDeleted,
    totalInCloud,
    totalChunks,
    totalErrors,
  });

  startupProgress?.publish({
    rawLabel: 'subsystem:mount-index:complete',
    detail: `${mountPoints.length} stores, ${totalNew} new, ${totalModified} modified${totalErrors > 0 ? `, ${totalErrors} errors` : ''}`,
    level: totalErrors > 0 ? 'warn' : 'info',
  });
  startupProgress?.setSubProgress(null);

  return results;
}

/**
 * Enqueue embedding jobs for chunks that were created during a scan.
 *
 * @param mountPointId - The mount point whose new chunks need embeddings
 */
async function enqueueEmbeddingJobs(mountPointId: string): Promise<void> {
  try {
    const enqueued = await enqueueEmbeddingJobsForMountPoint(mountPointId);
    logger.info('Embedding jobs enqueued for mount chunks', {
      mountPointId,
      enqueued,
    });
  } catch (error) {
    logger.warn('Failed to enqueue embedding jobs for mount point', {
      mountPointId,
      error: getErrorMessage(error),
    });
  }
}
