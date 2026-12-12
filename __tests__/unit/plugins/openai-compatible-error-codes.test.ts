/**
 * @jest-environment node
 *
 * `OpenAICompatibleProvider` (`@quilltap/plugin-sdk/openai-compatible`) gives
 * a failed chat call the contract's error code (#580), so the host's
 * code-first classification (`classifyFallbackTrigger`) is reached by a real
 * plugin: 401 and 403 are `AUTH`, 404 `MODEL_NOT_FOUND`, 429 `RATE_LIMIT`
 * (with the server's `retry-after` as `retryAfterMs`), a connection failure or
 * a timeout `NETWORK`. Anything else keeps no contract code.
 *
 * The error is the OpenAI SDK's own, with the code set on it: its message, its
 * status, its class and the server's error body (`error.code`, which the
 * Concierge's refusal check reads) are as they were.
 *
 * The mapping is `/runtime`'s `errorCodeForStatus` and `retryAfterMsFrom`
 * (new in SDK 1.1.0), which a plugin on its own `fetch` uses too.
 *
 * The real `openai` package (the setup file and `moduleNameMapper` stand a
 * mock in for it everywhere else) runs against a fake `fetch`.
 */

jest.mock('openai', () =>
  jest.requireActual(require('path').join(process.cwd(), 'node_modules', 'openai', 'index.js')),
)


import OpenAI from 'openai'
import { PLUGIN_ERROR_CODES, type LLMParams } from '@quilltap/plugin-sdk'
import { errorCodeForStatus, retryAfterMsFrom } from '@quilltap/plugin-sdk/runtime'
import { OpenAICompatibleProvider } from '@quilltap/plugin-sdk/openai-compatible'
import { classifyFallbackTrigger } from '@/lib/llm/fallback/engine'
import { classifyRefusal } from '@/lib/services/dangerous-content/refusal'

const mockFetch = jest.fn() as jest.MockedFunction<typeof fetch>
let originalFetch: typeof fetch

beforeEach(() => {
  originalFetch = global.fetch
  global.fetch = mockFetch as unknown as typeof fetch
  mockFetch.mockReset()
})

afterEach(() => {
  global.fetch = originalFetch
})

const provider = () => new OpenAICompatibleProvider({ baseUrl: 'https://api.example.test/v1', providerName: 'Brass', requireApiKey: true })

/** A chat call with its own budget, so the OpenAI SDK makes one attempt and no retries. */
const params = (requestTimeoutMs = 5_000): LLMParams => ({
  model: 'brass-1',
  messages: [{ role: 'user', content: 'Hello' }],
  requestTimeoutMs,
})

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
}

/** What `sendMessage` threw. */
async function sendFails(p = params()): Promise<Record<string, unknown> & Error> {
  try {
    await provider().sendMessage(p, 'key')
  } catch (error) {
    return error as Record<string, unknown> & Error
  }
  throw new Error('sendMessage did not throw')
}

/** What `streamMessage` threw. */
async function streamFails(): Promise<Record<string, unknown> & Error> {
  try {
    for await (const chunk of provider().streamMessage(params(), 'key')) void chunk
  } catch (error) {
    return error as Record<string, unknown> & Error
  }
  throw new Error('streamMessage did not throw')
}

