/**
 * llama.cpp embedding provider.
 *
 * The response shapes and the "input is too large" error are the ones a
 * running llama-server (build b12774, started with `--embeddings`) returned.
 *
 * Asserted:
 *   - one text → `/v1/embeddings` under the server root, with the profile's
 *     key when it has one, and no `dimensions` field (the server ignores it)
 *   - an input over the server's batch size is shortened and retried, by the
 *     token counts in the server's own error — and gives up after a few tries
 *   - a non-finite or missing vector is refused, as is empty input
 *   - any other failure carries the server's message
 *   - the plugin and its manifest both declare embeddings
 */

import { LlamaCppEmbeddingProvider, parseInputTooLarge } from '@/plugins/dist/qtap-plugin-llamacpp/embedding-provider'

const { plugin } = require('../../../plugins/dist/qtap-plugin-llamacpp/index.js')

const TOO_LARGE = (tokens: number) => ({
  error: {
    code: 500,
    message: `input (${tokens} tokens) is too large to process. increase the physical batch size (current batch size: 512)`,
    type: 'server_error',
  },
})

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

const okEmbedding = (...given: unknown[]) => ({
  model: 'nomic-embed-text',
  object: 'list',
  usage: { prompt_tokens: 4, total_tokens: 4 },
  data: [{ index: 0, object: 'embedding', embedding: given.length > 0 ? given[0] : [0.6, 0.8, 0] }],
})

describe('llama.cpp embedding provider', () => {
  const originalFetch = global.fetch
  let fetchMock: jest.Mock
  let provider: LlamaCppEmbeddingProvider

  beforeEach(() => {
    provider = new LlamaCppEmbeddingProvider('http://localhost:9932/v1')
    fetchMock = jest.fn().mockResolvedValue(jsonResponse(okEmbedding()))
    global.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  const sent = (n = 0) => {
    const call = fetchMock.mock.calls[n] as any[]
    return { url: call[0], headers: call[1].headers, body: call[1].body ? JSON.parse(call[1].body) : undefined }
  }

  it('embeds one text and reports the vector the server returned', async () => {
    const result = await provider.generateEmbedding('hello world', 'nomic-embed-text', '', { dimensions: 256 })
    expect(sent().url).toBe('http://localhost:9932/v1/embeddings')
    expect(sent().body).toEqual({ model: 'nomic-embed-text', input: 'hello world' })
    expect(sent().headers.Authorization).toBeUndefined()
    expect(result).toEqual({
      embedding: [0.6, 0.8, 0],
      model: 'nomic-embed-text',
      dimensions: 3,
      usage: { promptTokens: 4, totalTokens: 4 },
    })
  })

  it('sends the key a profile holds', async () => {
    await provider.generateEmbedding('hello', 'm', 'sekrit')
    expect(sent().headers.Authorization).toBe('Bearer sekrit')
  })

  it('refuses empty input without calling the server', async () => {
    await expect(provider.generateEmbedding('   ', 'm', '')).rejects.toThrow('Cannot embed empty input')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  describe('an input over the server batch size', () => {
    it('reads the token counts out of the server error', () => {
      expect(parseInputTooLarge(TOO_LARGE(1502).error.message)).toEqual({ tokens: 1502, limit: 512 })
      expect(parseInputTooLarge('Loading model')).toBeNull()
      expect(parseInputTooLarge(undefined)).toBeNull()
    })

    it('is shortened in proportion and retried', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(TOO_LARGE(1024), 500))
        .mockResolvedValueOnce(jsonResponse(okEmbedding()))
      const text = 'word '.repeat(1000)
      const result = await provider.generateEmbedding(text, 'm', '')
      expect(fetchMock).toHaveBeenCalledTimes(2)
      // 512/1024 of the text, less the 10% headroom.
      expect(sent(1).body.input.length).toBe(Math.floor(text.length * 0.5 * 0.9))
      expect(text.startsWith(sent(1).body.input)).toBe(true)
      expect(result.dimensions).toBe(3)
    })

    it('keeps shortening while the server still refuses', async () => {
      fetchMock
        .mockResolvedValueOnce(jsonResponse(TOO_LARGE(2000), 500))
        .mockResolvedValueOnce(jsonResponse(TOO_LARGE(600), 500))
        .mockResolvedValueOnce(jsonResponse(okEmbedding()))
      await provider.generateEmbedding('word '.repeat(2000), 'm', '')
      expect(fetchMock).toHaveBeenCalledTimes(3)
      expect(sent(2).body.input.length).toBeLessThan(sent(1).body.input.length)
    })

    it('gives up rather than loop when shortening never helps', async () => {
      fetchMock.mockResolvedValue(jsonResponse(TOO_LARGE(9000), 500))
      await expect(provider.generateEmbedding('word '.repeat(9000), 'm', '')).rejects.toThrow('is too large to process')
      expect(fetchMock).toHaveBeenCalledTimes(5)
    })
  })

  it.each([
    ['a NaN component', [0.1, NaN]],
    ['an empty vector', []],
    ['no vector at all', undefined],
  ])('refuses %s', async (_label, embedding) => {
    fetchMock.mockResolvedValue(jsonResponse(okEmbedding(embedding)))
    await expect(provider.generateEmbedding('hello', 'm', '')).rejects.toThrow(/embedding/)
  })

  it('carries the server message when the server is not an embedding server', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ error: { code: 501, message: 'This server does not support embeddings. Start it with `--embeddings`', type: 'not_supported_error' } }, 501)
    )
    await expect(provider.generateEmbedding('hello', 'm', '')).rejects.toThrow(
      'llama.cpp API error: 501 This server does not support embeddings'
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('names the address when nothing answers', async () => {
    fetchMock.mockRejectedValue(new Error('fetch failed'))
    await expect(provider.generateEmbedding('hello', 'm', '')).rejects.toThrow(
      'No llama-server answered at http://localhost:9932 (fetch failed)'
    )
  })

  it('embeds a batch one text at a time, so each is truncated on its own', async () => {
    const results = await provider.generateBatchEmbeddings(['one', 'two', 'three'], 'm', '')
    expect(results).toHaveLength(3)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(sent(2).body.input).toBe('three')
  })

  it('lists the model the server was started with', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'nomic-embed-text', meta: { n_embd: 768 } }] }))
    await expect(provider.getAvailableModels('')).resolves.toEqual(['nomic-embed-text'])
    expect(sent().url).toBe('http://localhost:9932/v1/models')
  })

  it('lists nothing, rather than throw, when the server is down', async () => {
    fetchMock.mockRejectedValue(new Error('fetch failed'))
    await expect(provider.getAvailableModels('')).resolves.toEqual([])
    await expect(provider.isAvailable()).resolves.toBe(false)
  })

  it('is available once /health answers ok', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ status: 'ok' }))
    await expect(provider.isAvailable()).resolves.toBe(true)
    fetchMock.mockResolvedValue(jsonResponse({ error: { code: 503, message: 'Loading model' } }, 503))
    await expect(provider.isAvailable()).resolves.toBe(false)
  })

  it('is declared by the plugin and its manifest', () => {
    const manifest = require('../../../plugins/dist/qtap-plugin-llamacpp/manifest.json')
    // Contract 1: the embedding part is present exactly when the plugin offers embeddings.
    expect(plugin.embedding).toBeDefined()
    expect(manifest.providerConfig.capabilities.embeddings).toBe(true)
    expect(manifest.capabilities).toContain('EMBEDDING_PROVIDER')
    expect(plugin.embedding.createProvider('http://localhost:9932')).toBeInstanceOf(Object)
    expect(plugin.embedding.getModels()).toEqual([])
  })
})
