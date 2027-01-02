/**
 * Local providers — the one list of providers that run on the user's own
 * hardware, and the two mistakes it exists to prevent: treating llama.cpp as
 * a hosted provider (billing it, swapping its model for a "cheaper" one), and
 * treating "local" as "keyless" (dropping the key a llama-server asked for).
 */

import { isLocalProvider } from '@/lib/llm/local-providers'
import { getCheapLLMProvider, selectionFromProfile, type CheapLLMConfig } from '@/lib/llm/cheap-llm'
import { resolveCheapLLMApiKey } from '@/lib/services/api-key.service'
import { getRepositories } from '@/lib/repositories/factory'
import { getDefaultBaseUrl } from '@/lib/plugins/provider-validation'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/llm/cheap-model-resolver', () => ({
  getResolvedCheapModel: jest.fn(() => null),
}))

// The cheap-LLM ladder leaves out a local profile whose plugin is not loaded
// (#628); this file registers no plugins, so every provider counts as loaded.
jest.mock('@/lib/plugins/provider-catalogue', () => ({
  ...jest.requireActual('@/lib/plugins/provider-catalogue'),
  providerServes: jest.fn(() => true),
  // Key resolution reads the provider's key rule (#635): local servers need none.
  providerConfigRequirements: jest.fn((provider: string) => (provider === 'LLAMA_CPP' ? { requiresApiKey: false } : { requiresApiKey: true })),
}))

jest.mock('@/lib/plugins/provider-validation', () => ({
  ...jest.requireActual('@/lib/plugins/provider-validation'),
  getDefaultBaseUrl: jest.fn(),
}))

function profile(id: string, provider: string, extra: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id,
    userId: 'u',
    name: `${provider} profile`,
    provider,
    modelName: `${provider.toLowerCase()}-model`,
    parameters: {},
    isDefault: false,
    isCheap: false,
    ...extra,
  } as unknown as ConnectionProfile
}

// Which providers run locally is read from the scanned plugin manifests;
// this file scans none, so it is told what the bundled ones declare.
beforeAll(() => {
  scanBundledLocalProviders()
})

describe('isLocalProvider', () => {
  it.each(['OLLAMA', 'LLAMA_CPP', 'llama_cpp'])('counts %s as local', (provider) => {
    expect(isLocalProvider(provider)).toBe(true)
  })

  it.each(['OPENAI', 'OPENAI_COMPATIBLE', 'ANTHROPIC', '', null, undefined, 'toString'])(
    'does not count %s as local',
    (provider) => {
      expect(isLocalProvider(provider)).toBe(false)
    }
  )
})

describe('cheap-LLM selection on llama.cpp', () => {
  const llama = profile('lc', 'LLAMA_CPP', { baseUrl: 'http://box.lan:9931' })
  const openai = profile('oa', 'OPENAI', { apiKeyId: 'k1' })

  it('marks the selection local and keeps the profile base URL', () => {
    expect(selectionFromProfile(llama)).toMatchObject({
      provider: 'LLAMA_CPP',
      isLocal: true,
      baseUrl: 'http://box.lan:9931',
      modelName: 'llama_cpp-model',
    })
  })

  it('falls back to the plugin manifest\'s default address when a local profile has none', () => {
    jest.mocked(getDefaultBaseUrl).mockImplementation((provider) =>
      provider === 'LLAMA_CPP' ? 'http://localhost:9931' : 'https://api.example.test')
    const blank = profile('lc2', 'LLAMA_CPP')
    expect(selectionFromProfile(blank, { localBaseUrlFallback: true }).baseUrl).toBe('http://localhost:9931')
    expect(getDefaultBaseUrl).toHaveBeenCalledWith('LLAMA_CPP')
    expect(selectionFromProfile(blank).baseUrl).toBeUndefined()
    // A hosted profile never takes a default address, fallback or not.
    expect(selectionFromProfile(profile('oa3', 'OPENAI'), { localBaseUrlFallback: true }).baseUrl).toBeUndefined()
  })

  it('does not inject num_ctx — the context is fixed when the server starts', () => {
    const sized = profile('lc3', 'LLAMA_CPP', { maxContext: 32768 } as Partial<ConnectionProfile>)
    expect(selectionFromProfile(sized).profileParameters).not.toHaveProperty('num_ctx')
  })

  it('uses the profile’s own model rather than a provider "cheapest"', () => {
    const selection = getCheapLLMProvider(llama, { strategy: 'PROVIDER_CHEAPEST' } as CheapLLMConfig, [llama, openai])
    expect(selection).toMatchObject({ provider: 'LLAMA_CPP', modelName: 'llama_cpp-model', isLocal: true })
  })

  it('is what Local First picks', () => {
    const selection = getCheapLLMProvider(openai, { strategy: 'LOCAL_FIRST' } as CheapLLMConfig, [openai, llama])
    expect(selection).toMatchObject({ provider: 'LLAMA_CPP', connectionProfileId: 'lc' })
  })

  it('is preferred among profiles marked cheap', () => {
    const cheapHosted = profile('oa2', 'OPENAI', { apiKeyId: 'k1', isCheap: true })
    const cheapLocal = profile('lc4', 'LLAMA_CPP', { baseUrl: 'http://localhost:9931', isCheap: true })
    const selection = getCheapLLMProvider(openai, { strategy: 'USER_DEFINED' } as CheapLLMConfig, [cheapHosted, cheapLocal])
    expect(selection.connectionProfileId).toBe('lc4')
  })
})

describe('resolveCheapLLMApiKey', () => {
  const findById = jest.fn()
  const findApiKeyById = jest.fn()

  beforeEach(() => {
    jest.clearAllMocks()
    ;(getRepositories as jest.Mock).mockReturnValue({ connections: { findById, findApiKeyById } })
  })

  const local = { provider: 'LLAMA_CPP', modelName: 'm', isLocal: true, connectionProfileId: 'lc' }
  const hosted = { provider: 'OPENAI', modelName: 'm', isLocal: false, connectionProfileId: 'oa' }

  it('sends the key a local profile holds — local is not keyless', async () => {
    findById.mockResolvedValue({ id: 'lc', apiKeyId: 'k9' })
    findApiKeyById.mockResolvedValue({ key_value: 'sekrit' })
    await expect(resolveCheapLLMApiKey(local as never)).resolves.toEqual({ ok: true, apiKey: 'sekrit' })
  })

  it('resolves to an empty key for a local profile that holds none', async () => {
    findById.mockResolvedValue({ id: 'lc', provider: 'LLAMA_CPP', apiKeyId: null })
    await expect(resolveCheapLLMApiKey(local as never)).resolves.toEqual({ ok: true, apiKey: '' })
    await expect(resolveCheapLLMApiKey({ ...local, connectionProfileId: undefined } as never)).resolves.toEqual({ ok: true, apiKey: '' })
  })

  it('still resolves to null for a hosted profile with no key', async () => {
    findById.mockResolvedValue({ id: 'oa', provider: 'OPENAI', apiKeyId: null })
    await expect(resolveCheapLLMApiKey(hosted as never)).resolves.toMatchObject({ ok: false })
    await expect(resolveCheapLLMApiKey({ ...hosted, connectionProfileId: undefined } as never)).resolves.toMatchObject({ ok: false })
  })
})
