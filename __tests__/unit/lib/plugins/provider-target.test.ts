/**
 * @jest-environment node
 *
 * `resolveProviderTarget` (lib/plugins/provider-target.ts): the one check of
 * a provider request's target — provider name, stored key, base URL — shared
 * by the models and embedding-profiles routes.
 */

import { resolveProviderTarget } from '@/lib/plugins/provider-target'

jest.mock('@/lib/plugins/provider-validation', () => ({
  requiresBaseUrl: jest.fn(),
  requiresApiKey: jest.fn(),
}))

import { requiresApiKey, requiresBaseUrl } from '@/lib/plugins/provider-validation'
import { providerRegistry } from '@/lib/plugins/provider-registry'

const findApiKeyById = jest.fn()
const repos = { connections: { findApiKeyById } } as never

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(requiresBaseUrl).mockImplementation((provider) => provider === 'OPENAI_COMPATIBLE')
  jest.mocked(requiresApiKey).mockImplementation((provider) => provider === 'OPENAI')
  findApiKeyById.mockImplementation(async (id: string) => (id === 'k1' ? { provider: 'OPENAI', key_value: 'sekrit' } : null))
})

describe('resolveProviderTarget', () => {
  it('upper-cases the provider and reads the stored key', async () => {
    await expect(resolveProviderTarget(repos, { provider: 'openai', apiKeyId: 'k1' })).resolves.toEqual({
      ok: true, provider: 'OPENAI', apiKey: 'sekrit', baseUrl: undefined,
    })
    expect(findApiKeyById).toHaveBeenCalledWith('k1')
    expect(requiresApiKey).toHaveBeenCalledWith('OPENAI')
  })

  it('refuses a stored key that was saved for another provider', async () => {
    // The OpenAI key must never be sent to whatever address an Ollama request names.
    await expect(
      resolveProviderTarget(repos, { provider: 'OLLAMA', apiKeyId: 'k1', baseUrl: 'http://elsewhere.example' }),
    ).resolves.toEqual({ ok: false, status: 400, message: 'API key provider does not match the requested provider' })
  })

  it('is a 404 for a key that does not exist', async () => {
    await expect(resolveProviderTarget(repos, { provider: 'OLLAMA', apiKeyId: 'nope' })).resolves.toEqual({
      ok: false, status: 404, message: 'API key not found',
    })
  })

  it('is a 400 when a required base URL or key is missing', async () => {
    await expect(resolveProviderTarget(repos, { provider: 'OPENAI_COMPATIBLE', baseUrl: '' })).resolves.toEqual({
      ok: false, status: 400, message: 'Base URL is required for OPENAI_COMPATIBLE provider',
    })
    await expect(resolveProviderTarget(repos, { provider: 'OPENAI' })).resolves.toEqual({
      ok: false, status: 400, message: 'API key is required for OPENAI provider',
    })
  })

  it('does not refuse a missing base URL for a caller that falls back to the provider default', async () => {
    await expect(
      resolveProviderTarget(repos, { provider: 'OPENAI_COMPATIBLE', baseUrl: '' }, { baseUrlOptional: true }),
    ).resolves.toEqual({ ok: true, provider: 'OPENAI_COMPATIBLE', apiKey: '', baseUrl: undefined })
    // The key requirement still holds.
    await expect(
      resolveProviderTarget(repos, { provider: 'OPENAI' }, { baseUrlOptional: true }),
    ).resolves.toMatchObject({ ok: false, status: 400 })
  })

  it('passes a keyless local provider with its base URL', async () => {
    await expect(
      resolveProviderTarget(repos, { provider: 'LLAMA_CPP', apiKeyId: null, baseUrl: 'http://localhost:9931' }),
    ).resolves.toEqual({ ok: true, provider: 'LLAMA_CPP', apiKey: '', baseUrl: 'http://localhost:9931' })
    expect(findApiKeyById).not.toHaveBeenCalled()
  })

  it('uses an unsaved key in place of a stored one, without loading the stored one', async () => {
    await expect(
      resolveProviderTarget(repos, { provider: 'OPENAI', apiKeyId: 'k1', apiKey: 'invented-unsaved-value' }),
    ).resolves.toEqual({ ok: true, provider: 'OPENAI', apiKey: 'invented-unsaved-value', baseUrl: undefined })
    expect(findApiKeyById).not.toHaveBeenCalled()
  })

  it('does not refuse a missing key for a caller with its own answer, and still refuses a key for another provider', async () => {
    await expect(resolveProviderTarget(repos, { provider: 'OPENAI' }, { keyOptional: true })).resolves.toEqual({
      ok: true, provider: 'OPENAI', apiKey: '', baseUrl: undefined,
    })
    await expect(
      resolveProviderTarget(repos, { provider: 'OLLAMA', apiKeyId: 'k1' }, { keyOptional: true, baseUrlOptional: true }),
    ).resolves.toEqual({ ok: false, status: 400, message: 'API key provider does not match the requested provider' })
  })

  it('takes a key saved under a legacy name of the same plugin', async () => {
    await providerRegistry.initialize([
      { metadata: { providerName: 'GOOGLE', displayName: 'Google', legacyNames: ['GOOGLE_IMAGEN'] }, config: {} } as never,
    ])
    findApiKeyById.mockResolvedValue({ provider: 'GOOGLE', key_value: 'invented-google-value' })
    try {
      await expect(resolveProviderTarget(repos, { provider: 'GOOGLE_IMAGEN', apiKeyId: 'k2' })).resolves.toMatchObject({
        ok: true, apiKey: 'invented-google-value',
      })
    } finally {
      await providerRegistry.initialize([])
    }
  })
})
