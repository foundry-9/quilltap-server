/**
 * Every row of a table, and the rows that had to be left out.
 *
 * A list shows what it can: a row that does not validate, or whose document
 * store cannot be read, is left out and the log says so. That is wrong for a
 * caller that deletes, renames, marks as finished or copies by what the list
 * holds, because a row that was left out looks like one that is not there. Such
 * a caller reads with `readEvery()` or one of its kin, and looks at `skipped`.
 * A read that fails throws: an empty answer means an empty table.
 *
 * @module database/repositories/every-row
 */

/** A row that is there and could not be used. */
export interface SkippedRow {
  /** Null when the row has no id that can be read. */
  id: string | null;
  /** `invalid`: it does not fit its schema. `store-unreadable`: its document store cannot be used. */
  reason: 'invalid' | 'store-unreadable';
  /** Field paths and what is wrong with each. Never a stored value: these are logged and shown. */
  issues: string[];
}

export interface EveryRow<T> {
  rows: T[];
  skipped: SkippedRow[];
}

/** The ids of the rows left out, for a caller that asks whether a row is there at all. */
export function skippedIds(skipped: readonly SkippedRow[]): string[] {
  return skipped.flatMap(({ id }) => (id === null ? [] : [id]));
}
