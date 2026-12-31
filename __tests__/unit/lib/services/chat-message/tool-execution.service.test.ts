/**
 * Unit tests for tool-execution.service.ts
 * Tests tool detection and context creation
 */

import {
  detectToolCallsInResponse,
  createToolContext,
  saveToolMessages,
  processToolCalls,
  type ToolWhisperContext,
} from '@/lib/services/chat-message/tool-execution.service'
import * as toolExecutor from '@/lib/chat/tool-executor'
import type { ToolMessage, GeneratedImage } from '@/lib/services/chat-message/types'

jest.mock('@/lib/files/link-store-guard', () => jest.requireActual('@/__tests__/helpers/stores-switched-on').linkStoresSwitchedOn())
jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
  createLogger: jest.fn(() => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))
jest.mock('@/lib/chat/tool-executor')

const mockedDetectToolCalls = toolExecutor.detectToolCalls as jest.MockedFunction<typeof toolExecutor.detectToolCalls>

describe('tool-execution.service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  describe('detectToolCallsInResponse', () => {
    it('should detect tool calls from OpenAI response', () => {
      const response = {
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: {
              name: 'search_web',
              arguments: JSON.stringify({ query: 'test' }),
            },
          },
        ],
      }

      mockedDetectToolCalls.mockReturnValue([
        { name: 'search_web', arguments: { query: 'test' } },
      ])

      const result = detectToolCallsInResponse(response, 'OPENAI')

      expect(mockedDetectToolCalls).toHaveBeenCalledWith(response, 'OPENAI')
      expect(result).toHaveLength(1)
      expect(result[0]).toEqual({
        name: 'search_web',
        arguments: { query: 'test' },
      })
    })

    it('should detect multiple tool calls', () => {
      const response = {
        tool_calls: [
          {
            id: 'call_1',
            type: 'function',
            function: {
              name: 'search',
              arguments: JSON.stringify({ query: 'memory' }),
            },
          },
          {
            id: 'call_2',
            type: 'function',
            function: {
              name: 'generate_image',
              arguments: JSON.stringify({ prompt: 'a cat' }),
            },
          },
        ],
      }

      mockedDetectToolCalls.mockReturnValue([
        { name: 'search', arguments: { query: 'memory' } },
        { name: 'generate_image', arguments: { prompt: 'a cat' } },
      ])

      const result = detectToolCallsInResponse(response, 'OPENAI')

      expect(result).toHaveLength(2)
      expect(result[0].name).toBe('search')
      expect(result[1].name).toBe('generate_image')
    })

    it('should return empty array when no tool calls detected', () => {
      const response = { content: 'Just a regular response' }

      mockedDetectToolCalls.mockReturnValue([])

      const result = detectToolCallsInResponse(response, 'OPENAI')

      expect(result).toEqual([])
    })

    it('should detect tool calls from Anthropic response', () => {
      const response = {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'search_web',
            input: { query: 'anthropic' },
          },
        ],
      }

      mockedDetectToolCalls.mockReturnValue([
        { name: 'search_web', arguments: { query: 'anthropic' } },
      ])

      const result = detectToolCallsInResponse(response, 'ANTHROPIC')

      expect(mockedDetectToolCalls).toHaveBeenCalledWith(response, 'ANTHROPIC')
      expect(result).toHaveLength(1)
      expect(result[0].arguments).toEqual({ query: 'anthropic' })
    })

    it('should handle tool calls with complex arguments', () => {
      const complexArgs = {
        query: 'test',
        filters: { category: 'tech', date: '2024-01-01' },
        limit: 10,
      }

      mockedDetectToolCalls.mockReturnValue([
        { name: 'search', arguments: complexArgs },
      ])

      const result = detectToolCallsInResponse({}, 'OPENAI')

      expect(result[0].arguments).toEqual(complexArgs)
    })

    it('should handle tool calls with empty arguments', () => {
      mockedDetectToolCalls.mockReturnValue([
        { name: 'get_time', arguments: {} },
      ])

      const result = detectToolCallsInResponse({}, 'OPENAI')

      expect(result[0].arguments).toEqual({})
    })

    it('should detect tool calls from Google response', () => {
      const response = {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    name: 'search_web',
                    args: { query: 'google' },
                  },
                },
              ],
            },
          },
        ],
      }

      mockedDetectToolCalls.mockReturnValue([
        { name: 'search_web', arguments: { query: 'google' } },
      ])

      const result = detectToolCallsInResponse(response, 'GOOGLE')

      expect(result).toHaveLength(1)
    })

    it('should handle malformed tool call responses gracefully', () => {
      mockedDetectToolCalls.mockReturnValue([])

      const result = detectToolCallsInResponse(null, 'OPENAI')

      expect(result).toEqual([])
    })

    it('should detect tool calls with special characters in arguments', () => {
      mockedDetectToolCalls.mockReturnValue([
        {
          name: 'search_web',
          arguments: { query: 'test "quoted" & <special>' },
        },
      ])

      const result = detectToolCallsInResponse({}, 'OPENAI')

      expect(result[0].arguments.query).toContain('"quoted"')
      expect(result[0].arguments.query).toContain('<special>')
    })

    it('should detect tool calls from OpenRouter response', () => {
      const response = {
        tool_calls: [
          {
            id: 'call_or_1',
            type: 'function',
            function: {
              name: 'generate_image',
              arguments: JSON.stringify({ prompt: 'test' }),
            },
          },
        ],
      }

      mockedDetectToolCalls.mockReturnValue([
        { name: 'generate_image', arguments: { prompt: 'test' } },
      ])

      const result = detectToolCallsInResponse(response, 'OPENROUTER')

      expect(result).toHaveLength(1)
      expect(result[0].name).toBe('generate_image')
    })
  })

  describe('createToolContext', () => {
    it('should create basic tool execution context', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101'
      )

      expect(context).toEqual({
        chatId: 'chat-123',
        userId: 'user-456',
        characterId: 'char-789',
        embeddingProfileId: undefined,
        callingParticipantId: 'participant-101',
        imageProfileId: undefined,
        projectId: undefined,
        pendingWardrobeAnnouncements: expect.any(Set),
        pendingWardrobeHistory: expect.any(Map),
        pendingInventoryAnnouncements: expect.any(Map),
      })
      expect(context.pendingWardrobeAnnouncements?.size).toBe(0)
    })

    it('should include image profile ID when provided', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101',
        'image-profile-1'
      )

      expect(context.imageProfileId).toBe('image-profile-1')
    })

    it('should handle null image profile ID', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101',
        null
      )

      expect(context.imageProfileId).toBeUndefined()
    })

    it('should include embedding profile ID when provided', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101',
        'image-profile-1',
        'embedding-profile-1'
      )

      expect(context.embeddingProfileId).toBe('embedding-profile-1')
    })

    it('should include project ID when provided', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101',
        'image-profile-1',
        'embedding-profile-1',
        'project-123'
      )

      expect(context.projectId).toBe('project-123')
    })

    it('should handle null project ID', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101',
        'image-profile-1',
        'embedding-profile-1',
        null
      )

      expect(context.projectId).toBeUndefined()
    })

    it('should create context with all optional parameters', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101',
        'image-profile-1',
        'embedding-profile-1',
        'project-123'
      )

      expect(context).toEqual({
        chatId: 'chat-123',
        userId: 'user-456',
        characterId: 'char-789',
        embeddingProfileId: 'embedding-profile-1',
        callingParticipantId: 'participant-101',
        imageProfileId: 'image-profile-1',
        projectId: 'project-123',
        pendingWardrobeAnnouncements: expect.any(Set),
        pendingWardrobeHistory: expect.any(Map),
        pendingInventoryAnnouncements: expect.any(Map),
      })
    })

    it('should create context without any optional parameters', () => {
      const context = createToolContext(
        'chat-123',
        'user-456',
        'char-789',
        'participant-101'
      )

      expect(context.imageProfileId).toBeUndefined()
      expect(context.embeddingProfileId).toBeUndefined()
      expect(context.projectId).toBeUndefined()
    })

    it('should preserve all IDs as strings', () => {
      const context = createToolContext(
        'chat-abc-123',
        'user-xyz-456',
        'char-def-789',
        'participant-ghi-101',
        'img-prof-001',
        'emb-prof-002',
        'proj-003'
      )

      expect(typeof context.chatId).toBe('string')
      expect(typeof context.userId).toBe('string')
      expect(typeof context.characterId).toBe('string')
      expect(typeof context.callingParticipantId).toBe('string')
      expect(typeof context.imageProfileId).toBe('string')
      expect(typeof context.embeddingProfileId).toBe('string')
      expect(typeof context.projectId).toBe('string')
    })
  })

  describe('saveToolMessages — tool-result whisper scoping', () => {
    const userParticipantId = 'user-participant-uuid'
    const callerParticipantId = 'caller-participant-uuid'
    const callerCharacterId = 'caller-character-uuid'
    const chatId = 'chat-uuid'

    function buildRepos() {
      const addMessage = jest.fn().mockResolvedValue(undefined)
      const repos = {
        chats: { addMessage },
      } as unknown as Parameters<typeof saveToolMessages>[0]
      return { repos, addMessage }
    }

    function buildToolMessage(toolName: string): ToolMessage {
      return {
        toolName,
        success: true,
        content: 'result body',
        arguments: {},
        callId: `call-${toolName}`,
      }
    }

    const noImages: GeneratedImage[] = []

    const baseWhisper: ToolWhisperContext = {
      userParticipantId,
      allowCrossCharacterVaultReads: false,
    }

    async function persistedTarget(
      toolName: string,
      whisper: ToolWhisperContext | undefined
    ): Promise<unknown> {
      const { repos, addMessage } = buildRepos()
      await saveToolMessages(
        repos,
        chatId,
        [buildToolMessage(toolName)],
        noImages,
        callerCharacterId,
        callerParticipantId,
        whisper
      )
      const persisted = addMessage.mock.calls[0][1] as { targetParticipantIds?: unknown }
      return persisted.targetParticipantIds
    }

    it('whispers `search` results regardless of allowCrossCharacterVaultReads', async () => {
      expect(await persistedTarget('search', baseWhisper)).toEqual([callerParticipantId, userParticipantId])
      expect(
        await persistedTarget('search', { ...baseWhisper, allowCrossCharacterVaultReads: true }),
      ).toEqual([callerParticipantId, userParticipantId])
    })

    it('whispers `read_conversation` results regardless of allowCrossCharacterVaultReads', async () => {
      expect(await persistedTarget('read_conversation', baseWhisper)).toEqual([callerParticipantId, userParticipantId])
      expect(
        await persistedTarget('read_conversation', {
          ...baseWhisper,
          allowCrossCharacterVaultReads: true,
        }),
      ).toEqual([callerParticipantId, userParticipantId])
    })

    it('whispers vault-read tools when allowCrossCharacterVaultReads is false', async () => {
      for (const toolName of [
        'doc_read_file',
        'doc_list_files',
        'doc_grep',
        'doc_read_heading',
        'doc_read_frontmatter',
        'doc_read_blob',
        'doc_list_blobs',
        'doc_open_document',
      ]) {
        expect(await persistedTarget(toolName, baseWhisper)).toEqual([callerParticipantId, userParticipantId])
      }
    })

    it('leaves vault-read results public when allowCrossCharacterVaultReads is true', async () => {
      const open: ToolWhisperContext = { userParticipantId, allowCrossCharacterVaultReads: true }
      for (const toolName of [
        'doc_read_file',
        'doc_list_files',
        'doc_grep',
        'doc_read_heading',
        'doc_read_frontmatter',
        'doc_read_blob',
        'doc_list_blobs',
        'doc_open_document',
      ]) {
        expect(await persistedTarget(toolName, open)).toBeNull()
      }
    })

    it('leaves only the tools named public to the room', async () => {
      for (const toolName of ['generate_image', 'show_image', 'rng', 'search_web', 'curl', 'terminal_read']) {
        expect(await persistedTarget(toolName, baseWhisper)).toBeNull()
      }
    })

    it('whispers everything else, an unknown plugin or MCP tool included, shared vaults or not', async () => {
      for (const toolName of [
        'whisper', 'ask_carina', 'read_mail', 'send_mail', 'self_inventory', 'read_memory', 'edit_memory',
        'doc_write_file', 'doc_str_replace', 'some_mcp_tool',
      ]) {
        for (const allowCrossCharacterVaultReads of [false, true]) {
          expect(await persistedTarget(toolName, { ...baseWhisper, allowCrossCharacterVaultReads }))
            .toEqual([callerParticipantId, userParticipantId])
        }
      }
    })

    it('still whispers to the caller when the operator has no seat (never an empty, public list)', async () => {
      const noUser: ToolWhisperContext = {
        userParticipantId: null,
        allowCrossCharacterVaultReads: false,
      }
      expect(await persistedTarget('search', noUser)).toEqual([callerParticipantId])
      expect(await persistedTarget('read_conversation', noUser)).toEqual([callerParticipantId])
      expect(await persistedTarget('doc_read_file', noUser)).toEqual([callerParticipantId])
    })

    it('narrows a disguised wearer\'s vault read to those in on it when shared vaults are on', async () => {
      const disguised: ToolWhisperContext = {
        userParticipantId,
        allowCrossCharacterVaultReads: true,
        disguisedVaultTargets: [userParticipantId, callerParticipantId, 'confidant-seat'],
      }
      expect(await persistedTarget('doc_read_file', disguised))
        .toEqual([userParticipantId, callerParticipantId, 'confidant-seat'])
    })

    it('keeps a disguised wearer\'s vault read with caller and operator when shared vaults are off', async () => {
      const disguised: ToolWhisperContext = {
        userParticipantId,
        allowCrossCharacterVaultReads: false,
        disguisedVaultTargets: [userParticipantId, callerParticipantId, 'confidant-seat'],
      }
      expect(await persistedTarget('doc_read_file', disguised))
        .toEqual([callerParticipantId, userParticipantId])
    })

    it('falls back to public when no whisper context is supplied', async () => {
      expect(await persistedTarget('search', undefined)).toBeNull()
      expect(await persistedTarget('doc_read_file', undefined)).toBeNull()
    })

    it('persists a numeric anchorOffset into the tool message content', async () => {
      const { repos, addMessage } = buildRepos()
      await saveToolMessages(
        repos,
        chatId,
        [{ ...buildToolMessage('rng'), anchorOffset: 42 }],
        noImages,
        callerCharacterId,
        callerParticipantId,
        baseWhisper,
      )
      const persisted = addMessage.mock.calls[0][1] as { content: string }
      expect(JSON.parse(persisted.content).anchorOffset).toBe(42)
    })

    it('writes a generate_image call sheet onto the TOOL message (Concierge overhaul)', async () => {
      const { repos, addMessage } = buildRepos()
      const routeTrail = [
        { profileId: '11111111-1111-4111-8111-111111111111', profileName: 'House Painter', provider: 'GOOGLE',
          modelName: 'gemini', via: 'primary' as const, outcome: 'refused' as const,
          trigger: 'moderation-refusal' as const, evidence: 'typed-error' as const, profileKind: 'image' as const },
        { profileId: '22222222-2222-4222-8222-222222222222', profileName: 'Kestrel Studio', provider: 'GROK',
          modelName: 'grok-2-image', via: 'concierge' as const, outcome: 'answered' as const, profileKind: 'image' as const },
      ]
      await saveToolMessages(
        repos,
        chatId,
        [{ ...buildToolMessage('generate_image'), metadata: { provider: 'GROK', model: 'grok-2-image', routeTrail } }],
        noImages,
        callerCharacterId,
        callerParticipantId,
        baseWhisper,
      )
      const persisted = addMessage.mock.calls[0][1] as { routeTrail?: unknown }
      expect(persisted.routeTrail).toEqual(routeTrail)
    })

    it('writes no trail when the first profile answered', async () => {
      const { repos, addMessage } = buildRepos()
      await saveToolMessages(
        repos,
        chatId,
        [{ ...buildToolMessage('generate_image'), metadata: { provider: 'GROK', model: 'x' } }],
        noImages,
        callerCharacterId,
        callerParticipantId,
        baseWhisper,
      )
      expect((addMessage.mock.calls[0][1] as Record<string, unknown>).routeTrail).toBeUndefined()
    })

    it('omits anchorOffset entirely when not set (legacy / end-anchored rows)', async () => {
      const { repos, addMessage } = buildRepos()
      await saveToolMessages(
        repos,
        chatId,
        [buildToolMessage('rng')],
        noImages,
        callerCharacterId,
        callerParticipantId,
        baseWhisper,
      )
      const persisted = addMessage.mock.calls[0][1] as { content: string }
      expect('anchorOffset' in JSON.parse(persisted.content)).toBe(false)
    })
  })

  describe('processToolCalls — what the model is handed', () => {
    const mockedExecute = toolExecutor.executeToolCallWithContext as jest.MockedFunction<typeof toolExecutor.executeToolCallWithContext>
    const controller = { enqueue: jest.fn() } as unknown as Parameters<typeof processToolCalls>[2]
    const context = {} as Parameters<typeof processToolCalls>[1]

    it('hands `search` its rendered text, not the raw results array', async () => {
      mockedExecute.mockResolvedValue({
        toolName: 'search',
        success: true,
        result: {
          formattedText: 'Found 1 results:\n\n[Result 1 - Memory] (Importance: High, Relevance: 82%)\nMemory ID: mem-1',
          results: [{ content: 'the full memory', sourceType: 'memory', relevanceScore: 0.82, metadata: { memoryId: 'mem-1' } }],
          totalFound: 1,
          query: 'proposal',
        },
      } as Awaited<ReturnType<typeof toolExecutor.executeToolCallWithContext>>)

      const out = await processToolCalls([{ name: 'search', arguments: { query: 'proposal' }, callId: 'c1' }], context, controller, new TextEncoder())

      expect(out.toolMessages[0].content).toBe('Found 1 results:\n\n[Result 1 - Memory] (Importance: High, Relevance: 82%)\nMemory ID: mem-1')
      expect(out.toolMessages[0].content).not.toContain('the full memory')
    })

    it('still sends other tools as JSON', async () => {
      mockedExecute.mockResolvedValue({
        toolName: 'state',
        success: true,
        result: { formattedText: 'x', value: 3 },
      } as Awaited<ReturnType<typeof toolExecutor.executeToolCallWithContext>>)

      const out = await processToolCalls([{ name: 'state', arguments: {}, callId: 'c2' }], context, controller, new TextEncoder())

      expect(JSON.parse(out.toolMessages[0].content)).toEqual({ formattedText: 'x', value: 3 })
    })

    it.each([
      [{ failedPictures: 1 }, 'Generated 2 image(s). 1 more picture came back empty or could not be saved.'],
      [{ failedPictures: 3 }, 'Generated 2 image(s). 3 more pictures came back empty or could not be saved.'],
      [{ failedPictures: 0 }, 'Generated 2 image(s)'],
      [undefined, 'Generated 2 image(s)'],
    ])('says how many pictures of a generate_image batch were lost: %j (L094)', async (metadata, text) => {
      mockedExecute.mockResolvedValue({
        toolName: 'generate_image',
        success: true,
        result: [{ id: 'link-1', filepath: '/f/1' }, { id: 'link-2', filepath: '/f/2' }],
        metadata,
      } as Awaited<ReturnType<typeof toolExecutor.executeToolCallWithContext>>)

      const out = await processToolCalls([{ name: 'generate_image', arguments: {}, callId: 'c3' }], context, controller, new TextEncoder())

      expect(out.toolMessages[0].content).toBe(text)
      expect(out.toolMessages[0].imageIds).toEqual(['link-1', 'link-2'])
    })

    it.each([
      ['simple-json', 'unreadable_call', '<tool_call>{"name":"tool_name","arguments":{'],
      ['simple-json', 'search', '<tool_call>{"name":"tool_name","arguments":{'],
      ['markup', 'unreadable_call', 'not as markup in the text'],
      ['provider', 'unreadable_call', 'one valid JSON object'],
    ] as const)('tells the model how to write a %s call that named no tool or could not be read: %s (L409)', async (unreadableForm, name, says) => {
      mockedExecute.mockClear()
      const out = await processToolCalls([{ name, arguments: {}, argumentsUnreadable: true, unreadableForm }], context, controller, new TextEncoder())
      expect(mockedExecute).not.toHaveBeenCalled()
      expect(out.toolMessages).toEqual([expect.objectContaining({ toolName: name, success: false, rejected: 'unreadable' })])
      expect(out.toolMessages[0].content).toContain('NOT executed')
      expect(out.toolMessages[0].content).toContain(says)
      expect(out.toolMessages[0].content).not.toContain('unreadable_call')
    })

    it('refuses a call whose arguments could not be read, in its place, and runs the others (L327)', async () => {
      mockedExecute.mockClear()
      mockedExecute.mockResolvedValue({ toolName: 'state', success: true, result: { value: 3 } } as Awaited<ReturnType<typeof toolExecutor.executeToolCallWithContext>>)

      const out = await processToolCalls([
        { name: 'doc_write_file', arguments: {}, callId: 'c1', argumentsUnreadable: true },
        { name: 'state', arguments: {}, callId: 'c2' },
      ], context, controller, new TextEncoder())

      expect(mockedExecute.mock.calls.map(([call]) => call.name)).toEqual(['state'])
      expect(out.toolMessages.map((m) => [m.callId, m.success])).toEqual([['c1', false], ['c2', true]])
      expect(out.toolMessages[0].rejected).toBe('unreadable')
      expect(out.toolMessages[0].content).toContain('not valid JSON')
      expect(out.toolMessages[0].content).toContain('NOT executed')
    })
  })
})

