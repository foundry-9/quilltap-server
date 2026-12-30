/**
 * "Fallback to Local" (#421): the cached answer to "is this local profile's
 * server up?", and the cheap-LLM ladder through a real caller.
 */

import {
  LOCAL_REACHABLE_TTL_MS,
  LOCAL_UNREACHABLE_TTL_MS,
  clearLocalReachabilityCache,
  isLocalProfileReachable,
  refreshLocalReachability,
} from '@/lib/llm/local-reachability'
import { selectCheapLLMFromProfiles } from '@/lib/llm/cheap-llm-user-selection'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { initializePlugins, isPluginSystemInitialized } from '@/lib/plugins/loader'
import { getRepositories } from '@/lib/repositories/factory'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { fakeRepositories } from '@/__tests__/helpers/fake-repositories'
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'

jest.mock('@/lib/plugins/loader', () => ({
  PLUGIN_CHOICES_RETRY_MS: 5_000,
  isPluginSystemInitialized: jest.fn(() => true),
  initializePlugins: jest.fn(),
}))
jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { validateApiKey: jest.fn() },
  getCheapModelConfig: jest.fn(() => ({ defaultModel: 'hosted-cheap' })),
  // An Ollama selection resolves the window it will ask the server to load.
  getStaticModelInfo: jest.fn(() => []),
  getDeclaredContextWindow: jest.fn(() => undefined),
}))
// The cheap-LLM ladder leaves out a local profile whose plugin is not loaded
// (#628); the registry above is a stand-in, so every provider counts as loaded.
jest.mock('@/lib/plugins/provider-catalogue', () => ({
  providerServes: jest.fn(() => true),
}))
jest.mock('@/lib/plugins/provider-validation', () => ({
  getDefaultBaseUrl: jest.fn(() => 'http://localhost:11434'),
}))

const validate = jest.mocked(providerRegistry.validateApiKey)
const findKey = jest.fn()

function profile(id: string, provider: string, over: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id,
    name: id,
    provider,
    modelName: `${id}-model`,
    isDefault: false,
    isCheap: false,
    parameters: {},
    ...over,
  } as unknown as ConnectionProfile
}

const hosted = profile('hosted', 'OPENAI', { isDefault: true, apiKeyId: 'k1' })
const ollama = profile('ollama', 'OLLAMA', { baseUrl: 'http://localhost:11434' })

