/**
 * lib/llm/model-management — the one place the host reaches into a provider
 * plugin for model management. A plugin qualifies by carrying a complete
 * `modelManagement` object; the base URL is rewritten for Docker on the way.
 */

const mockGetProvider = jest.fn()
const mockRewrite = jest.fn((url: string) => url.replace('localhost', 'host.docker.internal'))

jest.mock('@/lib/plugins/provider-registry', () => ({
  providerRegistry: { getProvider: (...args: unknown[]) => mockGetProvider(...args) },
  // The registry's own rewrite, over the mocked host rewrite below.
  resolveProviderBaseUrl: (url?: string) => (url ? mockRewrite(url) : url),
}))
jest.mock('@/lib/host-rewrite', () => ({
  rewriteLocalhostUrl: (url: string) => mockRewrite(url),
}))

import {
  describeModelServer,
  providerManagesModels,
  runModelManagementAction,
} from '@/lib/llm/model-management'

const manager = {
  describe: jest.fn(),
  load: jest.fn(),
  unload: jest.fn(),
  download: jest.fn(),
  remove: jest.fn(),
}

beforeEach(() => {
  jest.clearAllMocks()
  mockGetProvider.mockImplementation((name: string) => {
    if (name === 'LLAMA_CPP') return { text: { modelManagement: manager } }
    if (name === 'HALF') return { text: { modelManagement: { describe: jest.fn(), load: jest.fn() } } }
    if (name === 'OPENAI') return {}
    return null
  })
})

describe('providerManagesModels', () => {
  it('is true only for a plugin carrying the whole contract', () => {
    expect(providerManagesModels('LLAMA_CPP')).toBe(true)
    expect(providerManagesModels('HALF')).toBe(false)
    expect(providerManagesModels('OPENAI')).toBe(false)
    expect(providerManagesModels('NOBODY')).toBe(false)
  })
})

describe('describeModelServer', () => {
  it('asks the plugin, with the address rewritten', async () => {
    manager.describe.mockResolvedValue({ manageable: true, models: [] })
    await expect(describeModelServer('LLAMA_CPP', 'sekrit', 'http://localhost:9931')).resolves.toEqual({ manageable: true, models: [] })
    expect(manager.describe).toHaveBeenCalledWith('sekrit', 'http://host.docker.internal:9931')
  })

  it('refuses a provider that manages nothing', async () => {
    await expect(describeModelServer('OPENAI', '', 'http://x')).rejects.toThrow('does not manage models')
  })
})

describe('runModelManagementAction', () => {
  it.each(['load', 'unload', 'download', 'remove'] as const)('routes %s to the plugin method of that name', async (action) => {
    await runModelManagementAction(action, 'LLAMA_CPP', '', 'http://localhost:9931', 'a/b')
    expect(manager[action]).toHaveBeenCalledWith('', 'http://host.docker.internal:9931', 'a/b')
    for (const other of ['load', 'unload', 'download', 'remove'] as const) {
      if (other !== action) expect(manager[other]).not.toHaveBeenCalled()
    }
  })

  it('refuses a provider that manages nothing', async () => {
    await expect(runModelManagementAction('remove', 'OPENAI', '', 'http://x', 'a/b')).rejects.toThrow('does not manage models')
  })
})
