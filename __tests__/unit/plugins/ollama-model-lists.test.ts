/**
 * Which installed Ollama models each list offers (#992): the chat list leaves
 * out a model that only embeds, the embedding list leaves out one that does
 * not, and a model the server does not describe stays in both.
 */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'
import { OllamaEmbeddingProvider } from '@/plugins/dist/qtap-plugin-ollama/embedding-provider'
import { fetchOllamaModelCatalog } from '@/plugins/dist/qtap-plugin-ollama/model-catalog'
import { OllamaProvider } from '@/plugins/dist/qtap-plugin-ollama/provider'

const BASE = 'http://attic.local:11434'
const originalFetch = global.fetch

/** Each installed model and its /api/show answer; a number is a refusal's status. */
let installed: Record<string, { capabilities?: string[] } | number>

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  installed = {
    'talker:7b': { capabilities: ['completion', 'tools'] },
    'filing-clerk:latest': { capabilities: ['embedding'] },
    'both-hands:latest': { capabilities: ['completion', 'embedding'] },
  }
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    const { pathname } = new URL(String(input))
    if (pathname === '/api/tags') return json({ models: Object.keys(installed).map((name) => ({ name })) })
    if (pathname === '/api/show') {
      const answer = installed[(JSON.parse(String(init?.body)) as { model: string }).model]
      return typeof answer === 'number' ? json({ error: 'no' }, answer) : json(answer)
    }
    return json({}, 404)
  }) as unknown as typeof fetch
})

afterEach(() => {
  global.fetch = originalFetch
})

const chatList = () => new OllamaProvider(BASE).getAvailableModels('')
const embeddingList = () => new OllamaEmbeddingProvider(BASE).getAvailableModels()

describe('Ollama model lists', () => {
  it('offer each model only for the work it can do', async () => {
    await expect(chatList()).resolves.toEqual(['talker:7b', 'both-hands:latest'])
    await expect(embeddingList()).resolves.toEqual(['filing-clerk:latest', 'both-hands:latest'])
  })

  it('keep a model whose capabilities the server does not report', async () => {
    installed = { 'old-server:latest': {} }
    await expect(chatList()).resolves.toEqual(['old-server:latest'])
    await expect(embeddingList()).resolves.toEqual(['old-server:latest'])
  })

  it('keep a model the server will not describe, and go on with the rest', async () => {
    installed['broken:latest'] = 500
    await expect(chatList()).resolves.toEqual(['talker:7b', 'both-hands:latest', 'broken:latest'])
    await expect(embeddingList()).resolves.toEqual(['filing-clerk:latest', 'both-hands:latest', 'broken:latest'])
  })

  it('leave the catalog as strict as it was: one refused lookup fails it', async () => {
    expect((await fetchOllamaModelCatalog(BASE)).map((m) => m.id)).toEqual(['talker:7b', 'both-hands:latest'])
    installed['broken:latest'] = 500
    await expect(fetchOllamaModelCatalog(BASE)).rejects.toThrow('Ollama /api/show failed for broken:latest: 500')
  })
})
