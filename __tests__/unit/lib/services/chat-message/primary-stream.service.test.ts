import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { fakeRepositories } from '../../../../helpers/fake-repositories'

type ChunkLike = {
  content?: string
  done?: boolean
  usage?: unknown
  cacheUsage?: unknown
  attachmentResults?: unknown
  rawResponse?: unknown
  thoughtSignature?: string
  thinkingBlocks?: unknown[]
}

// --- streamMessage controllable generator -------------------------------------
let nextStreamMessageScripts: ChunkLike[][] = []
let nextStreamMessageBehaviours: Array<'happy' | 'throw'> = []
let nextStreamMessageErrors: Array<Error> = []
const streamMessageCalls: Array<Record<string, unknown>> = []

async function* mockStreamMessageImpl(opts: Record<string, unknown>): AsyncGenerator<ChunkLike> {
  const callIndex = streamMessageCalls.length
  streamMessageCalls.push(opts)
  const chunks = nextStreamMessageScripts[callIndex] ?? []
  const behaviour = nextStreamMessageBehaviours[callIndex] ?? 'happy'
  for (const chunk of chunks) {
    yield chunk
  }
  if (behaviour === 'throw') {
    throw nextStreamMessageErrors[callIndex] ?? new Error(`stream-${callIndex}-broke`)
  }
}

const mockSafeEnqueue = jest.fn((controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => {
  controller.enqueue(chunk)
  return true
})
const mockEncodeContentChunk = jest.fn((_encoder: TextEncoder, text: string) => ({ contentChunk: text }))
const mockEncodeStatusEvent = jest.fn((_encoder: TextEncoder, payload: unknown) => ({ status: payload }))

const mockSaveAssistantMessage = jest.fn<() => Promise<string>>().mockResolvedValue('preserved-id-1')
const mockAttemptRequestLimitRecovery = jest.fn<() => Promise<{ success: boolean; stopped?: true; messageId?: string; isStaticFallback: boolean }>>()
const mockAttemptHardErrorFailover = jest.fn<() => Promise<{ recovered: boolean; attempts: unknown[]; tierPickWasOffered: boolean }>>()
const mockIsToolUnsupportedError = jest.fn<(e: unknown) => boolean>(() => false)
const mockIsRecoverableRequestError = jest.fn<(e: unknown) => boolean>(() => false)

const mockMarkMailAlertsDelivered = jest.fn()
jest.mock('@/lib/post-office/mailbox', () => ({
  markMailAlertsDelivered: (...args: unknown[]) => mockMarkMailAlertsDelivered(...args),
}))

jest.mock('@/lib/logging/create-logger', () => {
  const create = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() })
  return { createServiceLogger: create, createLogger: create }
})

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (opts: Record<string, unknown>) => mockStreamMessageImpl(opts),
  encodeContentChunk: (encoder: TextEncoder, text: string) => mockEncodeContentChunk(encoder, text),
  encodeStatusEvent: (encoder: TextEncoder, payload: unknown) => mockEncodeStatusEvent(encoder, payload),
  safeEnqueue: (controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => mockSafeEnqueue(controller, chunk),
  applyReasoningChunk: jest.fn(),
  flushReasoningSegment: jest.fn(),
  nextTurnSeq: (s: { nextTurnSeq?: number }) => {
    const n = s.nextTurnSeq ?? 0
    s.nextTurnSeq = n + 1
    return n
  },
}))

jest.mock('@/lib/services/chat-message/message-finalizer.service', () => ({
  saveAssistantMessage: (...args: any[]) => mockSaveAssistantMessage(...(args as [])),
}))

jest.mock('@/lib/services/chat-message/recovery.service', () => ({
  attemptRequestLimitRecovery: (...args: any[]) => mockAttemptRequestLimitRecovery(...(args as [])),
}))

jest.mock('@/lib/llm/errors', () => ({
  isToolUnsupportedError: (e: unknown) => mockIsToolUnsupportedError(e),
  isRecoverableRequestError: (e: unknown) => mockIsRecoverableRequestError(e),
}))

// The fallback chain is a sibling service with its own suite; isolate it here
// the way `recovery.service` already is, so these cases keep testing what
// `runPrimaryStream` does with an error rather than what the chain does.
// `attemptHardErrorFailover` returning `recovered: false` with no attempts is
// exactly what it returns for a failure that is not fallback-eligible.
jest.mock('@/lib/services/chat-message/provider-failover.service', () => ({
  attemptHardErrorFailover: (...args: any[]) => mockAttemptHardErrorFailover(...(args as [])),
}))

