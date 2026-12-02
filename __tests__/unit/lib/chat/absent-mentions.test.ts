/**
 * Tests for the Salon's absent-character name chips (server side).
 */

import { findAbsentMentions, presenceOf, spokenText, type MentionCandidate } from '@/lib/chat/absent-mentions'
import { buildOutwardCast, EMPTY_DISGUISE_LEDGER, ROOM_VIEWER } from '@/lib/characters/outward'
import type { ChatParticipantBase } from '@/lib/schemas/chat.types'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))
jest.mock('@/lib/memory/cheap-llm-tasks', () => ({
  stripToolArtifacts: (s: string) => s,
}))
jest.mock('@/lib/services/host-notifications/writer', () => ({
  offSceneCardFields: (
    c: { outward: { name: string; aliases: string[]; identity: string | null } },
    user?: string | null,
  ) => ({
    name: c.outward.name,
    aliases: c.outward.aliases,
    pronouns: null,
    body: (c.outward.identity ?? '').replace('{{user}}', user ?? '{{user}}'),
  }),
}))

const seat = (id: string, characterId: string, status = 'active') =>
  ({ id, characterId, status, type: 'CHARACTER' }) as unknown as ChatParticipantBase

const candidate = (fields: Pick<MentionCandidate, 'id' | 'name'> & Partial<MentionCandidate>): MentionCandidate => ({
  aliases: [],
  pronouns: null,
  birthday: null,
  metadata: {},
  identity: null,
  description: null,
  physicalDescription: null,
  ...fields,
} as MentionCandidate)
const friday = candidate({ id: 'friday', name: 'Friday' })
const charlie = candidate({ id: 'charlie', name: 'Charlie' })
const abigail = candidate({ id: 'abigail', name: 'Abigail', aliases: ['Abby'], identity: 'Married to {{user}}.' })
const vergil = candidate({ id: 'vergil', name: 'Vergil', description: 'An AI.' })
const everyone = new Map([friday, charlie, abigail, vergil].map(c => [c.id, c]))

/** The room cast over the given seats. */
const castOf = (participants: ChatParticipantBase[]) =>
  buildOutwardCast({ id: 'chat-1', participants }, ROOM_VIEWER, everyone, { ledger: EMPTY_DISGUISE_LEDGER })

describe('presenceOf', () => {
  it('counts seated characters, not removed ones', () => {
    const inRoom = presenceOf({ cast: castOf([seat('p1', 'friday'), seat('p2', 'vergil', 'removed')]), chatType: 'salon' })
    expect(inRoom(friday)).toBe(true)
    expect(inRoom(vergil)).toBe(false)
  })

  it('counts an unseated persona in the room only where the operator speaks', () => {
    expect(presenceOf({ cast: castOf([]), chatType: 'salon', personaName: 'Charlie' })(charlie)).toBe(true)
    expect(presenceOf({ cast: castOf([]), chatType: 'autonomous', personaName: 'Charlie' })(charlie)).toBe(false)
  })
})

describe('spokenText', () => {
  it('keeps user and character lines, drops Staff messages and events', () => {
    expect(spokenText({ type: 'message', role: 'USER', content: 'hi' })).toBe('hi')
    expect(spokenText({ type: 'message', role: 'ASSISTANT', content: 'yo' })).toBe('yo')
    expect(spokenText({ type: 'message', role: 'ASSISTANT', content: 'Abby', systemSender: 'host' })).toBeNull()
    expect(spokenText({ type: 'context-summary', role: 'USER', content: 'x' })).toBeNull()
    expect(spokenText({ type: 'message', role: 'TOOL', content: 'x' })).toBeNull()
  })
})

describe('findAbsentMentions', () => {
  const messages = [
    { id: 'm1', type: 'message', role: 'ASSISTANT', content: 'The Host names Vergil.', systemSender: 'host' },
    { id: 'm2', type: 'message', role: 'USER', content: 'Friday, Abby says hi.' },
    { id: 'm3', type: 'message', role: 'ASSISTANT', content: 'Abigail and Vergil, then.' },
  ]

  it('finds the first spoken mention of each absent character, with the name as written', () => {
    const found = findAbsentMentions({
      messages,
      candidates: [friday, charlie, abigail, vergil],
      isInRoom: presenceOf({ cast: castOf([seat('p1', 'friday')]), chatType: 'salon', personaName: 'Charlie' }),
      userCharacterName: 'Charlie',
    })
    expect(found.map(f => [f.characterId, f.messageId, f.text])).toEqual(
      expect.arrayContaining([
        ['abigail', 'm2', 'Abby'],
        ['vergil', 'm3', 'Vergil'],
      ]),
    )
    expect(found).toHaveLength(2)
    expect(found.find(f => f.characterId === 'abigail')!.card.body).toBe('Married to Charlie.')
  })

  it('ignores messages without ids and characters in the room', () => {
    const found = findAbsentMentions({
      messages: [{ type: 'message', role: 'USER', content: 'Abby' }],
      candidates: [abigail],
      isInRoom: () => false,
    })
    expect(found).toEqual([])
  })
})
