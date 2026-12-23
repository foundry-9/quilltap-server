/**
 * Each kind of response stream, stopped by a lock (`stopRunsForLock`): it
 * ends, says so to the client in its own way, and sends nothing afterwards.
 */

jest.mock('@/lib/services/chat-message/regenerate-swipe.service', () => ({ regenerateMessageAsSwipe: jest.fn() }))

import { streamAgentRun } from '@/lib/api/agent-run-stream'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import { openNarrationStream } from '@/lib/chat/opening/narrator-frames'
import { createNdjsonStream } from '@/lib/export/ndjson-writer'
import { createLLMProvider } from '@/lib/llm'
import { withOutputCeiling } from '@/lib/llm/output-ceiling'
import { allowRunsAfterUnlock, holdRunsForLock, runStoppable, RunStoppedError, stopRunsForLock, untilRunStopped } from '@/lib/process/stoppable-runs'
import { publishOperationProgress } from '@/lib/progress/operation-progress'
import { operationProgressSseResponse } from '@/lib/progress/operation-progress-sse'
import { getRepositories } from '@/lib/repositories/factory'
import { regenerateMessageAsSwipe } from '@/lib/services/chat-message/regenerate-swipe.service'
import { streamSwipeRegeneration } from '@/lib/services/chat-message/regenerate-swipe-stream'
import { streamMessage } from '@/lib/services/chat-message/streaming.service'
import { openTurnStream } from '@/lib/services/chat-message/turn-stream'
import { createServiceLogger } from '@/lib/logging/create-logger'

const never = () => new Promise<never>(() => undefined)
const tick = () => new Promise((resolve) => setImmediate(resolve))

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text
    text += decoder.decode(value)
  }
}

afterEach(() => allowRunsAfterUnlock())

const CALL = {
  messages: [{ role: 'user', content: 'Hello' }],
  connectionProfile: { id: 'p', provider: 'OPENAI', modelName: 'm' },
  apiKey: '', modelParams: {}, tools: [], useNativeWebSearch: false, userId: 'u',
} as never

/** A provider that says one thing and then goes quiet. */
function quietProvider(): void {
  jest.mocked(createLLMProvider).mockResolvedValue({
    streamMessage: async function* () {
      yield { content: 'The lamp' }
      await never()
    },
  } as never)
}

describe('a Salon stream', () => {
  const two = [
    { id: 'a', type: 'CHARACTER', characterId: 'c1', status: 'active', controlledBy: 'llm', displayOrder: 0 },
    { id: 'b', type: 'CHARACTER', characterId: 'c2', status: 'active', controlledBy: 'llm', displayOrder: 1 },
    { id: 'u', type: 'CHARACTER', characterId: 'c3', status: 'active', controlledBy: 'user', displayOrder: 2 },
  ]

  it.each([
    ['is stopped as the operator\'s Stop stops it: the turn keeps what streamed, and the room is paused', 'done', 1],
    ['does not pause a chat still opening, whose opening is resumed', 'pending', 0],
  ])('%s', async (_name, openingState, pauses) => {
    quietProvider()
    const update = jest.fn(async () => undefined)
    jest.mocked(getRepositories).mockReturnValue({
      chats: {
        findById: async () => ({ id: 'chat-1', chatType: 'salon', participants: two }),
        getOpeningState: async () => ({ state: openingState, phase: null, plan: null }),
        update,
      },
    } as never)
    const read = readAll(openTurnStream('chat-1', async (controller, encoder) => {
      let kept = ''
      for await (const chunk of streamMessage(CALL)) kept += chunk.content ?? ''
      controller.enqueue(encoder.encode(`kept:${kept} stopped:${isCurrentTurnStopped()}`))
    }))
    await tick()
    await stopRunsForLock()

    expect(update.mock.calls).toEqual(pauses ? [['chat-1', { isPaused: true }]] : [])
    expect(await read).toBe('kept:The lamp stopped:true')
  })

  it('that asks to begin while the instance is locking is told so, and its body never runs', async () => {
    await stopRunsForLock()
    const body = jest.fn(async () => undefined)
    const text = await readAll(openTurnStream('chat-1', body))
    expect(body).not.toHaveBeenCalled()
    expect(text).toContain('RunStoppedError')
    expect(text).toContain('"userMessagePersisted":false')
  })
})

