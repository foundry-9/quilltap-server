/**
 * Disguise transfers — moving or copying one disguise between shelves.
 *
 * A move keeps the id, a copy mints one. The folder path is kept and created
 * at the destination as needed; portraits travel with the disguise, through
 * the shared carry steps over `Disguises/images/`. The destination's name rule
 * applies: a live disguise there with the same name refuses the transfer
 * (`NAME_TAKEN`).
 *
 * Server-only.
 *
 * @module lib/disguises/transfers
 */

import { foldItemName } from '@/lib/mount-index/item-rules';
import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DisguiseRecord, DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import { normalizeDisguiseFolderPathOrRoot } from '@/lib/disguises/folders';
import { DisguiseNameTakenError, DisguiseShapeError } from '@/lib/disguises/errors';
import { carryDisguiseImages, commitMovedDisguiseImages } from '@/lib/disguises/item-images';
import { locationKey, type DisguiseLocation } from '@/lib/disguises/location';
import { withOrigin } from '@/lib/disguises/pool';

export type DisguiseTransferAction = 'move' | 'copy';

export interface TransferDisguiseParams {
  action: DisguiseTransferAction;
  source: DisguiseLocation;
  destination: DisguiseLocation;
  record: DisguiseRecord;
  userId: string;
}

/** The source and destination name the same shelf (a 400 at the route). */
export class DisguiseTransferSameLocationError extends DisguiseShapeError {
  constructor() {
    super('Source and destination are the same');
    this.name = 'DisguiseTransferSameLocationError';
  }
}

/** Move or copy one disguise. Returns what landed, tagged with its new shelf. Throws a refusal. */
export async function transferDisguise(
  repos: RepositoryContainer,
  params: TransferDisguiseParams,
): Promise<{ stored: DisguiseRecord; disguise: DisguiseWithOrigin }> {
  const { action, source, destination, record, userId } = params;
  if (locationKey(source) === locationKey(destination)) throw new DisguiseTransferSameLocationError();
  // A move writes the source too: an archived source character refuses here.
  if (action === 'move') await source.writableMountPointId();

  const now = new Date().toISOString();
  const planned: DisguiseRecord = {
    ...record,
    id: action === 'copy' ? randomUUID() : record.id,
    folder: normalizeDisguiseFolderPathOrRoot(record.folder),
    archivedAt: action === 'copy' ? null : record.archivedAt ?? null,
    createdAt: action === 'copy' ? now : record.createdAt,
    updatedAt: action === 'copy' ? now : record.updatedAt,
    fileStem: undefined,
  };
  const existing = await destination.readDisguises(true);
  if (existing.some((d) => d.id === planned.id)) {
    throw new DisguiseShapeError('A disguise with that id already exists at the destination', { disguiseId: planned.id });
  }
  if (!planned.archivedAt) {
    const key = foldItemName(planned.name);
    const clash = existing.find((d) => !d.archivedAt && foldItemName(d.name) === key);
    if (clash) {
      logger.info('[DisguiseTransfers] Transfer refused: the name is taken at the destination', {
        action,
        disguiseId: record.id,
        clashId: clash.id,
        context: 'disguises',
      });
      throw new DisguiseNameTakenError(planned.name, clash.id);
    }
  }

  // Portraits are linked at the destination before the disguise lands, so a
  // landed disguise's `imageFileId` never dangles.
  const { fileIdMap, pendingMove } = await carryDisguiseImages(repos, {
    mode: action,
    sourceItemId: record.id,
    destinationItemId: planned.id,
    destinationMountPointId: await destination.writableMountPointId(),
    userId,
  });
  planned.imageFileId = record.imageFileId ? fileIdMap.get(record.imageFileId) ?? null : null;

  const stored = await destination.create(planned);
  if (action === 'move') {
    const removed = await source.delete([record.id]);
    if (removed.length === 0) throw new Error('Failed to remove the disguise from its source after the move');
    await commitMovedDisguiseImages(repos, record.id, pendingMove);
  }

  logger.info('[DisguiseTransfers] Disguise transferred', {
    userId,
    action,
    disguiseId: record.id,
    resultDisguiseId: stored.id,
    from: source.scope,
    to: destination.scope,
    folder: stored.folder,
    pictures: fileIdMap.size,
    context: 'disguises',
  });
  return { stored, disguise: withOrigin(destination, stored) };
}