describe('the code a failed call carries', () => {
  it.each([
    [401, PLUGIN_ERROR_CODES.AUTH, { error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }],
    [403, PLUGIN_ERROR_CODES.AUTH, { error: { message: 'Country, region, or territory not supported', code: 'unsupported_country' } }],
    [404, PLUGIN_ERROR_CODES.MODEL_NOT_FOUND, { error: { message: 'The model `brass-9` does not exist', code: 'model_not_found' } }],
    [429, PLUGIN_ERROR_CODES.RATE_LIMIT, { error: { message: 'Rate limit reached for requests', code: 'rate_limit_exceeded' } }],
  ])('HTTP %i is %s, on the OpenAI SDK’s own error', async (status, code, body) => {
    mockFetch.mockResolvedValueOnce(answer(status, body))
    const error = await sendFails()
    expect(error.code).toBe(code)
    expect(error).toBeInstanceOf(OpenAI.APIError)
    expect(error.status).toBe(status)
    expect(error.message).toBe(`${status} ${body.error.message}`)
    // The server's own code stays where the OpenAI SDK put it.
    expect((error.error as { code: string }).code).toBe(body.error.code)
  })

  it('a 429 carries the server’s retry-after as retryAfterMs', async () => {
    mockFetch.mockResolvedValueOnce(answer(429, { error: { message: 'Slow down' } }, { 'retry-after': '7' }))
    expect((await sendFails()).retryAfterMs).toBe(7_000)
    mockFetch.mockResolvedValueOnce(answer(429, { error: { message: 'Slow down' } }, { 'retry-after-ms': '1500' }))
    expect((await sendFails()).retryAfterMs).toBe(1_500)
    mockFetch.mockResolvedValueOnce(answer(429, { error: { message: 'Slow down' } }))
    expect(await sendFails()).not.toHaveProperty('retryAfterMs')
  })

  it.each([400, 409, 422, 500, 503])('HTTP %i keeps no contract code', async (status) => {
    mockFetch.mockResolvedValueOnce(answer(status, { error: { message: 'Something about the request', code: 'some_vendor_code' } }))
    const error = await sendFails()
    expect(error.status).toBe(status)
    expect(error.code).toBe('some_vendor_code')
  })

  it('a connection failure is NETWORK', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'))
    const error = await sendFails()
    expect(error).toBeInstanceOf(OpenAI.APIConnectionError)
    expect(error.code).toBe(PLUGIN_ERROR_CODES.NETWORK)
    expect(error.message).toBe('Connection error.')
  })

  it('a timeout is NETWORK', async () => {
    mockFetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })))
        }),
    )
    const error = await sendFails(params(30))
    expect(error).toBeInstanceOf(OpenAI.APIConnectionTimeoutError)
    expect(error.code).toBe(PLUGIN_ERROR_CODES.NETWORK)
  })

  it('a streamed call is coded the same way', async () => {
    mockFetch.mockResolvedValueOnce(answer(401, { error: { message: 'Incorrect API key provided' } }))
    const error = await streamFails()
    expect(error.code).toBe(PLUGIN_ERROR_CODES.AUTH)
    expect(error.status).toBe(401)
  })
})

describe('what the host decides from it', () => {
  it.each([
    [401, { error: { message: 'Incorrect API key provided' } }, 'auth'],
    [403, { error: { message: 'Country, region, or territory not supported' } }, 'auth'],
    [404, { error: { message: 'The model `brass-9` does not exist' } }, 'model-missing'],
    [404, { error: { message: 'Not Found' } }, 'model-missing'],
    [429, { error: { message: 'Rate limit reached for brass-1 on tokens per min (TPM): Limit 30000, Used 29000, Requested 2000.' } }, 'rate-limit'],
    [400, { error: { message: 'Invalid value for temperature' } }, null],
    [500, { error: { message: 'The server had an error while processing your request' } }, 'provider-error'],
  ])('HTTP %i %j: %s', async (status, body, trigger) => {
    mockFetch.mockResolvedValueOnce(answer(status, body))
    expect(classifyFallbackTrigger(await sendFails())).toBe(trigger)
  })

  it('a connection failure and a timeout are network', async () => {
    mockFetch.mockRejectedValueOnce(new TypeError('fetch failed'))
    expect(classifyFallbackTrigger(await sendFails())).toBe('network')
    mockFetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })))
        }),
    )
    expect(classifyFallbackTrigger(await sendFails(params(30)))).toBe('network')
  })

  it('a refusal sent with a coded status is still a refusal', async () => {
    mockFetch.mockResolvedValueOnce(
      answer(403, { error: { message: 'Your request was rejected', code: 'content_policy_violation' } }),
    )
    const error = await sendFails()
    expect(error.code).toBe(PLUGIN_ERROR_CODES.AUTH)
    expect(classifyRefusal({ error }).refused).toBe(true)
    expect(classifyFallbackTrigger(error)).toBe('moderation-refusal')
  })

  it('a refusal stated in the message of a coded status is still a refusal', async () => {
    mockFetch.mockResolvedValueOnce(answer(403, { error: { message: 'Blocked by the safety system' } }))
    expect(classifyFallbackTrigger(await sendFails())).toBe('moderation-refusal')
  })
})

