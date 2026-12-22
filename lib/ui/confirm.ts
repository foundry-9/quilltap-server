/**
 * What a confirmation is asked with. One copy for the React helpers
 * (`lib/alert.tsx`) and the Angular dialog service
 * (`web/src/app/ui/dialog.service.ts`, 5.0 port, phase A4).
 *
 * @module lib/ui/confirm
 */

/** `danger` draws the confirm button red with Cancel focused (the destructive-actions footer). */
export type ConfirmTone = 'default' | 'danger'

/**
 * A confirmation that names its own buttons. Every destructive ask uses this
 * form with `tone: 'danger'`: the button says what happens, and Cancel holds
 * focus.
 */
export interface ConfirmOptions {
  /** What happens, in the house voice. */
  body: string
  /** The plain verb (+ noun) on the confirm button: "Delete chat". Never "Confirm" or "OK". */
  confirmLabel: string
  /** Defaults to "Cancel". */
  cancelLabel?: string
  /** Defaults to `'default'`. */
  tone?: ConfirmTone
  /**
   * The element asking, when it is not the one holding focus (a dialog's own
   * discard question). Inside the workspace the confirmation covers that
   * element's pane (#645).
   */
  origin?: Element | null
}

/** What a component that asks for a confirmation is handed: the options form only, so every ask carries a label. */
export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>
