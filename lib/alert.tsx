import type { ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { AlertDialog } from '@/components/alert-dialog'
import { PromptDialog } from '@/components/prompt-dialog'
import { imperativeDialogContainer } from '@/components/ui/dialog-routing'
import { DialogTargetContext } from '@/components/workspace/pane-dialog-layer'

import type { ConfirmOptions } from '@/lib/ui/confirm'

// The confirmation's types live in `lib/ui/confirm.ts`, shared with the
// Angular app (5.0 port, phase A4).
export type { ConfirmFn, ConfirmOptions, ConfirmTone } from '@/lib/ui/confirm'

/**
 * Mount one dialog in its own React root on the body, and resolve with what it
 * closes with. The dialog components are BaseModals: the shell draws the
 * backdrop and portals it — inside the workspace into the dialog host of the
 * pane that asked (the `origin`, else the focused element's pane, else the
 * focused pane; #645), elsewhere to the body — so each call mounts one root
 * and nothing else. A pane's host can go while the dialog is up (the split
 * closes): the dialog then closes with `dismissed`, its Cancel answer, so
 * the caller is never left waiting.
 */
function mountDialog<T>(
  role: string,
  render: (close: (value: T) => void) => ReactElement,
  dismissed: T,
  origin?: Element | null,
): Promise<T> {
  return new Promise((resolve) => {
    // Read before anything mounts: the dialog takes focus once it is drawn.
    const target = { container: imperativeDialogContainer(origin) }
    const container = document.createElement('div')
    container.setAttribute('role', role)
    document.body.appendChild(container)

    const root = createRoot(container)

    let closed = false
    let watcher: MutationObserver | null = null
    const close = (value: T) => {
      if (closed) return
      closed = true
      watcher?.disconnect()
      root.unmount()
      if (container.parentNode) {
        container.parentNode.removeChild(container)
      }
      resolve(value)
    }

    const host = target.container
    if (host && typeof MutationObserver !== 'undefined') {
      watcher = new MutationObserver(() => {
        if (!host.isConnected) close(dismissed)
      })
      watcher.observe(document.body, { childList: true, subtree: true })
    }

    root.render(<DialogTargetContext.Provider value={target}>{render(close)}</DialogTargetContext.Provider>)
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
  ), undefined)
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
  const { body, confirmLabel, cancelLabel = 'Cancel', tone = 'default', origin } = messageOrOptions
  return mountDialog<boolean>('alert-dialog-content', (close) => (
    <AlertDialog
      message={body}
      onClose={(label) => close(label === confirmLabel)}
      confirmLabel={confirmLabel}
      cancelLabel={cancelLabel}
      tone={tone}
      showCopy={false}
    />
  ), false, origin)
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
  ), undefined)
}
