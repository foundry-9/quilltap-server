/**
 * @jest-environment node
 *
 * The outward door with a wearing on (disguises spec, "What the door does
 * with a wearing", "The Host's announcements", "The wearer's prompt"), and the
 * standing leak check at the door: for a seat not in on it, nothing of the
 * wearer shows through — name, aliases, pronouns, identity, description,
 * body — in its cast, the room's cast, the `{{user}}` binding, the Host's
 * "left and joined" row, or the disguise section. Canary strings hold it.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/services/host-notifications/writer', () => {
  const actual = jest.requireActual('@/lib/services/host-notifications/writer')
  return { ...actual, postHostMessageWithTargets: jest.fn() }
})

import { buildOutwardCast, outwardOf, seatViewer, ROOM_VIEWER, OPERATOR_VIEWER } from '@/lib/characters/outward'
import { seatNameTerms } from '@/lib/characters/outward/seat-names'
import { buildDisguiseLedger } from '@/lib/disguises/ledger'
import { buildDisguiseSection } from '@/lib/disguises/prompt-section'
import { SpeakerNameBook } from '@/lib/chat/speaker-name-book'
import {
  buildAddContent,
  buildAddOpaqueContent,
  buildRemoveContent,
  buildRemoveOpaqueContent,
} from '@/lib/services/host-notifications/writer'
import { buildDisguiseSwapContent } from '@/lib/services/host-notifications/disguise-announcements'
import type { Character } from '@/lib/schemas/character.types'
import type { ChatParticipantBase } from '@/lib/schemas/chat.types'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'

const CANARIES = ['Wilhelmina', 'Mina', 'CANARY-IDENTITY', 'CANARY-DESCRIPTION', 'CANARY-BODY', 'she/her/her']

const wearer = {
  id: 'char-w',
  name: 'Wilhelmina',
  aliases: ['Mina'],
  pronouns: { subject: 'she', object: 'her', possessive: 'her' },
  identity: 'CANARY-IDENTITY: a duchess of some note.',
  description: 'CANARY-DESCRIPTION: speaks in clipped sentences.',
  physicalDescription: { id: 'pd-w', fullDescription: 'CANARY-BODY: tall, silver hair.', createdAt: 'x', updatedAt: 'x' },
  controlledBy: 'llm',
} as unknown as Character
const knower = { id: 'char-k', name: 'Kit', aliases: [], pronouns: null } as unknown as Character
const stranger = { id: 'char-s', name: 'Sam', aliases: [], pronouns: null } as unknown as Character
const operator = { id: 'char-o', name: 'Oswin', aliases: [], pronouns: null, description: 'The operator.' } as unknown as Character

function seat(id: string, characterId: string, controlledBy: 'llm' | 'user' = 'llm'): ChatParticipantBase {
  return { id, type: 'CHARACTER', characterId, controlledBy, status: 'active', displayOrder: 0 } as unknown as ChatParticipantBase
}
const participants = [seat('seat-w', 'char-w'), seat('seat-k', 'char-k'), seat('seat-s', 'char-s'), seat('seat-o', 'char-o', 'user')]
const chat = { id: 'chat-1', participants }
const characters = new Map([[wearer.id, wearer], [knower.id, knower], [stranger.id, stranger], [operator.id, operator]])

const snapshot = {
  disguiseId: '22222222-2222-4222-8222-222222222222',
  name: 'Count Orlov',
  aliases: ['the Count'],
  pronouns: { subject: 'he', object: 'him', possessive: 'his' },
  age: 54,
  identity: 'A Russian count of uncertain fortune.',
  description: 'Laughs too loudly.',
  physicalDescription: 'A bearded man in evening dress.',
  physicalPrompts: {},
  humanoid: true,
  wearerNotes: 'Keep the accent.',
  outfit: [],
  portraitImageId: null,
  source: null,
  takenAt: '2026-12-02T10:00:00.000Z',
}
function onRow(participantId: string, characterId: string, knownTo: ChatDisguiseTimelineRow['knownTo']): ChatDisguiseTimelineRow {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    chatId: 'chat-1',
    participantId,
    characterId,
    entryIndex: 0,
    effectiveAt: '2026-12-02T10:00:00.000Z',
    kind: 'on',
    disguiseId: snapshot.disguiseId,
    disguiseName: snapshot.name,
    snapshot,
    announcement: 'swap',
    knownTo,
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: '2026-12-02T10:00:00.000Z',
  }
}
const ledger = buildDisguiseLedger([onRow('seat-w', 'char-w', ['seat-k'])])

function leaks(text: string): string[] {
  return CANARIES.filter((c) => text.includes(c))
}

describe('the door with a wearing on', () => {
  it('the wearer sees themself; someone in on it sees the disguise placed; a stranger and the room cannot place it', () => {
    const own = buildOutwardCast(chat, seatViewer('seat-w'), characters, { ledger }).seat('seat-w')!
    expect(own.outward.name).toBe('Wilhelmina')

    const known = buildOutwardCast(chat, seatViewer('seat-k'), characters, { ledger }).seat('seat-w')!
    expect(known.outward.name).toBe('Count Orlov')
    expect(known.outward.knownCharacterId).toBe('char-w')

    for (const viewer of [seatViewer('seat-s'), ROOM_VIEWER]) {
      const seen = buildOutwardCast(chat, viewer, characters, { ledger }).seat('seat-w')!
      expect(seen.outward.name).toBe('Count Orlov')
      expect(seen.outward.knownCharacterId).toBeNull()
      expect(seen.outward.publicProgressions).toEqual([])
      expect(leaks(JSON.stringify(seen.outward))).toEqual([])
    }

    const op = buildOutwardCast(chat, OPERATOR_VIEWER, characters, { ledger }).seat('seat-w')!
    expect(op.outward.knownCharacterId).toBe('char-w')
  })

  it('the wearer is not present to a stranger; the disguise is', () => {
    const strangerCast = buildOutwardCast(chat, seatViewer('seat-s'), characters, { ledger })
    expect(strangerCast.isPresent({ id: 'char-w' })).toBe(false)
    expect(buildOutwardCast(chat, seatViewer('seat-k'), characters, { ledger }).isPresent({ id: 'char-w' })).toBe(true)
  })

  it('terms: a stranger gets only the worn names; the wearer and a knower get both', () => {
    const strangerTerms = buildOutwardCast(chat, seatViewer('seat-s'), characters, { ledger }).termsFor('seat-w')
    expect(strangerTerms).toEqual(['Count Orlov', 'the Count'])
    const ownTerms = buildOutwardCast(chat, seatViewer('seat-w'), characters, { ledger }).termsFor('seat-w')
    expect(ownTerms).toEqual(expect.arrayContaining(['Wilhelmina', 'Mina', 'Count Orlov', 'the Count']))
    const knownTerms = buildOutwardCast(chat, seatViewer('seat-k'), characters, { ledger }).termsFor('seat-w')
    expect(knownTerms).toEqual(expect.arrayContaining(['Wilhelmina', 'Count Orlov']))
  })

  it('a seat\'s name terms: the prefill carries the name in force; a stranger\'s foreign terms carry no canary', () => {
    const own = new Map(participants.map((p) => [p.id, characters.get(p.characterId!)!.name]))
    const names = new SpeakerNameBook(new Map([...own, ['seat-w', 'Count Orlov']]), own, ledger.nameSpans())
    const wearerTerms = seatNameTerms(buildOutwardCast(chat, seatViewer('seat-w'), characters, { ledger }), names, 'seat-w')!
    expect(wearerTerms.anchorName).toBe('Count Orlov')
    const strangerTerms = seatNameTerms(buildOutwardCast(chat, seatViewer('seat-s'), characters, { ledger }), names, 'seat-s')!
    expect(leaks(strangerTerms.foreignTerms.join(' '))).toEqual([])
  })
})

describe('{{user}} follows the operator\'s seat\'s face', () => {
  it('binds the disguise\'s name and description for every other seat', () => {
    const opLedger = buildDisguiseLedger([onRow('seat-o', 'char-o', [])])
    const binding = buildOutwardCast(chat, ROOM_VIEWER, characters, { ledger: opLedger }).userBinding()!
    expect(binding.name).toBe('Count Orlov')
    expect(binding.description).toBe('Laughs too loudly.')
  })
})

describe('the Host\'s announcements', () => {
  it('"left and joined" is byte-identical to a real removal followed by a real join', () => {
    const arriving = buildOutwardCast(chat, ROOM_VIEWER, characters, { ledger }).seat('seat-w')!.outward
    const swap = buildDisguiseSwapContent('Wilhelmina', arriving, 'Oswin')
    expect(swap.content).toBe(`${buildRemoveContent('Wilhelmina')}\n\n${buildAddContent(arriving, 'Oswin')}`)
    expect(swap.opaqueContent).toBe(`${buildRemoveOpaqueContent('Wilhelmina')}\n\n${buildAddOpaqueContent(arriving, 'Oswin')}`)
    // The arrival's card is the disguise's: nothing of the wearer but the departure line.
    const card = buildAddContent(arriving, 'Oswin')
    expect(leaks(card)).toEqual([])
    expect(card).not.toMatch(/disguise/i)
  })

  it('the join card of an undisguised character is unchanged by the door', () => {
    const plain = outwardOf(knower, ROOM_VIEWER)
    expect(buildAddContent(plain)).toBe('The Host welcomes Kit to the Salon.')
  })
})

describe('the disguise section', () => {
  const own = new Map(participants.map((p) => [p.id, characters.get(p.characterId!)!.name]))
  const namesNow = new Map([...own, ['seat-w', 'Count Orlov']])
  const present = participants.map((p) => p.id)

  it('tells the wearer who they are, who they appear to be and who knows', () => {
    const text = buildDisguiseSection({ ledger, participantId: 'seat-w', ownNames: own, namesNow, presentParticipantIds: present })
    expect(text).toContain('## Your disguise')
    expect(text).toContain('You are Wilhelmina. In this conversation you are disguised as Count Orlov.')
    expect(text).toContain('Kit knows who you are; nobody else does.')
    expect(text).toContain('For the part: Keep the accent.')
  })

  it('tells a seat in on it who is who, exactly once', () => {
    const text = buildDisguiseSection({ ledger, participantId: 'seat-k', ownNames: own, namesNow, presentParticipantIds: present })
    expect(text).toBe('## Who is who\nCount Orlov is Wilhelmina in disguise. The others present do not know.')
  })

  it('tells a stranger nothing', () => {
    expect(buildDisguiseSection({ ledger, participantId: 'seat-s', ownNames: own, namesNow, presentParticipantIds: present })).toBe('')
  })

  it('is absent in a chat with no wearings', () => {
    expect(buildDisguiseSection({ ledger: buildDisguiseLedger([]), participantId: 'seat-w', ownNames: own, namesNow, presentParticipantIds: present })).toBe('')
  })
})