/** Let the background probe finish. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

// Which providers run locally is read from the scanned plugin manifests;
// this file scans none, so it is told what the bundled ones declare.
beforeAll(() => {
  scanBundledLocalProviders()
})

beforeEach(() => {
  clearLocalReachabilityCache()
  jest.mocked(isPluginSystemInitialized).mockReturnValue(true)
  jest.mocked(initializePlugins).mockReset()
  validate.mockReset()
  findKey.mockReset()
  jest.mocked(getRepositories).mockReturnValue({
    connections: { findApiKeyById: findKey },
  } as never)
})

afterEach(() => {
  jest.useRealTimers()
})

describe('isLocalProfileReachable', () => {
  it('answers false before the first check, then what the server said', async () => {
    validate.mockResolvedValue(true)

    expect(isLocalProfileReachable(ollama)).toBe(false)
    await settle()

    expect(isLocalProfileReachable(ollama)).toBe(true)
    expect(validate).toHaveBeenCalledTimes(1)
    expect(validate).toHaveBeenCalledWith('OLLAMA', '', 'http://localhost:11434')
  })

  it('is false for a server that does not answer, and for a check that throws', async () => {
    validate.mockResolvedValueOnce(false)
    await expect(refreshLocalReachability(ollama)).resolves.toBe(false)
    expect(isLocalProfileReachable(ollama)).toBe(false)

    clearLocalReachabilityCache()
    validate.mockRejectedValueOnce(new Error('ECONNREFUSED'))
    await expect(refreshLocalReachability(ollama)).resolves.toBe(false)
    expect(isLocalProfileReachable(ollama)).toBe(false)
  })

  it('never probes a hosted provider', async () => {
    expect(isLocalProfileReachable(hosted)).toBe(false)
    await settle()
    expect(validate).not.toHaveBeenCalled()
  })

  it('runs one check at a time per profile', async () => {
    validate.mockResolvedValue(true)
    isLocalProfileReachable(ollama)
    isLocalProfileReachable(ollama)
    await settle()
    expect(validate).toHaveBeenCalledTimes(1)
  })

  it('asks again once the answer is stale, returning the old answer meanwhile', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] })
    validate.mockResolvedValue(true)
    await refreshLocalReachability(ollama)

    jest.advanceTimersByTime(LOCAL_REACHABLE_TTL_MS - 1)
    expect(isLocalProfileReachable(ollama)).toBe(true)
    expect(validate).toHaveBeenCalledTimes(1)

    validate.mockResolvedValue(false)
    jest.advanceTimersByTime(2)
    expect(isLocalProfileReachable(ollama)).toBe(true)
    await settle()
    expect(validate).toHaveBeenCalledTimes(2)
    expect(isLocalProfileReachable(ollama)).toBe(false)

    // A server that is down is retried sooner.
    jest.advanceTimersByTime(LOCAL_UNREACHABLE_TTL_MS + 1)
    isLocalProfileReachable(ollama)
    await settle()
    expect(validate).toHaveBeenCalledTimes(3)
  })

  it('sends the profile\'s key when it has one', async () => {
    findKey.mockResolvedValue({ key_value: 'secret' })
    validate.mockResolvedValue(true)
    const keyed = profile('llama', 'LLAMA_CPP', { apiKeyId: 'k9', baseUrl: 'http://localhost:8080' })

    await refreshLocalReachability(keyed)

    expect(findKey).toHaveBeenCalledWith('k9')
    expect(validate).toHaveBeenCalledWith('LLAMA_CPP', 'secret', 'http://localhost:8080')
  })
})

describe('the cheap-LLM ladder through a real caller', () => {
  const config = { strategy: 'PROVIDER_CHEAPEST' as const, fallbackToLocal: true }

  it('picks the local profile once its server has answered', async () => {
    validate.mockResolvedValue(true)

    // First call of the process: nothing known yet, the hosted model is used.
    expect(selectCheapLLMFromProfiles([hosted, ollama], config)?.selection.provider).toBe('OPENAI')
    await settle()

    const picked = selectCheapLLMFromProfiles([hosted, ollama], config)
    expect(picked?.selection).toMatchObject({ provider: 'OLLAMA', connectionProfileId: 'ollama', isLocal: true })
  })

  it('stays on the provider\'s cheapest model while the local server is down', async () => {
    validate.mockResolvedValue(false)
    selectCheapLLMFromProfiles([hosted, ollama], config)
    await settle()

    const picked = selectCheapLLMFromProfiles([hosted, ollama], config)
    expect(picked?.selection).toMatchObject({ provider: 'OPENAI', modelName: 'hosted-cheap' })
  })

  it('does not ask at all with the setting off', async () => {
    selectCheapLLMFromProfiles([hosted, ollama], { ...config, fallbackToLocal: false })
    await settle()
    expect(validate).not.toHaveBeenCalled()
  })
})

it('keeps no answer when the key could not be read, so the next call asks again (5.1, S1.P23)', async () => {
  const guarded = profile('guarded', 'OLLAMA', { baseUrl: 'http://localhost:11434', apiKeyId: 'k2' })
  validate.mockResolvedValue(true)
  findKey.mockResolvedValue({ key_value: 'secret' })
  expect(await refreshLocalReachability(guarded)).toBe(true)

  const broken = fakeRepositories()
  broken.failReads('connections', 'findApiKeyById')
  jest.mocked(getRepositories).mockReturnValue(broken.container)
  expect(await withStrictRepositoryFailures(() => refreshLocalReachability(guarded))).toBe(true)
  expect(isLocalProfileReachable(guarded)).toBe(true)
  expect(validate).toHaveBeenCalledTimes(1)
})

it('calls initializePlugins once before providerRegistry.validateApiKey when the plugin loader is not initialized (#1470)', async () => {
  const order: string[] = []
  jest.mocked(isPluginSystemInitialized).mockReturnValue(false)
  jest.mocked(initializePlugins).mockImplementationOnce(async () => {
    order.push('initializePlugins')
    return { kind: 'loaded', stats: { total: 1, enabled: 1, disabled: 0, errors: 0 }, warnings: [], errors: [], unreadFolders: [] }
  })
  validate.mockImplementationOnce(async () => {
    order.push('validateApiKey')
    return true
  })

  const reachable = await refreshLocalReachability(ollama)

  expect(reachable).toBe(true)
  expect(initializePlugins).toHaveBeenCalledTimes(1)
  expect(order).toEqual(['initializePlugins', 'validateApiKey'])
})
