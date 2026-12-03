/**
 * Tests for the trailing-sections message and the turn notes.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  logger.child = () => logger
  return { logger }
})

import { buildReferentSections, buildTurnNotes, composeTrailingMessage, type TrailingSections } from '@/lib/chat/context/turn-trailing'
import { SpeakerNameBook } from '@/lib/chat/speaker-name-book'
import { getRepositories } from '@/lib/repositories/factory'
import type { Character, ChatMetadataBase, ChatParticipantBase } from '@/lib/schemas/types'
import { NOTHING_TO_ADD_SENTINEL } from '@/lib/chat/turn-manager/skip-signal'
import { YIELD_SENTINEL } from '@/lib/chat/turn-manager/yield-signal'

const none: TrailingSections = {
  coreWhisper: '',
  recall: '',
  mail: '',
  progressions: '',
  inventory: '',
  inform: null,
  referentLedger: '',
  closingEcho: '',
  turnSkip: '',
  turnYield: '',
}

const every: TrailingSections = {
  coreWhisper: 'CORE',
  recall: 'RECALL',
  mail: 'MAIL',
  progressions: 'PROGRESSIONS',
  inventory: 'INVENTORY',
  inform: 'INFORM',
  establishedFacts: 'FACTS',
  docReferences: 'DOCREFS',
  referentLedger: 'LEDGER',
  closingEcho: 'ECHO',
  turnSkip: 'SKIP',
  turnYield: 'YIELD',
  storyteller: 'STORYTELLER',
}
const ORDER = ['CORE', 'RECALL', 'MAIL', 'PROGRESSIONS', 'INVENTORY', 'INFORM', 'FACTS', 'DOCREFS', 'LEDGER', 'ECHO', 'SKIP', 'YIELD', 'STORYTELLER']

describe('composeTrailingMessage', () => {
  it('is the bare user message when there are no sections', () => {
    expect(composeTrailingMessage({ newUserMessage: 'Hello', sections: none, narrationAnchor: '' })).toEqual({
      role: 'user',
      content: 'Hello',
      name: undefined,
      metadata: { isUserTurn: true },
    })
  })

  it('is absent with neither a user message nor any section', () => {
    expect(composeTrailingMessage({ sections: none, narrationAnchor: '' })).toBeNull()
  })

  it('appends every section to the user message in the one order, rule-separated', () => {
    const message = composeTrailingMessage({ newUserMessage: 'Hello', newUserName: 'Charlie', sections: every, narrationAnchor: 'ANCHOR' })
    expect(message?.content).toBe(['Hello', ...ORDER].join('\n\n---\n\n'))
    expect(message?.name).toBe('Charlie')
  })

  it('carries the same order on its own, scene note first, on a turn with no user message', () => {
    const message = composeTrailingMessage({ sections: every, narrationAnchor: 'ANCHOR' })
    expect(message).toEqual({ role: 'user', content: ['ANCHOR', ...ORDER].join('\n\n---\n\n') })
  })
})

describe('buildTurnNotes', () => {
  it('builds neither note by default', () => {
    expect(buildTurnNotes({ operatorName: 'Charlie', chatId: 'chat' })).toEqual({ turnSkip: '', turnYield: '', turnOpening: '' })
  })

  it('offers the pass and the yield with their sentinels', () => {
    const notes = buildTurnNotes({
      turnSkip: { offerSkip: true, recentlyAddressed: true, characterName: 'Friday' },
      offerYield: true,
      operatorName: 'Charlie',
      chatId: 'chat',
    })
    expect(notes.turnSkip).toContain(NOTHING_TO_ADD_SENTINEL)
    expect(notes.turnSkip).toContain('Friday appears to have been directly addressed')
    expect(notes.turnYield).toContain(YIELD_SENTINEL)
    expect(notes.turnYield).toContain('Charlie has raised a hand')
  })
})

describe('buildTurnNotes — the opening', () => {
  it('adds the opening note on a chat\'s first line, addressed to the operator', () => {
    const notes = buildTurnNotes({ opening: true, operatorName: 'Charlie', chatId: 'chat' })
    expect(notes.turnOpening).toContain('Turn note from the Salon')
    expect(notes.turnOpening).toContain('The chat is beginning now')
    expect(notes.turnOpening).toContain('invite Charlie to engage')
    expect(notes.turnSkip).toBe('')
  })
})

describe('buildReferentSections — a line carries the name it was spoken under', () => {
  const participants = [
    { id: 'seat-m', type: 'CHARACTER', characterId: 'char-m', controlledBy: 'llm', status: 'active', displayOrder: 0 },
    { id: 'seat-l', type: 'CHARACTER', characterId: 'char-l', controlledBy: 'llm', status: 'active', displayOrder: 1 },
    { id: 'seat-u', type: 'CHARACTER', characterId: 'char-u', controlledBy: 'user', status: 'active', displayOrder: 2 },
  ] as unknown as ChatParticipantBase[]
  const person = (id: string, name: string) => ({ id, name, aliases: [], pronouns: null, physicalDescription: null })
  const workspace = [person('char-m', 'Mara'), person('char-l', 'Lorian'), person('char-u', 'Pip'), person('char-t', 'Tess')]

  // Mara went by "Captain Ashby Vane" from 10:00 to 11:00, and by her own name since.
  const own = new Map([['seat-m', 'Mara'], ['seat-l', 'Lorian'], ['seat-u', 'Pip']])
  const speakerNames = new SpeakerNameBook(own, own, new Map([
    ['seat-m', [{ from: '2026-12-02T10:00:00.000Z', to: '2026-12-02T11:00:00.000Z', name: 'Captain Ashby Vane' }]],
  ]))

  beforeEach(() => {
    jest.mocked(getRepositories).mockReturnValue({
      disguiseTimeline: { findByChatId: jest.fn(async () => []) },
      characters: { findByIdRaw: jest.fn(async () => { throw new Error('the caller handed the names down') }) },
    } as never)
  })

  it('labels a line spoken under a disguise since taken off by the disguise', async () => {
    const events = [
      { type: 'message', role: 'ASSISTANT', participantId: 'seat-m', content: 'Has anyone seen Tess about?', createdAt: '2026-12-02T10:30:00.000Z' },
      { type: 'message', role: 'USER', participantId: 'seat-u', content: 'Not since the harbour.', createdAt: '2026-12-02T12:00:00.000Z' },
    ]
    const { referentLedger } = await buildReferentSections({
      chat: { id: 'chat-1', participants } as unknown as ChatMetadataBase,
      userId: 'user-1',
      character: workspace[1] as unknown as Character,
      userCharacter: { name: 'Pip' },
      respondingParticipant: participants[1],
      allParticipants: participants,
      transcript: { events: async () => events as never },
      workspaceCharacters: Promise.resolve(workspace as never),
      speakerNames,
    })
    expect(referentLedger).toContain('**Tess**')
    expect(referentLedger).toContain('by Captain Ashby Vane')
    expect(referentLedger).not.toContain('by Mara')
  })
})