const mockGetProvider = jest.fn<(name: string) => unknown>()
jest.mock('@/lib/plugins/provider-registry', () => ({ getProvider: (name: string) => mockGetProvider(name) }))

const mockRecordNativeToolRefusal = jest.fn()
jest.mock('@/lib/llm/model-catalog', () => ({
  recordNativeToolRefusal: (...args: unknown[]) => mockRecordNativeToolRefusal(...args),
}))

jest.mock('@/lib/llm/message-formatter', () => ({
  // Pass through unchanged — the closure does final newline trimming itself.
  normalizeContentBlockFormat: (s: string) => s,
  stripCharacterNamePrefix: (s: string, _name: string, _aliases: unknown) => s,
}))

let mockTurnStopped = false
jest.mock('@/lib/chat/turn-control', () => ({
  isCurrentTurnStopped: () => mockTurnStopped,
  currentTurnStopSignal: () => undefined,
}))

const mockSaveToolMessages = jest.fn<(...args: any[]) => Promise<unknown>>()
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  saveToolMessages: (...args: any[]) => mockSaveToolMessages(...args),
}))

const {
  runPrimaryStream,
  makePreservePartialOnError: makePreserve,
} = require('@/lib/services/chat-message/primary-stream.service') as typeof import('@/lib/services/chat-message/primary-stream.service')

type PreserveOptions = Parameters<typeof makePreserve>[0]
/** A native turn's preserver, unless the case says otherwise. */
const makePreservePartialOnError = (
  opts: Omit<PreserveOptions, 'resolvedToolMode' | 'toolWhisperContext'> & Partial<PreserveOptions>,
) => makePreserve({
  resolvedToolMode: () => 'native',
  toolWhisperContext: async () => ({ userParticipantId: 'up-1', allowCrossCharacterVaultReads: false }),
  ...opts,
})

function makeStreaming(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    fullResponse: '',
    effectiveProfile: { provider: 'ANTHROPIC', modelName: 'claude', baseUrl: null } as any,
    effectiveApiKey: 'k',
    usage: null,
    cacheUsage: null,
    attachmentResults: null,
    rawResponse: null,
    thoughtSignature: undefined,
    hasStartedStreaming: false,
    routeFailures: [],
    routeVia: 'primary',
    ...overrides,
  } as any
}

function makeBaseOpts(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    // No chat row: the pause the turn began with stands.
    repos: fakeRepositories({ chats: { findById: async () => null } }).container as any,
    chatId: 'chat-1',
    userId: 'user-1',
    chat: { isPaused: false } as any,
    character: { id: 'char-1', name: 'Alice', aliases: [] } as any,
    characterParticipant: { id: 'cp-1' } as any,
    userParticipantId: 'up-1',
    isMultiCharacter: false,
    formattedMessages: [{ role: 'user', content: 'Hi' }] as any,
    modelParams: { temperature: 0.7 },
    actualTools: [{ name: 'doc_open_file' }],
    useNativeWebSearch: false,
    preGeneratedAssistantMessageId: 'pre-msg-1',
    attachedFiles: [],
    originalMessage: 'Hi',
    connectionProfile: { provider: 'ANTHROPIC', modelName: 'claude' } as any,
    streaming: makeStreaming(),
    controller: { enqueue: jest.fn() } as any,
    encoder: new TextEncoder(),
    preservePartialOnError: jest.fn(async () => undefined),
    ...overrides,
  }
}

