/**
 * Where a source line of a Markdown document sits in Document Mode's rich
 * editor.
 *
 * `doc_focus` names a 1-based line of the file, the same line the JSON / CSS
 * code editor reveals. The Markdown pane has no lines, only top-level blocks,
 * and blocks do not map one-to-one onto lines: a list, a quote, a fenced code
 * block or a table spans several (#309). Rather than re-derive Lexical's
 * import rules, the lines up to the target are imported into a throwaway
 * editor with the pane's own nodes and importer; the last block that import
 * makes is the one the target line belongs to, because a line that continues
 * a list or a code block lands in the block already open.
 *
 * @module components/chat/markdown-source-lines
 */

import type { Klass, LexicalNode } from 'lexical'
import { COMPOSER_NODES } from '@/components/chat/lexical/nodes'
import { $importComposerMarkdown } from '@/components/chat/lexical/plugins/MarkdownBridgePlugin'
import { blockIndexForLine } from '@/lib/editor/markdown-source-lines'

export { frontmatterLineCount } from '@/lib/editor/markdown-source-lines'

/**
 * The nodes Document Mode's Markdown editor registers: the shared rich-text
 * set, so Markdown written in the composer parses here too.
 */
export const DOCUMENT_EDITOR_NODES: ReadonlyArray<Klass<LexicalNode>> = COMPOSER_NODES

/**
 * The 0-based index of the top-level block that 1-based `bodyLine` of
 * `markdown` imports into (`blockIndexForLine`), by the pane's own nodes and
 * importer.
 */
export function markdownBlockIndexForLine(markdown: string, bodyLine: number): number {
  return blockIndexForLine(markdown, bodyLine, DOCUMENT_EDITOR_NODES, $importComposerMarkdown)
}
