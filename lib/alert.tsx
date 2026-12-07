import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertDialog } from '@/components/alert-dialog'
import { PromptDialog } from '@/components/prompt-dialog'

/** `danger` draws the confirm button red with Cancel focused (`DestructiveActions`). */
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
}

/** What a component that asks for a confirmation is handed: the options form only, so every ask carries a label. */
export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>

/**
 * Mount one dialog in its own React root on the body, and resolve with what it
 * closes with. The dialog components are BaseModals: the shell draws the
 * backdrop and portals it to the body, so each call mounts one root and
 * nothing else.
 */
function mountDialog<T>(role: string, render: (close: (value: T) => void) => ReactElement): Promise<T> {
  return new Promise((resolve) => {
    const container = document.createElement('div')
    container.setAttribute('role', role)
    document.body.appendChild(container)

    const root = createRoot(container)

    const close = (value: T) => {
      root.unmount()
      if (container.parentNode) {
        container.parentNode.removeChild(container)
      }
      resolve(value)
    }

    root.render(render(close))
  })
}

/**
 * Shows a styled alert dialog with the given message.
 * This is a replacement for the native browser alert() function.
 *
 * @param message - The message to display in the dialog
 * @param buttons - Optional array of button labels. If not provided, defaults to ['Close']
 * @returns A promise that resolves with the clicked button label when the dialog is closed
 */
export function showAlert(message: string, buttons?: string[]): Promise<string | undefined> {
  return mountDialog<string | undefined>('alert-dialog-content', (close) => (
    <AlertDialog
      message={message}
      onClose={close}
      buttons={buttons}
      showCopy={!buttons || buttons.length === 0}
    />
  ))
}

/**
 * Shows a confirmation dialog. Resolves true only when the confirm button is
 * pressed; Escape, the backdrop and Cancel resolve false.
 *
 * The string form draws Cancel and Confirm, for non-destructive asks. The
 * options form names the confirm button, and with `tone: 'danger'` draws it
 * red with Cancel focused.
 *
 * @param messageOrOptions - The message, or the body and the button labels
 * @returns A promise that resolves to true if confirmed, false if cancelled
 */
export function showConfirmation(message: string): Promise<boolean>
export function showConfirmation(options: ConfirmOptions): Promise<boolean>
export function showConfirmation(messageOrOptions: string | ConfirmOptions): Promise<boolean> {
  if (typeof messageOrOptions === 'string') {
    return showAlert(messageOrOptions, ['Cancel', 'Confirm']).then((result) => result === 'Confirm')
  }
  const { body, confirmLabel, cancelLabel = 'Cancel', tone = 'default' } = messageOrOptions
  return mountDialog<boolean>('alert-dialog-content', (close) => (
    <AlertDialog
      message={body}
      onClose={(label) => close(label === confirmLabel)}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      tone={tone}
      showCopy={false}
    />
  ))
}

/**
 * Shows a styled prompt dialog with a text input.
 * This is a replacement for the native browser prompt() function.
 *
 * @param message - The message to display above the input
 * @param defaultValue - Optional initial value for the input
 * @returns A promise that resolves to the entered string when confirmed,
 *          or `undefined` if the user cancels (Escape, overlay click, or
 *          the Cancel button).
 */
export function showPrompt(message: string, defaultValue?: string): Promise<string | undefined> {
  return mountDialog<string | undefined>('prompt-dialog-content', (close) => (
    <PromptDialog message={message} defaultValue={defaultValue} onClose={close} />
  ))
}
