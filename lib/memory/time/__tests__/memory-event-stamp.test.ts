/**
 * memoryEventStamp — the fixed date (and, for the recap, time) a memory line
 * carries so a model can put two memories in order. Read off the event clock,
 * never the reinforce clock; a semantic digest is left undated.
 */

import { memoryEventStamp } from '../age-label'

const CHICAGO = { timeZone: 'America/Chicago' }

describe('memoryEventStamp', () => {
  it('reads occurredAt on the memory calendar', () => {
    expect(memoryEventStamp({ createdAt: '2026-12-05T10:00:00.000Z', occurredAt: '2026-12-05T04:48:48.447Z' }, CHICAGO)).toBe('2026-12-04')
  })

  it('adds the local hour and minute with withTime', () => {
    expect(memoryEventStamp({ createdAt: '2026-12-05T04:48:48.447Z' }, { ...CHICAGO, withTime: true })).toBe('2026-12-04 22:48')
  })

  it('prints a day-only occurredAt (local midnight) as its date even with withTime', () => {
    expect(memoryEventStamp({ createdAt: '2026-12-03T17:10:54.024Z', occurredAt: '2026-12-03T06:00:00.000Z' }, { ...CHICAGO, withTime: true })).toBe('2026-12-03')
  })

  it('falls back to createdAt, never lastReinforcedAt', () => {
    const m = { createdAt: '2026-12-01T18:00:00.000Z', lastReinforcedAt: '2026-12-05T18:00:00.000Z' }
    expect(memoryEventStamp(m, CHICAGO)).toBe('2026-12-01')
  })

  it('leaves a digest with no occurredAt undated, but dates an episode digest', () => {
    expect(memoryEventStamp({ createdAt: '2026-12-05T03:51:00.000Z', source: 'CONSOLIDATED' }, CHICAGO)).toBeNull()
    expect(memoryEventStamp({ createdAt: '2026-12-05T03:51:00.000Z', source: 'CONSOLIDATED', occurredAt: '2026-11-20T15:00:00.000Z' }, CHICAGO)).toBe('2026-11-20')
  })

  it('is null for an unparseable date', () => {
    expect(memoryEventStamp({ createdAt: 'not a date' }, CHICAGO)).toBeNull()
  })
})
