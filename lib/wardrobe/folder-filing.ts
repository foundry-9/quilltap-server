/**
 * Folder filing with components — moving or copying items to a folder within
 * one wardrobe, with an outfit's components brought along (or not).
 *
 * The folder twin of the cross-wardrobe transfer (`/api/v1/wardrobe?action=move-to-tier|copy-to-tier`):
 * the same all-or-nothing `components` choice, gathered by the same walk
 * (`collectContainerComponents` — only components filed in this wardrobe
 * travel; pieces borrowed from a shared tier stay put).
 *
 *   - **move**, components `none` — the items alone (`moveItemsToFolder`).
 *   - **move**, components `move` — the items and their components, one
 *     batch, ids kept.
 *   - **move**, components `copy` — fresh copies of the components land in the
 *     folder; the moved outfits are rewired to them, the originals stay put.
 *   - **copy**, components `none` — copies of the items, still naming the
 *     original components.
 *   - **copy**, components `copy` — copies of the items and their components,
 *     the copied outfits rewired to the copied pieces.
 *
 * A copy lives beside its original in the same wardrobe, so it takes the next
 * free `(copy)` title (`nextCopyTitle`, as Duplicate does) — a title the
 * wardrobe already holds would make the vault fall back from slug references
 * to UUIDs. It mints a fresh id (a new garment, empty wear ledger) and its
 * pictures are copied under that id. Whenever both an outfit and one of its
 * pieces are copied, the copy names the copy.
 *
 * Server-only.
 *
 * @module lib/wardrobe/folder-filing
 */

import { randomUUID } from 'crypto';
import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { isComposite, type WardrobeItem } from '@/lib/schemas/wardrobe.types';
import { collectContainerComponents } from '@/lib/wardrobe/expand-composites';
import { WardrobeItemNotInLocationError } from '@/lib/wardrobe/folders';
import { carryItemImages, cleanupItemImages } from '@/lib/wardrobe/item-images';
import { createItem, moveItemsToFolder } from '@/lib/wardrobe/item-mutations';
import type { WardrobeLocation } from '@/lib/wardrobe/location';
import { CHARACTER_WARDROBE_FOLDER } from '@/lib/mount-index/character-vault';
import { StoppedPartWayError } from '@/lib/mount-index/file-op-error';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { nextCopyTitle } from '@/lib/mount-index/item-rules';

/** What travels with an outfit filed into a folder: its components, or nothing. */
export type FolderComponentMode = 'move' | 'copy' | 'none';

export interface FileItemsToFolderRequest {
  action: 'move' | 'copy';
  itemIds: readonly string[];
  folder: string;
  components?: FolderComponentMode;
}

export interface FileItemsToFolderResult {
  /** The requested items as they now stand — moved originals, or their copies. */
  items: WardrobeItem[];
  /** How many components travelled along (moved or copied). */
  componentsCarried: number;
}

/** Thrown for a combination that cannot be honoured (a 400). */
export class FolderFilingRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FolderFilingRequestError';
  }
}

/**
 * Move or copy items into one folder of a wardrobe, bringing composites'
 * same-wardrobe components along as asked. Every id must be filed in this
 * wardrobe; a borrowed one refuses the batch before anything is written.
 */
