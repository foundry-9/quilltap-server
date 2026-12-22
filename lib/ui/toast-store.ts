/**
 * The toast list and its rules, with no renderer: which toasts show, how long
 * each stays, what holds their timers, what replaces what, and the cap. The
 * React UI (`lib/toast.tsx`) and the Angular app (`web/src/app/ui/toast.service.ts`,
 * 5.0 port, phase A4) each draw the list; this is the one copy of the rules.
 *
 * - Durations come from {@link DEFAULT_TOAST_DURATIONS} unless the caller
 *   names one; an error stays until dismissed.
 * - While the region is held (the pointer over it, or focus inside it) every
 *   timer stops, then resumes with the time it had left.
 * - A toast with the same type and text as one showing restarts that one.
 * - A toast shown under an id already showing replaces it.
 * - At most {@link MAX_VISIBLE_TOASTS} show: the oldest timed toast gives way
 *   first, else the oldest.
 *
 * @module lib/ui/toast-store
 */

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
   * that fails again leaves one toast; dismissing the id clears it when the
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

/** One toast on the list. A renderer reads `id`, `message`, `type` and `action`. */
export interface ToastEntry {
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

/**
 * The stable id of the toast that reports on one action: its name and the
 * thing it acted on (`toastIdFor('wardrobe-preview', characterId)`). Pass it
 * as `ToastOptions.id` when the action fails, and dismiss it when the action
 * next succeeds.
 */
export function toastIdFor(action: string, ...subject: Array<string | null | undefined>): string {
  return ['action', action, ...subject.map((part) => part ?? '-')].join(':')
}

/** The options of a typed helper (`showSuccessToast(message, 6000)`), with its type. */
export function typedToastOptions(type: ToastType, durationOrOptions?: TypedToastOptions): ToastOptions {
  if (typeof durationOrOptions === 'number') return { type, duration: durationOrOptions }
  return { ...durationOrOptions, type }
}

export interface ToastStore {
  /** The toasts showing, oldest first. A new array whenever the list changes. */
  list(): readonly ToastEntry[]
  /** Adds a toast (or restarts its twin) and returns its id. */
  show(message: string, options?: ToastOptions): string
  /** Removes a toast now; an unknown id is ignored. */
  dismiss(id: string): void
  /** The pointer is over the region, or focus is inside it. */
  setHeld(next: { hovered?: boolean; focused?: boolean }): void
}

/**
 * One toast list. `onChange` is called after every change a renderer must
 * draw (a toast added, restarted with a new action, or removed).
 */
export function createToastStore(onChange: () => void): ToastStore {
  let toasts: ToastEntry[] = []

  // The region is "held" while the pointer is over it or focus is inside it;
  // every timer stops until it is let go, then resumes with the time it had left.
  let hovered = false
  let focused = false

  const isHeld = (): boolean => hovered || focused

  function startTimer(toast: ToastEntry): void {
    if (toast.duration === 'sticky' || toast.timer || isHeld()) return
    toast.startedAt = Date.now()
    toast.timer = setTimeout(() => dismiss(toast.id), toast.remaining)
  }

  function stopTimer(toast: ToastEntry): void {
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

  /** Takes a toast off the list and stops its timer; the caller reports the change. */
  function drop(toast: ToastEntry): void {
    if (toast.timer) clearTimeout(toast.timer)
    toast.timer = null
    toasts = toasts.filter((t) => t !== toast)
  }

  function dismiss(id: string): void {
    const toast = toasts.find((t) => t.id === id)
    if (!toast) return
    drop(toast)
    // A toast removed from under the pointer or with focus inside it fires no
    // leave event; an empty region holds nothing.
    if (toasts.length === 0) {
      hovered = false
      focused = false
    }
    onChange()
  }

  /** Makes room for one more: the oldest timed toast goes first, else the oldest. */
  function enforceCap(): void {
    while (toasts.length >= MAX_VISIBLE_TOASTS) {
      drop(toasts.find((t) => t.duration !== 'sticky') ?? toasts[0])
    }
  }

  function show(message: string, options: ToastOptions = {}): string {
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
      // A new array, so a renderer that compares the list sees the change.
      toasts = [...toasts]
      onChange()
      return twin.id
    }

    enforceCap()

    const toast: ToastEntry = {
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
    toasts = [...toasts, toast]
    startTimer(toast)
    onChange()
    return toast.id
  }

  return { list: () => toasts, show, dismiss, setHeld }
}
