/**
 * `processToolCalls` runs a response's read-only tool calls together, capped
 * by `chatParallelCalls.maxParallelCalls`, and everything else alone in the
 * model's order. Whatever order calls finish in, results come back in call
 * order and every `toolResult` frame carries its call's position.
 */

import { processToolCalls } from '@/lib/services/chat-message/tool-execution.service'
import { executeToolCallWithContext, type ToolExecutionContext } from '@/lib/chat/tool-executor'
import { getChatParallelCallsSettings } from '@/lib/instance-settings'
import { readError } from '@/__tests__/helpers/sqlite-fault'
import { parseFrame } from '@/lib/chat/stream-frames'
import { applyToolCallFrame, EMPTY_AGENT_TOOL_CALL_STATE } from '@/lib/chat/tool-call-fold'
import { runWithTurnControl, stopActiveTurns } from '@/lib/chat/turn-control'
import { runStoppable } from '@/lib/process/stoppable-runs'

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: jest.fn(() => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() })),
  createLogger: jest.fn(() => ({ info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() })),
}))
jest.mock('@/lib/chat/tool-executor', () => ({
  executeToolCallWithContext: jest.fn(),
  detectToolCalls: jest.fn(),
}))
jest.mock('@/lib/instance-settings', () => ({
  getChatParallelCallsSettings: jest.fn(),
}))

const mockExecute = jest.mocked(executeToolCallWithContext)
const mockSettings = jest.mocked(getChatParallelCallsSettings)

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const context = { chatId: 'chat-1', userId: 'user-1' } as ToolExecutionContext
const tick = () => new Promise<void>((resolve) => setImmediate(resolve))

/** A stream sink that keeps the frames written to it, decoded. */
function sink() {
  const frames: Array<NonNullable<ReturnType<typeof parseFrame>>> = []
  return {
    frames,
    controller: {
      enqueue: (data: Uint8Array) => {
        for (const line of decoder.decode(data).split('\n')) {
          if (!line.startsWith('data: ')) continue
          const frame = parseFrame(line.slice('data: '.length))
          if (frame) frames.push(frame)
        }
      },
    },
  }
}

/**
 * An executor whose calls stay in flight until released by name, recording
 * when each starts and how many were in flight at once.
 */
function heldExecutor() {
  const releases = new Map<string, () => void>()
  const started: string[] = []
  let active = 0
  let peak = 0
  mockExecute.mockImplementation(async (toolCall) => {
    const key = `${toolCall.name}:${String(toolCall.arguments.q ?? '')}`
    started.push(key)
    active++
    peak = Math.max(peak, active)
    await new Promise<void>((resolve) => releases.set(key, resolve))
    active--
    return { toolName: toolCall.name, success: true, result: { answer: key } } as never
  })
  return {
    started,
    peak: () => peak,
    release: (key: string) => releases.get(key)?.(),
  }
}

beforeEach(() => {
  jest.clearAllMocks()
  mockSettings.mockResolvedValue({ maxParallelCalls: 4 })
})

