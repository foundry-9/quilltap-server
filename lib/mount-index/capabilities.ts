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
 * @module mount-index/capabilities
 */

import type { DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError } from './file-op-error';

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

/**
 * Derive the capability flags for a mount from its current state.
 *
 * Rules:
 * - A mount mid-conversion (`conversionStatus` of `converting` / `deconverting`)
 *   is quiesced: no writes, deletes, folder creates, or move/copy in either
 *   direction, and no fresh conversion may be kicked off.
 * - A disabled mount allows nothing.
 * - `canConvert` additionally refuses while a scan is running. The conversions
 *   themselves read this flag as their guard (`store-admin.ts`).
 *
 * When a persisted per-mount read-only flag lands later (currently deferred),
 * thread it through here as an additional `&& !mp.readOnly` — this stays the
 * one place the policy lives.
 */
export function deriveMountCapabilities(mp: DocMountPoint): MountCapabilities {
  const midConversion =
    mp.conversionStatus === 'converting' || mp.conversionStatus === 'deconverting';
  const quiescent = mp.enabled && !midConversion;

  return {
    canWrite: quiescent,
    canDelete: quiescent,
    canCreateFolder: quiescent,
    canMoveIn: quiescent,
    canMoveOut: quiescent,
    canConvert: quiescent && mp.scanStatus !== 'scanning',
  };
}

// ============================================================================
// The writers' guard
// ============================================================================

/** What a writer is about to do to a store; each maps to one capability flag. */
export type StoreWriteVerb = 'write' | 'delete' | 'createFolder' | 'moveIn' | 'moveOut' | 'sync';

const VERB_FLAG: Record<StoreWriteVerb, keyof MountCapabilities> = {
  write: 'canWrite',
  delete: 'canDelete',
  createFolder: 'canCreateFolder',
  moveIn: 'canMoveIn',
  moveOut: 'canMoveOut',
  sync: 'canWrite',
};

const VERB_PHRASE: Record<StoreWriteVerb, string> = {
  write: 'write to',
  delete: 'delete from',
  createFolder: 'create a folder in',
  moveIn: 'move or copy a file into',
  moveOut: 'move a file out of',
  sync: 'sync',
};

export interface StoreWritableOptions {
  /**
   * Let the write through when the store is merely disabled; a conversion in
   * flight still refuses it. For Quilltap's own record-keeping only (a
   * character's vault files, generated images, restored uploads), which has
   * always been written whatever the store's `enabled` flag says. Never set
   * from a request body or a tool's input: an operator's or a character's
   * write to a disabled store is refused.
   */
  allowDisabled?: boolean;
}

/**
 * Why a store refuses `verb` right now, or null when it allows it. Derived
 * from {@link deriveMountCapabilities}; the sentence names the store and says
 * what is in the way.
 */
export function storeWriteRefusal(
  mp: DocMountPoint,
  verb: StoreWriteVerb,
  opts: StoreWritableOptions = {},
): string | null {
  const judged = opts.allowDisabled ? { ...mp, enabled: true } : mp;
  if (deriveMountCapabilities(judged)[VERB_FLAG[verb]]) return null;

  const what = `Cannot ${VERB_PHRASE[verb]} the document store "${mp.name}"`;
  if (mp.conversionStatus === 'converting') {
    return `${what}: it is being converted to a database-backed store. Try again once the conversion has finished.`;
  }
  if (mp.conversionStatus === 'deconverting') {
    return `${what}: it is being written back to a folder. Try again once the conversion has finished.`;
  }
  return `${what}: the store is disabled. Enable it and try again.`;
}

/**
 * The refusal for a store that is not there: a `FileOpError('MOUNT_NOT_FOUND')`
 * (a 404 at a route, a plain error from a tool).
 */
export function missingStoreError(verb: StoreWriteVerb): FileOpError {
  return new FileOpError(`Cannot ${VERB_PHRASE[verb]} this document store: it no longer exists.`, 'MOUNT_NOT_FOUND');
}

/**
 * Refuse a write the store's present state forbids: a
 * `FileOpError('CONFLICT')` (a 409 at a route, a plain error from a tool) when
 * the store is mid-conversion or disabled. Server writers call it through
 * `guardStoreWrite` / `guardStoreWriteById` (`store-write-guard.ts`).
 */
export function assertStoreWritable(
  mp: DocMountPoint,
  verb: StoreWriteVerb,
  opts: StoreWritableOptions = {},
): void {
  const refusal = storeWriteRefusal(mp, verb, opts);
  if (refusal) throw new FileOpError(refusal, 'CONFLICT');
}
