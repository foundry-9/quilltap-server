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

describe('findAbsentMentions with names that share a word', () => {
  const marie = candidate({ id: 'marie', name: 'Marie' })
  const redCloud = candidate({ id: 'red-cloud', name: 'Marie Red Cloud', aliases: ['Unci', 'Grandma', 'Grandma Marie'] })
  const ethel = candidate({ id: 'ethel', name: 'Ethel', aliases: ['Grandma'] })
  const line = (id: string, content: string) => ({ id, type: 'message', role: 'USER', content })
  const inRoom = (...ids: string[]) => (c: MentionCandidate) => ids.includes(c.id)

  it('does not chip an absent Marie on the name of a Marie Red Cloud in the room', () => {
    const found = findAbsentMentions({
      messages: [line('m1', 'Marie Red Cloud set the kettle on.'), line('m2', 'Ask Grandma Marie.'), line('m3', 'Then Marie came in.')],
      candidates: [marie, redCloud],
      isInRoom: inRoom('red-cloud'),
    })
    expect(found.map(f => [f.characterId, f.messageId, f.text])).toEqual([['marie', 'm3', 'Marie']])
    expect(found[0].longer?.sort()).toEqual(['Grandma Marie', 'Marie Red Cloud'])
  })

  it('chips each of two absent near-namesakes on their own name', () => {
    const found = findAbsentMentions({
      messages: [line('m1', 'Marie Red Cloud looked at Marie.')],
      candidates: [marie, redCloud],
      isInRoom: () => false,
    })
    expect(found.map(f => [f.characterId, f.text])).toEqual([
      ['red-cloud', 'Marie Red Cloud'],
      ['marie', 'Marie'],
    ])
    expect(found[0].longer).toBeUndefined()
  })

  it('gives a shared alias to whoever is in the room, and to nobody when both are away', () => {
    const messages = [line('m1', 'Grandma is tired.')]
    expect(findAbsentMentions({ messages, candidates: [redCloud, ethel], isInRoom: inRoom('red-cloud') })).toEqual([])
    expect(findAbsentMentions({ messages, candidates: [redCloud, ethel], isInRoom: () => false })).toEqual([])
  })

  it('chips the live character, not an archived namesake', () => {
    const live = candidate({ id: 'live', name: 'Odette' })
    const tombstone = candidate({ id: 'old', name: 'Odette', archivedAt: '2026-01-01T00:00:00.000Z' })
    const found = findAbsentMentions({ messages: [line('m1', 'Odette called.')], candidates: [tombstone, live], isInRoom: () => false })
    expect(found.map(f => f.characterId)).toEqual(['live'])
  })

  it('counts a disguised seat in the room by the name it goes by', () => {
    const wearer = candidate({ id: 'wearer', name: 'Vesper' })
    const seated = [{ participant: { id: 'p9' }, outward: { knownCharacterId: null } }]
    const cast = {
      seated: () => seated,
      termsFor: () => ['Marie Black', 'The Widow'],
    } as unknown as Parameters<typeof findAbsentMentions>[0]['cast']
    const messages = [line('m1', 'Marie Black nodded.'), line('m2', 'Marie was not there.')]
    const found = findAbsentMentions({ messages, candidates: [marie, wearer], isInRoom: () => false, cast })
    expect(found.map(f => [f.characterId, f.messageId])).toEqual([['marie', 'm2']])
    expect(found[0].longer).toEqual(['Marie Black'])
  })

  it('tells the operator that a character named here is present in disguise, and under what name', () => {
    const wearer = candidate({ id: 'wearer', name: 'Vesper', identity: 'Keeps a lighthouse.' })
    const seated = [{ participant: { id: 'p9', characterId: 'wearer' }, outward: { knownCharacterId: null, name: 'Marie Black' } }]
    const cast = {
      seated: () => seated,
      termsFor: () => ['Marie Black', 'The Widow'],
    } as unknown as Parameters<typeof findAbsentMentions>[0]['cast']
    const messages = [line('m1', 'Has anyone seen Vesper?'), line('m2', 'Abby wrote.')]
    const found = findAbsentMentions({ messages, candidates: [wearer, abigail], isInRoom: () => false, cast })
    expect(found.map(f => [f.characterId, f.disguisedAs])).toEqual([['wearer', 'Marie Black'], ['abigail', undefined]])
    expect(JSON.stringify(found[0].card)).not.toContain('Marie Black')
  })
})
