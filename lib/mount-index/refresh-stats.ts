/**
 * Recount a store after a write, without waiting: the counts on its card are
 * no part of the write's answer.
 *
 * @module mount-index/refresh-stats
 */

import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';

/** @param after what was written, for the log */
export function refreshStatsInBackground(
  repos: Pick<RepositoryContainer, 'docMountPoints'>,
  mountPointId: string,
  after: string,
): void {
  repos.docMountPoints.refreshStats(mountPointId).catch((error: unknown) => {
    logger.warn('Could not recount a store; its card shows the counts from before', {
      mountPointId, after, error: getErrorMessage(error),
    });
  });
}
