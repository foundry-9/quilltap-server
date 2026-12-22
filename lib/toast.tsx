import { createRoot } from 'react-dom/client'
import { Icon } from '@/components/ui/icon'
import { FLOATING_LAYER_ATTR } from '@/components/ui/floating-layer'

import {
  createToastStore,
  typedToastOptions,
  type ToastOptions,
  type ToastType,
  type TypedToastOptions,
} from '@/lib/ui/toast-store'

// The list and its rules (durations, the hold, twins, ids, the cap) are
// `lib/ui/toast-store.ts`, shared with the Angular app (5.0 port, phase A4).
// This file draws the list into its own React root.
export {
  DEFAULT_TOAST_DURATIONS,
  MAX_VISIBLE_TOASTS,
  toastIdFor,
  type ToastAction,
  type ToastOptions,
  type ToastType,
  type TypedToastOptions,
} from '@/lib/ui/toast-store'

let toastContainer: HTMLDivElement | null = null
let toastRoot: ReturnType<typeof createRoot> | null = null
let firstRenderPending = false

const store = createToastStore(() => renderToasts())
const setHeld = store.setHeld

/** Creates the live region on first use; returns true when it was just made. */
function ensureContainer(): boolean {
  if (!toastContainer) {
    toastContainer = document.createElement('div')
    // Polite live region: screen readers announce each toast as it lands.
    toastContainer.setAttribute('role', 'status')
    toastContainer.setAttribute('aria-live', 'polite')
    toastContainer.setAttribute('data-toast-container', '')
    // A click on a toast's buttons is not a click outside the dialog beneath.
    toastContainer.setAttribute(FLOATING_LAYER_ATTR, '')
    toastContainer.style.position = 'fixed'
    toastContainer.style.bottom = '20px'
    toastContainer.style.right = '20px'
    // Above every dialog overlay (z-[60]–z-[101]) so a toast raised from inside a
    // modal is visible; below the full-screen startup gates at z-[9999].
    toastContainer.style.zIndex = '1000'
    toastContainer.style.pointerEvents = 'none'
    toastContainer.style.display = 'flex'
    toastContainer.style.flexDirection = 'column'
    toastContainer.style.gap = '10px'
    toastContainer.style.maxWidth = '400px'
    document.body.appendChild(toastContainer)
    toastRoot = createRoot(toastContainer)

    // Hover and focus are read at the document, so leaving the region is seen
    // even when the toast under the pointer or holding focus has just gone.
    const container = toastContainer
    document.addEventListener('mouseover', (event) => {
      setHeld({ hovered: container.contains(event.target as Node | null) })
    })
    document.addEventListener('focusin', (event) => {
      setHeld({ focused: container.contains(event.target as Node | null) })
    })
    document.addEventListener('focusout', (event) => {
      const next = (event as FocusEvent).relatedTarget as Node | null
      if (!next || !container.contains(next)) setHeld({ focused: false })
    })
    return true
  }
  return false
}

// Theme status colours: every bundle pairs each fill with a foreground at
// 4.5:1 or better, which the old fixed Tailwind palette did not.
function getToastStyles(type: ToastType) {
  switch (type) {
    case 'success':
      return 'qt-bg-success qt-text-success-foreground qt-border-success'
    case 'error':
      return 'qt-bg-destructive qt-text-destructive-foreground qt-border-destructive'
    case 'warning':
      return 'qt-bg-warning qt-text-warning-foreground qt-border-warning'
    case 'info':
    default:
      return 'qt-bg-info qt-text-info-foreground qt-border-info'
  }
}

function renderToasts() {
  if (!toastRoot || firstRenderPending) return

  toastRoot.render(
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {store.list().map((toast) => {
        const styles = getToastStyles(toast.type)
        const action = toast.action
        // Errors interrupt; everything else waits its turn in the polite region.
        return (
          <div
            key={toast.id}
            role={toast.type === 'error' ? 'alert' : undefined}
            data-toast-id={toast.id}
            className={`app-toast ${styles} border px-4 py-3 rounded-lg shadow-lg pointer-events-auto`}
            style={{
              animation: 'slideInUp 0.3s ease-out',
              display: 'flex',
              alignItems: 'flex-start',
              gap: '0.75rem',
            }}
          >
            <span style={{ flex: '1 1 auto', minWidth: 0 }}>{toast.message}</span>
            {action && (
              <button
                type="button"
                className="qt-toast-action"
                onClick={() => {
                  action.onClick()
                  dismissToast(toast.id)
                }}
              >
                {action.label}
              </button>
            )}
            <button
              type="button"
              className="qt-toast-close"
              aria-label="Dismiss"
              onClick={() => dismissToast(toast.id)}
            >
              <Icon name="close" className="w-4 h-4" />
            </button>
          </div>
        )
      })}
    </div>
  )
}

/**
 * Removes a toast now: the id `showToast` returned, or the stable id a caller
 * gave it (`ToastOptions.id`). Unknown or already-gone ids are ignored, so an
 * action may clear its error on every success without asking first.
 */
export function dismissToast(id: string): void {
  store.dismiss(id)
}

/**
 * Shows a toast in the bottom-right corner and returns its id.
 *
 * Success lasts 4 s, information 5 s, a warning 8 s, and an error stays until
 * dismissed; an explicit `duration` wins. Every toast has a close button, and
 * may carry one `action`. A toast with the same type and text as one already
 * showing restarts that one's timer instead of stacking. At most five show.
 * A toast given an `id` replaces the one showing under that id (and any
 * unkeyed twin of its own text), and takes the newest place.
 */
export function showToast(message: string, options: ToastOptions = {}): string {
  if (ensureContainer()) {
    // A live region only announces changes made after the screen reader has
    // seen it, so the very first toast waits a beat for the empty region to
    // register (WCAG 4.1.3) instead of arriving in the same tick.
    firstRenderPending = true
    setTimeout(() => {
      firstRenderPending = false
      renderToasts()
    }, 100)
  }
  return store.show(message, options)
}

const typed = typedToastOptions

/** A success toast: 4 s unless the caller says otherwise. */
export function showSuccessToast(message: string, durationOrOptions?: TypedToastOptions): string {
  return showToast(message, typed('success', durationOrOptions))
}

/** An error toast: stays until dismissed unless the caller names a duration. */
export function showErrorToast(message: string, durationOrOptions?: TypedToastOptions): string {
  return showToast(message, typed('error', durationOrOptions))
}

/** A warning toast: 8 s unless the caller says otherwise. */
export function showWarningToast(message: string, durationOrOptions?: TypedToastOptions): string {
  return showToast(message, typed('warning', durationOrOptions))
}

/** An information toast: 5 s unless the caller says otherwise. */
export function showInfoToast(message: string, durationOrOptions?: TypedToastOptions): string {
  return showToast(message, typed('info', durationOrOptions))
}
