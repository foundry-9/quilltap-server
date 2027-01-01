import { describe, it, expect, jest, beforeEach } from '@jest/globals'
import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'
import { wordlessAssistantTurns } from '../../../../helpers/wordless-assistant-turns'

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

// --- controllable streamMessage generator ------------------------------------
let nextStreamMessageScripts: ChunkLike[][] = []
let nextStreamMessageBehaviours: Array<'happy' | 'throw'> = []
let nextStreamMessageErrors: Array<Error> = []
const streamMessageCalls: Array<Record<string, unknown>> = []

async function* mockStreamMessageImpl(opts: Record<string, unknown>): AsyncGenerator<ChunkLike> {
  const idx = streamMessageCalls.length
  streamMessageCalls.push(opts)
  const chunks = nextStreamMessageScripts[idx] ?? []
  const behaviour = nextStreamMessageBehaviours[idx] ?? 'happy'
  for (const chunk of chunks) yield chunk
  if (behaviour === 'throw') throw nextStreamMessageErrors[idx] ?? new Error(`stream-${idx}-broke`)
}

const mockSafeEnqueue = jest.fn((controller: { enqueue: (chunk: unknown) => void }, chunk: unknown) => {
  controller.enqueue(chunk)
  return true
})
const mockEncodeContentChunk = jest.fn((_e: TextEncoder, t: string) => ({ contentChunk: t }))
const mockEncodeStatusEvent = jest.fn((_e: TextEncoder, p: unknown) => ({ status: p }))

const mockDetectToolCalls = jest.fn<(raw: unknown, provider: string) => Array<{ name: string; arguments: Record<string, unknown>; callId?: string }>>()
const mockProcessToolCalls = jest.fn<(...args: any[]) => Promise<{ toolMessages: any[]; generatedImagePaths: any[] }>>()

const mockRepoChatsUpdate = jest.fn<(id: string, patch: Record<string, unknown>) => Promise<void>>().mockResolvedValue(undefined)
const fakeRepos = { chats: { update: mockRepoChatsUpdate } }

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  })),
}))

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: (opts: Record<string, unknown>) => mockStreamMessageImpl(opts),
  encodeContentChunk: (e: TextEncoder, t: string) => mockEncodeContentChunk(e, t),
  encodeStatusEvent: (e: TextEncoder, p: unknown) => mockEncodeStatusEvent(e, p),
  safeEnqueue: (c: { enqueue: (x: unknown) => void }, x: unknown) => mockSafeEnqueue(c, x),
  applyReasoningChunk: jest.fn(),
  flushReasoningSegment: jest.fn(),
  nextTurnSeq: (s: { nextTurnSeq?: number }) => {
    const n = s.nextTurnSeq ?? 0
    s.nextTurnSeq = n + 1
    return n
  },
}))

jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  detectToolCallsInResponse: (raw: unknown, provider: string) => mockDetectToolCalls(raw, provider),
  processToolCalls: (...args: any[]) => mockProcessToolCalls(...(args as [])),
}))

jest.mock('@/lib/services/chat-message/agent-mode-resolver.service', () => ({
  buildForceFinalMessage: (flavor: string) => `FORCE_FINAL_MARKER:${flavor}`,
  generateIterationSummary: (n: number, names: string[]) => `iter-${n}-${names.join('+')}`,
}))

const {
  runNativeToolLoop,
} = require('@/lib/services/chat-message/native-tool-loop.service') as typeof import('@/lib/services/chat-message/native-tool-loop.service')

function makeStreaming(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    fullResponse: '',
    effectiveProfile: { provider: 'ANTHROPIC', modelName: 'claude', baseUrl: null } as any,
    effectiveApiKey: 'k',
    usage: null,
    cacheUsage: null,
    attachmentResults: null,
    rawResponse: { id: 'raw-initial' } as unknown,
    thoughtSignature: 'sig-initial',
    hasStartedStreaming: true,
    ...overrides,
  } as any
}

