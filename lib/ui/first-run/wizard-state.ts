/**
 * The provider setup wizard's state: its steps and their words, the reducer
 * every edit goes through, what an existing setup preloads, when a step may be
 * left, and what Save writes. Shared by the React wizard
 * (`components/setup-wizard/`) and the Angular one (5.0 port, spec 2 §5.4).
 *
 * @module lib/ui/first-run/wizard-state
 */

import { pickProfile } from '@/lib/profiles/pick'
import { existingProfilesFrom, type StackSaveInput } from './save-configuration'
import {
  EXISTING_KEY_MASK,
  type ChatConfig,
  type CheapConfig,
  type EmbeddingConfig,
  type ExistingProfiles,
  type ImageConfig,
  type ProviderInfo,
  type TakenProfileNames,
} from './types'
import type { loadExistingConfig } from './wizard-api'

// ============================================================================
// Types
// ============================================================================

export type WizardStep =
  | 'providers'
  | 'api-keys'
  | 'models'
  | 'embedding'
  | 'image'
  | 'confirm'

export interface ApiKeyEntry {
  label: string
  key: string
  validated: boolean
  apiKeyId?: string
  /**
   * True when this wizard run stored the key. Re-validating with a different
   * key then replaces that row's value instead of adding another; a key the
   * operator already had is never overwritten.
   */
  storedByWizard?: boolean
  error?: string
}

export type TestStatus = 'pending' | 'testing' | 'success' | 'error'

export interface WizardState {
  currentStep: WizardStep
  availableProviders: ProviderInfo[]
  selectedProviders: string[]
  apiKeys: Record<string, ApiKeyEntry>
  baseUrls: Record<string, string>
  availableModels: Record<string, string[]>
  chatConfig: ChatConfig
  cheapConfig: CheapConfig
  embeddingConfig: EmbeddingConfig | null
  imageConfig: ImageConfig | null
  testResults: Record<string, TestStatus>
  saving: boolean
  error: string | null
  /**
   * Settings mode only: the profiles each part was preloaded from, so Save can
   * keep or update them instead of creating duplicates (#268).
   */
  existingProfiles: ExistingProfiles
  /** Settings mode only: names already taken, per profile kind. */
  takenProfileNames: TakenProfileNames
}

// ============================================================================
// Actions
// ============================================================================

export type WizardAction =
  | { type: 'SET_STEP'; step: WizardStep }
  | { type: 'SET_AVAILABLE_PROVIDERS'; providers: ProviderInfo[] }
  | { type: 'TOGGLE_PROVIDER'; providerId: string }
  | { type: 'SET_API_KEY'; providerId: string; entry: ApiKeyEntry }
  /** The key or base URL was edited after validating: it must be validated again (#332). */
  | { type: 'INVALIDATE_API_KEY'; providerId: string }
  | { type: 'SET_BASE_URL'; providerId: string; url: string }
  | { type: 'SET_AVAILABLE_MODELS'; providerId: string; models: string[] }
  | { type: 'SET_CHAT_CONFIG'; config: Partial<ChatConfig> }
  | { type: 'SET_CHEAP_CONFIG'; config: Partial<CheapConfig> }
  | { type: 'SET_EMBEDDING_CONFIG'; config: EmbeddingConfig | null }
  | { type: 'SET_IMAGE_CONFIG'; config: ImageConfig | null }
  | { type: 'SET_TEST_RESULT'; key: string; status: TestStatus }
  | { type: 'SET_SAVING'; saving: boolean }
  | { type: 'SET_ERROR'; error: string | null }
  | { type: 'LOAD_EXISTING_CONFIG'; state: Partial<WizardState> }

// ============================================================================
// Initial State
// ============================================================================

export const INITIAL_WIZARD_STATE: WizardState = {
  currentStep: 'providers',
  availableProviders: [],
  selectedProviders: [],
  apiKeys: {},
  baseUrls: {},
  availableModels: {},
  chatConfig: { provider: '', model: '' },
  cheapConfig: { strategy: 'PROVIDER_CHEAPEST' },
  embeddingConfig: null,
  imageConfig: null,
  testResults: {},
  saving: false,
  error: null,
  existingProfiles: {},
  takenProfileNames: { connection: [], embedding: [], image: [] },
}

// ============================================================================
// Step ordering
// ============================================================================

export const WIZARD_STEPS: WizardStep[] = [
  'providers',
  'api-keys',
  'models',
  'embedding',
  'image',
  'confirm',
]

export const STEP_LABELS: Record<WizardStep, string> = {
  providers: 'Providers',
  'api-keys': 'API Keys',
  models: 'Models',
  embedding: 'Embeddings',
  image: 'Images',
  confirm: 'Confirm',
}

