import { createRoot } from 'react-dom/client'
import { Icon } from '@/components/ui/icon'
import { FLOATING_LAYER_ATTR } from '@/components/ui/floating-layer'

export type ToastType = 'success' | 'error' | 'info' | 'warning'

/**
 * A button on a toast that points at a recovery ("Retry", "Open settings").
 * It runs `onClick`, then dismisses the toast. Never "Undo": deletes stay
 * permanent (the destructive-confirmation gate holds it).
 */
export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastOptions {
  type?: ToastType
  /** Milliseconds, or `'sticky'` to stay until dismissed. Defaults by type. */
  duration?: number | 'sticky'
  action?: ToastAction
  /**
   * A stable id that ties the toast to the action it reports on
   * (`toastIdFor('wardrobe-preview', characterId)`). A toast shown with an id
   * already showing replaces that one, whatever its type or text, so a retry
   * that fails again leaves one toast; `dismissToast(id)` clears it when the
   * action next succeeds (#651).
   */
  id?: string
}

/** The options a typed helper takes: a bare number is a duration. */
export type TypedToastOptions = number | Omit<ToastOptions, 'type'>

/**
 * How long each kind stays when the caller names no duration. An error stays
 * until it is dismissed: a failure read in a hurry is a failure missed.
 */
export const DEFAULT_TOAST_DURATIONS: Record<ToastType, number | 'sticky'> = {
  success: 4000,
  info: 5000,
  warning: 8000,
  error: 'sticky',
}

/** At most this many toasts show at once. */
export const MAX_VISIBLE_TOASTS = 5

interface Toast {
  id: string
  /** The caller named the id (`ToastOptions.id`): the toast belongs to an action. */
  keyed: boolean
  message: string
  type: ToastType
  duration: number | 'sticky'
  action?: ToastAction
  /** Time left on a timed toast; counts down only while the region is not held. */
  remaining: number
  startedAt: number
  timer: ReturnType<typeof setTimeout> | null
}

let toastContainer: HTMLDivElement | null = null
let toastRoot: ReturnType<typeof createRoot> | null = null
let toasts: Toast[] = []
let firstRenderPending = false

// The region is "held" while the pointer is over it or focus is inside it;
// every timer stops until it is let go, then resumes with the time it had left.
let hovered = false
let focused = false

function isHeld(): boolean {
  return hovered || focused
}

function startTimer(toast: Toast): void {
  if (toast.duration === 'sticky' || toast.timer || isHeld()) return
  toast.startedAt = Date.now()
  toast.timer = setTimeout(() => dismissToast(toast.id), toast.remaining)
}

function stopTimer(toast: Toast): void {
  if (!toast.timer) return
  clearTimeout(toast.timer)
  toast.timer = null
  toast.remaining = Math.max(0, toast.remaining - (Date.now() - toast.startedAt))
}

function setHeld(next: { hovered?: boolean; focused?: boolean }): void {
  const wasHeld = isHeld()
  if (next.hovered !== undefined) hovered = next.hovered
  if (next.focused !== undefined) focused = next.focused
  const nowHeld = isHeld()
  if (wasHeld === nowHeld) return
  for (const toast of toasts) {
    if (nowHeld) stopTimer(toast)
    else startTimer(toast)
  }
}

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
      {toasts.map((toast) => {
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
 * The stable id of the toast that reports on one action: its name and the
 * thing it acted on (`toastIdFor('wardrobe-preview', characterId)`). Pass it
 * as `ToastOptions.id` when the action fails, and to `dismissToast` when it
 * next succeeds.
 */
export function toastIdFor(action: string, ...subject: Array<string | null | undefined>): string {
  return ['action', action, ...subject.map((part) => part ?? '-')].join(':')
}

/** Takes a toast off the list and stops its timer; the caller re-renders. */
function drop(toast: Toast): void {
  if (toast.timer) clearTimeout(toast.timer)
  toast.timer = null
  toasts = toasts.filter((t) => t !== toast)
}

/**
 * Removes a toast now: the id `showToast` returned, or the stable id a caller
 * gave it (`ToastOptions.id`). Unknown or already-gone ids are ignored, so an
 * action may clear its error on every success without asking first.
 */
export function dismissToast(id: string): void {
  const toast = toasts.find((t) => t.id === id)
  if (!toast) return
  drop(toast)
  // A toast removed from under the pointer or with focus inside it fires no
  // leave event; an empty region holds nothing.
  if (toasts.length === 0) {
    hovered = false
    focused = false
  }
  renderToasts()
}

/** Makes room for one more: the oldest timed toast goes first, else the oldest. */
function enforceCap(): void {
  while (toasts.length >= MAX_VISIBLE_TOASTS) {
    drop(toasts.find((t) => t.duration !== 'sticky') ?? toasts[0])
  }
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
  const regionIsNew = ensureContainer()

  const type = options.type ?? 'info'
  const duration = options.duration ?? DEFAULT_TOAST_DURATIONS[type]
  const remaining = duration === 'sticky' ? 0 : duration

  if (options.id) {
    // The action's earlier toast (and a plain copy of this one) gives way.
    const id = options.id
    for (const old of toasts.filter(
      (t) => t.id === id || (!t.keyed && t.type === type && t.message === message),
    )) {
      drop(old)
    }
  }

  const twin = options.id ? undefined : toasts.find((t) => t.type === type && t.message === message)
  if (twin) {
    if (twin.timer) clearTimeout(twin.timer)
    twin.timer = null
    twin.duration = duration
    twin.remaining = remaining
    if (options.action) twin.action = options.action
    startTimer(twin)
    renderToasts()
    return twin.id
  }

  enforceCap()

  const toast: Toast = {
    id: options.id ?? `toast-${Date.now()}-${Math.random()}`,
    keyed: options.id !== undefined,
    message,
    type,
    duration,
    action: options.action,
    remaining,
    startedAt: 0,
    timer: null,
  }
  toasts.push(toast)
  startTimer(toast)

  if (regionIsNew) {
    // A live region only announces changes made after the screen reader has
    // seen it, so the very first toast waits a beat for the empty region to
    // register (WCAG 4.1.3) instead of arriving in the same tick.
    firstRenderPending = true
    setTimeout(() => {
      firstRenderPending = false
      renderToasts()
    }, 100)
  } else {
    renderToasts()
  }

  return toast.id
}

function typed(type: ToastType, durationOrOptions?: TypedToastOptions): ToastOptions {
  if (typeof durationOrOptions === 'number') return { type, duration: durationOrOptions }
  return { ...durationOrOptions, type }
}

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
