/**
 * @jest-environment jsdom
 *
 * useBrahmaConsoleStreaming reading the console engine's frame stream (the
 * Brahma console and Calliope): content, cumulative reasoning, live tool
 * calls with one batch mark per `toolsDetected`, status, `done` reloading the
 * transcript, and `error` ending the stream.
 */

import { act, renderHook } from '@testing-library/react'
import { encodeFrame, type StreamFrame } from '@/lib/chat/stream-frames'
import { useBrahmaConsoleStreaming } from '@/components/brahma-console/hooks/useBrahmaConsoleStreaming'

/** A body that plays the frames, pausing after `pauseAfter` reads until released. */
function frameResponse(frames: StreamFrame[], pauseAfter = Infinity) {
  const encoder = new TextEncoder()
  let i = 0
  let release: () => void = () => {}
  const paused = new Promise<void>((resolve) => { release = resolve })
  return {
    release: () => release(),
    response: {
      ok: true,
      status: 200,
      body: {
        getReader: () => ({
          read: async () => {
            if (i === pauseAfter) await paused
            return i < frames.length ? { done: false, value: encodeFrame(encoder, frames[i++]) } : { done: true, value: undefined }
          },
        }),
      },
    },
  }
}

beforeEach(() => {
  global.fetch = jest.fn()
})

describe('useBrahmaConsoleStreaming — frames', () => {
  it('shows reasoning and tool calls live, then clears them on done', async () => {
    const stream = frameResponse(
      [
        { kind: 'reasoning', text: 'Count' },
        { kind: 'reasoning', text: 'Count the rows.' },
        { kind: 'toolsDetected', names: ['run_sql'], arguments: [{ sql: 'SELECT 1' }] },
        { kind: 'status', status: { stage: 'tool_executing', message: 'Running…' } },
        { kind: 'toolResult', index: 0, name: 'run_sql', success: true, result: [{ n: 1 }] },
        { kind: 'content', text: 'One ' },
        { kind: 'content', text: 'row.' },
        {
          kind: 'done',
          outcome: 'finished',
          messageId: 'm-9',
          usage: null,
          cacheUsage: null,
          attachmentResults: null,
          toolsExecuted: true,
        },
      ],
      7,
    )
    ;(global.fetch as jest.Mock).mockResolvedValue(stream.response)
    const onMessageComplete = jest.fn()
    const { result } = renderHook(() =>
      useBrahmaConsoleStreaming({ chatId: 'c-1', onMessageComplete, apiBase: '/api/v1/calliope' }),
    )

    let sent: Promise<void> = Promise.resolve()
    await act(async () => {
      sent = result.current.sendMessage('How many?')
      await new Promise((r) => setTimeout(r, 0))
    })

    // Paused before `done`: everything so far is on screen.
    expect(global.fetch).toHaveBeenCalledWith('/api/v1/calliope/c-1/messages', expect.objectContaining({ method: 'POST' }))
    expect(result.current.streamingReasoning).toBe('Count the rows.')
    expect(result.current.streamingContent).toBe('One row.')
    expect(result.current.isExecutingTools).toBe(false)
    expect(result.current.streamingToolCalls).toEqual([
      { name: 'run_sql', arguments: { sql: 'SELECT 1' }, pending: false, success: true, result: [{ n: 1 }], error: undefined },
    ])
    expect(result.current.streamingToolBatchMarks).toEqual([{ reasoningLength: 'Count the rows.'.length, toolIndex: 0 }])

    await act(async () => {
      stream.release()
      await sent
    })

    expect(onMessageComplete).toHaveBeenCalledWith('m-9')
    expect(result.current.streamingToolCalls).toEqual([])
    expect(result.current.streamingReasoning).toBe('')
    expect(result.current.isStreaming).toBe(false)
  })

  it('an error frame ends the stream with its message', async () => {
    const stream = frameResponse([{ kind: 'error', message: 'No model would answer.', errorType: 'x', details: '' }])
    ;(global.fetch as jest.Mock).mockResolvedValue(stream.response)
    const { result } = renderHook(() => useBrahmaConsoleStreaming({ chatId: 'c-1' }))

    await act(async () => {
      await result.current.sendMessage('Hello?')
    })

    expect(result.current.error).toBe('No model would answer.')
    expect(result.current.isStreaming).toBe(false)
  })
})