function makeBaseOpts(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    repos: fakeRepos as any,
    chatId: 'chat-1',
    userId: 'user-1',
    character: { id: 'char-1', name: 'Alice', aliases: [] } as any,
    characterParticipant: { id: 'cp-1' } as any,
    preGeneratedAssistantMessageId: 'pre-msg-1',
    agentMode: { enabled: false, maxTurns: 5, enabledSource: 'default', flavor: 'research' } as any,
    formattedMessages: [{ role: 'user', content: 'Hi' }] as any,
    modelParams: { temperature: 0.7 },
    actualTools: [{ name: 'doc_open_file' }],
    useNativeWebSearch: false,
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

describe('native-tool-loop.service', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    streamMessageCalls.length = 0
    nextStreamMessageScripts = []
    nextStreamMessageBehaviours = []
    nextStreamMessageErrors = []
    mockDetectToolCalls.mockReset().mockReturnValue([])
    mockProcessToolCalls.mockReset()
  })

  it('no-ops when streaming.rawResponse is falsy', async () => {
    const opts = makeBaseOpts({ streaming: makeStreaming({ rawResponse: null }) })
    await runNativeToolLoop(opts as any)
    expect(mockDetectToolCalls).not.toHaveBeenCalled()
    expect(streamMessageCalls).toHaveLength(0)
  })

  it('exits on first iteration when detectToolCalls returns []', async () => {
    mockDetectToolCalls.mockReturnValueOnce([])
    const opts = makeBaseOpts()
    await runNativeToolLoop(opts as any)
    expect(mockDetectToolCalls).toHaveBeenCalledTimes(1)
    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(streamMessageCalls).toHaveLength(0)
  })

  it('runs a single tool iteration, then exits when the follow-up stream has no tool calls', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: { path: 'a.md' }, callId: 'tc-1' }])
      .mockReturnValueOnce([])

    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [{ toolName: 'doc_open_file', content: 'opened', callId: 'tc-1', success: true }],
      generatedImagePaths: [],
    })

    nextStreamMessageScripts = [[
      { content: 'after-tool-' },
      { content: 'response' },
      { done: true, usage: { promptTokens: 9 }, cacheUsage: null, rawResponse: { id: 'raw-2' }, thoughtSignature: 'sig-2' },
    ]]
    nextStreamMessageBehaviours = ['happy']

    const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse: 'I should open it. ', rawResponse: { id: 'raw-1' }, usage: { promptTokens: 7 } }) })
    await runNativeToolLoop(opts as any)

    expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]?.callId).toBe('tc-1')
    // Anchored to the prose length at the moment the tool fired (the primary
    // response 'I should open it. ', before the continuation appended).
    expect(opts.toolMessages[0]?.anchorOffset).toBe('I should open it. '.length)
    expect(opts.streaming.fullResponse).toBe('I should open it. after-tool-response')
    // The first call's 7 and the continuation's 9: the turn's counts are the sum.
    expect(opts.streaming.usage).toEqual({ promptTokens: 16 })
    expect(opts.streaming.rawResponse).toEqual({ id: 'raw-2' })

    const sent = streamMessageCalls[0]!
    const messages = sent.messages as Array<{ role: string; content?: string; toolCallId?: string; toolCalls?: unknown[] }>
    expect(messages[0]).toMatchObject({ role: 'user', content: 'Hi' })
    expect(messages[1]).toMatchObject({ role: 'assistant', content: 'I should open it. ' })
    expect(messages[1]).toMatchObject({ toolCalls: [{ id: 'tc-1', type: 'function' }] })
    expect(messages[2]).toMatchObject({ role: 'tool', toolCallId: 'tc-1', content: 'opened', name: 'doc_open_file' })
  })

  it('uses text-fallback "user" role when no tool call carries a callId', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'image', arguments: {} }])
      .mockReturnValueOnce([])

    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [{ toolName: 'image', content: 'generated', success: true }],
      generatedImagePaths: [{ filePath: '/tmp/x.png', toolName: 'image' }],
    })

    nextStreamMessageScripts = [[{ done: true, usage: null, cacheUsage: null, rawResponse: null }]]
    nextStreamMessageBehaviours = ['happy']

    const opts = makeBaseOpts()
    await runNativeToolLoop(opts as any)

    expect(opts.generatedImagePaths).toHaveLength(1)
    const sent = streamMessageCalls[0]!
    const messages = sent.messages as Array<{ role: string; content?: string }>
    // The call came without a word, so there is no assistant turn to send.
    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({ role: 'user', content: '[Tool Result: image]\ngenerated' })
  })

  it('agent mode: submit_final_response on iteration ≥ 1 sets fullResponse and exits', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: {}, callId: 'tc-1' }])
      .mockReturnValueOnce([{ name: 'submit_final_response', arguments: { response: 'final-answer', summary: 'sum', confidence: 0.9 }, callId: 'tc-final' }])

    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'tc-1', success: true }],
      generatedImagePaths: [],
    })

    nextStreamMessageScripts = [[
      { content: 'thinking-' },
      { done: true, usage: null, cacheUsage: null, rawResponse: { id: 'raw-after-tool' } },
    ]]
    nextStreamMessageBehaviours = ['happy']

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      streaming: makeStreaming({ fullResponse: 'pre-content ' }),
    })
    await runNativeToolLoop(opts as any)

    expect(opts.streaming.fullResponse).toBe('final-answer')
    expect(mockRepoChatsUpdate).toHaveBeenCalledWith('chat-1', { agentTurnCount: 1 })
    expect(streamMessageCalls).toHaveLength(1)
    expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
  })

  it('agent mode: ghost-wrap submit_final_response on iteration 0 is rejected and synthesizes a failure tool message', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'submit_final_response', arguments: { response: 'previously concluded' }, callId: 'tc-final' }])
      .mockReturnValueOnce([])

    nextStreamMessageScripts = [[
      { content: 'apologies, let me respond properly' },
      { done: true, usage: null, cacheUsage: null, rawResponse: { id: 'raw-after-rejection' } },
    ]]
    nextStreamMessageBehaviours = ['happy']

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      streaming: makeStreaming({ fullResponse: '' }),
    })
    await runNativeToolLoop(opts as any)

    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]?.success).toBe(false)
    expect(opts.toolMessages[0]?.toolName).toBe('submit_final_response')
    expect(opts.toolMessages[0]?.content).toContain('Rejected')

    expect(opts.streaming.fullResponse).toBe('apologies, let me respond properly')
    expect(streamMessageCalls).toHaveLength(1)
  })

  it('agent mode: sibling tool calls alongside submit_final_response are processed (not silently dropped) and the response arg replaces prose', async () => {
    // Earlier behaviour: the loop broke on submit_final_response before any
    // accompanying tool could run, so `[edit_file, submit_final_response]`
    // would lose the file edit. Fix: sibling tools run first, then submit
    // takes effect.
    mockDetectToolCalls.mockReturnValueOnce([
      { name: 'submit_final_response', arguments: { response: 'final' }, callId: 'tc-final' },
      { name: 'doc_open_file', arguments: { path: 'a.md' }, callId: 'tc-1' },
    ])
    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [{ toolName: 'doc_open_file', content: 'opened', callId: 'tc-1', success: true }],
      generatedImagePaths: [],
    })
    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      streaming: makeStreaming({ fullResponse: '' }),
    })
    await runNativeToolLoop(opts as any)
    expect(opts.streaming.fullResponse).toBe('final')
    expect(mockProcessToolCalls).toHaveBeenCalledTimes(1)
    // The sibling-processing call only passes the non-submit tool calls.
    const callArgs = mockProcessToolCalls.mock.calls[0]
    const passedToolCalls = callArgs?.[0] as Array<{ name: string }>
    expect(passedToolCalls.map(tc => tc.name)).toEqual(['doc_open_file'])
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]?.toolName).toBe('doc_open_file')
  })

  it('agent mode: a final answer whose calls a Stop left unrun is not filed; what streamed is kept (S12.P3)', async () => {
    mockDetectToolCalls.mockReturnValueOnce([
      { name: 'submit_final_response', arguments: { response: 'I have written both files.' }, callId: 'tc-final' },
      { name: 'doc_write_file', arguments: { path: 'a.md' }, callId: 'tc-1' },
      { name: 'doc_write_file', arguments: { path: 'b.md' }, callId: 'tc-2' },
    ])
    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [
        { toolName: 'doc_write_file', content: 'ok', callId: 'tc-1', success: true },
        { toolName: 'doc_write_file', content: 'Not run: the operator stopped the turn.', callId: 'tc-2', success: false, rejected: 'stopped' },
      ],
      generatedImagePaths: [],
    })
    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      streaming: makeStreaming({ fullResponse: 'Writing them now.' }),
    })
    await runNativeToolLoop(opts as any)
    expect(opts.streaming.fullResponse).toBe('Writing them now.')
    expect(opts.toolMessages.map((m: any) => m.callId)).toEqual(['tc-1', 'tc-2'])
    expect(streamMessageCalls).toHaveLength(0)
  })

  it('agent mode: submit_final_response with prose and no real tool work preserves the streamed prose (autonomous-room replay guard)', async () => {
    // This is the autonomous-room "every other turn repeats the completion
    // summary" pattern. Old behaviour: streaming.fullResponse gets overwritten
    // by args.response (or currentResponse when args.response is missing).
    // Fix: when no non-submit tool work happened this turn, preserve the
    // streamed prose instead of replacing it.
    mockDetectToolCalls.mockReturnValueOnce([
      { name: 'submit_final_response', arguments: { response: 'I have successfully completed the task...' }, callId: 'tc-final' },
    ])
    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      streaming: makeStreaming({ fullResponse: '*Amy leans into the embrace, the warm light catching her hair.*' }),
    })
    await runNativeToolLoop(opts as any)
    expect(opts.streaming.fullResponse).toBe('*Amy leans into the embrace, the warm light catching her hair.*')
    expect(mockProcessToolCalls).not.toHaveBeenCalled()
  })

  it('agent mode: submit_final_response with prose and no response arg also preserves prose', async () => {
    // Same prose-preservation guard, but the model omits the response
    // argument entirely. Old behaviour fell back to `currentResponse`, which
    // happens to equal the prose anyway, so the visible outcome was already
    // correct — this test pins the behaviour.
    mockDetectToolCalls.mockReturnValueOnce([
      { name: 'submit_final_response', arguments: {}, callId: 'tc-final' },
    ])
    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      streaming: makeStreaming({ fullResponse: 'already-streamed' }),
    })
    await runNativeToolLoop(opts as any)
    expect(opts.streaming.fullResponse).toBe('already-streamed')
  })

  it('agent mode max-turns: runs force-final pass and promotes submit_final_response.response when present', async () => {
    // Five iterations each return one non-final tool call, then exit via max-turns;
    // the sixth call is the last reply's, read before the force-final pass.
    for (let i = 0; i < 6; i++) {
      mockDetectToolCalls.mockReturnValueOnce([{ name: 'doc_open_file', arguments: { i }, callId: `tc-${i}` }])
    }
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'cb', success: true }],
      generatedImagePaths: [],
    })

    // Five follow-up streams (one per iteration), then the force-final stream
    // whose chunk.rawResponse triggers a final detectToolCalls call.
    for (let i = 0; i < 5; i++) {
      nextStreamMessageScripts.push([{ done: true, usage: null, cacheUsage: null, rawResponse: { id: `raw-${i}` } }])
      nextStreamMessageBehaviours.push('happy')
    }
    nextStreamMessageScripts.push([
      { content: 'forced-fallback ' },
      { done: true, usage: { promptTokens: 12 }, cacheUsage: null, rawResponse: { id: 'force-raw' } },
    ])
    nextStreamMessageBehaviours.push('happy')

    // The detectToolCalls for the force-final response promotes its response arg.
    mockDetectToolCalls.mockReturnValueOnce([
      { name: 'submit_final_response', arguments: { response: 'forced-final-answer' }, callId: 'tc-force' },
    ])

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
    })
    await runNativeToolLoop(opts as any)

    // 5 in-loop streams + 1 force-final = 6
    expect(streamMessageCalls).toHaveLength(6)
    expect(opts.streaming.fullResponse).toBe('forced-final-answer')
    expect(mockRepoChatsUpdate).toHaveBeenCalledTimes(5)

    // Force-final slate ends with the research FORCE_FINAL_MARKER user message.
    const forceSent = streamMessageCalls[5]!
    const messages = forceSent.messages as Array<{ role: string; content?: string }>
    expect(messages[messages.length - 1]).toMatchObject({ role: 'user', content: 'FORCE_FINAL_MARKER:research' })
  })

  it('in-character agent mode: submit_final_response is not special — it runs as an ordinary call and replaces nothing', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: {}, callId: 'tc-1' }])
      .mockReturnValueOnce([{ name: 'submit_final_response', arguments: { response: 'a report' }, callId: 'tc-final' }])
      .mockReturnValueOnce([])
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'cb', success: true }],
      generatedImagePaths: [],
    })
    nextStreamMessageScripts = [
      [{ content: 'she reads the ledger ' }, { done: true, usage: null, cacheUsage: null, rawResponse: { id: 'r1' } }],
      [{ content: 'and shuts it.' }, { done: true, usage: null, cacheUsage: null, rawResponse: { id: 'r2' } }],
    ]
    nextStreamMessageBehaviours = ['happy', 'happy']

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'global', flavor: 'in-character' } as any,
      streaming: makeStreaming({ fullResponse: 'Marion ' }),
    })
    await runNativeToolLoop(opts as any)

    expect(opts.streaming.fullResponse).toBe('Marion she reads the ledger and shuts it.')
    expect(opts.streaming.fullResponse).not.toContain('a report')
    // Both batches went to the executor; the second carried the stray submit call.
    expect(mockProcessToolCalls).toHaveBeenCalledTimes(2)
    const secondBatch = (mockProcessToolCalls.mock.calls[1] as unknown[])[0] as Array<{ name: string }>
    expect(secondBatch.map((c) => c.name)).toEqual(['submit_final_response'])
  })

  it('in-character agent mode max-turns: the force-final asks for the turn in prose and never promotes a submit payload', async () => {
    for (let i = 0; i < 2; i++) {
      mockDetectToolCalls.mockReturnValueOnce([{ name: 'doc_open_file', arguments: { i }, callId: `tc-${i}` }])
    }
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'cb', success: true }],
      generatedImagePaths: [],
    })
    for (let i = 0; i < 2; i++) {
      nextStreamMessageScripts.push([{ done: true, usage: null, cacheUsage: null, rawResponse: { id: `raw-${i}` } }])
      nextStreamMessageBehaviours.push('happy')
    }
    nextStreamMessageScripts.push([
      { content: 'Glenn sets the radio down.' },
      { done: true, usage: null, cacheUsage: null, rawResponse: { id: 'force-raw' } },
    ])
    nextStreamMessageBehaviours.push('happy')
    mockDetectToolCalls.mockReturnValueOnce([
      { name: 'submit_final_response', arguments: { response: 'Summary of actions taken' }, callId: 'tc-force' },
    ])

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 2, enabledSource: 'global', flavor: 'in-character' } as any,
    })
    await runNativeToolLoop(opts as any)

    expect(streamMessageCalls).toHaveLength(3)
    const forceSent = streamMessageCalls[2]!
    const messages = forceSent.messages as Array<{ role: string; content?: string }>
    expect(messages[messages.length - 1]).toMatchObject({ role: 'user', content: 'FORCE_FINAL_MARKER:in-character' })
    expect(opts.streaming.fullResponse).toBe('Glenn sets the radio down.')
  })

  it('agent mode max-turns: when force-final response has NO submit_final_response, the streamed content is kept', async () => {
    for (let i = 0; i < 3; i++) {
      mockDetectToolCalls.mockReturnValueOnce([{ name: 'doc_open_file', arguments: { i }, callId: `tc-${i}` }])
    }
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'cb', success: true }],
      generatedImagePaths: [],
    })

    for (let i = 0; i < 3; i++) {
      nextStreamMessageScripts.push([{ done: true, usage: null, cacheUsage: null, rawResponse: { id: `raw-${i}` } }])
      nextStreamMessageBehaviours.push('happy')
    }
    nextStreamMessageScripts.push([
      { content: 'streamed-fallback' },
      { done: true, usage: null, cacheUsage: null, rawResponse: { id: 'force-raw-2' } },
    ])
    nextStreamMessageBehaviours.push('happy')
    // No submit_final_response in the force-final response.
    mockDetectToolCalls.mockReturnValueOnce([])

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 3, enabledSource: 'chat', flavor: 'research' } as any,
    })
    await runNativeToolLoop(opts as any)

    expect(opts.streaming.fullResponse).toBe('streamed-fallback')
  })

  it('non-agent mode max-turns: just logs a warning, no force-final pass', async () => {
    for (let i = 0; i < 5; i++) {
      mockDetectToolCalls.mockReturnValueOnce([{ name: 'doc_open_file', arguments: { i }, callId: `tc-${i}` }])
    }
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'cb', success: true }],
      generatedImagePaths: [],
    })

    for (let i = 0; i < 5; i++) {
      nextStreamMessageScripts.push([{ done: true, usage: null, cacheUsage: null, rawResponse: { id: `raw-${i}` } }])
      nextStreamMessageBehaviours.push('happy')
    }

    const opts = makeBaseOpts() // agentMode.enabled === false; max = 5
    await runNativeToolLoop(opts as any)

    expect(streamMessageCalls).toHaveLength(5)
    expect(mockRepoChatsUpdate).not.toHaveBeenCalled()
  })

  it('truncation guard: a tool call cut off at the output-token limit is NOT executed and gets a recoverable failure message', async () => {
    // Friday's bug: a doc_write_file whose huge `content` blew past the output
    // token ceiling, so the streamed arguments JSON was cut off before `path`
    // was emitted. The parsed arguments are missing `path`; executing them
    // crashed path resolution with "Cannot read properties of undefined
    // (reading 'split')". Now the loop detects stop_reason=max_tokens and
    // rejects the call instead of running it.
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_write_file', arguments: { content: 'a giant partial blob…' }, callId: 'tc-1' }])
      .mockReturnValueOnce([])

    nextStreamMessageScripts = [[
      { content: 'let me try a smaller write' },
      { done: true, usage: null, cacheUsage: null, rawResponse: { stop_reason: 'end_turn' } },
    ]]
    nextStreamMessageBehaviours = ['happy']

    const opts = makeBaseOpts({
      streaming: makeStreaming({ fullResponse: '', rawResponse: { stop_reason: 'max_tokens' } }),
    })
    await runNativeToolLoop(opts as any)

    // The truncated call is never handed to the executor.
    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    // A failure tool message is synthesized so the tool_use has a matching
    // tool_result (providers pair them by callId) and the model learns why.
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]?.toolName).toBe('doc_write_file')
    expect(opts.toolMessages[0]?.success).toBe(false)
    expect(opts.toolMessages[0]?.callId).toBe('tc-1')
    expect(opts.toolMessages[0]?.content).toContain('cut off')
    expect(opts.toolMessages[0]?.content).toContain('output token limit')

    // The loop re-prompts so the model can retry smaller.
    expect(streamMessageCalls).toHaveLength(1)
    const sent = streamMessageCalls[0]!
    const messages = sent.messages as Array<{ role: string; content?: string; toolCallId?: string }>
    expect(messages[messages.length - 1]).toMatchObject({ role: 'tool', toolCallId: 'tc-1' })
    expect(opts.streaming.fullResponse).toBe('let me try a smaller write')
  })

  describe('the last allowed round (#928)', () => {
    const call = (id: string) => [{ name: 'doc_open_file', arguments: {}, callId: id }]

    /** Tools in two rounds; `lastReply` is what the model streams after the second. */
    function scriptTwoRounds(lastReply: string, lastRaw: unknown = { id: 'raw-1' }) {
      mockDetectToolCalls.mockReturnValue([]).mockReturnValueOnce(call('tc-0')).mockReturnValueOnce(call('tc-1'))
      mockProcessToolCalls.mockResolvedValue({
        toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'cb', success: true }],
        generatedImagePaths: [],
      })
      nextStreamMessageScripts = [
        [{ done: true, usage: null, rawResponse: { id: 'raw-0' } }],
        [...(lastReply ? [{ content: lastReply }] : []), { done: true, usage: null, rawResponse: lastRaw }],
        [{ content: 'Ada closes the ledger.' }, { done: true, usage: null, rawResponse: { id: 'force-raw' } }],
      ]
    }

    const run = async (flavor: string) => {
      const opts = makeBaseOpts({ agentMode: { enabled: true, maxTurns: 2, enabledSource: 'chat', flavor } as any })
      await runNativeToolLoop(opts as any)
      return opts
    }

    it.each(['in-character', 'research'])('%s: a reply already given there ends the turn', async (flavor) => {
      scriptTwoRounds('Ada shuts the ledger.')
      const opts = await run(flavor)

      expect(streamMessageCalls).toHaveLength(2)
      expect(opts.streaming.fullResponse).toBe('Ada shuts the ledger.')
      expect(opts.streaming.rawResponse).toEqual({ id: 'raw-1' })
      expect(mockEncodeStatusEvent).not.toHaveBeenCalledWith(
        expect.anything(), expect.objectContaining({ stage: 'agent_force_final' }))
    })

    it('prose that asks for one more tool still gets the final pass', async () => {
      scriptTwoRounds('Ada reaches for the ledger. ')
      mockDetectToolCalls.mockReturnValueOnce(call('tc-2'))
      const opts = await run('in-character')

      expect(streamMessageCalls).toHaveLength(3)
      expect(mockProcessToolCalls).toHaveBeenCalledTimes(2)
      expect(opts.streaming.fullResponse).toBe('Ada reaches for the ledger. Ada closes the ledger.')
    })

    it('prose with a half-written tool call still gets the final pass', async () => {
      scriptTwoRounds('Ada reaches for the ledger. ', {
        choices: [{
          finish_reason: 'length',
          message: { tool_calls: [{ id: 'tc-2', type: 'function', function: { name: 'doc_open_file', arguments: '{"pa' } }] },
        }],
      })
      await run('in-character')
      expect(streamMessageCalls).toHaveLength(3)
    })

    it('an empty reply still gets the final pass', async () => {
      scriptTwoRounds('')
      const opts = await run('in-character')
      expect(streamMessageCalls).toHaveLength(3)
      expect(opts.streaming.fullResponse).toBe('Ada closes the ledger.')
    })
  })

  it('truncation guard: a sole half-written call, which the parser skips, is answered and retried (#949)', async () => {
    mockDetectToolCalls.mockReturnValue([])
    nextStreamMessageScripts = [[
      { content: 'smaller this time' },
      { done: true, usage: null, rawResponse: { choices: [{ finish_reason: 'stop' }] } },
    ]]

    const opts = makeBaseOpts({
      streaming: makeStreaming({
        rawResponse: {
          choices: [{
            finish_reason: 'length',
            message: { tool_calls: [{ id: 'tc-1', type: 'function', function: { name: 'doc_write_file', arguments: '{"content":"Once' } }] },
          }],
        },
      }),
    })
    await runNativeToolLoop(opts as any)

    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]).toMatchObject({ toolName: 'doc_write_file', success: false, callId: 'tc-1' })
    expect(opts.toolMessages[0]?.content).toContain('cut off')
    expect(streamMessageCalls).toHaveLength(1)
    const messages = streamMessageCalls[0]!.messages as Array<Record<string, any>>
    expect(messages[1]!.toolCalls[0].function).toEqual({ name: 'doc_write_file', arguments: '{}' })
    expect(messages[2]).toMatchObject({ role: 'tool', toolCallId: 'tc-1' })
    expect(opts.streaming.fullResponse).toBe('smaller this time')
  })

  it('truncation guard: a whole call beside a half-written one is not run either (#949)', async () => {
    const raw = {
      choices: [{
        finish_reason: 'length',
        delta: {
          toolCalls: [
            { id: 'tc-1', type: 'function', function: { name: 'roll_dice', arguments: '{"sides":6}' } },
            { id: 'tc-2', type: 'function', function: { name: 'doc_write_file', arguments: '{"content":"Once' } },
          ],
        },
      }],
    }
    mockDetectToolCalls.mockReturnValue([]).mockReturnValueOnce([{ name: 'roll_dice', arguments: { sides: 6 }, callId: 'tc-1' }])
    nextStreamMessageScripts = [[{ content: 'again' }, { done: true, usage: null, rawResponse: { id: 'r' } }]]

    const opts = makeBaseOpts({ streaming: makeStreaming({ rawResponse: raw }) })
    await runNativeToolLoop(opts as any)

    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(opts.toolMessages.map((tm) => [tm.callId, tm.success])).toEqual([['tc-1', false], ['tc-2', false]])
  })

  it('truncation guard: cut-off prose with no tool call ends the turn as it stands', async () => {
    mockDetectToolCalls.mockReturnValue([])
    const opts = makeBaseOpts({
      streaming: makeStreaming({ fullResponse: 'Once upon', rawResponse: { choices: [{ finish_reason: 'length' }] } }),
    })
    await runNativeToolLoop(opts as any)
    expect(streamMessageCalls).toHaveLength(0)
    expect(opts.streaming.fullResponse).toBe('Once upon')
  })

  it('truncation guard: a Responses-API cut-off (finish_reason max_output_tokens) is NOT executed (#228)', async () => {
    // The OpenAI and Grok plugins hand the host a chat-completion-shaped raw
    // response whose finish_reason is the Responses API's own
    // `incomplete_details.reason`.
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_write_file', arguments: { content: 'a giant partial blob…' }, callId: 'tc-1' }])
      .mockReturnValueOnce([])

    nextStreamMessageScripts = [[
      { content: 'smaller this time' },
      { done: true, usage: null, cacheUsage: null, rawResponse: { choices: [{ finish_reason: 'stop' }] } },
    ]]
    nextStreamMessageBehaviours = ['happy']

    const opts = makeBaseOpts({
      streaming: makeStreaming({
        fullResponse: '',
        rawResponse: { choices: [{ finish_reason: 'max_output_tokens' }] },
      }),
    })
    await runNativeToolLoop(opts as any)

    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]?.success).toBe(false)
    expect(opts.toolMessages[0]?.content).toContain('cut off')
    expect(streamMessageCalls).toHaveLength(1)
  })

  it('truncation guard: a truncated submit_final_response does NOT terminate the agent loop or overwrite the response', async () => {
    // Without the !truncated gate, a submit_final_response cut off mid-arguments
    // would still set streaming.fullResponse to its partial `response` arg and
    // end the turn. It must be rejected like any other truncated call.
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'submit_final_response', arguments: { response: 'SHOULD-NOT-USE' }, callId: 'tc-f' }])
      .mockReturnValueOnce([])

    nextStreamMessageScripts = [[
      { content: 'recovered-prose' },
      { done: true, usage: null, cacheUsage: null, rawResponse: { stop_reason: 'end_turn' } },
    ]]
    nextStreamMessageBehaviours = ['happy']

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      // Non-empty prose so this isn't classified as a ghost-wrap; we want to
      // prove the *truncation* gate (not the ghost-wrap gate) does the work.
      streaming: makeStreaming({ fullResponse: 'I will finish now. ', rawResponse: { stop_reason: 'max_tokens' } }),
    })
    await runNativeToolLoop(opts as any)

    expect(mockProcessToolCalls).not.toHaveBeenCalled()
    expect(opts.streaming.fullResponse).toBe('I will finish now. recovered-prose')
    expect(opts.streaming.fullResponse).not.toContain('SHOULD-NOT-USE')
    expect(opts.toolMessages).toHaveLength(1)
    expect(opts.toolMessages[0]?.toolName).toBe('submit_final_response')
    expect(opts.toolMessages[0]?.success).toBe(false)
    expect(opts.toolMessages[0]?.content).toContain('cut off')
  })

  it('does not take a submit_final_response with unreadable arguments as the answer, and asks again (L327)', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'submit_final_response', arguments: {}, callId: 'tc-f' }])
      .mockReturnValueOnce([])
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'submit_final_response', success: false, content: 'Rejected', callId: 'tc-f' }],
      generatedImagePaths: [],
    })
    nextStreamMessageScripts = [[{ content: 'The answer is nine.' }, { done: true, rawResponse: { stop_reason: 'end_turn' } }]]
    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' } as any,
      streaming: makeStreaming({
        fullResponse: 'One moment. ',
        rawResponse: {
          type: 'message',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'tc-f', name: 'submit_final_response', input: {}, input_unreadable: true }],
        },
      }),
    })
    await runNativeToolLoop(opts as any)

    expect(mockProcessToolCalls.mock.calls[0][0]).toEqual([
      { name: 'submit_final_response', arguments: {}, callId: 'tc-f', argumentsUnreadable: true },
    ])
    expect(streamMessageCalls).toHaveLength(1)
    expect(opts.streaming.fullResponse).toBe('One moment. The answer is nine.')
  })

  describe('a provider that filters every reply with a call in it (L411)', () => {
    const CALL = { name: 'whisper', arguments: { message: 'Meet me' }, callId: 'tc-1' }
    const filtered = { choices: [{ finish_reason: 'content_filter' }] }
    const finished = { choices: [{ finish_reason: 'stop' }] }

    async function turn(first: string, second: string, raw: unknown = filtered, overrides: Record<string, unknown> = {}) {
      mockDetectToolCalls.mockImplementation((r) => (r === finished ? [] : [CALL]))
      nextStreamMessageScripts = Array.from({ length: 6 }, () => [{ content: second }, { done: true, rawResponse: raw }])
      const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse: first, rawResponse: filtered }), ...overrides })
      await runNativeToolLoop(opts as any)
      return opts
    }

    it('is asked twice in all, runs nothing, and saves the prose both tries began with once', async () => {
      const opts = await turn('She nods.', 'She nods.')
      expect(streamMessageCalls).toHaveLength(1)
      expect(mockProcessToolCalls).not.toHaveBeenCalled()
      expect(opts.streaming.fullResponse).toBe('She nods.')
      expect(opts.toolMessages).toEqual([expect.objectContaining({ rejected: 'refused', anchorOffset: 'She nods.'.length })])
    })

    it('forces no final pass in agent mode either', async () => {
      await turn('', '', filtered, { agentMode: { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'in-character' } })
      expect(streamMessageCalls).toHaveLength(1)
    })

    it.each(['research', 'in-character'])('forces none when the second filtered reply comes with no round left (%s)', async (flavor) => {
      const opts = await turn('', '', filtered, { agentMode: { enabled: true, maxTurns: 1, enabledSource: 'chat', flavor } })
      expect(streamMessageCalls).toHaveLength(1)
      expect(opts.toolMessages).toHaveLength(1)
    })

    it('forces one after a first filtered reply on the last round, and saves the repeated prose once', async () => {
      const ran = { choices: [{ finish_reason: 'tool_calls' }] }
      mockDetectToolCalls.mockImplementation((r) => (r === finished ? [] : [CALL]))
      mockProcessToolCalls.mockResolvedValue({ toolMessages: [{ toolName: 'whisper', success: true, content: 'ok' }], generatedImagePaths: [] })
      nextStreamMessageScripts = [
        [{ content: 'She nods.' }, { done: true, rawResponse: filtered }],
        [{ content: 'She nods. He waits.' }, { done: true, rawResponse: finished }],
      ]
      const opts = makeBaseOpts({
        streaming: makeStreaming({ rawResponse: ran }),
        agentMode: { enabled: true, maxTurns: 1, enabledSource: 'chat', flavor: 'in-character' },
      })
      await runNativeToolLoop(opts as any)
      expect(streamMessageCalls).toHaveLength(2)
      expect(opts.streaming.fullResponse).toBe('She nods. He waits.')
    })

    it.each([
      ['goes on after it', 'She nods. She says', 'She nods. She says no.', 'She nods. She says no.'],
      ['shares its first sentence', 'She nods. She says', 'She nods. He waits.', 'She nods. She says He waits.'],
      ['shares only the start of a sentence', 'Mr. Adams nods.', 'Mr. Brown nods.', 'Mr. Adams nods.Mr. Brown nods.'],
      ['is new', 'She nods.', ' He waits.', 'She nods. He waits.'],
    ])('a second try that finished and %s', async (_label, first, second, saved) => {
      const opts = await turn(first, second, finished)
      expect(opts.streaming.fullResponse).toBe(saved)
    })

    it('saves the repeated prose once also when the second try breaks off, and moves the thinking with it', async () => {
      mockDetectToolCalls.mockReturnValue([CALL])
      nextStreamMessageScripts = [[{ content: 'She nods. The lamp' }]]
      nextStreamMessageBehaviours = ['throw']
      const reasoningSegments = [{ anchorOffset: 0, content: 'a', seq: 0 }, { anchorOffset: 'She nods.She nods.'.length, content: 'b', seq: 1 }]
      const opts = makeBaseOpts({ streaming: makeStreaming({ fullResponse: 'She nods.', rawResponse: filtered, reasoningSegments }) })
      await expect(runNativeToolLoop(opts as any)).rejects.toThrow('stream-0-broke')
      expect(opts.streaming.fullResponse).toBe('She nods. The lamp')
      expect(opts.preservePartialOnError).toHaveBeenCalledWith(expect.any(Error), 'She nods.'.length)
      expect(opts.streaming.reasoningSegments.map((s: { anchorOffset: number }) => s.anchorOffset)).toEqual([0, 'She nods.'.length])
    })
  })

  it('refuses a call that Gemini garbled, and asks again (L412)', async () => {
    mockDetectToolCalls.mockReturnValue([])
    mockProcessToolCalls.mockImplementation(async (calls: Array<{ name: string }>) => ({
      toolMessages: calls.map((c) => ({ toolName: c.name, success: false, content: 'it was NOT executed', rejected: 'unreadable' })),
      generatedImagePaths: [],
    }))
    nextStreamMessageScripts = [[{ content: ' Done.' }, { done: true, rawResponse: { candidates: [{ finishReason: 'STOP' }] } }]]
    const opts = makeBaseOpts({
      streaming: makeStreaming({
        fullResponse: 'Let me look.',
        effectiveProfile: { provider: 'GOOGLE', modelName: 'gemini', baseUrl: null },
        rawResponse: { candidates: [{ content: { parts: [{ text: 'Let me look.' }] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] },
      }),
    })
    await runNativeToolLoop(opts as any)
    expect(mockProcessToolCalls.mock.calls.map(([calls]) => calls)).toEqual([[expect.objectContaining({ argumentsUnreadable: true })]])
    expect(streamMessageCalls).toHaveLength(1)
    const messages = streamMessageCalls[0].messages as Array<{ role: string; content: string; toolCalls?: unknown }>
    expect(messages.at(-2)).toMatchObject({ role: 'assistant', content: 'Let me look.', toolCalls: undefined })
    // The reply held no call part to pair a function response with.
    expect(messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('it was NOT executed') })
    expect(opts.streaming.fullResponse).toBe('Let me look. Done.')
  })

  it.each([
    ['every time', ['Let me look.', 'Let me look.', 'Let me look.', 'Let me look.', 'Let me look.']],
    ['with a try that had no words between', ['', 'Let me look.', '', 'Let me look.', 'Let me look.']],
  ])('saves once the prose that Gemini repeats before a garbled call, %s (L412)', async (_label, retries) => {
    const garbled = { candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] }
    mockDetectToolCalls.mockReturnValue([])
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'unreadable_call', success: false, content: 'it was NOT executed', rejected: 'unreadable' }],
      generatedImagePaths: [],
    })
    nextStreamMessageScripts = retries.map((content) => [{ content }, { done: true, rawResponse: garbled }])
    const opts = makeBaseOpts({
      streaming: makeStreaming({
        fullResponse: 'Let me look.', rawResponse: garbled,
        effectiveProfile: { provider: 'GOOGLE', modelName: 'gemini', baseUrl: null },
      }),
    })
    await runNativeToolLoop(opts as any)
    expect(streamMessageCalls).toHaveLength(5)
    expect(opts.streaming.fullResponse).toBe('Let me look.')
  })

  it('sends no empty message after a garbled call without a word, first or later, so the provider takes the request (L412)', async () => {
    const garbled = { candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] }
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'unreadable_call', success: false, content: 'it was NOT executed', rejected: 'unreadable' }],
      generatedImagePaths: [],
    })
    nextStreamMessageScripts = [
      [{ done: true, rawResponse: garbled }],
      [{ content: 'Done.' }, { done: true, rawResponse: { candidates: [{ finishReason: 'STOP' }] } }],
    ]
    const opts = makeBaseOpts({
      streaming: makeStreaming({ rawResponse: garbled, effectiveProfile: { provider: 'GOOGLE', modelName: 'gemini', baseUrl: null } }),
    })
    await runNativeToolLoop(opts as any)
    expect(streamMessageCalls).toHaveLength(2)
    expect(opts.streaming.fullResponse).toBe('Done.')
    for (const { messages } of streamMessageCalls) {
      expect(wordlessAssistantTurns(messages)).toEqual([])
      const { contents } = (new GoogleProvider() as any).formatMessagesForGoogle(messages, 'gemini-2.5-flash', true)
      expect(contents.filter((c: { parts: unknown[] }) => c.parts.length === 0)).toEqual([])
      expect(JSON.stringify(contents)).toContain('it was NOT executed')
    }
  })

  it('sends no empty message on the forced final pass after a reply with no words (L412)', async () => {
    mockDetectToolCalls.mockImplementation(() => [{ name: 'doc_open_file', arguments: {}, callId: 'tc-1' }])
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'doc_open_file', success: true, content: 'opened', callId: 'tc-1' }], generatedImagePaths: [],
    })
    nextStreamMessageScripts = [[{ done: true, rawResponse: { id: 'raw-2' } }], [{ content: 'Done.' }, { done: true }]]
    const opts = makeBaseOpts({ agentMode: { enabled: true, maxTurns: 1, enabledSource: 'chat', flavor: 'in-character' } })
    await runNativeToolLoop(opts as any)
    expect(streamMessageCalls).toHaveLength(2)
    expect(streamMessageCalls[1].messages).toEqual(expect.arrayContaining([expect.objectContaining({ content: 'FORCE_FINAL_MARKER:in-character' })]))
    expect(wordlessAssistantTurns(streamMessageCalls[1].messages)).toEqual([])
  })

  it('on follow-up stream error: preservePartialOnError is called and the error re-throws', async () => {
    mockDetectToolCalls.mockReturnValueOnce([{ name: 'doc_open_file', arguments: {}, callId: 'tc-1' }])
    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'tc-1', success: true }],
      generatedImagePaths: [],
    })

    nextStreamMessageScripts = [[{ content: 'mid-' }]]
    nextStreamMessageBehaviours = ['throw']
    nextStreamMessageErrors = [new Error('upstream-died')]

    const opts = makeBaseOpts()
    await expect(runNativeToolLoop(opts as any)).rejects.toThrow('upstream-died')
    expect(opts.preservePartialOnError).toHaveBeenCalledTimes(1)
    // The mid-stream content survives on streaming.fullResponse.
    expect(opts.streaming.fullResponse).toBe('mid-')
  })

  it('on force-final stream error: preservePartialOnError is called and the error re-throws', async () => {
    for (let i = 0; i < 2; i++) {
      mockDetectToolCalls.mockReturnValueOnce([{ name: 'doc_open_file', arguments: { i }, callId: `tc-${i}` }])
    }
    mockProcessToolCalls.mockResolvedValue({
      toolMessages: [{ toolName: 'doc_open_file', content: 'ok', callId: 'cb', success: true }],
      generatedImagePaths: [],
    })

    nextStreamMessageScripts.push([{ done: true, usage: null, cacheUsage: null, rawResponse: { id: 'r0' } }])
    nextStreamMessageBehaviours.push('happy')
    nextStreamMessageScripts.push([{ done: true, usage: null, cacheUsage: null, rawResponse: { id: 'r1' } }])
    nextStreamMessageBehaviours.push('happy')
    nextStreamMessageScripts.push([{ content: 'force-mid-' }])
    nextStreamMessageBehaviours.push('throw')
    nextStreamMessageErrors[2] = new Error('force-final-died')

    const opts = makeBaseOpts({
      agentMode: { enabled: true, maxTurns: 2, enabledSource: 'chat', flavor: 'research' } as any,
    })
    await expect(runNativeToolLoop(opts as any)).rejects.toThrow('force-final-died')
    expect(opts.preservePartialOnError).toHaveBeenCalledTimes(1)
  })
})

