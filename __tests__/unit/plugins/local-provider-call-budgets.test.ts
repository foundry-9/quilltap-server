/**
 * How long each non-chat call of the two local providers, llama.cpp and
 * Ollama, may take (refactor-4-17-first-party-plugins.md §5.5, §6 Phase 8).
 *
 * Phase 8 moves both onto the SDK's call-budget table, replacing a plugin's
 * own limit only where the table's is not shorter: Ollama's 15-second
 * metadata limit equals the table's `keyCheck` and `modelList`, and
 * llama.cpp's 120-second embedding limit equals `embedding`. llama.cpp keeps
 * its 10-second metadata limit as a shorter override, and its 30-second limit
 * on a model-management command, for which the table has no kind. Ollama's
 * embedding request, bounded at the interim five minutes since #484, takes the
 * table's two minutes like llama.cpp's.
 *
 * Every call here is answered at once; the test reads the budget each request
 * asked for, in order.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { LlamaCppEmbeddingProvider } from '@/plugins/dist/qtap-plugin-llamacpp/embedding-provider'
import { fetchLlamaCppModelCatalog } from '@/plugins/dist/qtap-plugin-llamacpp/model-catalog'
import { modelManagement } from '@/plugins/dist/qtap-plugin-llamacpp/model-management'
import { LlamaCppProvider } from '@/plugins/dist/qtap-plugin-llamacpp/provider'
import { OllamaEmbeddingProvider } from '@/plugins/dist/qtap-plugin-ollama/embedding-provider'
import { fetchOllamaModelCatalog } from '@/plugins/dist/qtap-plugin-ollama/model-catalog'
import { OllamaProvider } from '@/plugins/dist/qtap-plugin-ollama/provider'

const LLAMA = 'http://localhost:9931'
const OLLAMA = 'http://localhost:11434'

let budgets: number[]
let originalFetch: typeof fetch

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

/** A canned answer for every route the two plugins ask about. */
function answer(url: string): Response {
  const path = new URL(url).pathname
  switch (path) {
    case '/health':
      return json({ status: 'ok' })
    case '/props':
      return json({ role: 'router', default_generation_settings: { n_ctx: 4096 } })
    case '/v1/models':
      return json({ data: [{ id: 'qwen' }] })
    case '/v1/embeddings':
      return json({ data: [{ embedding: [0.1, 0.2] }] })
    case '/models/load':
      return json({ success: true })
    case '/api/tags':
      return json({ models: [{ name: 'nomic-embed-text' }] })
    case '/api/show':
      return json({ capabilities: ['completion'], model_info: { 'general.architecture': 'llama', 'llama.context_length': 8192 } })
    case '/api/embed':
      return json({ embeddings: [[0.1, 0.2]] })
    default:
      return new Response('not found', { status: 404 })
  }
}

beforeEach(() => {
  budgets = []
  originalFetch = global.fetch
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    budgets.push(ms)
    return realTimeout(60_000)
  })
  global.fetch = jest.fn(async (input: unknown) => answer(String(input))) as unknown as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
  jest.restoreAllMocks()
})

describe('llama.cpp', () => {
  it('checks a key at 10 s per request', async () => {
    await expect(new LlamaCppProvider(LLAMA).validateApiKey('')).resolves.toBe(true)
    expect(budgets).toEqual([10_000, 10_000])
  })

  it('lists models at 10 s', async () => {
    await expect(new LlamaCppProvider(LLAMA).getAvailableModels('')).resolves.toEqual(['qwen'])
    expect(budgets).toEqual([10_000])
  })

  it('reads the model catalog at 10 s per request', async () => {
    await fetchLlamaCppModelCatalog(LLAMA, '')
    expect(budgets).toEqual([10_000, 10_000])
  })

  it('embeds at 120 s', async () => {
    await new LlamaCppEmbeddingProvider(LLAMA).generateEmbedding('hello', 'nomic', '')
    expect(budgets).toEqual([120_000])
  })

  it('asks an embedding server for its models and health at 10 s', async () => {
    const provider = new LlamaCppEmbeddingProvider(LLAMA)
    await provider.getAvailableModels('')
    await provider.isAvailable('')
    expect(budgets).toEqual([10_000, 10_000])
  })

  it('reads a router at 10 s and sends a management command at 30 s', async () => {
    await modelManagement.load('', LLAMA, 'qwen')
    expect(budgets).toEqual([10_000, 30_000])
  })
})

describe('Ollama', () => {
  it('checks the server at 15 s', async () => {
    await expect(new OllamaProvider(OLLAMA).validateApiKey('')).resolves.toBe(true)
    expect(budgets).toEqual([15_000])
  })

  it('lists models at 15 s per request: the list, then what each model can do', async () => {
    await expect(new OllamaProvider(OLLAMA).getAvailableModels('')).resolves.toEqual(['nomic-embed-text'])
    expect(budgets).toEqual([15_000, 15_000])
  })

  it('reads the model catalog at 15 s per request', async () => {
    await fetchOllamaModelCatalog(OLLAMA)
    expect(budgets).toEqual([15_000, 15_000])
  })

  it('looks the model up at 15 s and embeds at 120 s', async () => {
    await new OllamaEmbeddingProvider(OLLAMA).generateEmbedding('hello', 'budget-test-model', '')
    expect(budgets).toEqual([15_000, 120_000])
  })

  it('asks for embedding models and health at 15 s per request', async () => {
    const provider = new OllamaEmbeddingProvider(OLLAMA)
    await provider.getAvailableModels()
    await provider.isAvailable()
    expect(budgets).toEqual([15_000, 15_000, 15_000])
  })
})
