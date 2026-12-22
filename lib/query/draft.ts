/**
 * The rule behind a form's draft of a server value (#170), shared by React's
 * `useDraft` (`lib/hooks/use-draft.ts`) and the Angular app's `draftOf`
 * (`web/src/app/data/draft.ts`).
 *
 * A draft holds the server value it was last adopted from (`base`) and what
 * the form shows (`draft`). A new server value is adopted only when doing so
 * loses nothing: while the draft is clean, or when the new value already
 * equals the draft (a save landing).
 *
 * Pure and client-safe.
 *
 * @module lib/query/draft
 */

/** Structural equality for JSON-shaped values (what a form drafts). */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  if (Array.isArray(a)) {
    const bArr = b as unknown[]
    return a.length === bArr.length && a.every((v, i) => jsonEqual(v, bArr[i]))
  }
  const aRec = a as Record<string, unknown>
  const bRec = b as Record<string, unknown>
  const aKeys = Object.keys(aRec).filter((k) => aRec[k] !== undefined)
  const bKeys = Object.keys(bRec).filter((k) => bRec[k] !== undefined)
  return aKeys.length === bKeys.length && aKeys.every((k) => jsonEqual(aRec[k], bRec[k]))
}

/** A draft and the server value it was last adopted from. */
export interface DraftState<T> {
  base: T
  draft: T
}

/**
 * Whether `state` should adopt `serverValue`: the server value moved off the
 * base, and either the draft is clean or it already equals the new value.
 */
export function draftAdoptsServerValue<T>(
  state: DraftState<T>,
  serverValue: T,
  isEqual: (a: T, b: T) => boolean = jsonEqual,
): boolean {
  if (isEqual(serverValue, state.base)) return false
  const dirty = !isEqual(state.draft, state.base)
  return !dirty || isEqual(state.draft, serverValue)
}
