/** The embedding profile's draft as the editor opens, and the line about a model. */

import {
  BUILTIN_PROVIDER,
  REEMBEDDING_BEGUN,
  describeModel,
  openingEmbeddingDraft,
  type EmbeddingProfile,
} from '@/lib/ui/profiles/embedding-form'

const providers = [
  { name: 'ANTHROPIC', kinds: ['chat'] },
  { name: 'OPENAI', kinds: ['chat', 'embedding'] },
  { name: 'OLLAMA', kinds: ['embedding'], configRequirements: { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:11434' } },
]
const keys = [{ id: 'k1', label: 'K', provider: 'OPENAI' }] as never[]
const blank = { name: '', apiKeyId: '', baseUrl: '', modelName: '', dimensions: '', isDefault: false }

describe('openingEmbeddingDraft', () => {
  it('opens a stored profile', () => {
    const profile: EmbeddingProfile = {
      id: 'e1',
      name: 'Mine',
      provider: 'OPENAI',
      apiKeyId: 'k9',
      baseUrl: 'u',
      modelName: 'small',
      dimensions: 512,
      isDefault: true,
    }
    expect(openingEmbeddingDraft(profile, 'OLLAMA', providers, keys)).toEqual({
      name: 'Mine',
      provider: 'OPENAI',
      apiKeyId: 'k9',
      baseUrl: 'u',
      modelName: 'small',
      dimensions: '512',
      isDefault: true,
    })
    expect(openingEmbeddingDraft({ id: 'e2', provider: 'BUILTIN' } as EmbeddingProfile, undefined, providers, keys)).toEqual({
      ...blank,
      provider: 'BUILTIN',
    })
  })

  it('opens a new one on the first embedding provider, with no key assumed where one is optional', () => {
    expect(openingEmbeddingDraft(null, undefined, providers, keys)).toEqual({ ...blank, provider: 'OPENAI', apiKeyId: 'k1' })
  })

  it('opens on the card’s provider with its address', () => {
    expect(openingEmbeddingDraft(null, 'OLLAMA', providers, keys)).toEqual({
      ...blank,
      provider: 'OLLAMA',
      baseUrl: 'http://localhost:11434',
    })
  })

  it('ignores a card for a provider that does not embed', () => {
    expect(openingEmbeddingDraft(null, 'ANTHROPIC', providers, []).provider).toBe('OPENAI')
  })

  it('chooses a lone optional key only from the card', () => {
    const optional = [{ name: 'OAC', kinds: ['embedding'], configRequirements: { requiresApiKey: false, acceptsApiKey: true } }]
    const own = [{ id: 'k2', label: 'K', provider: 'OAC' }] as never[]
    expect(openingEmbeddingDraft(null, 'OAC', optional, own).apiKeyId).toBe('k2')
    expect(openingEmbeddingDraft(null, undefined, optional, own).apiKeyId).toBe('')
  })

  it('falls back to the built-in embedder when the catalogue has none', () => {
    expect(openingEmbeddingDraft(null, undefined, [], []).provider).toBe(BUILTIN_PROVIDER)
  })
})

describe('describeModel', () => {
  it('joins a distinct name, the size and the description', () => {
    expect(describeModel({ id: 'm', name: 'Model M', dimensions: 768, description: 'Small' })).toBe(
      'Model M — 768 dimensions — Small',
    )
    expect(describeModel({ id: 'm', name: 'm', dimensions: 768 })).toBe('768 dimensions')
    expect(describeModel({ id: 'm', name: '', description: 'Small' })).toBe('Small')
  })

  it('has nothing to say of an unknown or bare model', () => {
    expect(describeModel(undefined)).toBeNull()
    expect(describeModel({ id: 'm', name: 'm' })).toBeNull()
  })

  it('tells that re-embedding has begun', () => {
    expect(REEMBEDDING_BEGUN).toMatch(/Re-embedding has begun.*Emb badge/)
  })
})
