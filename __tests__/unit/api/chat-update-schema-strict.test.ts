/**
 * #176 — a chat field sent at the top level of the update request was
 * stripped silently, so "Announce Generated Images" never saved. The request
 * schema is strict: a misplaced key is a 400 (a ZodError the route maps).
 */
import { chatUpdateRequestSchema } from '@/lib/api/contract/schemas/chats'

describe('chatUpdateRequestSchema is strict (#176)', () => {
  it('refuses a chat field at the top level', () => {
    const result = chatUpdateRequestSchema.safeParse({ alertCharactersOfLanternImages: true })
    expect(result.success).toBe(false)
  })

  it('accepts the same field under `chat`', () => {
    const result = chatUpdateRequestSchema.safeParse({ chat: { alertCharactersOfLanternImages: true } })
    expect(result.success).toBe(true)
    expect(result.data?.chat?.alertCharactersOfLanternImages).toBe(true)
  })

  it('accepts the documented top-level writes', () => {
    expect(chatUpdateRequestSchema.safeParse({ roleplayTemplateId: null }).success).toBe(true)
    expect(chatUpdateRequestSchema.safeParse({ conciergeState: 'locked' }).success).toBe(true)
    expect(chatUpdateRequestSchema.safeParse({ turnMode: 'rotation' }).success).toBe(true)
  })

  // #687: seats go through ?action=add-participant / update-participant, which
  // hold the room-conversion gate and seatArrival. The PUT body refuses them.
  it('refuses addParticipant and updateParticipant', () => {
    const seat = '11111111-1111-4111-8111-111111111111'
    expect(chatUpdateRequestSchema.safeParse({
      addParticipant: { type: 'CHARACTER', characterId: seat, controlledBy: 'user' },
    }).success).toBe(false)
    expect(chatUpdateRequestSchema.safeParse({
      updateParticipant: { participantId: seat, controlledBy: 'user' },
    }).success).toBe(false)
  })
})
