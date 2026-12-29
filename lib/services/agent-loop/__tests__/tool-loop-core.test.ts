/**
 * Unit tests for the shared per-turn tool-loop core (`runToolLoopCore`), the
 * loop under both the console engine and `runOneShotToolLoop`: the stuck-loop
 * tracker, the tool mode, and the hooks each caller hangs its own behaviour on
 * (streaming, persistence, the submit_final_response answer, aborts).
 */

import {
  StuckLoopTracker,
  appendAgentModeInstructions,
  buildLoopToolModeInstructions,
  resolveLoopUsesTextBlockTools,
  runToolLoopCore,
  type ToolLoopCoreOptions,
} from '../tool-loop-core'

jest.mock('@/lib/services/chat-message/streaming.service', () => ({
  streamMessage: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  processToolCalls: jest.fn(),
  detectToolCallsInResponse: jest.fn(),
}))
jest.mock('@/lib/services/chat-message/pseudo-tool.service', () => ({
  buildNativeToolSystemInstructions: jest.fn(() => 'NATIVE'),
  checkShouldUseTextBlockTools: jest.fn((_native: boolean, mode: string) => mode === 'text-block'),
  buildTextBlockSystemInstructions: jest.fn(() => 'TEXTBLOCK'),
  parseTextBlocksFromResponse: jest.fn(() => []),
  stripTextBlockMarkersFromResponse: jest.fn((s: string) => s),
}))
jest.mock('@/lib/tools', () => ({
  hasTextBlockMarkers: jest.fn(() => false),
}))
jest.mock('@/lib/services/chat-message/agent-mode-resolver.service', () => ({
  buildAgentModeInstructions: jest.fn(() => 'AGENT'),
  buildForceFinalMessage: jest.fn(() => 'FORCE FINAL'),
  extractSubmitFinalResponseFromText: jest.fn((s: string) => s),
}))

import { streamMessage } from '@/lib/services/chat-message/streaming.service'
import { processToolCalls, detectToolCallsInResponse } from '@/lib/services/chat-message/tool-execution.service'
import type { ThreadedMessage } from '@/lib/services/chat-message/tool-call-threading'
import { wordlessAssistantTurns } from '@/__tests__/helpers/wordless-assistant-turns'

const PROFILE = { id: 'p1', provider: 'anthropic', modelName: 'm' } as never

function baseOpts(overrides: Partial<ToolLoopCoreOptions> = {}): ToolLoopCoreOptions {
  return {
    messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'Q' }],
    connectionProfile: PROFILE,
    apiKey: 'k',
    userId: 'u1',
    chatId: 'c1',
    tools: [{ function: { name: 'run_sql' } }],
    modelSupportsNativeTools: true,
    useTextBlockTools: false,
    useNativeWebSearch: false,
    maxAgentTurns: 10,
    agentKind: 'research',
    researchGuard: null,
    stuckNudge: 'STUCK',
    toolContext: () => ({ chatId: 'c1', userId: 'u1' }) as never,
    controller: { enqueue: jest.fn() },
    encoder: new TextEncoder(),
    logLabel: 'test',
    ...overrides,
  }
}

const TOOL_CALL = [{ name: 'run_sql', arguments: { sql: 'select 1' }, callId: 'c1' }]

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(detectToolCallsInResponse).mockReturnValue([])
  jest.mocked(processToolCalls).mockResolvedValue({ toolMessages: [], generatedImagePaths: [] } as never)
  jest.mocked(streamMessage).mockImplementation(async function* () {
    yield { content: 'Answer.' }
    yield { done: true, rawResponse: {}, usage: { promptTokens: 3, completionTokens: 4, totalTokens: 7 } }
  } as never)
})

