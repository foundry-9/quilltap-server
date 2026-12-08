/**
 * Cut text to a length, once, the same way everywhere.
 *
 * Refactor 4.17 spec §5.4. Every cap counts UTF-16 units, as `.length` does, so
 * a cap keeps the meaning it had. The ellipsis counts toward the cap: the
 * result is never longer than `max`. The cut never lands between the halves of
 * a surrogate pair (a lone surrogate is not valid text and reaches a provider
 * as `\ud83d`). It does not keep grapheme clusters whole: a cut may split a
 * joined emoji sequence into shorter, valid emoji.
 */

export interface TruncateTextOptions {
  /** Appended after the cut; counts toward `max`. Default `'…'`. Pass `''` for a bare cut. */
  ellipsis?: string
  /** Back the cut up to the last whitespace in the kept text, when it has any. */
  wordBoundary?: boolean
  /** Trim trailing whitespace from the kept text before the ellipsis is appended. */
  trimEnd?: boolean
}

const DEFAULT_ELLIPSIS = '…'

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff
}

/**
 * Return `text` unchanged when it fits in `max` units; otherwise the head of it
 * plus the ellipsis, `max` units at the most. `null` and `undefined` give `''`.
 * When `max` leaves no room for the ellipsis the result is the ellipsis alone if
 * it fits and `''` if not.
 */
export function truncateText(
  text: string | null | undefined,
  max: number,
  options: TruncateTextOptions = {},
): string {
  if (text === null || text === undefined) return ''
  if (!(max >= 0)) return ''
  if (text.length <= max) return text

  const ellipsis = options.ellipsis ?? DEFAULT_ELLIPSIS
  let end = max - ellipsis.length
  if (end < 0) return ''
  if (end === 0) return ellipsis

  // Never end on the first half of a surrogate pair.
  if (isHighSurrogate(text.charCodeAt(end - 1))) end -= 1

  if (options.wordBoundary && !/\s/.test(text.charAt(end))) {
    const head = text.slice(0, end)
    let at = head.length - 1
    while (at > 0 && !/\s/.test(head.charAt(at))) at -= 1
    if (at > 0) end = at
  }

  let kept = text.slice(0, end)
  if (options.trimEnd) kept = kept.trimEnd()
  return kept + ellipsis
}
