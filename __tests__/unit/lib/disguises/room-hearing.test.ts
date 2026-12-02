/**
 * @jest-environment node
 *
 * What the room heard (disguises spec, rule 2), found live in V4test:
 *
 * - The scene state's stored action for a seat, told before a disguise came
 *   in, is not shown under the disguise's name to the room.
 * - Recall's recent-window query reads only lines the responding seat could
 *   hear, never a whisper to another seat (the Host's private disguise note).
 * - The room-facing transcript (title, scene state, story background) drops
 *   every whisper.
 */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/disguises/ledger-loader', () => ({ loadDisguiseLedger: jest.fn() }))

import { getRepositories } from '@/lib/repositories/factory'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import { buildDisguiseLedger } from '@/lib/disguises/ledger'
import { buildTurnSceneState } from '@/lib/chat/context/turn-scene-state'
import { buildRecentWindowQuery } from '@/lib/chat/context/turn-recall'
import { extractRoomConversation } from '@/lib/memory/cheap-llm-tasks'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import type { ChatMetadataBase } from '@/lib/schemas/types'

const mara = { id: 'char-m', name: 'Mara', aliases: [], pronouns: null, physicalDescription: null }
const lorian = { id: 'char-l', name: 'Lorian', aliases: [], pronouns: null, physicalDescription: null }

const snapshot = {
  disguiseId: '22222222-2222-4222-8222-222222222222',
  name: 'Captain Ashby Vane',
  aliases: [],
  pronouns: { subject: 'he', object: 'him', possessive: 'his' },
  age: 58,
  identity: null,
  description: null,
  physicalDescription: null,
  physicalPrompts: {},
  humanoid: true,
  wearerNotes: null,
  outfit: [],
  portraitImageId: null,
  source: null,
  takenAt: '2026-12-02T15:21:06.000Z',
}

function onRow(effectiveAt: string): ChatDisguiseTimelineRow {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    chatId: 'chat-1',
    participantId: 'seat-m',
    characterId: 'char-m',
    entryIndex: 0,
    effectiveAt,
    kind: 'on',
    disguiseId: snapshot.disguiseId,
    disguiseName: snapshot.name,
    snapshot,
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: effectiveAt,
  }
}

function chatWithScene(sceneUpdatedAt: string): ChatMetadataBase {
  return {
    id: 'chat-1',
    participants: [
      { id: 'seat-m', type: 'CHARACTER', characterId: 'char-m', controlledBy: 'llm', status: 'active', displayOrder: 0 },
      { id: 'seat-l', type: 'CHARACTER', characterId: 'char-l', controlledBy: 'llm', status: 'active', displayOrder: 1 },
    ],
    sceneState: {
      location: 'The customs-house steps',
      updatedAt: sceneUpdatedAt,
      updatedAtMessageCount: 10,
      characters: [
        { characterId: 'char-m', characterName: 'Mara', action: "Mara's line has her nodding to Lorian.", clothing: 'A wool coat', appearance: null },
        { characterId: 'char-l', characterName: 'Lorian', action: 'Lorian climbs the steps.', clothing: 'A waistcoat', appearance: null },
      ],
    },
    commonplaceSceneCache: null,
  } as unknown as ChatMetadataBase
}

beforeEach(() => {
  jest.mocked(getRepositories).mockReturnValue({
    characters: { findByIds: jest.fn(async () => [mara, lorian]) },
    chats: { getEquippedOutfitForCharacter: jest.fn(async () => null), update: jest.fn() },
  } as never)
})

async function sceneFor(sceneUpdatedAt: string, wornAt: string): Promise<string> {
  jest.mocked(loadDisguiseLedger).mockResolvedValue(buildDisguiseLedger([onRow(wornAt)]))
  const built = await buildTurnSceneState({
    chat: chatWithScene(sceneUpdatedAt),
    provider: 'OPENAI',
    targetParticipantId: 'seat-l',
    sceneTime: null,
    projectMountPointIds: async () => [],
    warnings: [],
  })
  return built.content
}

describe('the scene state under a disguise', () => {
  it('drops the action told before the disguise came in', async () => {
    const content = await sceneFor('2026-12-02T15:00:00.000Z', '2026-12-02T15:21:06.000Z')
    expect(content).toContain('### Captain Ashby Vane')
    expect(content).not.toContain('Mara')
    expect(content).toContain('Lorian climbs the steps.')
  })

  it('keeps an action the tracker told after the disguise came in', async () => {
    const content = await sceneFor('2026-12-02T16:00:00.000Z', '2026-12-02T15:21:06.000Z')
    expect(content).toContain('### Captain Ashby Vane')
    expect(content).toContain("Mara's line has her nodding to Lorian.")
  })
})

describe("recall's recent window", () => {
  const rows = [
    { role: 'ASSISTANT', content: 'Evening, shipmates.', participantId: 'seat-m' },
    { role: 'ASSISTANT', content: 'The Host murmurs to Mara alone: the disguise is on.', targetParticipantIds: ['seat-m'] },
    { role: 'USER', content: 'Who is the stranger?', participantId: 'seat-u' },
  ]

  it('leaves out a whisper to another seat', () => {
    const query = buildRecentWindowQuery(rows, undefined, 'seat-l')
    expect(query).toContain('Evening, shipmates.')
    expect(query).toContain('Who is the stranger?')
    expect(query).not.toContain('murmurs')
  })

  it('keeps a whisper to the responding seat', () => {
    expect(buildRecentWindowQuery(rows, undefined, 'seat-m')).toContain('murmurs')
  })
})

describe('the room-facing transcript', () => {
  it('drops every whisper, keeps public lines', () => {
    const lines = extractRoomConversation([
      { type: 'message', role: 'ASSISTANT', content: 'Evening, shipmates.', participantId: 'seat-m' },
      { type: 'message', role: 'ASSISTANT', content: 'The Host murmurs to Mara alone.', systemSender: 'host', targetParticipantIds: ['seat-m'] },
    ])
    expect(lines.map((l) => l.content)).toEqual(['Evening, shipmates.'])
  })
})
