/**
 * @jest-environment node
 *
 * The stream-frame module: schema, encoder, parser, seat tags, and the golden
 * streams recorded from the pre-4.12 encoders (translated to frames), plus the
 * one-shot agent surfaces' `agentResult` frames.
 */

import {
  StreamFrameSchema,
  doneLeavesNoReply,
  encodeFrame,
  observedFrameEncoder,
  parseFrame,
  seatedFrameEncoder,
  tagFrame,
  type StreamFrame,
} from '@/lib/chat/stream-frames'
import { GOLDEN_STREAMS, loadFrameStream } from '../../../helpers/salon-stream-golden'

jest.mock('@/lib/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}))
import { logger } from '@/lib/logger'

const decoder = new TextDecoder()
const payloadOf = (bytes: Uint8Array): string => {
  const text = decoder.decode(bytes)
  expect(text.startsWith('data: ')).toBe(true)
  expect(text.endsWith('\n\n')).toBe(true)
  return text.slice(6, -2)
}

/** What the one-shot agent surfaces end with; no Salon recording carries one. */
const agentResultFrames: StreamFrame[] = [
  {
    kind: 'agentResult',
    result: { scenario: 'Rain on the cobbles.', webAvailable: false },
    provider: 'ANTHROPIC',
    modelName: 'claude-test',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
    toolsExecuted: 2,
  },
  {
    kind: 'agentResult',
    result: { draft: { name: 'The Gilded Lily', aliases: [] }, structured: true },
  },
]

const allFrames: StreamFrame[] = [
  ...GOLDEN_STREAMS.flatMap((name) => loadFrameStream(name)),
  ...agentResultFrames,
]

describe('frame coverage', () => {
  it('the golden streams and the agent results cover every frame kind', () => {
    const kinds = new Set(allFrames.map((f) => f.kind))
    const declared = StreamFrameSchema.options.map((o) => o.shape.kind.value)
    expect([...kinds].sort()).toEqual([...declared].sort())
  })
})

describe('schema round-trip', () => {
  it.each(allFrames.map((f, i) => [i, f.kind, f] as const))('#%i %s', (_i, _kind, frame) => {
    expect(parseFrame(payloadOf(encodeFrame(new TextEncoder(), frame)))).toEqual(frame)
  })
})

describe('parseFrame', () => {
  it('skips keep-alive payloads and chunking artefacts', () => {
    expect(parseFrame('')).toBeNull()
    expect(parseFrame('[DONE]')).toBeNull()
    expect(parseFrame('{}')).toBeNull()
    expect(parseFrame('{not json')).toBeNull()
  })

  it('ignores an unknown kind, logging it once', () => {
    ;(logger.warn as jest.Mock).mockClear()
    expect(parseFrame('{"kind":"fromTheFuture","x":1}')).toBeNull()
    expect(parseFrame('{"kind":"fromTheFuture","x":2}')).toBeNull()
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('rejects a known kind with a missing field', () => {
    expect(parseFrame('{"kind":"handAnswered","participantId":"p","characterName":"Bo"}')).toBeNull()
  })

  it('rejects an agentResult whose result is not an object', () => {
    expect(parseFrame('{"kind":"agentResult","result":"A scene."}')).toBeNull()
    expect(parseFrame('{"kind":"agentResult","result":["A scene."]}')).toBeNull()
    expect(parseFrame('{"kind":"agentResult"}')).toBeNull()
  })
})

describe('encodeFrame', () => {
  it('logs a malformed frame in development and test', () => {
    ;(logger.error as jest.Mock).mockClear()
    encodeFrame(new TextEncoder(), { kind: 'content' } as unknown as StreamFrame)
    expect(logger.error).toHaveBeenCalledTimes(1)
  })

  it('a seated encoder tags every frame with its seat', () => {
    const encoder = seatedFrameEncoder('p-bo')
    const frame: StreamFrame = { kind: 'content', text: 'Rather' }
    const tagged = tagFrame(frame, 'p-bo')
    expect(tagged.seat).toEqual({ participantId: 'p-bo', concurrent: true })
    expect(parseFrame(payloadOf(encodeFrame(encoder, frame)))).toEqual(tagged)
  })

  it('a plain encoder writes the frame itself, untagged', () => {
    const frame: StreamFrame = { kind: 'toolResult', index: 0, name: 'run_sql', success: true, result: [] }
    expect(JSON.parse(payloadOf(encodeFrame(new TextEncoder(), frame)))).toEqual(frame)
  })
})

describe('observedFrameEncoder', () => {
  it('hands each frame, as a frame, to its observer and still encodes it', () => {
    const seen: StreamFrame[] = []
    const encoder = observedFrameEncoder((frame) => seen.push(frame))
    const frame: StreamFrame = { kind: 'toolsDetected', names: ['run_sql'], arguments: [{ sql: 'select 1' }] }

    const bytes = encodeFrame(encoder, frame)

    expect(seen).toEqual([frame])
    expect(JSON.parse(payloadOf(bytes))).toEqual(frame)
  })

  it('observes only its own frames, never another encoder\'s', () => {
    const seen: StreamFrame[] = []
    observedFrameEncoder((frame) => seen.push(frame))

    encodeFrame(new TextEncoder(), { kind: 'content', text: 'elsewhere' })

    expect(seen).toEqual([])
  })

  it('still sends the frame when the observer throws, and says so', () => {
    const encoder = observedFrameEncoder(() => {
      throw new Error('the log fell over')
    })
    const frame: StreamFrame = { kind: 'reasoning', text: 'thinking' }

    const bytes = encodeFrame(encoder, frame)

    expect(JSON.parse(payloadOf(bytes))).toEqual(frame)
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('frame observer threw'),
      expect.objectContaining({ kind: 'reasoning', error: 'the log fell over' }),
    )
  })
})

describe('doneLeavesNoReply', () => {
  it.each([
    ['finished', false], ['empty', false], ['skipped', true], ['yielded', true], ['stopped', true],
  ] as const)('%s → %s', (outcome, expected) => {
    expect(doneLeavesNoReply(outcome)).toBe(expected)
  })
})
