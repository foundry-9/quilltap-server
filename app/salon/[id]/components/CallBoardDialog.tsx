'use client'

import type { ReactNode } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'

/**
 * The wide dialog a Call Board entry opens when its content needs more room
 * than the column has: an Ariel terminal, or a Librarian change with its
 * diff. One wrapper for both, so they open, size and close the same way.
 * It is a `BaseModal`, so it covers the Salon's own pane (`useDialogPlacement`)
 * and is mounted only while open.
 */
export function CallBoardDialog({
  isOpen,
  onClose,
  title,
  headerActions,
  children,
}: {
  isOpen: boolean
  onClose: () => void
  title: ReactNode
  /** Controls beside the title (the terminal's pop-out and kill). */
  headerActions?: ReactNode
  children: ReactNode
}) {
  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      headerActions={headerActions}
      maxWidth="wide"
      className="qt-call-board-dialog"
      // The default body classes keep a long diff scrolling inside the dialog.
      bodyClassName="qt-dialog-body-default flex-1 overflow-y-auto qt-call-board-dialog-body"
      // A terminal keeps Escape for the shell, so the dialog needs a visible way out.
      showCloseButton
      dirty={false}
    >
      {children}
    </BaseModal>
  )
}