describe('StuckLoopTracker', () => {
  it('reads a repeated (normalized) call signature as stuck on the third time', () => {
    const tracker = new StuckLoopTracker()
    expect(tracker.check([{ name: 't', arguments: { q: 'A  b' } }]).stuck).toBe(false)
    expect(tracker.check([{ name: 't', arguments: { q: 'a b' } }]).stuck).toBe(false)
    expect(tracker.check([{ name: 't', arguments: { q: ' a B ' } }])).toEqual({ stuck: true, duplicateCount: 2, staleIterations: 0 })
  })

  it('reads steps that surface nothing new as stuck, and reminds the last result', () => {
    const tracker = new StuckLoopTracker()
    expect(tracker.dataReminder()).toBe('')
    tracker.recordResults([{ toolName: 't', success: true, content: 'rows' }])
    tracker.recordResults([{ toolName: 't', success: true, content: 'rows' }])
    tracker.recordResults([{ toolName: 't', success: true, content: 'rows' }])
    expect(tracker.check([{ name: 't', arguments: { q: 'new' } }])).toEqual({ stuck: true, duplicateCount: 0, staleIterations: 2 })
    expect(tracker.dataReminder()).toContain('rows')
  })
})

describe('tool mode and instructions', () => {
  it('downgrades simple-json to text-block', () => {
    expect(resolveLoopUsesTextBlockTools({ pseudoToolMode: 'simple-json' } as never, true)).toBe(true)
    expect(resolveLoopUsesTextBlockTools({ pseudoToolMode: 'native' } as never, true)).toBe(false)
  })

  it('reads text-block options only in text-block mode, and none with no tools', () => {
    const options = jest.fn(() => ({}) as never)
    expect(buildLoopToolModeInstructions({ useTextBlockTools: false, toolCount: 2, textBlockOptions: options })).toBe('NATIVE')
    expect(options).not.toHaveBeenCalled()
    expect(buildLoopToolModeInstructions({ useTextBlockTools: true, toolCount: 2, textBlockOptions: options })).toBe('TEXTBLOCK')
    expect(options).toHaveBeenCalledTimes(1)
    expect(buildLoopToolModeInstructions({ useTextBlockTools: true, toolCount: 0, textBlockOptions: options })).toBe('')
    expect(appendAgentModeInstructions('', 5, 'research')).toBe('AGENT')
    expect(appendAgentModeInstructions('NATIVE', 5, 'research')).toBe('NATIVE\n\nAGENT')
  })
})

