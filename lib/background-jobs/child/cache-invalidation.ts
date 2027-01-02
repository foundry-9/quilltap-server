/**
 * What the job child does with the parent's `invalidate` message: drop its own
 * copy of what the parent just changed, so that the next job to need it reads
 * the rows again. `child-entry.ts` routes the message here.
 *
 * The modules are imported lazily. Nothing is registered in this process to
 * listen for a drop, so one that is asked for here stops here.
 *
 * @module background-jobs/child/cache-invalidation
 */

import { logger } from '@/lib/logger';
import type { ChildCacheTarget } from '../ipc-types';

const log = logger.child({ module: 'jobs:child:cache-invalidation' });

/** Drop this process's copy of one entry of the cache `target` names. */
export async function handleInvalidate(target: ChildCacheTarget, key: string): Promise<void> {
  if (target === 'vectorStore') {
    const { memoryIndex } = await import('@/lib/memory/index-store');
    memoryIndex.reload(key);
  } else if (target === 'mountPoint') {
    // The parent's `invalidateMountPoint` / `invalidateAll`, forwarded by its dispatcher.
    const mod = await import('@/lib/mount-index/mount-chunk-cache');
    if (key === mod.ALL_MOUNT_POINTS) {
      mod.invalidateAll();
    } else {
      mod.invalidateMountPoint(key);
    }
    log.debug('Dropped cached mount chunks on the parent\'s word', { mountPointId: key });
  } else if (target === 'frozenArchive') {
    const { invalidateFrozenArchive } = await import('@/lib/memory/recall/archive');
    invalidateFrozenArchive(key);
    log.debug('Dropped frozen memory archives on the parent\'s word', { characterId: key });
  }
}
