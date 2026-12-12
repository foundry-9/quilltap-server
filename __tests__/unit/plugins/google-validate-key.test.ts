/**
 * @jest-environment node
 *
 * Google key check (#485) — a key is proven by listing models, never by a
 * generation.
 *
 * `validateApiKey` used to call `generateContent` on a hard-coded model and
 * read any failure as a bad key: a retired model, a model the key's project
 * cannot use, or an exhausted quota all reported a valid key as invalid, and
 * every check spent a generation. `fetch` is replaced; nothing here reaches
 * the network.
 */

import { GoogleProvider } from '@/plugins/dist/qtap-plugin-google/provider'

let requests: Array<{ url: string; method: string }>
let answer: (url: string) => Response
let originalFetch: typeof fetch

beforeEach(() => {
  requests = []
  originalFetch = global.fetch
  global.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    requests.push({ url, method: init?.method ?? 'GET' })
    return answer(url)
  }) as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
})

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

describe('GoogleProvider.validateApiKey', () => {
  it('accepts a key whose model list loads, even when the old probe model is gone', async () => {
    answer = (url) =>
      url.includes(':generateContent')
        ? json(404, { error: { code: 404, message: 'models/gemini-2.5-flash is not found for API version v1beta', status: 'NOT_FOUND' } })
        : json(200, { models: [{ name: 'models/gemini-3-pro', supportedGenerationMethods: ['generateContent'] }] })

    await expect(new GoogleProvider().validateApiKey('valid-key')).resolves.toBe(true)
    expect(requests).toEqual([{ url: 'https://generativelanguage.googleapis.com/v1beta/models', method: 'GET' }])
  })

  it('rejects a key when the model list throws', async () => {
    answer = () => json(400, { error: { code: 400, message: 'API key not valid', status: 'INVALID_ARGUMENT' } })

    await expect(new GoogleProvider().validateApiKey('bad-key')).resolves.toBe(false)
    expect(requests.every((r) => !r.url.includes(':generateContent'))).toBe(true)
  })
})
