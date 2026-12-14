/**
 * Atlas transfers — moving or copying one entry between tiers.
 *
 * A binding of the item transfer kernel (`createItemTransfer`,
 * `lib/mount-index/item-transfer.ts`). A move keeps the id, a copy mints one.
 * The folder path is kept and created at the destination as needed; pictures
 * travel with the entry, through the shared carry steps over
 * `Atlas/images/`. The destination's name rule applies inside its write
 * chain: a live entry there with the same canonical name refuses the
 * transfer (`NAME_TAKEN`).
 *
 * Server-only.
 *
 * @module lib/atlas/transfers
 */

import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { AtlasEntryWithOrigin, AtlasRecord } from '@/lib/schemas/atlas.types';
import { createItemTransfer, type ItemTransferParams } from '@/lib/mount-index/item-transfer';
import { normalizeAtlasFolderPathOrRoot } from '@/lib/atlas/folders';
import { AtlasNameTakenError, AtlasShapeError } from '@/lib/atlas/errors';
import {
  carryAtlasEntryImages,
  cleanupAtlasEntryImages,
  commitMovedAtlasEntryImages,
  discardMovedAtlasEntryImages,
} from '@/lib/atlas/item-images';
import type { AtlasLocation } from '@/lib/atlas/location';
import { withOrigin } from '@/lib/atlas/pool';
import { withCleanAtlasGlyph } from '@/lib/atlas/item-mutations';

export type TransferAtlasEntryParams = ItemTransferParams<AtlasRecord, AtlasLocation>;

/** The source and destination name the same folder (a 400 at the route). */
export class AtlasTransferSameLocationError extends AtlasShapeError {
  constructor() {
    super('Source and destination are the same');
    this.name = 'AtlasTransferSameLocationError';
  }
}

const transfer = createItemTransfer<AtlasRecord, AtlasLocation, AtlasEntryWithOrigin>({
  tag: '[AtlasTransfers]',
  context: 'atlas',
  noun: { label: 'Atlas entry', short: 'entry', idKey: 'entryId' },
  readAll: (location) => location.readEntries(true),
  normalizeFolder: normalizeAtlasFolderPathOrRoot,
  errors: {
    sameLocation: () => new AtlasTransferSameLocationError(),
    idTaken: (id) => new AtlasShapeError('An entry with that id already exists at the destination', { entryId: id }),
    nameTaken: (name, existingId) => new AtlasNameTakenError(name, existingId),
  },
  nameOf: (record) => record.name,
  plannedOverrides: { fileStem: undefined },
  cleanPlanned: withCleanAtlasGlyph,
  images: {
    carry: (repos, args) => carryAtlasEntryImages(repos, args),
    commitMoved: (itemId, pending) => commitMovedAtlasEntryImages(itemId, pending),
    discardMoved: (itemId, pending) => discardMovedAtlasEntryImages(itemId, pending),
    cleanup: (repos, itemId, logTag, meta) => cleanupAtlasEntryImages(repos, itemId, logTag, meta),
  },
  landed: (_repos, destination, stored) => withOrigin(destination, stored),
});

/** Move or copy one entry. Returns what landed, tagged with its new tier. Throws a refusal. */
export async function transferAtlasEntry(
  repos: RepositoryContainer,
  params: TransferAtlasEntryParams,
): Promise<{ stored: AtlasRecord; entry: AtlasEntryWithOrigin }> {
  const { stored, landed } = await transfer(repos, params);
  return { stored, entry: landed };
}
