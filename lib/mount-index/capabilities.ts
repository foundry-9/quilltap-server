/**
 * Derived per-mount capability flags.
 *
 * The file-manager UI needs to know, *per mount*, which verbs it may offer
 * before it renders them — hide "paste" on a read-only mount, disable
 * "convert" while a conversion is in flight, gate the light (navigate-only)
 * costume, and so on. Today the only way to know is to re-derive that from
 * `mountType` / `conversionStatus` / `enabled` on the client, which scatters
 * the policy across every consumer and lets the heavy and light costumes
 * drift apart.
 *
 * This module is the single server-side source of truth. `deriveMountCapabilities`
 * is a pure function of a `DocMountPoint` (no I/O, no logging) so it is trivially
 * unit-testable; the GET single-mount route folds its result into the response
 * as a derived, non-persisted `capabilities` block. Nothing here touches the
 * database schema — there is no DDL/export impact.
 *
 * The same flags are what the server's writers obey: `assertStoreWritable`
 * turns a flag that is off into a `FileOpError('CONFLICT')` naming the store
 * and the reason (#424). It is pure too, because a client component imports
 * this module; the server's writers reach it through `guardStoreWrite` /
 * `guardStoreWriteById` (`store-write-guard.ts`), which load the store and log
 * the refusal.
 *
 * Readers ask another question, {@link storeMayBeRead}: a store that is switched
 * off is *frozen* (#1512). Nothing is written into it, its index included, and it
 * is read like any other. No reader looks at `enabled` itself
 * (`store-read-door.test.ts`).
 *
 * The vault of an archived character is a third thing. It takes nothing new, as a
 * frozen store does, but a file may be taken out of it: the archive's own prune, the
 * delete of the character and the removal of what no longer stands all need that,
 * and none can bring a character back. One file stays (`needed-to-wake.ts`). No column of a store's row says whose it is,
 * so a caller does ({@link StoreOwner}; `archived-owner.ts` reads it).
 *
 * @module mount-index/capabilities
 */

import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError, StoreShutError, StoreOutOfSightError } from './file-op-error';

/**
 * What a given mount currently allows. Every flag is derived; none is persisted.
 *
 * `canMoveIn` / `canMoveOut` are split deliberately: the heavy costume's
 * cross-pane copy/paste gates each pane independently — a mount mid-conversion
 * must refuse being a paste *destination* even though, in principle, it could
 * still serve as a read *source*. We keep both conservative for v1 (see below)
 * and can relax `canMoveOut` later if a use case demands it.
 */
export interface MountCapabilities {
  /** Upload / save / write into this mount. */
  canWrite: boolean;
  /** Delete files or folders in this mount. */
  canDelete: boolean;
  /** Create new folders in this mount. */
  canCreateFolder: boolean;
  /** This mount may be the *destination* of a copy/move. */
  canMoveIn: boolean;
  /** This mount may be the *source* of a copy/move. */
  canMoveOut: boolean;
  /** Offer the convert (fs→db) or deconvert (db→fs) action right now. */
  canConvert: boolean;
}

/** What is known of a store's owner that its row does not say. */
export interface StoreOwner {
  /** The store is the vault of a character who is archived. */
  ownerArchived: boolean;
}

/**
 * Derive the capability flags for a mount from its current state.
 *
 * Rules:
 * - A mount mid-conversion (`conversionStatus` of `converting` / `deconverting`)
 *   is quiesced: no writes, deletes, folder creates, or move/copy in either
 *   direction, and no fresh conversion may be kicked off.
 * - A frozen mount (`enabled` is off) allows nothing.
 * - An archived character's vault takes nothing in; deletes and moves out go on.
 * - `canConvert` additionally refuses while a scan is running. The conversions
 *   themselves read this flag as their guard (`store-admin.ts`).
 *
 * When a persisted per-mount read-only flag lands later (currently deferred),
 * thread it through here as an additional `&& !mp.readOnly` — this stays the
 * one place the policy lives.
 */