export async function fileItemsToFolder(
  repos: RepositoryContainer,
  userId: string,
  location: WardrobeLocation,
  request: FileItemsToFolderRequest,
): Promise<FileItemsToFolderResult> {
  const { action, folder } = request;
  const componentMode: FolderComponentMode = request.components ?? 'none';
  if (action === 'copy' && componentMode === 'move') {
    throw new FolderFilingRequestError(
      'Copying an outfit cannot move its components — the original outfit still needs them',
    );
  }

  // The plain move needs no plan.
  if (action === 'move' && componentMode === 'none') {
    const items = await moveItemsToFolder(location, request.itemIds, folder);
    return { items, componentsCarried: 0 };
  }

  const target = await location.resolveFolder(folder);
  const uniqueIds = Array.from(new Set(request.itemIds));
  const wardrobeItems = await location.readItems(true);
  const byId = new Map(wardrobeItems.map((item) => [item.id, item]));
  const missing = uniqueIds.filter((id) => !byId.has(id));
  if (missing.length > 0) throw new WardrobeItemNotInLocationError(missing);
  const requested = uniqueIds.map((id) => byId.get(id) as WardrobeItem);

  // Components already in the request are handled as requested items.
  const requestedIds = new Set(uniqueIds);
  const components =
    componentMode === 'none'
      ? []
      : collectContainerComponents(requested.filter(isComposite), wardrobeItems).filter(
          (item) => !requestedIds.has(item.id),
        );

  if (action === 'move' && componentMode === 'move') {
    const moved = await moveItemsToFolder(location, [...uniqueIds, ...components.map((c) => c.id)], target);
    logFiled(location, action, componentMode, target, uniqueIds.length, components.length);
    return { items: moved.slice(0, uniqueIds.length), componentsCarried: components.length };
  }

  // Everything that remains mints copies: every component (components `copy`)
  // and, for a copy, every requested item too.
  const toCopy = action === 'copy' ? [...components, ...requested] : components;
  const idMap = new Map(toCopy.map((item) => [item.id, randomUUID()]));
  const remap = (ids: readonly string[]): string[] => ids.map((id) => idMap.get(id) ?? id);
  const takenTitles = wardrobeItems.map((item) => item.title);
  // An outfit is rewired to the copies last: one whose file could not be saved refuses
  // before the first. In another folder it gets a new file, which has no other name.
  const rewired = action === 'move' ? requested.filter((item) => foldStorePath(item.folder ?? '') === foldStorePath(target)) : [];
  const mountPointId = await location.writableMountPointId(rewired.map(({ id }) => id));
  const now = new Date().toISOString();

  // Every item's pictures are carried before the first copy lands. When a step
  // fails, what this request made is taken back, so a second try makes no second set.
  const carriedFor: string[] = [];
  const copies = new Map<string, WardrobeItem>();
  /** The files as they were before the outfits were rewired; null until then. */
  let filesBefore: string | null = null;
  let items: WardrobeItem[];
  try {
    const imageIdMaps = new Map<string, Map<string, string>>();
    for (const original of toCopy) {
      const id = idMap.get(original.id) as string;
      carriedFor.push(id);
      const { fileIdMap } = await carryItemImages(repos, {
        mode: 'copy',
        sourceItemId: original.id,
        destinationItemId: id,
        destinationMountPointId: mountPointId,
        userId,
      });
      imageIdMaps.set(original.id, fileIdMap);
    }

    // Components first, so an outfit's references resolve the moment it lands.
    for (const original of toCopy) {
      const title = nextCopyTitle(original.title, takenTitles);
      takenTitles.push(title);
      const stored = await createItem(
        location,
        {
          ...original,
          title,
          folder: target,
          componentItemIds: remap(original.componentItemIds),
        },
        {
          preserve: {
            id: idMap.get(original.id) as string,
            createdAt: now,
            updatedAt: now,
            archivedAt: original.archivedAt ?? null,
            imageFileId: original.imageFileId ? imageIdMaps.get(original.id)?.get(original.imageFileId) ?? null : null,
            migratedFromClothingRecordId: original.migratedFromClothingRecordId ?? null,
          },
        },
      );
      copies.set(original.id, stored);
    }

    if (action === 'copy') {
      items = requested.map((item) => copies.get(item.id) as WardrobeItem);
    } else {
      // Move with copied components: the outfits move and are rewired to the copies.
      filesBefore = await wardrobeFiles(repos, location);
      items = await location.updateMany(
        requested.map((item) => ({
          id: item.id,
          patch: {
            folder: target,
            ...(isComposite(item) ? { componentItemIds: remap(item.componentItemIds) } : {}),
          },
        })),
        { requireAll: true },
      );
    }
  } catch (error) {
    // An outfit that was saved names the copies, so then they stay.
    if (filesBefore !== null && !(await isUnchanged(repos, location, filesBefore))) {
      logger.error('[FolderFiling] A filing stopped after an outfit may have been rewired; the copies stay', {
        scope: location.scope, mountPointId: location.mountPointId, copies: copies.size, error: getErrorMessage(error), context: 'wardrobe',
      });
      throw stopped(error, 'part of what was to use them may have been changed already');
    }
    const gone = await takeBack(repos, location, Array.from(copies.values(), ({ id }) => id), carriedFor, error);
    throw gone ? error : stopped(error, 'nothing else was changed');
  }

  logFiled(location, action, componentMode, target, uniqueIds.length, components.length);
  return { items, componentsCarried: components.length };
}

