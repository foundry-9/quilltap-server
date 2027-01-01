// Polyfill Web Streams API before any imports that might use ReadableStream
const streamWeb = require('stream/web')
if (!globalThis.ReadableStream) {
  globalThis.ReadableStream = streamWeb.ReadableStream
}
if (!globalThis.TextEncoder) {
  const { TextEncoder } = require('util')
  globalThis.TextEncoder = TextEncoder
}
if (!globalThis.TextDecoder) {
  const { TextDecoder } = require('util')
  globalThis.TextDecoder = TextDecoder
}

import { handleHelpChatMessage } from '@/lib/services/help-chat/orchestrator.service'
import { buildTools, encodeContentChunk, encodeDoneEvent, streamMessage } from '@/lib/services/chat-message/streaming.service'
import {
  detectToolCallsInResponse,
  processToolCalls,
  saveToolMessages,
} from '@/lib/services/chat-message/tool-execution.service'
import { checkShouldUseTextBlockTools } from '@/lib/services/chat-message/pseudo-tool.service'
import { resolveAllHelpContentForUrl } from '@/lib/help-chat/context-resolver'
import { buildHelpChatSystemPrompt } from '@/lib/help-chat/system-prompt-builder'

import { CharacterVaultUnavailableError } from '@/lib/characters/vault/layout'
import { loadSpeakerNames } from '@/lib/chat/speaker-names'
import { currentTurnStopSignal, stopActiveTurns } from '@/lib/chat/turn-control'
import { allowRunsAfterUnlock, currentRunStopSignal, RunStoppedError, stopRunsForLock } from '@/lib/process/stoppable-runs'
import { wordlessAssistantTurns } from '../../../../helpers/wordless-assistant-turns'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}))

jest.mock('@/lib/plugins/provider-validation', () => ({
  requiresApiKey: jest.fn().mockReturnValue(false), // false so we skip the API key lookup by default
  acceptsApiKey: jest.fn().mockReturnValue(false), // ditto: a keyless local provider (Bug 81)
  validateProviderConfig: jest.fn().mockReturnValue({ valid: true, errors: [] }),
}))

jest.mock('@/lib/llm/message-formatter', () => ({
  ...jest.requireActual('@/lib/llm/message-formatter'),
  stripCharacterNamePrefix: jest.fn((text: string) => text),
}))

jest.mock('@/lib/chat/speaker-names', () => ({
  ...jest.requireActual('@/lib/chat/speaker-names'),
  loadSpeakerNames: jest.fn(async () => new Map([['p1', 'Harriet'], ['p2', 'Ottoline']])),
}))

// streamMessage is an async generator — yield one chunk then return
jest.mock('@/lib/services/chat-message/streaming.service', () => {
  async function* fakeStream() {
    yield { content: 'Hello!', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 }, rawResponse: null }
  }

  const encoder = new (require('util').TextEncoder)()

  return {
    buildTools: jest.fn().mockResolvedValue({ tools: [], modelSupportsNativeTools: false }),
    streamMessage: jest.fn().mockImplementation(() => fakeStream()),
    encodeContentChunk: jest.fn((_enc: unknown, content: string) => encoder.encode(`data: ${content}\n\n`)),
    encodeDoneEvent: jest.fn((_enc: unknown, _data: unknown) => encoder.encode('data: [DONE]\n\n')),
    encodeErrorEvent: jest.fn((_enc: unknown, msg: string, _code: string, _id: string) =>
      encoder.encode(`data: {"error":"${msg}"}\n\n`)
    ),
    encodeStatusEvent: jest.fn((_enc: unknown, _data: unknown) => encoder.encode('data: [STATUS]\n\n')),
    encodeTurnStartEvent: jest.fn((_enc: unknown, _data: unknown) => encoder.encode('data: [TURN_START]\n\n')),
    encodeTurnCompleteEvent: jest.fn((_enc: unknown, _data: unknown) => encoder.encode('data: [TURN_COMPLETE]\n\n')),
    encodeChainCompleteEvent: jest.fn((_enc: unknown, _data: unknown) =>
      encoder.encode('data: [CHAIN_COMPLETE]\n\n')
    ),
    // safeEnqueue and safeClose must be real so the stream can be consumed
    safeEnqueue: jest.fn((controller: ReadableStreamDefaultController<Uint8Array>, chunk: Uint8Array) => {
      try { controller.enqueue(chunk) } catch { /* closed */ }
    }),
    safeClose: jest.fn((controller: ReadableStreamDefaultController<Uint8Array>) => {
      try { controller.close() } catch { /* already closed */ }
    }),
  }
})

jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  processToolCalls: jest.fn().mockResolvedValue({ toolMessages: [], generatedImagePaths: [] }),
  saveToolMessages: jest.fn().mockResolvedValue(undefined),
  detectToolCallsInResponse: jest.fn().mockReturnValue([]),
  createToolContext: jest.fn().mockReturnValue({}),
}))

jest.mock('@/lib/services/chat-message/pseudo-tool.service', () => ({
  buildNativeToolSystemInstructions: jest.fn().mockReturnValue(''),
  checkShouldUseTextBlockTools: jest.fn().mockReturnValue(false),
  buildTextBlockSystemInstructions: jest.fn().mockReturnValue(''),
  stripTextBlockMarkersFromResponse: jest.fn((text: string) => text),
  determineTextBlockToolOptions: jest.fn().mockReturnValue({}),
}))

jest.mock('@/lib/tools', () => ({
  hasTextBlockMarkers: jest.fn().mockReturnValue(false),
}))

jest.mock('@/lib/services/chat-message/agent-mode-resolver.service', () => ({
  buildAgentModeInstructions: jest.fn().mockReturnValue(''),
  buildForceFinalMessage: jest.fn().mockReturnValue('Please respond now.'),
  extractSubmitFinalResponseFromText: jest.fn((text: string) => text),
}))

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerMemoryExtraction: jest.fn().mockResolvedValue(undefined),
  triggerContextSummaryCheck: jest.fn().mockResolvedValue(undefined),
}))


jest.mock('@/lib/services/cost-estimation.service', () => ({
  estimateMessageCost: jest.fn().mockResolvedValue({ cost: 0, source: 'estimate' }),
}))

jest.mock('@/lib/help-chat/system-prompt-builder', () => ({
  buildHelpChatSystemPrompt: jest.fn().mockReturnValue('You are a help assistant.'),
}))

