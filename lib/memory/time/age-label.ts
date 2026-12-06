/**
 * The age label a memory carries into a prompt ("3 days ago", "last week").
 *
 * It reads off the EVENT clock — `occurredAt` when present, else the
 * write/reinforce clock — so "last week" means when it happened, not when it
 * was written down. Decay (`lib/memory/scoring`) deliberately stays on the
 * write clock; only the human-facing label follows the event.
 *
 * @module memory/time/age-label
 */

import type { Memory } from '@/lib/schemas/types'
import { formatRelativeDays } from '@/lib/format-time'
import { eventReferenceTimeMs } from '../episodic'
import { referenceTimeMs } from '../scoring'
import { getMemoryTimeZone, zonedParts } from './calendar'
import { parseInstantOnCalendar } from './clock'

/** Human-readable age of a memory, on the event clock. */
export function formatMemoryAge(
  memory: Pick<Memory, 'createdAt'> & Partial<Pick<Memory, 'lastReinforcedAt' | 'occurredAt'>>,
  now: Date = new Date(),
): string {
  const referenceTime = eventReferenceTimeMs(memory.occurredAt, referenceTimeMs(memory))
  return formatRelativeDays(referenceTime, now.getTime())
}

/** What {@link memoryEventStamp} reads off a memory. */
export type MemoryStampView = Pick<Memory, 'createdAt'> & Partial<Pick<Memory, 'occurredAt' | 'source'>>

/**
 * The calendar date a memory happened on — `YYYY-MM-DD` on the memory
 * calendar, or `YYYY-MM-DD HH:MM` with `withTime` — so a model can put two
 * memories in order. Read from `occurredAt`, else `createdAt` (the moment the
 * line was written in the story); never from the reinforce clock, so the stamp
 * a row carries does not move and the frozen archive stays byte-stable.
 *
 * A digest with no `occurredAt` (a semantic digest: a standing fact gathered
 * from several notes) gets no stamp — its `createdAt` is when housekeeping ran,
 * not when anything happened. A day-only `occurredAt` (local midnight) prints
 * its date alone even with `withTime`, since it carries no hour.
 */
export function memoryEventStamp(
  memory: MemoryStampView,
  options: { timeZone?: string; withTime?: boolean } = {},
): string | null {
  const timeZone = options.timeZone ?? getMemoryTimeZone()
  const occurred = memory.occurredAt?.trim()
  const raw = occurred || (memory.source === 'CONSOLIDATED' ? null : memory.createdAt?.trim())
  if (!raw) return null
  const ms = parseInstantOnCalendar(raw, timeZone)
  if (ms === null) return null
  const p = zonedParts(ms, timeZone)
  const pad = (n: number) => String(n).padStart(2, '0')
  const date = `${p.year}-${pad(p.month + 1)}-${pad(p.day)}`
  const dayOnly = !!occurred && p.hour === 0 && p.minute === 0 && p.second === 0
  if (!options.withTime || dayOnly) return date
  return `${date} ${pad(p.hour)}:${pad(p.minute)}`
}
