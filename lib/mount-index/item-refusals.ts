/**
 * The item families' refusals, stated once: every "no" a family's mutations
 * can say is an {@link ItemRefusal} — a `code` the routes answer with, a
 * `status` (409 unless it says otherwise) and the `details` sent beside it.
 *
 * {@link defineItemRefusals} binds the three refusals the named families (the
 * Atlas, the Disguises) share — the base, the malformed request (`INVALID_SHAPE`,
 * a 400) and the taken name (`NAME_TAKEN`, a 409) — under the family's own
 * class names and wording. The Inventory's richer set extends the same base.
 * `itemRefusalErrors` (`item-folder-routes.ts`) is the matching route mapping.
 *
 * Client-safe: plain classes (the route mapping, `itemRefusalErrors`, is in
 * `item-folder-routes.ts`).
 *
 * @module lib/mount-index/item-refusals
 */

import { DomainError } from '@/lib/domain-error';

/** The base of every item family's refusal. Its code travels inside `details`, where the app reads it. */
export class ItemRefusal<C extends string = string> extends DomainError {
  constructor(
    readonly code: C,
    message: string,
    readonly status: 400 | 409 = 409,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message, { status, code: null, details: { code, ...details } });
    this.name = 'ItemRefusal';
  }
}

/**
 * A move that lost a race: another move took the item (or one of the items
 * travelling with it) out of the source first. The transfer kernel
 * (`createItemTransfer`) has taken back what this move had landed; the item
 * is wherever the other move put it. A 409, for every family.
 */
export class ItemMovedElsewhereError extends ItemRefusal<'MOVED_ELSEWHERE'> {
  /** Why alone, for a sentence that goes on to say what is there now (`StoppedPartWayError`). */
  readonly because: string;

  constructor(readonly itemIds: readonly string[], noun = 'item') {
    super(
      'MOVED_ELSEWHERE',
      `That ${noun} was moved somewhere else while this move was under way; nothing was moved. Look for it where the other move put it.`,
      409,
      { itemIds: [...itemIds] },
    );
    this.name = 'ItemMovedElsewhereError';
    this.because = `That ${noun} was moved somewhere else while this move was under way.`;
  }
}

/**
 * A move of an item that was edited at its source after the move had read it, or a
 * delete of an archetype edited after its instances were given its details. The
 * item stays where it is, with the edit. A 409, for every family.
 */
export class ItemChangedMeanwhileError extends ItemRefusal<'CHANGED_MEANWHILE'> {
  readonly because: string;

  constructor(readonly itemIds: readonly string[], noun = 'item', during: 'move' | 'delete' = 'move') {
    super(
      'CHANGED_MEANWHILE',
      during === 'move'
        ? `That ${noun} was changed while it was being moved, so it was left where it is, with the change. Move it again.`
        : `That ${noun} was changed while it was being deleted, so it was kept, with the change. Delete it again.`,
      409,
      { itemIds: [...itemIds] },
    );
    this.name = 'ItemChangedMeanwhileError';
    this.because = `That ${noun} was changed while it was being ${during === 'move' ? 'moved' : 'deleted'}.`;
  }
}

/** Up to this many files are named in a refusal. */
const PATHS_NAMED = 5;

/**
 * A delete or a move of an item whose id another file in the same store carries (a
 * copy made in the Scriptorium, or two items with one id by accident). With the
 * item's own file gone the other would be read as the item, and to remove both would
 * delete a file that nobody named. So nothing is removed, and the person is told
 * which files they are. A 409, for every family.
 */
export class ItemIdSharedError extends ItemRefusal<'ID_SHARED'> {
  readonly because = 'Another file has the same ID as the item.';
  /** What a character is told: no path and no store. */
  readonly forCharacter = 'Another file in the same place has the same ID as this item, so nothing was deleted or moved. Do not try again in this turn; its owner can see which file it is.';

  /** @param own the items' files; @param others the other files that carry one of their ids */
  constructor(readonly itemIds: readonly string[], readonly own: readonly string[], readonly others: readonly string[]) {
    const named = (paths: readonly string[]) => paths.slice(0, PATHS_NAMED).map((path) => `"${path}"`).join(', ')
      + (paths.length > PATHS_NAMED ? ` and ${paths.length - PATHS_NAMED} more` : '');
    const one = others.length === 1;
    super(
      'ID_SHARED',
      `${named(own)} ${own.length === 1 ? 'has' : 'have'} the same ID as ${one ? 'another file' : `${others.length} other files`} in the same document store: ${named(others)}. `
      + `Nothing was deleted or moved. In the Scriptorium, remove the other ${one ? 'file' : 'files'} or give ${one ? 'it' : 'each'} an ID of its own, then try again.`,
      409,
      { itemIds: [...itemIds], paths: [...own, ...others.slice(0, PATHS_NAMED)], others: others.length },
    );
    this.name = 'ItemIdSharedError';
  }
}

/** The codes every named family can refuse with. */
export type NamedItemRefusalCode = 'NAME_TAKEN' | 'INVALID_SHAPE';

/** How a named family words its refusals. */
export interface NamedItemRefusalsConfig {
  /** The class-name prefix: `Atlas` gives `AtlasRefusal`, `AtlasShapeError`, `AtlasNameTakenError`. */
  family: string;
  /** The `NAME_TAKEN` message for a name already held in the tier. */
  nameTakenMessage(name: string): string;
}

/** Bind the base, shape and name-taken refusals for one named family. */
export function defineItemRefusals<C extends string = NamedItemRefusalCode>(config: NamedItemRefusalsConfig) {
  const { family } = config;

  /** The base of every refusal of this family. */
  class Refusal extends ItemRefusal<C> {
    constructor(code: C, message: string, status: 400 | 409 = 409, details: Record<string, unknown> = {}) {
      super(code, message, status, details);
      this.name = `${family}Refusal`;
    }
  }

  /** A malformed request the schema could not catch (a 400). */
  class ShapeError extends Refusal {
    constructor(message: string, details: Record<string, unknown> = {}) {
      super('INVALID_SHAPE' as C, message, 400, details);
      this.name = `${family}ShapeError`;
    }
  }

  /** A live item in this tier already has that name, case-insensitively (a 409). */
  class NameTakenError extends Refusal {
    constructor(readonly itemName: string, readonly existingId: string) {
      super('NAME_TAKEN' as C, config.nameTakenMessage(itemName), 409, { name: itemName, existingId });
      this.name = `${family}NameTakenError`;
    }
  }

  return { Refusal, ShapeError, NameTakenError };
}
