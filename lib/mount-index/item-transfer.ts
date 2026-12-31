/**
 * The item transfer kernel — moving or copying one item between tiers, for
 * every family that files items in a tier folder (the Atlas, the Disguises,
 * the Inventory, the Wardrobe). Each family's `transfers.ts` is a thin
 * binding of {@link createItemTransfer}; the Atlas, the Disguises and the
 * Inventory answer through `createItemTransferRoute`
 * (`item-transfer-route.ts`), and the Wardrobe through its own route (it
 * probes a character's tiers for the source).
 *
 * **Companions.** An item can bring others along (a wardrobe outfit's
 * components): `params.companions` names them and whether they move or are
 * copied. Every traveller is planned up front, so a copy's fresh ids are
 * known before anything is written, and `remapReferences` rewrites each
 * planned record's references to the travellers' destination ids. The
 * companions land first, the item last. A refusal part-way takes back what
 * this transfer had landed, so a party arrives whole or not at all.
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
 * **A move takes away only what it brought.** The items that leave are read again as
 * it begins, and the source's delete compares them with that reading inside its own
 * write chain: one that was edited or taken meanwhile refuses the move, with nothing
 * deleted and what had landed taken back. That holds for a move made by a request. One
 * made in a background job compares with what the job read, and the parent makes its
 * writes later without asking again: an edit made in between is lost.
 *
 * **One transfer is one change** (`asOneChange`, `lib/process/one-change.ts`): in
 * the job child its writes are only buffered, and the parent makes them all or none.
 *
 * Server-only.
 *
 * @module lib/mount-index/item-transfer
 */

import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { PendingImageMove } from '@/lib/wardrobe/item-images';
import { foldItemName } from '@/lib/mount-index/item-rules';
import { locationKey, type ItemFolderLocation } from '@/lib/mount-index/item-folder-location';
import type { ItemDeleteOptions, ItemWriteGuard } from '@/lib/mount-index/item-store';
import { ItemChangedMeanwhileError, ItemMovedElsewhereError } from '@/lib/mount-index/item-refusals';
import { StoppedPartWayError } from '@/lib/mount-index/file-op-error';
import { readEach } from '@/lib/database/repositories/read-each';
import { asOneChange } from '@/lib/process/one-change';
import { getErrorMessage } from '@/lib/error-utils';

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
export interface ItemTransferLocation<R> extends Pick<ItemFolderLocation, 'scope' | 'mountPointId' | 'writableMountPointId' | 'assertDeletable'> {
  create(record: R, opts?: { guard?: ItemWriteGuard<R> }): Promise<R>;
  /** `guard` runs inside the folder's write chain before anything goes; it throws to refuse. */
  delete(ids: readonly string[], opts?: ItemDeleteOptions<R>): Promise<string[]>;
}

/** Items travelling with the one transferred, and whether they move or are copied. */
export interface ItemTransferCompanions<R> {
  records: readonly R[];
  mode: ItemTransferAction;
}

/** One transfer's request. */
export interface ItemTransferParams<R, L> {
  action: ItemTransferAction;
  source: L;
  destination: L;
  record: R;
  userId: string;
  /** Items from the same source that travel with `record`, landing before it. Needs `remapReferences`. */
  companions?: ItemTransferCompanions<R>;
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
  /**
   * Fields every planned record resets (the file stem a rename re-derives),
   * or a function of the destination (the owner a wardrobe item is filed under).
   */
  plannedOverrides?: Partial<R> | ((destination: L) => Partial<R>);
  /**
   * Rewrite a planned record's references to travelling items (old id → the
   * id it lands as). Called for every traveller when there are companions.
   */
  remapReferences?(planned: R, idMap: ReadonlyMap<string, string>): R;
  /**
   * Clean a planned record before it is written at the destination (an Atlas
   * entry's glyph SVG through its sanitiser). Called for every traveller.
   */
  cleanPlanned?(planned: R): R;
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
    commitMoved(itemId: string, pending: PendingImageMove): Promise<void>;
    /** Drop the destination links a move's carry wrote, when the move does not finish. Logs, never throws. */
    discardMoved(itemId: string, pending: PendingImageMove): Promise<void>;
    /** Drop every picture linked to an item id (a refused copy's carried pictures). */
    cleanup(repos: RepositoryContainer, itemId: string, logTag: string, meta: Record<string, unknown>): Promise<void>;
  };
  /** What the caller is answered with: the landed record as the family shows it. */
  landed(repos: RepositoryContainer, destination: L, stored: R): Promise<Out> | Out;
}

/** A bound transfer: move or copy one item (and its companions); returns what landed. Throws a refusal. */
export type ItemTransfer<R, L, Out> = (
  repos: RepositoryContainer,
  params: ItemTransferParams<R, L>,
) => Promise<{ stored: R; landed: Out; companions: R[] }>;

