/**
 * Turn-time native tool support (#513): `checkModelSupportsTools` reads
 * `resolveNativeToolSupport` (`lib/llm/model-catalog.ts`), whose order is the
 * profile's Tool format → a refusal learned in the last hour → the provider's
 * live catalog → the plugin's model table → the OpenRouter pricing cache →
 * `FALLBACK_PRICING` → native. The LLM logs are never read per turn.
 */

import { checkModelSupportsTools } from '@/lib/tools/pseudo-tool-support'
import {
  clearModelCatalogCache,
  clearNativeToolRefusals,
  NATIVE_TOOL_REFUSAL_TTL_MS,
  recordNativeToolRefusal,
} from '@/lib/llm/model-catalog'
import { findModelEntry } from '@/lib/llm/model-entry'
import {
  getConfigRequirements,
  getProviderModelCatalog,
  getStaticModelInfo,
  hasModelCatalog,
} from '@/lib/plugins/provider-registry'
import { getPricingCache } from '@/lib/llm/pricing-fetcher'
import { observeToolReliability } from '@/lib/llm/tool-reliability'
import { getRepositories } from '@/lib/repositories/factory'

jest.mock('@/lib/plugins/provider-registry', () => ({
  getConfigRequirements: jest.fn(),
  getProviderMetadata: jest.fn(),
  getProviderModelCatalog: jest.fn(),
  getStaticModelInfo: jest.fn(),
  hasModelCatalog: jest.fn(),
}))

jest.mock('@/lib/llm/pricing-fetcher', () => ({
  getPricingCache: jest.fn(),
  findOpenRouterPublicModel: jest.fn(),
}))

jest.mock('@/lib/llm/tool-reliability', () => ({
  observeToolReliability: jest.fn(),
  describeToolReliability: jest.fn(),
}))

/** The Ollama plugin's static table, as it ships: bare names, several without tools. */
const OLLAMA_TABLE = [
  { id: 'mistral', name: 'Mistral', supportsTools: false },
  { id: 'llama3.1', name: 'Llama 3.1', supportsTools: true },
]

