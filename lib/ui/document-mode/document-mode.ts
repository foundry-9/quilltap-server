/**
 * What Document Mode's two front ends share about an open document: its
 * shape, the entry a chat keeps for each one, and the words shown when an
 * open, a close or a rename does not go through. No framework.
 *
 * @module lib/ui/document-mode/document-mode
 */

import type { FocusRequest } from '@/lib/editor/lexical/plugins/document-focus'
import type { DocumentViewTarget } from '@/lib/folder-browser/document-actions'
import { apiErrorMessage } from '@/lib/query/fetcher'

export interface ActiveDocument {
  id: string
  filePath: string
  scope: 'project' | 'document_store' | 'general'
  /** The store, by id: what is sent back to read and write the document. */
  mountPoint?: string | null
  /** The name the store carries now, for the address shown in the pane. */
  mountPointName?: string | null
  displayTitle: string
  content: string
  mtime?: number
  /** Set for a file shown read-only (an image, PDF, .docx…); `content` is then empty. */
  viewer?: DocumentViewTarget
}

export type DocumentMode = 'normal' | 'split' | 'focus'

/**
 * A doc_focus instruction surfaced from the LLM tool result, carrying the
 * identity of the document it targets so the matching pane (and only that one)
 * reacts when several documents are open.
 */
export interface DocFocusTarget extends FocusRequest {
  chatDocumentId?: string
  filePath?: string
  scope?: string
  mountPoint?: string | null
}

/**
 * One open document plus its per-pane editor state. `document.id` is the
 * chat_documents row id and the stable key everything is addressed by.
 */
export interface OpenDocEntry {
  document: ActiveDocument
  isDirty: boolean
  isSaving: boolean
  /** Changed elsewhere over unsaved text: nothing is saved until the person chooses a version. */
  inConflict: boolean
  contentVersion: number
  attentionTop: number | null
  focusRequest: FocusRequest | null
}

export interface OpenDocumentParams {
  filePath?: string
  title?: string
  scope?: 'project' | 'document_store' | 'general'
  mountPoint?: string
  mode?: 'split' | 'focus'
  /**
   * For new blank documents (no filePath), the folder relative to the scope
   * root where the document should be created. Server picks an unused
   * "Untitled Document.md" name inside this folder.
   */
  targetFolder?: string
}

/** Toast shown when a close or rename is held because the store refused a save. */
export const UNSAVED_EDITS_MESSAGE =
  "The Librarian could not file your latest changes, so the document stays open with them intact. Do try again in a moment."

/** What a chat's `write-document` answers with. */
export interface DocumentWriteResponse {
  mtime?: number
  /** The Librarian's announcement, as the chat's messages carry it. */
  librarianMessage?: unknown
}

export function getDocumentModeState(
  source: Partial<{ documentMode: DocumentMode; dividerPosition: number }> | null | undefined,
): { mode: DocumentMode; dividerPosition: number } {
  return {
    mode: (source?.documentMode as DocumentMode) || 'normal',
    dividerPosition: source?.dividerPosition ?? 45,
  }
}

/**
 * Map an open-document error from the API into a single-line user-facing
 * message: the server's `{ error }` sentence, made friendlier for a missing
 * file.
 */
export function friendlyOpenDocumentError(
  error: unknown,
  filePath: string | undefined,
  title: string | undefined,
): string {
  const serverMessage = apiErrorMessage(error, 'Failed to open document')

  if (/^File not found/i.test(serverMessage)) {
    const target = filePath || title
    return target
      ? `Couldn't open "${target}" — file not found. It may have been deleted or renamed.`
      : "Couldn't open document — file not found."
  }
  return serverMessage || "Couldn't open document."
}

/** Which open document a doc_focus targets: by row id, then by path, then the focused one, then the last. */
export function resolveFocusTarget(
  docs: readonly OpenDocEntry[],
  target: DocFocusTarget,
  focusedDocId: string | null,
): string | null {
  if (target.chatDocumentId && docs.some(e => e.document.id === target.chatDocumentId)) {
    return target.chatDocumentId
  }
  if (target.filePath) {
    const match = docs.find(e =>
      e.document.filePath === target.filePath &&
      (target.scope === undefined || e.document.scope === target.scope) &&
      (target.mountPoint === undefined || (e.document.mountPoint ?? null) === (target.mountPoint ?? null)),
    )
    if (match) return match.document.id
  }
  return focusedDocId ?? (docs.length ? docs[docs.length - 1].document.id : null)
}
