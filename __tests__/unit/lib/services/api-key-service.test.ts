/**
 * The connection-profile key helpers resolve through one door (#635).
 *
 * `resolveConnectionProfileApiKey` and `resolveCheapLLMApiKey` both ask `resolveProfileApiKey` under the
 * connection kind's rule, so they agree: a key the profile names is sent
 * whatever the provider (Bug 81: an OpenAI-Compatible endpoint that merely
 * accepts a key must still get it); without one, a provider that needs none
 * (local or hosted) or a Courier profile gets `''`; a key the profile names
 * whose row is gone is a failure everywhere.
 */

import {
  resolveCheapLLMApiKey,
  resolveConnectionProfileApiKey,
} from '@/lib/services/api-key.service'
import { getRepositories } from '@/lib/repositories/factory'
import { providerConfigRequirements } from '@/lib/plugins/provider-catalogue'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

jest.mock('@/lib/plugins/provider-catalogue', () => ({
  providerConfigRequirements: jest.fn(),
}))

const mockRequirements = providerConfigRequirements as jest.MockedFunction<typeof providerConfigRequirements>
const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>

/** Teach the catalogue which providers need a key. */
function catalogue(map: Record<string, boolean>) {
  mockRequirements.mockImplementation((provider: string) =>
    provider in map ? ({ requiresApiKey: map[provider] } as ReturnType<typeof providerConfigRequirements>) : null,
  )
}

/** A repos stand-in holding key rows by id and connection profiles by id. */
function reposWith(keys: Record<string, string>, profiles: Record<string, object> = {}) {
  const repos = {
    connections: {
      findApiKeyById: jest.fn(async (id: string) => (id in keys ? { key_value: keys[id] } : null)),
      findById: jest.fn(async (id: string) => profiles[id] ?? null),
    },
  }
  mockGetRepositories.mockReturnValue(repos as unknown as ReturnType<typeof getRepositories>)
  return repos
}

beforeEach(() => {
  jest.clearAllMocks()
  catalogue({ ANTHROPIC: true, OPENAI_COMPATIBLE: false, OLLAMA: false })
})

describe('resolveConnectionProfileApiKey', () => {
  it('forwards the attached key for a provider that accepts but does not require one', async () => {
    const repos = reposWith({ 'key-oac': 'sk-together' })
    await expect(resolveConnectionProfileApiKey(repos, { provider: 'OPENAI_COMPATIBLE', apiKeyId: 'key-oac' }))
      .resolves.toEqual({ ok: true, apiKey: 'sk-together' })
  })

  it('proceeds keyless when a provider that needs no key has none attached', async () => {
    const repos = reposWith({})
    await expect(resolveConnectionProfileApiKey(repos, { provider: 'OPENAI_COMPATIBLE', apiKeyId: null }))
      .resolves.toEqual({ ok: true, apiKey: '' })
    expect(repos.connections.findApiKeyById).not.toHaveBeenCalled()
  })

  it('refuses when a requiring provider has none attached', async () => {
    const repos = reposWith({})
    await expect(resolveConnectionProfileApiKey(repos, { provider: 'ANTHROPIC', apiKeyId: null }))
      .resolves.toEqual({ ok: false, reason: 'no-api-key-configured' })
  })

  it('refuses on a dangling key id, even on a provider that takes no key', async () => {
    const repos = reposWith({})
    await expect(resolveConnectionProfileApiKey(repos, { provider: 'OPENAI_COMPATIBLE', apiKeyId: 'key-deleted' }))
      .resolves.toEqual({ ok: false, reason: 'api-key-not-found' })
    await expect(resolveConnectionProfileApiKey(repos, { provider: 'OLLAMA', apiKeyId: 'key-deleted' }))
      .resolves.toEqual({ ok: false, reason: 'api-key-not-found' })
  })

  it('a Courier profile needs no key whatever its provider', async () => {
    const repos = reposWith({})
    await expect(resolveConnectionProfileApiKey(repos, { provider: 'ANTHROPIC', apiKeyId: null, transport: 'courier' }))
      .resolves.toEqual({ ok: true, apiKey: '' })
  })

  it('forwards the key for an ordinary hosted provider', async () => {
    const repos = reposWith({ 'key-anthropic': 'sk-ant' })
    await expect(resolveConnectionProfileApiKey(repos, { provider: 'ANTHROPIC', apiKeyId: 'key-anthropic' }))
      .resolves.toEqual({ ok: true, apiKey: 'sk-ant' })
  })
})

describe('resolveCheapLLMApiKey', () => {
  const hostedKeyless = { id: 'p-oac', provider: 'OPENAI_COMPATIBLE', apiKeyId: null }
  const dangling = { id: 'p-dangling', provider: 'OPENAI_COMPATIBLE', apiKeyId: 'key-deleted' }
  const keyed = { id: 'p-ant', provider: 'ANTHROPIC', apiKeyId: 'key-anthropic' }
  const courier = { id: 'p-courier', provider: 'ANTHROPIC', apiKeyId: null, transport: 'courier' }

  function selection(connectionProfileId: string | undefined, isLocal: boolean): CheapLLMSelection {
    return { provider: 'X', modelName: 'm', isLocal, connectionProfileId } as CheapLLMSelection
  }

  beforeEach(() => {
    reposWith({ 'key-anthropic': 'sk-ant' }, { 'p-oac': hostedKeyless, 'p-dangling': dangling, 'p-ant': keyed, 'p-courier': courier })
  })

  it('a hosted provider that needs no key sends an empty key, local or not', async () => {
    await expect(resolveCheapLLMApiKey(selection('p-oac', false))).resolves.toEqual({ ok: true, apiKey: '' })
    await expect(resolveCheapLLMApiKey(selection('p-oac', true))).resolves.toEqual({ ok: true, apiKey: '' })
  })

  it('a profile naming a deleted key fails, local or not', async () => {
    await expect(resolveCheapLLMApiKey(selection('p-dangling', true))).resolves.toMatchObject({ ok: false })
    await expect(resolveCheapLLMApiKey(selection('p-dangling', false))).resolves.toMatchObject({ ok: false })
  })

  it('a stored key is sent; a Courier profile sends none; a missing profile is refused', async () => {
    await expect(resolveCheapLLMApiKey(selection('p-ant', false))).resolves.toEqual({ ok: true, apiKey: 'sk-ant' })
    await expect(resolveCheapLLMApiKey(selection('p-courier', false))).resolves.toEqual({ ok: true, apiKey: '' })
    await expect(resolveCheapLLMApiKey(selection('p-gone', false))).resolves.toEqual({ ok: false, message: 'Connection profile not found' })
  })

  it('a selection with no profile sends an empty key only when it is local', async () => {
    await expect(resolveCheapLLMApiKey(selection(undefined, true))).resolves.toEqual({ ok: true, apiKey: '' })
    await expect(resolveCheapLLMApiKey(selection(undefined, false))).resolves.toMatchObject({ ok: false })
  })
})

describe('one door', () => {
  it('api-key.service never reads a key row or a provider key rule itself', () => {
    const fs = require('fs') as typeof import('fs')
    const path = require('path') as typeof import('path')
    const source = fs.readFileSync(path.join(__dirname, '../../../../lib/services/api-key.service.ts'), 'utf8')
    expect(source).not.toMatch(/findApiKeyById\(/)
    expect(source).not.toMatch(/\b(acceptsApiKey|requiresApiKey)\b/)
    expect(source).toMatch(/resolveProfileApiKey\(/)
  })
})
