/**
 * Step 22f-ter of a restore beside what is here: every item file still names its
 * picture by the id from before the remap, and is written the new one.
 *
 * A change is made by what an item holds and not by its id alone: only an item
 * whose current picture is the old id its file was planned with is written. Two
 * files of one store may carry one item id (a copy of an item file does), and
 * then only one of them is the item.
 *
 * What is reported is read back from the store, and not what the writes answered:
 * a write that stops part-way leaves the files before it changed, and a file
 * hard-linked into two stores is changed in both by the first.
 *
 * The writing is `itemFamilies()`'s (`lib/startup/settle-legacy-file-references.ts`),
 * the one writer that re-addresses the pictures of every family.
 *
 * @module backup/restore/repoint-item-pictures
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { StoreShutError } from '@/lib/mount-index/file-op-error';
import type { VaultFolderMount } from '@/lib/mount-index/item-folder-ops';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import type { ItemFamilyPictures } from '@/lib/startup/settle-legacy-file-references';
import { forEachRow } from '@/lib/utils/for-each-row';
import type { RestoredItemPictureKind } from '../item-picture-kinds';
import type { ItemImagePointerFix } from './uuid-remap';

const moduleLogger = logger.child({ module: 'backup:repoint-item-pictures' });

/** One family's changes, for every store of the backup. */
export interface PlannedItemPictures {
  kind: RestoredItemPictureKind;
  fixes: ItemImagePointerFix[];
}

/**
 * Whether the store itself takes no write (it is being converted), which no smaller
 * batch changes. A `ReachesElsewhereError` is not that: one file of the batch is
 * hard-linked into another store, and the others can be written. By name, because
 * the development server can load the class twice.
 */
const isOwnStoreShut = (error: unknown): boolean => error instanceof Error && error.name === StoreShutError.NAME;

/** What stopped a store's changes: the whole store's reason, or each item's own. */
interface Stopped {
  store: unknown;
  items: Map<string, unknown>;
}

/**
 * Write one store's changes in one batch. A family refuses a batch whole for one
 * item it cannot take, and a fault can stop it after some of its files, so a batch
 * that fails is halved until each item that cannot be written stands alone. An
 * item written before the fault no longer holds its old id and is passed over.
 */
async function writeStore(
  family: ItemFamilyPictures,
  mount: VaultFolderMount,
  fixes: readonly ItemImagePointerFix[],
  stopped: Stopped,
): Promise<void> {
  if (stopped.store) return;
  const byOldId = new Map(fixes.map((fix) => [fix.previousImageFileId, fix.imageFileId]));
  try {
    await family.rewrite(
      mount,
      { retarget: (id) => byOldId.get(id) ?? null },
      new Set(fixes.map((fix) => fix.itemId)),
    );
  } catch (error) {
    if (isOwnStoreShut(error)) {
      stopped.store = error;
      return;
    }
    if (fixes.length === 1) {
      stopped.items.set(fixes[0].itemId, error);
      return;
    }
    moduleLogger.debug('A batch of item pictures failed; writing it in halves', {
      family: family.family,
      mountPointId: mount.mountPointId,
      items: fixes.length,
      error: getErrorMessage(error),
    });
    const half = Math.ceil(fixes.length / 2);
    await writeStore(family, mount, fixes.slice(0, half), stopped);
    await writeStore(family, mount, fixes.slice(half), stopped);
  }
}

/** What a store holds for its planned changes, once they have been written. */
interface StoreHolds {
  done: number;
  /** The items that still name their picture by the old id. */
  left: string[];
  /** Files beside the item that has their id: copies, which are no item. */
  copies: number;
  /** Files that are no item, and that no item stands for. */
  invalid: number;
}

/** Read one store back and compare it with what was planned. Strict: a store that cannot be read is not an empty one. */
async function readBack(
  kind: RestoredItemPictureKind,
  family: ItemFamilyPictures,
  mount: VaultFolderMount,
  fixes: readonly ItemImagePointerFix[],
): Promise<StoreHolds> {
  const pictureOf = new Map((await family.read(mount)).map((item) => [item.id, item.imageFileId]));
  const oldIds = new Map<string, Set<string>>();
  for (const { itemId, previousImageFileId } of fixes) {
    oldIds.set(itemId, (oldIds.get(itemId) ?? new Set()).add(previousImageFileId));
  }
  const holds: StoreHolds = { done: 0, left: [], copies: 0, invalid: 0 };
  const left = new Set<string>();
  const missing: ItemImagePointerFix[] = [];
  for (const fix of fixes) {
    const picture = pictureOf.get(fix.itemId);
    if (!pictureOf.has(fix.itemId)) missing.push(fix);
    else if (picture === fix.imageFileId) holds.done++;
    else if (picture && oldIds.get(fix.itemId)?.has(picture)) left.add(fix.itemId);
    else holds.copies++;
  }
  holds.left = [...left];
  // A garment with no id of its own is given one with its first write. When its file
  // is hard-linked, that was made from the other store's place: the file says what it holds.
  const { docMountDocuments } = getRepositories();
  await forEachRow(missing, async ({ mountPointId, relativePath, imageFileId }) => {
    const doc = await docMountDocuments.findByMountPointAndPath(mountPointId, relativePath);
    const now = doc ? kind.read({ mountPointId, relativePath, content: doc.content }) : null;
    if (now?.imageFileId === imageFileId) holds.done++;
    else holds.invalid++;
  });
  return holds;
}

