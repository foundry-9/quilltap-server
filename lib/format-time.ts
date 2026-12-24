/**
 * Format a timestamp as a human-readable string.
 * For messages from today, shows "X hours ago" or "X minutes ago"
 * For older messages, shows the date
 */
export function formatMessageTime(dateString: string): string {
  const date = new Date(dateString)
  const now = new Date()

  // Get the start of today
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const messageDate = new Date(date.getFullYear(), date.getMonth(), date.getDate())

  // Check if message is from today
  if (messageDate.getTime() === today.getTime()) {
    const diffMs = now.getTime() - date.getTime()
    const diffMinutes = Math.floor(diffMs / (1000 * 60))
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60))

    if (diffMinutes < 1) {
      return 'just now'
    }
    if (diffMinutes < 60) {
      return `${diffMinutes}m ago`
    }
    if (diffHours < 24) {
      return `${diffHours}h ago`
    }
  }

  // For older messages, show date
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  })
}

export interface FormatDateOptions {
  /** Include year in output. Default: true. */
  includeYear?: boolean
  /** Month style: 'short' (Jan) or 'long' (January). Default: 'short'. */
  monthStyle?: 'short' | 'long'
}

/**
 * Format as date only (no time). Falls back to the raw string if parsing
 * fails, and returns '' for null/undefined.
 */
export function formatDate(
  dateString: string | null | undefined,
  opts: FormatDateOptions = {},
): string {
  if (!dateString) return ''
  try {
    return new Date(dateString).toLocaleDateString(undefined, {
      year: opts.includeYear === false ? undefined : 'numeric',
      month: opts.monthStyle ?? 'short',
      day: 'numeric',
    })
  } catch {
    return String(dateString)
  }
}

/**
 * Format as date plus time (2-digit hour/minute). Falls back to the raw
 * string if parsing fails, and returns '' for null/undefined.
 */
export function formatDateTime(
  dateString: string | null | undefined,
  opts: FormatDateOptions = {},
): string {
  if (!dateString) return ''
  try {
    return new Date(dateString).toLocaleDateString(undefined, {
      year: opts.includeYear === false ? undefined : 'numeric',
      month: opts.monthStyle ?? 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return String(dateString)
  }
}

/**
 * Format as a relative timestamp ("Just now", "12m ago", "3h ago") for the
 * first day, then a short date+time. Falls back to the raw string if
 * parsing fails, and returns '' for null/undefined.
 *
 * Pass `nowMs` from the `now` signal (`web/src/app/ui/now.ts`) in a component
 * so the readout actually advances; the `Date.now()` default keeps non-reactive
 * callers working.
 */
export function formatRelativeDate(
  dateString: string | null | undefined,
  nowMs: number = Date.now(),
): string {
  if (!dateString) return ''
  try {
    const date = new Date(dateString)
    const now = new Date(nowMs)
    const diffMs = nowMs - date.getTime()
    const diffMins = Math.floor(diffMs / 60000)
    if (diffMins < 1) return 'Just now'
    if (diffMins < 60) return `${diffMins}m ago`
    if (diffMins < 1440) return `${Math.floor(diffMins / 60)}h ago`
    return date.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return String(dateString)
  }
}

/**
 * Chat-list date: today→time, yesterday→'Yesterday', <7d→weekday, else→date
 * (with year only when different from current). When useRelative is false,
 * returns the plain locale date string.
 *
 * Pass `nowMs` from a `now` signal of day granularity so the
 * "Yesterday"/weekday rollover happens at midnight rather than whenever the
 * card next re-renders.
 */
export function formatChatListDate(
  dateString: string,
  useRelative: boolean,
  nowMs: number = Date.now(),
): string {
  const date = new Date(dateString)
  if (!useRelative) return date.toLocaleDateString()

  const now = new Date(nowMs)
  const diffMs = nowMs - date.getTime()
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))

  if (diffDays === 0) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }
  if (diffDays === 1) return 'Yesterday'
  if (diffDays < 7) return date.toLocaleDateString([], { weekday: 'long' })
  return date.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  })
}

/**
 * Second-resolution relative age ("just now", "42s ago", "3m ago") for a raw
 * epoch-millisecond timestamp.
 *
 * Distinct from {@link formatRelativeDate}, which takes a date *string* and
 * only resolves to the minute — too coarse for the startup screen, where the
 * whole point is watching each step land. This lived as a private helper in
 * `StartupProgress` until the shared clock gave both readouts one home.
 *
 * Pass `nowMs` from a one-second `now` signal to make it tick.
 */
export function formatRelativeAge(ts: number, nowMs: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((nowMs - ts) / 1000))
  if (seconds < 2) return 'just now'
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  return `${minutes}m ago`
}

/**
 * Day-resolution relative age ("today", "yesterday", "3 days ago", "last
 * week", "2 weeks ago", "last month", "4 months ago", "2 years ago") for a raw
 * epoch-millisecond timestamp.
 *
 * Distinct from {@link formatRelativeAge}, which counts seconds and minutes
 * for a readout that ticks. This is the ladder for things that happened days
 * or months ago — a memory's age in recall, a garment last worn. The memory
 * injector's label (`formatMemoryAge` in `lib/memory/time/age-label.ts`)
 * delegates here so the two readings cannot drift.
 *
 * `nowMs` is injectable so callers (and their tests) can pin the clock.
 */
export function formatRelativeDays(ts: number, nowMs: number = Date.now()): string {
  const daysOld = Math.max(0, (nowMs - ts) / 86400000)

  if (daysOld < 1) return 'today'
  if (daysOld < 2) return 'yesterday'
  if (daysOld < 7) return `${Math.floor(daysOld)} days ago`
  if (daysOld < 14) return 'last week'
  if (daysOld < 30) return `${Math.floor(daysOld / 7)} weeks ago`
  if (daysOld < 60) return 'last month'
  if (daysOld < 365) return `${Math.floor(daysOld / 30)} months ago`
  const years = Math.floor(daysOld / 365)
  return `${years} year${years > 1 ? 's' : ''} ago`
}
