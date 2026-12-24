/**
 * Tests for the pure helpers in `lib/ui/disguises/ledger-overlay.ts`:
 *
 *  - `disguisedFace` / `withDisguisedFace` — the one way a disguised seat is
 *    drawn (name, no title, the portrait or the mask placeholder).
 *  - `disguisesAsBefore` — "as before" for the arrival dialogs, by character.
 */

import { describe, it, expect } from '@jest/globals'
import { buildDisguiseOverlay, disguisedFace, disguisesAsBefore, withDisguisedFace } from '@/lib/ui/disguises/ledger-overlay'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'

function onRow(participantId: string, characterId: string, name: string, portraitImageId: string | null): ChatDisguiseTimelineRow {
  const at = '2026-12-01T10:00:00.000Z'
  return {
    id: `row-${participantId}`,
    chatId: 'chat',
    participantId,
    characterId,
    entryIndex: 0,
    effectiveAt: at,
    kind: 'on',
    disguiseId: `d-${participantId}`,
    disguiseName: name,
    snapshot: {
      disguiseId: `d-${participantId}`,
      name,
      aliases: [],
      pronouns: null,
      age: null,
      identity: null,
      description: null,
      physicalDescription: null,
      physicalPrompts: {},
      humanoid: true,
      wearerNotes: null,
      outfit: [],
      portraitImageId,
      source: null,
      takenAt: at,
    },
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: at,
  } as unknown as ChatDisguiseTimelineRow
}

describe('disguisedFace / withDisguisedFace', () => {
  it('draws the disguise with its portrait, no title and no own picture', () => {
    expect(disguisedFace({ name: 'Count Orlov', portraitUrl: '/p.webp' })).toEqual({
      name: 'Count Orlov',
      title: null,
      avatarUrl: '/p.webp',
      defaultImage: null,
      disguisePlaceholder: false,
    })
  })

  it('asks for the mask placeholder when there is no portrait yet', () => {
    expect(disguisedFace({ name: 'Count Orlov', portraitUrl: null })).toMatchObject({ avatarUrl: undefined, disguisePlaceholder: true })
  })

  it('leaves an undisguised character as it is and keeps its other fields when disguised', () => {
    const character = { id: 'c', name: 'Wilhelmina', title: 'Heiress', avatarUrl: '/w.png', defaultImage: { id: 'i' } }
    expect(withDisguisedFace(character, null)).toBe(character)
    expect(withDisguisedFace(character, { name: 'Count Orlov', portraitUrl: null })).toEqual({
      id: 'c',
      name: 'Count Orlov',
      title: null,
      avatarUrl: undefined,
      defaultImage: null,
      disguisePlaceholder: true,
    })
  })
})

describe('disguisesAsBefore', () => {
  const overlay = buildDisguiseOverlay(
    [onRow('seat-w', 'char-w', 'Count Orlov', 'img-1'), onRow('seat-k', 'char-k', 'Miss Fenwick', null)],
    { 'img-1': '/orlov.webp' },
  )

  it('gives every character worn now, with the previous_chat mode', () => {
    expect(disguisesAsBefore(overlay)).toEqual({
      previous: {
        'char-w': { name: 'Count Orlov', portraitUrl: '/orlov.webp' },
        'char-k': { name: 'Miss Fenwick', portraitUrl: null },
      },
      modes: { 'char-w': 'previous_chat', 'char-k': 'previous_chat' },
    })
  })

  it('narrows to one character', () => {
    expect(disguisesAsBefore(overlay, 'char-k')).toEqual({
      previous: { 'char-k': { name: 'Miss Fenwick', portraitUrl: null } },
      modes: { 'char-k': 'previous_chat' },
    })
    expect(disguisesAsBefore(overlay, 'nobody')).toEqual({ previous: {}, modes: {} })
  })
})