describe('native-tool-loop.service — after a failover swap (A15)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    streamMessageCalls.length = 0
    nextStreamMessageScripts = []
    nextStreamMessageBehaviours = []
    nextStreamMessageErrors = []
    mockDetectToolCalls.mockReset().mockReturnValue([])
    mockProcessToolCalls.mockReset()
  })

  it('continues on the stand-in\'s tools, budgeted messages and params, not the slate\'s', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'search', arguments: { query: 'moor' }, callId: 'tc-1' }])
      .mockReturnValueOnce([])
    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [{ toolName: 'search', content: 'found', callId: 'tc-1', success: true }],
      generatedImagePaths: [],
    })
    nextStreamMessageScripts = [[{ content: 'Found it.' }, { done: true, rawResponse: { id: 'raw-2' } }]]

    const substituteTools = [{ type: 'function', function: { name: 'search' } }]
    // The image the stand-in cannot take was described in its array; the
    // slate's array still carries the bytes.
    const substituteMessages = [{ role: 'user', content: 'Hi [image described]' }]
    const opts = makeBaseOpts({
      formattedMessages: [{ role: 'user', content: 'Hi', attachments: [{ id: 'img' }] }],
      actualTools: [{ name: 'search', input_schema: {} }],
      modelParams: { temperature: 0.7 },
      streaming: makeStreaming({
        fullResponse: '',
        effectiveProfile: { id: 'p-openai', provider: 'OPENAI', modelName: 'gpt-4o', baseUrl: null },
        rawResponse: { id: 'raw-1' },
        effectiveCall: {
          messages: substituteMessages,
          tools: substituteTools,
          toolMode: 'native',
          useNativeWebSearch: true,
          modelParams: { temperature: 0.2 },
        },
      }),
    })

    await runNativeToolLoop(opts as any)

    const sent = streamMessageCalls[0]!
    expect(sent.tools).toBe(substituteTools)
    expect(sent.modelParams).toEqual({ temperature: 0.2 })
    expect(sent.useNativeWebSearch).toBe(true)
    expect((sent.messages as Array<{ content: string }>)[0]).toMatchObject({ content: 'Hi [image described]' })
  })
})

