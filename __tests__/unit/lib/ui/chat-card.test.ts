/**
 * The two ChatCard transforms.
 *
 * Both list surfaces receive different chat shapes from the API and both must
 * hand the card the *derived* Concierge state rather than the raw danger label
 * — the card's mark and Quick-hide's rule both read it, and reading the label
 * would put a red asterisk on a chat the operator vouched safe.
 */

import { transformSalonChatToCardData, transformCharacterChatToCardData } from '@/lib/ui/chat-card'
import type { SalonChatShape, CharacterChatShape } from '@/lib/ui/chat-card'
import type { ConciergeState } from '@/lib/concierge/chat-override'

// A state an older payload carried and the type no longer lists; the transforms
// pass the field through untouched, so it is kept as a fourth case.
const LEGACY_STATE = 'uncensored' as unknown as ConciergeState
const ALL_STATES: ConciergeState[] = ['moderated', 'unmoderated', 'locked', LEGACY_STATE]

function salonChat(over: Partial<SalonChatShape> = {}): SalonChatShape {
  return {
    id: 'chat-1',
    title: 'A Conversation',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    participants: [],
    tags: [],
    project: null,
    storyBackground: null,
    _count: { messages: 4 },
    ...over,
  }
}

function characterChat(over: Partial<CharacterChatShape> = {}): CharacterChatShape {
  return {
    id: 'chat-1',
    title: 'A Conversation',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    messages: [],
    ...over,
  }
}

describe('transformSalonChatToCardData', () => {
  it.each(ALL_STATES)('passes the %s state straight through', (conciergeState) => {
    expect(transformSalonChatToCardData(salonChat({ conciergeState })).conciergeState).toBe(conciergeState)
  })

  it("carries the classifier's categories for the mark's tooltip", () => {
    const card = transformSalonChatToCardData(salonChat({
      conciergeState: 'moderated',
      dangerCategories: ['NSFW', 'Violence'],
    }))

    expect(card.dangerCategories).toEqual(['NSFW', 'Violence'])
  })

  it('leaves both fields undefined when the payload omits them', () => {
    const card = transformSalonChatToCardData(salonChat())

    expect(card.conciergeState).toBeUndefined()
    expect(card.dangerCategories).toBeUndefined()
  })

  it('never puts a raw danger label on the card', () => {
    expect(transformSalonChatToCardData(salonChat({ conciergeState: 'locked' })))
      .not.toHaveProperty('isDangerousChat')
  })
})

describe('transformCharacterChatToCardData', () => {
  it.each(ALL_STATES)('passes the %s state straight through', (conciergeState) => {
    expect(transformCharacterChatToCardData(characterChat({ conciergeState })).conciergeState).toBe(conciergeState)
  })

  it("carries the classifier's categories for the mark's tooltip", () => {
    const card = transformCharacterChatToCardData(characterChat({
      conciergeState: 'moderated',
      dangerCategories: ['Self-harm'],
    }))

    expect(card.dangerCategories).toEqual(['Self-harm'])
  })

  it('leaves both fields undefined when the payload omits them', () => {
    const card = transformCharacterChatToCardData(characterChat())

    expect(card.conciergeState).toBeUndefined()
    expect(card.dangerCategories).toBeUndefined()
  })

  it('never puts a raw danger label on the card', () => {
    expect(transformCharacterChatToCardData(characterChat({ conciergeState: 'unmoderated' })))
      .not.toHaveProperty('isDangerousChat')
  })

  it("previews the context summary's excerpt rather than the latest line", () => {
    const card = transformCharacterChatToCardData(characterChat({
      summaryExcerpt: 'The bridge is down and the ford is rising.',
      messages: [{ id: 'm1', role: 'ASSISTANT', content: 'The Host inclines his head.', createdAt: '2026-08-01T00:00:00.000Z' }],
    }))

    expect(card.previewText).toBe('The bridge is down and the ford is rising.')
  })

  it('falls back to the latest line when there is no summary yet', () => {
    const card = transformCharacterChatToCardData(characterChat({
      summaryExcerpt: null,
      messages: [{ id: 'm1', role: 'ASSISTANT', content: 'Good morning.', createdAt: '2026-08-01T00:00:00.000Z' }],
    }))

    expect(card.previewText).toBe('Good morning.')
  })
})
