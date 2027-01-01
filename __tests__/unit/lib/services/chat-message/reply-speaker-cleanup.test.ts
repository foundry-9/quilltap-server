/**
 * `cleanReplyAsSeat`, the one clean-up a character's reply gets before it is
 * filed (the turn's finalizer and the swipe regeneration both call it; H14 of
 * the 4.19.0 bug hunt was the swipe skipping it). It strips the seat's own
 * leading name tag and, in a chat with several characters, cuts the reply
 * where the model began another participant's turn — unless that would leave
 * nothing.
 */

import { cleanReplyAsSeat, type ReplySpeakerCleanupInput } from '@/lib/services/chat-message/reply-speaker-cleanup'

const odessa = { id: 'c-odessa', name: 'Odessa', aliases: ['Dess'] }
const barnaby = { id: 'c-barnaby', name: 'Barnaby', aliases: ['Barns'] }

function input(overrides: Partial<ReplySpeakerCleanupInput>): ReplySpeakerCleanupInput {
  return {
    response: '',
    seatNames: null,
    character: odessa,
    isMultiCharacter: true,
    participantCharacters: new Map([[odessa.id, odessa], [barnaby.id, barnaby]]),
    chatId: 'chat-1',
    ...overrides,
  }
}

describe('cleanReplyAsSeat', () => {
  it("strips the seat's own leading name tag", () => {
    const out = cleanReplyAsSeat(input({ response: '[Odessa] The kettle sings.', isMultiCharacter: false }))
    expect(out.leadingStripped).toBe('The kettle sings.')
    expect(out.cleaned).toBe('The kettle sings.')
  })

  it("strips a tag under one of the character's aliases", () => {
    const out = cleanReplyAsSeat(input({ response: 'Dess: The kettle sings.', isMultiCharacter: false }))
    expect(out.cleaned).toBe('The kettle sings.')
  })

  it("cuts the reply where another participant's turn begins", () => {
    const out = cleanReplyAsSeat(input({
      response: '[Odessa] I set out two cups.\n\n[Barnaby] I drink both and leave.',
    }))
    expect(out.leadingStripped).toContain('[Barnaby]')
    expect(out.cleaned).toBe('I set out two cups.')
    expect(out.cutAt).toBe('Barnaby')
  })

  it('cuts at a foreign alias too', () => {
    const out = cleanReplyAsSeat(input({ response: 'I set out two cups.\nBarns: Splendid.' }))
    expect(out.cleaned).toBe('I set out two cups.')
    expect(out.cutAt).toBe('Barns')
  })

  it('never cuts in a one-character chat', () => {
    const response = 'I set out two cups.\n\n[Barnaby] I drink both and leave.'
    const out = cleanReplyAsSeat(input({ response, isMultiCharacter: false }))
    expect(out.cleaned).toBe(response)
  })

  it('keeps a reply that opens with a foreign tag rather than file an empty one', () => {
    const response = '[Barnaby] I drink both and leave.'
    const out = cleanReplyAsSeat(input({ response }))
    expect(out.cleaned).toBe(response)
    expect(out.cutAt).toBeNull()
  })

  it('uses the seat names (the outward door) over the characters when given', () => {
    // The seat knows itself as "The Duchess" and the other as "Mr. Pell":
    // the character names are not what it answers to here.
    const out = cleanReplyAsSeat(input({
      response: '[The Duchess] A curtsey.\n\n[Mr. Pell] A bow.\n\n[Barnaby] Not a cut point.',
      seatNames: { ownTerms: ['The Duchess'], foreignTerms: ['Mr. Pell'], anchorName: 'The Duchess', others: [{ name: 'Mr. Pell', aliases: [] }] },
    }))
    expect(out.cleaned).toBe('A curtsey.')
  })
})