describe('native-tool-loop.service — thinking blocks (#548)', () => {
  const PRIMARY = [
    { type: 'thinking', thinking: 'Open the file first.', signature: 'sig-p' },
    { type: 'redacted_thinking', data: 'opaque-p' },
  ]
  const SECOND = [{ type: 'redacted_thinking', data: 'opaque-2' }]

  beforeEach(() => {
    jest.clearAllMocks()
    streamMessageCalls.length = 0
    nextStreamMessageScripts = []
    nextStreamMessageBehaviours = []
    nextStreamMessageErrors = []
    mockDetectToolCalls.mockReset().mockReturnValue([])
    mockProcessToolCalls.mockReset()
  })

  it('hands each response\'s blocks back on its own tool-call turn, and keeps them on the turn state alone', async () => {
    // Primary response: a call, with blocks. Continuation 1: a call, with
    // other blocks. Continuation 2: a call, with none. Continuation 3: prose.
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: { path: 'a.md' }, callId: 'tc-1' }])
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: { path: 'b.md' }, callId: 'tc-2' }])
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: { path: 'c.md' }, callId: 'tc-3' }])
      .mockReturnValueOnce([])
    mockProcessToolCalls.mockImplementation(async (calls: any[]) => ({
      toolMessages: calls.map((c) => ({ toolName: c.name, success: true, content: `read ${c.callId}`, callId: c.callId })),
      generatedImagePaths: [],
    }))
    nextStreamMessageScripts = [
      [{ done: true, rawResponse: { id: 'raw-2' }, thinkingBlocks: SECOND }],
      [{ done: true, rawResponse: { id: 'raw-3' } }],
      [{ content: 'Done reading.' }, { done: true, rawResponse: { id: 'raw-4' } }],
    ]
    const streaming = makeStreaming({ thinkingBlocks: PRIMARY })

    await runNativeToolLoop(makeBaseOpts({ streaming }) as any)

    expect(streamMessageCalls).toHaveLength(3)
    const turns = (i: number) =>
      (streamMessageCalls[i].messages as Array<Record<string, unknown>>).filter((m) => m.role === 'assistant')
    expect(turns(0)).toEqual([expect.objectContaining({ toolCalls: [expect.objectContaining({ id: 'tc-1' })], thinkingBlocks: PRIMARY })])
    expect(turns(0)[0].thinkingBlocks).toBe(PRIMARY)
    expect(turns(1).map((m) => m.thinkingBlocks)).toEqual([PRIMARY, SECOND])
    expect(turns(2).map((m) => m.thinkingBlocks)).toEqual([PRIMARY, SECOND, undefined])
    // The turn state holds the last response's blocks (none) beside its raw response.
    expect(streaming.rawResponse).toEqual({ id: 'raw-4' })
    expect(streaming.thinkingBlocks).toBeUndefined()
  })
})

