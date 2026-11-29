/**
 * @jest-environment node
 */
/**
 * readFrameStream — the one SSE read loop behind the agent clients (the help
 * chat, the Brahma console and Calliope, the `useAgentStreamRun` surfaces):
 * each `data:` line goes through `parseFrame`, and what is not a frame is
 * skipped.
 */
import { readFrameStream } from '@/components/agent-stream/parse-agent-stream'
import type { StreamFrame } from '@/lib/chat/stream-frames'

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}))

function responseOf(chunks: string[]): Response {
  const encoder = new TextEncoder()
  let i = 0
  return {
    body: {
      getReader: () => ({
        read: async () =>
          i < chunks.length ? { done: false, value: encoder.encode(chunks[i++]) } : { done: true, value: undefined },
      }),
    },
  } as unknown as Response
}

describe('readFrameStream', () => {
  it('hands each frame to the handler, across chunk boundaries, and reports the end', async () => {
    const frames: StreamFrame[] = []
    const outcome = await readFrameStream(
      responseOf([
        'data: {"kind":"content","text":"Old ',
        'sport"}\n\n: keep-alive\n\ndata: {"kind":"agentResult","result":{"scenario":"A scene."}}\n\n',
      ]),
      (frame) => {
        frames.push(frame)
      },
    )
    expect(outcome).toBe('ended')
    expect(frames).toEqual([
      { kind: 'content', text: 'Old sport' },
      { kind: 'agentResult', result: { scenario: 'A scene.' } },
    ])
  })

  it('skips a payload that is not a frame (the old untagged bag included)', async () => {
    const frames: StreamFrame[] = []
    await readFrameStream(
      responseOf(['data: {"done":true,"scenario":"A scene."}\n\ndata: {not json\n\ndata: {"kind":"reasoning","text":"Hm."}\n\n']),
      (frame) => {
        frames.push(frame)
      },
    )
    expect(frames).toEqual([{ kind: 'reasoning', text: 'Hm.' }])
  })

  it('stops reading when the handler returns true', async () => {
    const frames: StreamFrame[] = []
    const outcome = await readFrameStream(
      responseOf([
        'data: {"kind":"error","message":"boom","errorType":"x","details":""}\n\ndata: {"kind":"content","text":"never"}\n\n',
      ]),
      (frame) => {
        frames.push(frame)
        return true
      },
    )
    expect(outcome).toBe('stopped')
    expect(frames).toEqual([{ kind: 'error', message: 'boom', errorType: 'x', details: '' }])
  })

  it('throws when the response has no body', async () => {
    await expect(readFrameStream({ body: null } as unknown as Response, () => {})).rejects.toThrow('No response body')
  })
})
