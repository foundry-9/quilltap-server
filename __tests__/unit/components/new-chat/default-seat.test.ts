/**
 * The New Chat dialog's default seat rule (`defaultSeatPlan`): who the
 * operator chats as when they have not said, in the rule's order — cast
 * members played by the operator, then a lone cast member's default partner,
 * then the instance's only operator-played character, else nothing. The live
 * roster wins over the cast's snapshot (#466), and a dismissed character is
 * never added back.
 */

import { defaultSeatPlan } from '@/components/new-chat/default-seat'
import type { Character, SelectedCharacter } from '@/components/new-chat/types'

function character(id: string, overrides: Partial<Character> = {}): Character {
  return { id, name: id, controlledBy: 'llm', ...overrides }
}

function seat(c: Character): SelectedCharacter {
  return { character: c, connectionProfileId: 'profile-1', controlledBy: c.controlledBy ?? 'llm' }
}

const ambrose = character('ambrose')
const delphine = character('delphine')
const persona = character('persona', { controlledBy: 'user' })

describe('defaultSeatPlan', () => {
  it('plans nothing for an empty cast', () => {
    expect(defaultSeatPlan([], [ambrose, persona])).toBeNull()
  })

  it('ticks every cast member the operator plays', () => {
    const second = character('second-persona', { controlledBy: 'user' })
    expect(defaultSeatPlan([seat(ambrose), seat(persona), seat(second)], [ambrose, persona, second]))
      .toEqual({ kind: 'tick', characterIds: ['persona', 'second-persona'] })
  })

  it("reads the flag from the live roster, not the cast's stale snapshot", () => {
    const staleAmbrose = character('ambrose', { controlledBy: 'llm' })
    const liveAmbrose = character('ambrose', { controlledBy: 'user' })
    expect(defaultSeatPlan([seat(staleAmbrose)], [liveAmbrose]))
      .toEqual({ kind: 'tick', characterIds: ['ambrose'] })
  })

  it("adds a lone cast member's default partner", () => {
    const withPartner = character('ambrose', { defaultPartnerId: 'delphine' })
    const otherPersona = character('other-persona', { controlledBy: 'user' })
    expect(defaultSeatPlan([seat(withPartner)], [withPartner, delphine, otherPersona]))
      .toEqual({ kind: 'add', character: delphine })
  })

  it('takes the partner from the live roster row', () => {
    const stale = character('ambrose')
    const live = character('ambrose', { defaultPartnerId: 'delphine' })
    expect(defaultSeatPlan([seat(stale)], [live, delphine]))
      .toEqual({ kind: 'add', character: delphine })
  })

  it('never re-adds a partner the operator dismissed, and falls through to the sole persona', () => {
    const withPartner = character('ambrose', { defaultPartnerId: 'delphine' })
    expect(defaultSeatPlan([seat(withPartner)], [withPartner, delphine, persona], new Set(['delphine'])))
      .toEqual({ kind: 'add', character: persona })
  })

  it('looks for a partner only when the cast is one character', () => {
    const withPartner = character('ambrose', { defaultPartnerId: 'delphine' })
    const third = character('third')
    expect(defaultSeatPlan([seat(withPartner), seat(third)], [withPartner, third, delphine])).toBeNull()
  })

  it("adds the instance's only operator-played character", () => {
    expect(defaultSeatPlan([seat(ambrose)], [ambrose, delphine, persona]))
      .toEqual({ kind: 'add', character: persona })
  })

  it('chooses nothing when the instance has two operator-played characters', () => {
    const second = character('second-persona', { controlledBy: 'user' })
    expect(defaultSeatPlan([seat(ambrose)], [ambrose, persona, second])).toBeNull()
  })

  it('never re-adds a dismissed sole persona', () => {
    expect(defaultSeatPlan([seat(ambrose)], [ambrose, persona], new Set(['persona']))).toBeNull()
  })
})