describe('processToolCalls — calls that only read run together', () => {
  it('starts every read of the response before any has answered', async () => {
    const exec = heldExecutor()
    const { controller } = sink()
    const run = processToolCalls(
      [
        { name: 'search_web', arguments: { q: 'a' }, callId: 'c1' },
        { name: 'search_web', arguments: { q: 'b' }, callId: 'c2' },
        { name: 'doc_read_file', arguments: { q: 'c' }, callId: 'c3' },
      ],
      context, controller, encoder,
    )
    await tick()
    expect(exec.started).toEqual(['search_web:a', 'search_web:b', 'doc_read_file:c'])

    exec.release('doc_read_file:c')
    exec.release('search_web:b')
    exec.release('search_web:a')
    const result = await run
    expect(exec.peak()).toBe(3)
    // Finished c, b, a — reported a, b, c.
    expect(result.toolMessages.map(m => m.callId)).toEqual(['c1', 'c2', 'c3'])
    expect(result.toolMessages.map(m => JSON.parse(m.content).answer)).toEqual([
      'search_web:a', 'search_web:b', 'doc_read_file:c',
    ])
  })

  it('keeps no more in flight than the setting allows', async () => {
    mockSettings.mockResolvedValue({ maxParallelCalls: 2 })
    const exec = heldExecutor()
    const { controller } = sink()
    const run = processToolCalls(
      ['a', 'b', 'c', 'd'].map(q => ({ name: 'search_web', arguments: { q } })),
      context, controller, encoder,
    )
    await tick()
    expect(exec.started).toEqual(['search_web:a', 'search_web:b'])
    exec.release('search_web:a')
    await tick()
    expect(exec.started).toEqual(['search_web:a', 'search_web:b', 'search_web:c'])
    exec.release('search_web:b')
    exec.release('search_web:c')
    await tick()
    exec.release('search_web:d')
    await run
    expect(exec.peak()).toBe(2)
  })

  it('still runs them when the setting cannot be read (S1.P14)', async () => {
    mockSettings.mockRejectedValue(readError('instance_settings'))
    mockExecute.mockImplementation(async (toolCall) => ({ toolName: toolCall.name, success: true, result: { ok: true } }) as never)
    const { controller } = sink()
    const result = await processToolCalls(
      ['a', 'b'].map(q => ({ name: 'search_web', arguments: { q } })),
      context, controller, encoder,
    )
    expect(result.toolMessages).toHaveLength(2)
  })

  it('runs them one at a time when the setting is 1', async () => {
    mockSettings.mockResolvedValue({ maxParallelCalls: 1 })
    const exec = heldExecutor()
    const { controller } = sink()
    const run = processToolCalls(
      ['a', 'b'].map(q => ({ name: 'search_web', arguments: { q } })),
      context, controller, encoder,
    )
    await tick()
    expect(exec.started).toEqual(['search_web:a'])
    exec.release('search_web:a')
    await tick()
    expect(exec.started).toEqual(['search_web:a', 'search_web:b'])
    exec.release('search_web:b')
    await run
    expect(exec.peak()).toBe(1)
  })

  it('sends each result frame as its call finishes, tagged with the call\'s position', async () => {
    const exec = heldExecutor()
    const { controller, frames } = sink()
    const run = processToolCalls(
      [
        { name: 'search_web', arguments: { q: 'slow' } },
        { name: 'search_web', arguments: { q: 'fast' } },
      ],
      context, controller, encoder,
    )
    await tick()
    exec.release('search_web:fast')
    await tick()
    exec.release('search_web:slow')
    await run

    const results = frames.filter(f => f.kind === 'toolResult')
    expect(results.map(f => f.kind === 'toolResult' && f.index)).toEqual([1, 0])

    // The one fold every reader uses pairs each result with its own call.
    const folded = frames.reduce(applyToolCallFrame, EMPTY_AGENT_TOOL_CALL_STATE)
    expect(folded.toolCalls.map(tc => [tc.arguments.q, (tc.result as { answer: string }).answer, tc.pending])).toEqual([
      ['slow', 'search_web:slow', false],
      ['fast', 'search_web:fast', false],
    ])
  })
})

