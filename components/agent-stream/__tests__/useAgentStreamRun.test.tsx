/**
 * useAgentStreamRun reading a frame stream: the tool-call fold from
 * `toolsDetected` / `toolResult` frames, cumulative reasoning, the
 * `agentResult` frame handed to `readDone`, and an `error` frame failing the
 * run.
 */

import { act, renderHook } from '@testing-library/react'
import { encodeFrame, type AgentResultFrame, type StreamFrame } from '@/lib/chat/stream-frames'
import { useAgentStreamRun } from '../useAgentStreamRun'

/** A response whose body plays one frame per read, then closes. */
function frameResponse(frames: StreamFrame[]) {
  const encoder = new TextEncoder()
  let i = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () =>
          i < frames.length ? { done: false, value: encodeFrame(encoder, frames[i++]) } : { done: true, value: undefined },
      }),
    },
  }
}

const MESSAGES = {
  cannotBegin: (status: number) => `Could not begin (${status}).`,
  noBody: 'No body.',
  wentQuiet: 'Went quiet.',
  failed: 'Failed.',
}

const readDone = jest.fn((frame: AgentResultFrame) =>
  typeof frame.result.scenario === 'string' ? `${frame.result.scenario} (${frame.modelName ?? '?'})` : null,
)

function renderRun() {
  return renderHook(() => useAgentStreamRun<{ q: string }, string>({ url: '/api/v1/test?action=run', readDone, messages: MESSAGES }))
}

beforeEach(() => {
  readDone.mockClear()
  global.fetch = jest.fn()
})

describe('useAgentStreamRun — frames', () => {
  it('folds tool calls, replaces reasoning, and finishes on agentResult', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      frameResponse([
        { kind: 'reasoning', text: 'Let me' },
        { kind: 'reasoning', text: 'Let me look.' },
        { kind: 'toolsDetected', names: ['search', 'curl'], arguments: [{ query: 'inn' }, { url: 'https://example.com' }] },
        { kind: 'toolResult', index: 1, name: 'curl', success: false, error: 'blocked' },
        { kind: 'toolResult', index: 0, name: 'search', success: true, result: { hits: 2 } },
        { kind: 'agentResult', result: { scenario: 'Rain on the cobbles.' }, modelName: 'm-1', toolsExecuted: 2 },
        { kind: 'content', text: 'never read' },
      ]),
    )
    const { result } = renderRun()

    let returned: string | null = null
    await act(async () => {
      returned = await result.current.run({ q: 'x' })
    })

    expect(returned).toBe('Rain on the cobbles. (m-1)')
    expect(readDone).toHaveBeenCalledWith(expect.objectContaining({ kind: 'agentResult', toolsExecuted: 2 }))
    expect(result.current.phase).toBe('done')
    expect(result.current.result).toBe('Rain on the cobbles. (m-1)')
    expect(result.current.reasoning).toBe('Let me look.')
    expect(result.current.toolCalls).toEqual([
      { name: 'search', arguments: { query: 'inn' }, pending: false, success: true, result: { hits: 2 }, error: undefined },
      { name: 'curl', arguments: { url: 'https://example.com' }, pending: false, success: false, result: undefined, error: 'blocked' },
    ])
  })

  it('an error frame fails the run with its message', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(
      frameResponse([
        { kind: 'toolsDetected', names: ['search'], arguments: [{}] },
        { kind: 'error', message: 'The Host returned empty-handed.', errorType: 'scenario_builder_failed', details: 'empty response' },
      ]),
    )
    const { result } = renderRun()

    await act(async () => {
      await result.current.run({ q: 'x' })
    })

    expect(result.current.phase).toBe('error')
    expect(result.current.error).toBe('The Host returned empty-handed.')
    expect(result.current.toolCalls).toEqual([{ name: 'search', arguments: {}, pending: true }])
  })

  it('an agentResult the surface cannot read, then the close, is "went quiet"', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue(frameResponse([{ kind: 'agentResult', result: { draft: {} } }]))
    const { result } = renderRun()

    await act(async () => {
      await result.current.run({ q: 'x' })
    })

    expect(result.current.phase).toBe('error')
    expect(result.current.error).toBe('Went quiet.')
  })

  it('an aborted run returns to idle without an error', async () => {
    ;(global.fetch as jest.Mock).mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    const { result } = renderRun()

    await act(async () => {
      await result.current.run({ q: 'x' })
    })

    expect(result.current.phase).toBe('idle')
    expect(result.current.error).toBeNull()
  })
})
