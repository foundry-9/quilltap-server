/**
 * The staff's opening posts check for their own row only when the opening is
 * resuming. A continuation's replayed history carries the source chat's Host
 * scenario and Prospero rows; a first opening must still post its own (found
 * live on V4test: the continuation lost its Host scenario).
 *
 * The Host's introduction of the operator's character tells the room the
 * seat's outward face: a disguised seat is introduced by the disguise's name
 * and description, never the wearer's (found live on Friday: the name was the
 * disguise's but the description was the wearer's own, and the room knew him).
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = () => logger
  return { logger }
})
jest.mock('@/lib/services/host-notifications/writer', () => ({
  postHostScenarioAnnouncement: jest.fn(async () => null),
  postHostUserCharacterAnnouncement: jest.fn(async () => null),
}))
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/disguises/ledger-loader', () => ({ loadDisguiseLedger: jest.fn() }))
jest.mock('@/lib/services/prospero-notifications/writer', () => ({
  loadProsperoProjectContext: jest.fn(async () => null),
  loadProsperoGeneralContext: jest.fn(async () => ({ name: 'Quilltap General' })),
  postProsperoContextAnnouncement: jest.fn(async () => null),
  postProsperoGroupContextWhisper: jest.fn(async () => null),
}))

import { postHostScenarioOpening, postHostUserCharacterOpening, postProsperoOpening } from '@/lib/chat/opening/staff'
import { postHostScenarioAnnouncement, postHostUserCharacterAnnouncement } from '@/lib/services/host-notifications/writer'
import { getRepositories } from '@/lib/repositories/factory'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import { buildDisguiseLedger } from '@/lib/disguises/ledger'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import { postProsperoContextAnnouncement } from '@/lib/services/prospero-notifications/writer'

const replayed = [
  { type: 'message', role: 'ASSISTANT', systemSender: 'host', systemKind: 'scenario', content: 'The old scene.' },
  { type: 'message', role: 'ASSISTANT', systemSender: 'prospero', systemKind: 'general-context', content: 'Shelf.' },
]
const repos = { chats: { getMessages: jest.fn(async () => replayed) } } as never
const chat = { id: 'chat-1', projectId: null, scenarioText: 'The new scene.', participants: [] } as never

beforeEach(() => jest.clearAllMocks())

describe('staff opening posts', () => {
  it('post their own rows on a first opening, whatever the replayed history holds', async () => {
    await postHostScenarioOpening(repos, chat, { resuming: false })
    await postProsperoOpening(repos, chat, { resuming: false })
    expect(postHostScenarioAnnouncement).toHaveBeenCalledWith({ chatId: 'chat-1', scenarioText: 'The new scene.' })
    expect(postProsperoContextAnnouncement).toHaveBeenCalledTimes(1)
  })

  it('skip a row the chat already has when resuming', async () => {
    await postHostScenarioOpening(repos, chat, { resuming: true })
    await postProsperoOpening(repos, chat, { resuming: true })
    expect(postHostScenarioAnnouncement).not.toHaveBeenCalled()
    expect(postProsperoContextAnnouncement).not.toHaveBeenCalled()
  })
})

describe("the Host's introduction of the operator's character", () => {
  const wearer = {
    id: 'char-o',
    name: 'Wilhelmina',
    aliases: ['Mina'],
    pronouns: { subject: 'she', object: 'her', possessive: 'her' },
    description: 'CANARY-DESCRIPTION: speaks in clipped sentences.',
  }
  const friend = { id: 'char-f', name: 'Kit', aliases: [], pronouns: null }
  const seats = [
    { id: 'seat-f', type: 'CHARACTER', characterId: 'char-f', controlledBy: 'llm', status: 'active', displayOrder: 0 },
    { id: 'seat-o', type: 'CHARACTER', characterId: 'char-o', controlledBy: 'user', status: 'active', displayOrder: 1 },
  ]
  const openingChat = { id: 'chat-2', projectId: null, participants: seats } as never
  const wearing: ChatDisguiseTimelineRow = {
    id: '33333333-3333-4333-8333-333333333333',
    chatId: 'chat-2',
    participantId: 'seat-o',
    characterId: 'char-o',
    entryIndex: 0,
    effectiveAt: '1970-01-01T00:00:00.000Z',
    kind: 'on',
    disguiseId: '22222222-2222-4222-8222-222222222222',
    disguiseName: 'Count Orlov',
    snapshot: {
      disguiseId: '22222222-2222-4222-8222-222222222222',
      name: 'Count Orlov',
      aliases: [],
      pronouns: { subject: 'he', object: 'him', possessive: 'his' },
      age: null,
      identity: 'A Russian count of uncertain fortune.',
      description: 'Laughs too loudly.',
      physicalDescription: 'A bearded man in evening dress.',
      physicalPrompts: {},
      humanoid: true,
      wearerNotes: null,
      outfit: [],
      portraitImageId: null,
      source: null,
      takenAt: '2026-12-02T10:00:00.000Z',
    },
    announcement: 'arrival',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'chat-start',
    createdAt: '2026-12-02T10:00:00.000Z',
  } as never

  beforeEach(() => {
    ;(getRepositories as jest.Mock).mockReturnValue({
      characters: { findByIds: jest.fn(async () => [wearer, friend]) },
    })
  })

  it("introduces a disguised seat by the disguise's name and description, with nothing of the wearer", async () => {
    ;(loadDisguiseLedger as jest.Mock).mockResolvedValue(buildDisguiseLedger([wearing]))
    await postHostUserCharacterOpening(repos, openingChat, { resuming: false })
    expect(postHostUserCharacterAnnouncement).toHaveBeenCalledWith({
      chatId: 'chat-2',
      participantId: 'seat-o',
      userCharacterName: 'Count Orlov',
      userCharacterDescription: 'Laughs too loudly.',
    })
    const posted = JSON.stringify((postHostUserCharacterAnnouncement as jest.Mock).mock.calls)
    for (const canary of ['Wilhelmina', 'Mina', 'CANARY-DESCRIPTION']) expect(posted).not.toContain(canary)
  })

  it('introduces an undisguised seat by its own name and description', async () => {
    ;(loadDisguiseLedger as jest.Mock).mockResolvedValue(buildDisguiseLedger([]))
    await postHostUserCharacterOpening(repos, openingChat, { resuming: false })
    expect(postHostUserCharacterAnnouncement).toHaveBeenCalledWith({
      chatId: 'chat-2',
      participantId: 'seat-o',
      userCharacterName: 'Wilhelmina',
      userCharacterDescription: 'CANARY-DESCRIPTION: speaks in clipped sentences.',
    })
  })

  it('introduces every played seat, in cast order', async () => {
    ;(loadDisguiseLedger as jest.Mock).mockResolvedValue(buildDisguiseLedger([]))
    const twoPlayed = {
      id: 'chat-3',
      projectId: null,
      participants: [
        { ...seats[1], displayOrder: 2 },
        { ...seats[0], controlledBy: 'user', displayOrder: 1 },
      ],
    } as never
    await postHostUserCharacterOpening(repos, twoPlayed, { resuming: false })
    expect((postHostUserCharacterAnnouncement as jest.Mock).mock.calls.map((c) => c[0].userCharacterName))
      .toEqual(['Kit', 'Wilhelmina'])
  })

  // #690: a resumed opening matches each seat to its own row instead of counting.
  describe('when the opening resumes', () => {
    const twoPlayed = {
      id: 'chat-4',
      projectId: null,
      participants: [
        { ...seats[0], controlledBy: 'user', displayOrder: 1 },
        { ...seats[1], displayOrder: 2 },
      ],
    } as never
    const introRow = (participantId?: string) => ({
      type: 'message', role: 'ASSISTANT', systemSender: 'host', systemKind: 'user-character', content: 'Intro.',
      hostEvent: participantId ? { participantId } : null,
    })
    const resumingRepos = (rows: unknown[]) => ({ chats: { getMessages: jest.fn(async () => rows) } }) as never

    beforeEach(() => {
      ;(loadDisguiseLedger as jest.Mock).mockResolvedValue(buildDisguiseLedger([]))
    })

    it("introduces both seats once when the only row is a replayed one with no seat on it", async () => {
      await postHostUserCharacterOpening(resumingRepos([introRow()]), twoPlayed, { resuming: true })
      expect((postHostUserCharacterAnnouncement as jest.Mock).mock.calls.map((c) => c[0].participantId))
        .toEqual(['seat-f', 'seat-o'])
    })

    it('introduces only the seat whose own row is missing', async () => {
      await postHostUserCharacterOpening(resumingRepos([introRow(), introRow('seat-o')]), twoPlayed, { resuming: true })
      expect((postHostUserCharacterAnnouncement as jest.Mock).mock.calls.map((c) => c[0].participantId))
        .toEqual(['seat-f'])
    })

    it('posts nothing when every seat has its own row', async () => {
      await postHostUserCharacterOpening(
        resumingRepos([introRow('seat-o'), introRow('seat-f')]), twoPlayed, { resuming: true },
      )
      expect(postHostUserCharacterAnnouncement).not.toHaveBeenCalled()
    })
  })
})
