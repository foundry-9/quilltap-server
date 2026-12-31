/**
 * What the delete of a tag and of a project answer (API contract §5.9).
 *
 * Data layer: types only.
 */

/** A document store whose files carry the id of a deleted tag or project still. */
export interface StillFiledUnder {
  id: string;
  name: string;
  /**
   * `frozen`: the id is taken off when the store is unfrozen. `converting`: a
   * conversion held it. `unwritable`: its files could not be changed. Those two are
   * settled at the next start, or as soon as any store is unfrozen.
   */
  reason: 'frozen' | 'converting' | 'unwritable';
}

/** `DELETE /api/v1/tags/[id]` and `DELETE /api/v1/projects/[id]`. */
export interface DeletedFromFilesResponse {
  success: true;
  /**
   * The stores that took no change when it was deleted, each with why. The id is taken
   * off their files later, and no answer lists it until then. Empty when it is off
   * every file.
   */
  owedBy: StillFiledUnder[];
}
