/** The one fold of `toolsDetected` / `toolResult` frames into a tool-call list. */
import { applyToolCallFrame, EMPTY_AGENT_TOOL_CALL_STATE } from '@/lib/chat/tool-call-fold'
import type { StreamFrame } from '@/lib/chat/stream-frames'

const detected = (names: string[], args: Array<Record<string, unknown>> = []) =>
  ({ kind: 'toolsDetected', names, arguments: args }) as unknown as StreamFrame
const result = (index: number | undefined, extra: Record<string, unknown> = {}) =>
  ({ kind: 'toolResult', index, name: 'x', success: true, ...extra }) as unknown as StreamFrame

describe('applyToolCallFrame', () => {
  it('adds detected calls as pending, defaulting missing arguments to {}', () => {
    const state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['a', 'b'], [{ q: 1 }]))
    expect(state.toolCalls).toEqual([
      { name: 'a', arguments: { q: 1 }, pending: true },
      { name: 'b', arguments: {}, pending: true },
    ])
    expect(state.batchBase).toBe(0)
  })

  it('completes the matching call within the current batch', () => {
    let state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['a']))
    state = applyToolCallFrame(state, detected(['b', 'c']))
    expect(state.batchBase).toBe(1)
    state = applyToolCallFrame(state, result(1, { result: { ok: true } }))
    expect(state.toolCalls[2]).toEqual({ name: 'c', arguments: {}, result: { ok: true }, success: true, error: undefined, pending: false })
    expect(state.toolCalls[0].pending).toBe(true)
    expect(state.toolCalls[1].pending).toBe(true)
  })

  it('treats a missing index as the first call of the batch and records failure text', () => {
    let state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['a']))
    state = applyToolCallFrame(state, result(undefined, { success: false, error: 'boom', result: null }))
    expect(state.toolCalls[0]).toMatchObject({ success: false, error: 'boom', pending: false })
  })

  it('returns the same state for a result with no matching call', () => {
    const state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['a']))
    expect(applyToolCallFrame(state, result(5))).toBe(state)
  })

  it('returns the same state for any other frame kind', () => {
    const state = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['a']))
    expect(applyToolCallFrame(state, { kind: 'content', content: 'hi' } as unknown as StreamFrame)).toBe(state)
  })

  it('does not mutate the previous state', () => {
    const before = applyToolCallFrame(EMPTY_AGENT_TOOL_CALL_STATE, detected(['a']))
    const snapshot = JSON.parse(JSON.stringify(before))
    applyToolCallFrame(before, result(0))
    expect(before).toEqual(snapshot)
    expect(EMPTY_AGENT_TOOL_CALL_STATE).toEqual({ toolCalls: [], batchBase: 0 })
  })
})
