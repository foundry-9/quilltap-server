/**
 * The entries that a Convert has moved into the database while the store is still
 * its folder.
 *
 * A folder-backed store keeps an entry whose bytes are in the database as an
 * upload, and lets no file on disk take it over (S9.P2). A conversion that failed,
 * or that a stop of the server cut off, leaves such entries too, but their files
 * are in the folder and are what the person goes on editing. So the conversion
 * marks each entry in the write that moves it, and this gives the marked ones back.
 *
 * @module mount-index/converted-entries
 */

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { checkBasePathAvailability } from './base-path-availability';
import { storeMayBeRead } from './capabilities';
import { isGoneFromDisk } from './indexed-place';
import { textFileTypeFor } from './text-file-types';

const logger = createServiceLogger('MountIndex:ConvertedEntries');

/**
 * Settle what a conversion marked, by what the store is now. In a database store
 * the conversion went through, and the marks go. In a folder-backed one each entry
 * goes back to its file, without reading it: an edit made meanwhile is found by the
 * next pass over the file. An entry whose file has gone from the folder keeps its
 * copy in the database, as an upload does. While the folder is away, or the store is
 * out of sight, nothing can be said, and the marks stay for the next scan or conversion.
 *
 * For a store that nothing is converting, or whose conversion calls it itself. A
 * store with no mark costs one query.
 *
 * @throws when the index or the store cannot be read or written; a mark not yet settled stays
 */
export async function settleConvertedEntries(mountPointId: string): Promise<void> {
  const { docMountFileLinks, docMountPoints } = getRepositories();
  const moved = await docMountFileLinks.findMovedByConversion(mountPointId);
  if (moved.length === 0) return;
  const store = await withStrictRepositoryFailures(() => docMountPoints.findById(mountPointId));
  if (!store) return;
  if (store.mountType === 'database') {
    const kept = await docMountFileLinks.keepMovedByConversion(mountPointId);
    logger.debug('Cleared the marks of a conversion that went through', { mountPointId, kept });
    return;
  }

  // The scan that unfreezing starts comes here again.
  if (!storeMayBeRead(store)) {
    logger.info('The entries of an unfinished conversion wait for a store that is out of sight', { mountPointId, entries: moved.length });
    return;
  }

  const folderIsThere = async () => (await checkBasePathAvailability(store.basePath)).available;
  if (!(await folderIsThere())) {
    logger.warn('The entries of an unfinished conversion wait for the store\'s folder', { mountPointId, entries: moved.length });
    return;
  }
  let returned = 0;
  let kept = 0;
  for (const { id, relativePath } of moved) {
    if (await isGoneFromDisk(store, relativePath)) {
      // Every file is "gone" when the folder itself went meanwhile.
      if (!(await folderIsThere())) break;
      kept += await docMountFileLinks.keepMovedByConversion(mountPointId, id);
      logger.warn('The file of a converted entry has gone from the folder; the store keeps the copy in the database', { mountPointId, relativePath });
      continue;
    }
    // It is there, or cannot be looked at and was there when the conversion read it: the disk
    // has it. A text file that is not UTF-8 went into the database as a blob, and is a text file on disk.
    if (await docMountFileLinks.returnToDisk(id, textFileTypeFor(relativePath))) returned++;
  }
  logger.info('Gave the entries of an unfinished conversion back to their files', {
    mountPointId, entries: moved.length, returned, kept,
  });
}
