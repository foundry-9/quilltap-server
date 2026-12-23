/**
 * Item pictures in the stores an import wrote: each item's `imageFileId`
 * pointed at the link its picture landed at (refactor 4.17 file identity
 * spec §5.9, Phase 10).
 *
 * An Inventory, Atlas, Disguise or Wardrobe item filed in a store names its
 * picture by `imageFileId` in the item's own document, as the bundle wrote
 * it: a link id from 4.17 on, a `files.id` before. The import may have
 * written that picture under another id (the bundle's link id was taken here;
 * an older bundle's `files` row became a link), and `idMaps.storedFiles`
 * records where each went. This step rewrites the items of the stores the
 * import wrote through that map, by the families' own write doors
 * (`rewriteStoreHeldReferences`, scoped to those stores). A store the import
 * skipped is the instance's own and is left alone. A picture the map does not
 * cover keeps its id.
 *
 * @module import/quilltap-import/import-item-pictures
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';
import type { ReferenceRetargeter } from '@/lib/files/retarget-references';
import type { IdMappingState } from './types';

const moduleLogger = logger.child({ module: 'import:item-pictures' });

/** The retargeter over an import's `storedFiles`: a bundle id becomes the link it landed at. */
export function storedFilesRetargeter(storedFiles: ReadonlyMap<string, string>): ReferenceRetargeter {
  const retarget = (id: string): string | null => {
    const target = storedFiles.get(id);
    return target && target !== id ? target : null;
  };
  return { retarget, retargetAttachment: retarget };
}

/**
 * Point the items in the stores this import wrote at their pictures' links.
 * Returns how many items changed. Never throws; a failure is a warning.
 */
export async function repointImportedItemPictures(
  idMaps: IdMappingState,
  warnings: string[],
): Promise<number> {
  const stores = Array.from(new Set(idMaps.mountPoints.values())).filter((id) => idMaps.writtenRows.has(id));
  const moved = Array.from(idMaps.storedFiles).filter(([from, to]) => from !== to).length;
  if (stores.length === 0 || moved === 0) {
    moduleLogger.debug('No imported item pictures to re-point', { stores: stores.length, moved });
    return 0;
  }
  try {
    const { rewriteStoreHeldReferences } = await import('@/lib/startup/settle-legacy-file-references');
    const result = await rewriteStoreHeldReferences(storedFilesRetargeter(idMaps.storedFiles), undefined, { stores });
    if (result.errors > 0) {
      warnings.push(`${result.errors} store(s) of imported item pictures could not be pointed at their files; choose those pictures again if they do not show.`);
    }
    moduleLogger.debug('Re-pointed imported item pictures', { stores: stores.length, moved, ...result });
    return result.itemsUpdated;
  } catch (error) {
    warnings.push(`Failed to point imported item pictures at their files: ${publicErrorMessage(error)}`);
    moduleLogger.warn('Failed to re-point imported item pictures', { error: getErrorMessage(error) });
    return 0;
  }
}
