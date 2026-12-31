/**
 * The document stores' search chunks, made again after a restore whose archive
 * left them out (a compact backup).
 *
 * The same passes as at start-up, in the same order: the stores kept in the
 * database, then uploads and pictures that hold text and no chunks, then the
 * folders on disk, whose scan is bounded only by the folder. The vectors of all
 * of it are asked for at the end.
 *
 * What it does not reach still says that it has no chunks. When the server stops
 * or a drive is unplugged, the next start, or the next scan of that store, makes
 * them. A store that is switched off is passed over whole: once it is on again, a
 * scan or the next start makes the chunks of its documents, and switching it on
 * those of its uploads and pictures (`updateStore`).
 *
 * @module backup/restore/scan-stores
 */

import { logger } from '@/lib/logger';
import { scanAllMountPoints } from '@/lib/mount-index/scan-runner';
import { runDetached } from '@/lib/process/stoppable-runs';
import { backfillUploadBlobText } from '@/lib/mount-index/backfill-upload-blob-text';
import { requeueUnembeddedChunks } from '@/lib/startup/requeue-unembedded-chunks';

const moduleLogger = logger.child({ module: 'backup:restore-scan-stores' });

/** Start the passes behind the restore's answer. Server process only, as the restore is. */
export function scanStoresAfterRestore(filesWithoutChunks: number): void {
  moduleLogger.info('Making the search chunks of the restored files again', { filesWithoutChunks });
  runDetached('store-scan-after-restore', async () => {
    const inDatabase = await scanAllMountPoints({ only: 'database', reportStartupProgress: false });
    const uploads = await backfillUploadBlobText();
    const onDisk = await scanAllMountPoints({ only: 'filesystem', reportStartupProgress: false });
    const vectors = await requeueUnembeddedChunks({ act: true });
    moduleLogger.debug('Restored stores scanned', {
      databaseStores: inDatabase.length,
      folderStores: onDisk.length,
      uploadsChunked: uploads.chunked,
      vectorsQueued: vectors.queued,
      errors: [...inDatabase, ...onDisk].reduce((sum, result) => sum + result.errors.length, 0),
    });
  });
}
