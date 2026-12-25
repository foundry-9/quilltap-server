/**
 * SillyTavern chat import: every imported line belongs to the seat of the
 * character who spoke it, and a message's reasoning and model come across.
 */

import { importLegacyChat, importMultiCharacterChat, stMessageExtras } from '@/lib/import/sillytavern-import-service'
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
  const characters: Record<string, Record<string, any>> = {
    'char-ada': { id: 'char-ada', name: 'Ada', tags: [], defaultImageId: null },
    'char-bram': { id: 'char-bram', name: 'Bram', tags: [], defaultImageId: null },
    'char-player': { id: 'char-player', name: 'Wren', tags: [], defaultImageId: null },
  }
  const repos = {
    characters: {
      findById: jest.fn(async (id: string) => characters[id] ?? null),
      create: jest.fn(async (data: Record<string, any>) => {
        const row = { ...data, id: `new-${data.name}` }
        characters[row.id] = row
        return row
      }),
    },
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
  return { repos: repos as unknown as RepositoryContainer, added, characters, chat: () => createdChat }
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
    // The swipe chosen in SillyTavern is the one that stands: the highest index.
    expect(added[2]).toMatchObject({ content: 'Evening.', swipeIndex: 1, reasoningContent: 'First swipe.' })
    expect(added[3]).toMatchObject({ content: 'Hm.', swipeIndex: 0 })
    expect(added[3].reasoningContent).toBeUndefined()
  })

  it("puts the line's own extra on the chosen swipe when the file has no swipe_info", async () => {
    const { repos, added } = fakeRepos()
    await importMultiCharacterChat(
      'user-1',
      {
        chatData: {
          messages: [
            { name: 'Ada', is_user: false, is_name: true, send_date: 1, mes: 'Two.', swipes: ['One.', 'Two.', 'Three.'], extra: { reasoning: 'For two.' } },
          ],
        },
        mappings: [{ speakerName: 'Ada', isUser: false, mappingType: 'existing_character', entityId: 'char-ada', controlledBy: 'llm' }],
        defaultConnectionProfileId: 'profile-1',
      },
      repos,
    )
    expect(added.map((m) => [m.content, m.swipeIndex, m.reasoningContent])).toEqual([
      ['One.', 0, undefined],
      ['Two.', 2, 'For two.'],
      ['Three.', 1, undefined],
    ])
  })
})

describe('importMultiCharacterChat control of new characters (#915)', () => {
  const messages = [
    { name: 'Wren', is_user: true, is_name: true, send_date: 1, mes: 'Hello.' },
    { name: 'Ada', is_user: false, is_name: true, send_date: 2, mes: 'Hello, Wren.' },
  ]
  type Mappings = Parameters<typeof importMultiCharacterChat>[1]['mappings']

  async function run(mappings: Mappings) {
    const fake = fakeRepos()
    await importMultiCharacterChat(
      'user-1',
      { chatData: { messages }, mappings, defaultConnectionProfileId: 'profile-1' },
      fake.repos,
    )
    const seats = fake.chat()!.participants as Array<Record<string, any>>
    return { characters: fake.characters, seat: (id: string) => seats.find((s) => s.characterId === id) }
  }

  it('saves each new character under the control its speaker was given', async () => {
    const { characters, seat } = await run([
      { speakerName: 'Wren', isUser: true, mappingType: 'create_character', controlledBy: 'user' },
      { speakerName: 'Ada', isUser: false, mappingType: 'create_character', controlledBy: 'llm' },
    ])
    expect(characters['new-Wren']).toMatchObject({ controlledBy: 'user', defaultConnectionProfileId: null })
    expect(seat('new-Wren')).toMatchObject({ controlledBy: 'user', connectionProfileId: null })
    expect(characters['new-Ada']).toMatchObject({ controlledBy: 'llm', defaultConnectionProfileId: 'profile-1' })
    expect(seat('new-Ada')).toMatchObject({ controlledBy: 'llm', connectionProfileId: 'profile-1' })
  })

  it('treats a persona mapping that names no controller as the user, row and seat', async () => {
    const ada = { speakerName: 'Ada', isUser: false, mappingType: 'existing_character', entityId: 'char-ada', controlledBy: 'llm' } as const
    const created = await run([{ speakerName: 'Wren', isUser: true, mappingType: 'create_persona' }, ada])
    expect(created.characters['new-Wren'].controlledBy).toBe('user')
    expect(created.seat('new-Wren')).toMatchObject({ controlledBy: 'user', connectionProfileId: null })

    const existing = await run([{ speakerName: 'Wren', isUser: true, mappingType: 'existing_persona', entityId: 'char-player' }, ada])
    expect(existing.seat('char-player')).toMatchObject({ controlledBy: 'user', connectionProfileId: null })
  })
})

describe("each swipe keeps its own reasoning and model (#1028)", () => {
  const chatData = {
    messages: [
      {
        name: 'Ada', is_user: false, is_name: true, send_date: 1000, mes: 'One.',
        swipes: ['One.', 'Two.', 'Three.'],
        swipe_id: 0,
        extra: { reasoning: 'For one.', model: 'model-one', api: 'api-one' },
        swipe_info: [
          { send_date: 1000, gen_started: 1000, gen_finished: 1000 },
          { send_date: 2000, gen_started: 2000, gen_finished: 2000, extra: { reasoning: 'For two.', model: 'model-two' } },
          { send_date: 3000, gen_started: 3000, gen_finished: 3000, extra: {} },
        ],
      },
    ],
  }

  it.each([
    ['single-character', (repos: RepositoryContainer) =>
      importLegacyChat({ chatData, characterId: 'char-ada', connectionProfileId: 'profile-1' }, repos)],
    ['wizard', (repos: RepositoryContainer) =>
      importMultiCharacterChat(
        'user-1',
        {
          chatData,
          mappings: [{ speakerName: 'Ada', isUser: false, mappingType: 'existing_character', entityId: 'char-ada', controlledBy: 'llm' }],
          defaultConnectionProfileId: 'profile-1',
        },
        repos,
      )],
  ])('through the %s import, and back out', async (_label, runImport) => {
    const { repos, added } = fakeRepos()
    await runImport(repos)

    expect(added.map((m) => [m.content, m.reasoningContent, m.modelName, Date.parse(m.createdAt)])).toEqual([
      ['One.', 'For one.', 'model-one', 1000],
      ['Two.', 'For two.', 'model-two', 2000],
      ['Three.', undefined, undefined, 3000],
    ])

    const [line] = exportSTChat(
      { createdAt: new Date(0), sillyTavernMetadata: {} },
      added.map((m) => ({ ...m, createdAt: new Date(m.createdAt) })),
      'Ada',
    ).messages
    const lineExtra = { reasoning: 'For one.', model: 'model-one', api: 'api-one' }
    expect(line).toMatchObject({ mes: 'One.', swipes: ['Two.', 'Three.', 'One.'], swipe_id: 2 })
    expect(line.extra).toEqual(lineExtra)
    expect(line.swipe_info!.map((i) => [i.send_date, i.extra])).toEqual([
      [2000, { reasoning: 'For two.', model: 'model-two' }],
      [3000, {}],
      [1000, lineExtra],
    ])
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
