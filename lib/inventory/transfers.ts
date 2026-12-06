/**
 * Inventory transfers — moving or copying one object between tiers.
 *
 * The one path both the operator's transfer route
 * (`POST /api/v1/inventory?action=move-to-tier|copy-to-tier`) and a character's `inventory_give` take.
 * A move keeps the id (so every chat's equipped set and every kit naming it
 * still do), a copy mints one and is refused when the object's resolved
 * `canCopy` is false (`NOT_COPYABLE`). The folder path is kept and created at
 * the destination as needed. Moving an instance keeps its `parentId`; moving
 * an archetype leaves its dependents alone (they name an id, not a path).
 * Pictures travel with it, through the wardrobe's carry steps over
 * `Inventory/images/`.
 *
 * Kits stay whole: a kit sent anywhere must reach its members from there
 * (`INVALID_SHAPE`, as on create), and a move that would leave kits naming
 * an object they can no longer reach is refused (`KIT_STRANDED`).
 *
 * A binding of the item transfer kernel (`createItemTransfer`,
 * `lib/mount-index/item-transfer.ts`): the Inventory has no name rule (its
 * titles are linted on every write instead), so its destination check inside
 * the write chain is the id alone; `canCopy` and the kit rules ride as the
 * kernel's `preflight`.
 *
 * Server-only.
 *
 * @module lib/inventory/transfers
 */

import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { InventoryRecord, ResolvedInventoryItem } from '@/lib/schemas/inventory.types';
import { createItemTransfer, type ItemTransferAction, type ItemTransferParams } from '@/lib/mount-index/item-transfer';
import { normalizeInventoryFolderPathOrRoot } from '@/lib/inventory/folders';
import { assertCopyable, assertKitMembers } from '@/lib/inventory/item-mutations';
import {
  findKitsStrandedByMove,
  findRecordsAnywhere,
  isReachableFromKitTier,
  mountOwnerResolver,
  mountScopeOf,
} from '@/lib/inventory/dependents';
import { InventoryKitStrandedError, InventoryShapeError } from '@/lib/inventory/errors';
import {
  carryInventoryItemImages,
  cleanupInventoryItemImages,
  commitMovedInventoryImages,
  discardMovedInventoryImages,
} from '@/lib/inventory/item-images';
import type { InventoryLocation } from '@/lib/inventory/location';
import { loadPoolForLocation } from '@/lib/inventory/pool';

export type InventoryTransferAction = ItemTransferAction;

export type TransferInventoryItemParams = ItemTransferParams<InventoryRecord, InventoryLocation>;

/** The source and destination name the same folder (a 400 at the route). */
export class InventoryTransferSameLocationError extends InventoryShapeError {
  constructor() {
    super('Source and destination are the same');
    this.name = 'InventoryTransferSameLocationError';
  }
}

/** The Inventory's own rules: `canCopy` on a copy, kits kept whole. Throws a refusal. */
async function checkInventoryTransfer(repos: RepositoryContainer, params: TransferInventoryItemParams): Promise<void> {
  const { action, source, destination, record } = params;
  if (action === 'copy') {
    const pool = await loadPoolForLocation(repos, source);
    assertCopyable([pool.resolve(record)], { op: 'transfer-copy', itemId: record.id });
  }

  const meta = { op: `transfer-${action}`, itemId: record.id };
  if (record.kind === 'kit' && (record.itemIds ?? []).length > 0) {
    // Members the destination's own pool cannot see may still be in reach
    // from its tier in context (a project object, for a character's kit).
    const destinationPool = await loadPoolForLocation(repos, destination);
    const unseen = (record.itemIds ?? []).filter((id) => !destinationPool.get(id));
    const contextual = new Set<string>();
    if (unseen.length > 0) {
      const ownerOf = mountOwnerResolver();
      const homes = await findRecordsAnywhere(unseen);
      for (const [id, { mountPointId }] of homes) {
        const home = await mountScopeOf(mountPointId, ownerOf);
        if (home && (await isReachableFromKitTier(destination.mountPointId, { mountPointId, scope: home }, ownerOf))) contextual.add(id);
      }
    }
    assertKitMembers(destinationPool, record.itemIds ?? [], meta, contextual);
  }
  if (action === 'move' && record.kind !== 'kit') {
    const stranded = (await findKitsStrandedByMove(record.id, { mountPointId: destination.mountPointId, scope: destination.scope }))
      .filter((kit) => kit.id !== record.id);
    if (stranded.length > 0) {
      logger.info('[InventoryTransfers] Move refused: it would strand kits', { ...meta, kits: stranded.map((k) => k.id), context: 'inventory' });
      throw new InventoryKitStrandedError(record.id, stranded.map(({ id, name, ownerName }) => ({ id, name, ownerName })));
    }
  }
  logger.debug('[InventoryTransfers] Inventory rules passed', { ...meta, context: 'inventory' });
}

const transfer = createItemTransfer<InventoryRecord, InventoryLocation, ResolvedInventoryItem>({
  tag: '[InventoryTransfers]',
  context: 'inventory',
  noun: { label: 'Inventory object', short: 'object', idKey: 'itemId' },
  readAll: (location) => location.readItems(true),
  normalizeFolder: normalizeInventoryFolderPathOrRoot,
  errors: {
    sameLocation: () => new InventoryTransferSameLocationError(),
    idTaken: (id) => new InventoryShapeError('An object with that id already exists at the destination', { itemId: id }),
  },
  preflight: checkInventoryTransfer,
  keepAbsentImageFileId: true,
  images: {
    carry: (repos, args) => carryInventoryItemImages(repos, args),
    commitMoved: (repos, itemId, pending) => commitMovedInventoryImages(repos, itemId, pending),
    discardMoved: (itemId, pending) => discardMovedInventoryImages(itemId, pending),
    cleanup: (repos, itemId, logTag, meta) => cleanupInventoryItemImages(repos, itemId, logTag, meta),
  },
  landed: async (repos, destination, stored) => {
    const pool = await loadPoolForLocation(repos, destination);
    return pool.resolve({ ...stored, origin: destination.origin, mountPointId: destination.mountPointId });
  },
});

/** Move or copy one object. Returns what landed, resolved at the destination. Throws a refusal. */
export async function transferInventoryItem(
  repos: RepositoryContainer,
  params: TransferInventoryItemParams,
): Promise<{ stored: InventoryRecord; item: ResolvedInventoryItem }> {
  const { stored, landed } = await transfer(repos, params);
  return { stored, item: landed };
}
