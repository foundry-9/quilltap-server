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
