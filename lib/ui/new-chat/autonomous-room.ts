/**
 * What the autonomous-room card works out from what is typed: when a cron
 * expression next fires, a number field's value, and the words for the
 * operator's default visibility.
 *
 * Pure and client-safe.
 *
 * @module lib/ui/new-chat/autonomous-room
 */

import { Cron } from 'croner'

import { getErrorMessage } from '@/lib/error-utils'
import { parseDecimalAmount, parseWholeNumber } from '@/lib/ui/typed-numbers'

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

/**
 * A number field's value from what is typed, or that it cannot be read.
 *
 * Blank is "not set" (null). The spend cap is an amount; the rest are whole
 * numbers. Every one must be more than zero, as the server requires: a zero is
 * refused like any other unreadable text, never taken for "no limit".
 */
export function parseAutonomousNumber(
  field: AutonomousNumberField,
  raw: string,
): { ok: true; value: number | null } | { ok: false } {
  if (raw.trim() === '') return { ok: true, value: null }
  const value = field === 'budgetEstimatedSpendCapUSD' ? parseDecimalAmount(raw) : parseWholeNumber(raw)
  return value === null || value <= 0 ? { ok: false } : { ok: true, value }
}

/** Each number field, by the name its label gives it, in the card's order. */
const FIELD_LABELS: Record<AutonomousNumberField, string> = {
  scheduleFreshnessHours: 'Catch-up freshness window',
  budgetMaxTurns: 'Max turns',
  budgetMaxTokens: 'Max tokens',
  budgetMaxWallClockMinutes: 'Max wall-clock',
  budgetEstimatedSpendCapUSD: 'Spend cap',
}

/** The change that typing `text` into a number field makes: the words, and what they come to. */
export function typeAutonomousNumber(
  state: NewChatAutonomousState,
  field: AutonomousNumberField,
  text: string,
): Partial<NewChatAutonomousState> {
  const parsed = parseAutonomousNumber(field, text)
  return { [field]: parsed.ok ? parsed.value : null, typed: { ...state.typed, [field]: text } }
}

/** What was typed in a field, for as long as its value is still the one the words gave. */
function standingText(state: NewChatAutonomousState, field: AutonomousNumberField): string | undefined {
  const text = state.typed?.[field]
  if (text === undefined) return undefined
  const parsed = parseAutonomousNumber(field, text)
  return (parsed.ok ? parsed.value : null) === state[field] ? text : undefined
}

/** What a number field shows: the words typed in it, else its value. */
export function autonomousNumberText(state: NewChatAutonomousState, field: AutonomousNumberField): string {
  return standingText(state, field) ?? (state[field] === null ? '' : String(state[field]))
}

/** The fields that hold typed words which cannot be read. Nothing is saved while there is one. */
export function unreadableAutonomousFields(state: NewChatAutonomousState): AutonomousNumberField[] {
  return (Object.keys(FIELD_LABELS) as AutonomousNumberField[]).filter((field) => {
    const text = standingText(state, field)
    return text !== undefined && !parseAutonomousNumber(field, text).ok
  })
}

/** Why a room cannot be made or saved as its number fields stand, or null. */
export function unreadableAutonomousReason(state: NewChatAutonomousState): string | null {
  const fields = unreadableAutonomousFields(state)
  if (fields.length === 0) return null
  return `Pray mend what cannot be read first: ${fields.map((field) => FIELD_LABELS[field]).join(', ')}.`
}
