/**
 * Markdown transformer for `#` document references.
 *
 * `#[path as shown](qtap://Store/path)` ⇄ `DocumentReferenceNode`. The form
 * itself — the pattern, the two escapes in the bracketed text, the rule that
 * the address travels verbatim — belongs to `lib/chat/parse-doc-references.ts`,
 * which the Salon turn also reads on send; this file only adapts it to Lexical.
 *
 * It must sit BEFORE `LINK` in the transformer list. Both match the same span
 * (`LINK` from the `[`, one character in), and Lexical keeps the first
 * transformer unless a later one starts strictly earlier — so behind `LINK`,
 * a reference would import as a `#` and a link.
 *
 * @module components/chat/lexical/transformers/doc-reference-transformer
 */

import type { TextMatchTransformer } from '@lexical/markdown'

import {
  DOC_REFERENCE_PATTERN_SOURCE,
  formatDocReference,
  unescapeDocReferenceDisplay,
} from '@/lib/chat/parse-doc-references'
import {
  $createDocumentReferenceNode,
  $isDocumentReferenceNode,
  DocumentReferenceNode,
} from '../nodes/DocumentReferenceNode'

export const DOC_REFERENCE_TRANSFORMER: TextMatchTransformer = {
  dependencies: [DocumentReferenceNode],
  type: 'text-match',

  export: (node) => {
    if (!$isDocumentReferenceNode(node)) return null
    return formatDocReference({ uri: node.getUri(), displayName: node.getDisplayName() })
  },

  importRegExp: new RegExp(DOC_REFERENCE_PATTERN_SOURCE),
  // Typed out by hand (or pasted a character at a time), the closing `)`
  // turns the text into a chip.
  regExp: new RegExp(`${DOC_REFERENCE_PATTERN_SOURCE}$`),
  trigger: ')',

  replace: (textNode, match) => {
    const reference = $createDocumentReferenceNode({
      // Markdown carries the address and the name; the store id and path are
      // only known to a chip made from the menu.
      mountPointId: '',
      path: '',
      uri: match[2],
      displayName: unescapeDocReferenceDisplay(match[1]),
    })
    textNode.replace(reference)
  },
}
