'use client'

/**
 * DocumentPaneBinding — binds one open document to a {@link DocumentPane}.
 *
 * The multi-document hook addresses every operation by chat_documents row id;
 * this thin per-document wrapper closes those id-keyed methods over its own
 * document so the {@link DocumentPane} keeps its clean single-document prop
 * surface. Rendering one binding per open document (each with a stable `key`)
 * also gives every pane its own hook instance, so the bound callbacks stay
 * stable without a loop-of-hooks.
 *
 * @module app/salon/[id]/components/DocumentPaneBinding
 */

import { useCallback } from 'react'
import DocumentPane from '@/components/chat/DocumentPane'
import { DocumentViewerPane } from '@/components/chat/DocumentViewerPane'
import type { OpenDocEntry, DocumentMode, UseDocumentModeReturn } from '@/components/chat/hooks/useDocumentMode'
import type { ConflictChoice } from '@/lib/ui/document-mode/document-conflict'
import type { DocumentChangeOrigin } from '@/components/chat/hooks/document-saver'

interface DocumentPaneBindingProps {
  entry: OpenDocEntry
  mode: DocumentMode
  roleplayTemplateId?: string | null
  doc: UseDocumentModeReturn
}

export function DocumentPaneBinding({ entry, mode, roleplayTemplateId, doc }: DocumentPaneBindingProps) {
  const docId = entry.document.id

  const onContentChange = useCallback(
    (content: string, origin?: DocumentChangeOrigin) => doc.handleContentChange(docId, content, origin),
    [doc, docId],
  )
  const onResolveConflict = useCallback((choice: ConflictChoice) => doc.resolveConflict(docId, choice), [doc, docId])
  const onBlur = useCallback(() => doc.flushSave(docId), [doc, docId])
  const onTitleChange = useCallback((title: string) => doc.renameDocument(docId, title), [doc, docId])
  const onCloseDocument = useCallback(() => doc.closeDocument(docId), [doc, docId])
  const onDeleteDocument = useCallback(() => doc.deleteDocument(docId), [doc, docId])
  const onToggleFocusMode = useCallback(() => doc.toggleFocusMode(), [doc])
  const onFocusResolved = useCallback((pixelTop: number) => doc.setDocAttentionTop(docId, pixelTop), [doc, docId])
  const onFocusProcessed = useCallback(() => doc.clearDocFocusRequest(docId), [doc, docId])

  // A file shown read-only (an image, PDF, .docx…) gets the viewer, not the editor.
  if (entry.document.viewer) {
    return (
      <DocumentViewerPane
        displayTitle={entry.document.displayTitle}
        viewer={entry.document.viewer}
        onCloseDocument={onCloseDocument}
      />
    )
  }

  return (
    <DocumentPane
      document={entry.document}
      mode={mode}
      isDirty={entry.isDirty}
      isSaving={entry.isSaving}
      inConflict={entry.inConflict}
      onResolveConflict={onResolveConflict}
      contentVersion={entry.contentVersion}
      roleplayTemplateId={roleplayTemplateId}
      attentionTop={entry.attentionTop}
      baselineContent={doc.getBaselineContent(docId)}
      getScrollPosition={doc.getScrollPosition}
      setScrollPosition={doc.setScrollPosition}
      onContentChange={onContentChange}
      onBlur={onBlur}
      onFlushSave={onBlur}
      onTitleChange={onTitleChange}
      onToggleFocusMode={onToggleFocusMode}
      onCloseDocument={onCloseDocument}
      onDeleteDocument={onDeleteDocument}
      focusRequest={entry.focusRequest}
      onFocusResolved={onFocusResolved}
      onFocusProcessed={onFocusProcessed}
    />
  )
}