describe('processToolCalls — a call that changes anything runs alone, in order', () => {
  it('does not start a write until the reads before it have answered, nor the reads after it until it has', async () => {
    const exec = heldExecutor()
    const { controller } = sink()
    const run = processToolCalls(
      [
        { name: 'doc_read_file', arguments: { q: 'before-1' } },
        { name: 'doc_grep', arguments: { q: 'before-2' } },
        { name: 'doc_write_file', arguments: { q: 'write' } },
        { name: 'doc_read_file', arguments: { q: 'after-1' } },
        { name: 'search_web', arguments: { q: 'after-2' } },
      ],
      context, controller, encoder,
    )
    await tick()
    expect(exec.started).toEqual(['doc_read_file:before-1', 'doc_grep:before-2'])

    exec.release('doc_read_file:before-1')
    await tick()
    expect(exec.started).toHaveLength(2)
    exec.release('doc_grep:before-2')
    await tick()
    expect(exec.started).toEqual(['doc_read_file:before-1', 'doc_grep:before-2', 'doc_write_file:write'])

    exec.release('doc_write_file:write')
    await tick()
    expect(exec.started.slice(3)).toEqual(['doc_read_file:after-1', 'search_web:after-2'])
    exec.release('doc_read_file:after-1')
    exec.release('search_web:after-2')
    const result = await run
    expect(result.toolMessages.map(m => m.arguments?.q)).toEqual(['before-1', 'before-2', 'write', 'after-1', 'after-2'])
  })

  it.each(['whisper', 'ask_carina', 'rng', 'read_mail', 'doc_focus'])(
    'runs %s alone even though it changes no stored state',
    async (name) => {
      const exec = heldExecutor()
      const { controller } = sink()
      const run = processToolCalls(
        [{ name, arguments: { q: '1' } }, { name, arguments: { q: '2' } }],
        context, controller, encoder,
      )
      await tick()
      expect(exec.started).toEqual([`${name}:1`])
      exec.release(`${name}:1`)
      await tick()
      exec.release(`${name}:2`)
      await run
      expect(exec.peak()).toBe(1)
    },
  )

  it('does not read the setting when nothing in the response can run together', async () => {
    mockExecute.mockResolvedValue({ toolName: 'doc_write_file', success: true, result: {} } as never)
    const { controller } = sink()
    await processToolCalls(
      [{ name: 'doc_write_file', arguments: {} }, { name: 'search_web', arguments: {} }, { name: 'whisper', arguments: {} }],
      context, controller, encoder,
    )
    expect(mockSettings).not.toHaveBeenCalled()
  })
})

describe('processToolCalls — failures', () => {
  it('reports a failed read in its place without disturbing the others', async () => {
    mockExecute.mockImplementation(async (toolCall) => (
      toolCall.arguments.q === 'bad'
        ? { toolName: toolCall.name, success: false, result: null, error: 'no such page' }
        : { toolName: toolCall.name, success: true, result: { ok: toolCall.arguments.q } }
    ) as never)
    const { controller, frames } = sink()
    const result = await processToolCalls(
      ['good-1', 'bad', 'good-2'].map(q => ({ name: 'search_web', arguments: { q } })),
      context, controller, encoder,
    )
    expect(result.toolMessages.map(m => m.success)).toEqual([true, false, true])
    expect(result.toolMessages[1].content).toBe('Error: no such page')
    const failed = frames.find(f => f.kind === 'toolResult' && !f.success)
    expect(failed).toMatchObject({ index: 1, error: 'Error: no such page' })
  })

  it('lets every call of the step finish before rethrowing the earliest call\'s error', async () => {
    const finished: string[] = []
    mockExecute.mockImplementation(async (toolCall) => {
      const q = String(toolCall.arguments.q)
      if (q === 'throws-first') throw new Error('first')
      await tick()
      if (q === 'throws-later') throw new Error('later')
      finished.push(q)
      return { toolName: toolCall.name, success: true, result: {} } as never
    })
    const { controller } = sink()
    await expect(processToolCalls(
      ['slow', 'throws-later', 'throws-first'].map(q => ({ name: 'search_web', arguments: { q } })),
      context, controller, encoder,
    )).rejects.toThrow('later')
    expect(finished).toEqual(['slow'])
  })
})