jest.mock('@/lib/help-chat/context-resolver', () => ({
  resolveAllHelpContentForUrl: jest.fn().mockResolvedValue([]),
}))

const mockBuildTools = buildTools as jest.MockedFunction<typeof buildTools>
const mockStreamMessage = streamMessage as jest.MockedFunction<typeof streamMessage>
const mockDetectToolCalls = detectToolCallsInResponse as jest.MockedFunction<typeof detectToolCallsInResponse>
const mockCheckShouldUseTextBlockTools = checkShouldUseTextBlockTools as jest.MockedFunction<typeof checkShouldUseTextBlockTools>
const mockProcessToolCalls = processToolCalls as jest.MockedFunction<typeof processToolCalls>
const mockResolveAllHelpContentForUrl = resolveAllHelpContentForUrl as jest.MockedFunction<
  typeof resolveAllHelpContentForUrl
>
const mockBuildHelpChatSystemPrompt = buildHelpChatSystemPrompt as jest.MockedFunction<
  typeof buildHelpChatSystemPrompt
>

/** Drain a ReadableStream to completion and return decoded text. */
async function drainStream(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let result = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) result += decoder.decode(value, { stream: true })
  }
  return result
}

const createMockRepos = () => ({
  chats: {
    findById: jest.fn(),
    getMessages: jest.fn().mockResolvedValue([]),
    addMessage: jest.fn().mockResolvedValue(undefined),
    update: jest.fn().mockResolvedValue(undefined),
  },
  characters: {
    findById: jest.fn(),
  },
  connections: {
    findById: jest.fn(),
    findAll: jest.fn().mockResolvedValue([]),
    findApiKeyById: jest.fn().mockResolvedValue({ id: 'key-1', key_value: 'sk-test' }),
  },
  users: {
    findById: jest.fn().mockResolvedValue({ id: 'user-1', name: 'Tester' }),
  },
})

/** A valid help chat record */
const makeHelpChat = (overrides: Record<string, unknown> = {}) => ({
  id: 'chat-1',
  userId: 'user-1',
  chatType: 'help',
  helpPageUrl: '/salon',
  messageCount: 5,
  participants: [
    {
      id: 'p1',
      characterId: 'char-1',
      controlledBy: 'llm',
      isActive: true,
      status: 'active',
      displayOrder: 0,
      connectionProfileId: 'profile-1',
    },
  ],
  ...overrides,
})

const baseConnectionProfile = {
  id: 'profile-1',
  provider: 'OPENAI',
  modelName: 'gpt-4o-mini',
  apiKeyId: 'key-1',
}

const baseCharacter = {
  id: 'char-1',
  name: 'Harriet',
  description: 'A helpful guide',
  pronouns: 'she/her',
  scenario: '',
}

