/**
 * The setup wizard's rules that both UIs share (5.0 port, L25): what an
 * existing setup preloads, when a step may be left, and what Save writes.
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

  it('ticks each provider with a key once, masks the key, and takes the default and cheap profiles', () => {
    const row = { apiKeyId: 'k-1', baseUrl: null, provider: 'KEYED' }
    const state = preloadedWizardState({
      ...EMPTY,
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
    const keys = (validated: boolean) => ({ KEYED: { label: '', key: '', validated } })
    expect(canLeaveStep(at({ currentStep: 'api-keys', selectedProviders: ['LOCAL'] }))).toBe(true)
    const both = { currentStep: 'api-keys' as const, selectedProviders: ['KEYED', 'LOCAL'] }
    expect(canLeaveStep(at(both))).toBe(false)
    expect(canLeaveStep(at({ ...both, apiKeys: keys(false) }))).toBe(false)
    expect(canLeaveStep(at({ ...both, apiKeys: keys(true) }))).toBe(true)
  })

  it('needs a chat model, and nothing of the optional steps', () => {
    expect(canLeaveStep(at({ currentStep: 'models', chatConfig: { provider: 'KEYED', model: '' } }))).toBe(false)
    expect(canLeaveStep(at({ currentStep: 'models', chatConfig: { provider: 'KEYED', model: 'large' } }))).toBe(true)
    expect(canLeaveStep(at({ currentStep: 'embedding' }))).toBe(true)
    expect(canLeaveStep(at({ currentStep: 'image' }))).toBe(true)
  })
})

describe('stackSaveInput', () => {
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
