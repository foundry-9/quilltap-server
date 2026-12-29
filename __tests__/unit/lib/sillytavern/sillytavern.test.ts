/**
 * SillyTavern Import/Export Unit Tests
 */

import {
  importSTCharacter,
  exportSTCharacter,
  STCharacterV2,
} from '@/lib/sillytavern/character'
import { chosenSwipeIndex, importSTChat, stChatDates, exportSTChat, exportSTChatAsJSONL, swipeExtra } from '@/lib/sillytavern/chat'
import { parseSTFile } from '@/lib/sillytavern/multi-char-parser'

describe('SillyTavern Character Import/Export', () => {
  const mockSTCharacter: STCharacterV2 = {
    name: 'Test Character',
    description: 'A test character description',
    personality: 'Friendly and helpful',
    scenario: 'Testing scenario',
    first_mes: 'Hello, I am Test Character!',
    mes_example: '<START>\n{{char}}: Example dialogue\n{{user}}: Example response',
    system_prompt: 'You are Test Character',
    creator: 'Test Creator',
    tags: ['test', 'example'],
  }

  const now = new Date().toISOString()
  const mockInternalCharacter = {
    id: '123',
    userId: 'user-456',
    name: 'Test Character',
    description: 'A test character description',
    personality: 'Friendly and helpful',
    scenarios: [{ id: 'test-scenario-id', title: 'Default', content: 'Testing scenario', createdAt: '2024-01-01T00:00:00.000Z', updatedAt: '2024-01-01T00:00:00.000Z' }],
    firstMessage: 'Hello, I am Test Character!',
    exampleDialogues: '<START>\n{{char}}: Example dialogue\n{{user}}: Example response',
    systemPrompts: [{
      id: 'prompt-1',
      name: 'Default',
      content: 'You are Test Character',
      isDefault: true,
      createdAt: now,
      updatedAt: now,
    }],
    avatarUrl: null,
    sillyTavernData: mockSTCharacter,
    createdAt: new Date(),
    updatedAt: new Date(),
  }

  describe('importSTCharacter', () => {
    it('should import SillyTavern character data', () => {
      const result = importSTCharacter(mockSTCharacter)

      expect(result.name).toBe('Test Character')
      expect(result.description).toBe('A test character description')
      expect(result.personality).toBe('Friendly and helpful')
      expect(result.scenarios).toHaveLength(1)
      expect(result.scenarios[0].content).toBe('Testing scenario')
      expect(result.firstMessage).toBe('Hello, I am Test Character!')
      expect(result.exampleDialogues).toBe('<START>\n{{char}}: Example dialogue\n{{user}}: Example response')
      expect(result.systemPrompts).toHaveLength(1)
      expect(result.systemPrompts[0].content).toBe('You are Test Character')
      expect(result.systemPrompts[0].isDefault).toBe(true)
      expect(result.sillyTavernData).toMatchObject(mockSTCharacter)
    })

    it('should handle character card format', () => {
      const cardFormat = {
        spec: 'chara_card_v2' as const,
        spec_version: '2.0' as const,
        data: mockSTCharacter,
      }

      const result = importSTCharacter(cardFormat)

      expect(result.name).toBe('Test Character')
      expect(result.sillyTavernData).toMatchObject(mockSTCharacter)
    })

    it('should handle missing optional fields', () => {
      const minimalCharacter: STCharacterV2 = {
        name: 'Minimal',
        description: 'Description',
        personality: 'Personality',
        scenario: 'Scenario',
        first_mes: 'First message',
        mes_example: '',
      }

      const result = importSTCharacter(minimalCharacter)

      expect(result.name).toBe('Minimal')
      expect(result.exampleDialogues).toBe('')
      expect(result.systemPrompts).toHaveLength(0)
    })
  })

  describe('exportSTCharacter', () => {
    it('should export character to SillyTavern format', () => {
      const result = exportSTCharacter(mockInternalCharacter)

      expect(result.spec).toBe('chara_card_v2')
      expect(result.spec_version).toBe('2.0')
      expect(result.data.name).toBe('Test Character')
      expect(result.data.description).toBe('A test character description')
      expect(result.data.first_mes).toBe('Hello, I am Test Character!')
    })

    it('should preserve original SillyTavern data', () => {
      const result = exportSTCharacter(mockInternalCharacter)

      expect(result.data.creator).toBe('Test Creator')
      expect(result.data.tags).toEqual(['test', 'example'])
    })

    it('should create new SillyTavern data if none exists', () => {
      const characterWithoutSTData = {
        ...mockInternalCharacter,
        sillyTavernData: null,
      }

      const result = exportSTCharacter(characterWithoutSTData)

      expect(result.spec).toBe('chara_card_v2')
      expect(result.data.creator).toBe('Quilltap')
    })

    it('exports the default the column names, not a disagreeing isDefault flag (#676)', () => {
      const result = exportSTCharacter({
        ...mockInternalCharacter,
        defaultSystemPromptId: 'casual',
        systemPrompts: [
          { id: 'formal', name: 'Formal', content: 'Speak formally.', isDefault: true, createdAt: now, updatedAt: now },
          { id: 'casual', name: 'Casual', content: 'Speak casually.', isDefault: false, createdAt: now, updatedAt: now },
        ],
      })

      expect(result.data.system_prompt).toBe('Speak casually.')
    })
  })
})

