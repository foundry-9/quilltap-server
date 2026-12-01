/**
 * The agent-run registry: the log of a tool loop with no stream of its own.
 *
 * What matters: a run shows from the moment it opens to the moment it ends,
 * the frames a loop already writes are folded into it without anything
 * re-reading bytes, the log is cut down to what a line needs, every change is
 * announced on the `agentRuns` topic for the run's scope, and a run opened in
 * the job child reaches the parent — and is dropped when the child goes.
 */

import {
  applyChildAgentRun,
  listAgentRuns,
  openAgentRun,
  resetChildAgentRuns,
  __resetAgentRunsForTests,
} from '@/lib/agent-runs/registry'
import { WORKBENCH_AGENT_RUN_SCOPE, type AgentRunView } from '@/lib/agent-runs/types'
import { encodeFrame } from '@/lib/chat/stream-frames'
import { isChildToParentMessage } from '@/lib/background-jobs/ipc-types'
import { publishRealtime } from '@/lib/realtime/bus'

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, jest.Mock> => {
    const l: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
    l.child = jest.fn(() => makeLogger())
    return l
  }
  return { logger: makeLogger() }
})
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))

const mockPublish = jest.mocked(publishRealtime)

const open = (over: Partial<Parameters<typeof openAgentRun>[0]> = {}) =>
  openAgentRun({ scope: 'chat-1', kind: 'carina', actor: 'Friday', ...over })

beforeEach(() => {
  jest.clearAllMocks()
  __resetAgentRunsForTests()
})

describe('a run, from open to end', () => {
  it('shows from the moment it opens, with who is at work and what for', () => {
    const run = open({ kind: 'custom-tool-research', actor: 'Pascal', subject: '  The Meridian Archive  ' })

    const runs = listAgentRuns('chat-1')
    expect(runs).toHaveLength(1)
    expect(runs[0]).toMatchObject({
      id: run.id,
      scope: 'chat-1',
      kind: 'custom-tool-research',
      actor: 'Pascal',
      subject: 'The Meridian Archive',
      toolCalls: [],
      reasoning: '',
    })
  })

  it('is gone once it ends, and ending twice is harmless', () => {
    const run = open()
    run.end()
    run.end()
    expect(listAgentRuns('chat-1')).toEqual([])
  })

  it('keeps each scope to itself, the Workbench included', () => {
    open({ scope: 'chat-1' })
    open({ scope: WORKBENCH_AGENT_RUN_SCOPE, kind: 'custom-tool-research', actor: 'Pascal' })

    expect(listAgentRuns('chat-1').map((r) => r.actor)).toEqual(['Friday'])
    expect(listAgentRuns(WORKBENCH_AGENT_RUN_SCOPE).map((r) => r.actor)).toEqual(['Pascal'])
    expect(listAgentRuns('chat-2')).toEqual([])
  })

  it('lists a scope\'s runs oldest first', () => {
    const now = jest.spyOn(Date, 'now')
    now.mockReturnValue(2_000)
    open({ actor: 'Second' })
    now.mockReturnValue(1_000)
    open({ actor: 'First' })
    now.mockRestore()

    expect(listAgentRuns('chat-1').map((r) => r.actor)).toEqual(['First', 'Second'])
  })
})

