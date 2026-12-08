/**
 * Turn a name into a slug, once, the same way everywhere.
 *
 * Refactor 4.17 spec §5.7. A slug is lower-case ASCII letters and digits, with
 * every run of anything else collapsed to one separator. By default accents are
 * folded first (NFKD, combining marks dropped), so "Éloïse" becomes `eloise`
 * rather than `loise`. Folding is for slugs made once and then stored or
 * offered (settled item 13); a slug that is re-derived from a stored name to
 * find an existing record passes `foldAccents: false` and keeps its output
 * (`slugifyWardrobeTitle`). Pure and client-safe.
 */

export interface SlugifyOptions {
  /** What a run of other characters becomes. Default `'-'`. */
  separator?: '-' | '_'
  /** Cut the slug to this many characters. */
  maxLength?: number
  /** Returned, as it is, when the slug comes out empty. Default `''`. */
  fallback?: string
  /** Fold accents first (NFKD, combining marks dropped). Default true. */
  foldAccents?: boolean
  /** Prefix put before a slug that does not start with a letter (before the cut). */
  leadingLetter?: string
  /** Drop everything before the first letter instead of prefixing. */
  dropLeadingNonLetters?: boolean
  /** Remove separators at either end. Default true. */
  trimSeparators?: boolean
  /** Remove separators the cut leaves at the end. Default true. */
  trimAfterCut?: boolean
}

const COMBINING_MARKS = /[\u0300-\u036f]/g
const NON_SLUG_RUN = /[^a-z0-9]+/g
const EDGES: Record<'-' | '_', RegExp> = { '-': /^-+|-+$/g, _: /^_+|_+$/g }
const TAIL: Record<'-' | '_', RegExp> = { '-': /-+$/, _: /_+$/ }
const STARTS_WITH_LETTER = /^[a-z]/
const LEADING_NON_LETTERS = /^[^a-z]+/

/**
 * The slug of `text`. Steps, in order: fold accents, lower-case, collapse runs,
 * trim the separators at the ends, drop or prefix a non-letter start, cut to
 * `maxLength` and trim the separators the cut leaves. An empty result gives
 * `fallback`.
 */
export function slugify(text: string, options: SlugifyOptions = {}): string {
  const {
    separator = '-',
    maxLength,
    fallback = '',
    foldAccents = true,
    leadingLetter,
    dropLeadingNonLetters = false,
    trimSeparators = true,
    trimAfterCut = true,
  } = options

  let slug = foldAccents ? text.normalize('NFKD').replace(COMBINING_MARKS, '') : text
  slug = slug.toLowerCase().replace(NON_SLUG_RUN, separator)
  if (trimSeparators) slug = slug.replace(EDGES[separator], '')
  if (dropLeadingNonLetters) slug = slug.replace(LEADING_NON_LETTERS, '')
  if (!slug) return fallback
  if (leadingLetter !== undefined && !STARTS_WITH_LETTER.test(slug)) slug = `${leadingLetter}${slug}`
  if (maxLength !== undefined && slug.length > maxLength) {
    slug = slug.slice(0, maxLength)
    if (trimAfterCut) slug = slug.replace(TAIL[separator], '')
  }
  return slug || fallback
}
