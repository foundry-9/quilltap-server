/**
 * Numbers typed into a text field, read whole or not at all.
 *
 * `parseInt` and `parseFloat` stop at the first character they do not know, so
 * `1,000,000` is 1 to them and `100k` is 100. These read the whole text, or
 * answer null.
 *
 * Pure and client-safe.
 *
 * @module lib/ui/typed-numbers
 */

/** `1,000,000`, and the same with a space, `'`, `_` or `.` for the comma, one kind throughout. */
const GROUPED = /^\d{1,3}(?:([,\s'’_])\d{3}(?:\1\d{3})*|(?:\.\d{3}){2,})$/

/** `2.50`, `1,000.50`, `.5`; a point with nothing after it is an amount half typed, and reads as the whole part. */
const AMOUNT = /^(?=\.?\d)(?:\d+|\d{1,3}(?:,\d{3})+)?(?:\.\d*)?$/

/**
 * A typed whole number, its thousands separated or not, or null. The whole text
 * must be the number: `100k` is refused, not read as 100. A lone `1.000` is
 * refused too, since it may be meant for one.
 */
export function parseWholeNumber(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed) && !GROUPED.test(trimmed)) return null
  const value = Number(trimmed.replace(/\D/g, ''))
  return Number.isSafeInteger(value) ? value : null
}

/**
 * A typed amount with a decimal point, its thousands separated by commas or
 * not, or null. A comma is never the decimal point: `2,50` is refused.
 */
export function parseDecimalAmount(text: string): number | null {
  const trimmed = text.trim()
  if (!AMOUNT.test(trimmed)) return null
  const value = Number(trimmed.replace(/,/g, ''))
  return Number.isFinite(value) ? value : null
}
