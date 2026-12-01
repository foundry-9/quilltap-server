/**
 * Document references — the Markdown form (pure logic).
 *
 * A reference is `#[path as shown](qtap://Store/path)`: a `#`, the path the
 * operator saw in brackets, and the document's published address as the link
 * target. The composer's chip (`DocumentReferenceNode`) serialises to it, the
 * Markdown transformer reads it back, and the Salon turn pulls the pairs out of
 * the operator's message (`doc-references-section.ts`). All three use this file,
 * so the form is written down once.
 *
 * Two rules keep a round trip byte-for-byte:
 *
 * - **The bracketed text escapes only `]` and `\`** (as `\]` and `\\`). A lone
 *   backslash before anything else is not a reference at all, so every string
 *   that parses is one {@link formatDocReference} would have written.
 * - **The address is carried verbatim.** It may not contain `)` or whitespace —
 *   the composer encodes parentheses once, when the chip is made
 *   ({@link encodeDocReferenceUri}) — and nothing re-encodes it afterwards.
 *
 * No imports: client and server both load this.
 *
 * @module lib/chat/parse-doc-references
 */

/** The bracketed text: any character but `]` and `\`, or one of the two escapes. */
const DISPLAY_SOURCE = String.raw`((?:\\[\]\\]|[^\]\\\n])+)`

/** The address: a `qtap://` URI with no `)` and no whitespace. */
const URI_SOURCE = String.raw`(qtap:\/\/[^)\s]+)`

/** `#[display](qtap://…)` — group 1 the escaped display text, group 2 the address. */
export const DOC_REFERENCE_PATTERN_SOURCE = String.raw`#\[${DISPLAY_SOURCE}\]\(${URI_SOURCE}\)`

/** One reference as the operator's message carries it. */
export interface DocReference {
  /** The `qtap://` address, exactly as written. */
  uri: string
  /** The bracketed text, unescaped — the path as the operator saw it. */
  displayName: string
}

/** A fresh, stateless matcher for the first reference in a string. */
export function docReferencePattern(flags = ''): RegExp {
  return new RegExp(DOC_REFERENCE_PATTERN_SOURCE, flags)
}

/** Escape the bracketed text: `\` → `\\`, `]` → `\]`. */
export function escapeDocReferenceDisplay(displayName: string): string {
  return displayName.replace(/[\\\]]/g, (ch) => `\\${ch}`)
}

/** The inverse of {@link escapeDocReferenceDisplay}. */
export function unescapeDocReferenceDisplay(escaped: string): string {
  return escaped.replace(/\\([\]\\])/g, '$1')
}

/**
 * Make an address safe to sit inside `(...)`: parentheses are percent-encoded
 * (`encodeURIComponent` leaves them bare, and a `)` would end the link early),
 * and whitespace too, which a published address never carries but a
 * hand-written one might. Idempotent; the `qtap://` codec decodes the result
 * to the same path.
 */
export function encodeDocReferenceUri(uri: string): string {
  return uri
    .replace(/\(/g, '%28')
    .replace(/\)/g, '%29')
    .replace(/\s/g, (ch) => encodeURIComponent(ch))
}

/**
 * The display text a chip may carry: line breaks become spaces (a reference
 * lives on one line) and an empty name falls back to the address.
 */
export function normalizeDocReferenceDisplay(displayName: string, uri: string): string {
  const flat = displayName.replace(/\s*\n\s*/g, ' ').trim()
  return flat.length > 0 ? flat : uri
}

/** Write one reference. `uri` is used as given — see the module note. */
export function formatDocReference(reference: DocReference): string {
  return `#[${escapeDocReferenceDisplay(reference.displayName)}](${reference.uri})`
}

/**
 * Every reference in `text`, in order, one per address (the first display text
 * wins when an address is written twice).
 */
export function parseDocReferences(text: string | null | undefined): DocReference[] {
  if (!text || !text.includes('#[')) return []

  const references: DocReference[] = []
  const seen = new Set<string>()
  for (const match of text.matchAll(docReferencePattern('g'))) {
    const uri = match[2]
    if (seen.has(uri)) continue
    seen.add(uri)
    references.push({ uri, displayName: unescapeDocReferenceDisplay(match[1]) })
  }
  return references
}