describe('handleHelpChatMessage', () => {
  let repos: ReturnType<typeof createMockRepos>

  beforeEach(() => {
    jest.clearAllMocks()
    repos = createMockRepos()

    repos.chats.findById.mockResolvedValue(makeHelpChat())
    repos.characters.findById.mockResolvedValue(baseCharacter)
    repos.connections.findById.mockResolvedValue(baseConnectionProfile)
  })

  // ─── 1: Returns a ReadableStream ─────────────────────────────────────────────

  it('returns a ReadableStream', async () => {
    const result = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
      content: 'Hello',
    })

    expect(result).toBeInstanceOf(ReadableStream)
    // Drain to avoid unhandled stream
    await drainStream(result)
  })

  // ─── 2: Chat not found → stream contains error event ─────────────────────────

  it('returns a stream with an error when the chat is not found', async () => {
    repos.chats.findById.mockResolvedValue(null)

    const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
      content: 'Hello',
    })

    expect(stream).toBeInstanceOf(ReadableStream)
    const content = await drainStream(stream)
    // The error event should be encoded in the stream output
    expect(content).toContain('error')
  })

  // ─── 3: Non-help chat → stream contains error event ──────────────────────────

  it('returns a stream with an error when the chat is not a help chat', async () => {
    repos.chats.findById.mockResolvedValue(makeHelpChat({ chatType: 'salon' }))

    const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
      content: 'Hello',
    })

    expect(stream).toBeInstanceOf(ReadableStream)
    const content = await drainStream(stream)
    expect(content).toContain('error')
  })

  // ─── 4: Saves user message before processing ─────────────────────────────────

  it('saves the user message to the chat before processing the response', async () => {
    const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
      content: 'What is the Salon?',
    })

    await drainStream(stream)

    expect(repos.chats.addMessage).toHaveBeenCalledWith(
      'chat-1',
      expect.objectContaining({
        role: 'USER',
        content: 'What is the Salon?',
        type: 'message',
      })
    )
  })

  // ─── 5: Calls resolveAllHelpContentForUrl with chat.helpPageUrl ───────────────

  it('calls resolveAllHelpContentForUrl using the helpPageUrl stored on the chat record', async () => {
    repos.chats.findById.mockResolvedValue(makeHelpChat({ helpPageUrl: '/aurora' }))

    const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
      content: 'Tell me about Aurora',
    })

    await drainStream(stream)

    expect(mockResolveAllHelpContentForUrl).toHaveBeenCalledWith('/aurora')
  })

  // ─── 6: Uses "/" as fallback when helpPageUrl is absent ───────────────────────

  it('falls back to "/" when the chat record has no helpPageUrl', async () => {
    repos.chats.findById.mockResolvedValue(makeHelpChat({ helpPageUrl: undefined }))

    const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
      content: 'Hello',
    })

    await drainStream(stream)

    expect(mockResolveAllHelpContentForUrl).toHaveBeenCalledWith('/')
  })

  // ─── 7: Passes help context to buildHelpChatSystemPrompt ─────────────────────

  it('passes resolved help context as pageContext to buildHelpChatSystemPrompt', async () => {
    const mockContext = { title: 'The Salon', content: 'Chat interface docs', url: '/salon' }
    mockResolveAllHelpContentForUrl.mockResolvedValue([mockContext] as any)

    const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
      content: 'How do I use the Salon?',
    })

    await drainStream(stream)

    expect(mockBuildHelpChatSystemPrompt).toHaveBeenCalledWith(
      expect.objectContaining({
        pageContext: mockContext,
        character: expect.objectContaining({ id: 'char-1' }),
      })
    )
  })

  // ─── 8b: A participant stored with no profile runs on the character's pick ──

  describe('participant stored with no connection profile', () => {
    beforeEach(() => {
      const chat = makeHelpChat()
      chat.participants[0].connectionProfileId = null as unknown as string
      repos.chats.findById.mockResolvedValue(chat)
      // The participant names no profile, so nothing should be looked up by id.
      repos.connections.findById.mockResolvedValue(null)
    })

    it('resolves the profile at send time and answers on it', async () => {
      repos.connections.findAll.mockResolvedValue([
        { ...baseConnectionProfile, id: 'profile-no-tools', isDefault: true, allowToolUse: false },
        { ...baseConnectionProfile, id: 'profile-tools', allowToolUse: true },
      ])

      const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Hello' })
      const output = await drainStream(stream)

      expect(output).not.toContain('connection profile')
      expect(output).not.toContain('Connection profile not found')
      expect(output).toContain('Hello!')
      expect(mockStreamMessage).toHaveBeenCalled()
      expect(mockBuildTools).toHaveBeenCalledWith(
        expect.objectContaining({ connectionProfile: expect.objectContaining({ id: 'profile-tools' }) })
      )
      // Not written back onto the chat.
      expect(repos.chats.update).not.toHaveBeenCalled()
    })

    it('tells the user plainly what to do when no profile allows tools', async () => {
      repos.connections.findAll.mockResolvedValue([
        { ...baseConnectionProfile, id: 'profile-no-tools', isDefault: true, allowToolUse: false },
      ])

      const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Hello' })
      const output = await drainStream(stream)

      expect(output).toContain('Allow tool use')
      expect(output).not.toContain('No connection profile for help character')
      expect(mockStreamMessage).not.toHaveBeenCalled()
    })
  })

  // ─── 9: Bug 124 — tool results are threaded back by call id ─────────────────

  describe('tool-call threading (bug 124)', () => {
    /**
     * Drive one native tool turn: the first stream yields a tool call, the
     * second yields the final answer. Returns the message slate the second
     * stream was given — what the model actually sees after the tool ran.
     */
    async function runOneToolTurn(
      callId: string | undefined,
      firstResponse: { reasoningContent?: string; thoughtSignature?: string } = {},
    ) {
      mockBuildTools.mockResolvedValueOnce({
        tools: [{ name: 'help_search' }],
        modelSupportsNativeTools: true,
      } as unknown as Awaited<ReturnType<typeof buildTools>>)

      async function* toolCallStream() {
        // A thinking model streams its reasoning cumulatively before the call.
        if (firstResponse.reasoningContent) {
          yield { content: '', reasoningContent: firstResponse.reasoningContent.slice(0, 5) }
          yield { content: '', reasoningContent: firstResponse.reasoningContent }
        }
        yield {
          content: '',
          usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
          rawResponse: { marker: 'tool-call' },
          ...(firstResponse.thoughtSignature ? { thoughtSignature: firstResponse.thoughtSignature } : {}),
        }
      }
      async function* answerStream() {
        yield { content: 'The theme lives under Appearance.', usage: { promptTokens: 20, completionTokens: 8, totalTokens: 28 }, rawResponse: null }
      }
      mockStreamMessage
        .mockImplementationOnce(() => toolCallStream() as never)
        .mockImplementationOnce(() => answerStream() as never)

      mockDetectToolCalls
        .mockReturnValueOnce([{ name: 'help_search', arguments: { query: 'theme' }, callId }])
        .mockReturnValueOnce([])

      mockProcessToolCalls.mockResolvedValueOnce({
        toolMessages: [
          { toolName: 'help_search', success: true, content: '{"results":[{"title":"Calliope"}]}', callId, arguments: { query: 'theme' } },
        ],
        generatedImagePaths: [],
      } as unknown as Awaited<ReturnType<typeof processToolCalls>>)

      const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', {
        content: 'Where do I change the theme?',
      })
      const output = await drainStream(stream)

      expect(mockStreamMessage).toHaveBeenCalledTimes(2)
      const secondCall = mockStreamMessage.mock.calls[1][0] as { messages: Array<Record<string, unknown>> }
      return { output, messages: secondCall.messages }
    }

    it('pairs the tool row to the assistant turn by toolCallId when the provider issued one', async () => {
      const { output, messages } = await runOneToolTurn('call_1')

      const assistantTurn = messages.find((m) => m.role === 'assistant')
      expect(assistantTurn).toBeDefined()
      expect(assistantTurn!.toolCalls).toEqual([
        { id: 'call_1', type: 'function', function: { name: 'help_search', arguments: JSON.stringify({ query: 'theme' }) } },
      ])

      const toolRow = messages.find((m) => m.role === 'tool')
      expect(toolRow).toBeDefined()
      expect(toolRow!.toolCallId).toBe('call_1')
      expect(toolRow!.name).toBe('help_search')
      expect(JSON.parse(toolRow!.content as string)).toEqual({
        tool: 'help_search',
        success: true,
        result: '{"results":[{"title":"Calliope"}]}',
      })
      // The tool row sits right after the assistant turn that requested it.
      expect(messages.indexOf(toolRow!)).toBe(messages.indexOf(assistantTurn!) + 1)

      expect(output).toContain('The theme lives under Appearance.')
    })

    it('frames an id-less result as [Tool Result] user text instead of an orphan tool row', async () => {
      const { messages } = await runOneToolTurn(undefined)

      expect(messages.some((m) => m.role === 'tool')).toBe(false)
      // The call came without a word, so there is no assistant turn to send.
      expect(messages.some((m) => m.role === 'assistant')).toBe(false)

      const framed = messages.find(
        (m) => m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('[Tool Result: help_search]'),
      )
      expect(framed).toBeDefined()
      expect(framed!.content).toContain('"result":"{\\"results\\":[{\\"title\\":\\"Calliope\\"}]}"')
    })

    it('hands the response\'s reasoning and thought signature back on the tool-call turn (#654)', async () => {
      const { messages } = await runOneToolTurn('call_1', {
        reasoningContent: 'The user wants the theme settings.',
        thoughtSignature: 'sig-abc',
      })

      const assistantTurn = messages.find((m) => m.role === 'assistant')
      expect(assistantTurn).toBeDefined()
      expect(assistantTurn!.reasoningContent).toBe('The user wants the theme settings.')
      expect(assistantTurn!.thoughtSignature).toBe('sig-abc')
    })
  })

  // ─── 10: A reply cut off at the output limit (#1083) ────────────────────────

  describe('a reply cut off at the output limit (#1083)', () => {
    const WHOLE = { id: 'call-whole', type: 'function', function: { name: 'help_search', arguments: '{"query":"theme"}' } }
    const HALF = { id: 'call-half', type: 'function', function: { name: 'help_settings', arguments: '{"category":"app' } }
    const HALF_SUBMIT = { id: 'call-submit', type: 'function', function: { name: 'submit_final_response', arguments: '{"response":"It is' } }
    const WHOLE_READ = { name: 'help_search', arguments: { query: 'theme' }, callId: 'call-whole' }
    const cutOff = (...toolCalls: unknown[]) => ({ choices: [{ finish_reason: 'length', message: { tool_calls: toolCalls } }] })
    const ANSWER = { text: 'Under Appearance.', raw: { choices: [{ finish_reason: 'stop' }] } }

    /** Run one help turn over these replies; `calls` is what the provider's parser reads. */
    async function run(...replies: Array<{ text?: string; raw: unknown; calls?: unknown[] }>) {
      mockBuildTools.mockResolvedValueOnce({
        tools: [{ name: 'help_search' }],
        modelSupportsNativeTools: true,
      } as unknown as Awaited<ReturnType<typeof buildTools>>)
      const sent: Array<Array<Record<string, unknown>>> = []
      for (const { text, raw, calls } of replies) {
        mockStreamMessage.mockImplementationOnce((async function* (opts: { messages: never[] }) {
          sent.push([...opts.messages])
          yield { content: text ?? '', rawResponse: raw }
        }) as never)
        mockDetectToolCalls.mockReturnValueOnce((calls ?? []) as never)
      }
      const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Where is the theme?' })
      const output = await drainStream(stream)
      const saved = repos.chats.addMessage.mock.calls.map(([, message]: any[]) => [message.role, message.content])
      return { output, sent, saved }
    }

    const toolRows = (messages: Array<Record<string, unknown>>) => messages.filter((m) => m.role === 'tool')

    it('runs neither the whole call nor the half-written one, tells the model, and asks again', async () => {
      const { output, sent, saved } = await run({ raw: cutOff(WHOLE, HALF), calls: [WHOLE_READ] }, ANSWER)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(mockStreamMessage).toHaveBeenCalledTimes(2)
      const rows = toolRows(sent[1])
      expect(rows.map((m) => m.toolCallId)).toEqual(['call-whole', 'call-half'])
      for (const row of rows) expect(row.content).toContain('cut off')
      expect(output).toContain('Under Appearance.')
      expect(saved.at(-1)).toEqual(['ASSISTANT', 'Under Appearance.'])
    })

    it('asks again when the half-written call is the only one', async () => {
      const { sent, output } = await run({ raw: cutOff(HALF) }, ANSWER)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(toolRows(sent[1]).map((m) => m.toolCallId)).toEqual(['call-half'])
      expect(output).toContain('Under Appearance.')
    })

    it('does not run an Anthropic call left with empty arguments', async () => {
      const { sent } = await run(
        {
          raw: { stop_reason: 'max_tokens', content: [{ type: 'tool_use', id: 'toolu-1', name: 'help_search', input: {} }] },
          calls: [{ name: 'help_search', arguments: {}, callId: 'toolu-1' }],
        },
        ANSWER,
      )
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(toolRows(sent[1])[0]).toMatchObject({ toolCallId: 'toolu-1', content: expect.stringContaining('cut off') })
    })

    it('asks again after a cut-off submit_final_response instead of taking it as the answer', async () => {
      const { saved } = await run({ text: 'Let me see.', raw: cutOff(HALF_SUBMIT) }, ANSWER)
      expect(mockStreamMessage).toHaveBeenCalledTimes(2)
      expect(saved.at(-1)).toEqual(['ASSISTANT', 'Under Appearance.'])
    })

    it('hands on a call with unreadable arguments marked, and does not take such an answer as the answer (L327)', async () => {
      const finished = (...toolCalls: unknown[]) => ({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: toolCalls } }] })
      const { saved } = await run({ text: 'Let me see.', raw: finished(HALF_SUBMIT) }, ANSWER)
      expect(mockProcessToolCalls.mock.calls[0][0]).toEqual([
        { name: 'submit_final_response', arguments: {}, callId: 'call-submit', argumentsUnreadable: true },
      ])
      expect(mockStreamMessage).toHaveBeenCalledTimes(2)
      expect(saved.at(-1)).toEqual(['ASSISTANT', 'Under Appearance.'])
    })

    it('sends no empty message after a call that Gemini garbled without a word (L412)', async () => {
      mockProcessToolCalls.mockResolvedValueOnce({
        toolMessages: [{ toolName: 'unreadable_call', success: false, content: 'it was NOT executed', rejected: 'unreadable' }],
        generatedImagePaths: [],
      } as never)
      const { sent, output } = await run({ raw: { candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] } }, ANSWER)
      expect(output).toContain('Under Appearance.')
      expect(sent[1].at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('it was NOT executed') })
      expect(wordlessAssistantTurns(sent[1])).toEqual([])
    })

    it('runs no call of a reply that a content filter ended (L325)', async () => {
      const { sent } = await run(
        { raw: { choices: [{ finish_reason: 'content_filter', message: { tool_calls: [WHOLE] } }] }, calls: [WHOLE_READ] }, ANSWER)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(toolRows(sent[1])[0].content).toContain('content filter')
    })

    it.each([
      ['its prose is the answer', 'It is under Appearance.'],
      ['a turn with no words says so', undefined],
    ])('asks a provider that filters every reply with a call twice in all: %s (L411)', async (_label, text) => {
      const reply = { text, raw: { choices: [{ finish_reason: 'content_filter', message: { tool_calls: [WHOLE] } }] }, calls: [WHOLE_READ] }
      const { sent, saved, output } = await run(reply, reply)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(sent).toHaveLength(2)
      expect(mockStreamMessage).toHaveBeenCalledTimes(2)
      if (text) expect(saved.at(-1)).toEqual(['ASSISTANT', text])
      else expect(output).toContain('error')
    })

    it('does not run a text-block call from a cut-off reply, and saves no open marker', async () => {
      mockCheckShouldUseTextBlockTools.mockReturnValueOnce(true)
      const { sent, saved } = await run(
        { text: 'One moment. [[help_search]]theme[[/help_search]] [[help_settings category="app', raw: cutOff() },
        ANSWER,
      )
      // Text-block mode never reads native calls, so the ones queued are left.
      mockDetectToolCalls.mockReset().mockReturnValue([])
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      const rejected = sent[1].filter((m) => String(m.content).includes('NOT executed'))
      expect(rejected.map((m) => m.role)).toEqual(['user', 'user'])
      expect(saved).toContainEqual(['ASSISTANT', 'One moment.'])
      expect(saved).toContainEqual(['ASSISTANT', 'Under Appearance.'])
    })

    it('keeps a final answer written as a text block as far as it got, on the last turn only (L376)', async () => {
      mockCheckShouldUseTextBlockTools.mockReturnValueOnce(true)
      const { output, saved, sent } = await run(...Array.from({ length: 10 }, () => (
        { text: 'Here. [[submit_final_response response="The answer is', raw: cutOff() })))
      // Text-block mode never reads native calls, so the ones queued are left.
      mockDetectToolCalls.mockReset().mockReturnValue([])
      expect(sent).toHaveLength(10)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(saved.filter(([role, content]) => role === 'ASSISTANT' && content === 'The answer is')).toHaveLength(1)
      expect(saved.at(-1)).toEqual(['ASSISTANT', 'The answer is'])
      expect(output).toContain('[DONE]')
    })

    it('keeps prose longer than the part of the final answer that came, on the last turn (L376)', async () => {
      mockCheckShouldUseTextBlockTools.mockReturnValueOnce(true)
      const prose = 'The mill stands where the two rivers meet. '.repeat(20).trim()
      const { saved } = await run(...Array.from({ length: 10 }, () => (
        { text: `${prose} [[submit_final_response response="In sho`, raw: cutOff() })))
      mockDetectToolCalls.mockReset().mockReturnValue([])
      expect(saved.at(-1)).toEqual(['ASSISTANT', `${prose}\n\nIn sho`])
    })

    it('writes out a final answer that arrives as an object', async () => {
      const calls = [{ name: 'submit_final_response', arguments: { response: { answer: 'Under Appearance.' } }, callId: 'c1' }]
      const { saved } = await run({ raw: { choices: [{ finish_reason: 'tool_calls' }] }, calls })
      const answer = saved.find(([role]) => role === 'ASSISTANT')?.[1]
      expect(typeof answer).toBe('string')
      expect(JSON.parse(answer as string)).toEqual({ answer: 'Under Appearance.' })
    })

    it('does not tell the model it has the data after repeated cut-offs', async () => {
      const again = { raw: cutOff(HALF) }
      const { sent } = await run(again, again, again, again, ANSWER)
      expect(sent).toHaveLength(5)
      expect(toolRows(sent[4])).toHaveLength(4)
      expect(JSON.stringify(sent[4])).not.toContain('You already have all the data')
    })

    it('says the output limit was reached when every turn is cut off, and saves no blank reply at the end', async () => {
      const { output, saved } = await run(...Array.from({ length: 10 }, () => ({ raw: cutOff(HALF) })))
      expect(mockStreamMessage).toHaveBeenCalledTimes(10)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(output).toContain('Raise Max Tokens')
      expect(output).not.toContain('[DONE]')
      // The question, and one tool-call turn for each of the nine retries.
      expect(saved).toHaveLength(10)
    })

    it('says so when a turn ends with no text and no limit was reached', async () => {
      const { output, saved } = await run({ raw: { choices: [{ finish_reason: 'stop' }] } })
      expect(output).toContain('"error"')
      expect(output).not.toContain('Max Tokens')
      expect(saved).toEqual([['USER', 'Where is the theme?']])
    })

    const ANSWERED_THEN_NAVIGATED = {
      text: 'Under Appearance.',
      raw: { choices: [{ finish_reason: 'tool_calls' }] },
      calls: [{ name: 'help_navigate', arguments: { url: '/settings?tab=appearance' }, callId: 'call-nav' }],
    }

    it('ends normally on a blank reply when the answer was written beside an earlier tool call', async () => {
      const { output, saved } = await run(ANSWERED_THEN_NAVIGATED, { raw: { choices: [{ finish_reason: 'stop' }] } })
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
      expect(output).not.toContain('"error"')
      expect(output).toContain('[DONE]')
      expect(saved).toEqual([['USER', 'Where is the theme?'], ['ASSISTANT', 'Under Appearance.']])
      // The done frame names the saved answer, so the Ask tab reads it back.
      const answer = repos.chats.addMessage.mock.calls[1][1]
      expect(encodeDoneEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ messageId: answer.id }))
    })

    it('says the rest was cut off, not that nothing was written, when earlier prose stands', async () => {
      const { output, saved } = await run(ANSWERED_THEN_NAVIGATED, { raw: { choices: [{ finish_reason: 'length' }] } })
      expect(output).toContain('what it had already written is safe in the conversation')
      expect(output).not.toContain('before a word of the answer')
      expect(saved).toEqual([['USER', 'Where is the theme?'], ['ASSISTANT', 'Under Appearance.']])
    })

    it('says the rest was lost when a blank last reply gave no finish reason (#1091)', async () => {
      repos.connections.findById.mockResolvedValue({ ...(await repos.connections.findById('conn-1')), provider: 'OPENROUTER' })
      const { output } = await run(ANSWERED_THEN_NAVIGATED, { raw: { choices: [{ finish_reason: null }] } })
      expect(output).toContain('The line went dead')
      expect(output).not.toContain('Max Tokens')
    })

    it.each([
      ['OPENROUTER', null, true],
      ['LLAMA_CPP', null, true],
      ['OPENROUTER', 'stop', undefined],
      ['OPENAI_COMPATIBLE', null, undefined],
    ])('keeps a %s reply that ended with %s, and marks its done event %s (#1107)', async (provider, finish_reason, marked) => {
      repos.connections.findById.mockResolvedValue({ ...baseConnectionProfile, provider })
      const { saved } = await run({ text: 'Under Appear', raw: { choices: [{ finish_reason }] } })
      expect(saved.at(-1)).toEqual(['ASSISTANT', 'Under Appear'])
      const [, done] = (encodeDoneEvent as jest.Mock).mock.calls.at(-1)!
      expect(done.endedWithoutReason).toBe(marked)
    })

    it('answers a half-written call in a reply that gave no finish reason, and asks again (#1091)', async () => {
      const raw = { choices: [{ finish_reason: null, message: { tool_calls: [WHOLE, HALF] } }] }
      const { output, sent } = await run({ raw, calls: [WHOLE_READ] }, ANSWER)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      const rows = toolRows(sent[1])
      expect(rows.map((m) => m.toolCallId)).toEqual(['call-whole', 'call-half'])
      for (const row of rows) expect(row.content).not.toContain('output token limit')
      expect(output).toContain('Under Appearance.')
    })

    it('does not count blank text beside a tool call as an answer', async () => {
      const { output } = await run({ ...ANSWERED_THEN_NAVIGATED, text: ' ' }, { raw: { choices: [{ finish_reason: 'stop' }] } })
      expect(output).toContain('said nothing whatever')
      expect(output).not.toContain('[DONE]')
    })
  })

  // ─── 11: A later question over stored tool rows ─────────────────────────────

  describe('a second question over stored tool calls', () => {
    /** A TOOL row as `saveToolMessages` stores it. */
    const toolRow = (result: string) => ({
      type: 'message', id: crypto.randomUUID(), role: 'TOOL', attachments: [], createdAt: '2026-01-01T00:00:02.000Z',
      content: JSON.stringify({ toolName: 'help_search', success: true, result, arguments: { query: 'theme' }, callId: 'call-1' }),
    })
    const row = (role: string, content: string) => ({
      type: 'message', id: crypto.randomUUID(), role, content, attachments: [], createdAt: '2026-01-01T00:00:01.000Z',
    })
    const STORED = [
      row('USER', 'Where do I change the theme?'),
      row('ASSISTANT', ''),
      toolRow('Calliope keeps the themes.'),
      row('ASSISTANT', 'Under Appearance.'),
      row('USER', 'And who keeps them?'),
    ]

    async function requestOver(stored: unknown[]) {
      repos.chats.getMessages.mockResolvedValue(stored)
      const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'And who keeps them?' })
      await drainStream(stream)
      return (mockStreamMessage.mock.calls[0][0] as { messages: Array<Record<string, unknown>> }).messages
    }

    it('sends no empty message and no tool row without its call id, and keeps the earlier result', async () => {
      const messages = await requestOver(STORED)
      expect(messages.filter((m) => !String(m.content ?? '').trim())).toEqual([])
      expect(messages.filter((m) => m.role === 'tool' && !m.toolCallId)).toEqual([])
      expect(messages.map((m) => [m.role, m.content])).toEqual([
        ['system', 'You are a help assistant.'],
        ['user', 'Where do I change the theme?'],
        ['user', '[Tool Result: help_search]\nCalliope keeps the themes.'],
        ['assistant', 'Under Appearance.'],
        ['user', 'And who keeps them?'],
      ])
    })

    it("shortens an old result after the profile's own number of turns", async () => {
      repos.connections.findById.mockResolvedValue({ ...baseConnectionProfile, toolResultVerbatimTurns: 1 })
      const [, , result] = await requestOver(STORED)
      expect(result.content).toContain('[Tool Result: help_search] (args: {"query":"theme"})')
      expect(result.content).not.toContain('Calliope keeps the themes.')
    })

    it('sends no empty message when it tells a model that silently repeats a call to stop', async () => {
      mockBuildTools.mockResolvedValueOnce({ tools: [{ name: 'help_search' }], modelSupportsNativeTools: true } as never)
      for (let call = 1; call <= 3; call++) {
        mockStreamMessage.mockImplementationOnce((async function* () {
          yield { content: '', rawResponse: { choices: [{ finish_reason: 'tool_calls' }] } }
        }) as never)
        mockDetectToolCalls.mockReturnValueOnce([{ name: 'help_search', arguments: { query: 'theme' }, callId: `call-${call}` }] as never)
      }
      await drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Where is the theme?' }))
      expect(mockStreamMessage).toHaveBeenCalledTimes(4)
      const { messages } = mockStreamMessage.mock.calls[3][0] as { messages: Array<Record<string, unknown>> }
      expect(messages.at(-1)!.content).toContain('You have already called the same tool')
      expect(messages.filter((sent) => !String(sent.content ?? '').trim() && !sent.toolCalls)).toEqual([])
    })
  })

  // ─── 11b: Two characters in one chat ────────────────────────────────────────

  describe('two help characters in one chat (S12.P39)', () => {
    type Sent = Array<{ role: string; content: string }>

    /** Asks the questions in turn; the messages of each request, in the order sent. */
    async function askBoth(questions: string[], replies: string[]): Promise<Sent[]> {
      const [first] = makeHelpChat().participants
      repos.chats.findById.mockResolvedValue(makeHelpChat({
        participants: [first, { ...first, id: 'p2', characterId: 'char-2', displayOrder: 1 }],
      }))
      repos.characters.findById.mockImplementation(async (id: string) =>
        id === 'char-2' ? { ...baseCharacter, id, name: 'Ottoline' } : baseCharacter)
      const stored: unknown[] = []
      repos.chats.addMessage.mockImplementation(async (_chatId: string, message: unknown) => { stored.push(message) })
      repos.chats.getMessages.mockImplementation(async () => [...stored])

      const sent: Sent[] = []
      for (const reply of replies) {
        mockStreamMessage.mockImplementationOnce(((options: { messages: Sent }) => {
          sent.push(options.messages.map(({ role, content }) => ({ role, content })))
          return (async function* () { yield { content: reply, rawResponse: { choices: [{ finish_reason: 'stop' }] } } })()
        }) as never)
      }
      for (const content of questions) {
        await drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content }))
      }
      return sent
    }

    it('answers for the first one when the vault of the second cannot be read (S1.P20)', async () => {
      const [first] = makeHelpChat().participants
      repos.chats.findById.mockResolvedValue(makeHelpChat({
        participants: [first, { ...first, id: 'p2', characterId: 'char-2', displayOrder: 1 }],
      }))
      repos.characters.findById.mockImplementation(async (id: string) => {
        if (id === 'char-2') throw new CharacterVaultUnavailableError(id, 'vault-2', 'properties.json missing')
        return baseCharacter
      })
      mockStreamMessage.mockImplementation((async function* () {
        yield { content: 'Under Appearance.', rawResponse: { choices: [{ finish_reason: 'stop' }] } }
      }) as never)
      const text = await drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Where are the themes?' }))
      expect(repos.chats.addMessage.mock.calls.map(([, m]: any[]) => m.content)).toEqual(['Where are the themes?', 'Under Appearance.'])
      // The second one's own turn starts, and says why it failed.
      expect(text).toContain('[TURN_START]')
      expect(text).toContain('char-2 has no usable vault')
      expect(text).toContain('[CHAIN_COMPLETE]')
    })

    it('goes on to the third when the second cannot be named (S1.P8)', async () => {
      const [first] = makeHelpChat().participants
      repos.chats.findById.mockResolvedValue(makeHelpChat({
        participants: [first, ...['p2', 'p3'].map((id, n) => ({ ...first, id, characterId: `char-${n + 2}`, displayOrder: n + 1 }))],
      }))
      repos.characters.findById.mockImplementation(async (id: string) => ({ ...baseCharacter, id }))
      let n = 0
      mockStreamMessage.mockImplementation((() => {
        const content = ['First answer.', 'Next answer.'][n++]
        // The next names asked for are those for the second one's turn.
        if (n === 1) jest.mocked(loadSpeakerNames).mockRejectedValueOnce(new Error('disk I/O error'))
        return (async function* () { yield { content, rawResponse: { choices: [{ finish_reason: 'stop' }] } } })()
      }) as never)
      const text = await drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Where are the themes?' }))
      expect(repos.chats.addMessage.mock.calls.map(([, m]: any[]) => [m.participantId, m.content]).slice(1)).toEqual([[first.id, 'First answer.'], ['p3', 'Next answer.']])
      expect(text).toContain('[CHAIN_COMPLETE]')
    })

    it("sends the second one the first one's answer as a user message under her name", async () => {
      const [first, second] = await askBoth(['Where are the themes?'], ['Under Appearance.', 'As she says.'])
      expect(first.slice(1)).toEqual([{ role: 'user', content: 'Where are the themes?' }])
      expect(second.slice(1)).toEqual([
        { role: 'user', content: 'Where are the themes?' },
        { role: 'user', content: '[Harriet] Under Appearance.' },
      ])
    })

    it('keeps the own earlier answers of each as assistant messages on a second question', async () => {
      const sent = await askBoth(
        ['Where are the themes?', 'And the fonts?'],
        ['Under Appearance.', 'As she says.', 'There too.', 'Quite.'],
      )
      expect(sent[2].slice(1)).toEqual([
        { role: 'user', content: 'Where are the themes?' },
        { role: 'assistant', content: 'Under Appearance.' },
        { role: 'user', content: '[Ottoline] As she says.' },
        { role: 'user', content: 'And the fonts?' },
      ])
      expect(sent[3].slice(1)).toEqual([
        { role: 'user', content: 'Where are the themes?' },
        { role: 'user', content: '[Harriet] Under Appearance.' },
        { role: 'assistant', content: 'As she says.' },
        { role: 'user', content: 'And the fonts?' },
        { role: 'user', content: '[Harriet] There too.' },
      ])
    })
  })

  // ─── 12: Calls sent beside submit_final_response ────────────────────────────

  describe('tool calls sent beside submit_final_response', () => {
    const NAVIGATE = { name: 'help_navigate', arguments: { url: '/settings?tab=appearance' }, callId: 'call-nav' }
    const SUBMIT = { name: 'submit_final_response', arguments: { response: 'I have opened Appearance for you.' }, callId: 'call-submit' }
    const NAVIGATED = {
      toolMessages: [{ toolName: 'help_navigate', success: true, content: '{"url":"/settings?tab=appearance"}', callId: 'call-nav' }],
      generatedImagePaths: [],
    }

    /** One reply asking for `calls`; `events` is the order things were run, shown and saved in. */
    async function run(calls: unknown[], finish_reason = 'tool_calls') {
      const events: string[] = []
      mockBuildTools.mockResolvedValueOnce({ tools: [{ name: 'help_navigate' }], modelSupportsNativeTools: true } as never)
      mockStreamMessage.mockImplementationOnce((async function* () {
        yield { content: '', rawResponse: { choices: [{ finish_reason }] } }
      }) as never)
      mockDetectToolCalls.mockReturnValueOnce(calls as never)
      ;(saveToolMessages as jest.Mock).mockImplementation(async () => { events.push('tool rows saved') })
      ;(encodeContentChunk as jest.Mock).mockImplementation((_encoder: unknown, text: string) => {
        events.push(`shown: ${text}`)
        return new TextEncoder().encode(text)
      })
      repos.chats.addMessage.mockImplementation(async (_id: string, message: { role: string; content: string }) => {
        events.push(`${message.role}: ${message.content}`)
      })
      const output = await drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Where is the theme?' }))
      return { events, output }
    }

    it('runs and saves them first, and then gives the answer', async () => {
      mockProcessToolCalls.mockResolvedValueOnce(NAVIGATED as never)
      const { events, output } = await run([NAVIGATE, SUBMIT])
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
      expect(mockProcessToolCalls.mock.calls[0][0]).toEqual([NAVIGATE])
      expect((saveToolMessages as jest.Mock).mock.calls[0][2]).toEqual(NAVIGATED.toolMessages)
      expect(events).toEqual([
        'USER: Where is the theme?',
        'tool rows saved',
        'shown: I have opened Appearance for you.',
        'ASSISTANT: I have opened Appearance for you.',
      ])
      expect(output).toContain('[DONE]')
      expect(mockStreamMessage).toHaveBeenCalledTimes(1)
      const [, done] = (encodeDoneEvent as jest.Mock).mock.calls.at(-1)!
      expect(done.toolsExecuted).toBe(true)
    })

    it('runs nothing when the answer comes alone', async () => {
      const { events } = await run([SUBMIT])
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(events.at(-1)).toBe('ASSISTANT: I have opened Appearance for you.')
    })

    it('does not give an answer whose calls a Stop left unrun (S12.P3)', async () => {
      mockProcessToolCalls.mockImplementationOnce(async () => {
        void stopActiveTurns('chat-1')
        return { toolMessages: [{ ...NAVIGATED.toolMessages[0], success: false, content: 'Not run: the operator stopped the turn.', rejected: 'stopped' }], generatedImagePaths: [] } as never
      })
      const { events, output } = await run([NAVIGATE, SUBMIT])
      expect(events).toEqual(['USER: Where is the theme?', 'tool rows saved'])
      expect(output).not.toContain('"error"')
    })

    it('keeps the answer when a call beside it cannot be run', async () => {
      mockProcessToolCalls.mockRejectedValueOnce(new Error('the disk is full'))
      const { events, output } = await run([NAVIGATE, SUBMIT])
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
      expect(events.at(-1)).toBe('ASSISTANT: I have opened Appearance for you.')
      expect(output).toContain('[DONE]')
    })

    it('runs none of them from a cut-off reply on the last turn', async () => {
      const cutOffReply = () => (async function* () {
        yield { content: '', rawResponse: { choices: [{ finish_reason: 'length' }] } }
      })() as never
      mockBuildTools.mockResolvedValueOnce({ tools: [{ name: 'help_navigate' }], modelSupportsNativeTools: true } as never)
      for (let turn = 0; turn < 10; turn++) {
        mockStreamMessage.mockImplementationOnce(cutOffReply)
        mockDetectToolCalls.mockReturnValueOnce([NAVIGATE, SUBMIT] as never)
      }
      await drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'Where is the theme?' }))
      expect(mockStreamMessage).toHaveBeenCalledTimes(10)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
    })
  })

  it('keeps what streamed when a lock stops the reply, and asks no further character', async () => {
    const participant = makeHelpChat().participants[0]
    repos.chats.findById.mockResolvedValue(makeHelpChat({
      participants: [participant, { ...participant, id: 'p2', displayOrder: 1 }],
    }))
    mockStreamMessage.mockImplementation(async function* () {
      yield { content: 'The Salon is' }
      const signal = currentRunStopSignal()!
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      throw new RunStoppedError()
    } as never)
    try {
      const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'What is it?' })
      while (mockStreamMessage.mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve))
      await new Promise((resolve) => setImmediate(resolve))
      await stopRunsForLock()
      const text = await drainStream(stream)

      const saved = repos.chats.addMessage.mock.calls.map(([, message]: any[]) => [message.role, message.content])
      expect(saved).toEqual([['USER', 'What is it?'], ['ASSISTANT', 'The Salon is']])
      expect(text).toContain('[DONE]')
      expect(mockStreamMessage).toHaveBeenCalledTimes(1)
    } finally {
      allowRunsAfterUnlock()
    }
  })

  it('does not mark a stopped reply as possibly cut off, whatever the reply before it said (#1107)', async () => {
    repos.connections.findById.mockResolvedValue({ ...baseConnectionProfile, provider: 'OPENROUTER' })
    mockBuildTools.mockResolvedValueOnce({ tools: [{ name: 'help_search' }], modelSupportsNativeTools: true } as never)
    mockDetectToolCalls.mockReturnValueOnce([{ name: 'help_search', arguments: { query: 'x' }, callId: 'c1' }] as never)
    mockStreamMessage.mockImplementationOnce((async function* () {
      yield { content: '', rawResponse: { choices: [{ finish_reason: null }] } }
    }) as never)
    mockStreamMessage.mockImplementationOnce((async function* () {
      yield { content: 'The Salon is' }
      const signal = currentTurnStopSignal()!
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    }) as never)
    const drained = drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'What is it?' }))
    while (mockStreamMessage.mock.calls.length < 2) await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    await stopActiveTurns('chat-1')
    await drained
    const [, done] = (encodeDoneEvent as jest.Mock).mock.calls.at(-1)!
    expect(done.messageId).toBeTruthy()
    expect(done.endedWithoutReason).toBeUndefined()
  })

  it('keeps what streamed when the operator stops the reply, and asks no further character', async () => {
    const participant = makeHelpChat().participants[0]
    repos.chats.findById.mockResolvedValue(makeHelpChat({
      participants: [participant, { ...participant, id: 'p2', displayOrder: 1 }],
    }))
    mockStreamMessage.mockImplementation(async function* () {
      yield { content: 'The Salon is' }
      const signal = currentTurnStopSignal()!
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    } as never)
    const stream = await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'What is it?' })
    // The window it was asked from has been closed; Stop still reaches it.
    await stream.cancel()
    while (mockStreamMessage.mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    expect(await stopActiveTurns('chat-1')).toEqual({ stopped: 1, settled: true })

    const saved = repos.chats.addMessage.mock.calls.map(([, message]: any[]) => [message.role, message.content])
    expect(saved).toEqual([['USER', 'What is it?'], ['ASSISTANT', 'The Salon is']])
    expect(mockStreamMessage).toHaveBeenCalledTimes(1)
  })

  // Nobody asks again after a Stop, so it is a last turn too (L376).
  const LONG_PROSE = 'The mill stands where the two rivers meet. '.repeat(20).trim()
  it.each([
    ['', 'The Salon is', 'The Salon is'],
    [`${LONG_PROSE} `, 'In sho', `${LONG_PROSE}\n\nIn sho`],
  ])('keeps what had arrived of a final answer written as a text block when the operator stops it, after %p', async (prose, part, kept) => {
    mockBuildTools.mockResolvedValueOnce({ tools: [{ name: 'help_search' }], modelSupportsNativeTools: false } as never)
    mockCheckShouldUseTextBlockTools.mockReturnValueOnce(true)
    mockStreamMessage.mockImplementationOnce((async function* () {
      yield { content: `${prose}[[submit_final_response response="${part}` }
      const signal = currentTurnStopSignal()!
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    }) as never)
    const drained = drainStream(await handleHelpChatMessage(repos as any, 'chat-1', 'user-1', { content: 'What is it?' }))
    while (mockStreamMessage.mock.calls.length === 0) await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
    await stopActiveTurns('chat-1')
    await drained
    const saved = repos.chats.addMessage.mock.calls.map(([, message]: any[]) => [message.role, message.content])
    expect(saved).toEqual([['USER', 'What is it?'], ['ASSISTANT', kept]])
  })
})