describe('primary-stream.service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    streamMessageCalls.length = 0
    mockTurnStopped = false
    mockGetProvider.mockReturnValue(undefined)
    nextStreamMessageScripts = []
    nextStreamMessageBehaviours = []
    nextStreamMessageErrors = []
    mockIsToolUnsupportedError.mockReturnValue(false)
    mockIsRecoverableRequestError.mockReturnValue(false)
    // Default: no understudy takes the turn, so the error propagates the way
    // it did before fallback chains existed. Cases that exercise the chain
    // override this.
    mockAttemptHardErrorFailover.mockResolvedValue({
      recovered: false,
      attempts: [],
      tierPickWasOffered: false,
    })
  })

  describe('makePreservePartialOnError', () => {
    it('no-ops when nothing has streamed yet', async () => {
      const streaming = makeStreaming({ hasStartedStreaming: false, fullResponse: '' })
      const preserve = makePreservePartialOnError({
        repos: {} as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
      })
      await preserve(new Error('boom'))
      expect(mockSaveAssistantMessage).not.toHaveBeenCalled()
    })

    it('A3: preserves prose a tool-loop continuation streamed, though the primary stream never did', async () => {
      // The first response was a silent tool call, so `hasStartedStreaming`
      // was never set; the continuation's prose reached the user all the same.
      const streaming = makeStreaming({ hasStartedStreaming: false, fullResponse: 'Searching the moor, I find' })
      const toolMessages = [{ toolName: 'search', content: 'found', success: true, callId: 'tc-1' }]
      const generatedImagePaths: any[] = []
      const preserve = makePreservePartialOnError({
        repos: {} as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
        getToolArtifacts: () => ({ toolMessages: toolMessages as any, generatedImagePaths }),
      })

      await preserve(new Error('stalled'))

      expect(mockSaveAssistantMessage).toHaveBeenCalledTimes(1)
      const args = mockSaveAssistantMessage.mock.calls[0] as unknown[]
      expect(args[4]).toContain('Searching the moor, I find')
      // The tool that ran took effect; its row is kept beside the partial.
      expect(args[8]).toBe(generatedImagePaths)
      expect(args[9]).toBe(toolMessages)
    })

    // Half a call can hold the words of a whisper; none of it is the reply (L326).
    describe('tool-call markers in what is kept', () => {
      const base = (streaming: unknown, more: object = {}) => ({
        repos: {} as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming: streaming as any,
        preGeneratedAssistantMessageId: 'pre',
        ...more,
      })
      const saved = () => mockSaveAssistantMessage.mock.calls.map((args) => (args as unknown[])[4])
      const OOC = '\n\n{{OOC: stream ended abruptly (boom)}}'

      it.each([
        ['text-block', 'an open block', 'She nods. [[WHISPER to="Ada"]]Meet me at the do', 'She nods.'],
        ['text-block', 'an opening tag', 'She nods. [[whisper message="Meet me at', 'She nods.'],
        ['text-block', 'a closed block and an open one', 'She nods. [[rng type="d6" /]] And waits. [[whisper to="Ada"]]Meet', 'She nods. And waits.'],
        ['simple-json', 'an open object', 'She nods. <tool_call>{"name":"whisper","arguments":{"message":"Meet me at the do', 'She nods.'],
        ['simple-json', 'an open object in a code fence', 'She nods. <tool_call>\n```json\n{"name":"whisper","arguments":{"message":"Meet', 'She nods.'],
        ['simple-json', 'an open array', 'She nods. <tool_call>[{"name":"whisper","arguments":{"message":"Meet', 'She nods.'],
        ['simple-json', 'a tag and nothing after it', 'She nods. <tool_call>', 'She nods.'],
        ['simple-json', 'a closed call and prose after it', 'She nods. <tool_call>{"name":"rng","arguments":{}}</tool_call> And waits.', 'She nods.  And waits.'],
        // What follows an open tag may be a second call in any state (L413).
        ['simple-json', 'a call that never closed, and what follows it', 'She nods. <tool_call>{"name":"rng","arguments":{}} And waits.', 'She nods.'],
        ['simple-json', 'no call, and two spaces, which are prose', 'One.  Two', 'One.  Two'],
        ['native', 'a closed block', 'She nods. [[whisper to="Ada"]]Meet me.[[/whisper]] She waits.', 'She nods. She waits.'],
        ['simple-json', 'the second of two calls, half-written (L413)', 'She nods. <tool_call>[{"name":"search","arguments":{}},{"name":"whisper","arguments":{"message":"the secret', 'She nods.'],
        ['native', 'a wiki link, which is prose', 'See [[Harbor]] for the map, and', 'See [[Harbor]] for the map, and'],
        ['native', 'two spaces, which are prose', 'One.  Two', 'One.  Two'],
      ] as const)('%s, %s: saves only the prose when the first stream throws', async (mode, _label, text, prose) => {
        const streaming = makeStreaming()
        nextStreamMessageScripts = [[{ content: text }]]
        nextStreamMessageBehaviours = ['throw']
        nextStreamMessageErrors = [new Error('boom')]
        await expect(runPrimaryStream(makeBaseOpts({
          streaming,
          preservePartialOnError: makePreservePartialOnError(base(streaming, { resolvedToolMode: () => mode })),
        }) as any)).rejects.toThrow('boom')
        expect(saved()).toEqual([prose + OOC])
      })

      it('takes out the provider\'s own markup, finished and not', async () => {
        const sdk = jest.requireActual('@quilltap/plugin-sdk/runtime') as typeof import('@quilltap/plugin-sdk/runtime')
        mockGetProvider.mockReturnValue({ text: { tools: {
          hasTextToolMarkers: sdk.hasAnyXMLToolMarkers,
          parseTextToolCalls: sdk.parseAllXMLAsToolCalls,
          stripTextToolMarkers: sdk.stripAllXMLToolMarkers,
        } } })
        const streaming = makeStreaming({
          fullResponse: 'She <em>nods</em>. <invoke name="rng"><parameter name="type">d6</parameter></invoke> And waits. '
            + '<function_calls><invoke name="whisper"><parameter name="message">Meet me at',
        })
        await makePreservePartialOnError(base(streaming))(new Error('boom'))
        expect(saved()).toEqual(['She <em>nods</em>. And waits.' + OOC])
      })

      it('cuts nothing from the responses that had finished before the one that broke off', async () => {
        const finished = 'She writes [[whisper to="Ada"]] on the slate, to show how.'
        const streaming = makeStreaming({ fullResponse: `${finished}\n\nThen she turns. [[whisper to="Ada"]]Meet` })
        await makePreservePartialOnError(base(streaming, { resolvedToolMode: () => 'text-block' }))(new Error('boom'), finished.length)
        expect(saved()).toEqual([`${finished}\n\nThen she turns.` + OOC])
      })

      it('saves no message made only of markers, and keeps the rows of the tools that ran, for the seats that may read them', async () => {
        const toolMessages = [{ toolName: 'search', content: 'found', success: true }]
        for (const fullResponse of ['[[whisper to="Ada"]]Meet me at', '']) {
          mockSaveToolMessages.mockClear()
          const mailAlertsOwed = { id: 'owed' }
          await makePreservePartialOnError(base(makeStreaming({ fullResponse }), {
            resolvedToolMode: () => 'text-block',
            mailAlertsOwed,
            getToolArtifacts: () => ({ toolMessages, generatedImagePaths: [] }),
          }))(new Error('boom'))
          expect(mockSaveAssistantMessage).not.toHaveBeenCalled()
          expect(mockSaveToolMessages).toHaveBeenCalledTimes(1)
          const args = mockSaveToolMessages.mock.calls[0]
          expect(args[2]).toBe(toolMessages)
          expect(args.slice(4)).toEqual(['ch', 'cp', { userParticipantId: 'up-1', allowCrossCharacterVaultReads: false }])
          expect(mockMarkMailAlertsDelivered).toHaveBeenCalledWith(mailAlertsOwed, expect.anything())
        }
      })

      it.each(['<tool_call>', '<tool_call>\n```json\n{"name":"whis'])('saves no message made only of %j', async (fullResponse) => {
        await makePreservePartialOnError(base(makeStreaming({ fullResponse }), { resolvedToolMode: () => 'simple-json' }))(new Error('boom'))
        expect(mockSaveAssistantMessage).not.toHaveBeenCalled()
      })

      it('saves nothing at all when only half a call had arrived, and leaves the informs pending', async () => {
        const markConsumed = jest.fn()
        await makePreservePartialOnError(base(makeStreaming({ fullResponse: '[[whisper to="Ada"]]Meet me at' }), {
          resolvedToolMode: () => 'text-block', informRowIds: ['row-1'], repos: { chatInforms: { markConsumed } },
        }))(new Error('boom'))
        expect(mockSaveAssistantMessage).not.toHaveBeenCalled()
        expect(mockSaveToolMessages).not.toHaveBeenCalled()
        expect(markConsumed).not.toHaveBeenCalled()
      })

      it('saves the tool rows beside the prose for the seats that may read them', async () => {
        await makePreservePartialOnError(base(makeStreaming({ fullResponse: 'She nods.' })))(new Error('boom'))
        expect((mockSaveAssistantMessage.mock.calls[0] as unknown[])[13]).toEqual({ userParticipantId: 'up-1', allowCrossCharacterVaultReads: false })
      })
    })

    it('A3: reads the tool results at preservation time, not when the preserver was made', async () => {
      const streaming = makeStreaming({ fullResponse: 'partial' })
      const toolMessages: any[] = []
      const preserve = makePreservePartialOnError({
        repos: {} as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
        getToolArtifacts: () => ({ toolMessages, generatedImagePaths: [] }),
      })
      toolMessages.push({ toolName: 'search', content: 'found', success: true })

      await preserve(new Error('stalled'))

      expect((mockSaveAssistantMessage.mock.calls[0] as unknown[])[9]).toHaveLength(1)
    })

    it('preserves once and is idempotent on subsequent calls', async () => {
      const streaming = makeStreaming({
        hasStartedStreaming: true,
        fullResponse: 'partial response here',
        effectiveProfile: { provider: 'ANTHROPIC', modelName: 'claude' } as any,
        usage: { promptTokens: 3 },
      })
      const preserve = makePreservePartialOnError({
        repos: { tag: 'repos' } as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
      })

      await preserve(new Error('boom'))
      await preserve(new Error('boom-again'))

      expect(mockSaveAssistantMessage).toHaveBeenCalledTimes(1)
      const args = mockSaveAssistantMessage.mock.calls[0] as unknown[]
      const preservedContent = args[4] as string
      expect(preservedContent).toContain('partial response here')
      expect(preservedContent).toContain('OOC: stream ended abruptly (boom)')
    })

    it('swallows persistError so the original error still propagates from the caller', async () => {
      mockSaveAssistantMessage.mockRejectedValueOnce(new Error('db-down'))
      const streaming = makeStreaming({
        hasStartedStreaming: true,
        fullResponse: 'something',
      })
      const preserve = makePreservePartialOnError({
        repos: {} as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
      })

      await expect(preserve(new Error('boom'))).resolves.toBeUndefined()
    })

    // A preserved partial IS a persisted assistant turn, and the model read the
    // inform before the stream fell over. If this path did not consume, the
    // same out-of-character passage would arrive again on the seat's next turn.
    it('consumes the turn\'s informs against the preserved message', async () => {
      mockSaveAssistantMessage.mockResolvedValueOnce('pre')
      const markConsumed = jest.fn().mockResolvedValue(1)
      const streaming = makeStreaming({
        hasStartedStreaming: true,
        fullResponse: 'partial response here',
      })
      const preserve = makePreservePartialOnError({
        repos: { chatInforms: { markConsumed } } as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
        informRowIds: ['row-1'],
      })

      await preserve(new Error('boom'))

      expect(markConsumed).toHaveBeenCalledWith(['row-1'], 'pre')
    })

    it('touches nothing when the turn carried no inform', async () => {
      const markConsumed = jest.fn()
      const streaming = makeStreaming({
        hasStartedStreaming: true,
        fullResponse: 'partial response here',
      })
      const preserve = makePreservePartialOnError({
        repos: { chatInforms: { markConsumed } } as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
        informRowIds: [],
      })

      await preserve(new Error('boom'))

      expect(markConsumed).not.toHaveBeenCalled()
    })

    it('leaves the rows pending when the preserve itself fails to persist', async () => {
      mockSaveAssistantMessage.mockRejectedValueOnce(new Error('db-down'))
      const markConsumed = jest.fn()
      const streaming = makeStreaming({
        hasStartedStreaming: true,
        fullResponse: 'something',
      })
      const preserve = makePreservePartialOnError({
        repos: { chatInforms: { markConsumed } } as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming,
        preGeneratedAssistantMessageId: 'pre',
        informRowIds: ['row-1'],
      })

      await preserve(new Error('boom'))

      expect(markConsumed).not.toHaveBeenCalled()
    })

    it('marks the turn\'s announced letters alerted against the preserved message', async () => {
      mockSaveAssistantMessage.mockResolvedValueOnce('pre')
      mockMarkMailAlertsDelivered.mockClear()
      const owed = { vaultId: 'vault-a', paths: ['Mail/one.md'] }
      const preserve = makePreservePartialOnError({
        repos: { chatInforms: { markConsumed: jest.fn() } } as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming: makeStreaming({ hasStartedStreaming: true, fullResponse: 'partial response here' }),
        preGeneratedAssistantMessageId: 'pre',
        mailAlertsOwed: owed,
      })

      await preserve(new Error('boom'))

      expect(mockMarkMailAlertsDelivered).toHaveBeenCalledWith(owed, { chatId: 'c', via: 'preserved-partial' })
    })

    it('leaves the letters unalerted when the preserve itself fails to persist', async () => {
      mockSaveAssistantMessage.mockRejectedValueOnce(new Error('db-down'))
      mockMarkMailAlertsDelivered.mockClear()
      const preserve = makePreservePartialOnError({
        repos: { chatInforms: { markConsumed: jest.fn() } } as any,
        chatId: 'c',
        character: { id: 'ch', name: 'Alice', aliases: [] } as any,
        characterParticipant: { id: 'cp' },
        streaming: makeStreaming({ hasStartedStreaming: true, fullResponse: 'something' }),
        preGeneratedAssistantMessageId: 'pre',
        mailAlertsOwed: { vaultId: 'vault-a', paths: ['Mail/one.md'] },
      })

      await preserve(new Error('boom'))

      expect(mockMarkMailAlertsDelivered).not.toHaveBeenCalled()
    })
  })

  describe('runPrimaryStream — thinking blocks (#548)', () => {
    it('keeps the response\'s thinking blocks beside its raw response, and none when it carried none', async () => {
      const blocks = [{ type: 'thinking', thinking: 'First the file.', signature: 'sig-1' }, { type: 'redacted_thinking', data: 'opaque-1' }]
      nextStreamMessageScripts = [[{ content: 'Hm.' }, { done: true, rawResponse: { id: 'r1' }, thinkingBlocks: blocks }]]
      nextStreamMessageBehaviours = ['happy']
      const opts = makeBaseOpts()
      await runPrimaryStream(opts as any)
      expect(opts.streaming.rawResponse).toEqual({ id: 'r1' })
      expect(opts.streaming.thinkingBlocks).toBe(blocks)

      // A response with no blocks leaves none: never an earlier response's.
      streamMessageCalls.length = 0
      nextStreamMessageScripts = [[{ content: 'Again.' }, { done: true, rawResponse: { id: 'r2' } }]]
      const again = makeBaseOpts({ streaming: makeStreaming({ thinkingBlocks: blocks }) })
      await runPrimaryStream(again as any)
      expect(again.streaming.rawResponse).toEqual({ id: 'r2' })
      expect(again.streaming.thinkingBlocks).toBeUndefined()
    })
  })

  describe('runPrimaryStream — happy path', () => {
    it('streams content, flips hasStartedStreaming, updates streaming state, returns no earlyReturn', async () => {
      nextStreamMessageScripts = [[
        { content: 'Hel' },
        { content: 'lo!' },
        { done: true, usage: { promptTokens: 5 }, cacheUsage: { cacheReadInputTokens: 1 }, rawResponse: { id: 'r1' }, thoughtSignature: 'sig' },
      ]]
      nextStreamMessageBehaviours = ['happy']

      const opts = makeBaseOpts()
      const result = await runPrimaryStream(opts as any)

      expect(result.earlyReturn).toBeUndefined()
      expect(opts.streaming.fullResponse).toBe('Hello!')
      expect(opts.streaming.hasStartedStreaming).toBe(true)
      expect(opts.streaming.usage).toEqual({ promptTokens: 5 })
      expect(opts.streaming.cacheUsage).toEqual({ cacheReadInputTokens: 1 })
      expect(opts.streaming.rawResponse).toEqual({ id: 'r1' })
      expect(opts.streaming.thoughtSignature).toBe('sig')
      expect(opts.preservePartialOnError).not.toHaveBeenCalled()

      const sent = streamMessageCalls[0]!
      expect(sent.tools).toEqual([{ name: 'doc_open_file' }])
      expect(sent).not.toHaveProperty('previousResponseId')
      expect(sent.userId).toBe('user-1')
      expect(sent.messageId).toBe('pre-msg-1')
      expect(sent.characterId).toBe('char-1')
    })
  })

  describe('runPrimaryStream — native tools refused', () => {
    it('records the refusal and hands the turn back for a text-tool retry', async () => {
      mockIsToolUnsupportedError.mockReturnValue(true)
      nextStreamMessageScripts = [[]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('TOOLS_UNSUPPORTED')]

      const opts = makeBaseOpts({ resolvedToolMode: 'native' })
      const result = await runPrimaryStream(opts as any)

      expect(result).toEqual({ retryWithTextTools: true })
      // The request is not re-sent here: the orchestrator rebuilds the prompt first.
      expect(streamMessageCalls).toHaveLength(1)
      expect(mockRecordNativeToolRefusal).toHaveBeenCalledWith({ provider: 'ANTHROPIC', modelName: 'claude', baseUrl: null })
      expect(mockEncodeStatusEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        message: 'Retrying with text tools for Alice...',
      }))
      expect(opts.preservePartialOnError).not.toHaveBeenCalled()
    })

    it('does not hand back a turn that sent no native tools (falls through to preserve)', async () => {
      mockIsToolUnsupportedError.mockReturnValue(true)
      nextStreamMessageScripts = [[]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('TOOLS_UNSUPPORTED')]

      const opts = makeBaseOpts({ actualTools: [], resolvedToolMode: 'simple-json' })
      await expect(runPrimaryStream(opts as any)).rejects.toThrow('TOOLS_UNSUPPORTED')
      expect(streamMessageCalls).toHaveLength(1)
      expect(mockRecordNativeToolRefusal).not.toHaveBeenCalled()
      expect(opts.preservePartialOnError).toHaveBeenCalledTimes(1)
    })
  })

  describe('runPrimaryStream — recoverable request error', () => {
    it('returns earlyReturn when recovery succeeds', async () => {
      mockIsRecoverableRequestError.mockReturnValue(true)
      mockAttemptRequestLimitRecovery.mockResolvedValueOnce({
        success: true,
        messageId: 'recovered-msg-id',
        isStaticFallback: false,
      })
      nextStreamMessageScripts = [[]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('CONTEXT_TOO_LONG')]

      const opts = makeBaseOpts({
        isMultiCharacter: true,
        chat: { isPaused: true },
        userParticipantId: 'up-special',
      })
      const result = await runPrimaryStream(opts as any)

      expect(result.earlyReturn).toEqual({
        isMultiCharacter: true,
        hasContent: true,
        messageId: 'recovered-msg-id',
        userParticipantId: 'up-special',
        isPaused: true,
      })
      expect(opts.preservePartialOnError).not.toHaveBeenCalled()
      expect(mockAttemptHardErrorFailover).not.toHaveBeenCalled()
    })

    it('answers the pause as it stands once the recovery is saved', async () => {
      const row = { isPaused: true }
      mockIsRecoverableRequestError.mockReturnValue(true)
      mockAttemptRequestLimitRecovery.mockImplementationOnce(async () => {
        row.isPaused = false // Resume, pressed meanwhile
        return { success: true, messageId: 'recovered-msg-id', isStaticFallback: false }
      })
      nextStreamMessageScripts = [[]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('CONTEXT_TOO_LONG')]

      const result = await runPrimaryStream(makeBaseOpts({
        chat: { isPaused: true },
        repos: fakeRepositories({ chats: { findById: async () => ({ ...row }) as never } }).container,
      }) as any)

      expect(result.earlyReturn).toMatchObject({ messageId: 'recovered-msg-id', isPaused: false })
    })

    it('recovers on the same connection profile as the turn it recovers', async () => {
      mockIsRecoverableRequestError.mockReturnValue(true)
      mockAttemptRequestLimitRecovery.mockResolvedValueOnce({
        success: true,
        messageId: 'recovered-msg-id',
        isStaticFallback: false,
      })
      nextStreamMessageScripts = [[]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('CONTEXT_TOO_LONG')]

      const turnProfile = {
        id: 'profile-turn',
        provider: 'OPENROUTER',
        modelName: 'turn-model',
        baseUrl: 'https://turn.example.test/v1',
      }
      const opts = makeBaseOpts({
        // The participant's own profile differs from the one the turn ran on.
        connectionProfile: {
          id: 'profile-seat',
          provider: 'ANTHROPIC',
          modelName: 'claude',
          baseUrl: 'https://seat.example.test',
        },
        streaming: makeStreaming({ effectiveProfile: turnProfile, effectiveApiKey: 'turn-key' }),
      })
      await runPrimaryStream(opts as any)

      expect(mockAttemptRequestLimitRecovery).toHaveBeenCalledTimes(1)
      const recoveryOpts = (mockAttemptRequestLimitRecovery.mock.calls[0] as any[])[0]
      expect(recoveryOpts.connectionProfile.id).toBe('profile-turn')
      expect(recoveryOpts.connectionProfile.provider).toBe('OPENROUTER')
      expect(recoveryOpts.connectionProfile.baseUrl).toBe('https://turn.example.test/v1')
      expect(recoveryOpts.apiKey).toBe('turn-key')
    })

    it('re-throws + preserves when recovery fails', async () => {
      mockIsRecoverableRequestError.mockReturnValue(true)
      mockAttemptRequestLimitRecovery.mockResolvedValueOnce({
        success: false,
        isStaticFallback: false,
      })
      nextStreamMessageScripts = [[]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('CONTEXT_TOO_LONG')]

      const opts = makeBaseOpts()
      await expect(runPrimaryStream(opts as any)).rejects.toThrow('CONTEXT_TOO_LONG')
      expect(opts.preservePartialOnError).toHaveBeenCalledTimes(1)
    })
  })

  it('hands back a stopped turn, and asks no stand-in, when the recovery is stopped before its first word', async () => {
    mockIsRecoverableRequestError.mockReturnValue(true)
    mockAttemptRequestLimitRecovery.mockResolvedValueOnce({ success: false, stopped: true, isStaticFallback: false })
    nextStreamMessageScripts = [[]]
    nextStreamMessageBehaviours = ['throw']
    nextStreamMessageErrors = [new Error('CONTEXT_TOO_LONG')]

    const opts = makeBaseOpts()
    await expect(runPrimaryStream(opts as any)).resolves.toEqual({})
    expect(mockAttemptHardErrorFailover).not.toHaveBeenCalled()
    expect(opts.preservePartialOnError).not.toHaveBeenCalled()
    expect(opts.streaming.fullResponse).toBe('')
  })

  // What replaces a reply may run only while none of it has been shown: it would save its own words, not these.
  describe('runPrimaryStream — a request error after text was shown', () => {
    const breakOff = (text: string) => {
      nextStreamMessageScripts = [[{ content: text }]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('The response exceeded the output token limit')]
    }

    it('keeps the text with its reason, and does not start the request-limit recovery', async () => {
      mockIsRecoverableRequestError.mockReturnValue(true)
      mockAttemptRequestLimitRecovery.mockResolvedValue({ success: true, messageId: 'apology', isStaticFallback: false })
      breakOff('The lamp gutters, and')
      const streaming = makeStreaming()
      const opts = makeBaseOpts({
        streaming,
        preservePartialOnError: makePreservePartialOnError({
          repos: {} as any,
          chatId: 'chat-1',
          character: { id: 'char-1', name: 'Alice', aliases: [] } as any,
          characterParticipant: { id: 'cp-1' },
          streaming,
          preGeneratedAssistantMessageId: 'pre-msg-1',
        }),
      })

      await expect(runPrimaryStream(opts as any)).rejects.toThrow('output token limit')

      expect(mockAttemptRequestLimitRecovery).not.toHaveBeenCalled()
      expect(mockSaveAssistantMessage).toHaveBeenCalledTimes(1)
      expect((mockSaveAssistantMessage.mock.calls[0] as unknown[])[4]).toBe(
        'The lamp gutters, and\n\n{{OOC: stream ended abruptly (The response exceeded the output token limit)}}',
      )
    })

    it('still recovers when only blank text had come', async () => {
      mockIsRecoverableRequestError.mockReturnValue(true)
      mockAttemptRequestLimitRecovery.mockResolvedValue({ success: true, messageId: 'apology', isStaticFallback: false })
      breakOff('\n')
      const result = await runPrimaryStream(makeBaseOpts() as any)
      expect(result.earlyReturn?.messageId).toBe('apology')
    })

    it('records a refusal of native tools, and does not write a second reply after the first', async () => {
      mockIsToolUnsupportedError.mockReturnValue(true)
      breakOff('The lamp gutters, and')
      const opts = makeBaseOpts({ resolvedToolMode: 'native' })
      await expect(runPrimaryStream(opts as any)).rejects.toThrow('output token limit')
      expect(mockRecordNativeToolRefusal).toHaveBeenCalledTimes(1)
      expect(opts.preservePartialOnError).toHaveBeenCalledTimes(1)
    })
  })

  describe('runPrimaryStream — generic error', () => {
    it('preserves + re-throws for non-tool-unsupported, non-recoverable errors', async () => {
      nextStreamMessageScripts = [[{ content: 'mid-' }]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('network-down')]

      const opts = makeBaseOpts()
      await expect(runPrimaryStream(opts as any)).rejects.toThrow('network-down')
      expect(opts.preservePartialOnError).toHaveBeenCalledTimes(1)
      expect(opts.streaming.fullResponse).toBe('mid-')
    })

    it('ends quietly as a stop when the operator stopped the failover walk', async () => {
      nextStreamMessageScripts = [[]]
      nextStreamMessageBehaviours = ['throw']
      nextStreamMessageErrors = [new Error('429 Too Many Requests')]
      mockAttemptHardErrorFailover.mockImplementationOnce(async () => {
        mockTurnStopped = true
        return {
          recovered: false,
          attempts: [{ profileName: 'Primary' }, { profileName: 'Understudy' }],
          tierPickWasOffered: false,
          stopped: true,
        }
      })

      const opts = makeBaseOpts()
      await expect(runPrimaryStream(opts as any)).resolves.toEqual({})
      expect(opts.preservePartialOnError).not.toHaveBeenCalled()
    })
  })
})
