/**
 * Document Mode's change markers: which of a document's blocks differ from the
 * text last saved, and where each block sits, for the gutter. Shared by the
 * React and the Angular pane; no framework.
 *
 * The baseline is block text (`readBlockTexts`), not Markdown, so both sides
 * of the diff use one representation. The changed set comes from a proper line
 * diff (Myers shortest-edit script), not a positional comparison, so a block
 * inserted or removed near the top does not mark every block below it.
 *
 * @module lib/editor/lexical/plugins/document-change-tracker
 */

import { $getRoot, type EditorState, type LexicalEditor } from 'lexical'

import { changedBlockIndices } from '@/lib/doc-edit/line-diff'

export interface LinePosition {
  /** Block index (0-based) */
  index: number
  /** Top offset in pixels relative to the scroll container's content */
  top: number
  /** Height of the block element in pixels */
  height: number
}

export interface DocumentChangeTrackerOptions {
  /** The block texts of the saved document. */
  getBaselineTexts: () => string[]
  /** Called with the set of changed block indices */
  onChangedLines: (lines: Set<number>) => void
  /** Called with measured positions of each block element */
  onLinePositions: (positions: LinePosition[], totalHeight: number) => void
}

/**
 * Read the block text contents of a Lexical editor state.
 */
export function readBlockTexts(editorState: EditorState): string[] {
  let blockTexts: string[] = []
  editorState.read(() => {
    const root = $getRoot()
    blockTexts = root.getChildren().map((node) => node.getTextContent())
  })
  return blockTexts
}

/** Tracks changed blocks and their positions, a moment after each update. Returns the unregister. */
export function registerDocumentChangeTracker(
  editor: LexicalEditor,
  { getBaselineTexts, onChangedLines, onLinePositions }: DocumentChangeTrackerOptions,
): () => void {
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  const unregister = editor.registerUpdateListener(({ editorState }) => {
    // Clear any pending debounce
    if (debounceTimer) {
      clearTimeout(debounceTimer)
    }

    debounceTimer = setTimeout(() => {
      const blockTexts = readBlockTexts(editorState)

      const baselineTexts = getBaselineTexts()

      // Diff the current blocks against the baseline with a real line diff, so
      // only blocks that are genuinely new or modified are marked — a block
      // inserted or removed above no longer shifts everything below into the
      // changed set.
      const changedSet = changedBlockIndices(baselineTexts, blockTexts)

      onChangedLines(changedSet)

      // Measure DOM positions after the read, using rAF to ensure DOM is up to date.
      // Positions are computed relative to the root element's top so they align
      // with the gutter (a sibling in the same scroll container).
      requestAnimationFrame(() => {
        const rootElement = editor.getRootElement()
        if (!rootElement) {
          return
        }

        const rootRect = rootElement.getBoundingClientRect()
        const children = Array.from(rootElement.children) as HTMLElement[]
        const positions: LinePosition[] = children.map((child, index) => {
          const childRect = child.getBoundingClientRect()
          return {
            index,
            top: childRect.top - rootRect.top + rootElement.scrollTop,
            height: childRect.height,
          }
        })

        const totalHeight = rootElement.scrollHeight

        onLinePositions(positions, totalHeight)
      })
    }, 300)
  })

  return () => {
    unregister()
    if (debounceTimer) {
      clearTimeout(debounceTimer)
    }
  }
}
