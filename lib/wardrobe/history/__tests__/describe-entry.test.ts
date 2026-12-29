/**
 * Outfit-history rendering: stale ids marked rather than dropped, a plain-text
 * one-line summary, and the "changed by" labels.
 */

import {
  changedByLabel,
  resolveHistorySlots,
  summarizeHistorySlots,
} from '@/lib/wardrobe/history/describe-entry'
import { makeEmptyEquippedSlots } from '@/lib/schemas/wardrobe.types'
import type { WearablePool } from '@/lib/wardrobe/pool'
import { rollbackTargetSlots } from '@/lib/wardrobe/staged-live-outfits'

const ITEMS = new Map<string, { id: string; title: string; archivedAt?: string }>([
  ['dress', { id: 'dress', title: 'Green Dress' }],
  ['coat', { id: 'coat', title: 'Greatcoat', archivedAt: '2026-10-01T00:00:00.000Z' }],
])
const POOL = { get: (id: string) => ITEMS.get(id), unread: [] } as unknown as WearablePool

describe('describe-entry', () => {
  const slots = { ...makeEmptyEquippedSlots(), top: ['dress', 'coat'], accessories: ['gone'] }

  it('marks archived and missing ids instead of dropping them', () => {
    const resolved = resolveHistorySlots(POOL, slots)
    expect(resolved.top).toEqual([
      { itemId: 'dress', title: 'Green Dress', archived: false, missing: false },
      { itemId: 'coat', title: 'Greatcoat', archived: true, missing: false },
    ])
    expect(resolved.accessories).toEqual([{ itemId: 'gone', title: null, archived: false, missing: true }])
  })

  it('does not call an id missing while part of the reach is unread (5.1, L021)', () => {
    const pool = { ...POOL, unread: [{ tier: 'group', ownerId: 'g', error: 'locked' }] } as unknown as WearablePool
    const resolved = resolveHistorySlots(pool, slots)
    expect(resolved.accessories).toEqual([{ itemId: 'gone', title: null, archived: false, missing: false, unread: true }])
    expect(summarizeHistorySlots(resolved)).toContain('gone (could not be read just now)')
    // What the History tab stages from that entry keeps it on.
    expect(rollbackTargetSlots(resolved, makeEmptyEquippedSlots()).accessories).toEqual(['gone'])
  })

  it('summarizes on one plain line, with no Markdown', () => {
    const summary = summarizeHistorySlots(resolveHistorySlots(POOL, slots))
    expect(summary).not.toMatch(/\n|\*\*|^- /)
    expect(summary).toContain('Greatcoat (archived)')
    expect(summary).toContain('gone (no longer exists)')
  })

  it('labels who changed it', () => {
    const base = { characterId: 'a', actorCharacterId: null }
    expect(changedByLabel({ ...base, source: 'operator' }, null, 'you')).toBe('the operator')
    expect(changedByLabel({ ...base, source: 'character', actorCharacterId: 'a' }, null, 'you')).toBe('you')
    expect(changedByLabel({ ...base, source: 'character', actorCharacterId: 'b' }, 'Jeeves', 'you')).toBe('Jeeves')
    expect(changedByLabel({ ...base, source: 'pascal', actorCharacterId: 'a' }, null, 'you')).toBe('Pascal')
    expect(changedByLabel({ ...base, source: 'pascal', actorCharacterId: 'a', actorToolName: 'dress_for_dinner' }, null, 'you'))
      .toBe("Pascal's dress_for_dinner")
    expect(changedByLabel({ ...base, source: 'pascal', actorCharacterId: 'b', actorToolName: 'dress_for_dinner' }, 'Jeeves', 'you'))
      .toBe("Pascal's dress_for_dinner (rolled by Jeeves)")
    expect(changedByLabel({ ...base, source: 'operator', actorCharacterId: 'b' }, 'Bertie', 'you')).toBe('the operator, as Bertie')
    expect(changedByLabel({ ...base, source: 'operator', actorCharacterId: 'a' }, null, 'Madeline')).toBe('the operator, as Madeline')
    expect(changedByLabel({ ...base, source: 'operator', actorCharacterId: 'b' }, null, 'you')).toBe('the operator')
    expect(changedByLabel({ ...base, source: 'seeded' }, null, 'you')).toBe('before history was kept')
    expect(changedByLabel({ ...base, source: 'chat-start' }, null, 'you')).toBe('chat opened')
  })
})
