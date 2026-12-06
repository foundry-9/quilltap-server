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

const findApiKeyByIdAndUserId = jest.fn()
const repos = { connections: { findApiKeyByIdAndUserId } } as never

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(requiresBaseUrl).mockImplementation((provider) => provider === 'OPENAI_COMPATIBLE')
  jest.mocked(requiresApiKey).mockImplementation((provider) => provider === 'OPENAI')
  findApiKeyByIdAndUserId.mockImplementation(async (id: string) => (id === 'k1' ? { provider: 'OPENAI', key_value: 'sekrit' } : null))
})

describe('resolveProviderTarget', () => {
  it('upper-cases the provider and reads the key the user owns', async () => {
    await expect(resolveProviderTarget(repos, 'u1', { provider: 'openai', apiKeyId: 'k1' })).resolves.toEqual({
      ok: true, provider: 'OPENAI', apiKey: 'sekrit', baseUrl: undefined,
    })
    expect(findApiKeyByIdAndUserId).toHaveBeenCalledWith('k1', 'u1')
    expect(requiresApiKey).toHaveBeenCalledWith('OPENAI')
  })

  it('refuses a stored key that was saved for another provider', async () => {
    // The OpenAI key must never be sent to whatever address an Ollama request names.
    await expect(
      resolveProviderTarget(repos, 'u1', { provider: 'OLLAMA', apiKeyId: 'k1', baseUrl: 'http://elsewhere.example' }),
    ).resolves.toEqual({ ok: false, status: 400, message: 'API key provider does not match the requested provider' })
  })

  it('is a 404 for a key that is not the user\'s', async () => {
    await expect(resolveProviderTarget(repos, 'u1', { provider: 'OLLAMA', apiKeyId: 'nope' })).resolves.toEqual({
      ok: false, status: 404, message: 'API key not found',
    })
  })

  it('is a 400 when a required base URL or key is missing', async () => {
    await expect(resolveProviderTarget(repos, 'u1', { provider: 'OPENAI_COMPATIBLE', baseUrl: '' })).resolves.toEqual({
      ok: false, status: 400, message: 'Base URL is required for OPENAI_COMPATIBLE provider',
    })
    await expect(resolveProviderTarget(repos, 'u1', { provider: 'OPENAI' })).resolves.toEqual({
      ok: false, status: 400, message: 'API key is required for OPENAI provider',
    })
  })

  it('does not refuse a missing base URL for a caller that falls back to the provider default', async () => {
    await expect(
      resolveProviderTarget(repos, 'u1', { provider: 'OPENAI_COMPATIBLE', baseUrl: '' }, { baseUrlOptional: true }),
    ).resolves.toEqual({ ok: true, provider: 'OPENAI_COMPATIBLE', apiKey: '', baseUrl: undefined })
    // The key requirement still holds.
    await expect(
      resolveProviderTarget(repos, 'u1', { provider: 'OPENAI' }, { baseUrlOptional: true }),
    ).resolves.toMatchObject({ ok: false, status: 400 })
  })

  it('passes a keyless local provider with its base URL', async () => {
    await expect(
      resolveProviderTarget(repos, 'u1', { provider: 'LLAMA_CPP', apiKeyId: null, baseUrl: 'http://localhost:9931' }),
    ).resolves.toEqual({ ok: true, provider: 'LLAMA_CPP', apiKey: '', baseUrl: 'http://localhost:9931' })
    expect(findApiKeyByIdAndUserId).not.toHaveBeenCalled()
  })
})
