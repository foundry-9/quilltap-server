/**
 * SillyTavern chat import: every imported line belongs to the seat of the
 * character who spoke it, and a message's reasoning and model come across.
 */

import { importMultiCharacterChat, stMessageExtras } from '@/lib/import/sillytavern-import-service'
import { exportSTChat } from '@/lib/sillytavern/chat'
import type { RepositoryContainer } from '@/lib/repositories/factory'

jest.mock('@/lib/chat/context-summary', () => ({ generateContextSummaryAsync: jest.fn() }))
jest.mock('@/lib/background-jobs', () => ({
  enqueueMemoryExtractionBatch: jest.fn(),
  ensureProcessorRunning: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/turn-transcript', () => ({
  listExtractionTurns: jest.fn(),
  loadChatMessageEvents: jest.fn(),
}))
jest.mock('@/lib/api/middleware/enrichment', () => ({ enrichWithDefaultImage: jest.fn(async () => null) }))
jest.mock('@/lib/instance-settings', () => ({ getInstanceSettings: jest.fn(async () => ({ defaultRoleplayTemplateId: null })) }))

function fakeRepos() {
  const added: Array<Record<string, any>> = []
  let createdChat: Record<string, any> | null = null
  const characters: Record<string, { id: string; name: string; tags: string[]; defaultImageId: null }> = {
    'char-ada': { id: 'char-ada', name: 'Ada', tags: [], defaultImageId: null },
    'char-bram': { id: 'char-bram', name: 'Bram', tags: [], defaultImageId: null },
    'char-player': { id: 'char-player', name: 'Wren', tags: [], defaultImageId: null },
  }
  const repos = {
    characters: { findById: jest.fn(async (id: string) => characters[id] ?? null) },
    connections: { findById: jest.fn(async () => ({ id: 'profile-1', tags: [] })) },
    roleplayTemplates: { findById: jest.fn(async () => null) },
    tags: { findAll: jest.fn(async () => []) },
    chats: {
      create: jest.fn(async (data: Record<string, any>) => {
        createdChat = { ...data, id: 'chat-1', createdAt: 'now', updatedAt: 'now' }
        return createdChat
      }),
      addMessage: jest.fn(async (_chatId: string, message: Record<string, any>) => {
        added.push(message)
      }),
      update: jest.fn(async () => createdChat),
      getMessages: jest.fn(async () => added),
    },
  }
  return { repos: repos as unknown as RepositoryContainer, added, chat: () => createdChat }
}

describe('importMultiCharacterChat attribution', () => {
  it('gives each message the participant id of its speaker', async () => {
    const { repos, added, chat } = fakeRepos()
    await importMultiCharacterChat(
      'user-1',
      {
        chatData: {
          messages: [
            { name: 'Wren', is_user: true, is_name: true, send_date: 1, mes: 'Hello both.' },
            { name: 'Ada', is_user: false, is_name: true, send_date: 2, mes: 'Hello, Wren.', extra: { reasoning: 'Be polite.', model: 'some-model' } },
            { name: 'Bram', is_user: false, is_name: true, send_date: 3, mes: 'Evening.', swipes: ['Evening.', 'Hm.'], swipe_id: 0, swipe_info: [
              { send_date: 3, gen_started: 3, gen_finished: 3, extra: { reasoning: 'First swipe.' } },
              { send_date: 4, gen_started: 4, gen_finished: 4, extra: {} },
            ] },
            { name: 'Ada (alt)', is_user: false, is_name: true, send_date: 5, mes: 'Also Ada.' },
          ],
        },
        mappings: [
          { speakerName: 'Wren', isUser: true, mappingType: 'existing_character', entityId: 'char-player', controlledBy: 'user' },
          { speakerName: 'Ada', isUser: false, mappingType: 'existing_character', entityId: 'char-ada', controlledBy: 'llm' },
          { speakerName: 'Bram', isUser: false, mappingType: 'existing_character', entityId: 'char-bram', controlledBy: 'llm' },
          { speakerName: 'Ada (alt)', isUser: false, mappingType: 'existing_character', entityId: 'char-ada', controlledBy: 'llm' },
        ],
        defaultConnectionProfileId: 'profile-1',
      },
      repos,
    )

    const participants = chat()!.participants as Array<{ id: string; characterId: string }>
    // Two speakers mapped to Ada share one seat.
    expect(participants.map((p) => p.characterId)).toEqual(['char-player', 'char-ada', 'char-bram'])
    const seat = (characterId: string) => participants.find((p) => p.characterId === characterId)!.id

    expect(added.map((m) => m.participantId)).toEqual([
      seat('char-player'),
      seat('char-ada'),
      seat('char-bram'),
      seat('char-bram'),
      seat('char-ada'),
    ])
    expect(added[1]).toMatchObject({ reasoningContent: 'Be polite.', modelName: 'some-model' })
    expect(added[2]).toMatchObject({ swipeIndex: 0, reasoningContent: 'First swipe.' })
    expect(added[3].reasoningContent).toBeUndefined()
  })
})

describe('stMessageExtras', () => {
  it('ignores empty and non-string values', () => {
    expect(stMessageExtras(undefined)).toEqual({})
    expect(stMessageExtras({ reasoning: '  ', model: 4 })).toEqual({})
  })
})

describe('exportSTChat extras', () => {
  it('writes reasoning and model where SillyTavern reads them, without Quilltap bookkeeping', () => {
    const created = new Date('2026-03-01T00:00:00Z')
    const result = exportSTChat(
      { createdAt: created, sillyTavernMetadata: {} },
      [
        {
          id: 'm1',
          role: 'ASSISTANT',
          content: 'Hi.',
          createdAt: created,
          swipeGroupId: null,
          rawResponse: { speakerName: 'Ada', api: 'openai' },
          reasoningContent: 'Thinking.',
          modelName: 'model-x',
        },
        { id: 'm2', role: 'USER', content: 'Yo.', createdAt: created, swipeGroupId: null, rawResponse: null },
      ],
      'Ada',
    )
    expect(result.messages[0].extra).toEqual({ api: 'openai', reasoning: 'Thinking.', model: 'model-x' })
    expect(result.messages[1].extra).toBeUndefined()
  })
})
