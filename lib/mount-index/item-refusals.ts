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
  constructor(readonly itemIds: readonly string[], noun = 'item') {
    super(
      'MOVED_ELSEWHERE',
      `That ${noun} was moved somewhere else while this move was under way; nothing was moved. Look for it where the other move put it.`,
      409,
      { itemIds: [...itemIds] },
    );
    this.name = 'ItemMovedElsewhereError';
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