/** Each step's heading and the line under it. */
export const STEP_TITLES: Record<WizardStep, { title: string; subtitle: string }> = {
  providers: {
    title: 'Choose Your Providers',
    subtitle:
      'Select the AI providers you wish to engage. Each brings its own particular talents to the enterprise.',
  },
  'api-keys': {
    title: 'Present Your Credentials',
    subtitle:
      'Every establishment requires proper identification. Enter your API keys and we shall verify them forthwith.',
  },
  models: {
    title: 'Select Your Models',
    subtitle:
      'With credentials in order, choose which models shall serve as your primary conversationalists.',
  },
  embedding: {
    title: 'The Memory Engine',
    subtitle:
      'Embeddings power the Commonplace Book — your characters\u2019 long-term memory. This step is entirely optional.',
  },
  image: {
    title: 'The Lantern',
    subtitle:
      'Image generation brings visual atmosphere to your stories. Also entirely optional, but rather dashing.',
  },
  confirm: {
    title: 'Review & Confirm',
    subtitle:
      'A final inspection before we commit these arrangements to the ledger. Test if you like, then save.',
  },
}

// ============================================================================
// Reducer
// ============================================================================

export function wizardReducer(state: WizardState, action: WizardAction): WizardState {
  switch (action.type) {
    case 'SET_STEP':
      return { ...state, currentStep: action.step, error: null }

    case 'SET_AVAILABLE_PROVIDERS':
      return { ...state, availableProviders: action.providers }

    case 'TOGGLE_PROVIDER': {
      const isSelected = state.selectedProviders.includes(action.providerId)
      const selectedProviders = isSelected
        ? state.selectedProviders.filter((id) => id !== action.providerId)
        : [...state.selectedProviders, action.providerId]
      if (!isSelected) return { ...state, selectedProviders }
      // Deselecting: nothing may still point at the removed provider, or Save
      // would create its profiles anyway (#331).
      const removed = action.providerId
      return {
        ...state,
        selectedProviders,
        chatConfig:
          state.chatConfig.provider === removed ? { provider: '', model: '' } : state.chatConfig,
        cheapConfig:
          state.cheapConfig.provider === removed
            ? { strategy: 'PROVIDER_CHEAPEST' }
            : state.cheapConfig,
        embeddingConfig:
          state.embeddingConfig?.provider === removed ? null : state.embeddingConfig,
        imageConfig: state.imageConfig?.provider === removed ? null : state.imageConfig,
      }
    }

    case 'INVALIDATE_API_KEY': {
      const entry = state.apiKeys[action.providerId]
      if (!entry?.validated) return state
      return {
        ...state,
        apiKeys: { ...state.apiKeys, [action.providerId]: { ...entry, validated: false } },
      }
    }

    case 'SET_API_KEY':
      return {
        ...state,
        apiKeys: { ...state.apiKeys, [action.providerId]: action.entry },
      }

    case 'SET_BASE_URL': {
      // An emptied field means "no URL", not an empty-string URL.
      const { [action.providerId]: _previous, ...rest } = state.baseUrls
      void _previous
      return {
        ...state,
        baseUrls: action.url ? { ...rest, [action.providerId]: action.url } : rest,
      }
    }

    case 'SET_AVAILABLE_MODELS':
      return {
        ...state,
        availableModels: { ...state.availableModels, [action.providerId]: action.models },
      }

    case 'SET_CHAT_CONFIG':
      return { ...state, chatConfig: { ...state.chatConfig, ...action.config } }

    case 'SET_CHEAP_CONFIG':
      return { ...state, cheapConfig: { ...state.cheapConfig, ...action.config } }

    case 'SET_EMBEDDING_CONFIG':
      return { ...state, embeddingConfig: action.config }

    case 'SET_IMAGE_CONFIG':
      return { ...state, imageConfig: action.config }

    case 'SET_TEST_RESULT':
      return {
        ...state,
        testResults: { ...state.testResults, [action.key]: action.status },
      }

    case 'SET_SAVING':
      return { ...state, saving: action.saving }

    case 'SET_ERROR':
      return { ...state, error: action.error }

    case 'LOAD_EXISTING_CONFIG':
      return { ...state, ...action.state }

    default:
      return state
  }
}

// ============================================================================
// Derived state
// ============================================================================

/** The selected providers that have a capability, in selection order. */
export function providersWithCapability(
  state: Pick<WizardState, 'selectedProviders' | 'availableProviders'>,
  capability: 'chat' | 'embeddings' | 'imageGeneration',
): ProviderInfo[] {
  return state.selectedProviders
    .map((id) => state.availableProviders.find((p) => p.id === id))
    .filter((p): p is ProviderInfo => p !== undefined && p.capabilities[capability])
}

