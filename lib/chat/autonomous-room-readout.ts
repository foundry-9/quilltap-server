/**
 * What an autonomous room's toolbar badge reads: its abbreviated label, the
 * one budget-remaining readout and the tooltip.
 *
 * Client-safe: imports nothing but a type.
 *
 * @module lib/chat/autonomous-room-readout
 */

import type { AutonomousRoomRow } from '@/lib/api/contract/responses/system'

export function abbreviate(text: string): string {
  return text
    .split(/\s+/)
    .map((word) => word.charAt(0))
    .filter((c) => c.length > 0)
    .join('')
}

export function trimZero(s: string): string {
  return s.replace(/\.0$/, '')
}

const TOKEN_UNITS = ['K', 'M', 'B']

export function formatTokens(n: number): string {
  n = Math.max(0, Math.floor(n))
  if (n < 1024) return String(n)
  let v = n / 1024
  let unit = 0
  // By the rounded figure, so the top of a unit reads "1M" and not "1024K".
  while (Math.round(v) >= 1024 && unit < TOKEN_UNITS.length - 1) {
    v /= 1024
    unit++
  }
  return `${v < 10 ? trimZero(v.toFixed(1)) : Math.round(v)}${TOKEN_UNITS[unit]}`
}

export function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const mm = Math.floor(totalSec / 60)
  const ss = totalSec % 60
  return `${mm}:${ss.toString().padStart(2, '0')}`
}

/**
 * How long the room's run has been going, or null before a readable start.
 * The clock runs only while the room does: a paused run stopped spending when
 * it was paused (the pause under way is folded into `runPausedAccumMs` only on
 * resume), an ended one when it ended. Paused time is left out, so the figure
 * matches the budget check.
 */
function runElapsedMs(room: AutonomousRoomRow, nowMs: number): number | null {
  const start = room.runStartedAt ? Date.parse(room.runStartedAt) : NaN
  if (Number.isNaN(start)) return null
  const stoppedAt = room.runState === 'running' ? null : room.runPausedAt ?? room.runEndedAt
  const stopped = stoppedAt ? Date.parse(stoppedAt) : NaN
  const end = Number.isNaN(stopped) ? nowMs : stopped
  return Math.max(0, end - start - (room.runPausedAccumMs ?? 0))
}

export function timeRemainingMs(room: AutonomousRoomRow, nowMs: number): number {
  const max = room.budgetMaxWallClockMs
  if (!max) return 0
  return Math.max(0, max - (runElapsedMs(room, nowMs) ?? 0))
}

export type BudgetReadout =
  | { kind: 'tokens'; label: string; used: number; total: number }
  | { kind: 'messages'; label: string; used: number; total: number }
  | { kind: 'time'; label: string; usedMs: number; totalMs: number }
  | null

export function selectBudgetReadout(room: AutonomousRoomRow, nowMs: number): BudgetReadout {
  if (room.budgetMaxTokens != null) {
    const total = room.budgetMaxTokens
    const used = Math.max(0, room.runTokensConsumed ?? 0)
    const remaining = Math.max(0, total - used)
    return { kind: 'tokens', label: formatTokens(remaining), used, total }
  }
  if (room.budgetMaxTurns != null) {
    const total = room.budgetMaxTurns
    const used = Math.max(0, room.runTurnsConsumed ?? 0)
    const remaining = Math.max(0, total - used)
    return { kind: 'messages', label: String(remaining), used, total }
  }
  if (room.budgetMaxWallClockMs != null) {
    const total = room.budgetMaxWallClockMs
    const remainingMs = timeRemainingMs(room, nowMs)
    const usedMs = Math.max(0, total - remainingMs)
    return { kind: 'time', label: formatTime(remainingMs), usedMs, totalMs: total }
  }
  return null
}

export function buildLabel(room: AutonomousRoomRow): string {
  const chat = abbreviate(room.title || 'untitled')
  if (room.projectName) {
    const project = abbreviate(room.projectName)
    if (project) return `${project}:${chat || '?'}`
  }
  return chat || '?'
}

