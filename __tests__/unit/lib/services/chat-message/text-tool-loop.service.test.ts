import { describe, it, expect, jest, beforeEach } from '@jest/globals'

type ChunkLike = {
  content?: string
  done?: boolean
  usage?: unknown
  cacheUsage?: unknown
  rawResponse?: unknown
  thoughtSignature?: string
}

const mockProcessToolCalls = jest.fn<
  (calls: unknown, ctx: unknown, controller: { enqueue: (c: unknown) => void }, encoder: unknown, statusCtx: unknown) => Promise<unknown>
>()

let nextStreamMessageBehaviour: 'happy' | 'throw' = 'happy'
let nextStreamMessageChunks: ChunkLike[] = []
// Optional FIFO queue: when set, each streamMessage call pops the next chunk
// array instead of reusing `nextStreamMessageChunks`. Once empty, falls back to
// `nextStreamMessageChunks` so the same setup works for single- and multi-pass
// tests.
let streamMessageChunkQueue: ChunkLike[][] | null = null
let nextStreamMessageThrowAfter: number | null = null
const streamMessageCalls: Array<Record<string, unknown>> = []

async function* mockStreamMessageImpl(opts: Record<string, unknown>): AsyncGenerator<ChunkLike> {
  streamMessageCalls.push(opts)
  if (nextStreamMessageBehaviour === 'throw' && nextStreamMessageThrowAfter === 0) {
    throw new Error('stream-broke-before-any-chunk')
  }
  const chunks = streamMessageChunkQueue && streamMessageChunkQueue.length > 0
    ? streamMessageChunkQueue.shift()!
    : nextStreamMessageChunks
  let i = 0
  for (const chunk of chunks) {
    yield chunk
    i += 1
    if (nextStreamMessageBehaviour === 'throw' && nextStreamMessageThrowAfter === i) {
      throw new Error('stream-broke-mid-continuation')
    }
  }
}

const mockSafeEnqueue = jest.fn((controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => {
  controller.enqueue(chunk)
  return true
})
const mockEncodeContentChunk = jest.fn((_encoder: TextEncoder, text: string) => ({ contentChunk: text }))
const mockEncodeStatusEvent = jest.fn((_encoder: TextEncoder, payload: unknown) => ({ status: payload }))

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

jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  processToolCalls: (...args: Parameters<typeof mockProcessToolCalls>) => mockProcessToolCalls(...args),
  detectToolCallsInResponse: () => [],
}))
// The active provider's text-markup hooks; none unless a test sets them.
let mockTextToolHooks: Record<string, unknown> | null = null
jest.mock('@/lib/plugins/provider-registry', () => ({
  getProvider: () => (mockTextToolHooks ? { text: { tools: mockTextToolHooks } } : null),
}))
jest.mock('@/lib/services/dangerous-content/understudy', () => ({
  resolveUncensoredTextUnderstudy: async () => ({
    profile: { id: 'p-uncensored', name: 'Frank Desk', provider: 'OPENAI_COMPATIBLE', modelName: 'frank', parameters: {} },
    apiKey: 'k2',
  }),
}))
jest.mock('@/lib/services/dangerous-content/current-state', () => ({
  readCurrentConciergeState: async () => 'moderated',
  readCurrentConciergeOnDuty: async () => true,
}))
jest.mock('@/lib/services/dangerous-content/refusal-ledger', () => ({
  recordModerationRefusal: async () => ({ count: 1, switched: false }),
}))

const {
  runTextToolPass,
} = require('@/lib/services/chat-message/text-tool-loop.service') as typeof import('@/lib/services/chat-message/text-tool-loop.service')
const {
  unfinishedTextBlockCalls,
} = require('@/lib/services/chat-message/requested-tool-calls') as typeof import('@/lib/services/chat-message/requested-tool-calls')
const simpleJson = require('@/lib/tools/simple-json-parser') as typeof import('@/lib/tools/simple-json-parser')
const textBlock = require('@/lib/tools/legacy/text-block-parser') as typeof import('@/lib/tools/legacy/text-block-parser')

function makeStreaming(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    fullResponse: 'plain narration <tool_use>foo</tool_use>',
    // A generic server: it may leave the finish reason out, as these replies do.
    effectiveProfile: { provider: 'OPENAI_COMPATIBLE', modelName: 'local', baseUrl: null } as any,
    effectiveApiKey: 'k',
    usage: null,
    cacheUsage: null,
    attachmentResults: null,
    rawResponse: null,
    thoughtSignature: 'sig-1',
    hasStartedStreaming: true,
    ...overrides,
  } as any
}

function makeStrategy(overrides: Partial<{
  name: 'provider-text-markers' | 'text-block' | 'simple-json'
  hasMarkers: (r: string) => boolean
  parse: (r: string) => Array<{ name: string; arguments: Record<string, unknown> }>
  strip: (r: string) => string
  formatToolResult: (toolName: string, content: string) => string
  stopSequences?: string[]
}> = {}) {
  return {
    name: 'provider-text-markers' as const,
    // Realistic marker detection: only the initial response carries the
    // `<tool_use>` pattern. Continuations like `continuation-response` don't,
    // so the loop naturally terminates after one iteration unless a test
    // overrides this.
    hasMarkers: jest.fn((r: string) => /<tool_use>/.test(r)),
    parse: jest.fn((_r: string) => [{ name: 'doc_open_file', arguments: { path: 'a.md' } }]),
    strip: jest.fn((r: string) => r.replace(/<tool_use>[\s\S]*?<\/tool_use>/g, '').trim()),
    formatToolResult: jest.fn(
      (toolName: string, content: string) => `[Tool Result: ${toolName}]\n${content}`,
    ),
    ...overrides,
  }
}

function makeBaseOpts(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    chatId: 'chat-1',
    userId: 'user-1',
    character: { id: 'char-1', name: 'Alice' },
    preGeneratedAssistantMessageId: 'pre-msg-1',
    strategy: makeStrategy(),
    formattedMessages: [{ role: 'user', content: 'Hi' }] as any,
    modelParams: { temperature: 0.7 },
    continuationTools: [{ name: 'image' }],
    continuationUseNativeWebSearch: true,
    toolContext: {} as any,
    streaming: makeStreaming(),
    toolMessages: [] as any[],
    generatedImagePaths: [] as any[],
    controller: { enqueue: jest.fn() } as any,
    encoder: new TextEncoder(),
    preservePartialOnError: jest.fn(async (_error: unknown, _brokenFrom?: number) => undefined),
    ...overrides,
  }
}

