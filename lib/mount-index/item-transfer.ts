/**
 * The item transfer kernel — moving or copying one item between tiers, for
 * every family that files items in a tier folder (the Atlas, the Disguises,
 * the Inventory). Each family's `transfers.ts` is a thin binding of
 * {@link createItemTransfer}; its route is `createItemTransferRoute`
 * (`item-transfer-route.ts`).
 *
 * A move keeps the id, a copy mints one (fresh timestamps, never archived).
 * The folder path is kept and created at the destination as needed; pictures
 * travel with the item through the family's carry steps, linked at the
 * destination before the item lands so a landed `imageFileId` never dangles.
 *
 * **The destination's rules are checked inside its write chain.** The id
 * (and, for a family with a name rule, the live name) is checked once early,
 * so a plain refusal answers before any picture is carried, and again as the
 * destination's write `guard` (`ItemWriteGuard`, run by the item-store
 * kernel's `create` under the folder's serialiser) — so two concurrent
 * transfers of one name to one tier cannot both land. A copy refused there
 * drops the pictures it had carried.
 *
 * Server-only.
 *
 * @module lib/mount-index/item-transfer
 */

import { randomUUID } from 'crypto';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { PendingImageMove } from '@/lib/wardrobe/item-images';
import { foldItemName } from '@/lib/mount-index/item-rules';
import { locationKey, type ItemFolderLocation } from '@/lib/mount-index/item-folder-location';
import type { ItemWriteGuard } from '@/lib/mount-index/item-store';

export type ItemTransferAction = 'move' | 'copy';

/** What a transferred item carries. */
export interface TransferableItem {
  id: string;
  folder?: string | null;
  archivedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  imageFileId?: string | null;
}

/** The location half a transfer needs: the folder identity, the guarded create and the delete. */
export interface ItemTransferLocation<R> extends Pick<ItemFolderLocation, 'scope' | 'mountPointId' | 'writableMountPointId'> {
  create(record: R, opts?: { guard?: ItemWriteGuard<R> }): Promise<R>;
  delete(ids: readonly string[]): Promise<string[]>;
}

/** One transfer's request. */
export interface ItemTransferParams<R, L> {
  action: ItemTransferAction;
  source: L;
  destination: L;
  record: R;
  userId: string;
}

/** How a family binds the transfer. */
export interface ItemTransferConfig<R extends TransferableItem, L extends ItemTransferLocation<R>, Out> {
  /** The log tag (`[AtlasTransfers]`) and log context (`atlas`). */
  tag: string;
  context: string;
  /** The item's nouns: the log label (`Atlas entry`), the short noun (`entry`) and the id key on log lines (`entryId`). */
  noun: { label: string; short: string; idKey: string };
  /** Every record at a location, archived included. */
  readAll(location: L): Promise<R[]>;
  /** The folder a transferred item is filed in (normalised, or the root). */
  normalizeFolder(folder: string | null | undefined): string;
  /** The family's refusals. `nameTaken` present: a live item's name is unique per tier. */
  errors: {
    sameLocation(): Error;
    idTaken(id: string): Error;
    nameTaken?(name: string, existingId: string): Error;
  };
  /** The name the uniqueness rule compares (folded by `foldItemName`). Required with `errors.nameTaken`. */
  nameOf?(record: R): string;
  /** Family checks run after the source is checked writable and before anything is planned (the Inventory's `canCopy` and kits). */
  preflight?(repos: RepositoryContainer, params: ItemTransferParams<R, L>): Promise<void>;
  /** Fields the planned record resets (the file stem a rename re-derives). */
  plannedOverrides?: Partial<R>;
  /**
   * An item with no current picture keeps its stored `imageFileId` as it is
   * (true), rather than writing null (the default).
   */
  keepAbsentImageFileId?: boolean;
  /** The family's picture steps. */
  images: {
    carry(
      repos: RepositoryContainer,
      args: { mode: ItemTransferAction; sourceItemId: string; destinationItemId: string; destinationMountPointId: string; userId: string },
    ): Promise<{ fileIdMap: Map<string, string>; pendingMove: PendingImageMove }>;
    commitMoved(repos: RepositoryContainer, itemId: string, pending: PendingImageMove): Promise<void>;
    /** Drop every picture linked to an item id (a refused copy's carried pictures). */
    cleanup(repos: RepositoryContainer, itemId: string, logTag: string, meta: Record<string, unknown>): Promise<void>;
  };
  /** What the caller is answered with: the landed record as the family shows it. */
  landed(repos: RepositoryContainer, destination: L, stored: R): Promise<Out> | Out;
}