describe('saveToolMessages — generated pictures on their link meta (refactor 4.17 Phase 7)', () => {
  it('files a call\'s own tool message as a subject of its picture\'s link and tags it for the character', async () => {
    const addSubject = jest.fn().mockResolvedValue(true)
    const linkMetaAddTag = jest.fn().mockResolvedValue(true)
    const repos = {
      chats: { addMessage: jest.fn().mockResolvedValue(undefined) },
      docMountLinkMeta: { addSubject, addTag: linkMetaAddTag },
    } as unknown as Parameters<typeof saveToolMessages>[0]
    const images = [
      { id: 'link-img-1', filename: 'a.webp', filepath: '/api/v1/files/link-img-1', mimeType: 'image/webp', size: 1 },
    ] as unknown as GeneratedImage[]

    const { firstToolMessageId } = await saveToolMessages(
      repos,
      'chat-uuid',
      [{ toolName: 'generate_image', success: true, content: 'drawn', arguments: {}, callId: 'call-1', imageIds: ['link-img-1'] } as ToolMessage],
      images,
      'character-uuid',
      'participant-uuid',
    )

    expect(firstToolMessageId).toEqual(expect.any(String))
    expect(addSubject).toHaveBeenCalledWith('link-img-1', firstToolMessageId)
    expect(linkMetaAddTag).toHaveBeenCalledWith('link-img-1', 'character-uuid')
  })
})