/** One item on its way: the source record, the record it lands as, and how it travels. */
interface Traveller<R> {
  original: R;
  planned: R;
  mode: ItemTransferAction;
  guard: ItemWriteGuard<R>;
}

/** What a traveller's picture carry wrote at the destination. */
interface Carried<R> {
  traveller: Traveller<R>;
  pictures: number;
  pendingMove: PendingImageMove;
}

/** Whether two readings of an item say the same. Its dates are left out: a file written again in Quilltap's own form is no edit. */
function sameContent<R extends TransferableItem>(a: R, b: R): boolean {
  const dates = { createdAt: '', updatedAt: '' };
  return isDeepStrictEqual({ ...a, ...dates }, { ...b, ...dates });
}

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

  /** The records of `leaving` as the source has them now; an id that is not there any more was moved by another. */
  const readLeaving = async (source: L, leaving: readonly string[]): Promise<Map<string, R>> => {
    if (leaving.length === 0) return new Map();
    const wanted = new Set(leaving);
    const there = new Map((await config.readAll(source)).filter(({ id }) => wanted.has(id)).map((record) => [record.id, record]));
    const missing = leaving.filter((id) => !there.has(id));
    if (missing.length > 0) throw new ItemMovedElsewhereError(missing, noun.short);
    return there;
  };

  /** Refuses a delete at the source unless every item that leaves is there as this move read it. */
  const stillAsRead = (asRead: readonly R[], meta: Record<string, unknown>): ItemWriteGuard<R> => (records) => {
    const now = new Map(records.map((record) => [record.id, record]));
    const missing = asRead.filter(({ id }) => !now.has(id)).map(({ id }) => id);
    const changed = asRead.filter((record) => now.has(record.id) && !sameContent(record, now.get(record.id) as R)).map(({ id }) => id);
    if (missing.length === 0 && changed.length === 0) return;
    logger.info(`${tag} Move refused at its source: an item was edited or taken while it was under way`, { ...meta, missing, changed, context });
    throw missing.length > 0 ? new ItemMovedElsewhereError(missing, noun.short) : new ItemChangedMeanwhileError(changed, noun.short);
  };

  const transfer: ItemTransfer<R, L, Out> = async (repos, asked) => {
    const { action, source, destination, userId } = asked;
    if (asked.companions?.records.length && !config.remapReferences) throw new Error(`${tag} Companions need remapReferences`);
    if (locationKey(source) === locationKey(destination)) throw errors.sameLocation();
    // A move writes the source too, the items that name one that leaves
    // included: an archived source character, or a file there that could not be
    // saved, refuses here, before anything lands at the destination.
    const leaving = [
      ...(asked.companions?.mode === 'move' ? asked.companions.records.map(({ id }) => id) : []),
      ...(action === 'move' ? [asked.record.id] : []),
    ];
    if (leaving.length > 0) await source.assertDeletable(leaving);
    // What the caller read may have been edited since.
    const asRead = await readLeaving(source, leaving);
    const record = asRead.get(asked.record.id) ?? asked.record;
    const companions = asked.companions && asked.companions.records.length > 0
      ? { ...asked.companions, records: asked.companions.records.map((companion) => asRead.get(companion.id) ?? companion) }
      : null;
    const params = { ...asked, record, companions: companions ?? undefined };
    await config.preflight?.(repos, params);

    // Plan every traveller before anything is written, so each copy's fresh
    // id is known and every reference can be rewritten to it.
    const now = new Date().toISOString();
    const overrides =
      typeof config.plannedOverrides === 'function' ? config.plannedOverrides(destination) : config.plannedOverrides;
    const idMap = new Map<string, string>();
    const parties: Array<{ original: R; mode: ItemTransferAction }> = [
      ...(companions?.records ?? []).map((original) => ({ original, mode: companions!.mode })),
      { original: record, mode: action },
    ];
    for (const { original, mode } of parties) idMap.set(original.id, mode === 'copy' ? randomUUID() : original.id);
    const meta = { action, [noun.idKey]: record.id };
    const travellers: Traveller<R>[] = parties.map(({ original, mode }) => {
      let planned: R = {
        ...original,
        id: idMap.get(original.id) as string,
        folder: config.normalizeFolder(original.folder),
        archivedAt: mode === 'copy' ? null : original.archivedAt ?? null,
        createdAt: mode === 'copy' ? now : original.createdAt,
        updatedAt: mode === 'copy' ? now : original.updatedAt,
        ...overrides,
      } as R;
      if (companions && config.remapReferences) planned = config.remapReferences(planned, idMap);
      if (config.cleanPlanned) planned = config.cleanPlanned(planned);
      return { original, planned, mode, guard: destinationRules(planned, { ...meta, travellerId: original.id }) };
    });

    // Early, so a plain refusal carries nothing: each traveller against the
    // destination as it will stand when that traveller lands. The guards
    // decide again inside the destination's write chain.
    const ahead: R[] = await config.readAll(destination);
    for (const traveller of travellers) {
      traveller.guard(ahead);
      ahead.push(traveller.planned);
    }
    logger.debug(`${tag} Destination rules passed before the carry`, {
      ...meta,
      to: destination.scope,
      companions: travellers.length - 1,
      context,
    });

    const destinationMountPointId = await destination.writableMountPointId();
    const carried: Carried<R>[] = [];
    try {
      for (const traveller of travellers) {
        const { original, planned, mode } = traveller;
        const { fileIdMap, pendingMove } = await config.images.carry(repos, {
          mode,
          sourceItemId: original.id,
          destinationItemId: planned.id,
          destinationMountPointId,
          userId,
        });
        planned.imageFileId = original.imageFileId
          ? fileIdMap.get(original.imageFileId) ?? null
          : config.keepAbsentImageFileId ? original.imageFileId : null;
        // The map keys each picture by both of its ids (row and link); count pictures.
        carried.push({ traveller, pictures: new Set(fileIdMap.values()).size, pendingMove });
      }
    } catch (error) {
      // A carry that stops part-way leaves the pictures already carried for
      // earlier travellers at the destination, linked to nothing that landed.
      logger.warn(`${tag} Picture carry failed part-way; dropping what was carried`, {
        ...meta,
        carried: carried.length,
        error: getErrorMessage(error),
        context,
      });
      throw await refuseTakenBack(repos, params, [], carried, meta, error);
    }

    const landed: R[] = [];
    try {
      for (const { planned, guard } of travellers) landed.push(await destination.create(planned, { guard }));
    } catch (error) {
      throw await refuseTakenBack(repos, params, landed, carried, meta, error);
    }

    const moved = travellers.filter((traveller) => traveller.mode === 'move').map(({ original }) => original.id);
    if (moved.length > 0) {
      await source.delete(moved, { guard: stillAsRead([...asRead.values()], meta) }).catch(async (error: unknown) => {
        throw await takeBackUnmoved(repos, params, moved, landed, carried, meta, error);
      });
      for (const { traveller, pendingMove } of carried) {
        if (traveller.mode === 'move') await config.images.commitMoved(traveller.original.id, pendingMove);
      }
    }

    const stored = landed[landed.length - 1];
    logger.info(`${tag} ${noun.label} transferred`, {
      userId,
      action,
      [noun.idKey]: record.id,
      [`result${noun.idKey.charAt(0).toUpperCase()}${noun.idKey.slice(1)}`]: stored.id,
      from: source.scope,
      to: destination.scope,
      folder: stored.folder,
      pictures: carried.reduce((sum, { pictures }) => sum + pictures, 0),
      ...(companions && { companions: landed.length - 1, companionMode: companions.mode }),
      context,
    });
    return { stored, landed: await config.landed(repos, destination, stored), companions: landed.slice(0, -1) };
  };
  return (repos, params) => asOneChange(() => transfer(repos, params));

  /**
   * The source would not let the items go: one was edited or taken since
   * ({@link stillAsRead}), its file could not be removed, or its store was switched
   * off since it was asked. They are in two tiers. What landed is taken back, but
   * only when every one of them is seen to be at the source still, or another move
   * has taken one and nothing was removed here. Never throws: it answers
   * the error to refuse with, `cause` itself when nothing is left of the move.
   */
  async function takeBackUnmoved(
    repos: RepositoryContainer,
    params: ItemTransferParams<R, L>,
    moved: readonly string[],
    landed: readonly R[],
    carried: readonly Carried<R>[],
    meta: Record<string, unknown>,
    cause: unknown,
  ): Promise<unknown> {
    try {
      const there = new Set((await config.readAll(params.source)).map(({ id }) => id));
      if (cause instanceof ItemMovedElsewhereError || moved.every((id) => there.has(id))) {
        return await refuseTakenBack(repos, params, landed, carried, meta, cause);
      }
      logger.error(`${tag} A move stopped after some of its items had left the source; they stay where they landed`, { ...meta, context });
    } catch (error) {
      logger.error(`${tag} A move stopped, and its source could not be read; what had landed stays`, { ...meta, cause: getErrorMessage(cause), error: getErrorMessage(error), context });
    }
    const [from, to] = await placeNames(repos, [params.source, params.destination]);
    const items = moved.length === 1 ? `the ${noun.short} is` : `the ${noun.short} and what travels with it are`;
    return new StoppedPartWayError(
      cause,
      `The move had begun by then and could not be taken back. Look for the ${noun.short} in both ${from} and ${to}.`,
      `The move stopped part-way and could not be taken back: ${items} in one of the two places, or in both, where it came from and where it was going. Do not try again in this turn; its owner can put it right.`,
    );
  }

  /**
   * Take back what a transfer had landed and carried, and answer the error to refuse
   * with: `cause` when nothing is left of the transfer, else `cause` with what is
   * still at the destination. Never throws.
   */
  async function refuseTakenBack(
    repos: RepositoryContainer,
    params: ItemTransferParams<R, L>,
    landed: readonly R[],
    carried: readonly Carried<R>[],
    meta: Record<string, unknown>,
    cause: unknown,
  ): Promise<unknown> {
    const left = await takeBack(repos, params.destination, landed, carried, meta);
    if (left.size === 0) return cause;
    logger.error(`${tag} A transfer stopped, and what had landed could not all be taken back`, { ...meta, left: [...left], cause: getErrorMessage(cause), context });
    const [from, to] = await placeNames(repos, [params.source, params.destination]);
    const inBoth = carried.some(({ traveller }) => traveller.mode === 'move' && left.has(traveller.planned.id));
    if (!inBoth) {
      return new StoppedPartWayError(
        cause,
        `Copies had landed by then and could not be taken back, so they are still in ${to}.`,
        'The copying stopped part-way, and copies that had landed could not be removed again. Do not try again in this turn; its owner can put it right.',
      );
    }
    const whole = left.size === carried.length;
    const items = !whole ? 'part of what was moving is' : left.size === 1 ? `the ${noun.short} is` : `the ${noun.short} and what travels with it are`;
    return new StoppedPartWayError(
      cause,
      `The move had begun by then and could not be taken back, so ${items} now in both ${from} and ${to}.`,
      `The move stopped part-way and could not be taken back: ${items} now in both places, where it came from and where it was going. Do not try again in this turn; its owner can put it right.`,
    );
  }

  /** What the person calls each location: its store's name, else its tier. */
  async function placeNames(repos: RepositoryContainer, locations: readonly L[]): Promise<string[]> {
    const { rows } = await readEach(locations.map(({ mountPointId }) => mountPointId), (id) => repos.docMountPoints.findById(id));
    return locations.map(({ mountPointId, scope }) => {
      const store = rows.get(mountPointId);
      return store ? `"${store.name}"` : `the ${scope} tier`;
    });
  }

  /**
   * A transfer that does not finish: take back what it landed at the
   * destination (the source still holds every original), and drop the
   * pictures it carried there — a copy's new rows and links, a move's
   * destination links (its `files` rows were never repointed). The pictures of
   * an item the destination holds after the take-back are left: it could not be
   * removed, or another transfer of the same item landed it there. Answers the
   * ids that landed and are still there. Never throws.
   */
  async function takeBack(
    repos: RepositoryContainer,
    destination: L,
    landed: readonly R[],
    carried: readonly Carried<R>[],
    meta: Record<string, unknown>,
  ): Promise<Set<string>> {
    const landedIds = landed.map(({ id }) => id);
    let failed = false;
    if (landedIds.length > 0) {
      logger.info(`${tag} Transfer refused part-way; taking back what had landed`, { ...meta, landedIds, context });
      try {
        await destination.delete(landedIds);
      } catch (error) {
        failed = true;
        logger.error(`${tag} Could not take back what had landed`, { ...meta, landedIds, error: getErrorMessage(error), context });
      }
    }

    const withPictures = carried.filter(({ pictures }) => pictures > 0);
    let heldAtDestination: Set<string> | null = new Set();
    if (failed || withPictures.some(({ traveller }) => traveller.mode === 'move')) {
      try {
        heldAtDestination = new Set((await config.readAll(destination)).map(({ id }) => id));
      } catch (error) {
        // Unsure whose links they are: leave them rather than break an item that landed.
        heldAtDestination = null;
        logger.warn(`${tag} Could not read the destination; leaving the carried pictures of what may be there`, {
          ...meta,
          error: getErrorMessage(error),
          context,
        });
      }
    }
    const held = heldAtDestination;
    const left = new Set(failed ? landedIds.filter((id) => !held || held.has(id)) : []);

    for (const { traveller, pendingMove } of withPictures) {
      const { mode, planned, original } = traveller;
      if (left.has(planned.id)) continue;
      if (mode === 'copy') {
        logger.debug(`${tag} Copy refused at the destination; dropping its carried pictures`, { ...meta, resultId: planned.id, context });
        await config.images.cleanup(repos, planned.id, tag, { ...meta, context });
        continue;
      }
      if (!held || held.has(planned.id)) continue;
      logger.debug(`${tag} Move did not finish; dropping its carried picture links`, { ...meta, travellerId: original.id, context });
      await config.images.discardMoved(original.id, pendingMove);
    }
    return left;
  }
}
