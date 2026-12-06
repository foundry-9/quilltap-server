/**
 * One indexer at a time per file.
 *
 * Several things index a file in a store, and they meet on the same file all
 * the time: the document core re-chunks after a tool writes, the watcher sees
 * the same write land on disk, a scan walks past it, an operator reindex
 * names it. Each is a chain of awaits — hash, convert, look up the link,
 * replace its chunks — and two of them interleaved could read the same old
 * link and both write chunks for it (#400). Every indexer of a
 * (store, path) pair runs its whole pass behind the one before it.
 *
 * In-process only. The parent is the only database writer, and the forked
 * job child buffers its writes for the parent to apply in one transaction.
 *
 * Paths are keyed the way the index compares them (`foldStorePath`, with
 * either separator), so a file re-cased on disk and the entry still spelled
 * the old way wait for each other. Never re-enter the lock for the same path
 * from inside `fn`: the second call would wait for the first forever.
 *
 * @module mount-index/index-path-lock
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { createKeyedWriteChain } from '@/lib/database/repositories/keyed-write-chain';
import { processSingleton } from '@/lib/utils/process-singleton';
import { foldStorePath } from './store-path-fold';

const logger = createServiceLogger('MountIndex:IndexPathLock');

const runSerialized = createKeyedWriteChain('mount-index.indexPath');

/** How many indexers hold or wait for each key, for the wait log alone. */
const inFlight = processSingleton('mount-index.indexPath.inFlight', () => new Map<string, number>());

function lockKey(mountPointId: string, relativePath: string): string {
  return `${mountPointId}\u0000${foldStorePath(relativePath.replace(/\\/g, '/'))}`;
}

/**
 * Run `fn` once every earlier indexer of the same file in the same store has
 * finished, whether it succeeded or threw. Calls for other files run at once.
 */
export async function withIndexPathLock<T>(
  mountPointId: string,
  relativePath: string,
  fn: () => Promise<T>,
): Promise<T> {
  const key = lockKey(mountPointId, relativePath);
  const ahead = inFlight.get(key) ?? 0;
  inFlight.set(key, ahead + 1);
  if (ahead > 0) {
    logger.debug('Waiting for another indexer of the same file', { mountPointId, relativePath, ahead });
  }
  try {
    return await runSerialized(key, fn);
  } finally {
    const left = (inFlight.get(key) ?? 1) - 1;
    if (left > 0) inFlight.set(key, left);
    else inFlight.delete(key);
  }
}