describe('text-tool-loop.service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    streamMessageCalls.length = 0
    nextStreamMessageBehaviour = 'happy'
    nextStreamMessageThrowAfter = null
    streamMessageChunkQueue = null
    nextStreamMessageChunks = [
      { content: 'continuation-' },
      { content: 'response' },
      { done: true, usage: { promptTokens: 5 }, cacheUsage: { cacheReadInputTokens: 1 }, rawResponse: { id: 'r1' }, thoughtSignature: 'sig-2' },
    ]
    mockProcessToolCalls.mockImplementation(async (_calls, _ctx, controller: { enqueue: (c: unknown) => void }, _encoder, _statusCtx) => {
      controller.enqueue({ toolsDetected: 1 })
      return {
        toolMessages: [{ toolName: 'doc_open_file', content: 'opened a.md', callId: undefined }],
        generatedImagePaths: [{ filePath: '/tmp/x.png', toolName: 'image' }],
      }
    })
  })

  it('no-ops when fullResponse is empty', async () => {
    const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse: '' }) })
    await runTextToolPass(opts as any)
    expect(opts.strategy.hasMarkers).not.toHaveBeenCalled()
    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(streamMessageCalls).toHaveLength(0)
  })

  it('no-ops when strategy.hasMarkers returns false', async () => {
    const strategy = makeStrategy({ hasMarkers: jest.fn(() => false) })
    const opts = makeBaseOpts({ strategy })
    await runTextToolPass(opts as any)
    expect(strategy.hasMarkers).toHaveBeenCalledTimes(1)
    expect(strategy.parse).not.toHaveBeenCalled()
    expect(mockProcessToolCalls).not.toHaveBeenCalled()
  })

  it('no-ops when strategy.parse returns an empty array even though hasMarkers is true', async () => {
    const strategy = makeStrategy({ parse: jest.fn(() => []) })
    const opts = makeBaseOpts({ strategy })
    await runTextToolPass(opts as any)
    expect(strategy.parse).toHaveBeenCalledTimes(1)
    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(streamMessageCalls).toHaveLength(0)
  })

  it('runs the happy path: tool execution, conversation rebuild, continuation, streaming-state updates', async () => {
    const opts = makeBaseOpts()
    const initialFull = opts.streaming.fullResponse

    await runTextToolPass(opts as any)

    expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]).toMatchObject({ toolName: 'doc_open_file' })
    expect(opts.generatedImagePaths).toHaveLength(1)

    // strip is called once per raw response at assembly time: initial + 1 continuation.
    expect((opts.strategy.strip as jest.Mock).mock.calls).toHaveLength(2)
    expect((opts.strategy.strip as jest.Mock).mock.calls[0][0]).toBe(initialFull)

    // streamMessage was invoked with the rebuilt continuation slate.
    expect(streamMessageCalls).toHaveLength(1)
    const sent = streamMessageCalls[0]!
    const messages = sent.messages as Array<{ role: string; content: string }>
    expect(messages[0]).toEqual({ role: 'user', content: 'Hi' })
    // Un-stripped assistant turn is included so the model can see its own
    // tool_call paired with the result that follows.
    expect(messages[1].role).toBe('assistant')
    expect(messages[1].content).toBe(initialFull)
    // One synthetic user message per tool result.
    expect(messages[2]).toMatchObject({ role: 'user' })
    expect(messages[2].content).toContain('[Tool Result: doc_open_file]')
    expect(messages[2].content).toContain('opened a.md')

    expect(sent.tools).toEqual([{ name: 'image' }])
    expect(sent.useNativeWebSearch).toBe(true)
    expect(sent.userId).toBe('user-1')
    expect(sent.messageId).toBe('pre-msg-1')

    // Streaming state was updated from the continuation's done chunk.
    expect(opts.streaming.usage).toEqual({ promptTokens: 5 })
    expect(opts.streaming.cacheUsage).toEqual({ cacheReadInputTokens: 1 })
    expect(opts.streaming.rawResponse).toEqual({ id: 'r1' })
    expect(opts.streaming.thoughtSignature).toBe('sig-2')

    // fullResponse: each rawResponse stripped, then joined with a blank line.
    expect(opts.streaming.fullResponse).toBe('plain narration\n\ncontinuation-response')

    expect(opts.preservePartialOnError).not.toHaveBeenCalled()
  })

  it('drops continuation entries that strip to empty when assembling the final response', async () => {
    nextStreamMessageChunks = [
      { done: true, usage: null, cacheUsage: null, rawResponse: null },
    ]
    const opts = makeBaseOpts()
    await runTextToolPass(opts as any)
    // Continuation was empty → only the initial stripped chunk survives, no
    // dangling separator.
    expect(opts.streaming.fullResponse).toBe('plain narration')
  })

  it('on continuation error: rewrites fullResponse, calls preservePartialOnError, and re-throws', async () => {
    nextStreamMessageBehaviour = 'throw'
    nextStreamMessageThrowAfter = 1 // throw after first chunk lands
    const opts = makeBaseOpts()

    await expect(runTextToolPass(opts as any)).rejects.toThrow('stream-broke-mid-continuation')

    expect(opts.preservePartialOnError).toHaveBeenCalledTimes(1)
    // The combined-and-stripped response carries the partial continuation
    // that streamed before the error.
    expect(opts.streaming.fullResponse).toBe('plain narration\n\ncontinuation-')
    expect((opts.strategy.strip as jest.Mock).mock.calls.length).toBeGreaterThanOrEqual(2)
  })

  it('text-block strategy: continuation tools/useNativeWebSearch can be suppressed, strip-on-completion still runs', async () => {
    const stripSpy = jest.fn((r: string) => r.replace(/\[\[TOOL\]\][\s\S]*?\[\[\/TOOL\]\]/g, '').trim())
    const opts = makeBaseOpts({
      streaming: makeStreaming({ fullResponse: 'foo [[TOOL]]x[[/TOOL]] bar' }),
      strategy: {
        name: 'text-block',
        hasMarkers: jest.fn((r: string) => /\[\[TOOL\]\]/.test(r)),
        parse: jest.fn(() => [{ name: 'image', arguments: {} }]),
        strip: stripSpy,
        formatToolResult: (toolName: string, content: string) => `[Tool Result: ${toolName}]\n${content}`,
      },
      continuationTools: [],
      continuationUseNativeWebSearch: false,
    })

    await runTextToolPass(opts as any)

    const sent = streamMessageCalls[0]!
    expect(sent.tools).toEqual([])
    expect(sent.useNativeWebSearch).toBe(false)

    // strip called once per raw response at final assembly (initial + 1 continuation).
    expect(stripSpy).toHaveBeenCalledTimes(2)
    expect(opts.streaming.fullResponse).toBe('foo  bar\n\ncontinuation-response')
  })

  describe('multi-iteration looping', () => {
    it('iterates while continuations keep emitting markers, accumulating tool messages', async () => {
      // Initial response has markers; first two continuations also carry
      // markers; the third is plain prose, ending the loop.
      streamMessageChunkQueue = [
        [{ content: 'still <tool_use>2</tool_use>' }, { done: true, usage: null, rawResponse: { id: 'r1' } }],
        [{ content: 'more <tool_use>3</tool_use>' }, { done: true, usage: null, rawResponse: { id: 'r2' } }],
        [{ content: 'final answer' }, { done: true, usage: null, rawResponse: { id: 'r3' } }],
      ]

      // Each parse returns a DIFFERENT args object so dedupe never trips.
      let parseIdx = 0
      const opts = makeBaseOpts({
        strategy: makeStrategy({
          parse: jest.fn(() => {
            parseIdx += 1
            return [{ name: 'doc_open_file', arguments: { iter: parseIdx } }]
          }),
        }),
      })

      await runTextToolPass(opts as any)

      // Three batches executed (initial + 2 marker-bearing continuations).
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(3)
      expect(opts.toolMessages).toHaveLength(3)
      // Three streamMessage calls (one per continuation).
      expect(streamMessageCalls).toHaveLength(3)
      // Final assembled response: each raw response stripped, joined with "\n\n".
      expect(opts.streaming.fullResponse).toBe('plain narration\n\nstill\n\nmore\n\nfinal answer')

      // Each iteration's continuation slate grows: the un-stripped assistant
      // turns from prior iterations stay attached so the model sees the chain.
      const finalCallMessages = streamMessageCalls[2]!.messages as Array<{ role: string; content: string }>
      const roles = finalCallMessages.map(m => m.role)
      // user (original) + assistant1 + tool_result1 + assistant2 + tool_result2 + assistant3 + tool_result3.
      expect(roles).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user'])
      // The first assistant turn carries the un-stripped initial response.
      expect(finalCallMessages[1].content).toBe('plain narration <tool_use>foo</tool_use>')
    })

    it('nudges and stops when the same call signature appears 3 times', async () => {
      // Every continuation re-emits markers; final stream after dedupe trip
      // returns the answer prose.
      streamMessageChunkQueue = [
        [{ content: 'again <tool_use>same</tool_use>' }, { done: true, usage: null, rawResponse: { id: 'a' } }],
        [{ content: 'again <tool_use>same</tool_use>' }, { done: true, usage: null, rawResponse: { id: 'b' } }],
        [{ content: 'okay, here is the answer based on what I have' }, { done: true, usage: null, rawResponse: { id: 'nudge' } }],
      ]

      const opts = makeBaseOpts({
        strategy: makeStrategy({
          // Always claim markers so we keep re-entering.
          hasMarkers: jest.fn(() => true),
          parse: jest.fn(() => [{ name: 'search', arguments: { q: 'x' } }]),
        }),
      })

      await runTextToolPass(opts as any)

      // Two actual tool executions; the 3rd identical call is refused.
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(2)
      // Three streamMessage calls: 2 normal continuations + the nudge stream.
      expect(streamMessageCalls).toHaveLength(3)

      // Nudge stream's last user message contains the dedupe phrasing.
      const lastSent = streamMessageCalls[streamMessageCalls.length - 1]!
      const messages = lastSent.messages as Array<{ role: string; content: string }>
      const lastUser = messages[messages.length - 1]!
      expect(lastUser.role).toBe('user')
      expect(lastUser.content).toContain('already called the same tool with the same arguments')
      expect(lastUser.content).toContain('do NOT call any more tools')

      // The nudge response landed in the final body.
      expect(opts.streaming.fullResponse).toContain('okay, here is the answer based on what I have')
    })

    it('stops at the iteration cap when dedupe never trips', async () => {
      // Marker-bearing chunks for every continuation; unique args so dedupe
      // doesn't kick in.
      const marker: ChunkLike[] = [
        { content: 'and <tool_use>more</tool_use>' },
        { done: true, usage: null, rawResponse: { id: 'r' } },
      ]
      streamMessageChunkQueue = [marker, marker, marker, marker, marker, marker]

      let argsCounter = 0
      const opts = makeBaseOpts({
        strategy: makeStrategy({
          parse: jest.fn(() => {
            argsCounter += 1
            return [{ name: 'search', arguments: { unique: argsCounter } }]
          }),
        }),
      })

      await runTextToolPass(opts as any)

      // Cap is 5 → exactly five tool batches executed.
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(5)
      expect(streamMessageCalls).toHaveLength(5)
    })
  })

  describe('formatToolResult + stopSequences (simple-json strategy)', () => {
    it('calls strategy.formatToolResult for each tool result in the continuation slate', async () => {
      const formatSpy = jest.fn(
        (toolName: string, content: string) =>
          `<tool_result name="${toolName}">\n${content}\n</tool_result>`,
      )
      const strategy = makeStrategy({ name: 'simple-json', formatToolResult: formatSpy })
      const opts = makeBaseOpts({ strategy })

      await runTextToolPass(opts as any)

      expect(formatSpy).toHaveBeenCalledTimes(1)
      expect(formatSpy).toHaveBeenCalledWith('doc_open_file', 'opened a.md')

      const sent = streamMessageCalls[0]!
      const messages = sent.messages as Array<{ role: string; content: string }>
      // The synthetic user-role result message uses the strategy's framing,
      // not the legacy `[Tool Result: ...]` template.
      expect(messages[2].role).toBe('user')
      expect(messages[2].content).toBe('<tool_result name="doc_open_file">\nopened a.md\n</tool_result>')
      expect(messages[2].content).not.toContain('[Tool Result:')
    })

    it('passes strategy.stopSequences into the continuation streamMessage call', async () => {
      const strategy = makeStrategy({
        name: 'simple-json',
        stopSequences: ['</tool_call>'],
      })
      const opts = makeBaseOpts({ strategy })

      await runTextToolPass(opts as any)

      const sent = streamMessageCalls[0]!
      expect(sent.stop).toEqual(['</tool_call>'])
    })

    it('passes undefined stop when the strategy does not declare stopSequences', async () => {
      const strategy = makeStrategy() // legacy text-block / provider-text-markers
      const opts = makeBaseOpts({ strategy })

      await runTextToolPass(opts as any)

      const sent = streamMessageCalls[0]!
      expect(sent.stop).toBeUndefined()
    })
  })

  // A reply cut off partway through a call: the parser repairs half a Simple
  // JSON call into a whole one, so only the reply's ending tells (L223).
  describe('a reply that was cut off', () => {
    const ended = (finish_reason: string | null) => ({ choices: [{ finish_reason }] })
    const ANSWER: ChunkLike[] = [{ content: 'She waits.' }, { done: true, rawResponse: ended('stop') }]

    const simpleJsonStrategy = () => ({
      name: 'simple-json' as const,
      hasMarkers: simpleJson.hasSimpleJsonMarkers,
      parse: (r: string) => simpleJson.parseSimpleJsonCalls(r).map(simpleJson.convertSimpleJsonToToolCallRequest),
      strip: simpleJson.stripSimpleJsonMarkers,
      formatToolResult: (name: string, content: string) => `<tool_result name="${name}">\n${content}\n</tool_result>`,
      stopSequences: ['</tool_call>'],
    })
    const textBlockStrategy = () => ({
      name: 'text-block' as const,
      hasMarkers: textBlock.hasTextBlockMarkers,
      parse: (r: string) => textBlock.parseTextBlockCalls(r).map(textBlock.convertTextBlockToToolCallRequest),
      strip: textBlock.stripTextBlockMarkers,
      parseUnfinished: unfinishedTextBlockCalls,
      stripUnfinished: textBlock.stripUnfinishedTextBlock,
      formatToolResult: (name: string, content: string) => `[Tool Result: ${name}]\n${content}`,
    })
    /** One pass over `text`, which ended as `raw` says. */
    async function run(strategy: unknown, text: string, raw: unknown, provider = 'OPENAI_COMPATIBLE') {
      const opts = makeBaseOpts({
        strategy,
        streaming: makeStreaming({
          fullResponse: text,
          rawResponse: raw,
          effectiveProfile: { provider, modelName: 'm', baseUrl: null },
        }),
      })
      await runTextToolPass(opts as any)
      return opts
    }
    const sentMessages = (call: number) => streamMessageCalls[call]!.messages as Array<{ role: string; content: string }>

    const HALF_WHISPER = 'She leans in. <tool_call>{"name":"whisper","arguments":{"target":"Ada","message":"Meet me at the dock at nin'
    const WHOLE_WHISPER = 'She leans in. <tool_call>{"name":"whisper","arguments":{"target":"Ada","message":"Meet me at nine."}}'

    it('does not run a Simple JSON whisper cut off at the output limit, and tells the model', async () => {
      nextStreamMessageChunks = ANSWER
      const opts = await run(simpleJsonStrategy(), HALF_WHISPER, ended('length'))

      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(streamMessageCalls).toHaveLength(1)
      const messages = sentMessages(0)
      expect(messages[1]).toMatchObject({ role: 'assistant', content: HALF_WHISPER })
      expect(messages[2].role).toBe('user')
      expect(messages[2].content).toContain('<tool_result name="whisper">')
      expect(messages[2].content).toContain('NOT executed')
      expect(messages[2].content).toContain('output token limit')
      expect(opts.toolMessages).toEqual([expect.objectContaining({ toolName: 'whisper', success: false })])
      expect(opts.streaming.fullResponse).toBe('She leans in.\n\nShe waits.')
    })

    it.each([
      ['a context window that ran out (Anthropic)', 'ANTHROPIC', { type: 'message', stop_reason: 'model_context_window_exceeded', content: [] }],
      ['an Anthropic message with no stop reason', 'ANTHROPIC', { type: 'message', stop_reason: null, content: [] }],
      ['no reason from OpenRouter', 'OPENROUTER', ended(null)],
      ['the OpenAI placeholder ending, which has no raw response', 'OPENAI', undefined],
      ['an Ollama stream with no closing chunk', 'OLLAMA', null],
    ])('does not run a Simple JSON call after %s', async (_label, provider, raw) => {
      nextStreamMessageChunks = [{ content: 'She waits.' }, { done: true, rawResponse: { type: 'message', stop_reason: 'end_turn', choices: [{ finish_reason: 'stop' }] } }]
      await run(simpleJsonStrategy(), HALF_WHISPER, raw, provider)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(sentMessages(0)[2].content).toContain('NOT executed')
    })

    it('runs a whole Simple JSON call, also from a server that never states a reason', async () => {
      nextStreamMessageChunks = ANSWER
      await run(simpleJsonStrategy(), WHOLE_WHISPER, ended('stop'), 'OPENROUTER')
      await run(simpleJsonStrategy(), WHOLE_WHISPER, ended(null))
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(2)
    })

    it('judges each continuation by its own ending, one with no closing chunk included', async () => {
      streamMessageChunkQueue = [[{ content: HALF_WHISPER }], ANSWER]
      await run(simpleJsonStrategy(), WHOLE_WHISPER, ended('stop'), 'OLLAMA')
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
      expect(streamMessageCalls).toHaveLength(2)
      expect(sentMessages(1)[4].content).toContain('NOT executed')
    })

    it('stops asking at the round limit, and does not take the retries for repeated calls', async () => {
      nextStreamMessageChunks = [{ content: HALF_WHISPER }, { done: true, rawResponse: ended('length') }]
      await run(simpleJsonStrategy(), HALF_WHISPER, ended('length'))
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(streamMessageCalls).toHaveLength(5)
      expect(JSON.stringify(streamMessageCalls)).not.toContain('already called the same tool')
    })

    it('runs none of a cut-off reply\'s text blocks, the closed ones included, and saves no open marker', async () => {
      nextStreamMessageChunks = ANSWER
      const opts = await run(
        textBlockStrategy(),
        'Dice first. [[rng type="d6"/]] [[whisper to="Ada"]]Meet me at the do',
        ended('length'),
      )
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(opts.toolMessages.map((tm: { toolName: string; success: boolean }) => [tm.toolName, tm.success])).toEqual([
        ['rng', false],
        ['whisper', false],
      ])
      expect(opts.streaming.fullResponse).toBe('Dice first.\n\nShe waits.')
    })

    it('tells the model when the opening marker itself was cut off', async () => {
      nextStreamMessageChunks = ANSWER
      const opts = await run(textBlockStrategy(), 'She leans in. [[whisper to="Ad', ended('length'))
      expect(sentMessages(0)[2].content).toContain('[Tool Result: whisper]')
      expect(opts.streaming.fullResponse).toBe('She leans in.\n\nShe waits.')
    })

    it('is wired into the pass a Salon turn runs, in both text formats', async () => {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      nextStreamMessageChunks = ANSWER
      for (const [mode, text] of [['text-block', 'She leans in. [[whisper to="Ad'], ['simple-json', HALF_WHISPER]] as const) {
        const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse: text, rawResponse: ended('length') }) })
        await runTurnTextToolPasses({
          ...opts,
          resolvedToolMode: mode,
          useTextBlockTools: true,
          actualTools: [],
          useNativeWebSearch: false,
        } as any)
        expect(opts.toolMessages).toEqual([expect.objectContaining({ toolName: 'whisper', success: false })])
        expect(opts.streaming.fullResponse).toBe('She leans in.\n\nShe waits.')
      }
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
    })

    // A native turn was taught no text format, so a tool's name in double
    // brackets is a link, and what follows it is prose (L377).
    it.each([
      ['the output limit', 'length'],
      ['a filter', 'content_filter'],
      ['a server that gave no reason', null],
    ])('keeps all the prose of a native reply that holds [[State]], ended by %s, and asks for nothing more', async (_label, reason) => {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      const text = 'She opens the ledger at [[State]] and reads aloud. The harbor dues are three weeks behi'
      const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse: text, rawResponse: ended(reason) }) })
      await runTurnTextToolPasses({
        ...opts, resolvedToolMode: 'native', useTextBlockTools: false, actualTools: [], useNativeWebSearch: false,
      } as any)
      expect(opts.streaming.fullResponse).toBe(text)
      expect(opts.toolMessages).toEqual([])
      expect(streamMessageCalls).toHaveLength(0)
    })

    // With the rejections left in, the turn would close as one whose tools ran:
    // no other provider asked, and nobody told that this one had refused (L325).
    it.each([
      ['only calls the filter ended', [{ rejected: 'refused' }], '', 0],
      ['only calls nobody could read', [{ rejected: 'unreadable' }, { rejected: 'refused' }], '', 0],
      ['a tool that ran too', [{ success: true }, { rejected: 'refused' }], '', 2],
      ['a call cut off at the output limit, whose row says what to change', [{ rejected: 'output-limit' }], '', 1],
      ['prose', [{ rejected: 'refused' }], 'She nods.', 1],
    ])('after the passes, a silent turn drops its rejections and a turn with something to keep does not: %s', async (_label, rows, fullResponse, left) => {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      const toolMessages = rows.map((row) => ({ toolName: 'whisper', success: false, content: '', ...row }))
      await runTurnTextToolPasses({
        ...makeBaseOpts({ streaming: makeStreaming({ fullResponse, rawResponse: ended('content_filter') }), toolMessages }),
        resolvedToolMode: 'native',
        useTextBlockTools: false,
        actualTools: [],
        useNativeWebSearch: false,
      } as any)
      expect(toolMessages).toHaveLength(left)
    })

    // The dropped rows are only half of it: the retry is filtered too, and must
    // not pass for an answer, or the profiles after it are never asked (L325).
    it.each([
      ['simple-json', HALF_WHISPER.slice(HALF_WHISPER.indexOf('<'))],
      ['text-block', '[[whisper to="Ada"]]Meet me at the do'],
    ] as const)('a silent turn filtered at every try goes on to the uncensored profile, in %s', async (mode, half) => {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      const { attemptEmptyResponseRecovery } = require('@/lib/services/chat-message/provider-failover.service') as typeof import('@/lib/services/chat-message/provider-failover.service')
      const profile = { id: 'p-primary', name: 'Primary', provider: 'OPENAI_COMPATIBLE', modelName: 'local', parameters: {} }
      const streaming = makeStreaming({ fullResponse: half, rawResponse: ended('content_filter'), effectiveProfile: profile, routeFailures: [], routeVia: 'primary' })
      const turn = {
        ...makeBaseOpts({ streaming }),
        resolvedToolMode: mode, useTextBlockTools: true, actualTools: [], useNativeWebSearch: false,
      }
      nextStreamMessageChunks = [{ content: half }, { done: true, rawResponse: ended('content_filter') }]
      await runTurnTextToolPasses(turn as any)
      expect(turn.toolMessages).toEqual([])
      expect(streaming.fullResponse).toBe('')

      const roundsOfTheLoop = streamMessageCalls.length
      streamMessageChunkQueue = [nextStreamMessageChunks, ANSWER]
      const recovery = await attemptEmptyResponseRecovery({
        ...turn,
        state: streaming,
        toolMessagesLength: turn.toolMessages.length,
        contentWasFlaggedDangerous: false,
        conciergePolicy: { failoverAllowed: true, onDuty: true },
        formatToolsFor: async () => ({ actualTools: [], resolvedToolMode: mode, useTextBlockTools: true, useNativeWebSearch: false }),
      } as any)

      expect(streamMessageCalls.slice(roundsOfTheLoop).map((c) => (c.connectionProfile as { id: string }).id)).toEqual(['p-primary', 'p-uncensored'])
      expect(recovery).toMatchObject({ recovered: true, uncensoredRetryAttempted: true })
      expect(streaming.fullResponse).toBe('She waits.')
    })

    it('answers a finished Simple JSON call that names no tool, and does not run it (L409)', async () => {
      nextStreamMessageChunks = ANSWER
      mockProcessToolCalls.mockResolvedValue({
        toolMessages: [{ toolName: 'unreadable_call', success: false, content: 'it was NOT executed', rejected: 'unreadable' }],
        generatedImagePaths: [],
      })
      const opts = await run(simpleJsonStrategy(), 'She looks. <tool_call>{"arguments":{"query":"x"}}</tool_call>', ended('stop'))
      expect(mockProcessToolCalls.mock.calls[0][0]).toEqual([expect.objectContaining({ argumentsUnreadable: true })])
      expect(sentMessages(0)[2].content).toContain('it was NOT executed')
      expect(opts.streaming.fullResponse).toBe('She looks.\n\nShe waits.')
    })

    it('answers a finished Simple JSON call that no parser can read, and does not run it (L327)', async () => {
      nextStreamMessageChunks = ANSWER
      mockProcessToolCalls.mockResolvedValue({
        toolMessages: [{ toolName: 'doc_write_file', success: false, content: 'not valid JSON', rejected: 'unreadable' }],
        generatedImagePaths: [],
      })
      const opts = await run(simpleJsonStrategy(), 'She writes. <tool_call>{"name":"doc_write_file","arguments":{"x":"she said "hi" {ok"}}</tool_call>', ended('stop'))
      expect(mockProcessToolCalls.mock.calls[0][0]).toEqual([{ name: 'doc_write_file', arguments: {}, argumentsUnreadable: true }])
      expect(sentMessages(0)[2].content).toContain('not valid JSON')
      expect(opts.streaming.fullResponse).toBe('She writes.\n\nShe waits.')
    })

    const HALF_WRITE = '<tool_call>{"name":"doc_write_file","arguments":{"path":"a.md","content":"Half a sen'

    it('does not run half a Simple JSON call from a server that gave no reason, and tells the model (L324)', async () => {
      nextStreamMessageChunks = ANSWER
      const opts = await run(simpleJsonStrategy(), `She writes. ${HALF_WRITE}`, ended(null))
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(sentMessages(0)[2].content).toContain('<tool_result name="doc_write_file">')
      expect(sentMessages(0)[2].content).toContain('NOT executed')
      expect(opts.streaming.fullResponse).toBe('She writes.\n\nShe waits.')
    })

    it.each([
      ['loose syntax that closes', "<tool_call>{name: 'rng', arguments: {type: 'd6',}}"],
      ['an apostrophe between curly quotes', '<tool_call>{“name”: “rng”, “arguments”: {“note”: “it\'s late”}}'],
      ['a missing brace before the closing tag', '<tool_call>{"name":"rng","arguments":{"type":"d6"}</tool_call>'],
    ])('still runs a call with %s when no reason was given', async (_label, text) => {
      nextStreamMessageChunks = ANSWER
      await run(simpleJsonStrategy(), text, ended(null))
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
    })

    it('still mends a call that never closed in a reply with a stated normal ending', async () => {
      nextStreamMessageChunks = ANSWER
      await run(simpleJsonStrategy(), '<tool_call>{"name":"rng","arguments":{"type":"d6"}', ended('stop'))
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['content_filter', 'OPENAI_COMPATIBLE', { choices: [{ finish_reason: 'content_filter' }] }],
      ['SAFETY', 'GOOGLE', { candidates: [{ finishReason: 'SAFETY' }] }],
    ])('does not run a Simple JSON call that a filter ended with %s, and says so (L325)', async (_reason, provider, raw) => {
      nextStreamMessageChunks = ANSWER
      const opts = await run(simpleJsonStrategy(), `She writes. ${HALF_WRITE}`, raw, provider)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(sentMessages(0)[2].content).toContain('NOT executed')
      expect(sentMessages(0)[2].content).toContain('filter')
      expect(opts.toolMessages).toEqual([expect.objectContaining({ toolName: 'doc_write_file', success: false })])
    })

    it('reports a half-written text block in a filtered reply, and leaves a filtered reply with no call alone', async () => {
      nextStreamMessageChunks = ANSWER
      const opts = await run(textBlockStrategy(), 'She leans in. [[whisper to="Ada"]]Meet me at the do', ended('content_filter'))
      expect(opts.toolMessages).toEqual([expect.objectContaining({ toolName: 'whisper', success: false })])
      expect(opts.streaming.fullResponse).toBe('She leans in.\n\nShe waits.')

      streamMessageCalls.length = 0
      const prose = await run(textBlockStrategy(), 'She leans in.', ended('content_filter'))
      expect(streamMessageCalls).toHaveLength(0)
      expect(prose.streaming.fullResponse).toBe('She leans in.')
    })

    it('says where the response that broke off begins, so that a finished one is not cut again (L326)', async () => {
      nextStreamMessageBehaviour = 'throw'
      nextStreamMessageThrowAfter = 1
      nextStreamMessageChunks = [{ content: 'Then [[whisper to="Ada"]]Meet me at' }]
      const first = 'Write [[whisper to="Ada"]] to whisper. [[rng type="d6" /]]'
      const opts = makeBaseOpts({ strategy: textBlockStrategy(), streaming: makeStreaming({ fullResponse: first, rawResponse: ended('stop') }) })
      await expect(runTextToolPass(opts as any)).rejects.toThrow('stream-broke-mid-continuation')
      const kept = 'Write [[whisper to="Ada"]] to whisper.'
      expect(opts.streaming.fullResponse).toBe(`${kept}\n\nThen`)
      expect(opts.preservePartialOnError).toHaveBeenCalledWith(expect.any(Error), kept.length)
    })

    it('leaves a finished reply with an unclosed marker as it was written', async () => {
      const text = 'See [[Harbor]] for the map, and [[whisper to="Ada"]] too.'
      const opts = await run(textBlockStrategy(), text, ended('stop'))
      expect(streamMessageCalls).toHaveLength(0)
      expect(opts.streaming.fullResponse).toBe(text)
    })

    it('runs a text block whose parameter holds a comma, and takes its marker out (L328)', async () => {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      nextStreamMessageChunks = ANSWER
      const opts = makeBaseOpts({
        streaming: makeStreaming({ fullResponse: 'She looks it up. [[search query="storms, 1968" /]]', rawResponse: ended('stop') }),
      })
      await runTurnTextToolPasses({
        ...opts, resolvedToolMode: 'text-block', useTextBlockTools: true, actualTools: [], useNativeWebSearch: false,
      } as any)
      expect(mockProcessToolCalls.mock.calls.map(([calls]) => calls)).toEqual([[{ name: 'search', arguments: { query: 'storms, 1968' } }]])
      expect(opts.streaming.fullResponse).toBe('She looks it up.\n\nShe waits.')
    })
  })

  // With the markup hooks a bundled provider really has.
  describe('a call a provider\'s own markup reader takes for its own, or cannot read (L410)', () => {
    const ended = (finish_reason: string | null) => ({ choices: [{ finish_reason }] })
    const FINISHED: ChunkLike[] = [{ content: 'She waits.' }, { done: true, rawResponse: ended('stop') }]
    const WRITE = '{"name":"doc_write_file","arguments":{"path":"a.py","content":"def f():\\n    if x:\\n        return  1\\n\\n\\n\\nf()"}}'
    const WRITTEN = { name: 'doc_write_file', arguments: { path: 'a.py', content: 'def f():\n    if x:\n        return  1\n\n\n\nf()' } }

    beforeEach(() => {
      const sdk = jest.requireActual('@quilltap/plugin-sdk/runtime') as typeof import('@quilltap/plugin-sdk/runtime')
      mockTextToolHooks = {
        hasTextToolMarkers: sdk.hasAnyXMLToolMarkers,
        parseTextToolCalls: sdk.parseAllXMLAsToolCalls,
        stripTextToolMarkers: sdk.stripAllXMLToolMarkers,
      }
      nextStreamMessageChunks = FINISHED
    })
    afterEach(() => { mockTextToolHooks = null })

    async function turn(mode: 'native' | 'simple-json', fullResponse: string, finishReason: string | null = 'stop') {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse, rawResponse: ended(finishReason) }) })
      await runTurnTextToolPasses({
        ...opts, resolvedToolMode: mode, useTextBlockTools: mode !== 'native', actualTools: [], useNativeWebSearch: false,
      } as any)
      return opts
    }
    const handedOver = () => mockProcessToolCalls.mock.calls.map(([calls]) => calls)
    const UNREADABLE = { name: 'unreadable_call', arguments: {}, argumentsUnreadable: true, unreadableForm: 'markup' }

    it('answers a closed block that cannot be read, and takes it out of the reply', async () => {
      const opts = await turn('native', 'She looks. <tool_use>{"name":"search","input":{"query":"a "b" c"}}</tool_use>')
      expect(handedOver()).toEqual([[UNREADABLE]])
      expect(streamMessageCalls).toHaveLength(1)
      expect(opts.streaming.fullResponse).toBe('She looks.\n\nShe waits.')
    })

    it('answers it also beside one that can be read, which runs', async () => {
      await turn('native', '<tool_use>{"name":"rng","input":{"type":"d6"}}</tool_use> <tool_use>{"name":"search","input":{"q "}}</tool_use>')
      expect(handedOver()).toEqual([[{ name: 'rng', arguments: { type: 'd6' } }, UNREADABLE]])
    })

    it('leaves an opening tag in prose, and every space around it, as written', async () => {
      const text = 'He typed <tool_use>  twice:\n\n\n\n    and waited. '
      const opts = await turn('native', text)
      expect(opts.streaming.fullResponse).toBe(text)
      expect(streamMessageCalls).toHaveLength(0)
    })

    it('leaves the spaces of a continuation that holds no markup as written', async () => {
      nextStreamMessageChunks = [{ content: 'Here:\n    x  = 1' }, { done: true, rawResponse: ended('stop') }]
      const opts = await turn('native', 'She rolls. <tool_use>{"name":"rng","input":{}}</tool_use>')
      expect(opts.streaming.fullResponse).toBe('She rolls.\n\nHere:\n    x  = 1')
    })

    it.each([
      ['with its closing tag', `She writes. <tool_call>${WRITE}</tool_call>`],
      ['stopped before its closing tag', `She writes. <tool_call>${WRITE}`],
    ])('runs a Simple JSON call %s once, with its text as written', async (_label, text) => {
      const opts = await turn('simple-json', text)
      expect(handedOver()).toEqual([[WRITTEN]])
      expect(streamMessageCalls).toHaveLength(1)
      expect(opts.streaming.fullResponse).toBe('She writes.\n\nShe waits.')
    })

    it('answers a Simple JSON call that cannot be read, with its closing tag', async () => {
      await turn('simple-json', '<tool_call>{"arguments":{"query":"a "b" {c"}}</tool_call>')
      expect(handedOver()).toEqual([[{ ...UNREADABLE, unreadableForm: 'simple-json' }]])
    })

    it('says that a filtered Simple JSON call with its closing tag did not run', async () => {
      const opts = await turn('simple-json', `She writes. <tool_call>${WRITE}</tool_call>`, 'content_filter')
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(opts.toolMessages).toEqual([expect.objectContaining({ toolName: 'doc_write_file', rejected: 'refused' })])
    })

    it('still reads XML in a Simple JSON turn, and not the markup inside a call\'s own text', async () => {
      await turn('simple-json', '<tool_call><name>search</name><arguments><query>storms</query></arguments></tool_call>')
      expect(handedOver()).toEqual([[{ name: 'search', arguments: { query: 'storms' } }]])

      mockProcessToolCalls.mockClear()
      const quoted = '<tool_use>{\\"name\\":\\"rng\\"}</tool_use>'
      await turn('simple-json', `<tool_call>{"name":"create_note","arguments":{"content":"${quoted}"}}`)
      expect(handedOver()).toEqual([[{ name: 'create_note', arguments: { content: '<tool_use>{"name":"rng"}</tool_use>' } }]])
    })

    it.each([
      ['bare JSON', '<tool_use>{"name":"create_note","input":{"content":"write <tool_call>{\\"name\\":\\"rng\\"}</tool_call> here"}}</tool_use>', 'write <tool_call>{"name":"rng"}</tool_call> here'],
      ['JSON arguments', '<tool_use><name>create_note</name><arguments>{"content":"write <tool>{x}</tool>  here"}</arguments></tool_use>', 'write <tool>{x}</tool>  here'],
      ['a quoted tag that never closes', '<tool_use>{"name":"create_note","input":{"content":"write <tool_call>{ here"}}</tool_use>', 'write <tool_call>{ here'],
    ])('hands over the arguments of provider markup as written when they quote a Simple JSON call: %s', async (_label, markup, content) => {
      const opts = await turn('simple-json', `She writes. ${markup}`)
      expect(handedOver()).toEqual([[{ name: 'create_note', arguments: { content } }]])
      expect(opts.streaming.fullResponse).toBe('She writes.\n\nShe waits.')
    })

    it('still sets aside a Simple JSON call that follows such markup', async () => {
      const opts = await turn('simple-json', `<tool_use>{"name":"create_note","input":{"content":"write <tool_call>{ here"}}</tool_use> <tool_call>${WRITE}</tool_call>`)
      expect(handedOver()).toEqual([[{ name: 'create_note', arguments: { content: 'write <tool_call>{ here' } }], [WRITTEN]])
      expect(opts.streaming.fullResponse).toBe('She waits.\n\nShe waits.')
    })

    it('does not take a tag in prose and a closing tag quoted in a Simple JSON call for one block', async () => {
      await turn('simple-json', 'He typed <tool_use>. <tool_call>{"name":"create_note","arguments":{"content":"a  b </tool_use>"}}</tool_call>')
      expect(handedOver()).toEqual([[{ name: 'create_note', arguments: { content: 'a  b </tool_use>' } }]])
    })

    it.each([
      ['native', '<tool_use>{"name":"search","input":{"query":"a "b" c"}}</tool_use>'],
      ['simple-json', '<tool_call>{"arguments":{"query":"x"}}</tool_call>'],
    ] as const)('saves once the prose that a model repeats before a call nobody can read (%s)', async (mode, call) => {
      mockProcessToolCalls.mockImplementation(async () => ({
        toolMessages: [{ toolName: 'unreadable_call', success: false, content: 'it was NOT executed', rejected: 'unreadable' }],
        generatedImagePaths: [],
      }))
      nextStreamMessageChunks = [{ content: `She looks. ${call}` }, { done: true, rawResponse: ended('stop') }]
      const opts = await turn(mode, `She looks. ${call}`)
      expect(streamMessageCalls).toHaveLength(5)
      expect(opts.streaming.fullResponse).toBe('She looks.')
    })

    it('counts such a call as an answer from a stand-in', async () => {
      const { attemptEmptyResponseRecovery } = require('@/lib/services/chat-message/provider-failover.service') as typeof import('@/lib/services/chat-message/provider-failover.service')
      const profile = { id: 'p-primary', name: 'Primary', provider: 'OPENAI_COMPATIBLE', modelName: 'local', parameters: {} }
      const streaming = makeStreaming({ fullResponse: '', rawResponse: ended('stop'), effectiveProfile: profile, routeFailures: [], routeVia: 'primary' })
      const reply = `<tool_call>${WRITE}</tool_call>`
      nextStreamMessageChunks = [{ content: reply }, { done: true, rawResponse: ended('stop') }]
      const recovery = await attemptEmptyResponseRecovery({
        ...makeBaseOpts({ streaming }),
        state: streaming, resolvedToolMode: 'simple-json', actualTools: [], useNativeWebSearch: false,
        toolMessagesLength: 0, contentWasFlaggedDangerous: false, conciergePolicy: { failoverAllowed: false },
        formatToolsFor: async () => ({ actualTools: [], resolvedToolMode: 'simple-json', useTextBlockTools: true, useNativeWebSearch: false }),
      } as any)
      expect(recovery.recovered).toBe(true)
      expect(streaming.fullResponse).toBe(reply)
    })
  })

  describe('a provider that filters every reply with a call in it (L411)', () => {
    const ended = (finish_reason: string | null) => ({ choices: [{ finish_reason }] })
    const CALL = '<tool_call>{"name":"whisper","arguments":{"message":"Meet me'

    async function turn(first: string, ...later: Array<[string, string]>) {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      streamMessageChunkQueue = later.map(([content, reason]) => [{ content }, { done: true, rawResponse: ended(reason) }])
      nextStreamMessageChunks = [{ content: later.at(-1)![0] }, { done: true, rawResponse: ended(later.at(-1)![1]) }]
      const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse: first, rawResponse: ended('content_filter') }) })
      await runTurnTextToolPasses({
        ...opts, resolvedToolMode: 'simple-json', useTextBlockTools: true, actualTools: [], useNativeWebSearch: false,
      } as any)
      return opts
    }

    it('is asked twice in all, and the prose both tries began with is saved once', async () => {
      const opts = await turn(`She nods. ${CALL}`, [`She nods. ${CALL}`, 'content_filter'])
      expect(streamMessageCalls).toHaveLength(1)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(opts.streaming.fullResponse).toBe('She nods.')
      expect(opts.toolMessages).toEqual([expect.objectContaining({ rejected: 'refused', anchorOffset: 'She nods.'.length })])
    })

    it('keeps what the second try wrote after the repeated opening', async () => {
      const opts = await turn(`She nods. ${CALL}`, ['She nods. The lamp gutters.', 'stop'])
      expect(opts.streaming.fullResponse).toBe('She nods. The lamp gutters.')
    })

    it('counts filtered replies in a row: a call that ran between them starts the count again', async () => {
      await turn(CALL, ['<tool_call>{"name":"rng","arguments":{}}', 'stop'], [CALL, 'content_filter'], ['She waits.', 'stop'])
      expect(streamMessageCalls).toHaveLength(3)
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
    })

    it('leaves the output limit its own number of rounds', async () => {
      await turn(CALL, [CALL, 'length'])
      expect(streamMessageCalls).toHaveLength(5)
    })
  })

  // Too little of the call is there to be read as one, so nothing is reported;
  // the scrap was saved as the character's last words (L330).
  describe('a reply cut off before the object of a Simple JSON call began', () => {
    const ended = (finish_reason: string | null) => ({ choices: [{ finish_reason }] })

    /** The text passes of a Salon turn over a Simple JSON reply. */
    async function saved(fullResponse: string, finishReason: string | null): Promise<string> {
      const { runTurnTextToolPasses } = require('@/lib/services/chat-message/turn-tools.service') as typeof import('@/lib/services/chat-message/turn-tools.service')
      const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse, rawResponse: ended(finishReason) }) })
      await runTurnTextToolPasses({
        ...opts, resolvedToolMode: 'simple-json', useTextBlockTools: true, actualTools: [], useNativeWebSearch: false,
      } as any)
      return opts.streaming.fullResponse
    }

    it.each(['<tool_ca', '<to', '<function_call', '<TOOL_CALL ', '<tool_call>', '<tool_call>\n'])(
      'is saved without the scrap %j, and as it was written when it finished',
      async (scrap) => {
        await expect(saved(`She leans in. ${scrap}`, 'length')).resolves.toBe('She leans in.')
        await expect(saved(`She leans in. ${scrap}`, 'stop')).resolves.toContain(scrap.trim())
        await expect(saved(`She leans in. ${scrap}`, null)).resolves.toContain(scrap.trim())
        expect(streamMessageCalls).toHaveLength(0)
        expect(mockProcessToolCalls).not.toHaveBeenCalled()
      },
    )

    it.each(['Is 3 <', 'Is a <t', 'He wrote <table', 'He wrote <b', 'Ring the <toll', 'A <tool of brass'])(
      'keeps prose that only looks like one: %s',
      async (text) => {
        await expect(saved(text, 'length')).resolves.toBe(text)
      },
    )

    it('loses the scrap from a continuation too', async () => {
      nextStreamMessageChunks = [{ content: 'She waits. <tool_ca' }, { done: true, rawResponse: ended('length') }]
      await expect(saved('She rolls. <tool_call>{"name":"rng","arguments":{"type":"d6"}}', 'stop')).resolves.toBe('She rolls.\n\nShe waits.')
    })
  })
})