// The `response` argument is model-written JSON, not always a string (L248).
describe('native-tool-loop.service — a final answer that is not text', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    streamMessageCalls.length = 0
    nextStreamMessageScripts = []
    nextStreamMessageBehaviours = []
    mockDetectToolCalls.mockReset().mockReturnValue([])
    mockProcessToolCalls.mockReset()
  })

  const agentMode = { enabled: true, maxTurns: 5, enabledSource: 'chat', flavor: 'research' }
  const submit = (response: unknown) => [{ name: 'submit_final_response', arguments: { response }, callId: 'tc-s' }]

  async function submitAfterWork(response: unknown) {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: { path: 'a.md' }, callId: 'tc-1' }])
      .mockReturnValueOnce(submit(response))
    mockProcessToolCalls.mockResolvedValueOnce({
      toolMessages: [{ toolName: 'doc_open_file', content: 'opened', callId: 'tc-1', success: true }],
      generatedImagePaths: [],
    })
    nextStreamMessageScripts = [[{ content: 'Done.' }, { done: true, rawResponse: { id: 'raw-2' } }]]
    const opts = makeBaseOpts({ agentMode })
    await runNativeToolLoop(opts as any)
    return opts.streaming.fullResponse
  }

  it('writes an object out as JSON after real tool work', async () => {
    const text = await submitAfterWork({ summary: 'Two ships' })
    expect(typeof text).toBe('string')
    expect(JSON.parse(text)).toEqual({ summary: 'Two ships' })
  })

  it('keeps the prose when the answer is a number', async () => {
    expect(await submitAfterWork(42)).toBe('Done.')
  })

  it('writes an object out as JSON on the forced final pass', async () => {
    mockDetectToolCalls
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: {}, callId: 'tc-1' }])
      .mockReturnValueOnce([{ name: 'doc_open_file', arguments: {}, callId: 'tc-2' }])
      .mockReturnValueOnce(submit({ summary: 'Two ships' }))
    mockProcessToolCalls.mockResolvedValueOnce({ toolMessages: [], generatedImagePaths: [] })
    nextStreamMessageScripts = [
      [{ done: true, rawResponse: { id: 'raw-2' } }],
      [{ content: 'Prose.' }, { done: true, rawResponse: { id: 'raw-3' } }],
    ]
    const opts = makeBaseOpts({ agentMode: { ...agentMode, maxTurns: 1 } })
    await runNativeToolLoop(opts as any)
    expect(JSON.parse(opts.streaming.fullResponse)).toEqual({ summary: 'Two ships' })
  })
})
