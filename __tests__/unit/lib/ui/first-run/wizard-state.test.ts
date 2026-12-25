/**
 * The setup wizard's rules: what an existing setup preloads, when a step may be
 * left, and what Save writes.
 */

import { EXISTING_KEY_MASK, type ProviderInfo } from '@/lib/ui/first-run/types'
import {
  INITIAL_WIZARD_STATE,
  canLeaveStep,
  preloadedWizardState,
  stackSaveInput,
  type WizardState,
} from '@/lib/ui/first-run/wizard-state'

const provider = (id: string, requiresApiKey: boolean, chat = true): ProviderInfo => ({
  id,
  displayName: `The ${id}`,
  description: '',
  abbreviation: id,
  capabilities: { chat, imageGeneration: !chat, embeddings: false, webSearch: false },
  configRequirements: { requiresApiKey, requiresBaseUrl: !requiresApiKey },
})

const at = (state: Partial<WizardState>): WizardState => ({
  ...INITIAL_WIZARD_STATE,
  availableProviders: [provider('KEYED', true), provider('LOCAL', false), provider('EASEL', true, false)],
  ...state,
})

type Config = Parameters<typeof preloadedWizardState>[0]
const EMPTY: Config = { apiKeys: [], connectionProfiles: [], embeddingProfiles: [], imageProfiles: [], chatSettings: {} }

describe('preloadedWizardState', () => {
  it('starts an empty instance from nothing', () => {
    expect(preloadedWizardState(EMPTY)).toMatchObject({
      selectedProviders: [],
      apiKeys: {},
      chatConfig: { provider: '', model: '' },
      cheapConfig: { strategy: 'PROVIDER_CHEAPEST' },
      embeddingConfig: null,
      imageConfig: null,
    })
  })

  it('ticks a provider in use that has no key, at its saved address, but never the Built-in embedder (#809)', () => {
    const row = { apiKeyId: null, isDefault: true }
    const state = preloadedWizardState({
      ...EMPTY,
      connectionProfiles: [
        { ...row, id: 'p-1', name: 'Attic', provider: 'LOCAL', baseUrl: 'http://attic.local', modelName: 'm', isCheap: false },
      ],
      embeddingProfiles: [
        { ...row, id: 'e-1', name: 'Built-in', provider: 'BUILTIN', baseUrl: null, modelName: 'tfidf', dimensions: null },
      ],
    })
    expect(state.selectedProviders).toEqual(['LOCAL'])
    expect(state.baseUrls).toEqual({ LOCAL: 'http://attic.local' })
    expect(canLeaveStep(at({ ...state, currentStep: 'api-keys' }))).toBe(true)
  })

  it('shows the key a profile uses, not merely the first of its provider', () => {
    const key = { provider: 'KEYED', isActive: true }
    const state = preloadedWizardState({
      ...EMPTY,
      apiKeys: [{ ...key, id: 'k-1', label: 'First' }, { ...key, id: 'k-2', label: 'Second' }],
      imageProfiles: [
        { id: 'i-1', name: 'Easel', provider: 'KEYED', apiKeyId: 'k-2', baseUrl: null, modelName: 'm', isDefault: true },
      ],
    })
    expect(state.apiKeys?.KEYED?.apiKeyId).toBe('k-2')
  })

  it('ticks each provider with a key once, masks the key, and takes the default and cheap profiles', () => {
    const row = { apiKeyId: 'k-1', baseUrl: null, provider: 'KEYED' }
    const state = preloadedWizardState({
      ...EMPTY,
      chatSettings: { cheapLLMSettings: { strategy: 'USER_DEFINED' } },
      apiKeys: [
        { id: 'k-1', provider: 'KEYED', label: 'First', isActive: true },
        { id: 'k-2', provider: 'KEYED', label: 'Second', isActive: true },
      ],
      connectionProfiles: [
        { ...row, id: 'p-1', name: 'Small', modelName: 'small', isDefault: false, isCheap: true },
        { ...row, id: 'p-2', name: 'Large', modelName: 'large', isDefault: true, isCheap: false },
      ],
    })
    expect(state.selectedProviders).toEqual(['KEYED'])
    expect(state.apiKeys).toEqual({
      KEYED: { label: 'First', key: EXISTING_KEY_MASK, validated: true, apiKeyId: 'k-1' },
    })
    expect(state.chatConfig).toEqual({ provider: 'KEYED', model: 'large' })
    expect(state.cheapConfig).toEqual({ strategy: 'USER_DEFINED', provider: 'KEYED', model: 'small' })
    expect(state.existingProfiles?.chat?.id).toBe('p-2')
    expect(state.takenProfileNames?.connection).toEqual(['Small', 'Large'])
  })
})

