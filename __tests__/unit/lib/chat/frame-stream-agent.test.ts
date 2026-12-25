/**
 * Pure-function tests for the shared agent SSE reader
 * (`lib/chat/frame-stream.ts`): the line parser the non-frame protocols use, the
 * buffer split, and the tool-call fold over stream frames that the help chat,
 * the Brahma console and the one-shot agent runs share.
 */

import type { StreamFrame } from '@/lib/chat/stream-frames'
import { applyToolCallFrame, EMPTY_AGENT_TOOL_CALL_STATE } from '@/lib/chat/tool-call-fold'
import { parseAgentSseLine, splitSseBuffer } from '@/lib/chat/frame-stream'
import type { AgentToolCallState } from '@/lib/chat/tool-call-fold'

describe('parseAgentSseLine', () => {
  it('parses a well-formed data line into its JSON payload', () => {
    expect(parseAgentSseLine('data: {"done":true,"scenario":"A scene."}')).toEqual({
      done: true,
      scenario: 'A scene.',
    })
  })

  it('returns null for a comment / keep-alive line', () => {
    expect(parseAgentSseLine(': keep-alive')).toBeNull()
  })

  it('returns null for a blank line', () => {
    expect(parseAgentSseLine('')).toBeNull()
  })

  it('returns null for a data line with empty payload', () => {
    expect(parseAgentSseLine('data: ')).toBeNull()
  })

  it('returns null for malformed JSON', () => {
    expect(parseAgentSseLine('data: {not json')).toBeNull()
  })

  it('returns null when the payload is a JSON array rather than an object', () => {
    expect(parseAgentSseLine('data: [1,2,3]')).toBeNull()
  })

  it('returns null for a line that is not a data line at all', () => {
    expect(parseAgentSseLine('event: ping')).toBeNull()
  })
})

describe('splitSseBuffer', () => {
  it('splits complete lines and carries the trailing partial line over', () => {
    const { lines, rest } = splitSseBuffer('', 'data: {"a":1}\n\ndata: {"b":2}\n\ndata: {"c"')
    expect(lines).toEqual(['data: {"a":1}', '', 'data: {"b":2}', ''])
    expect(rest).toBe('data: {"c"')
  })

  it('joins a carried-over partial line with the next chunk', () => {
    const first = splitSseBuffer('', 'data: {"a"')
    expect(first.rest).toBe('data: {"a"')

    const second = splitSseBuffer(first.rest, ':1}\n\n')
    expect(second.lines).toEqual(['data: {"a":1}', ''])
    expect(second.rest).toBe('')
  })

  it('returns everything as rest when there is no newline yet', () => {
    const { lines, rest } = splitSseBuffer('', 'data: {"a":1}')
    expect(lines).toEqual([])
    expect(rest).toBe('data: {"a":1}')
  })
})

describe('applyToolCallFrame', () => {
  const detected = (names: string[], args: Record<string, unknown>[]): StreamFrame => ({
    kind: 'toolsDetected',
    names,
    arguments: args,
  })
  const settled = (
    index: number | undefined,
    success: boolean,
    extra: { result?: unknown; error?: string } = {},
  ): StreamFrame => ({ kind: 'toolResult', index, name: 'tool', success, ...extra })

  it('starts from EMPTY_AGENT_TOOL_CALL_STATE with no tool calls', () => {
    expect(EMPTY_AGENT_TOOL_CALL_STATE).toEqual({ toolCalls: [], batchBase: 0 })
  })

  it('returns the same state object for a frame that is not a tool frame', () => {
    const state = EMPTY_AGENT_TOOL_CALL_STATE
    expect(applyToolCallFrame(state, { kind: 'reasoning', text: 'thinking…' })).toBe(state)
    expect(applyToolCallFrame(state, { kind: 'agentResult', result: { scenario: 'x' } })).toBe(state)
  })

  it('adds pending entries for a toolsDetected batch', () => {
    const next = applyToolCallFrame(
      EMPTY_AGENT_TOOL_CALL_STATE,
      detected(['search_web', 'curl'], [{ query: 'Gare du Nord' }, { url: 'https://example.com' }]),
    )

    expect(next.toolCalls).toEqual([
      { name: 'search_web', arguments: { query: 'Gare du Nord' }, pending: true },
      { name: 'curl', arguments: { url: 'https://example.com' }, pending: true },
    ])
    expect(next.batchBase).toBe(0)
  })

  it('gives a call with no arguments entry an empty object', () => {
    const next = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['help_search'], []))
    expect(next.toolCalls).toEqual([{ name: 'help_search', arguments: {}, pending: true }])
  })

  it('settles a pending call by index on a matching toolResult', () => {
    let state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['search'], [{ query: 'inn' }]))
    state = applyToolCallFrame(state, settled(0, true, { result: { hits: 3 } }))

    expect(state.toolCalls).toEqual([
      {
        name: 'search',
        arguments: { query: 'inn' },
        pending: false,
        success: true,
        result: { hits: 3 },
        error: undefined,
      },
    ])
  })

  it('reads a toolResult with no index as the first of its batch', () => {
    let state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['search'], [{}]))
    state = applyToolCallFrame(state, settled(undefined, true))
    expect(state.toolCalls[0]).toMatchObject({ pending: false, success: true })
  })

  it('records the error on a failed toolResult', () => {
    let state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['curl'], [{ url: 'https://example.com' }]))
    state = applyToolCallFrame(state, settled(0, false, { error: 'timed out' }))
    expect(state.toolCalls[0]).toMatchObject({ success: false, error: 'timed out', pending: false })
  })

  it('ignores a toolResult with no matching pending entry', () => {
    const state: AgentToolCallState = { toolCalls: [], batchBase: 0 }
    expect(applyToolCallFrame(state, settled(5, true))).toBe(state)
  })

  it('batches tool-call indices across two detection batches from separate agent turns', () => {
    // Turn 1: two tools detected, both settle.
    let state = applyToolCallFrame(
      EMPTY_AGENT_TOOL_CALL_STATE,
      detected(['search', 'doc_read_file'], [{ query: 'lore' }, { path: 'Knowledge/history.md' }]),
    )
    expect(state.batchBase).toBe(0)

    state = applyToolCallFrame(state, settled(0, true))
    state = applyToolCallFrame(state, settled(1, true))

    // Turn 2: a fresh batch of one tool call. Its toolResult index is relative
    // to THIS batch, so batchBase must have advanced to 2.
    state = applyToolCallFrame(state, detected(['curl'], [{ url: 'https://example.com' }]))
    expect(state.batchBase).toBe(2)
    expect(state.toolCalls).toHaveLength(3)

    state = applyToolCallFrame(state, settled(0, false, { error: 'blocked' }))

    expect(state.toolCalls[2]).toMatchObject({ name: 'curl', success: false, error: 'blocked', pending: false })
    // The earlier two entries from batch 1 are untouched by batch 2's index 0.
    expect(state.toolCalls[0]).toMatchObject({ success: true, pending: false })
    expect(state.toolCalls[1]).toMatchObject({ success: true, pending: false })
  })
})
