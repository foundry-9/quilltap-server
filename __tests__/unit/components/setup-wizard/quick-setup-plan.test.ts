/**
 * @jest-environment node
 *
 * Quick Setup makes a few choices for the operator. They are pure, and tested
 * here: which providers get a key field, which stored key stands for a
 * provider, and which memory-search option the page starts on.
 */

import {
  BUILTIN_EMBEDDING_VALUE,
  defaultEmbeddingValue,
  embeddingOptionsFor,
  firstActiveKeyByProvider,
  quickSetupProviders,
} from '@/components/setup-wizard/quick-setup-plan'
import type { ProviderInfo } from '@/components/setup-wizard/useProviderWizardState'

function provider(id: string, config: Partial<ProviderInfo['configRequirements']> = {}): ProviderInfo {
  return {
    id,
    displayName: id,
    description: '',
    abbreviation: id.slice(0, 3),
    colors: { bg: '', text: '', icon: '' },
    capabilities: { chat: true, imageGeneration: false, embeddings: true, webSearch: false },
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false, ...config },
  }
}

describe('quickSetupProviders', () => {
  it('offers only the providers a key alone reaches', () => {
    const offered = quickSetupProviders([
      provider('OPENAI'),
      provider('OLLAMA', { requiresApiKey: false, requiresBaseUrl: true }),
      provider('OPENAI_COMPATIBLE', { requiresApiKey: true, requiresBaseUrl: true }),
    ])
    expect(offered.map((p) => p.id)).toEqual(['OPENAI'])
  })
})

describe('firstActiveKeyByProvider', () => {
  it('takes the first active key of each provider and skips inactive ones', () => {
    expect(
      firstActiveKeyByProvider([
        { id: 'k0', provider: 'OPENAI', label: 'old', isActive: false },
        { id: 'k1', provider: 'OPENAI', label: 'a', isActive: true },
        { id: 'k2', provider: 'OPENAI', label: 'b', isActive: true },
        { id: 'k3', provider: 'ANTHROPIC', label: 'c', isActive: true },
      ])
    ).toEqual({ OPENAI: 'k1', ANTHROPIC: 'k3' })
  })
})

describe('memory-search options', () => {
  const options = embeddingOptionsFor(provider('OPENAI'), [
    { id: 'text-embedding-3-small', name: 'Small', dimensions: 1536 },
    { id: 'text-embedding-3-large', name: 'Large', dimensions: 3072 },
  ])

  it('carries the provider, model and dimensions each option saves', () => {
    expect(options[0]).toEqual({
      value: 'OPENAI::text-embedding-3-small',
      label: 'OPENAI — Small',
      config: { provider: 'OPENAI', model: 'text-embedding-3-small', dimensions: 1536 },
    })
  })

  it("starts on the first provider's first model", () => {
    expect(defaultEmbeddingValue(options)).toBe('OPENAI::text-embedding-3-small')
  })

  it('starts on Built-in when no provider with a key offers embeddings', () => {
    expect(defaultEmbeddingValue([])).toBe(BUILTIN_EMBEDDING_VALUE)
  })
})
