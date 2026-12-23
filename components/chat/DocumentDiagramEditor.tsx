'use client'

/**
 * DocumentDiagramEditor — Document Mode's editor for a diagram file (`.svg`,
 * `.mmd`, `.dot`, …; #768): the drawing above, the source below in a plain
 * textarea, which keeps only LF: the first edit of a CRLF file writes it back
 * with LF, as the plain editor's does.
 *
 * The drawing follows the source a moment after typing stops, so a half-typed
 * line does not flash the "could not be drawn" note at every key. It is drawn
 * through the diagram door (`DiagramFile`), loaded lazily so the drawing
 * engines stay out of the editor's chunk, in the Clean style (a file has no
 * authoring character to take a style from). A change from outside — a
 * character's `doc_str_replace` — arrives as new `content` and redraws.
 *
 * @module components/chat/DocumentDiagramEditor
 */

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'

const DiagramFile = dynamic(
  () => import('@/components/chat/diagrams/DiagramFence').then((m) => m.DiagramFile),
  {
    ssr: false,
    loading: () => <div className="qt-diagram-file-status qt-diagram-file-status--loading">Unrolling the diagram…</div>,
  },
)

/** How long typing must pause before the drawing catches up with the source. */
export const DIAGRAM_REDRAW_DELAY_MS = 600

interface DocumentDiagramEditorProps {
  /** The file's path; its extension picks the engine. */
  filePath: string
  content: string
  onContentChange: (content: string) => void
  onBlur: () => void
  onScroll: () => void
  textareaRef?: React.RefObject<HTMLTextAreaElement | null>
  scrollContainerRef: React.RefObject<HTMLDivElement | null>
}

export default function DocumentDiagramEditor({
  filePath,
  content,
  onContentChange,
  onBlur,
  onScroll,
  textareaRef,
  scrollContainerRef,
}: DocumentDiagramEditorProps) {
  const [drawnSource, setDrawnSource] = useState(content)

  useEffect(() => {
    if (content === drawnSource) return
    const timer = setTimeout(() => setDrawnSource(content), DIAGRAM_REDRAW_DELAY_MS)
    return () => clearTimeout(timer)
  }, [content, drawnSource])

  return (
    <div className="qt-doc-diagram-editor" onBlur={onBlur}>
      <div className="qt-doc-diagram-drawing" role="region" aria-label="Diagram drawing">
        {drawnSource.trim() === '' ? (
          <div className="qt-diagram-file-status">
            A blank sheet. Write the diagram&apos;s source below and the drawing appears here.
          </div>
        ) : (
          <DiagramFile path={filePath} source={drawnSource} style="clean" />
        )}
      </div>
      <div ref={scrollContainerRef} className="qt-doc-diagram-source" onScroll={onScroll}>
        <textarea
          aria-label="Diagram source"
          ref={textareaRef}
          className="qt-doc-diagram-source-input"
          value={content}
          onChange={(e) => onContentChange(e.target.value)}
          spellCheck={false}
        />
      </div>
    </div>
  )
}
