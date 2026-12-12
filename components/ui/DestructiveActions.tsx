'use client'

/**
 * The footer of every destructive confirmation: Cancel, focused when the
 * dialog opens, and a red button that names what it does ("Delete chat",
 * "Discard changes"). `AlertDialog` draws it for `showConfirmation({ tone:
 * 'danger' })`, and the bespoke delete dialogs draw it in their own
 * `BaseModal` footers, so every "this click deletes" looks and behaves alike.
 *
 * The verb is plain (owner decision 15); the dialog's body text carries the
 * house voice.
 *
 * @module components/ui/DestructiveActions
 */

export interface DestructiveActionsProps {
  /** The plain verb (+ noun) on the red button. Never "Confirm" or "OK". */
  confirmLabel: string
  onConfirm: () => void
  onCancel: () => void
  /** Defaults to "Cancel". */
  cancelLabel?: string
  /** The action is under way: both buttons are disabled and the verb says so. */
  busy?: boolean
  /** Shown on the red button while `busy`; the verb itself when absent. */
  busyLabel?: string
  /** Hold the red button back (a typed-word step not yet satisfied). */
  confirmDisabled?: boolean
  /**
   * Cancel takes focus when the footer mounts. A typed-word step turns this
   * off so its own field keeps focus; the red button stays disabled until the
   * word is typed, so Enter still cannot delete by accident.
   */
  focusCancel?: boolean
}

export function DestructiveActions({
  confirmLabel,
  onConfirm,
  onCancel,
  cancelLabel = 'Cancel',
  busy = false,
  busyLabel,
  confirmDisabled = false,
  focusCancel = true,
}: DestructiveActionsProps) {
  return (
    <div className="flex gap-3 justify-end">
      <button
        type="button"
        onClick={onCancel}
        disabled={busy}
        className="qt-button-secondary"
        // Cancel takes focus on open, so Enter never deletes by accident.
        // `data-autofocus` lets useDialogFocus put it back there if React's
        // one-shot autoFocus ran before the dialog was attached.
        autoFocus={focusCancel}
        data-autofocus={focusCancel ? '' : undefined}
      >
        {cancelLabel}
      </button>
      <button
        type="button"
        onClick={onConfirm}
        disabled={busy || confirmDisabled}
        aria-busy={busy || undefined}
        className="qt-button-destructive"
      >
        {busy && busyLabel ? busyLabel : confirmLabel}
      </button>
    </div>
  )
}

export default DestructiveActions