describe('runToolLoopCore', () => {
  it('answers without tools, streaming content and summing usage', async () => {
    const onContent = jest.fn()
    const result = await runToolLoopCore(baseOpts({ hooks: { onContent } }))
    expect(result).toEqual({
      kind: 'done',
      response: 'Answer.',
      turns: 1,
      toolsExecuted: 0,
      usage: { promptTokens: 3, completionTokens: 4, totalTokens: 7 },
      lastToolResultText: '',
      finishReason: null,
      endedWithoutReason: false,
    })
    expect(onContent).toHaveBeenCalledWith('Answer.')
  })

  it('runs a tool step through the hooks in order, with a fresh tool context per step', async () => {
    jest
      .mocked(streamMessage)
      .mockImplementationOnce(async function* () {
        yield { done: true, rawResponse: { tool: true } }
      } as never)
    jest.mocked(detectToolCallsInResponse).mockReturnValueOnce(TOOL_CALL as never)
    jest.mocked(processToolCalls).mockResolvedValueOnce({
      toolMessages: [{ toolName: 'run_sql', success: true, content: 'rows', callId: 'c1' }],
      generatedImagePaths: [],
    } as never)
    const order: string[] = []
    const toolContext = jest.fn(() => {
      order.push('context')
      return { chatId: 'c1' } as never
    })
    const messages: ThreadedMessage[] = [{ role: 'system', content: 'SYS' }]
    const result = await runToolLoopCore(baseOpts({
      messages,
      toolContext,
      hooks: {
        beforeToolStep: async ({ turn, toolCalls }) => {
          order.push(`before:${turn}:${toolCalls.length}`)
        },
        afterToolResults: async (r) => {
          order.push(`after:${r.toolMessages.length}`)
        },
      },
    }))

    expect(order).toEqual(['before:1:1', 'context', 'after:1'])
    expect(result).toMatchObject({ kind: 'done', response: 'Answer.', turns: 2, toolsExecuted: 1, lastToolResultText: 'rows' })
    // The assistant tool-call turn and its result are threaded for the next call.
    expect(messages.some((m) => m.role === 'assistant' && m.toolCalls?.length === 1)).toBe(true)
  })

  it('unwraps submit_final_response and reports a different answer through the hook', async () => {
    jest.mocked(detectToolCallsInResponse).mockReturnValueOnce(
      [{ name: 'submit_final_response', arguments: { response: 'Final.' } }] as never,
    )
    const onSubmitFinalContent = jest.fn()
    const result = await runToolLoopCore(baseOpts({ hooks: { onSubmitFinalContent } }))
    expect(result).toMatchObject({ kind: 'done', response: 'Final.', turns: 1 })
    expect(onSubmitFinalContent).toHaveBeenCalledWith('Final.')
    expect(processToolCalls).not.toHaveBeenCalled()
  })

  it('runs tool calls sent beside submit_final_response before finishing (#453)', async () => {
    jest.mocked(detectToolCallsInResponse).mockReturnValueOnce(
      [...TOOL_CALL, { name: 'submit_final_response', arguments: { response: 'Final.' } }] as never,
    )
    jest.mocked(processToolCalls).mockResolvedValueOnce(
      { toolMessages: [{ toolName: 'run_sql', success: true, content: 'rows' }], generatedImagePaths: [] } as never,
    )
    const beforeToolStep = jest.fn()
    const afterToolResults = jest.fn()
    const result = await runToolLoopCore(baseOpts({ hooks: { beforeToolStep, afterToolResults } }))
    expect(result).toMatchObject({ kind: 'done', response: 'Final.', turns: 1, toolsExecuted: 1 })
    expect(processToolCalls).toHaveBeenCalledTimes(1)
    expect(jest.mocked(processToolCalls).mock.calls[0][0]).toEqual(TOOL_CALL)
    expect(afterToolResults).toHaveBeenCalledTimes(1)
    expect(beforeToolStep).not.toHaveBeenCalled()
    expect(streamMessage).toHaveBeenCalledTimes(1)
  })

  it('threads the stuck nudge with the data reminder when the guard fires', async () => {
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { done: true, rawResponse: { tool: true } }
    } as never)
    jest.mocked(detectToolCallsInResponse).mockReturnValue(TOOL_CALL as never)
    jest.mocked(processToolCalls).mockResolvedValue({
      toolMessages: [{ toolName: 'run_sql', success: true, content: 'same rows', callId: 'c1' }],
      generatedImagePaths: [],
    } as never)
    const onStuck = jest.fn()
    const messages: ThreadedMessage[] = [{ role: 'system', content: 'SYS' }]
    const result = await runToolLoopCore(baseOpts({ messages, maxAgentTurns: 6, hooks: { onStuck } }))

    expect(onStuck).toHaveBeenCalled()
    expect(onStuck.mock.calls[0][0]).toMatchObject({ turn: 3, duplicateCount: 3 })
    expect(messages.some((m) => m.role === 'user' && m.content.startsWith('STUCK') && m.content.includes('same rows'))).toBe(true)
    expect(messages.some((m) => m.content === 'FORCE FINAL')).toBe(true)
    // The repeat came without a word, and a provider refuses an empty message (L412).
    expect(wordlessAssistantTurns(messages)).toEqual([])
    expect(result).toMatchObject({ kind: 'done', response: '', turns: 6, lastToolResultText: 'same rows' })
  })

  it('stops on an abort between turns and mid-stream', async () => {
    const before = new AbortController()
    before.abort()
    expect(await runToolLoopCore(baseOpts({ signal: before.signal }))).toEqual({ kind: 'aborted', phase: 'between-turns', turns: 0 })

    const during = new AbortController()
    jest.mocked(streamMessage).mockImplementationOnce(async function* () {
      during.abort()
      yield { content: 'partial' }
    } as never)
    expect(await runToolLoopCore(baseOpts({ signal: during.signal }))).toEqual({ kind: 'aborted', phase: 'mid-stream', turns: 1 })
  })
})