describe('each picture belongs to the call that made it (#931)', () => {
  const mockedExecute = toolExecutor.executeToolCallWithContext as jest.MockedFunction<typeof toolExecutor.executeToolCallWithContext>
  type ExecuteResult = Awaited<ReturnType<typeof toolExecutor.executeToolCallWithContext>>
  type SavedRow = { id: string; content: string; attachments: string[] }

  const picture = (id: string) => ({ id, filename: `${id}.webp`, filepath: `/api/v1/files/${id}`, mimeType: 'image/webp', size: 1 })

  /** Run the calls, save what they came to, and hand back the rows and filings. */
  async function runAndSave(results: Array<{ toolName: string; success: boolean; result: unknown; error?: string }>) {
    for (const result of results) mockedExecute.mockResolvedValueOnce(result as ExecuteResult)
    const controller = { enqueue: jest.fn() } as unknown as Parameters<typeof processToolCalls>[2]
    const calls = results.map((r, i) => ({ name: r.toolName, arguments: {}, callId: `call-${i}` }))
    const { toolMessages, generatedImagePaths } = await processToolCalls(
      calls, {} as Parameters<typeof processToolCalls>[1], controller, new TextEncoder(),
    )

    const addMessage = jest.fn().mockResolvedValue(undefined)
    const addSubject = jest.fn().mockResolvedValue(true)
    const addTag = jest.fn().mockResolvedValue(true)
    const repos = { chats: { addMessage }, docMountLinkMeta: { addSubject, addTag } } as unknown as Parameters<typeof saveToolMessages>[0]
    const saved = await saveToolMessages(repos, 'chat-uuid', toolMessages, generatedImagePaths, 'character-uuid', 'participant-uuid')
    const rows = addMessage.mock.calls.map(call => call[1] as SavedRow)
    return { saved, rows, toolMessages, addSubject, addTag }
  }

  beforeEach(() => {
    mockedExecute.mockReset()
  })

  it('gives each successful row its own picture, and the search and the failed call none', async () => {
    const { saved, rows, toolMessages, addSubject, addTag } = await runAndSave([
      { toolName: 'search', success: true, result: { formattedText: 'nothing found' } },
      { toolName: 'generate_image', success: true, result: [picture('pic-a')] },
      { toolName: 'generate_image', success: false, result: null, error: 'refused' },
      { toolName: 'generate_image', success: true, result: [picture('pic-b')] },
    ])

    expect(rows.map(r => r.attachments)).toEqual([[], ['pic-a'], [], ['pic-b']])
    expect(addSubject.mock.calls).toEqual([['pic-a', rows[1].id], ['pic-b', rows[3].id]])
    expect(addTag.mock.calls).toEqual([['pic-a', 'character-uuid'], ['pic-b', 'character-uuid']])
    expect(toolMessages[0]).not.toHaveProperty('imageIds')
    expect(saved).toEqual({ firstToolMessageId: rows[0].id, generatedImageIds: ['pic-a', 'pic-b'] })
  })

  it('files a picture two calls attached under both rows, and tags it once', async () => {
    const { rows, addSubject, addTag } = await runAndSave([
      { toolName: 'show_image', success: true, result: [picture('pic-a')] },
      { toolName: 'show_image', success: true, result: [picture('pic-a')] },
    ])

    expect(rows.map(r => r.attachments)).toEqual([['pic-a'], ['pic-a']])
    expect(addSubject.mock.calls).toEqual([['pic-a', rows[0].id], ['pic-a', rows[1].id]])
    expect(addTag).toHaveBeenCalledTimes(1)
  })

  it('still tags a picture no row claims, but files it under no unrelated row', async () => {
    const addSubject = jest.fn().mockResolvedValue(true)
    const addTag = jest.fn().mockResolvedValue(true)
    const repos = {
      chats: { addMessage: jest.fn().mockResolvedValue(undefined) },
      docMountLinkMeta: { addSubject, addTag },
    } as unknown as Parameters<typeof saveToolMessages>[0]

    await saveToolMessages(
      repos,
      'chat-uuid',
      [{ toolName: 'search', success: true, content: 'nothing found' }],
      [picture('pic-a')] as unknown as GeneratedImage[],
      'character-uuid',
    )

    expect(addSubject).not.toHaveBeenCalled()
    expect(addTag).toHaveBeenCalledWith('pic-a', 'character-uuid')
  })
})