export function buildTooltip(room: AutonomousRoomRow, readout: BudgetReadout): string {
  const projectLine = room.projectName ?? '(no project)'
  const titleLine = room.title || '(untitled autonomous room)'
  const status = room.runState ?? 'idle'
  let limitLine = 'no budget set'
  if (readout?.kind === 'tokens') {
    limitLine = `tokens: ${readout.used.toLocaleString()}/${readout.total.toLocaleString()}`
  } else if (readout?.kind === 'messages') {
    limitLine = `messages: ${readout.used}/${readout.total}`
  } else if (readout?.kind === 'time') {
    limitLine = `time: ${formatTime(readout.usedMs)}/${formatTime(readout.totalMs)}`
  }
  return `${projectLine}\n${titleLine}\n${limitLine}\nstatus: ${status}`
}

// --- The Settings card and the run verbs ---------------------------------------

export type AutonomousRoomActionVerb = 'start' | 'pause' | 'stop' | 'resume'

/**
 * The room's first run button: Pause while it runs, Resume when paused, Start
 * otherwise (a stopped or spent room begins a new run). `null` in the error
 * state, where nothing may be started until the cause is looked at.
 */
export function primaryRoomVerb(state: NonNullable<AutonomousRoomRow['runState']> | null | undefined): 'pause' | 'resume' | 'start' | null {
  const s = state ?? 'idle'
  if (s === 'running') return 'pause'
  if (s === 'paused') return 'resume'
  if (s === 'error') return null
  return 'start'
}

/** The button label for {@link primaryRoomVerb}'s verb. */
export const ROOM_VERB_LABEL: Record<AutonomousRoomActionVerb, string> = {
  start: 'Start',
  pause: 'Pause',
  resume: 'Resume',
  stop: 'Stop',
}

/** A run state's badge class. */
export function badgeClass(state: AutonomousRoomRow['runState']): string {
  switch (state) {
    case 'running': return 'qt-badge-autonomous-running'
    case 'idle': return 'qt-badge-autonomous-idle'
    case 'paused': return 'qt-badge-autonomous-paused'
    case 'stopped': return 'qt-badge-autonomous-stopped'
    case 'budgetExhausted': return 'qt-badge-autonomous-budget'
    case 'error': return 'qt-badge-autonomous-error'
    default: return 'qt-badge-autonomous-stopped'
  }
}

/** A run's time as the card shows it; one that cannot be read is shown as it stands. */
export function formatTimestamp(iso: string | null): string {
  if (!iso) return '—'
  const time = new Date(iso)
  return Number.isNaN(time.getTime()) ? iso : time.toLocaleString()
}

/** What a room has spent of its budgets, on one line. */
export function summarizeBudget(room: AutonomousRoomRow): string {
  const parts: string[] = []
  if (room.budgetMaxTurns != null) parts.push(`${room.runTurnsConsumed}/${room.budgetMaxTurns} turns`)
  else parts.push(`${room.runTurnsConsumed} turns`)
  if (room.budgetMaxTokens != null) parts.push(`${room.runTokensConsumed.toLocaleString()}/${room.budgetMaxTokens.toLocaleString()} tokens`)
  else parts.push(`${room.runTokensConsumed.toLocaleString()} tokens`)
  const elapsedMs = runElapsedMs(room, Date.now())
  if (room.budgetMaxWallClockMs != null && elapsedMs !== null) {
    parts.push(`${Math.round(elapsedMs / 60000)}/${Math.round(room.budgetMaxWallClockMs / 60000)} min`)
  }
  if (room.budgetEstimatedSpendCapUSD != null) {
    const spent = (room.runSpendUSD ?? 0).toFixed(2)
    const cap = room.budgetEstimatedSpendCapUSD.toFixed(2)
    parts.push('$' + spent + '/$' + cap + ' est.')
  }
  return parts.join(' · ')
}