describe('processToolCalls — a Stop halts the rest of the batch (L237)', () => {
  const NOT_RUN = 'Not run: the operator stopped the turn.'
  const writes = ['a', 'b', 'c', 'd', 'e'].map((q) => ({ name: 'doc_write_file', arguments: { q }, callId: q }))
  /** An executor whose first `held` calls wait to be released; any later one answers at once. */
  function holdFirst(held: number) {
    const started: string[] = []
    let release: () => void = () => {}
    const released = new Promise<void>((resolve) => { release = resolve })
    mockExecute.mockImplementation(async (toolCall) => {
      started.push(String(toolCall.arguments.q))
      if (started.length <= held) await released
      return { toolName: toolCall.name, success: true, result: 'ok' } as never
    })
    return { started, release }
  }
  const reads = ['a', 'b', 'c', 'd', 'e'].map((q) => ({ name: 'search_web', arguments: { q }, callId: q }))

  it('runs the call the Stop arrived in, and none of the four after it', async () => {
    const exec = holdFirst(1)
    const { controller, frames } = sink()
    const run = runWithTurnControl('chat-1', () => processToolCalls(writes, context, controller, encoder))
    await tick()
    const stopping = stopActiveTurns('chat-1')
    exec.release()
    const { toolMessages } = await run
    await stopping

    expect(exec.started).toEqual(['a'])
    // Every call is answered: providers pair each call with a result.
    expect(toolMessages.map((m) => [m.callId, m.success, m.rejected])).toEqual([
      ['a', true, undefined], ['b', false, 'stopped'], ['c', false, 'stopped'], ['d', false, 'stopped'], ['e', false, 'stopped'],
    ])
    expect(toolMessages.slice(1).map((m) => m.content)).toEqual([NOT_RUN, NOT_RUN, NOT_RUN, NOT_RUN])
    // No card is left pending.
    const fold = frames.reduce(applyToolCallFrame, EMPTY_AGENT_TOOL_CALL_STATE)
    expect(fold.toolCalls.map((c) => [c.pending, c.success])).toEqual([[false, true], ...Array(4).fill([false, false])])
  })

  it('starts no further read of a parallel step', async () => {
    mockSettings.mockResolvedValue({ maxParallelCalls: 2 })
    const exec = holdFirst(2)
    const run = runWithTurnControl('chat-1', () => processToolCalls(reads, context, sink().controller, encoder))
    await tick()
    const stopping = stopActiveTurns('chat-1')
    exec.release()
    const { toolMessages } = await run
    await stopping

    expect(exec.started).toEqual(['a', 'b'])
    expect(toolMessages.map((m) => m.success)).toEqual([true, true, false, false, false])
  })

  it('runs nothing when the Stop came before the batch, an unreadable call included', async () => {
    const calls = [...writes.slice(0, 1), { ...writes[1], argumentsUnreadable: true as const }]
    const { toolMessages } = await runWithTurnControl('chat-1', async () => {
      void stopActiveTurns('chat-1')
      return processToolCalls(calls, context, sink().controller, encoder)
    })
    expect(mockExecute).not.toHaveBeenCalled()
    expect(toolMessages.map((m) => m.content)).toEqual([NOT_RUN, NOT_RUN])
  })

  it('reads the stop of a run outside a turn', async () => {
    const stop = new AbortController()
    const exec = holdFirst(1)
    const run = runStoppable('a room turn', () => processToolCalls(writes, context, sink().controller, encoder), { stopOn: stop.signal })
    await tick()
    stop.abort()
    exec.release()
    const { toolMessages } = await run
    expect(exec.started).toEqual(['a'])
    expect(toolMessages.filter((m) => m.rejected === 'stopped')).toHaveLength(4)
  })

  it('reads the signal of its caller, and blames nobody for it', async () => {
    const stop = new AbortController()
    const exec = holdFirst(1)
    const run = processToolCalls(writes, context, sink().controller, encoder, undefined, { signal: stop.signal })
    await tick()
    stop.abort()
    exec.release()
    const { toolMessages } = await run
    expect(exec.started).toEqual(['a'])
    expect(toolMessages[1].content).toBe('Not run: the work it was part of had been stopped.')
  })

  it('leaves the batch of another chat alone', async () => {
    mockExecute.mockImplementation(async (toolCall) => {
      await stopActiveTurns('chat-2')
      return { toolName: toolCall.name, success: true, result: 'ok' } as never
    })
    const { toolMessages } = await runWithTurnControl('chat-1', () => processToolCalls(writes, context, sink().controller, encoder))
    expect(mockExecute).toHaveBeenCalledTimes(5)
    expect(toolMessages.every((m) => m.success)).toBe(true)
  })
})