/** A moment a chat can have; the lines are dated in milliseconds after it. */
const DAY = Date.UTC(2024, 1, 3)

describe('SillyTavern Chat Import/Export', () => {
  const mockSTChat = {
    messages: [
      {
        name: 'User',
        is_user: true,
        is_name: true,
        send_date: Date.now(),
        mes: 'Hello!',
      },
      {
        name: 'Character',
        is_user: false,
        is_name: true,
        send_date: Date.now() + 1000,
        mes: 'Hi there!',
        swipes: ['Hi there!', 'Hello to you!', 'Greetings!'],
        swipe_id: 0,
      },
    ],
    chat_metadata: {
      note_prompt: 'Test note',
    },
  }

  const mockInternalChat = {
    id: 'chat-123',
    userId: 'user-456',
    characterId: 'char-789',
    personaId: null,
    connectionProfileId: 'profile-001',
    title: 'Test Chat',
    contextSummary: null,
    sillyTavernMetadata: { note_prompt: 'Test note' },
    createdAt: new Date(),
    updatedAt: new Date(),
    character: {
      id: 'char-789',
      name: 'Character',
    },
    persona: null,
  }

  const mockMessages = [
    {
      id: 'msg-1',
      chatId: 'chat-123',
      role: 'USER',
      content: 'Hello!',
      swipeGroupId: null,
      swipeIndex: 0,
      createdAt: new Date(),
      rawResponse: null,
    },
    {
      id: 'msg-2',
      chatId: 'chat-123',
      role: 'ASSISTANT',
      content: 'Hi there!',
      swipeGroupId: 'swipe-1',
      swipeIndex: 0,
      createdAt: new Date(),
      rawResponse: null,
    },
    {
      id: 'msg-3',
      chatId: 'chat-123',
      role: 'ASSISTANT',
      content: 'Hello to you!',
      swipeGroupId: 'swipe-1',
      swipeIndex: 1,
      createdAt: new Date(),
      rawResponse: null,
    },
  ]

  describe('importSTChat', () => {
    it('should import SillyTavern chat data', () => {
      const result = importSTChat(mockSTChat, 'char-789')

      expect(result.messages).toBeDefined()
      expect(result.metadata).toEqual({ note_prompt: 'Test note' })
    })

    it('should handle swipes correctly', () => {
      const result = importSTChat(mockSTChat, 'char-789')

      // Should create multiple message records for swipes
      const swipeMessages = result.messages.filter(
        (m: any) => m.swipeGroupId === 'swipe-1'
      )
      expect(swipeMessages.length).toBeGreaterThan(0)
    })

    // The highest swipeIndex is the variant that stands (#912).
    it.each([
      ['the first swipe', 0, 'One.', ['Two.', 'Three.', 'One.']],
      ['a middle swipe', 1, 'Two.', ['One.', 'Three.', 'Two.']],
      ['the last swipe', 2, 'Three.', ['One.', 'Two.', 'Three.']],
      ['no swipe_id, by the text shown', undefined, 'Two.', ['One.', 'Three.', 'Two.']],
      ['a swipe_id out of range, by the text shown', 7, 'One.', ['Two.', 'Three.', 'One.']],
      ['nothing that matches, the last swipe', -1, 'Other.', ['One.', 'Two.', 'Three.']],
    ])('gives the chosen swipe the highest index: %s', (_label, swipeId, mes, expected) => {
      const result = importSTChat(
        {
          messages: [
            { name: 'Ada', is_user: false, is_name: true, send_date: 1, mes, swipes: ['One.', 'Two.', 'Three.'], swipe_id: swipeId },
          ],
        },
        'char-789',
      )
      const byIndex = [...result.messages].sort((a: any, b: any) => a.swipeIndex - b.swipeIndex)
      expect(byIndex.map((m: any) => m.swipeIndex)).toEqual([0, 1, 2])
      expect(byIndex.map((m: any) => m.content)).toEqual(expected)
    })

    it('does not choose a swipe the file left empty', () => {
      expect(chosenSwipeIndex({ mes: 'Two.', swipes: [null as unknown as string, 'Two.', 'Three.'], swipe_id: 0 })).toBe(1)
    })
  })

  // A line's `extra` belongs to the swipe being shown (#1028).
  describe('swipeExtra', () => {
    const line = { mes: 'One.', swipes: ['One.', 'Two.'], swipe_id: 0, extra: { model: 'line-model', bookmark_link: 'b' } }
    const info = (extra?: Record<string, unknown>) => ({ send_date: 1, gen_started: 1, gen_finished: 1, extra })

    it.each([
      ['no swipe_info', undefined, line.extra, undefined],
      ['an empty extra for each swipe', [info({}), info({})], line.extra, undefined],
      ['no extra for either swipe', [info(), info()], line.extra, undefined],
      [
        'an extra for each swipe',
        [info({ model: 'own-one' }), info({ model: 'own-two' })],
        { model: 'own-one', bookmark_link: 'b' },
        { model: 'own-two' },
      ],
    ])('gives the line extra to the chosen swipe only: %s', (_label, swipe_info, chosen, rejected) => {
      expect(swipeExtra({ ...line, swipe_info }, 0)).toEqual(chosen)
      expect(swipeExtra({ ...line, swipe_info }, 1)).toEqual(rejected)
    })
  })

  describe('stChatDates', () => {
    const said = (send_date: unknown) => ({ name: 'Ada', is_user: false, is_name: true, send_date, mes: 'Well.' }) as never

    it('never begins a chat later than now, or what is said next would be older than its seats', () => {
      const tomorrow = Date.now() + 86_400_000
      for (const file of [
        { messages: [said(tomorrow)] },
        { messages: [said(tomorrow)], create_date: tomorrow },
        { messages: [], create_date: tomorrow },
        { messages: [said('one evening')], create_date: tomorrow },
      ]) {
        expect(stChatDates(file).startedAt.getTime()).toBeLessThanOrEqual(Date.now())
      }
    })

    it('dates a file that dates none of its lines by its create_date', () => {
      const { startedAt, lines } = stChatDates({ messages: [said('one evening'), said(undefined)], create_date: DAY + 5000 })
      expect([startedAt, ...lines.map((line) => line.said)].map(Number)).toEqual([DAY + 5000, DAY + 5000, DAY + 5000])
    })

    it('takes a very long file', () => {
      const { startedAt, lines } = stChatDates({ messages: Array.from({ length: 200_000 }, (_, at) => said(at % 2 ? DAY + 1000 + at : null)) })
      expect(lines).toHaveLength(200_000)
      expect(startedAt.getTime()).toBe(DAY + 1001)
    })
  })

  describe('importSTChat swipe_info', () => {
    it("takes each swipe's own time, else the line's, and skips a swipe that is not text", () => {
      const { messages } = importSTChat(
        {
          messages: [
            {
              name: 'Ada', is_user: false, is_name: true, send_date: DAY + 1000, mes: 'One.',
              swipes: ['One.', null as unknown as string, 'Three.'],
              swipe_id: 0,
              swipe_info: [{ send_date: DAY + 5000, gen_started: DAY + 5000, gen_finished: DAY + 5000 }],
            },
          ],
        },
        'char-1'
      )
      expect(messages.map((m: any) => [m.content, m.createdAt.getTime(), m.rawResponse])).toEqual([
        ['One.', DAY + 5000, null],
        ['Three.', DAY + 1000, null],
      ])
    })
  })

  describe('exportSTChat', () => {
    it('should export chat to SillyTavern format', () => {
      const result = exportSTChat(mockInternalChat, mockMessages, 'Character', 'User')

      expect(result.messages).toBeDefined()
      expect(result.chat_metadata).toEqual({ note_prompt: 'Test note' })
      expect(result.character_name).toBe('Character')
      expect(result.user_name).toBe('User')
    })

    it('should handle swipes in export', () => {
      const result = exportSTChat(mockInternalChat, mockMessages, 'Character', 'User')

      // Find the message with swipes
      const messageWithSwipes = result.messages.find((m) => m.swipes)

      if (messageWithSwipes) {
        expect(messageWithSwipes.swipes).toBeDefined()
        expect(messageWithSwipes.swipes!.length).toBeGreaterThan(1)
      }
    })

    describe('a regenerated reply (#912)', () => {
      const variant = (id: string, swipeIndex: number, content: string, reasoningContent: string) => ({
        id,
        role: 'ASSISTANT',
        content,
        swipeGroupId: 'group-1',
        swipeIndex,
        createdAt: new Date(1000 * (swipeIndex + 1)),
        rawResponse: null,
        reasoningContent,
      })
      const older = variant('v-old', 0, 'Rejected.', 'Old thought.')
      const newer = variant('v-new', 1, 'Kept.', 'New thought.')

      it.each([
        ['oldest first', [older, newer]],
        ['newest first', [newer, older]],
      ])('is written once, with the newest variant chosen, stored %s', (_label, stored) => {
        const after = { ...older, id: 'after', swipeGroupId: null, swipeIndex: null, content: 'Next.' }
        const result = exportSTChat(mockInternalChat, [...stored, after], 'Character', 'User')

        expect(result.messages.map((m) => m.mes)).toEqual(['Kept.', 'Next.'])
        expect(result.messages[0]).toMatchObject({
          swipes: ['Rejected.', 'Kept.'],
          swipe_id: 1,
          send_date: 2000,
          extra: { reasoning: 'New thought.' },
        })
        expect(result.messages[0].swipe_info!.map((i) => i.send_date)).toEqual([1000, 2000])
      })

      it('keeps the standing text through an import and an export', () => {
        const imported = importSTChat(
          {
            messages: [
              { name: 'Ada', is_user: false, is_name: true, send_date: 1, mes: 'One.', swipes: ['One.', 'Two.', 'Three.'], swipe_id: 0 },
            ],
          },
          'char-789',
        )
        const stored = imported.messages.map((m: any, i: number) => ({ ...m, id: `m-${i}` }))
        const result = exportSTChat(mockInternalChat, stored, 'Ada', 'User')

        expect(result.messages).toHaveLength(1)
        expect(result.messages[0]).toMatchObject({ mes: 'One.', swipes: ['Two.', 'Three.', 'One.'], swipe_id: 2 })
      })
    })

    it('should not include system messages', () => {
      const messagesWithSystem = [
        {
          id: 'sys-1',
          chatId: 'chat-123',
          role: 'SYSTEM',
          content: 'System prompt',
          swipeGroupId: null,
          swipeIndex: 0,
          createdAt: new Date(),
          rawResponse: null,
        },
        ...mockMessages,
      ]

      const result = exportSTChat(mockInternalChat, messagesWithSystem as any, 'Character', 'User')

      expect(result.messages.every((m) => !m.mes.includes('System prompt'))).toBe(true)
    })

    it('should attribute each message to its own participant in multi-character chats', () => {
      // Regression: every assistant line used to be stamped with the first
      // character's name. Each message must keep its real author.
      const participantNames = new Map<string, string>([
        ['participant-alice', 'Alice'],
        ['participant-bob', 'Bob'],
        ['participant-carol', 'Carol'], // user-controlled character
      ])

      const multiCharMessages = [
        {
          id: 'mc-1',
          role: 'USER',
          content: "Carol's line",
          swipeGroupId: null,
          swipeIndex: 0,
          createdAt: new Date(),
          rawResponse: null,
          participantId: 'participant-carol', // user-controlled character
        },
        {
          id: 'mc-2',
          role: 'ASSISTANT',
          content: "Alice's line",
          swipeGroupId: null,
          swipeIndex: 0,
          createdAt: new Date(),
          rawResponse: null,
          participantId: 'participant-alice',
        },
        {
          id: 'mc-3',
          role: 'ASSISTANT',
          content: "Bob's line",
          swipeGroupId: null,
          swipeIndex: 0,
          createdAt: new Date(),
          rawResponse: null,
          participantId: 'participant-bob',
        },
      ]

      const result = exportSTChat(
        mockInternalChat,
        multiCharMessages,
        'Alice', // primary / fallback name
        'Operator',
        participantNames
      )

      const byContent = (text: string) => result.messages.find((m) => m.mes === text)!

      // Each assistant message keeps its OWN speaker — not the first character's.
      expect(byContent("Alice's line").name).toBe('Alice')
      expect(byContent("Bob's line").name).toBe('Bob')

      // A user-controlled character exports under the character's name, not the
      // human operator's name.
      expect(byContent("Carol's line").name).toBe('Carol')
    })

    it('should fall back to role-based names when a message has no participantId', () => {
      // Legacy / single-character messages carry no participantId, so the
      // role-based character/user names still apply.
      const result = exportSTChat(mockInternalChat, mockMessages, 'Character', 'User', new Map())

      const userMsg = result.messages.find((m) => m.is_user)
      const assistantMsg = result.messages.find((m) => !m.is_user)
      expect(userMsg?.name).toBe('User')
      expect(assistantMsg?.name).toBe('Character')
    })
  })

  describe('exportSTChatAsJSONL', () => {
    it('should export chat as JSONL with header on first line', () => {
      const result = exportSTChatAsJSONL(mockInternalChat, mockMessages, 'Character', 'User')

      const lines = result.split('\n')
      expect(lines.length).toBeGreaterThan(1)

      // First line should be header with metadata
      const header = JSON.parse(lines[0])
      expect(header.user_name).toBe('User')
      expect(header.character_name).toBe('Character')
      expect(header.chat_metadata).toBeDefined()
      expect(header.create_date).toBeDefined()
    })

    it('should have individual messages on subsequent lines', () => {
      const result = exportSTChatAsJSONL(mockInternalChat, mockMessages, 'Character', 'User')

      const lines = result.split('\n')
      // Header + messages (3 messages, but 2 are swipes so should be 2 message lines)
      expect(lines.length).toBeGreaterThanOrEqual(2)

      // Each line after header should be a valid message object
      for (let i = 1; i < lines.length; i++) {
        const msg = JSON.parse(lines[i])
        expect(msg.name).toBeDefined()
        expect(msg.mes).toBeDefined()
        expect(typeof msg.is_user).toBe('boolean')
      }
    })

    it('should produce output that can be re-imported via parseSTFile', () => {
      const jsonlContent = exportSTChatAsJSONL(mockInternalChat, mockMessages, 'Character', 'User')

      // This should now work since parseSTFile handles JSONL properly
      const parsed = parseSTFile(jsonlContent, 'test.jsonl')

      expect(parsed.messages.length).toBeGreaterThan(0)
      expect(parsed.metadata.characterName).toBe('Character')
      expect(parsed.metadata.userName).toBe('User')
    })
  })
})

