'use client'

/**
 * DiagramFileView — a diagram file (`.svg`, `.mmd`, `.dot`, …) shown read-only:
 * its source drawn by the engine its name names, through the diagram door
 * (`DiagramFile`), with the drawing's own toolbar for viewing and copying the
 * source (#768). The Scriptorium's preview and Document Mode's view-only pane
 * use it; editing is Document Mode's diagram editor.
 *
 * Diagrams are drawn in the Clean style: a file has no authoring character to
 * take a style from. Loaded lazily, so the drawing engines stay out of a
 * host's own chunk.
 */

import { DiagramFile } from '@/components/chat/diagrams/DiagramFence'

interface DiagramFileViewProps {
  /** The file's path or name; its extension picks the engine. */
  path: string
  /** The file's source text, once loaded. */
  content: string | null
  isLoading: boolean
  error: string | null
}

export default function DiagramFileView({ path, content, isLoading, error }: DiagramFileViewProps) {
  if (isLoading) {
    return <div className="qt-diagram-file-status qt-diagram-file-status--loading">Unrolling the diagram…</div>
  }
  if (error) {
    return <div className="qt-diagram-file-status qt-text-destructive" role="alert">{error}</div>
  }
  if (content === null || content.trim() === '') {
    return <div className="qt-diagram-file-status">This diagram is a blank sheet as yet.</div>
  }
  return (
    <div className="qt-diagram-file-view">
      <DiagramFile path={path} source={content} style="clean" />
    </div>
  )
}
