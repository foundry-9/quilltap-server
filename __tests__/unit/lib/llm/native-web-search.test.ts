/**
 * @jest-environment node
 *
 * lib/llm/native-web-search.ts — whether a connection profile searches the
 * web on the provider's side.
 */

import { nativeWebSearchSupported, profileUsesNativeWebSearch } from '@/lib/llm/native-web-search'
import { createLLMProvider } from '@/lib/llm'

jest.mock('@/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}))

jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(),
}))

const mockCreate = jest.mocked(createLLMProvider)

describe('nativeWebSearchSupported', () => {
  it('is true only when the profile asks and the provider supports it', () => {
    expect(nativeWebSearchSupported({ useNativeWebSearch: true }, { supportsWebSearch: true })).toBe(true)
    expect(nativeWebSearchSupported({ useNativeWebSearch: true }, { supportsWebSearch: false })).toBe(false)
    expect(nativeWebSearchSupported({ useNativeWebSearch: false }, { supportsWebSearch: true })).toBe(false)
    expect(nativeWebSearchSupported({ useNativeWebSearch: undefined } as never, {})).toBe(false)
  })
})

describe('profileUsesNativeWebSearch', () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it('needs the profile to ask and the provider to support it', async () => {
    mockCreate.mockResolvedValue({ supportsWebSearch: true } as never)
    await expect(profileUsesNativeWebSearch({ provider: 'NANOGPT', useNativeWebSearch: true } as never)).resolves.toBe(true)

    mockCreate.mockResolvedValue({ supportsWebSearch: false } as never)
    await expect(profileUsesNativeWebSearch({ provider: 'OLLAMA', useNativeWebSearch: true } as never)).resolves.toBe(false)
  })

  it('does not look the provider up for a profile that does not ask', async () => {
    await expect(profileUsesNativeWebSearch({ provider: 'NANOGPT', useNativeWebSearch: false } as never)).resolves.toBe(false)
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('reads a provider that cannot be created as no native search', async () => {
    mockCreate.mockRejectedValue(new Error('plugin not loaded'))
    await expect(profileUsesNativeWebSearch({ provider: 'GONE', useNativeWebSearch: true } as never)).resolves.toBe(false)
  })

  it('passes the profile base URL to the provider', async () => {
    mockCreate.mockResolvedValue({ supportsWebSearch: true } as never)
    await profileUsesNativeWebSearch({ provider: 'OPENAI', useNativeWebSearch: true, baseUrl: 'https://example.test/v1' } as never)
    expect(mockCreate).toHaveBeenCalledWith('OPENAI', 'https://example.test/v1')
  })
})
