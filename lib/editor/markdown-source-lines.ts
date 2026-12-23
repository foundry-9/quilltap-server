/**
 * Where a source line of a Markdown document sits in Document Mode's rich
 * editor. Shared by the React and the Angular pane, each of which passes the
 * nodes and importer its editor uses.
 *
 * @module lib/editor/markdown-source-lines
 */

import { createEditor, $getRoot, type Klass, type LexicalEditor, type LexicalNode } from 'lexical'

/** How many lines a frontmatter block (`---` … `---\n`) occupies; 0 for none. */
export function frontmatterLineCount(rawBlock: string | null): number {
  if (!rawBlock) return 0
  let lines = 0
  for (let i = rawBlock.indexOf('\n'); i !== -1; i = rawBlock.indexOf('\n', i + 1)) lines++
  // A block that ends the file without a trailing newline still fills its last line.
  return rawBlock.endsWith('\n') ? lines : lines + 1
}

/**
 * The 0-based index of the top-level block that 1-based `bodyLine` of
 * `markdown` imports into. A line before the first (frontmatter, or 0) is
 * block 0; a line past the end is the last block. `nodes` and `$importMarkdown`
 * are the pane's own, so the count is the pane's.
 */
export function blockIndexForLine(
  markdown: string,
  bodyLine: number,
  nodes: ReadonlyArray<Klass<LexicalNode>>,
  $importMarkdown: (editor: LexicalEditor, markdown: string) => void,
): number {
  if (!Number.isFinite(bodyLine) || bodyLine <= 1) return 0
  const prefix = markdown.split('\n').slice(0, Math.floor(bodyLine)).join('\n')

  const editor = createEditor({
    namespace: 'DocumentSourceLines',
    nodes: [...nodes],
    onError: (error: Error) => {
      console.warn('[markdown-source-lines] Import failed', { message: error.message })
    },
  })
  let count = 0
  editor.update(() => {
    $getRoot().clear()
    $importMarkdown(editor, prefix)
  }, { discrete: true })
  editor.getEditorState().read(() => {
    count = $getRoot().getChildrenSize()
  })
  return Math.max(0, count - 1)
}
