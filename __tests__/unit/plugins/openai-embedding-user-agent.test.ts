/**
 * OpenAI embeddings (#487) — the single-text request carries the Quilltap
 * User-Agent, as the batch request and every other OpenAI request do.
 */

import { getQuilltapUserAgent } from '@quilltap/plugin-sdk/runtime'
import { createOpenAIEmbeddingProvider } from '@/plugins/dist/qtap-plugin-openai/embedding-provider'

const mockFetch = jest.fn() as jest.MockedFunction<typeof fetch>

function okResponse(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as Response
}

function sentHeaders(): Record<string, string> {
  const init = mockFetch.mock.calls[0]?.[1] as RequestInit | undefined
  return (init?.headers ?? {}) as Record<string, string>
}

describe('OpenAI embedding provider User-Agent', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    mockFetch.mockReset()
    global.fetch = mockFetch
  })

  afterAll(() => {
    global.fetch = originalFetch
  })

  it('sends the Quilltap User-Agent on a single-text embedding', async () => {
    mockFetch.mockResolvedValueOnce(okResponse({ data: [{ embedding: [0.1, 0.2] }] }))

    await createOpenAIEmbeddingProvider().generateEmbedding('hello', 'text-embedding-3-small', 'sk-test')

    expect(sentHeaders()['User-Agent']).toBe(getQuilltapUserAgent())
  })

  it('sends the Quilltap User-Agent on a batch embedding', async () => {
    mockFetch.mockResolvedValueOnce(okResponse({ data: [{ embedding: [0.1] }, { embedding: [0.2] }] }))

    await createOpenAIEmbeddingProvider().generateBatchEmbeddings!(['a', 'b'], 'text-embedding-3-small', 'sk-test')

    expect(sentHeaders()['User-Agent']).toBe(getQuilltapUserAgent())
  })
})