describe('folding the loop\'s own frames', () => {
  it('reads tool calls and their results off the frames written with its encoder', () => {
    const run = open()

    encodeFrame(run.encoder, {
      kind: 'toolsDetected',
      names: ['search', 'run_sql'],
      arguments: [{ query: 'the Convertible' }, { sql: 'select 1' }],
    })
    expect(listAgentRuns('chat-1')[0].toolCalls).toEqual([
      { name: 'search', arguments: { query: 'the Convertible' }, pending: true },
      { name: 'run_sql', arguments: { sql: 'select 1' }, pending: true },
    ])

    encodeFrame(run.encoder, { kind: 'toolResult', index: 1, name: 'run_sql', success: false, error: 'no such table' })
    encodeFrame(run.encoder, { kind: 'toolResult', index: 0, name: 'search', success: true, result: { hits: 3 } })

    expect(listAgentRuns('chat-1')[0].toolCalls).toEqual([
      { name: 'search', arguments: { query: 'the Convertible' }, pending: false, success: true },
      { name: 'run_sql', arguments: { sql: 'select 1' }, pending: false, success: false, error: 'no such table' },
    ])
  })

  it('settles a later batch against that batch, not the first', () => {
    const run = open()
    encodeFrame(run.encoder, { kind: 'toolsDetected', names: ['search'], arguments: [{ query: 'a' }] })
    encodeFrame(run.encoder, { kind: 'toolResult', index: 0, name: 'search', success: true })
    encodeFrame(run.encoder, { kind: 'toolsDetected', names: ['doc_read_file'], arguments: [{ path: 'Lore/car.md' }] })
    encodeFrame(run.encoder, { kind: 'toolResult', index: 0, name: 'doc_read_file', success: true })

    expect(listAgentRuns('chat-1')[0].toolCalls.map((c) => [c.name, c.pending])).toEqual([
      ['search', false],
      ['doc_read_file', false],
    ])
  })

  it('takes reasoning from a frame or from the callback, replacing what it had', () => {
    const run = open()
    encodeFrame(run.encoder, { kind: 'reasoning', text: 'First I shall look' })
    expect(listAgentRuns('chat-1')[0].reasoning).toBe('First I shall look')

    run.reasoning('First I shall look in the ledgers.')
    expect(listAgentRuns('chat-1')[0].reasoning).toBe('First I shall look in the ledgers.')
  })

  it('ignores the frames that are not its business', () => {
    const run = open()
    mockPublish.mockClear()
    encodeFrame(run.encoder, { kind: 'status', status: { stage: 'tool_executing', message: 'Running search...' } })
    encodeFrame(run.encoder, { kind: 'content', text: 'prose' })

    expect(listAgentRuns('chat-1')[0]).toMatchObject({ toolCalls: [], reasoning: '' })
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('ignores whatever a lingering loop writes after the run has ended', () => {
    const run = open()
    run.end()
    mockPublish.mockClear()

    encodeFrame(run.encoder, { kind: 'toolsDetected', names: ['search'], arguments: [{}] })
    run.reasoning('still thinking')

    expect(listAgentRuns('chat-1')).toEqual([])
    expect(mockPublish).not.toHaveBeenCalled()
  })

  it('gives the loop a controller that swallows what is written to it', () => {
    const run = open()
    expect(() => run.controller.enqueue(new Uint8Array([1, 2, 3]))).not.toThrow()
  })
})

describe('a log, not a transcript', () => {
  it('drops results, flattens arguments to short scalars and cuts long ones', () => {
    const run = open()
    encodeFrame(run.encoder, {
      kind: 'toolsDetected',
      names: ['lookup_memories'],
      arguments: [
        {
          query: 'x'.repeat(500),
          limit: 5,
          full: true,
          since: null,
          filters: { about: 'Riya', tags: ['a', 'b'] },
        },
      ],
    })
    encodeFrame(run.encoder, {
      kind: 'toolResult',
      index: 0,
      name: 'lookup_memories',
      success: false,
      result: { rows: ['a very large payload'] },
      error: 'e'.repeat(500),
    })

    const [call] = listAgentRuns('chat-1')[0].toolCalls
    expect(call).not.toHaveProperty('result')
    expect(String(call.arguments.query)).toHaveLength(300)
    expect(String(call.arguments.query).endsWith('…')).toBe(true)
    expect(call.arguments.limit).toBe(5)
    expect(call.arguments.full).toBe(true)
    expect(call.arguments).not.toHaveProperty('since')
    expect(call.arguments.filters).toBe('{"about":"Riya","tags":["a","b"]}')
    expect(call.error).toHaveLength(300)
  })

  it('keeps only the tail of very long reasoning', () => {
    const run = open()
    run.reasoning(`${'a'.repeat(20_000)}THE END`)

    const { reasoning } = listAgentRuns('chat-1')[0]
    expect(reasoning.startsWith('…')).toBe(true)
    expect(reasoning.endsWith('THE END')).toBe(true)
    expect(reasoning.length).toBe(12_001)
  })
})

describe('telling the client to look again', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('announces the run\'s scope when it opens, when a tool call moves, and when it ends', () => {
    const run = open({ scope: 'chat-9' })
    expect(mockPublish).toHaveBeenLastCalledWith('agentRuns', 'chat-9')
    expect(mockPublish).toHaveBeenCalledTimes(1)

    encodeFrame(run.encoder, { kind: 'toolsDetected', names: ['search'], arguments: [{}] })
    expect(mockPublish).toHaveBeenCalledTimes(2)

    encodeFrame(run.encoder, { kind: 'toolResult', index: 0, name: 'search', success: true })
    expect(mockPublish).toHaveBeenCalledTimes(3)

    run.end()
    expect(mockPublish).toHaveBeenCalledTimes(4)
    expect(mockPublish).toHaveBeenLastCalledWith('agentRuns', 'chat-9')
  })

  it('announces streaming reasoning at most twice a second, and a read is current meanwhile', () => {
    const run = open()
    mockPublish.mockClear()

    run.reasoning('one')
    run.reasoning('one two')
    run.reasoning('one two three')
    expect(mockPublish).not.toHaveBeenCalled()
    expect(listAgentRuns('chat-1')[0].reasoning).toBe('one two three')

    jest.advanceTimersByTime(500)
    expect(mockPublish).toHaveBeenCalledTimes(1)

    run.reasoning('one two three four')
    jest.advanceTimersByTime(499)
    expect(mockPublish).toHaveBeenCalledTimes(1)
    jest.advanceTimersByTime(1)
    expect(mockPublish).toHaveBeenCalledTimes(2)
  })

  it('lets a tool call carry the reasoning that was waiting, rather than announcing twice', () => {
    const run = open()
    run.reasoning('I shall search.')
    mockPublish.mockClear()

    encodeFrame(run.encoder, { kind: 'toolsDetected', names: ['search'], arguments: [{}] })
    expect(mockPublish).toHaveBeenCalledTimes(1)

    jest.advanceTimersByTime(1_000)
    expect(mockPublish).toHaveBeenCalledTimes(1)
  })

  it('says nothing for reasoning that has not changed, or once the run has ended', () => {
    const run = open()
    run.reasoning('same')
    jest.advanceTimersByTime(500)
    mockPublish.mockClear()

    run.reasoning('same')
    jest.advanceTimersByTime(1_000)
    expect(mockPublish).not.toHaveBeenCalled()

    run.reasoning('different')
    run.end()
    mockPublish.mockClear()
    jest.advanceTimersByTime(1_000)
    expect(mockPublish).not.toHaveBeenCalled()
  })
})

describe('a run in the job child', () => {
  const originalSend = process.send
  let sent: unknown[]

  beforeEach(() => {
    jest.useFakeTimers()
    sent = []
    process.env.QUILLTAP_JOB_CHILD = '1'
    process.send = ((message: unknown) => {
      sent.push(message)
      return true
    }) as typeof process.send
  })

  afterEach(() => {
    jest.useRealTimers()
    delete process.env.QUILLTAP_JOB_CHILD
    process.send = originalSend
  })

  it('sends the run up when it opens, throttled snapshots as it moves, and its end', () => {
    const run = open({ scope: 'room-1', actor: 'Brahma', kind: 'brahma' })
    expect(sent).toEqual([{ type: 'agent-run', event: 'update', run: expect.objectContaining({ id: run.id, scope: 'room-1' }) }])

    // A burst of changes is one snapshot, carrying the latest state.
    run.reasoning('one')
    run.reasoning('one two')
    encodeFrame(run.encoder, { kind: 'toolsDetected', names: ['search'], arguments: [{ query: 'a' }] })
    encodeFrame(run.encoder, { kind: 'toolResult', index: 0, name: 'search', success: true })
    expect(sent).toHaveLength(1)

    jest.advanceTimersByTime(300)
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({
      type: 'agent-run',
      event: 'update',
      run: { reasoning: 'one two', toolCalls: [{ name: 'search', pending: false, success: true }] },
    })

    run.reasoning('one two three')
    run.end()
    jest.advanceTimersByTime(1_000)
    // The pending snapshot is abandoned: the end is the last word.
    expect(sent).toHaveLength(3)
    expect(sent[2]).toEqual({ type: 'agent-run', event: 'end', id: run.id })
  })

  it('writes messages the parent\'s router recognises', () => {
    open()
    expect(isChildToParentMessage(sent[0])).toBe(true)
  })
})

describe('the parent\'s mirror of the child\'s runs', () => {
  const childRun = (over: Partial<AgentRunView> = {}): AgentRunView => ({
    id: 'run-child',
    scope: 'room-1',
    kind: 'custom-tool-research',
    actor: 'Pascal',
    subject: 'Archive',
    startedAt: 10,
    toolCalls: [],
    reasoning: '',
    ...over,
  })

  it('shows a mirrored run, replaces it with each snapshot, and drops it at its end', () => {
    applyChildAgentRun({ type: 'agent-run', event: 'update', run: childRun() })
    expect(listAgentRuns('room-1')).toEqual([childRun()])
    expect(mockPublish).toHaveBeenLastCalledWith('agentRuns', 'room-1')

    applyChildAgentRun({ type: 'agent-run', event: 'update', run: childRun({ reasoning: 'further' }) })
    expect(listAgentRuns('room-1')[0].reasoning).toBe('further')

    mockPublish.mockClear()
    applyChildAgentRun({ type: 'agent-run', event: 'end', id: 'run-child' })
    expect(listAgentRuns('room-1')).toEqual([])
    expect(mockPublish).toHaveBeenCalledWith('agentRuns', 'room-1')
  })

  it('ignores a malformed snapshot and an end for a run it never had', () => {
    applyChildAgentRun({ type: 'agent-run', event: 'update', run: { id: 'x' } as unknown as AgentRunView })
    applyChildAgentRun({ type: 'agent-run', event: 'end', id: 'nobody' })
    expect(listAgentRuns('room-1')).toEqual([])
  })

  it('never lets a child\'s end message close a run the parent itself opened', () => {
    const run = open({ scope: 'chat-1' })
    applyChildAgentRun({ type: 'agent-run', event: 'end', id: run.id })
    expect(listAgentRuns('chat-1')).toHaveLength(1)
  })

  it('drops every mirrored run when the child exits, and leaves the parent\'s own', () => {
    open({ scope: 'chat-1' })
    applyChildAgentRun({ type: 'agent-run', event: 'update', run: childRun({ id: 'a', scope: 'room-1' }) })
    applyChildAgentRun({ type: 'agent-run', event: 'update', run: childRun({ id: 'b', scope: 'room-2' }) })
    mockPublish.mockClear()

    resetChildAgentRuns()

    expect(listAgentRuns('room-1')).toEqual([])
    expect(listAgentRuns('room-2')).toEqual([])
    expect(listAgentRuns('chat-1')).toHaveLength(1)
    expect(mockPublish.mock.calls.map((c) => c[1]).sort()).toEqual(['room-1', 'room-2'])
  })
})
