/**
 * qtap:// bare-URL linkification for markdown content.
 *
 * Upgrades surfaced literal qtap:// URIs to markdown link form while skipping
 * inline/fenced code spans and links already written, so its own output comes
 * back unchanged. Used by both client and server renderers so they stay in
 * lockstep.
 */

/** What is passed through untouched: fenced code, inline code, `[label](target)`. */
const UNTOUCHED_RE = /(```[\s\S]*?```|`[^`\n]*`|\[(?:\\.|[^[\]\\\n])*\]\([^)\n]*\))/g
const BARE_QTAP_URI_RE = /(?<!\]\()(?<!<)(qtap:\/\/[^\s<>()\]]+)/g
/** Marks that end a sentence, a quotation or an emphasis, not an address. */
const TRAILING_MARKS_RE = /[.,;:!?'"’”*_~]+$/
const SCHEME = 'qtap://'

function linkOf(match: string): string {
  const uri = match.replace(TRAILING_MARKS_RE, '')
  return uri.length > SCHEME.length ? `[${uri}](${uri})${match.slice(uri.length)}` : match
}

export function linkifyBareQtapUris(text: string): string {
  return text
    .split(UNTOUCHED_RE)
    // The split captures what is untouched, so every odd piece is one.
    .map((segment, i) => (i % 2 === 1 ? segment : segment.replace(BARE_QTAP_URI_RE, linkOf)))
    .join('')
}
