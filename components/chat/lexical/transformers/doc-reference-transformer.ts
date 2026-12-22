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

import { createDocReferenceTransformer } from '@/lib/editor/lexical/doc-reference'
import { $createDocumentReferenceNode, DocumentReferenceNode } from '../nodes/DocumentReferenceNode'

// The transformer itself lives in `lib/editor/lexical/doc-reference.ts`, where
// the Angular editor's Markdown codec binds it to its own node (5.0 port, A7).
export const DOC_REFERENCE_TRANSFORMER: TextMatchTransformer = createDocReferenceTransformer(
  DocumentReferenceNode,
  $createDocumentReferenceNode,
)
