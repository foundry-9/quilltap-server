/**
 * #435: more than one call at a time to a local background model is warned
 * about — in the log at the gate, once per profile and limit, and through the
 * settings card's `backgroundRoute` — and never clamped.
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { defaultInstanceSettings, getInstanceSettings } from '@/lib/instance-settings'
import {
  resolveDefaultBackgroundRoute,
  warnIfParallelCallsOnLocal,
} from '@/lib/llm/local-parallel-calls'
import type { ConnectionProfile } from '@/lib/schemas/types'
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn().mockReturnThis() },
}))
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(),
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

const warn = jest.mocked(logger.warn)

function profile(id: string, provider: string, over: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id,
    userId: 'user-1',
    name: `${id} profile`,
    provider,
    modelName: `${id}-model`,
    isDefault: false,
    isCheap: false,
    parameters: {},
    ...over,
  } as unknown as ConnectionProfile
}

const local = (id: string) => ({ isLocal: true, provider: 'OLLAMA', modelName: 'llama', connectionProfileId: id })

// Which providers run locally is read from the scanned plugin manifests;
// this file scans none, so it is told what the bundled ones declare.
beforeAll(() => {
  scanBundledLocalProviders()
})

beforeEach(() => {
  warn.mockClear()
})

describe('warnIfParallelCallsOnLocal', () => {
  it('warns once for a local route with more than one lane, then stays quiet for the same profile and limit', () => {
    warnIfParallelCallsOnLocal(local('p-once'), 4, 'memory extraction', { chatId: 'c1' })
    warnIfParallelCallsOnLocal(local('p-once'), 4, 'memory extraction', { chatId: 'c2' })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0][1]).toMatchObject({ where: 'memory extraction', limit: 4, provider: 'OLLAMA', chatId: 'c1' })
  })

  it('warns again when the limit changes', () => {
    warnIfParallelCallsOnLocal(local('p-change'), 4, 'summary fold')
    warnIfParallelCallsOnLocal(local('p-change'), 2, 'summary fold')
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('says nothing for one lane, a hosted route or no route', () => {
    warnIfParallelCallsOnLocal(local('p-one'), 1, 'memory extraction')
    warnIfParallelCallsOnLocal({ ...local('p-hosted'), isLocal: false, provider: 'OPENAI' }, 8, 'memory extraction')
    warnIfParallelCallsOnLocal(null, 8, 'memory extraction')
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('resolveDefaultBackgroundRoute', () => {
  function stubRepos(profiles: ConnectionProfile[], cheapLLMSettings: Record<string, unknown> | null) {
    jest.mocked(getRepositories).mockReturnValue({
      connections: { findAll: jest.fn(async () => profiles) },
    } as never)
    jest.mocked(getInstanceSettings).mockResolvedValue(
      (cheapLLMSettings ? { cheapLLMSettings } : defaultInstanceSettings()) as never,
    )
  }

  it('reports a local background model chosen as the global cheap default', async () => {
    const hosted = profile('hosted', 'OPENAI', { isDefault: true })
    const ollama = profile('ollama', 'OLLAMA', { baseUrl: 'http://localhost:11434' })
    stubRepos([hosted, ollama], { strategy: 'PROVIDER_CHEAPEST', defaultCheapProfileId: 'ollama', fallbackToLocal: false })

    await expect(resolveDefaultBackgroundRoute()).resolves.toEqual({
      isLocal: true,
      provider: 'OLLAMA',
      modelName: 'ollama-model',
      profileName: 'ollama profile',
    })
  })

  it('reports a hosted background model as not local', async () => {
    stubRepos([profile('hosted', 'OPENAI', { isDefault: true })], { strategy: 'PROVIDER_CHEAPEST', fallbackToLocal: false })
    const route = await resolveDefaultBackgroundRoute()
    expect(route?.isLocal).toBe(false)
  })

  it('answers null with no profiles, and on a failed read', async () => {
    stubRepos([], null)
    await expect(resolveDefaultBackgroundRoute()).resolves.toBeNull()

    jest.mocked(getRepositories).mockReturnValue({
      connections: { findAll: jest.fn(async () => { throw new Error('locked') }) },
    } as never)
    jest.mocked(getInstanceSettings).mockResolvedValue(defaultInstanceSettings())
    await expect(resolveDefaultBackgroundRoute()).resolves.toBeNull()
    expect(warn).toHaveBeenCalledWith('[Parallel Calls] Could not resolve the default background route', { error: 'locked' })
  })
})
