'use client'

import { BaseModal, ModalTitle } from '@/components/ui/BaseModal'
import { DestructiveActions } from '@/components/ui/DestructiveActions'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import type { ConfirmTone } from '@/lib/alert'

interface AlertDialogProps {
  message: string
  /** Called with the pressed button's label; with nothing on Escape or the backdrop. */
  onClose: (buttonLabel?: string) => void
  /** Plain buttons, last one primary. Ignored when `confirmLabel` is given. */
  buttons?: string[]
  showCopy?: boolean
  /**
   * A confirmation that names its own buttons: Cancel (`cancelLabel`) and
   * this verb. `onClose` receives the pressed label.
   */
  confirmLabel?: string
  /** Defaults to "Cancel". Only with `confirmLabel`. */
  cancelLabel?: string
  /** `danger` draws the verb red with Cancel focused (`DestructiveActions`). Only with `confirmLabel`. */
  tone?: ConfirmTone
}

export function AlertDialog({
  message,
  onClose,
  buttons,
  showCopy = true,
  confirmLabel,
  cancelLabel = 'Cancel',
  tone = 'default',
}: AlertDialogProps) {
  const { copy } = useCopyToClipboard()
  const handleCopy = () => copy(message)

  // A named confirmation draws Cancel and its verb; otherwise the given
  // buttons, or a single Close.
  const dialogButtons = confirmLabel
    ? [cancelLabel, confirmLabel]
    : buttons && buttons.length > 0 ? buttons : ['Close']
  const danger = confirmLabel !== undefined && tone === 'danger'

  const getButtonStyle = (index: number, total: number) => {
    // Last button is primary (blue), others are secondary (gray)
    const isLast = index === total - 1
    return isLast ? 'qt-button qt-button-primary' : 'qt-button qt-button-secondary'
  }

  return (
    <BaseModal
      isOpen
      onClose={() => onClose()}
      role="alertdialog"
      headerless
      className="p-6"
      bodyClassName="overflow-y-auto"
      // Raised to the lightbox layer: lib/alert.tsx summons it imperatively,
      // and a confirm asked from inside a lightbox (ImageModal, z-[100]) must
      // paint above it. Among other dialogs it is on top by DOM order anyway.
      overlayClassName="z-[100]"
    >
      <div className="qt-dialog-body qt-dialog-body-default !px-0 !py-0 mb-6">
        <ModalTitle className="text-sm font-normal qt-text whitespace-pre-wrap break-words">
          {message}
        </ModalTitle>
      </div>
      {danger ? (
        <DestructiveActions
          confirmLabel={confirmLabel}
          cancelLabel={cancelLabel}
          onConfirm={() => onClose(confirmLabel)}
          onCancel={() => onClose(cancelLabel)}
        />
      ) : (
        <div className="flex gap-3 justify-end">
          {showCopy && (
            <button
              onClick={handleCopy}
              className="qt-copy-button"
            >
              📋 Copy
            </button>
          )}
          {dialogButtons.map((buttonLabel, index) => (
            <button
              key={buttonLabel}
              onClick={() => onClose(buttonLabel)}
              className={getButtonStyle(index, dialogButtons.length)}
            >
              {buttonLabel}
            </button>
          ))}
        </div>
      )}
    </BaseModal>
  )
}
