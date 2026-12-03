/**
 * @jest-environment node
 *
 * The scene state's outward overlay decides by the face an entry was written
 * under against the face the room sees now: after a disguise comes off, the
 * stored entry (written under the disguise) is re-dressed in the real name and
 * its old action dropped; a plain rename keeps the action.
 */

import { buildTurnSceneState } from '@/lib/chat/context/turn-scene-state'
import { buildDisguiseLedger } from '@/lib/disguises/ledger'
import { getRepositories } from '@/lib/repositories/factory'
import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import type { ChatDisguiseTimelineRow } from '@/lib/schemas/chat-disguise-timeline.types'
import type { ChatMetadataBase } from '@/lib/schemas/types'

jest.mock('@/lib/disguises/ledger-loader', () => ({ loadDisguiseLedger: jest.fn() }))

const mara = { id: 'char-m', name: 'Mara', aliases: [], pronouns: null, physicalDescription: null }
const lorian = { id: 'char-l', name: 'Lorian', aliases: [], pronouns: null, physicalDescription: null }

const snapshot = {
  disguiseId: '22222222-2222-4222-8222-222222222222',
  name: 'Captain Ashby Vane',
  aliases: [],
  pronouns: null,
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
  takenAt: '2026-12-02T15:00:00.000Z',
}

function row(entryIndex: number, kind: 'on' | 'off', effectiveAt: string): ChatDisguiseTimelineRow {
  return {
    id: `row-${entryIndex}`,
    chatId: 'chat-1',
    participantId: 'seat-m',
    characterId: 'char-m',
    entryIndex,
    effectiveAt,
    kind,
    disguiseId: kind === 'on' ? snapshot.disguiseId : null,
    disguiseName: kind === 'on' ? snapshot.name : null,
    snapshot: kind === 'on' ? snapshot : null,
    announcement: 'swap',
    knownTo: [],
    outfitEntryBefore: null,
    sourceMountPointId: null,
    sourcePath: null,
    hostMessageId: null,
    source: 'operator',
    createdAt: effectiveAt,
  } as unknown as ChatDisguiseTimelineRow
}

function chatWithScene(maraEntryName: string): ChatMetadataBase {
  return {
    id: 'chat-1',
    participants: [
      { id: 'seat-m', type: 'CHARACTER', characterId: 'char-m', controlledBy: 'llm', status: 'active', displayOrder: 0 },
      { id: 'seat-l', type: 'CHARACTER', characterId: 'char-l', controlledBy: 'llm', status: 'active', displayOrder: 1 },
    ],
    sceneState: {
      location: 'The customs-house steps',
      updatedAt: '2026-12-02T15:30:00.000Z',
      updatedAtMessageCount: 10,
      characters: [
        { characterId: 'char-m', characterName: maraEntryName, action: 'The captain tips his hat.', clothing: 'A wool coat', appearance: null },
        { characterId: 'char-l', characterName: 'Lorian', action: 'Lorian climbs the steps.', clothing: 'A waistcoat', appearance: null },
      ],
    },
    commonplaceSceneCache: null,
  } as unknown as ChatMetadataBase
}

async function sceneWith(rows: ChatDisguiseTimelineRow[], maraEntryName: string, maraNow = mara): Promise<string> {
  jest.mocked(getRepositories).mockReturnValue({
    characters: { findByIds: jest.fn(async () => [maraNow, lorian]) },
    chats: { getEquippedOutfitForCharacter: jest.fn(async () => null), update: jest.fn() },
  } as never)
  jest.mocked(loadDisguiseLedger).mockResolvedValue(buildDisguiseLedger(rows))
  const built = await buildTurnSceneState({
    chat: chatWithScene(maraEntryName),
    provider: 'OPENAI',
    targetParticipantId: 'seat-l',
    sceneTime: null,
    projectMountPointIds: async () => [],
    warnings: [],
  })
  return built.content
}

describe('outward scene overlay', () => {
  it('re-dresses an entry written under a disguise once it has come off, dropping its action', async () => {
    const content = await sceneWith(
      [row(0, 'on', '2026-12-02T15:00:00.000Z'), row(1, 'off', '2026-12-02T15:45:00.000Z')],
      'Captain Ashby Vane',
    )
    expect(content).toContain('### Mara')
    expect(content).not.toContain('Captain Ashby Vane')
    expect(content).not.toContain('The captain tips his hat.')
    expect(content).toContain('Lorian climbs the steps.')
  })

  it('keeps an entry written under the disguise still worn', async () => {
    const content = await sceneWith([row(0, 'on', '2026-12-02T15:00:00.000Z')], 'Captain Ashby Vane')
    expect(content).toContain('### Captain Ashby Vane')
    expect(content).toContain('The captain tips his hat.')
  })

  it('keeps the action across a plain rename', async () => {
    const content = await sceneWith([], 'Mara', { ...mara, name: 'Mara Quill' })
    expect(content).toContain('The captain tips his hat.')
  })
})