describe('runToolLoopCore — an answer with no finish reason (#1107)', () => {
  it.each([
    ['OPENROUTER', null, true],
    ['LLAMA_CPP', null, true],
    ['OPENROUTER', 'stop', false],
    ['OPENROUTER', 'length', false],
    ['OPENAI_COMPATIBLE', null, false],
  ])('%s ending with %s: endedWithoutReason is %s', async (provider, finish_reason, expected) => {
    jest.mocked(streamMessage).mockImplementation(async function* () {
      yield { content: 'The ledger reads the' }
      yield { done: true, rawResponse: { choices: [{ finish_reason }] } }
    } as never)
    const result = await runToolLoopCore(baseOpts({ connectionProfile: { id: 'p1', provider, modelName: 'm' } as never }))
    expect(result).toMatchObject({ kind: 'done', response: 'The ledger reads the', finishReason: finish_reason, endedWithoutReason: expected })
  })
})

describe('runToolLoopCore — thinking blocks (#548)', () => {
  const FIRST = [
    { type: 'thinking', thinking: 'Query the ledger.', signature: 'sig-1' },
    { type: 'redacted_thinking', data: 'opaque-1' },
  ]
  const SECOND = [
    { type: 'redacted_thinking', data: 'opaque-2' },
    { type: 'thinking', thinking: 'Once more, by date.', signature: 'sig-2' },
  ]

  it('hands each response\'s blocks back, unchanged and in order, on its own tool-call turn of the requests that follow', async () => {
    const sent: ThreadedMessage[][] = []
    const responses: Array<Array<Record<string, unknown>>> = [
      [{ done: true, rawResponse: { step: 1 }, thinkingBlocks: FIRST }],
      [{ done: true, rawResponse: { step: 2 }, thinkingBlocks: SECOND }],
      // A tool call whose response carried no blocks: none, not the last ones.
      [{ done: true, rawResponse: { step: 3 } }],
      [{ content: 'Answer.' }, { done: true, rawResponse: {} }],
    ]
    let call = 0
    jest.mocked(streamMessage).mockImplementation(async function* (opts: { messages: ThreadedMessage[] }) {
      // The slate is mutated in place after the call: keep what was sent.
      sent.push(JSON.parse(JSON.stringify(opts.messages)))
      for (const chunk of responses[call++]) yield chunk
    } as never)
    jest.mocked(detectToolCallsInResponse).mockImplementation(((raw: { step?: number } | null) =>
      raw?.step ? [{ name: 'run_sql', arguments: { sql: `q${raw.step}` }, callId: `c${raw.step}` }] : []) as never)
    jest.mocked(processToolCalls).mockImplementation((async (calls: Array<{ name: string; callId: string }>) => ({
      toolMessages: calls.map((c) => ({ toolName: c.name, success: true, content: `rows ${c.callId}`, callId: c.callId })),
      generatedImagePaths: [],
    })) as never)
    const beforeToolStep = jest.fn()

    const result = await runToolLoopCore(baseOpts({ hooks: { beforeToolStep } }))

    expect(result).toMatchObject({ kind: 'done', response: 'Answer.', turns: 4, toolsExecuted: 3 })
    const assistantTurns = (messages: ThreadedMessage[]) => messages.filter((m) => m.role === 'assistant')
    expect(sent[0].some((m) => 'thinkingBlocks' in m)).toBe(false)
    expect(assistantTurns(sent[1])).toEqual([
      expect.objectContaining({ toolCalls: [expect.objectContaining({ id: 'c1' })], thinkingBlocks: FIRST }),
    ])
    expect(assistantTurns(sent[2]).map((m) => m.thinkingBlocks)).toEqual([FIRST, SECOND])
    expect(assistantTurns(sent[3]).map((m) => m.thinkingBlocks)).toEqual([FIRST, SECOND, undefined])
    // The blocks never reach a tool result, nor the hook a caller persists through.
    for (const request of sent) {
      expect(request.filter((m) => m.role !== 'assistant').some((m) => 'thinkingBlocks' in m)).toBe(false)
    }
    expect(beforeToolStep).toHaveBeenCalledTimes(3)
    for (const [step] of beforeToolStep.mock.calls) {
      expect(JSON.stringify(step)).not.toMatch(/opaque|sig-/)
    }
  })
})

