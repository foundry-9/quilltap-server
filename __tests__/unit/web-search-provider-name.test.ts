/**
 * @jest-environment node
 *
 * A stored `search_web` provider choice must name an installed search plugin.
 * An installed one without a key is still accepted; null is never checked.
 */

import {
  InstalledSearchProviderNameSchema,
  isInstalledSearchProvider,
  UNKNOWN_SEARCH_PROVIDER_MESSAGE,
} from '@/lib/tools/web-search-provider-name'

jest.mock('@/lib/plugins/search-provider-registry', () => ({
  searchProviderRegistry: { getAllProviders: jest.fn(), getProvider: jest.fn() },
}))

import { searchProviderRegistry } from '@/lib/plugins/search-provider-registry'

const installed = ['BRAVE', 'SERPER']

beforeEach(() => {
  jest.clearAllMocks()
  jest.mocked(searchProviderRegistry.getAllProviders).mockReturnValue(
    installed.map((providerName) => ({ metadata: { providerName } })) as never,
  )
  jest.mocked(searchProviderRegistry.getProvider).mockImplementation(
    (name: string) => (installed.includes(name) ? ({ metadata: { providerName: name } } as never) : null) as never,
  )
})

describe('isInstalledSearchProvider', () => {
  it('accepts an installed provider, whether or not it has a key', () => {
    expect(isInstalledSearchProvider('BRAVE')).toBe(true)
    expect(isInstalledSearchProvider('SERPER')).toBe(true)
  })

  it('refuses a name no installed plugin has', () => {
    expect(isInstalledSearchProvider('NOPE')).toBe(false)
  })
})

describe('InstalledSearchProviderNameSchema', () => {
  it('passes an installed name, trimmed', () => {
    expect(InstalledSearchProviderNameSchema.parse('  BRAVE ')).toBe('BRAVE')
  })

  it('fails an unknown name with the shared message', () => {
    const result = InstalledSearchProviderNameSchema.safeParse('NOPE')
    expect(result.success).toBe(false)
    expect(result.error?.issues[0].message).toBe(UNKNOWN_SEARCH_PROVIDER_MESSAGE)
  })

  it('never checks null when made nullable', () => {
    expect(InstalledSearchProviderNameSchema.nullable().parse(null)).toBeNull()
    expect(searchProviderRegistry.getProvider).not.toHaveBeenCalled()
  })
})
