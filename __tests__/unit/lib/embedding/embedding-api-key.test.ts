/**
 * Which API key an embedding call sends.
 *
 * Three kinds of provider: one that requires a key (OpenAI), one that neither
 * requires nor accepts one (Ollama), and one that accepts a key without
 * requiring it (llama.cpp behind `--api-key`). The third used to be sent out
 * unauthenticated, because the key was looked up only when required.
 */

jest.unmock('@/lib/embedding/embedding-service')

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: {
    createEmbeddingProvider: jest.fn(),
    getProvider: jest.fn(),
  },
}))

import { generateEmbedding } from '@/lib/embedding/embedding-service'
import { getRepositories } from '@/lib/repositories/factory'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { EmbeddingProfileProviderEnum } from '@/lib/schemas/common.types'
import type { EmbeddingProfile } from '@/lib/schemas/types'

const mockGetRepositories = getRepositories as jest.Mock
const mockCreate = providerRegistry.createEmbeddingProvider as jest.Mock
const mockGetProvider = providerRegistry.getProvider as jest.Mock

const CONFIGS: Record<string, { requiresApiKey: boolean; acceptsApiKey?: boolean }> = {
  OPENAI: { requiresApiKey: true },
  OLLAMA: { requiresApiKey: false },
  LLAMA_CPP: { requiresApiKey: false, acceptsApiKey: true },
}

function profile(provider: string, apiKeyId: string | null): EmbeddingProfile {
  const now = new Date().toISOString()
  return {
    id: 'p-1',
    name: 'p',
    provider,
    apiKeyId,
    baseUrl: 'http://localhost:9932',
    modelName: 'nomic-embed-text',
    dimensions: null,
    isDefault: true,
    tags: [],
    createdAt: now,
    updatedAt: now,
  } as unknown as EmbeddingProfile
}

describe('embedding API key resolution', () => {
  const generate = jest.fn()
  const findApiKeyById = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    generate.mockResolvedValue({ embedding: [0.6, 0.8], model: 'nomic-embed-text', dimensions: 2 })
    mockCreate.mockReturnValue({ generateEmbedding: generate })
    mockGetProvider.mockImplementation((name: string) => (CONFIGS[name] ? { config: CONFIGS[name] } : null))
    mockGetRepositories.mockReturnValue({ connections: { findApiKeyById } })
    findApiKeyById.mockResolvedValue({ key_value: 'sekrit' })
  })

  const keySent = () => generate.mock.calls[0][2]

  it('accepts llama.cpp as an embedding provider', () => {
    // The provider is an open string now (#511); a bundled name still parses.
    expect(EmbeddingProfileProviderEnum.safeParse('LLAMA_CPP')).toMatchObject({ success: true, data: 'LLAMA_CPP' })
  })

  it('sends the key a llama.cpp profile names', async () => {
    await generateEmbedding('hello', profile('LLAMA_CPP', 'k1'))
    expect(keySent()).toBe('sekrit')
    expect(mockCreate).toHaveBeenCalledWith('LLAMA_CPP', 'http://localhost:9932')
  })

  it('sends no key for a llama.cpp profile that names none', async () => {
    await generateEmbedding('hello', profile('LLAMA_CPP', null))
    expect(keySent()).toBe('')
    expect(findApiKeyById).not.toHaveBeenCalled()
  })

  it('fails, rather than go out unauthenticated, when the named key is gone', async () => {
    findApiKeyById.mockResolvedValue(null)
    await expect(generateEmbedding('hello', profile('LLAMA_CPP', 'k1'))).rejects.toThrow('No API key found')
    expect(generate).not.toHaveBeenCalled()
  })

  it('never looks a key up for Ollama, which accepts none', async () => {
    await generateEmbedding('hello', profile('OLLAMA', 'stray'))
    expect(keySent()).toBe('')
    expect(findApiKeyById).not.toHaveBeenCalled()
  })

  it('still demands a key where one is required', async () => {
    await expect(generateEmbedding('hello', profile('OPENAI', null))).rejects.toThrow('No API key found')
    await generateEmbedding('hello', profile('OPENAI', 'k1'))
    expect(keySent()).toBe('sekrit')
  })

  it('sends a key the caller already resolved, without looking one up', async () => {
    await generateEmbedding('hello', profile('OPENAI', 'k1'), { resolvedApiKey: 'invented-resolved-value' })
    expect(keySent()).toBe('invented-resolved-value')
    expect(findApiKeyById).not.toHaveBeenCalled()
  })

  it('applies the same rules to a resolved key: none for Ollama, required for OpenAI', async () => {
    await generateEmbedding('hello', profile('OLLAMA', 'stray'), { resolvedApiKey: 'invented-resolved-value' })
    expect(keySent()).toBe('')
    await expect(
      generateEmbedding('hello', profile('OPENAI', null), { resolvedApiKey: '' }),
    ).rejects.toThrow('No API key found')
    expect(findApiKeyById).not.toHaveBeenCalled()
  })
})
