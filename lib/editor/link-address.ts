/**
 * The address a link is drawn with in the editor.
 *
 * A link's `href` on screen is not always the address in the Markdown: the
 * editor draws what Lexical's `LinkNode.sanitizeUrl` draws, so that both
 * editors draw the same anchor for the same document. The Markdown keeps the
 * address as it was written; only the drawn element is given this.
 */

import { formatUrl } from '@lexical/link'

/** `SUPPORTED_URL_PROTOCOLS` in `@lexical/link`. */
const DRAWN_PROTOCOLS = new Set(['http:', 'https:', 'mailto:', 'sms:', 'tel:'])

const BLANK = 'about:blank'

/** `LinkNode.sanitizeUrl`. */
export function drawnLinkAddress(address: string): string {
  const formatted = formatUrl(address)
  try {
    const parsed = new URL(formatUrl(formatted))
    if (!DRAWN_PROTOCOLS.has(parsed.protocol)) return BLANK
  } catch {
    // Not parseable: read the scheme from the address as written, less the
    // characters a browser ignores when it resolves one.
    // eslint-disable-next-line no-control-regex
    const bare = address.replace(/[\u0000-\u001F\u007F\s]/g, '')
    const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(bare)
    if (scheme && !DRAWN_PROTOCOLS.has(`${scheme[1].toLowerCase()}:`)) return BLANK
  }
  return formatted
}
