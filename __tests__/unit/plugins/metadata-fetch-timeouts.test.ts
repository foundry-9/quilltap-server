/**
 * Issue #432: metadata requests (connection checks, model lists, /api/show,
 * the NanoGPT catalog) must settle when the server accepts the connection and
 * never answers. The fetch mock below honors `signal` and otherwise hangs;
 * AbortSignal.timeout is shortened so the real deadline is not waited out.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { OllamaProvider } from '@/plugins/dist/qtap-plugin-ollama/provider'
import { OllamaEmbeddingProvider } from '@/plugins/dist/qtap-plugin-ollama/embedding-provider'
import { fetchOllamaModelCatalog } from '@/plugins/dist/qtap-plugin-ollama/model-catalog'
import { fetchNanoGPTModelCatalog } from '@/plugins/dist/qtap-plugin-nanogpt/model-catalog'
import { NANOGPT_CHECK_TIMEOUT_MS } from '@/plugins/dist/qtap-plugin-nanogpt/models'

const realTimeout = AbortSignal.timeout.bind(AbortSignal)
let requestedTimeouts: number[]
let fetchUrls: string[]
let originalFetch: typeof fetch

beforeEach(() => {
  requestedTimeouts = []
  fetchUrls = []
  originalFetch = global.fetch
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    requestedTimeouts.push(ms)
    return realTimeout(20)
  })
  // Never answers; rejects only when its signal fires.
  global.fetch = jest.fn((input: unknown, init?: RequestInit) => {
    fetchUrls.push(String(input))
    return new Promise((_resolve, reject) => {
      const signal = init?.signal
      if (!signal) return // an unbounded request would hang here
      signal.addEventListener('abort', () => reject(signal.reason))
    })
  }) as unknown as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
  jest.restoreAllMocks()
})

describe('Ollama metadata requests time out', () => {
  const base = 'http://localhost:11434'

  it('validateApiKey answers false', async () => {
    await expect(new OllamaProvider(base).validateApiKey('')).resolves.toBe(false)
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('getAvailableModels answers an empty list', async () => {
    await expect(new OllamaProvider(base).getAvailableModels('')).resolves.toEqual([])
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('embedding getAvailableModels answers an empty list', async () => {
    await expect(new OllamaEmbeddingProvider(base).getAvailableModels()).resolves.toEqual([])
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('embedding isAvailable answers false', async () => {
    await expect(new OllamaEmbeddingProvider(base).isAvailable()).resolves.toBe(false)
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('embedding /api/show lookup falls back to the default context length', async () => {
    const provider = new OllamaEmbeddingProvider(base) as unknown as {
      fetchModelNumCtx(model: string): Promise<{ numCtx: number; derived: boolean }>
    }
    const result = await provider.fetchModelNumCtx('nomic-embed-text')
    expect(result.derived).toBe(false)
    expect(requestedTimeouts).toHaveLength(1)
  })

  it('the model catalog rejects', async () => {
    await expect(fetchOllamaModelCatalog(base)).rejects.toBeDefined()
    expect(requestedTimeouts).toHaveLength(1)
  })
})

describe('NanoGPT model catalog', () => {
  it('rejects when the endpoint never answers, using the check timeout', async () => {
    await expect(fetchNanoGPTModelCatalog('key')).rejects.toBeDefined()
    expect(requestedTimeouts).toEqual([NANOGPT_CHECK_TIMEOUT_MS])
  })

  it("honors a profile's Base URL", async () => {
    await expect(fetchNanoGPTModelCatalog('key', 'https://proxy.example/v1/')).rejects.toBeDefined()
    expect(fetchUrls).toEqual(['https://proxy.example/v1/models?detailed=true'])
  })

  it('uses the default gateway when no Base URL is given', async () => {
    await expect(fetchNanoGPTModelCatalog('')).rejects.toBeDefined()
    expect(fetchUrls[0]).toBe('https://api.nano-gpt.com/api/v1/models?detailed=true')
  })
})
