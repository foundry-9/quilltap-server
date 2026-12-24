/**
 * Where a project's or group's history is asked for, and how its dates read.
 */

import { dateInputValue, formatWhen, ownerHistoryUrl } from '@/lib/ui/history/owner-history'

describe('ownerHistoryUrl', () => {
  it('addresses the project or the group', () => {
    expect(ownerHistoryUrl('project', 'p-1', 'history')).toBe('/api/v1/projects/p-1?action=history')
    expect(ownerHistoryUrl('group', 'g-1', 'history-sweep')).toBe('/api/v1/groups/g-1?action=history-sweep')
  })
})

describe('formatWhen', () => {
  it('writes a moment in the reader’s own way', () => {
    const iso = '2026-03-04T05:06:07.000Z'
    expect(formatWhen(iso)).toBe(new Date(iso).toLocaleString())
  })

  it('says "never" for none, and leaves an unreadable one as written', () => {
    expect(formatWhen(null)).toBe('never')
    expect(formatWhen(undefined)).toBe('never')
    expect(formatWhen('')).toBe('never')
    expect(formatWhen('a while ago')).toBe('a while ago')
  })
})

describe('dateInputValue', () => {
  it('gives the date field its YYYY-MM-DD', () => {
    expect(dateInputValue('2026-03-04T23:00:00.000Z')).toBe('2026-03-04')
  })

  it('leaves the field empty for none or an unreadable one', () => {
    expect(dateInputValue(null)).toBe('')
    expect(dateInputValue(undefined)).toBe('')
    expect(dateInputValue('a while ago')).toBe('')
  })
})
