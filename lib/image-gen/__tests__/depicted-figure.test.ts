/**
 * The figure a picture draws: the seat's room view beside the real character.
 */

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))

import { buildOutwardCast, ROOM_VIEWER, EMPTY_DISGUISE_LEDGER } from '@/lib/characters/outward'
import { figureInCast, seatIdForCharacter, wearsOwnFace } from '../depicted-figure'
import type { Character } from '@/lib/schemas/character.types'

const tess = {
  id: 'char-tess',
  name: 'Tess',
  aliases: [],
  pronouns: { subject: 'she', object: 'her', possessive: 'her' },
  physicalDescription: { headAndShouldersPrompt: 'freckled, red hair' },
} as unknown as Character

describe('seatIdForCharacter', () => {
  it('prefers a present seat, then one stepped away, then a removed one', () => {
    const seats = [
      { id: 'removed', characterId: 'char-tess', status: 'removed' as const },
      { id: 'away', characterId: 'char-tess', status: 'absent' as const },
      { id: 'here', characterId: 'char-tess', status: 'active' as const },
    ]
    expect(seatIdForCharacter(seats, 'char-tess')).toBe('here')
    expect(seatIdForCharacter(seats.slice(0, 2), 'char-tess')).toBe('away')
    expect(seatIdForCharacter(seats.slice(0, 1), 'char-tess')).toBe('removed')
    expect(seatIdForCharacter(seats, 'char-other')).toBeNull()
  })
})

describe('figureInCast', () => {
  it('draws the seat as the room sees it, keyed by the real character', () => {
    const participants = [
      { id: 'p-1', type: 'CHARACTER', characterId: 'char-tess', status: 'active', displayOrder: 0 },
    ] as never
    const cast = buildOutwardCast({ id: 'chat-1', participants }, ROOM_VIEWER, new Map([[tess.id, tess]]), { ledger: EMPTY_DISGUISE_LEDGER })
    const figure = figureInCast(cast, participants, tess)

    expect(figure.characterId).toBe('char-tess')
    expect(figure.outward.name).toBe('Tess')
    expect(figure.outward.physicalDescription).toEqual(tess.physicalDescription)
    expect(wearsOwnFace(figure)).toBe(true)
  })

  it('falls back to the character as themself when they hold no seat', () => {
    const cast = buildOutwardCast({ id: 'chat-1', participants: [] }, ROOM_VIEWER, new Map(), { ledger: EMPTY_DISGUISE_LEDGER })
    const figure = figureInCast(cast, [], tess)

    expect(figure.outward.knownCharacterId).toBe('char-tess')
    expect(figure.outward.name).toBe('Tess')
  })

  it('is not the wearer’s own face when the room cannot place them', () => {
    expect(wearsOwnFace({ characterId: 'char-tess', outward: { knownCharacterId: null } })).toBe(false)
  })
})