describe('canLeaveStep', () => {
  it('needs a provider that can chat', () => {
    expect(canLeaveStep(at({}))).toBe(false)
    expect(canLeaveStep(at({ selectedProviders: ['EASEL'] }))).toBe(false)
    expect(canLeaveStep(at({ selectedProviders: ['EASEL', 'LOCAL'] }))).toBe(true)
  })

  it('needs every key validated, where a key is needed', () => {
    const keys = (validated: boolean) => ({ KEYED: { label: '', key: '', validated, apiKeyId: 'k-1' } })
    const reached = { LOCAL: { label: '', key: '', validated: true } }
    const address = { LOCAL: 'http://attic.local' }
    const both = { currentStep: 'api-keys' as const, selectedProviders: ['KEYED', 'LOCAL'], baseUrls: address }
    expect(canLeaveStep(at(both))).toBe(false)
    expect(canLeaveStep(at({ ...both, apiKeys: { ...reached, ...keys(false) } }))).toBe(false)
    expect(canLeaveStep(at({ ...both, apiKeys: { ...reached, ...keys(true) } }))).toBe(true)
    // An entry that names no stored key proves none.
    expect(canLeaveStep(at({ ...both, apiKeys: { ...reached, KEYED: { label: '', key: '', validated: true } } }))).toBe(false)
  })

  it('needs an address validated, where a provider takes one and no key (#809)', () => {
    const local = { currentStep: 'api-keys' as const, selectedProviders: ['LOCAL'] }
    const entry = (validated: boolean) => ({ LOCAL: { label: '', key: '', validated } })
    const baseUrls = { LOCAL: 'http://attic.local' }
    expect(canLeaveStep(at(local))).toBe(false)
    expect(canLeaveStep(at({ ...local, baseUrls, apiKeys: entry(false) }))).toBe(false)
    expect(canLeaveStep(at({ ...local, apiKeys: entry(true) }))).toBe(false)
    expect(canLeaveStep(at({ ...local, baseUrls, apiKeys: entry(true) }))).toBe(true)
  })

  it('needs a chat model, and nothing of the optional steps', () => {
    expect(canLeaveStep(at({ currentStep: 'models', chatConfig: { provider: 'KEYED', model: '' } }))).toBe(false)
    expect(canLeaveStep(at({ currentStep: 'models', chatConfig: { provider: 'KEYED', model: 'large' } }))).toBe(true)
    expect(canLeaveStep(at({ currentStep: 'embedding' }))).toBe(true)
    expect(canLeaveStep(at({ currentStep: 'image' }))).toBe(true)
  })
})

describe('stackSaveInput', () => {
  it('tells a key and address chosen in this run from those it found, and sends no address to a provider that takes none', () => {
    const entry = (apiKeyId: string) => ({ label: '', key: '', validated: true, apiKeyId })
    const input = stackSaveInput(
      at({
        apiKeys: { KEYED: entry('k-1'), EASEL: entry('k-new') },
        baseUrls: { LOCAL: 'http://attic.local', KEYED: 'http://hidden' },
        foundConnections: { apiKeyIds: { KEYED: 'k-1', EASEL: 'k-old' }, baseUrls: { LOCAL: 'http://cellar.local', KEYED: 'http://hidden' } },
      }),
    )
    expect([...(input.unchangedKeys ?? [])]).toEqual(['KEYED'])
    expect([...(input.unchangedAddresses ?? [])]).toEqual([])
    expect(input.baseUrls).toEqual({ LOCAL: 'http://attic.local' })
    expect(input.requiresApiKey?.('LOCAL')).toBe(false)
  })

  it('sends key ids and never a key', () => {
    const input = stackSaveInput(
      at({ apiKeys: { KEYED: { label: '', key: 'pretend-key', validated: true, apiKeyId: 'k-1' } } }),
    )
    expect(input.apiKeyIds).toEqual({ KEYED: 'k-1' })
    expect(JSON.stringify(input)).not.toContain('pretend-key')
    expect(input.providerDisplayName('KEYED')).toBe('The KEYED')
    expect(input.providerDisplayName('GONE')).toBe('GONE')
  })
})
