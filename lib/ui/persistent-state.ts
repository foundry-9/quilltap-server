/**
 * How a setting kept in `localStorage` is turned to text and back. Used by the
 * app's `persistentState` (`web/src/app/ui/persistent-state.ts`).
 *
 * `parse` turns the stored text into a value, or `undefined` to ignore it
 * (malformed, or the wrong shape) and keep what is there.
 *
 * @module lib/ui/persistent-state
 */

export interface PersistentStateCodec<T> {
  parse: (raw: string) => T | undefined
  serialize: (value: T) => string
}

/** `'true'` / `'false'`. */
export const booleanCodec: PersistentStateCodec<boolean> = {
  parse: (raw) => raw === 'true',
  serialize: (value) => (value ? 'true' : 'false'),
}