/** A bound transfer: move or copy one item; returns what landed. Throws a refusal. */
export type ItemTransfer<R, L, Out> = (
  repos: RepositoryContainer,
  params: ItemTransferParams<R, L>,
) => Promise<{ stored: R; landed: Out }>;

/** Bind the transfer for one family. */
export function createItemTransfer<R extends TransferableItem, L extends ItemTransferLocation<R>, Out>(
  config: ItemTransferConfig<R, L, Out>,
): ItemTransfer<R, L, Out> {
  const { tag, context, noun, errors } = config;
  if (errors.nameTaken && !config.nameOf) throw new Error(`${tag} A name rule needs nameOf`);

  /** The destination's rules against its records as they are: the id is free, and (with a name rule) the live name. */
  const destinationRules = (planned: R, meta: Record<string, unknown>): ItemWriteGuard<R> => {
    const key = !planned.archivedAt && errors.nameTaken && config.nameOf ? foldItemName(config.nameOf(planned)) : null;
    return (records) => {
      if (records.some((existing) => existing.id === planned.id)) throw errors.idTaken(planned.id);
      if (key === null || !errors.nameTaken || !config.nameOf) return;
      const nameOf = config.nameOf;
      const clash = records.find((existing) => !existing.archivedAt && foldItemName(nameOf(existing)) === key);
      if (clash) {
        logger.info(`${tag} Transfer refused: the name is taken at the destination`, { ...meta, clashId: clash.id, context });
        throw errors.nameTaken(nameOf(planned), clash.id);
      }
    };
  };

  return async (repos, params) => {
    const { action, source, destination, record, userId } = params;
    if (locationKey(source) === locationKey(destination)) throw errors.sameLocation();
    // A move writes the source too: an archived source character refuses
    // here, before anything lands at the destination.
    if (action === 'move') await source.writableMountPointId();
    await config.preflight?.(repos, params);

    const now = new Date().toISOString();
    const planned: R = {
      ...record,
      id: action === 'copy' ? randomUUID() : record.id,
      folder: config.normalizeFolder(record.folder),
      archivedAt: action === 'copy' ? null : record.archivedAt ?? null,
      createdAt: action === 'copy' ? now : record.createdAt,
      updatedAt: action === 'copy' ? now : record.updatedAt,
      ...config.plannedOverrides,
    } as R;
    const meta = { action, [noun.idKey]: record.id };
    const guard = destinationRules(planned, meta);
    // Early, so a plain refusal carries nothing; the guard decides again
    // inside the destination's write chain.
    guard(await config.readAll(destination));
    logger.debug(`${tag} Destination rules passed before the carry`, { ...meta, to: destination.scope, context });

    const { fileIdMap, pendingMove } = await config.images.carry(repos, {
      mode: action,
      sourceItemId: record.id,
      destinationItemId: planned.id,
      destinationMountPointId: await destination.writableMountPointId(),
      userId,
    });
    planned.imageFileId = record.imageFileId
      ? fileIdMap.get(record.imageFileId) ?? null
      : config.keepAbsentImageFileId ? record.imageFileId : null;

    let stored: R;
    try {
      stored = await destination.create(planned, { guard });
    } catch (error) {
      if (action === 'copy' && fileIdMap.size > 0) {
        logger.debug(`${tag} Copy refused at the destination; dropping its carried pictures`, {
          ...meta,
          resultId: planned.id,
          context,
        });
        await config.images.cleanup(repos, planned.id, tag, { ...meta, context });
      }
      throw error;
    }
    if (action === 'move') {
      const removed = await source.delete([record.id]);
      if (removed.length === 0) throw new Error(`Failed to remove the ${noun.short} from its source after the move`);
      await config.images.commitMoved(repos, record.id, pendingMove);
    }

    logger.info(`${tag} ${noun.label} transferred`, {
      userId,
      action,
      [noun.idKey]: record.id,
      [`result${noun.idKey.charAt(0).toUpperCase()}${noun.idKey.slice(1)}`]: stored.id,
      from: source.scope,
      to: destination.scope,
      folder: stored.folder,
      pictures: fileIdMap.size,
      context,
    });
    return { stored, landed: await config.landed(repos, destination, stored) };
  };
}