export function deriveMountCapabilities(mp: Omit<StoreStanding, 'name'>, { ownerArchived }: StoreOwner): MountCapabilities {
  const midConversion =
    mp.conversionStatus === 'converting' || mp.conversionStatus === 'deconverting';
  const quiescent = mp.enabled && !midConversion;
  const takesNew = quiescent && !ownerArchived;

  return {
    canWrite: takesNew,
    canDelete: quiescent,
    canCreateFolder: takesNew,
    canMoveIn: takesNew,
    canMoveOut: quiescent,
    canConvert: quiescent && mp.scanStatus !== 'scanning',
  };
}

// ============================================================================
// Frozen, and readable
// ============================================================================

/**
 * Whether a store is frozen: what a person sees as **Frozen**, the inverse of the
 * column `enabled`. Asked by a list of places to save to, and by a label. It is no
 * question for a reader ({@link storeMayBeRead}).
 */
export const storeIsFrozen = (mp: Pick<DocMountPoint, 'enabled'>): boolean => !mp.enabled;

/** What a store's row says about whether it may be read. */
export type StoreReading = Pick<DocMountPoint, 'enabled' | 'conversionStatus' | 'mountType' | 'lastScannedAt'>;

/** Why a store that is switched off is no frozen store, and stays out of sight. */
export type StoreOutOfSight = 'being-built' | 'never-opened';

/**
 * Why a store may not be read, or null when it may. **The one answer for every
 * reader.** A store that is switched on may be read, during a conversion too, and
 * so may a frozen one. Two stores are switched off and are not frozen:
 *
 * - `being-built`: switched off and marked as converting at once, which only a
 *   store that an import is still filling is (`store-builds.ts`; a conversion
 *   refuses a store that is switched off, and the switch does not change during one).
 * - `never-opened`: it reads a folder on this machine and no scan of it has ever
 *   finished. An import may name any folder, so such a store arrives switched off,
 *   and nothing in that folder is listed or handed out until a person has looked at
 *   the path and switched the store on; that starts the scan which leaves the mark
 *   (`scanWhenOpened`, `store-admin.ts`). A store that a person made and froze
 *   before its first scan ended reads the same, so the words for it say no more
 *   than that. An upload that is kept in the database is not in the folder: the person
 *   may view it, and a character, a model and a copy get nothing of it. Nothing opens,
 *   stats or lists anything in the folder, with one exception: before Quilltap writes to
 *   a file with more than one name in another store, or takes a Markdown name of a closed
 *   one away, it lists the folder's entries and stats them to find a hard link of that
 *   file (`folderStoresWithNamesToChange`, `hard-link-names.ts`), since the change would
 *   reach it. The refusal says that this store has the file, and names no path in it.
 *
 * What hides a store for another reason (the vault of an archived character, a
 * folder that is away, who may reach it) is not asked here.
 */
export function storeOutOfSight(mp: StoreReading): StoreOutOfSight | null {
  if (mp.enabled) return null;
  if (mp.conversionStatus === 'converting' || mp.conversionStatus === 'deconverting') return 'being-built';
  if (mp.mountType !== 'database' && !mp.lastScannedAt) return 'never-opened';
  return null;
}

/** Whether a store may be read: {@link storeOutOfSight} has nothing against it. */
export const storeMayBeRead = (mp: StoreReading): boolean => storeOutOfSight(mp) === null;

/** What is said of a store that may not be read, without its name or its folder. */
export const STORE_OUT_OF_SIGHT: Record<StoreOutOfSight, string> = {
  'being-built': 'This document store is still being imported. Try again once the import has finished.',
  'never-opened': 'The folder of this document store has not been scanned here yet, so it cannot be read. Its owner can unfreeze the store in the Scriptorium; it can be read once a scan has finished.',
};

/**
 * Refuse to read from a store that is out of sight. **Every reader of a store's
 * bytes, and everything that lists its folder, asks this** (or
 * {@link storeMayBeRead}) before it makes a path: `resolveFsAbsolute` does, so a
 * path that comes from there has been asked about
 * (`store-bytes-door.test.ts`).
 */
export function assertStoreMayBeRead(mp: StoreReading): void {
  const why = storeOutOfSight(mp);
  if (why) throw new StoreOutOfSightError(STORE_OUT_OF_SIGHT[why]);
}

