/**
 * `keyRequirement`, `providersForKind`, `takesBaseUrl`, `defaultBaseUrl`
 * (`lib/ui/profiles/provider-facts`); `findProvider`
 * (`lib/ui/find-provider`); `providersLoadErrorMessage`
 * (`lib/query/entity-lists`).
 */

import { keyRequirement, providersForKind, takesBaseUrl, defaultBaseUrl } from '@/lib/ui/profiles/provider-facts'
import { findProvider } from '@/lib/ui/find-provider'
import { providersLoadErrorMessage } from '@/lib/query/entity-lists'

const LOAD_ERROR = 'The roster of providers could not be fetched (Failed to fetch providers).'

describe('the embedding profile editor', () => {

  it('takes its providers and their needs from the catalogue rows', () => {
    const rows = [
      { name: 'OPENAI', displayName: 'OpenAI', kinds: ['chat', 'image', 'embedding'], configRequirements: { requiresApiKey: true, requiresBaseUrl: false } },
      { name: 'ANTHROPIC', displayName: 'Anthropic', kinds: ['chat'], configRequirements: { requiresApiKey: true, requiresBaseUrl: false } },
      { name: 'LLAMA_CPP', displayName: 'llama.cpp', kinds: ['chat', 'embedding'], configRequirements: { requiresApiKey: false, acceptsApiKey: true, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:9931' } },
    ]
    const listed = providersForKind(rows, 'embedding')
    expect(listed.map((row) => ({
      name: row.name,
      displayName: row.displayName,
      key: keyRequirement(row),
      requiresBaseUrl: takesBaseUrl(row),
      baseUrlDefault: defaultBaseUrl(row),
    }))).toEqual([
      { name: 'OPENAI', displayName: 'OpenAI', key: 'required', requiresBaseUrl: false, baseUrlDefault: undefined },
      { name: 'LLAMA_CPP', displayName: 'llama.cpp', key: 'optional', requiresBaseUrl: true, baseUrlDefault: 'http://localhost:9931' },
    ])
  })
})

describe('provider lookups on the client', () => {
  it('resolve a legacy name to the provider that lists it, ignoring case', () => {
    const providers = [
      { name: 'OPENAI', legacyNames: [] },
      { name: 'GOOGLE', legacyNames: ['GOOGLE_IMAGEN'] },
    ]
    expect(findProvider(providers, 'GOOGLE')?.name).toBe('GOOGLE')
    expect(findProvider(providers, 'GOOGLE_IMAGEN')?.name).toBe('GOOGLE')
    expect(findProvider(providers, 'google_imagen')?.name).toBe('GOOGLE')
    expect(findProvider(providers, 'VOYAGE')).toBeUndefined()
  })

  it('word the load error once, for every editor', () => {
    expect(providersLoadErrorMessage(null)).toBeNull()
    expect(providersLoadErrorMessage(new Error('Failed to fetch providers'))).toBe(LOAD_ERROR)
  })
})
