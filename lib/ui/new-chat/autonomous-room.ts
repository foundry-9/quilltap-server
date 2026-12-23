/**
 * What the autonomous-room card works out from what is typed: when a cron
 * expression next fires, a number field's value, and the words for the
 * operator's default visibility. Shared by both UIs; moved from
 * `components/new-chat/AutonomousRoomCard.tsx` (5.0 port, L2).
 *
 * Pure and client-safe.
 *
 * @module lib/ui/new-chat/autonomous-room
 */

import { Cron } from 'croner'

import { getErrorMessage } from '@/lib/error-utils'

import type { NewChatAutonomousState } from './types'

/** When a cron expression next fires, or why it cannot be read. A blank one has no next run. */
export function tryCronNextRun(expr: string): { ok: true; next: Date | null } | { ok: false; error: string } {
  const trimmed = expr.trim()
  if (!trimmed) return { ok: true, next: null }
  try {
    const job = new Cron(trimmed)
    const next = job.nextRun(new Date())
    return { ok: true, next: next ?? null }
  } catch (err) {
    return { ok: false, error: getErrorMessage(err, 'invalid cron') }
  }
}

/** The operator's default visibility, in the words the card uses. */
export function visibilityDefaultLabel(v?: 'owner_only' | 'household' | 'open'): string {
  switch (v) {
    case 'household': return 'household'
    case 'open': return 'open'
    case 'owner_only':
    default: return 'owner only'
  }
}

/** The card's fields that hold a number, or nothing. */
export type AutonomousNumberField = {
  [K in keyof NewChatAutonomousState]-?: NewChatAutonomousState[K] extends number | null ? K : never
}[keyof NewChatAutonomousState]

/** A number field's value from what is typed: blank, unreadable and non-positive all mean "not set". */
export function parseAutonomousNumber(field: AutonomousNumberField, raw: string): number | null {
  const trimmed = raw.trim()
  if (trimmed === '') return null
  const parsed = field === 'budgetEstimatedSpendCapUSD'
    ? Number.parseFloat(trimmed)
    : Number.parseInt(trimmed, 10)
  return !Number.isFinite(parsed) || parsed <= 0 ? null : parsed
}
