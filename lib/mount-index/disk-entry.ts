/**
 * Taking an entry out of the index because of what is on disk: its file is gone,
 * or was moved or renamed, or its store does not index it. The one way the code of a
 * folder-backed store does it (`disk-entry-deletes.test.ts` fails on another).
 *
 * @module mount-index/disk-entry
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { HeldUploadError } from '@/lib/database/repositories/held-upload-error';

const logger = createServiceLogger('MountIndex:DiskEntry');

/**
 * Drop a file's entry and its chunks. The caller read the entry some time ago, and
 * an upload to a taken path keeps the entry's id. So the repository looks once more
 * in the transaction of the delete, and an entry that is an upload's by then stays,
 * with the upload's only bytes. Answers false for that one: the caller goes on as
 * for any path that an upload has. A delete that failed throws: the entry is still there.
 */
export async function dropDiskEntry(entry: { id: string; relativePath: string }, reason: string): Promise<boolean> {
  try {
    await getRepositories().docMountFileLinks.deleteWithGC(entry.id, undefined, { forGoneFile: true });
  } catch (error) {
    if (!(error instanceof HeldUploadError)) throw error;
    logger.debug('Kept an entry that was to go for the disk\'s sake: it is an upload\'s now', {
      linkId: entry.id, relativePath: entry.relativePath, reason,
    });
    return false;
  }
  logger.debug('Dropped an index entry for the disk\'s sake', { linkId: entry.id, relativePath: entry.relativePath, reason });
  return true;
}
