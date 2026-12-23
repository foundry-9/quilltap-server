/**
 * What a few settings cards read and refuse in their fields: the typed
 * minutes, the time zones, a picker's label, an instance setting's error.
 * Shared by React's cards (`components/settings/chat-settings/`) and the
 * Angular app's (`web/src/app/surfaces/settings-cards/`).
 *
 * Client-safe.
 *
 * @module lib/ui/settings/card-fields
 */

import { getErrorMessage } from '@/lib/error-utils'
import { ApiFetchError } from '@/lib/query/fetcher'
import { DYNAMIC_BACKGROUND_REFRESH_MAX, DYNAMIC_BACKGROUND_REFRESH_MIN } from '@/lib/schemas/settings.types'
import type { ImageProfile } from '@/lib/ui/settings/chat-settings-options'

/** A typed interval clamped into bounds, or null when it is not a whole number. */
export function parseRefreshMinutes(text: string): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number.parseInt(trimmed, 10)
  return Math.min(DYNAMIC_BACKGROUND_REFRESH_MAX, Math.max(DYNAMIC_BACKGROUND_REFRESH_MIN, value))
}

/** One profile's line in the picker, with the uncensored desks marked. */
export function wardrobeImageProfileLabel(profile: ImageProfile): string {
  const base = `${profile.name} (${profile.provider} - ${profile.modelName})`
  return profile.isDangerousCompatible ? `${base} (uncensored)` : base
}

/** The zone this browser reports, or null. */
export function browserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null
  } catch {
    return null
  }
}

/** Every zone this browser knows. */
export function supportedTimeZones(): string[] {
  try {
    return Intl.supportedValuesOf('timeZone')
  } catch {
    return []
  }
}

/** Whether this browser can tell the time by `tz`. */
export function isKnownTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/**
 * The v1 API answers a failure with `{ error }`; older code read exactly that
 * off the body and fell back to the surface's own sentence. A non-HTTP failure
 * (network, abort) keeps its own message.
 */
export function settingErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiFetchError) {
    const info = err.info
    const serverError =
      info && typeof info === 'object' ? (info as Record<string, unknown>).error : undefined
    return typeof serverError === 'string' && serverError ? serverError : fallback
  }
  return getErrorMessage(err, fallback)
}