describe('SillyTavern File Format Detection', () => {
  describe('parseSTFile', () => {
    it('should parse JSON file with messages array', () => {
      const jsonContent = JSON.stringify({
        messages: [
          { name: 'User', is_user: true, mes: 'Hello!', send_date: Date.now() },
          { name: 'Bot', is_user: false, mes: 'Hi!', send_date: Date.now() },
        ],
        character_name: 'Bot',
        user_name: 'User',
      })

      const result = parseSTFile(jsonContent, 'test.json')

      expect(result.messages).toHaveLength(2)
      expect(result.metadata.characterName).toBe('Bot')
      expect(result.metadata.userName).toBe('User')
    })

    it('should parse JSON file even with .jsonl extension (Quilltap export format)', () => {
      // This simulates a Quilltap export which is JSON but has .jsonl extension
      const jsonContent = JSON.stringify({
        messages: [
          { name: 'User', is_user: true, mes: 'Hello!', send_date: Date.now() },
          { name: 'Character', is_user: false, mes: 'Hi there!', send_date: Date.now() },
        ],
        chat_metadata: { note_prompt: 'Test' },
        character_name: 'Character',
        user_name: 'User',
        create_date: Date.now(),
      }, null, 2) // Pretty-printed like Quilltap exports

      const result = parseSTFile(jsonContent, 'Character_chat_1234567890.jsonl')

      expect(result.messages).toHaveLength(2)
      expect(result.metadata.characterName).toBe('Character')
      expect(result.metadata.userName).toBe('User')
      expect(result.speakers).toHaveLength(2)
    })

    it('should parse actual JSONL format (line-delimited)', () => {
      const jsonlContent = [
        JSON.stringify({ chat_metadata: { note: 'test' }, character_name: 'Bot', user_name: 'User' }),
        JSON.stringify({ name: 'User', is_user: true, mes: 'Hello!', send_date: Date.now() }),
        JSON.stringify({ name: 'Bot', is_user: false, mes: 'Hi!', send_date: Date.now() }),
      ].join('\n')

      const result = parseSTFile(jsonlContent, 'chat.jsonl')

      expect(result.messages).toHaveLength(2)
      expect(result.metadata.characterName).toBe('Bot')
    })

    it('should parse array of messages format', () => {
      const arrayContent = JSON.stringify([
        { name: 'User', is_user: true, mes: 'Hello!', send_date: Date.now() },
        { name: 'Bot', is_user: false, mes: 'Hi!', send_date: Date.now() },
      ])

      const result = parseSTFile(arrayContent, 'test.json')

      expect(result.messages).toHaveLength(2)
    })

    it('should extract unique speakers correctly', () => {
      const jsonContent = JSON.stringify({
        messages: [
          { name: 'Alice', is_user: true, mes: 'Hello!', send_date: Date.now() },
          { name: 'Bob', is_user: false, mes: 'Hi!', send_date: Date.now() },
          { name: 'Alice', is_user: true, mes: 'How are you?', send_date: Date.now() },
          { name: 'Bob', is_user: false, mes: 'Good!', send_date: Date.now() },
        ],
      })

      const result = parseSTFile(jsonContent, 'test.json')

      expect(result.speakers).toHaveLength(2)
      expect(result.speakers.find(s => s.name === 'Alice')?.messageCount).toBe(2)
      expect(result.speakers.find(s => s.name === 'Bob')?.messageCount).toBe(2)
    })

    it('should throw error for empty files', () => {
      expect(() => parseSTFile('', 'test.json')).toThrow()
    })

    it('should throw error for files with no messages', () => {
      const noMessages = JSON.stringify({ chat_metadata: {} })

      expect(() => parseSTFile(noMessages, 'test.json')).toThrow('No messages found')
    })
  })
})
