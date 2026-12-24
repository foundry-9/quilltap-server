/**
 * The questions every profile editor asks of the provider catalogue
 * (`components/profiles/provider-facts.ts`): which providers a kind lists,
 * the key field, the keys it offers and the one it chooses, the address, and
 * what may leave the form (Bugs 73 and 76, one rule for every kind).
 */

import { isKeyForProvider, keyRequirement, keysForProvider, kindsOffered, outboundApiKeyId, outboundBaseUrl, preselectedKeyId, providersForKind, withProviderChosen } from '@/lib/ui/profiles/provider-facts'
import type { ProfileProviderRow } from '@/lib/ui/profiles/provider-facts'

const ROWS: ProfileProviderRow[] = [
  { name: 'OPENAI', kinds: ['chat', 'image', 'embedding'], configRequirements: { requiresApiKey: true, requiresBaseUrl: false } },
  { name: 'GOOGLE', kinds: ['chat', 'image'], legacyNames: ['GOOGLE_IMAGEN'], configRequirements: { requiresApiKey: true } },
  { name: 'OLLAMA', kinds: ['chat', 'embedding'], configRequirements: { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:11434' } },
  { name: 'LLAMA_CPP', kinds: ['chat', 'embedding'], configRequirements: { requiresApiKey: false, acceptsApiKey: true, requiresBaseUrl: true } },
  { name: 'SEARCHER', kinds: ['search'], configRequirements: { requiresApiKey: true } },
  // A row from before `kinds`: its capability flags answer.
  { name: 'OLDCHAT', capabilities: { chat: true, imageGeneration: false, embeddings: false }, configRequirements: { requiresApiKey: true } },
]

const KEYS = [
  { id: 'k-openai', label: 'OpenAI', provider: 'OPENAI' },
  { id: 'k-google', label: 'Google', provider: 'GOOGLE' },
  { id: 'k-llama-1', label: 'Llama one', provider: 'LLAMA_CPP' },
]

describe('provider facts for the profile editors', () => {
  it('lists the providers that serve a kind', () => {
    expect(providersForKind(ROWS, 'connection').map((r) => r.name)).toEqual(['OPENAI', 'GOOGLE', 'OLLAMA', 'LLAMA_CPP', 'OLDCHAT'])
    expect(providersForKind(ROWS, 'image').map((r) => r.name)).toEqual(['OPENAI', 'GOOGLE'])
    expect(providersForKind(ROWS, 'embedding').map((r) => r.name)).toEqual(['OPENAI', 'OLLAMA', 'LLAMA_CPP'])
  })

  it('reads the key field from the requirements, an unknown provider demanding one', () => {
    expect(keyRequirement(ROWS[0])).toBe('required')
    expect(keyRequirement(ROWS[2])).toBe('none')
    expect(keyRequirement(ROWS[3])).toBe('optional')
    expect(keyRequirement(undefined)).toBe('required')
  })

  it('offers the keys saved for the provider, a legacy name included', () => {
    expect(keysForProvider(KEYS, 'GOOGLE_IMAGEN', ROWS).map((k) => k.id)).toEqual(['k-google'])
    expect(keysForProvider(KEYS, 'OPENAI', ROWS).map((k) => k.id)).toEqual(['k-openai'])
    expect(isKeyForProvider('OPENAI', 'GOOGLE', ROWS)).toBe(false)
    // Neither list loaded: only the same name counts.
    expect(isKeyForProvider('GOOGLE', 'GOOGLE_IMAGEN', [])).toBe(false)
  })

  it('chooses the only key of a provider that needs one, and an optional one only from its card', () => {
    expect(preselectedKeyId(KEYS, 'OPENAI', ROWS)).toBe('k-openai')
    expect(preselectedKeyId(KEYS, 'LLAMA_CPP', ROWS)).toBe('')
    expect(preselectedKeyId(KEYS, 'LLAMA_CPP', ROWS, { fromCard: true })).toBe('k-llama-1')
    expect(preselectedKeyId([...KEYS, { id: 'k-openai-2', label: 'Two', provider: 'OPENAI' }], 'OPENAI', ROWS)).toBe('')
    expect(preselectedKeyId(KEYS, 'OLLAMA', ROWS, { fromCard: true })).toBe('')
  })

  it('fills the default address and the only key when a provider is chosen, keeping what is held', () => {
    const blank = { name: '', provider: 'OPENAI', apiKeyId: '', baseUrl: '', modelName: '', isDefault: false }
    expect(withProviderChosen(blank, 'OLLAMA', { rows: ROWS, keys: KEYS })).toMatchObject({
      provider: 'OLLAMA',
      baseUrl: 'http://localhost:11434',
      apiKeyId: '',
    })
    expect(withProviderChosen(blank, 'OPENAI', { rows: ROWS, keys: KEYS }).apiKeyId).toBe('k-openai')
    const held = { ...blank, apiKeyId: 'k-google', baseUrl: 'http://box:1' }
    expect(withProviderChosen(held, 'OLLAMA', { rows: ROWS, keys: KEYS })).toMatchObject({ apiKeyId: 'k-google', baseUrl: 'http://box:1' })
  })

  it('swaps one provider\'s default address for the next provider\'s, never a typed one', () => {
    const rows: ProfileProviderRow[] = [
      ...ROWS,
      { name: 'LLAMA_SERVER', kinds: ['chat', 'embedding'], configRequirements: { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:9931' } },
    ]
    const onOllama = { name: '', provider: 'OLLAMA', apiKeyId: '', baseUrl: 'http://localhost:11434', modelName: '', isDefault: false }
    // Ollama's default was filled in, not typed: the next provider's own replaces it.
    expect(withProviderChosen(onOllama, 'LLAMA_SERVER', { rows, keys: KEYS }).baseUrl).toBe('http://localhost:9931')
    // A provider that takes an address but names no default is left blank, not with a stranger's.
    expect(withProviderChosen(onOllama, 'LLAMA_CPP', { rows, keys: KEYS }).baseUrl).toBe('')
    // A provider that takes no address leaves the field as it was (it is not sent).
    expect(withProviderChosen(onOllama, 'OPENAI', { rows, keys: KEYS }).baseUrl).toBe('http://localhost:11434')
    // ...and coming back from it to another local provider still swaps the stale default.
    const viaOpenAi = withProviderChosen(onOllama, 'OPENAI', { rows, keys: KEYS })
    expect(withProviderChosen(viaOpenAi, 'LLAMA_SERVER', { rows, keys: KEYS }).baseUrl).toBe('http://localhost:9931')
    // A typed address survives every switch.
    const typed = { ...onOllama, baseUrl: 'http://box.local:9090/v1' }
    expect(withProviderChosen(typed, 'LLAMA_SERVER', { rows, keys: KEYS }).baseUrl).toBe('http://box.local:9090/v1')
    expect(withProviderChosen(typed, 'LLAMA_CPP', { rows, keys: KEYS }).baseUrl).toBe('http://box.local:9090/v1')
  })

  it('sends only an address and a key the provider takes (Bugs 73 and 76)', () => {
    expect(outboundBaseUrl('OPENAI', 'http://localhost:11434', ROWS)).toBe('')
    expect(outboundBaseUrl('OLLAMA', 'http://localhost:11434', ROWS)).toBe('http://localhost:11434')
    expect(outboundBaseUrl('GONE', 'http://kept', ROWS)).toBe('http://kept')
    expect(outboundApiKeyId('OLLAMA', 'k-openai', ROWS, KEYS)).toBe('')
    expect(outboundApiKeyId('GOOGLE', 'k-openai', ROWS, KEYS)).toBe('')
    expect(outboundApiKeyId('GOOGLE_IMAGEN', 'k-google', ROWS, KEYS)).toBe('k-google')
    expect(outboundApiKeyId('GOOGLE', 'k-openai', [], [])).toBe('k-openai')
  })

  it('offers on a provider card the kinds its row serves', () => {
    expect(kindsOffered(ROWS[2], true)).toEqual({ connection: true, image: false, embedding: true })
    expect(kindsOffered(ROWS[4], true)).toEqual({ connection: false, image: false, embedding: false })
    expect(kindsOffered(undefined, false)).toEqual({ connection: true, image: true, embedding: true })
    expect(kindsOffered(undefined, true)).toEqual({ connection: false, image: false, embedding: false })
  })
})