/** Every file of the wardrobe and what it holds, to tell whether a write changed any. */
async function wardrobeFiles(repos: RepositoryContainer, location: WardrobeLocation): Promise<string> {
  const files = await repos.docMountDocuments.findManyByMountPointsInFolder([location.mountPointId], CHARACTER_WARDROBE_FOLDER, '.md', { recursive: true });
  return JSON.stringify(files.map(({ relativePath, contentSha256 }) => [relativePath, contentSha256]).sort());
}

/** Whether the wardrobe's files are as they were; false when they cannot be read, so that nothing is removed on a guess. */
async function isUnchanged(repos: RepositoryContainer, location: WardrobeLocation, before: string): Promise<boolean> {
  try {
    return (await wardrobeFiles(repos, location)) === before;
  } catch (error) {
    logger.warn('[FolderFiling] Could not see how far a filing got', { mountPointId: location.mountPointId, error: getErrorMessage(error), context: 'wardrobe' });
    return false;
  }
}

/** The refusal of a filing whose copies are still there. */
function stopped(cause: unknown, theRest: string): StoppedPartWayError {
  const made = `Copies had been made by then and are still in the wardrobe; ${theRest}.`;
  return new StoppedPartWayError(cause, made, `This stopped part-way. ${made} Do not try again in this turn; its owner can put it right.`);
}

/** Remove the copies a request that stopped part-way had landed, and the pictures it had carried. False when the copies are still there. Never throws. */
async function takeBack(
  repos: RepositoryContainer,
  location: WardrobeLocation,
  landedIds: string[],
  carriedFor: readonly string[],
  cause: unknown,
): Promise<boolean> {
  let gone = true;
  const meta = { scope: location.scope, mountPointId: location.mountPointId, context: 'wardrobe' };
  logger.warn('[FolderFiling] A copy stopped part-way; taking back what it made', {
    ...meta,
    landedIds,
    carriedFor: carriedFor.length,
    error: getErrorMessage(cause),
  });
  if (landedIds.length > 0) {
    try {
      await location.delete(landedIds);
    } catch (error) {
      // The copies stay, so their pictures do too.
      gone = false;
      logger.error('[FolderFiling] Could not take back the copies that had landed', { ...meta, landedIds, error: getErrorMessage(error) });
      const landed = new Set(landedIds);
      carriedFor = carriedFor.filter((id) => !landed.has(id));
    }
  }
  for (const id of carriedFor) await cleanupItemImages(repos, id, '[FolderFiling]', meta);
  return gone;
}

function logFiled(
  location: WardrobeLocation,
  action: 'move' | 'copy',
  componentMode: FolderComponentMode,
  folder: string,
  requested: number,
  componentsCarried: number,
): void {
  logger.debug('[FolderFiling] Filed wardrobe items into folder', {
    scope: location.scope,
    mountPointId: location.mountPointId,
    action,
    componentMode,
    folder,
    requested,
    componentsCarried,
    context: 'wardrobe',
  });
}