/** Whether every selected provider has a validated API key, or needs none. */
export function allKeysValidated(
  state: Pick<WizardState, 'selectedProviders' | 'availableProviders' | 'apiKeys'>,
): boolean {
  return state.selectedProviders.every((id) => {
    const provider = state.availableProviders.find((p) => p.id === id)
    if (!provider?.configRequirements.requiresApiKey) return true
    return state.apiKeys[id]?.validated === true
  })
}

/** Whether the step in progress is complete enough for Next. */
export function canLeaveStep(state: WizardState): boolean {
  switch (state.currentStep) {
    case 'providers':
      return state.selectedProviders.length > 0 && providersWithCapability(state, 'chat').length > 0
    case 'api-keys':
      return allKeysValidated(state)
    case 'models':
      return !!state.chatConfig.provider && !!state.chatConfig.model
    case 'embedding':
      return true // optional step
    case 'image':
      return true // optional step
    case 'confirm':
      return true
    default:
      return false
  }
}

// ============================================================================
// Preloading and saving
// ============================================================================

/** What the wizard starts from in Settings: the setup the instance already has. */
export function preloadedWizardState(config: Awaited<ReturnType<typeof loadExistingConfig>>): Partial<WizardState> {
  // Pre-populate selected providers from existing API keys
  const existingProviders = [
    ...new Set(config.apiKeys.map((k) => k.provider)),
  ]

  // Pre-populate API keys as validated (they exist already)
  const apiKeys: Record<string, { label: string; key: string; validated: boolean; apiKeyId?: string }> = {}
  for (const key of config.apiKeys) {
    if (!apiKeys[key.provider]) {
      apiKeys[key.provider] = {
        label: key.label,
        key: EXISTING_KEY_MASK,
        validated: true,
        apiKeyId: key.id,
      }
    }
  }

  // Pre-populate chat config from default connection profile
  const defaultProfile = pickProfile(config.connectionProfiles, { lastResort: 'none' })
  const chatConfig = defaultProfile
    ? { provider: defaultProfile.provider, model: defaultProfile.modelName }
    : { provider: '', model: '' }

  // Pre-populate cheap config
  const cheapProfile = config.connectionProfiles.find((p) => p.isCheap)
  const cheapConfig = cheapProfile
    ? { strategy: 'USER_DEFINED' as const, provider: cheapProfile.provider, model: cheapProfile.modelName }
    : { strategy: config.chatSettings?.cheapLLMSettings?.strategy as 'PROVIDER_CHEAPEST' || 'PROVIDER_CHEAPEST' as const }

  // Pre-populate embedding config
  const defaultEmb = pickProfile(config.embeddingProfiles, { lastResort: 'first' })
  const embeddingConfig = defaultEmb
    ? { provider: defaultEmb.provider, model: defaultEmb.modelName, dimensions: defaultEmb.dimensions || undefined }
    : null

  // Pre-populate image config
  const defaultImg = pickProfile(config.imageProfiles, { lastResort: 'first' })
  const imageConfig = defaultImg
    ? { provider: defaultImg.provider, model: defaultImg.modelName }
    : null

  return {
    selectedProviders: existingProviders,
    apiKeys,
    chatConfig,
    cheapConfig,
    embeddingConfig,
    imageConfig,
    // Which row each part came from, so Save keeps or updates it rather
    // than creating a second profile under a taken name (#268)
    ...existingProfilesFrom(config),
  }
}

/** What Save & Complete writes, from the wizard's state. */
export function stackSaveInput(state: WizardState): StackSaveInput {
  return {
    providerDisplayName: (provider) =>
      state.availableProviders.find((p) => p.id === provider)?.displayName || provider,
    apiKeyIds: Object.fromEntries(
      Object.entries(state.apiKeys).map(([provider, entry]) => [provider, entry.apiKeyId])
    ),
    baseUrls: state.baseUrls,
    chatConfig: state.chatConfig,
    cheapConfig: state.cheapConfig,
    embeddingConfig: state.embeddingConfig,
    imageConfig: state.imageConfig,
    existingProfiles: state.existingProfiles,
    takenProfileNames: state.takenProfileNames,
  }
}

/** The note beside Test All, naming exactly what was tested. */
export function testedSummary(cheapTested: boolean, embeddingsTested: boolean): string {
  const parts = ['Chat', ...(cheapTested ? ['the background model'] : []), ...(embeddingsTested ? ['embeddings'] : [])]
  if (parts.length === 1) return 'Chat works'
  const last = parts.pop()
  return `${parts.join(', ')} and ${last} work`
}
