/**
 * Thinking display: every provider call in a turn keeps its own reasoning.
 *
 * Providers send reasoning cumulatively within one call and restart from empty
 * on the next (a tool-loop continuation, the force-final pass, a retry). The
 * segment cursor belongs to the call, so a later call's thinking becomes its
 * own segment, whole — not lost when it is shorter than the first call's, and
 * not cut mid-sentence when it is longer. Display only.
 */
import { describe, it, expect, jest } from '@jest/globals'
import type { StreamingState } from '@/lib/services/chat-message/types'

jest.mock('@/lib/logging/create-logger', () => {
  const logger = () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() })
  return { createServiceLogger: jest.fn(logger), createLogger: jest.fn(logger) }
})

const { applyReasoningChunk, flushReasoningSegment } =
  require('@/lib/services/chat-message/streaming.service') as typeof import('@/lib/services/chat-message/streaming.service')

function freshState(): StreamingState {
  return { fullResponse: '', reasoningContent: '', reasoningSegments: [], reasoningFlushedLen: 0 } as unknown as StreamingState
}
const controller = { enqueue: jest.fn() } as unknown as ReadableStreamDefaultController<Uint8Array>
const encoder = new TextEncoder()
const segments = (s: StreamingState) => (s.reasoningSegments ?? []).map((x) => x.content)

describe('reasoning segments across provider calls', () => {
  it('keeps a second call\'s thinking that is shorter than the first call\'s', () => {
    const s = freshState()
    const first = 'Weighing which drawer the letter is in. '.repeat(3)
    applyReasoningChunk(s, { reasoningContent: first.slice(0, 40) }, controller, encoder)
    applyReasoningChunk(s, { reasoningContent: first }, controller, encoder)
    flushReasoningSegment(s) // the call's done chunk
    applyReasoningChunk(s, { reasoningContent: 'Read the result.' }, controller, encoder)
    flushReasoningSegment(s)

    expect(segments(s)).toEqual([first, 'Read the result.'])
  })

  it('keeps a longer second call\'s thinking whole, not cut at the first call\'s length', () => {
    const s = freshState()
    applyReasoningChunk(s, { reasoningContent: 'Short first.' }, controller, encoder)
    flushReasoningSegment(s)
    const second = 'A much longer second thought about the tool result and what to say next.'
    applyReasoningChunk(s, { reasoningContent: second.slice(0, 20) }, controller, encoder)
    applyReasoningChunk(s, { reasoningContent: second }, controller, encoder)
    flushReasoningSegment(s)

    expect(segments(s)).toEqual(['Short first.', second])
  })

  it('closes an unflushed run from the earlier call before measuring the new one', () => {
    const s = freshState()
    applyReasoningChunk(s, { reasoningContent: 'Unflushed first call.' }, controller, encoder)
    applyReasoningChunk(s, { reasoningContent: 'Second.' }, controller, encoder)
    flushReasoningSegment(s)

    expect(segments(s)).toEqual(['Unflushed first call.', 'Second.'])
  })

  it('still splits one call\'s thinking at a prose boundary as before', () => {
    const s = freshState()
    applyReasoningChunk(s, { reasoningContent: 'Before prose.' }, controller, encoder)
    flushReasoningSegment(s)
    s.fullResponse += 'Some prose.'
    applyReasoningChunk(s, { reasoningContent: 'Before prose. After prose.' }, controller, encoder)
    flushReasoningSegment(s)

    expect(segments(s)).toEqual(['Before prose.', ' After prose.'])
  })
})
