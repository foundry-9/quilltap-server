/**
 * The consoles and the one-shot runs in Text-block mode: no call runs from a
 * reply that was cut off, a block that closed before the cut included, and the
 * open marker does not reach the answer. The parser is the real one.
 */

import { runToolLoopCore, type ToolLoopCoreOptions } from '@/lib/services/agent-loop/tool-loop-core'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'
import { processToolCalls } from '@/lib/services/chat-message/tool-execution.service'

jest.mock('@/lib/services/chat-message/streaming.service', () => ({ streamMessage: jest.fn() }))
jest.mock('@/lib/services/chat-message/tool-execution.service', () => ({
  processToolCalls: jest.fn(),
  detectToolCallsInResponse: jest.fn(() => []),
}))

const ended = (finish_reason: string | null) => ({ choices: [{ finish_reason }] })

function reply(text: string, raw: unknown): void {
  jest.mocked(streamMessage).mockImplementationOnce(async function* () {
    yield { content: text }
    yield { done: true, rawResponse: raw }
  } as never)
}

function opts(overrides: Partial<ToolLoopCoreOptions> = {}): ToolLoopCoreOptions {
  return {
    messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'Q' }],
    connectionProfile: { id: 'p1', provider: 'OPENAI_COMPATIBLE', modelName: 'm' } as never,
    apiKey: 'k',
    userId: 'u1',
    chatId: 'c1',
    tools: [],
    modelSupportsNativeTools: false,
    useTextBlockTools: true,
    useNativeWebSearch: false,
    maxAgentTurns: 4,
    agentKind: 'research',
    researchGuard: null,
    stuckNudge: 'STUCK',
    toolContext: () => ({}) as never,
    controller: { enqueue: jest.fn() },
    encoder: new TextEncoder(),
    logLabel: 'test',
    ...overrides,
  }
}

beforeEach(() => {
  jest.resetAllMocks()
  jest.mocked(processToolCalls).mockResolvedValue({
    toolMessages: [{ toolName: 'search', success: true, content: 'rows' }],
    generatedImagePaths: [],
  } as never)
})

const CUT = 'Looking. [[search]]harbor[[/search]] [[create_note title="Dock"]]The tide is'

describe('runToolLoopCore in Text-block mode', () => {
  it('runs no call of a cut-off reply, tells the model, and asks again', async () => {
    reply(CUT, ended('length'))
    reply('The harbor is east.', ended('stop'))
    const options = opts()
    const result = await runToolLoopCore(options)

    expect(processToolCalls).not.toHaveBeenCalled()
    expect(result).toMatchObject({ kind: 'done', response: 'The harbor is east.', turns: 2, toolsExecuted: 0 })
    const rejected = options.messages.filter((m) => m.content.includes('NOT executed'))
    expect(rejected.map((m) => m.content.split('\n')[0])).toEqual([
      expect.stringContaining('search'),
      expect.stringContaining('create_note'),
    ])
    expect(options.messages.find((m) => m.role === 'assistant')?.content).toBe('Looking.')
  })

  it('ends on the prose alone when the last turn is cut off mid-marker', async () => {
    reply('As far as I got. [[create_note title="Do', ended('length'))
    const result = await runToolLoopCore(opts({ maxAgentTurns: 1 }))
    expect(processToolCalls).not.toHaveBeenCalled()
    expect(result).toMatchObject({ response: 'As far as I got.', turns: 1, finishReason: 'length' })
  })

  it('runs the calls of a finished reply', async () => {
    reply('Looking. [[search]]harbor[[/search]]', ended(null))
    reply('East.', ended('stop'))
    const result = await runToolLoopCore(opts())
    expect(processToolCalls).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({ response: 'East.', toolsExecuted: 1 })
  })
})