// #604: the missing-key guard throws before any request, so the status
// mapping never sees it; from SDK 1.2.0 it carries `AUTH` itself.
describe('a call with no key where one is required', () => {
  async function firstThrow(call: () => Promise<unknown>): Promise<Record<string, unknown> & Error> {
    try {
      await call()
    } catch (error) {
      return error as Record<string, unknown> & Error
    }
    throw new Error('the call did not throw')
  }

  it('sendMessage throws AUTH, before any request', async () => {
    const error = await firstThrow(() => provider().sendMessage(params(), ''))
    expect(error.code).toBe(PLUGIN_ERROR_CODES.AUTH)
    expect(error.message).toBe('Brass provider requires an API key')
    expect(mockFetch).not.toHaveBeenCalled()
    expect(classifyFallbackTrigger(error)).toBe('auth')
  })

  it('streamMessage throws AUTH, before any request', async () => {
    const error = await firstThrow(async () => {
      for await (const chunk of provider().streamMessage(params(), '')) void chunk
    })
    expect(error.code).toBe(PLUGIN_ERROR_CODES.AUTH)
    expect(mockFetch).not.toHaveBeenCalled()
  })

  it('a provider that needs no key is not refused', async () => {
    mockFetch.mockResolvedValueOnce(
      answer(200, { id: 'x', object: 'chat.completion', created: 0, model: 'brass-1', choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }] }),
    )
    const local = new OpenAICompatibleProvider({ baseUrl: 'https://api.example.test/v1', providerName: 'Brass' })
    await expect(local.sendMessage(params(), '')).resolves.toMatchObject({ content: 'Hi' })
  })
})

describe('the runtime helpers', () => {
  it('errorCodeForStatus', () => {
    expect([401, 403, 404, 429].map(errorCodeForStatus)).toEqual(['AUTH', 'AUTH', 'MODEL_NOT_FOUND', 'RATE_LIMIT'])
    expect([200, 400, 402, 408, 409, 413, 422, 500, 502, 503, 504].map(errorCodeForStatus)).toEqual(
      Array(11).fill(undefined),
    )
  })

  it('retryAfterMsFrom', () => {
    const now = Date.parse('2026-12-10T12:00:00Z')
    expect(retryAfterMsFrom(new Headers({ 'retry-after': '3' }), now)).toBe(3_000)
    expect(retryAfterMsFrom(new Headers({ 'retry-after': '1.5' }), now)).toBe(1_500)
    expect(retryAfterMsFrom(new Headers({ 'retry-after-ms': '250', 'retry-after': '9' }), now)).toBe(250)
    expect(retryAfterMsFrom(new Headers({ 'retry-after': 'Thu, 10 Dec 2026 12:00:20 GMT' }), now)).toBe(20_000)
    expect(retryAfterMsFrom(new Headers({ 'retry-after': 'Thu, 10 Dec 2026 11:00:00 GMT' }), now)).toBe(0)
    expect(retryAfterMsFrom(new Headers({ 'retry-after': 'soon' }), now)).toBeUndefined()
    expect(retryAfterMsFrom(new Headers({ 'retry-after-ms': 'soon' }), now)).toBeUndefined()
    expect(retryAfterMsFrom(new Headers(), now)).toBeUndefined()
    expect(retryAfterMsFrom(undefined)).toBeUndefined()
  })
})
