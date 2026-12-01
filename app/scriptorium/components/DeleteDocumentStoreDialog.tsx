'use client'

/**
 * Delete Document Store Dialog
 *
 * Confirmation dialog for deleting a document store.
 */

import { BaseModal, ModalTitle } from '@/components/ui/BaseModal'

interface DeleteDocumentStoreDialogProps {
  open: boolean
  onClose: () => void
  onConfirm: () => void
  /**
   * True for a database-backed store, whose content lives only in the store:
   * deleting it removes the only copy. A filesystem or Obsidian store mirrors
   * a folder, which the deletion leaves alone.
   */
  isDatabaseBacked?: boolean
}

export function DeleteDocumentStoreDialog({ open, onClose, onConfirm, isDatabaseBacked = false }: DeleteDocumentStoreDialogProps) {
  if (!open) return null

  return (
    <BaseModal
      isOpen={open}
      onClose={onClose}
      role="alertdialog"
      headerless
      maxWidth="md"
      className="p-6"
      bodyClassName="overflow-y-auto"
     
    >
      <ModalTitle className="qt-dialog-title mb-4">Delete Document Store</ModalTitle>
      <p className="mb-4 qt-text-small">
        Are you sure you want to delete this document store? All indexed files, text chunks, and embeddings will be permanently removed.{' '}
        {isDatabaseBacked
          ? 'This store keeps its documents inside Quilltap and nowhere else, so deleting it destroys the only copy of them.'
          : 'The original files on disk will not be affected.'}
      </p>
      <div className="flex gap-2 justify-end">
        <button
          type="button"
          onClick={onClose}
          className="qt-button-secondary"
        >
          Cancel
        </button>
        <button
          onClick={onConfirm}
          className="qt-button-destructive"
        >
          Delete
        </button>
      </div>
    </BaseModal>
  )
}
