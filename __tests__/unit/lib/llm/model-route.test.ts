/**
 * `openModelRoute` (lib/llm/model-route.ts): a connection profile that is
 * ready to call, or the sentence that says why it is not. The registry is the
 * real one, filled with made-up plugins.
 */

import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { createLLMProvider } from '@/lib/llm'
import { NoUsableKeyError } from '@/lib/llm/errors'
import { classifyFallbackTrigger } from '@/lib/llm/fallback'
import { openModelRoute, requireModelRoute } from '@/lib/llm/model-route'
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import type { ApiKey, ConnectionProfile } from '@/lib/schemas/types'

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }))
jest.mock('@/lib/plugins/ensure-loaded', () => ({ ensurePluginsLoaded: jest.fn() }))

const KEYS: Record<string, Partial<ApiKey>> = {
  on: { label: 'House key', key_value: 'not-a-real-key', isActive: true },
  off: { label: 'Work account', key_value: 'not-a-real-key', isActive: false },
}
const profile = (over: Partial<ConnectionProfile> = {}) =>
  ({
    id: 'p', name: 'Daily', provider: 'ACME', modelName: 'm', transport: 'api', apiKeyId: 'on', baseUrl: null, parameters: { thinking: 'off' }, ...over,
  }) as unknown as ConnectionProfile

const PLUGINS = [
  { metadata: { providerName: 'ACME', displayName: 'Acme' }, config: { requiresApiKey: true, requiresBaseUrl: false }, text: {} },
  { metadata: { providerName: 'OLLAMA', displayName: 'Ollama' }, config: { requiresApiKey: false, requiresBaseUrl: true }, text: {} },
] as never

const instance = { name: 'the provider' }
let repos: FakeRepositories

beforeEach(async () => {
  jest.clearAllMocks()
  await providerRegistry.initialize(PLUGINS)
  jest.mocked(ensurePluginsLoaded).mockResolvedValue(undefined)
  jest.mocked(createLLMProvider).mockResolvedValue(instance as never)
  repos = useFakeRepositories({
    connections: {
      findById: async (id) => (id === 'p' ? profile() : null),
      findApiKeyById: async (id) => (KEYS[id] as ApiKey) ?? null,
    },
  })
})
afterAll(() => providerRegistry.initialize([]))

it('gives the profile, its provider, its key and its parameters, by id or by profile', async () => {
  const route = { profile: profile(), provider: instance, apiKey: 'not-a-real-key', params: { thinking: 'off' } }
  await expect(openModelRoute(repos.container, 'p')).resolves.toEqual({ ok: true, route })
  await expect(openModelRoute(repos.container, profile())).resolves.toEqual({ ok: true, route })
  await expect(requireModelRoute(repos.container, 'p')).resolves.toEqual(route)
})

it('gives an empty key to a local provider that needs none', async () => {
  const local = profile({ provider: 'OLLAMA', apiKeyId: null, baseUrl: 'http://localhost:11434' })
  await expect(openModelRoute(repos.container, local)).resolves.toMatchObject({ ok: true, route: { apiKey: '' } })
  expect(createLLMProvider).toHaveBeenCalledWith('OLLAMA', 'http://localhost:11434')
})

it.each([
  ['profile-missing', 'gone', 'Connection profile not found'],
  // Before its key is asked after: a Courier profile sends none.
  ['courier', profile({ transport: 'courier', apiKeyId: 'gone' }), 'The profile "Daily" is a Courier profile'],
  ['no-key', profile({ apiKeyId: null }), 'No API key configured'],
  ['key-missing', profile({ apiKeyId: 'gone' }), 'API key not found'],
  ['key-missing', profile({ provider: 'OLLAMA', apiKeyId: 'gone' }), 'API key not found'],
  ['key-off', profile({ apiKeyId: 'off' }), 'The API key "Work account" is switched off. Switch it on under API Keys, or choose another key for this profile.'],
] as const)('answers %s, creates no provider and says why', async (reason, asked, sentence) => {
  await expect(openModelRoute(repos.container, asked)).resolves.toEqual({ ok: false, reason, message: expect.stringContaining(sentence) })
  await expect(requireModelRoute(repos.container, asked)).rejects.toThrow(sentence)
  expect(createLLMProvider).not.toHaveBeenCalled()
})

it('answers plugin-missing when the provider cannot be created', async () => {
  jest.mocked(createLLMProvider).mockRejectedValue(new Error("Provider 'ACME' not found in registry"))
  await expect(openModelRoute(repos.container, 'p')).resolves.toMatchObject({
    ok: false, reason: 'plugin-missing', message: expect.stringContaining('ACME'),
  })
})

it('waits for the plugins before it asks whether the provider needs a key', async () => {
  await providerRegistry.initialize([])
  jest.mocked(ensurePluginsLoaded).mockImplementation(async () => providerRegistry.initialize(PLUGINS))
  await expect(openModelRoute(repos.container, profile({ provider: 'OLLAMA', apiKeyId: null }))).resolves.toMatchObject({ ok: true })
})

it('throws when the profile or the key could not be read, and never calls that gone or off', async () => {
  repos.failReads('connections', 'findApiKeyById')
  await expect(openModelRoute(repos.container, 'p')).rejects.toMatchObject({ code: 'READ_FAILED' })
  repos.failReads('connections', 'findById')
  await expect(openModelRoute(repos.container, 'p')).rejects.toMatchObject({ code: 'READ_FAILED' })
})

it('a route without a key lets a chain go on, whatever the key is called', () => {
  for (const label of ['Account 404', 'content policy', 'prompt is too long']) {
    expect(classifyFallbackTrigger(new NoUsableKeyError(`The API key "${label}" is switched off.`))).toBe('auth')
  }
})
