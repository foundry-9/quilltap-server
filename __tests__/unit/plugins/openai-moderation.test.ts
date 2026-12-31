/**
 * OpenAI moderation provider — the request it makes, and that it cannot hang.
 *
 * The host's gatekeeper awaits `moderate()` inline before an image is made and
 * sets no deadline of its own, so the plugin bounds the call and turns a
 * passed deadline into a thrown Error the gatekeeper falls back on.
 */

import { callBudgetMs } from '@quilltap/plugin-sdk/runtime'
import { moderationPlugin } from '@/plugins/dist/qtap-plugin-openai/moderation-provider'

const originalFetch = global.fetch
let fetchMock: jest.Mock

function answer(body: unknown, status = 200) {
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  })
}

const timeoutError = () => new DOMException('The operation was aborted due to timeout', 'TimeoutError')

beforeEach(() => {
  fetchMock = jest.fn()
  global.fetch = fetchMock as unknown as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
})

describe('OpenAI moderation', () => {
  it('posts the content to the moderations route with a deadline and maps categories', async () => {
    answer({
      id: 'modr_1',
      model: 'omni-moderation-latest',
      results: [{ flagged: true, categories: { violence: true, hate: false }, category_scores: { violence: 0.9, hate: 0.01 } }],
    })

    const result = await moderationPlugin.moderate('some text', 'key')

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.openai.com/v1/moderations')
    expect(init.method).toBe('POST')
    expect(init.headers.Authorization).toBe('Bearer key')
    expect(JSON.parse(init.body)).toEqual({ input: 'some text' })
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(result).toEqual({
      flagged: true,
      categories: [
        { category: 'violence', flagged: true, score: 0.9 },
        { category: 'hate', flagged: false, score: 0.01 },
      ],
    })
  })

  it('uses a Base URL it is given, an API root like the embedding provider\'s', async () => {
    answer({ results: [{ flagged: false, categories: {}, category_scores: {} }] })
    await expect(moderationPlugin.moderate('text', 'key', 'https://proxy.example/v1/')).resolves.toEqual({
      flagged: false,
      categories: [],
    })
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example/v1/moderations')
  })

  it.each([[{ results: [] }], [{}]])('throws when the answer holds no result, which is not a clean one: %j', async (body) => {
    answer(body)
    await expect(moderationPlugin.moderate('text', 'key')).rejects.toThrow('OpenAI moderation returned no result')
  })

  it('throws on an API error', async () => {
    answer({ error: { message: 'Incorrect API key' } }, 401)
    await expect(moderationPlugin.moderate('text', 'key')).rejects.toThrow('OpenAI moderation API error (401)')
  })

  it('says so when the deadline passes', async () => {
    fetchMock.mockRejectedValue(timeoutError())
    await expect(moderationPlugin.moderate('text', 'key')).rejects.toThrow(
      `OpenAI moderation did not answer within ${callBudgetMs('moderation') / 1000} seconds`
    )
  })

  it('bounds the key check too, and fails the key when it times out', async () => {
    answer({ results: [] })
    await expect(moderationPlugin.validateApiKey?.('key')).resolves.toBe(true)
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)

    fetchMock.mockRejectedValue(timeoutError())
    await expect(moderationPlugin.validateApiKey?.('key')).resolves.toBe(false)
  })
})
