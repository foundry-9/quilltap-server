/**
 * Disguise transfers — moving or copying one disguise between shelves.
 *
 * A binding of the item transfer kernel (`createItemTransfer`,
 * `lib/mount-index/item-transfer.ts`). A move keeps the id, a copy mints one.
 * The folder path is kept and created at the destination as needed;
 * portraits travel with the disguise, through the shared carry steps over
 * `Disguises/images/`. The destination's name rule applies inside its write
 * chain: a live disguise there with the same name refuses the transfer
 * (`NAME_TAKEN`).
 *
 * Server-only.
 *
 * @module lib/disguises/transfers
 */

import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DisguiseRecord, DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import { createItemTransfer, type ItemTransferParams } from '@/lib/mount-index/item-transfer';
import { normalizeDisguiseFolderPathOrRoot } from '@/lib/disguises/folders';
import { DisguiseNameTakenError, DisguiseShapeError } from '@/lib/disguises/errors';
import {
  carryDisguiseImages,
  cleanupDisguiseImages,
  commitMovedDisguiseImages,
  discardMovedDisguiseImages,
} from '@/lib/disguises/item-images';
import type { DisguiseLocation } from '@/lib/disguises/location';
import { withOrigin } from '@/lib/disguises/pool';

export type TransferDisguiseParams = ItemTransferParams<DisguiseRecord, DisguiseLocation>;

/** The source and destination name the same shelf (a 400 at the route). */
export class DisguiseTransferSameLocationError extends DisguiseShapeError {
  constructor() {
    super('Source and destination are the same');
    this.name = 'DisguiseTransferSameLocationError';
  }
}

const transfer = createItemTransfer<DisguiseRecord, DisguiseLocation, DisguiseWithOrigin>({
  tag: '[DisguiseTransfers]',
  context: 'disguises',
  noun: { label: 'Disguise', short: 'disguise', idKey: 'disguiseId' },
  readAll: (location) => location.readDisguises(true),
  normalizeFolder: normalizeDisguiseFolderPathOrRoot,
  errors: {
    sameLocation: () => new DisguiseTransferSameLocationError(),
    idTaken: (id) => new DisguiseShapeError('A disguise with that id already exists at the destination', { disguiseId: id }),
    nameTaken: (name, existingId) => new DisguiseNameTakenError(name, existingId),
  },
  nameOf: (record) => record.name,
  plannedOverrides: { fileStem: undefined },
  images: {
    carry: (repos, args) => carryDisguiseImages(repos, args),
    commitMoved: (repos, itemId, pending) => commitMovedDisguiseImages(repos, itemId, pending),
    discardMoved: (itemId, pending) => discardMovedDisguiseImages(itemId, pending),
    cleanup: (repos, itemId, logTag, meta) => cleanupDisguiseImages(repos, itemId, logTag, meta),
  },
  landed: (_repos, destination, stored) => withOrigin(destination, stored),
});

/** Move or copy one disguise. Returns what landed, tagged with its new shelf. Throws a refusal. */
export async function transferDisguise(
  repos: RepositoryContainer,
  params: TransferDisguiseParams,
): Promise<{ stored: DisguiseRecord; disguise: DisguiseWithOrigin }> {
  const { stored, landed } = await transfer(repos, params);
  return { stored, disguise: landed };
}
