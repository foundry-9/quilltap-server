/**
 * @jest-environment node
 *
 * Google's automatic continuation keeps the call's time limit per request, as
 * `@google/genai` armed its timeout per attempt (refactor-4-17 spec 2 Phase
 * 11, owner 2026-12-08: port continuation): each resumed request gets a fresh
 * signal and its own `X-Server-Timeout`, and a request that runs out of time
 * ends the call instead of being retried.
 */

import type { LLMParams, StreamChunk } from '@quilltap/plugin-sdk'
import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'

const BUDGET_MS = 30_000

function sse(events: unknown[]): Response {
  const text = events.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join('')
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

const firstHalf = {
  candidates: [
    {
      content: { parts: [{ text: 'The first half, ' }], role: 'model' },
      finishReason: 'CONTINUATION',
      continuationToken: 'Y29udGludWU=',
      index: 0,
    },
  ],
  usageMetadata: { promptTokenCount: 18, candidatesTokenCount: 4, totalTokenCount: 22 },
}

const params = {
  model: 'gemini-2.0-flash',
  messages: [{ role: 'user', content: 'When does the lamp need trimming?' }],
  requestTimeoutMs: BUDGET_MS,
} as LLMParams

let originalFetch: typeof fetch
let requests: Array<{ body: Record<string, unknown>; timeoutHeader: string | null; signal?: AbortSignal }>

beforeEach(() => {
  jest.useFakeTimers()
  originalFetch = global.fetch
  requests = []
  // A timeout signal on the fake clock.
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms)
    return controller.signal
  })
})

afterEach(() => {
  global.fetch = originalFetch
  jest.useRealTimers()
  jest.restoreAllMocks()
})

/** The first request answers the first half; later ones as `later` says. */
function fakeFetch(later: (signal: AbortSignal | undefined, index: number) => Promise<Response>): void {
  global.fetch = (async (_input: unknown, init?: RequestInit) => {
    const headers = new Headers(init?.headers)
    requests.push({ body: JSON.parse(String(init?.body)), timeoutHeader: headers.get('x-server-timeout'), signal: init?.signal ?? undefined })
    const index = requests.length - 1
    return index === 0 ? sse([firstHalf]) : later(init?.signal ?? undefined, index)
  }) as typeof fetch
}

/** Never answers; rejects when its signal fires. */
function hang(signal: AbortSignal | undefined): Promise<Response> {
  return new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
}

describe('Google continuation within the call budget', () => {
  it('gives each resumed request a fresh signal and the timeout header', async () => {
    // The second request answers just before its own budget runs out: a
    // budget shared with the first request would already have expired.
    fakeFetch(
      (_signal, index) =>
        new Promise((resolve) =>
          setTimeout(
            () =>
              resolve(
                sse([
                  {
                    candidates: [{ content: { parts: [{ text: `part ${index + 1}` }], role: 'model' }, finishReason: 'STOP', index: 0 }],
                  },
                ])
              ),
            BUDGET_MS - 1
          )
        )
    )
    const chunks: StreamChunk[] = []
    const run = (async () => {
      for await (const chunk of new GoogleProvider().streamMessage(params, 'k')) chunks.push(chunk)
    })()
    await jest.advanceTimersByTimeAsync(BUDGET_MS - 1)
    await run

    expect(requests).toHaveLength(2)
    expect(requests.map((r) => r.timeoutHeader)).toEqual(['30', '30'])
    expect(requests[1].body.continuationToken).toBe('Y29udGludWU=')
    expect(requests[0].signal).toBeDefined()
    expect(requests[1].signal).toBeDefined()
    expect(requests[1].signal).not.toBe(requests[0].signal)
    expect(chunks.filter((c) => !c.done).map((c) => c.content)).toEqual(['The first half, ', 'part 2'])
  })

  it('ends a stream whose resumed request runs out of time, without retrying it', async () => {
    fakeFetch((signal) => hang(signal))
    const chunks: StreamChunk[] = []
    let failure: unknown
    const run = (async () => {
      for await (const chunk of new GoogleProvider().streamMessage(params, 'k')) chunks.push(chunk)
    })().catch((error: unknown) => {
      failure = error
    })
    await jest.advanceTimersByTimeAsync(BUDGET_MS)
    await run

    expect(requests).toHaveLength(2)
    expect((failure as Error).name).toBe('TimeoutError')
    expect(chunks.map((c) => c.content)).toEqual(['The first half, '])
  })

  it('ends an answered call whose resumed request runs out of time', async () => {
    global.fetch = (async (_input: unknown, init?: RequestInit) => {
      requests.push({ body: JSON.parse(String(init?.body)), timeoutHeader: new Headers(init?.headers).get('x-server-timeout'), signal: init?.signal ?? undefined })
      return requests.length === 1
        ? new Response(JSON.stringify(firstHalf), { status: 200, headers: { 'Content-Type': 'application/json' } })
        : hang(init?.signal ?? undefined)
    }) as typeof fetch
    let failure: unknown
    const run = new GoogleProvider().sendMessage(params, 'k').catch((error: unknown) => {
      failure = error
    })
    await jest.advanceTimersByTimeAsync(BUDGET_MS)
    await run

    expect(requests).toHaveLength(2)
    expect(requests.map((r) => r.timeoutHeader)).toEqual(['30', '30'])
    expect((failure as Error).name).toBe('TimeoutError')
  })
})