describe('runToolLoopCore — a reply cut off at the output limit (#1082)', () => {
  const WHOLE = { id: 'call-whole', type: 'function', function: { name: 'run_sql', arguments: '{"sql":"select 1"}' } }
  const HALF = { id: 'call-half', type: 'function', function: { name: 'doc_write_file', arguments: '{"path":"notes.md","content":"Once' } }
  const HALF_SUBMIT = { id: 'call-submit', type: 'function', function: { name: 'submit_final_response', arguments: '{"response":"The ans' } }
  const WHOLE_READ = { name: 'run_sql', arguments: { sql: 'select 1' }, callId: 'call-whole' }
  const cutOff = (...toolCalls: unknown[]) => ({ choices: [{ finish_reason: 'length', message: { tool_calls: toolCalls } }] })

  /** One reply per entry; `calls` is what the provider's parser reads from it. */
  function replies(...list: Array<{ text?: string; raw: unknown; calls?: unknown[] }>): void {
    for (const { text, raw, calls } of list) {
      jest.mocked(streamMessage).mockImplementationOnce(async function* () {
        if (text) yield { content: text }
        yield { done: true, rawResponse: raw }
      } as never)
      jest.mocked(detectToolCallsInResponse).mockReturnValueOnce((calls ?? []) as never)
    }
  }

  const toolRows = (messages: ThreadedMessage[]) => messages.filter((m) => m.role === 'tool')

  it('runs neither the whole call nor the half-written one, tells the model, and asks again', async () => {
    replies({ text: 'Two things.', raw: cutOff(WHOLE, HALF), calls: [WHOLE_READ] })
    const beforeToolStep = jest.fn()
    const afterToolResults = jest.fn()
    const opts = baseOpts({ hooks: { beforeToolStep, afterToolResults } })

    const result = await runToolLoopCore(opts)

    expect(processToolCalls).not.toHaveBeenCalled()
    expect(streamMessage).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ kind: 'done', response: 'Answer.', turns: 2, toolsExecuted: 0, lastToolResultText: '' })
    const rows = toolRows(opts.messages)
    expect(rows.map((m) => m.toolCallId)).toEqual(['call-whole', 'call-half'])
    for (const row of rows) expect(row.content).toContain('cut off')
    expect(opts.messages.find((m) => m.role === 'assistant')?.toolCalls?.map((c) => c.id)).toEqual(['call-whole', 'call-half'])
    expect(beforeToolStep).toHaveBeenCalledTimes(1)
    expect(beforeToolStep.mock.calls[0][0]).toMatchObject({ turn: 1, response: 'Two things.' })
    expect(afterToolResults).toHaveBeenCalledTimes(1)
    expect(afterToolResults.mock.calls[0][0].toolMessages.map((m: { success: boolean }) => m.success)).toEqual([false, false])
  })

  it('asks again when the half-written call is the only one', async () => {
    replies({ raw: cutOff(HALF) })
    const opts = baseOpts()
    const result = await runToolLoopCore(opts)
    expect(processToolCalls).not.toHaveBeenCalled()
    expect(result).toMatchObject({ response: 'Answer.', turns: 2, toolsExecuted: 0 })
    expect(toolRows(opts.messages).map((m) => m.toolCallId)).toEqual(['call-half'])
  })

  it('does not run an Anthropic call left with empty arguments', async () => {
    replies({
      raw: { stop_reason: 'max_tokens', content: [{ type: 'tool_use', id: 'toolu-1', name: 'doc_write_file', input: {} }] },
      calls: [{ name: 'doc_write_file', arguments: {}, callId: 'toolu-1' }],
    })
    const opts = baseOpts()
    const result = await runToolLoopCore(opts)
    expect(processToolCalls).not.toHaveBeenCalled()
    expect(result).toMatchObject({ response: 'Answer.', turns: 2 })
    expect(toolRows(opts.messages)[0]).toMatchObject({ toolCallId: 'toolu-1', content: expect.stringContaining('cut off') })
  })

  it('does not take a cut-off submit_final_response as the answer while turns remain, nor run the calls beside it', async () => {
    replies({ text: 'Nearly.', raw: cutOff(WHOLE, HALF_SUBMIT), calls: [WHOLE_READ] })
    const onSubmitFinalContent = jest.fn()
    const result = await runToolLoopCore(baseOpts({ hooks: { onSubmitFinalContent } }))
    expect(processToolCalls).not.toHaveBeenCalled()
    expect(onSubmitFinalContent).not.toHaveBeenCalled()
    expect(result).toMatchObject({ response: 'Answer.', turns: 2 })
  })

  it('asks a provider that filters every reply with a call twice in all, and ends with the prose (L411)', async () => {
    const filtered = { choices: [{ finish_reason: 'content_filter', message: { tool_calls: [WHOLE] } }] }
    replies(...Array.from({ length: 4 }, () => ({ text: 'As far as I got.', raw: filtered, calls: [WHOLE_READ] })))
    const afterToolResults = jest.fn()
    const result = await runToolLoopCore(baseOpts({ hooks: { afterToolResults } }))
    jest.mocked(streamMessage).mockReset()
    jest.mocked(detectToolCallsInResponse).mockReset()
    expect(processToolCalls).not.toHaveBeenCalled()
    expect(afterToolResults).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ response: 'As far as I got.', turns: 2, toolsExecuted: 0, finishReason: 'content_filter' })
  })

  it('does not read repeated cut-offs as a stuck loop', async () => {
    replies({ raw: cutOff(HALF) }, { raw: cutOff(HALF) }, { raw: cutOff(HALF) }, { raw: cutOff(HALF) })
    const onStuck = jest.fn()
    const result = await runToolLoopCore(baseOpts({ hooks: { onStuck } }))
    expect(onStuck).not.toHaveBeenCalled()
    expect(result).toMatchObject({ response: 'Answer.', turns: 5 })
  })

  it('runs nothing on the last turn, and ends with the prose and the finish reason', async () => {
    replies({ text: 'As far as I got.', raw: cutOff(WHOLE, HALF_SUBMIT), calls: [WHOLE_READ] })
    const afterToolResults = jest.fn()
    const result = await runToolLoopCore(baseOpts({ maxAgentTurns: 1, hooks: { afterToolResults } }))
    expect(processToolCalls).not.toHaveBeenCalled()
    expect(afterToolResults).not.toHaveBeenCalled()
    expect(streamMessage).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ response: 'As far as I got.', turns: 1, toolsExecuted: 0, finishReason: 'length' })
  })

  describe('a final answer written as a text block, cut off inside it (L376)', () => {
    const CUT_ANSWER = { text: 'Here it is. [[submit_final_response response="The answer is', raw: cutOff() }
    const inTextBlocks = { modelSupportsNativeTools: false, useTextBlockTools: true }
    // Text-block mode never reads native calls, so the ones queued are left.
    afterEach(() => { jest.mocked(detectToolCallsInResponse).mockReset() })

    it('is the answer, as far as it got, on the last turn', async () => {
      replies(CUT_ANSWER)
      const onSubmitFinalContent = jest.fn()
      const result = await runToolLoopCore(baseOpts({ ...inTextBlocks, maxAgentTurns: 1, hooks: { onSubmitFinalContent } }))
      expect(result).toMatchObject({ response: 'The answer is', turns: 1, toolsExecuted: 0, finishReason: 'length' })
      expect(onSubmitFinalContent).toHaveBeenCalledWith('The answer is')
      expect(processToolCalls).not.toHaveBeenCalled()
    })

    // A few words of a submission do not push out the answer already written.
    it.each([
      ['with the words after it', 'In sho', (prose: string) => `${prose}\n\nIn sho`],
      ['alone, when the words only begin it again', 'The mi', (prose: string) => prose],
    ])('keeps prose longer than the part that came, %s', async (_label, part, kept) => {
      const prose = 'The mill stands where the two rivers meet. '.repeat(20).trim()
      replies({ text: `${prose} [[submit_final_response response="${part}`, raw: cutOff() })
      const result = await runToolLoopCore(baseOpts({ ...inTextBlocks, maxAgentTurns: 1 }))
      expect(result).toMatchObject({ response: kept(prose), turns: 1, finishReason: 'length' })
    })

    it('is refused while a turn is left', async () => {
      replies(CUT_ANSWER)
      const onSubmitFinalContent = jest.fn()
      const opts = baseOpts({ ...inTextBlocks, hooks: { onSubmitFinalContent } })
      const result = await runToolLoopCore(opts)
      expect(result).toMatchObject({ response: 'Answer.', turns: 2 })
      expect(onSubmitFinalContent).not.toHaveBeenCalled()
      expect(opts.messages.some((m) => m.content.includes('NOT executed'))).toBe(true)
    })
  })

  // A reply that finished, with a call whose arguments are not valid JSON (L327).
  describe('arguments that cannot be read, in a reply that finished', () => {
    const finished = (...toolCalls: unknown[]) => ({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: toolCalls } }] })

    it('hands the marked call on beside the whole one, and goes round again', async () => {
      replies({ raw: finished(WHOLE, HALF), calls: [WHOLE_READ] })
      const result = await runToolLoopCore(baseOpts())
      expect(jest.mocked(processToolCalls).mock.calls[0][0]).toEqual([
        WHOLE_READ,
        { name: 'doc_write_file', arguments: {}, callId: 'call-half', argumentsUnreadable: true },
      ])
      expect(result).toMatchObject({ response: 'Answer.', turns: 2, toolsExecuted: 1 })
    })

    it('does not take such a submit_final_response as the answer, nor repeated ones for a stuck loop', async () => {
      const again = { text: 'Nearly.', raw: finished(HALF_SUBMIT) }
      replies(again, again, again, again)
      const onStuck = jest.fn()
      const result = await runToolLoopCore(baseOpts({ hooks: { onStuck } }))
      expect(onStuck).not.toHaveBeenCalled()
      expect(result).toMatchObject({ response: 'Answer.', turns: 5, toolsExecuted: 0 })
    })

    it('keeps the prose when the last turn ends with one', async () => {
      replies({ text: 'As far as I got.', raw: finished(HALF_SUBMIT) })
      const result = await runToolLoopCore(baseOpts({ maxAgentTurns: 1 }))
      expect(processToolCalls).not.toHaveBeenCalled()
      expect(result).toMatchObject({ response: 'As far as I got.', turns: 1 })
    })
  })

  it('sends no empty message after a call that Gemini garbled without a word (L412)', async () => {
    replies({ raw: { candidates: [{ content: { parts: [] }, finishReason: 'MALFORMED_FUNCTION_CALL' }] } })
    jest.mocked(processToolCalls).mockResolvedValueOnce({
      toolMessages: [{ toolName: 'unreadable_call', success: false, content: 'it was NOT executed', rejected: 'unreadable' }],
      generatedImagePaths: [],
    } as never)
    const opts = baseOpts()
    const result = await runToolLoopCore(opts)
    expect(result).toMatchObject({ response: 'Answer.', turns: 2 })
    expect(opts.messages.at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('it was NOT executed') })
    expect(wordlessAssistantTurns(opts.messages)).toEqual([])
  })

  it('asks again when a content filter ended the reply mid-call (L325)', async () => {
    replies({ raw: { choices: [{ finish_reason: 'content_filter', message: { tool_calls: [WHOLE, HALF] } }] }, calls: [WHOLE_READ] })
    const opts = baseOpts()
    await runToolLoopCore(opts)
    expect(processToolCalls).not.toHaveBeenCalled()
    const rows = toolRows(opts.messages)
    expect(rows).toHaveLength(2)
    for (const row of rows) expect(row.content).toContain('content filter')
  })

  it('leaves a cut-off reply that asked for no tool as an ordinary ending', async () => {
    replies({ text: 'A long tale', raw: cutOff() })
    const result = await runToolLoopCore(baseOpts())
    expect(result).toMatchObject({ response: 'A long tale', turns: 1, finishReason: 'length' })
  })
})