// ============================================================================
// The writers' guard
// ============================================================================

/** What a writer is about to do to a store; each maps to one capability flag. */
export type StoreWriteVerb = 'write' | 'delete' | 'createFolder' | 'moveIn' | 'moveOut' | 'sync' | 'index';

const VERB_FLAG: Record<StoreWriteVerb, keyof MountCapabilities> = {
  write: 'canWrite',
  delete: 'canDelete',
  createFolder: 'canCreateFolder',
  moveIn: 'canMoveIn',
  moveOut: 'canMoveOut',
  sync: 'canWrite',
  // The index of the files that are there: nothing new. It has the terms of a delete.
  index: 'canDelete',
};

/** The verbs that an archived owner has no say in: they put nothing into the store. */
export type VerbWithoutOwner = 'delete' | 'moveOut' | 'index';

/** Whether a verb puts something into a store, so that its owner has to be asked about. */
export const putsIn = (verb: StoreWriteVerb): verb is Exclude<StoreWriteVerb, VerbWithoutOwner> =>
  verb !== 'delete' && verb !== 'moveOut' && verb !== 'index';

const VERB_PHRASE: Record<StoreWriteVerb, string> = {
  write: 'write to',
  delete: 'delete from',
  createFolder: 'create a folder in',
  moveIn: 'move or copy a file into',
  moveOut: 'move a file out of',
  sync: 'sync',
  index: 'index the files of',
};

/** What a store's row says about whether it takes a write. */
export type StoreStanding = Pick<DocMountPoint, 'name' | 'enabled' | 'conversionStatus' | 'scanStatus'>;

/**
 * Why a store refuses `verb` right now, or null when it allows it. Derived
 * from {@link deriveMountCapabilities}; the sentence names the store and says
 * what is in the way. For a verb that puts something in, the caller says whether the
 * store's owner is archived; server code asks `storeRefusalNow` (`archived-owner.ts`),
 * which finds that out.
 */
export function storeWriteRefusal(mp: StoreStanding, verb: VerbWithoutOwner, owner?: StoreOwner): string | null;
export function storeWriteRefusal(mp: StoreStanding, verb: StoreWriteVerb, owner: StoreOwner): string | null;
export function storeWriteRefusal(
  mp: StoreStanding,
  verb: StoreWriteVerb,
  owner: StoreOwner = { ownerArchived: false },
): string | null {
  const may = deriveMountCapabilities(mp, owner);
  if (may[VERB_FLAG[verb]]) return null;

  const what = `Cannot ${VERB_PHRASE[verb]} the document store "${mp.name}"`;
  if (mp.conversionStatus === 'converting') {
    return `${what}: it is being converted to a database-backed store. Try again once the conversion has finished.`;
  }
  if (mp.conversionStatus === 'deconverting') {
    return `${what}: it is being written back to a folder. Try again once the conversion has finished.`;
  }
  // Where a delete would pass, it is the owner that is in the way.
  if (may.canDelete) return `${what}: it belongs to an archived character. Rehydrate the character and try again.`;
  return `${what}: the store is frozen. Unfreeze it and try again.`;
}

/**
 * The refusal for a store that is not there: a `FileOpError('MOUNT_NOT_FOUND')`
 * (a 404 at a route, a plain error from a tool).
 */
export function missingStoreError(verb: StoreWriteVerb): FileOpError {
  return new FileOpError(`Cannot ${VERB_PHRASE[verb]} this document store: it no longer exists.`, 'MOUNT_NOT_FOUND');
}

/**
 * Refuse a write the store's present state forbids: a {@link StoreShutError},
 * `FileOpError('CONFLICT')` (a 409 at a route, a plain error from a tool) when
 * the store is mid-conversion or frozen, or is an archived character's vault. Server
 * writers call it through `guardStoreWrite` / `guardStoreWriteById` (`store-write-guard.ts`).
 */
export function assertStoreWritable(
  mp: StoreStanding,
  verb: StoreWriteVerb,
  owner: StoreOwner,
): void {
  const refusal = storeWriteRefusal(mp, verb, owner);
  if (refusal) throw new StoreShutError(refusal);
}
