/**
 * @jest-environment node
 *
 * `resolveProfileWebReach` (lib/tools/web-capabilities.ts): what a run on one
 * connection profile can reach on the web — `search_web` (the profile allows
 * it and a search provider has its key), native search, and curl.
 */

import { resolveProfileWebReach } from '@/lib/tools/web-capabilities'

jest.mock('@/lib/tools/handlers/web-search-handler', () => ({
  isWebSearchConfigured: jest.fn(),
}))
jest.mock('@/lib/plugins/tool-registry', () => ({
  toolRegistry: { hasPlugin: jest.fn() },
}))
jest.mock('@/lib/llm/native-web-search', () => ({
  profileUsesNativeWebSearch: jest.fn(),
}))

import { isWebSearchConfigured } from '@/lib/tools/handlers/web-search-handler'
import { toolRegistry } from '@/lib/plugins/tool-registry'
import { profileUsesNativeWebSearch } from '@/lib/llm/native-web-search'

const findByUserAndPlugin = jest.fn()
const repos = { pluginConfigs: { findByUserAndPlugin } } as never
const profile = (over: Record<string, unknown> = {}) =>
  ({ provider: 'ANTHROPIC', allowWebSearch: true, useNativeWebSearch: false, ...over }) as never

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(isWebSearchConfigured).mockResolvedValue(true)
  jest.mocked(toolRegistry.hasPlugin).mockReturnValue(true)
  jest.mocked(profileUsesNativeWebSearch).mockResolvedValue(false)
  findByUserAndPlugin.mockResolvedValue({ config: { allowedUrlPatterns: ['https://example.test/*'] } })
})

describe('resolveProfileWebReach', () => {
  it('offers search_web only when the profile allows it and a search provider is ready', async () => {
    await expect(resolveProfileWebReach(repos, 'u', profile())).resolves.toEqual({
      searchTool: true, nativeSearch: false, webFetch: true,
    })
    expect((await resolveProfileWebReach(repos, 'u', profile({ allowWebSearch: false }))).searchTool).toBe(false)

    jest.mocked(isWebSearchConfigured).mockResolvedValue(false)
    expect((await resolveProfileWebReach(repos, 'u', profile())).searchTool).toBe(false)
  })

  it('reports native search from profileUsesNativeWebSearch, with no search provider needed', async () => {
    jest.mocked(isWebSearchConfigured).mockResolvedValue(false)
    jest.mocked(profileUsesNativeWebSearch).mockResolvedValue(true)
    const reach = await resolveProfileWebReach(repos, 'u', profile({ allowWebSearch: false, useNativeWebSearch: true }))
    expect(reach).toEqual({ searchTool: false, nativeSearch: true, webFetch: true })
  })

  it('fetches pages only with curl installed and an allowed pattern', async () => {
    findByUserAndPlugin.mockResolvedValue({ config: { allowedUrlPatterns: [] } })
    expect((await resolveProfileWebReach(repos, 'u', profile())).webFetch).toBe(false)

    jest.mocked(toolRegistry.hasPlugin).mockReturnValue(false)
    expect((await resolveProfileWebReach(repos, 'u', profile())).webFetch).toBe(false)
  })
})
