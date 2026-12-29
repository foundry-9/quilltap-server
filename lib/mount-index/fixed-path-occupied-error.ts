/**
 * Refusal of a save or a clear at a path Quilltap reads and writes itself
 * (`Wardrobe/instructions.md`, a character's vault files, a project's
 * `state.json`, …) because an uploaded file that is not a document holds it.
 *
 * Minted only by `assertFixedPathsFree` (`./vault-projection.ts`); the route
 * middleware answers it as a **409** with {@link FIXED_PATH_OCCUPIED_CODE}. A
 * module of its own, which imports nothing but its base, so a route can test
 * for it without loading the store.
 *
 * @module mount-index/fixed-path-occupied-error
 */

import { DomainError } from '@/lib/domain-error';

export const FIXED_PATH_OCCUPIED_CODE = 'FIXED_PATH_OCCUPIED';

export class FixedPathOccupiedError extends DomainError {
  constructor(
    public readonly mountPointId: string,
    public readonly relativePath: string,
  ) {
    super(
      `An uploaded file that is not readable as text already occupies "${relativePath}", and Quilltap declines to trample it. ` +
        'Rename or move that file in the Scriptorium, then try again.',
      { status: 409, code: FIXED_PATH_OCCUPIED_CODE },
    );
    this.name = 'FixedPathOccupiedError';
  }
}
