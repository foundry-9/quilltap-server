/**
 * Client-safe Error Utilities
 *
 * These utilities can be safely imported in both client and server components.
 * For server-only error handling (with logging, NextResponse), use lib/errors.ts
 *
 * This is the one door for turning a caught value into text
 * (docs/developer/rules/platform.md, "Shared helpers"). Never write
 * `e instanceof Error ? e.message : String(e)` or a private copy beside it.
 */

/**
 * The text of a caught value, for a message shown or logged.
 *
 * - an `Error` gives its `message` (an empty one included);
 * - a string gives itself;
 * - `null` and `undefined` give `fallback`;
 * - any other object with a string `message` (a plain-object rejection, an
 *   SDK error body, an `Error` from another realm) gives that `message`;
 * - anything else gives `String(value)`, unless that is `[object Object]` or
 *   cannot be made (an object with no prototype), when it gives `fallback`.
 *
 * Use it instead of `error instanceof Error ? error.message : String(error)`,
 * and pass the literal a site used to write as `fallback`.
 *
 * @param error - The caught error (unknown type)
 * @param fallback - The text when the value carries none (default: 'Unknown error')
 * @returns The error message string
 */
export function getErrorMessage(error: unknown, fallback: string = 'Unknown error'): string {
  if (error instanceof Error) {
    return error.message
  }
  if (typeof error === 'string') {
    return error
  }
  if (error === null || error === undefined) {
    return fallback
  }
  if (typeof error === 'object') {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') {
      return message
    }
  }
  let stringified: string
  try {
    stringified = String(error)
  } catch {
    return fallback
  }
  return stringified === '[object Object]' ? fallback : stringified
}

/**
 * A caught value as an `Error`, for the logger's error argument: the `Error`
 * itself, else a new `Error` carrying `getErrorMessage(error)`. Write
 * `logger.error('…', ctx, toError(e))`, never `e instanceof Error ? e : undefined`,
 * which drops a non-Error throw from the log.
 */
export function toError(error: unknown): Error {
  if (error instanceof Error) {
    return error
  }
  return new Error(getErrorMessage(error))
}
