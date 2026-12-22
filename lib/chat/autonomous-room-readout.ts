/**
 * What an autonomous room's toolbar badge reads: its abbreviated label, the
 * one budget-remaining readout and the tooltip.
 *
 * Moved from `components/layout/autonomous-room-badges.tsx` (5.0 port, A6), so
 * the React badges and the Angular ones (`web/src/app/workspace/autonomous-room-badges.ts`)
 * run the same code. Client-safe: imports nothing but a type.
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

export function formatTokens(n: number): string {
  n = Math.max(0, Math.floor(n))
  const K = 1024
  const M = K * K
  const G = M * K
  if (n < K) return String(n)
  if (n < M) {
    const v = n / K
    return `${v < 10 ? trimZero(v.toFixed(1)) : Math.round(v)}K`
  }
  if (n < G) {
    const v = n / M
    return `${v < 10 ? trimZero(v.toFixed(1)) : Math.round(v)}M`
  }
  const v = n / G
  return `${v < 10 ? trimZero(v.toFixed(1)) : Math.round(v)}B`
}

export function formatTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const mm = Math.floor(totalSec / 60)
  const ss = totalSec % 60
  return `${mm}:${ss.toString().padStart(2, '0')}`
}

export function timeRemainingMs(room: AutonomousRoomRow, nowMs: number): number {
  const max = room.budgetMaxWallClockMs
  if (!max) return 0
  if (!room.runStartedAt) return max
  const start = Date.parse(room.runStartedAt)
  if (Number.isNaN(start)) return max
  const end =
    room.runState === 'running'
      ? nowMs
      : room.runEndedAt
      ? Date.parse(room.runEndedAt)
      : nowMs
  // Exclude accumulated paused time so the countdown matches the budget check.
  const elapsed = (Number.isNaN(end) ? nowMs : end) - start - (room.runPausedAccumMs ?? 0)
  return Math.max(0, max - Math.max(0, elapsed))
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