/** What a person is told of one store, from what it holds. */
function warningsFor(kind: RestoredItemPictureKind, mountPointId: string, planned: number, holds: StoreHolds, stopped: Stopped): string[] {
  const warnings: string[] = [];
  const { left, invalid } = holds;
  const where = `${kind.noun} pictures in a restored store (${mountPointId})`;
  if (stopped.store && left.length > 0) {
    warnings.push(`Failed to repoint ${left.length} of ${planned} ${where}: ${publicErrorMessage(stopped.store)}`);
  } else if (left.length > 0) {
    const reasons = left.flatMap((id) => (stopped.items.has(id) ? [publicErrorMessage(stopped.items.get(id))] : []));
    const reason = reasons[0] ? ` ${new Set(reasons).size > 1 ? 'The reason for the first' : 'The reason'}: ${reasons[0]}` : '';
    warnings.push(`Failed to repoint ${left.length} of ${planned} ${where}, for ${left.join(', ')}.${reason}`);
  }
  if (invalid > 0) {
    warnings.push(
      `${invalid} of ${planned} ${kind.noun} files that name a picture in a restored store (${mountPointId}) were left as they were, ` +
        'because they are not valid items.',
    );
  }
  return warnings;
}

/**
 * Make the planned changes, a store at a time, and answer a warning for each
 * store and family that has an item left with its old picture id, or a file that
 * is no item. An archived character's vault is a tombstone: it is never written,
 * so its pictures keep their old id (readable history, no current pick).
 */
export async function repointItemPictures(
  planned: readonly PlannedItemPictures[],
  archivedVaults: ReadonlySet<string>,
): Promise<string[]> {
  const warnings: string[] = [];
  const { itemFamilies } = await import('@/lib/startup/settle-legacy-file-references');
  const families = await itemFamilies();

  for (const { kind, fixes: all } of planned) {
    const family = families.find((one) => one.family === kind.family);
    // `item-picture-kinds.test.ts` holds the two lists equal.
    if (!family) throw new Error(`No writer for the pictures of the ${kind.noun}`);

    const byMount = new Map<string, ItemImagePointerFix[]>();
    let inArchivedVaults = 0;
    for (const fix of all) {
      if (archivedVaults.has(fix.mountPointId) || archivedVaults.has(fix.sourceMountPointId)) {
        inArchivedVaults++;
        continue;
      }
      const list = byMount.get(fix.mountPointId) ?? [];
      list.push(fix);
      byMount.set(fix.mountPointId, list);
    }

    let done = 0;
    for (const [mountPointId, fixes] of byMount) {
      const stopped: Stopped = { store: null, items: new Map() };
      // A store is addressed by its id alone, whatever tier it is.
      const mount: VaultFolderMount = { mountPointId, scope: 'project', characterId: null };
      await writeStore(family, mount, fixes, stopped);
      for (const [itemId, error] of stopped.items) {
        moduleLogger.warn('An item picture of a restored store could not be repointed', {
          family: kind.family, mountPointId, itemId, error: getErrorMessage(error),
        });
      }
      try {
        const holds = await withStrictRepositoryFailures(() => readBack(kind, family, mount, fixes));
        done += holds.done;
        moduleLogger.debug('Repointed the item pictures of a restored store', {
          family: kind.family, mountPointId, planned: fixes.length, ...holds, left: holds.left.length,
          storeShut: stopped.store ? getErrorMessage(stopped.store) : null,
        });
        warnings.push(...warningsFor(kind, mountPointId, fixes.length, holds, stopped));
      } catch (error) {
        warnings.push(`Could not check the ${fixes.length} ${kind.noun} pictures in a restored store (${mountPointId}): ${publicErrorMessage(error)}`);
        moduleLogger.warn('Could not read back the item pictures of a restored store', { family: kind.family, mountPointId, error: getErrorMessage(error) });
      }
    }
    if (all.length > 0) {
      moduleLogger.info(`Repointed ${kind.noun} pictures after new-account restore`, { planned: all.length, done, inArchivedVaults });
    }
  }
  return warnings;
}
