/**
 * Tests for checkDisguiseName — the change-of-face dialog's name check: a seat
 * present who answers to the name (refused), else characters elsewhere who
 * do (an impostor).
 */

import { describe, it, expect } from '@jest/globals'
import { checkDisguiseName } from '@/components/disguises/disguise-name-check'

const seat = { characterId: 'w' }
const kit = { participantId: 'seat-k', characterId: 'k', name: 'Kit' }
const orlov = { name: 'Count Orlov', aliases: ['The Count'] }

describe('checkDisguiseName', () => {
  it('finds nothing with no disguise chosen', () => {
    expect(checkDisguiseName(null, { seat, otherSeats: [kit], nameAt: () => null, characters: [] })).toEqual({ inRoom: null, impostorOf: [] })
  })

  it('names a seat present who answers to the name, by its own name or its disguise', () => {
    expect(checkDisguiseName({ name: 'kit ', aliases: [] }, { seat, otherSeats: [kit], nameAt: () => null, characters: [] }).inRoom).toBe('Kit')
    expect(
      checkDisguiseName(orlov, { seat, otherSeats: [kit], nameAt: () => 'The Count', characters: [] }).inRoom,
    ).toBe('The Count')
  })

  it('names characters elsewhere who answer to it, never one seated here', () => {
    const result = checkDisguiseName(orlov, {
      seat,
      otherSeats: [kit],
      nameAt: () => null,
      characters: [
        { id: 'elsewhere', name: 'Orlov', aliases: ['the count'] },
        { id: 'k', name: 'Count Orlov' },
        { id: 'w', name: 'The Count' },
        { id: 'other', name: 'Mabel' },
      ],
    })
    expect(result).toEqual({ inRoom: null, impostorOf: ['Orlov'] })
  })
})