describe('checkModelSupportsTools (turn-time native tool support)', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    clearNativeToolRefusals()
    clearModelCatalogCache()
    jest.mocked(hasModelCatalog).mockReturnValue(false)
    jest.mocked(getStaticModelInfo).mockImplementation((provider: string) =>
      (provider === 'OLLAMA' ? OLLAMA_TABLE : []) as never)
    jest.mocked(getConfigRequirements).mockImplementation((provider: string) =>
      ({ requiresApiKey: provider !== 'OLLAMA', requiresBaseUrl: provider === 'OLLAMA' }) as never)
    jest.mocked(getPricingCache).mockResolvedValue({ version: 1, updatedAt: '', providers: {} } as never)
  })

  it('reads the plugin\'s model table: a model it marks without tools gets none natively', async () => {
    await expect(checkModelSupportsTools('OLLAMA', 'mistral', 'user-1')).resolves.toBe(false)
    await expect(checkModelSupportsTools('OLLAMA', 'llama3.1', 'user-1')).resolves.toBe(true)
  })

  it('reads an installed model\'s tagged name `mistral:latest` as the table\'s `mistral`', async () => {
    await expect(checkModelSupportsTools('OLLAMA', 'mistral:latest', 'user-1')).resolves.toBe(false)
  })

  it('does not strip any other tag: `mistral:7b` is not `mistral`', async () => {
    // Unknown to every source, so it is treated as native.
    await expect(checkModelSupportsTools('OLLAMA', 'mistral:7b', 'user-1')).resolves.toBe(true)
  })

  it('a provider\'s live catalog outranks its plugin table', async () => {
    jest.mocked(hasModelCatalog).mockReturnValue(true)
    jest.mocked(getProviderModelCatalog).mockResolvedValue([
      { id: 'mistral:latest', name: 'mistral:latest', supportsTools: true },
    ] as never)

    await expect(checkModelSupportsTools('OLLAMA', 'mistral', 'user-1', { baseUrl: 'http://localhost:11434' }))
      .resolves.toBe(true)
    expect(getProviderModelCatalog).toHaveBeenCalledWith('OLLAMA', '', 'http://localhost:11434')
  })

  it('reads a key-requiring provider\'s live catalog only with the key', async () => {
    jest.mocked(hasModelCatalog).mockReturnValue(true)
    jest.mocked(getProviderModelCatalog).mockResolvedValue([
      { id: 'some-model', name: 'Some Model', supportsTools: false },
    ] as never)

    await expect(checkModelSupportsTools('NANOGPT', 'some-model', 'user-1')).resolves.toBe(true)
    expect(getProviderModelCatalog).not.toHaveBeenCalled()

    await expect(checkModelSupportsTools('NANOGPT', 'some-model', 'user-1', { apiKey: 'sk-test' })).resolves.toBe(false)
    expect(getProviderModelCatalog).toHaveBeenCalledWith('NANOGPT', 'sk-test', undefined)
  })

  it('a live catalog that cannot be read is passed over for the plugin table', async () => {
    jest.mocked(hasModelCatalog).mockReturnValue(true)
    jest.mocked(getProviderModelCatalog).mockRejectedValue(new Error('connect ECONNREFUSED'))

    await expect(checkModelSupportsTools('OLLAMA', 'mistral', 'user-1')).resolves.toBe(false)
  })

  it('a refusal learned in the last hour wins over every catalog, and lapses after the hour', async () => {
    jest.mocked(hasModelCatalog).mockReturnValue(true)
    jest.mocked(getProviderModelCatalog).mockResolvedValue([
      { id: 'qwen-mini', name: 'qwen-mini', supportsTools: true },
    ] as never)
    const route = { baseUrl: 'http://localhost:11434' }

    recordNativeToolRefusal({ provider: 'OLLAMA', modelName: 'qwen-mini:latest', baseUrl: route.baseUrl })
    await expect(checkModelSupportsTools('OLLAMA', 'qwen-mini', 'user-1', route)).resolves.toBe(false)
    // The refusal belongs to its route: another server is not affected.
    await expect(checkModelSupportsTools('OLLAMA', 'qwen-mini', 'user-1', { baseUrl: 'http://other:11434' }))
      .resolves.toBe(true)

    const now = Date.now()
    const clock = jest.spyOn(Date, 'now').mockReturnValue(now + NATIVE_TOOL_REFUSAL_TTL_MS + 1)
    try {
      await expect(checkModelSupportsTools('OLLAMA', 'qwen-mini', 'user-1', route)).resolves.toBe(true)
    } finally {
      clock.mockRestore()
    }
  })

  it('a profile set to a text format asks nothing else', async () => {
    jest.mocked(hasModelCatalog).mockReturnValue(true)

    await expect(checkModelSupportsTools('OLLAMA', 'llama3.1', 'user-1', { pseudoToolMode: 'simple-json' }))
      .resolves.toBe(false)
    expect(getProviderModelCatalog).not.toHaveBeenCalled()
    expect(getStaticModelInfo).not.toHaveBeenCalled()
  })

  it('a profile set to Native still falls to text tools for a model that cannot do it', async () => {
    await expect(checkModelSupportsTools('OLLAMA', 'mistral', 'user-1', { pseudoToolMode: 'native' }))
      .resolves.toBe(false)
  })

  it('keeps the OpenRouter cache and the host table for what the plugins do not know', async () => {
    jest.mocked(getPricingCache).mockResolvedValue({
      version: 1,
      updatedAt: '',
      providers: { OPENROUTER: { fetchedAt: '', models: [{ modelId: 'vendor/no-tools', supportsTools: false }] } },
    } as never)

    await expect(checkModelSupportsTools('OPENROUTER', 'vendor/no-tools', 'user-1')).resolves.toBe(false)
    await expect(checkModelSupportsTools('OPENROUTER', 'vendor/unknown', 'user-1')).resolves.toBe(true)
    // FALLBACK_PRICING lists OpenAI's o1-mini without tools.
    await expect(checkModelSupportsTools('OPENAI', 'o1-mini', 'user-1')).resolves.toBe(false)
  })

  it('never reads the LLM logs on a turn', async () => {
    await checkModelSupportsTools('OLLAMA', 'mistral', 'user-1')
    await checkModelSupportsTools('OLLAMA', 'unknown-model', 'user-1')
    await checkModelSupportsTools('OPENAI', 'gpt-x', 'user-1')

    expect(observeToolReliability).not.toHaveBeenCalled()
    expect(getRepositories).not.toHaveBeenCalled()
  })
})

describe('findModelEntry', () => {
  const models = [{ id: 'mistral' }, { id: 'qwen3:latest' }, { id: 'llama3:8b' }]

  it('reads `name` and `name:latest` as one model, either way round', () => {
    expect(findModelEntry(models, 'mistral:latest')?.id).toBe('mistral')
    expect(findModelEntry(models, 'qwen3')?.id).toBe('qwen3:latest')
    expect(findModelEntry(models, 'Qwen3:LATEST')?.id).toBe('qwen3:latest')
  })

  it('does not strip other tags', () => {
    expect(findModelEntry(models, 'mistral:7b')).toBeUndefined()
    expect(findModelEntry(models, 'llama3')).toBeUndefined()
  })
})