it('a model reply outside a Salon stream is never taken for a whole one', async () => {
  quietProvider()
  jest.mocked(regenerateMessageAsSwipe).mockImplementation(async () => {
    let text = ''
    for await (const chunk of streamMessage(CALL)) text += chunk.content ?? ''
    return { content: text } as never
  })
  const response = streamSwipeRegeneration({ targetMessage: { id: 'm' }, chat: { id: 'c' } } as never, '[Test]')
  const read = readAll(response.body!)
  await tick()
  await stopRunsForLock()

  const text = await read
  expect(text).toContain('Quilltap was locked')
  expect(text).not.toContain('swipeDone')
})

it('a run waiting on a model\'s whole answer stops waiting, and sends nothing more', async () => {
  const sendMessage = jest.fn(never)
  const provider = withOutputCeiling('TEST_PROVIDER', undefined, { sendMessage } as never)
  const run = runStoppable('wizard', async () => {
    await provider.sendMessage({ model: 'm', messages: [] } as never, '').catch(() => undefined)
    await provider.sendMessage({ model: 'm', messages: [] } as never, '')
  })
  const settled = expect(run).rejects.toBeInstanceOf(RunStoppedError)
  while (sendMessage.mock.calls.length === 0) await tick()
  await stopRunsForLock()
  await settled
  expect(sendMessage).toHaveBeenCalledTimes(1)
})

it('an agent run is aborted, and its client is told why', async () => {
  let seen: AbortSignal | undefined
  const response = streamAgentRun(new AbortController().signal, {
    label: 'Test run',
    failureMessage: 'It failed',
    logger: createServiceLogger('Test'),
    run: async (_controller, signal) => {
      seen = signal
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    },
  })
  const read = readAll(response.body!)
  await stopRunsForLock()
  expect(seen?.aborted).toBe(true)
  expect(await read).toContain('Quilltap was locked')
})

it('a narrated arrival ends', async () => {
  const read = readAll(openNarrationStream(() => untilRunStopped(never)))
  await stopRunsForLock()
  const text = await read
  expect(text).toContain('Quilltap was locked')
  expect(text).toContain('"done"')
})

it('a progress relay ends as an error, and relays nothing after it', async () => {
  const response = operationProgressSseResponse('op-1', { signal: new AbortController().signal } as Request)
  publishOperationProgress('op-1', { kind: 'status', message: 'working', ts: 1 } as never)
  const read = readAll(response.body!)
  await stopRunsForLock()
  publishOperationProgress('op-1', { kind: 'status', message: 'too late', ts: 2 } as never)

  const text = await read
  expect(text).toContain('working')
  expect(text).toContain('"kind":"error"')
  expect(text).not.toContain('too late')
})

describe('an export', () => {
  const open = () => createNdjsonStream({ type: 'characters', scope: 'selected', selectedIds: [] } as never)

  it('holds a lock off while it is being read, and lets go when it is done', async () => {
    const stream = open()
    const hold = holdRunsForLock()
    expect(hold).toMatchObject({ ok: false, reason: 'an export is being written' })
    await stream.cancel()
    if (!hold.ok) await hold.released
    expect(holdRunsForLock()).toEqual({ ok: true })
  })

  it('whose reader has stopped reading no longer does, and then fails rather than close short', async () => {
    jest.useFakeTimers()
    let stream: ReadableStream<Uint8Array>
    try {
      stream = open()
      await jest.advanceTimersByTimeAsync(60_000)
      expect(holdRunsForLock()).toEqual({ ok: true })
    } finally {
      jest.useRealTimers()
    }
    await stopRunsForLock(200)
    await expect(readAll(stream)).rejects.toThrow('Quilltap was locked')
  })
})
