/**
 * The provider setup wizard's state: its steps and their words, the reducer
 * every edit goes through, what an existing setup preloads, when a step may be
 * left, and what Save writes.
 *
 * @module lib/ui/first-run/wizard-state
 */

import { pickProfile } from '@/lib/profiles/pick'
import { BUILTIN_PROVIDER } from '@/lib/ui/profiles/embedding-form'
import { backgroundProfileOf, existingProfilesFrom, profileAddressesFrom, type StackSaveInput } from './save-configuration'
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
  /**
   * Settings mode only: the key and address each provider was found with, so
   * Save can tell one chosen in this run from one that was there (#809).
   */
  foundConnections: { apiKeyIds: Record<string, string>; baseUrls: Record<string, string> }
  /** Settings mode only: the background choice as it was found, so Save can leave it alone. */
  foundCheapConfig: CheapConfig | null
  /**
   * The providers known to have a connection profile, chosen in this run or not:
   * those found in Settings mode, and those found or written by a save.
   */
  connectionProfileProviders: string[]
  /**
   * The addresses each provider's saved embedding and image profiles hold:
   * those found in Settings mode, and those found or written by a save (#1085).
   */
  profileAddresses: Record<string, string[]>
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
  foundConnections: { apiKeyIds: {}, baseUrls: {} },
  foundCheapConfig: null,
  connectionProfileProviders: [],
  profileAddresses: {},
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

/** The state with some parts' test results forgotten: what they tested has changed. */
function withoutTests(state: WizardState, ...parts: string[]): WizardState {
  if (!parts.some((part) => part in state.testResults)) return state
  const testResults = Object.fromEntries(Object.entries(state.testResults).filter(([part]) => !parts.includes(part)))
  return { ...state, testResults }
}

/** The state with all that was learned over a provider's earlier key or address forgotten. */
function withoutFindingsOf(state: WizardState, providerId: string): WizardState {
  const { [providerId]: _models, ...availableModels } = state.availableModels
  void _models
  const parts = [
    ...(state.chatConfig.provider === providerId ? ['chat'] : []),
    ...(state.cheapConfig.provider === providerId ? ['cheap'] : []),
    ...(state.embeddingConfig?.provider === providerId ? ['embedding'] : []),
  ]
  return withoutTests({ ...state, availableModels }, ...parts)
}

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
        ...withoutFindingsOf(state, removed),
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
        ...withoutFindingsOf(state, action.providerId),
        apiKeys: { ...state.apiKeys, [action.providerId]: action.entry },
      }

    case 'SET_BASE_URL': {
      if (action.url === (state.baseUrls[action.providerId] ?? '')) return state
      // An emptied field means "no URL", not an empty-string URL.
      const { [action.providerId]: _previous, ...rest } = state.baseUrls
      void _previous
      return {
        ...withoutFindingsOf(state, action.providerId),
        baseUrls: action.url ? { ...rest, [action.providerId]: action.url } : rest,
      }
    }

    case 'SET_AVAILABLE_MODELS':
      return {
        ...state,
        availableModels: { ...state.availableModels, [action.providerId]: action.models },
      }

    case 'SET_CHAT_CONFIG':
      return { ...withoutTests(state, 'chat'), chatConfig: { ...state.chatConfig, ...action.config } }

    case 'SET_CHEAP_CONFIG':
      return { ...withoutTests(state, 'cheap'), cheapConfig: { ...state.cheapConfig, ...action.config } }

    case 'SET_EMBEDDING_CONFIG':
      return { ...withoutTests(state, 'embedding'), embeddingConfig: action.config }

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

/** The address a provider is reached at; none for a provider that takes no address. */
export function addressOf(
  state: Pick<WizardState, 'availableProviders' | 'baseUrls'>,
  providerId: string,
): string | undefined {
  const provider = state.availableProviders.find((p) => p.id === providerId)
  if (provider && !provider.configRequirements.requiresBaseUrl) return undefined
  return state.baseUrls[providerId] || undefined
}

/**
 * Whether a provider's key and address stand validated. A provider that takes
 * an address has none proved until one is on record, whatever its key (#809).
 */
export function isProviderValidated(
  state: Pick<WizardState, 'apiKeys' | 'baseUrls'>,
  provider: ProviderInfo,
): boolean {
  if (provider.configRequirements.requiresBaseUrl && !state.baseUrls[provider.id]) return false
  const entry = state.apiKeys[provider.id]
  if (provider.configRequirements.requiresApiKey && !entry?.apiKeyId) return false
  return entry?.validated === true
}

/** Whether a provider can be used as it stands: validated, or in need of neither a key nor an address. */
function isProviderReady(state: Pick<WizardState, 'apiKeys' | 'baseUrls'>, provider: ProviderInfo): boolean {
  const { requiresApiKey, requiresBaseUrl } = provider.configRequirements
  return (!requiresApiKey && !requiresBaseUrl) || isProviderValidated(state, provider)
}

/** Whether every selected provider that takes a key or an address has had it validated. */
export function allKeysValidated(
  state: Pick<WizardState, 'selectedProviders' | 'availableProviders' | 'apiKeys' | 'baseUrls'>,
): boolean {
  return state.selectedProviders.every((id) => {
    const provider = state.availableProviders.find((p) => p.id === id)
    return !provider || isProviderReady(state, provider)
  })
}

/**
 * The chat providers that were set up and that Save makes nothing for: chosen
 * for no part, and without a connection profile already. One chat model is
 * chosen, so a second chat provider ends here unless another part uses it
 * (#991). A profile found on a provider stays there whatever is chosen now:
 * `planProfileWrite` never moves a row to another provider.
 */
export function providersWithoutProfile(state: WizardState): ProviderInfo[] {
  const hasOne = new Set([
    ...state.connectionProfileProviders,
    ...connectionProfileProvidersAfterSave(state, []),
    state.embeddingConfig?.provider,
    state.imageConfig?.provider,
  ])
  return providersWithCapability(state, 'chat').filter((p) => !hasOne.has(p.id) && isProviderReady(state, p))
}

/**
 * Whether the address now shown for a provider without a connection profile is
 * lost when the wizard closes. It is not when a saved embedding or image
 * profile holds it, for clearing that choice leaves the profile alone (#1085).
 */
export function losesAddress(
  state: Pick<WizardState, 'availableProviders' | 'baseUrls' | 'profileAddresses'>,
  providerId: string,
): boolean {
  const address = addressOf(state, providerId)
  return !!address && !state.profileAddresses[providerId]?.includes(address)
}

/** The providers with a connection profile once Save has run over the profiles it found. */
export function connectionProfileProvidersAfterSave(
  { chatConfig, cheapConfig }: Pick<WizardState, 'chatConfig' | 'cheapConfig'>,
  found: ReadonlyArray<{ provider: string }>,
): string[] {
  const written = [chatConfig.provider, ...(cheapConfig.strategy === 'USER_DEFINED' && cheapConfig.model ? [cheapConfig.provider] : [])]
  return [...new Set([...found.map((p) => p.provider), ...written])].filter((id): id is string => !!id)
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
  // Pre-populate chat config from default connection profile
  const defaultProfile = pickProfile(config.connectionProfiles, { lastResort: 'none' })
  const chatConfig = defaultProfile
    ? { provider: defaultProfile.provider, model: defaultProfile.modelName }
    : { provider: '', model: '' }

  // Pre-populate cheap config
  const cheapProfile = backgroundProfileOf(config)
  const strategy = config.chatSettings?.cheapLLMSettings?.strategy ?? 'PROVIDER_CHEAPEST'
  const cheapConfig: CheapConfig =
    strategy === 'USER_DEFINED' && cheapProfile
      ? { strategy, provider: cheapProfile.provider, model: cheapProfile.modelName }
      : { strategy }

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

  // The profiles the wizard's parts came from. One on a provider without a
  // stored key (Ollama, a server of one's own) is in use all the same.
  const inUse = [defaultProfile, cheapProfile, defaultEmb, defaultImg].filter(
    (p): p is NonNullable<typeof p> => !!p && p.provider !== BUILTIN_PROVIDER,
  )
  const selectedProviders = [...new Set([...config.apiKeys, ...inUse].map((row) => row.provider))]

  // Existing keys and addresses stand as validated. The key and address shown
  // are the ones in use, where a profile has one.
  const apiKeys: Record<string, ApiKeyEntry> = {}
  const foundConnections: WizardState['foundConnections'] = { apiKeyIds: {}, baseUrls: {} }
  for (const provider of selectedProviders) {
    const keys = config.apiKeys.filter((k) => k.provider === provider)
    const usedKeyIds = inUse.filter((p) => p.provider === provider).map((p) => p.apiKeyId)
    const key = keys.find((k) => usedKeyIds.includes(k.id)) ?? keys.find((k) => k.isActive) ?? keys[0]
    const baseUrl = inUse.find((p) => p.provider === provider && p.baseUrl)?.baseUrl
    if (key) {
      apiKeys[provider] = { label: key.label, key: EXISTING_KEY_MASK, validated: true, apiKeyId: key.id }
      foundConnections.apiKeyIds[provider] = key.id
    } else if (baseUrl) {
      apiKeys[provider] = { label: '', key: '', validated: true }
    }
    if (baseUrl) foundConnections.baseUrls[provider] = baseUrl
  }

  const found = existingProfilesFrom(config)
  return {
    selectedProviders,
    apiKeys,
    baseUrls: { ...foundConnections.baseUrls },
    foundConnections,
    chatConfig,
    cheapConfig,
    foundCheapConfig: cheapConfig,
    embeddingConfig,
    imageConfig,
    // Which row each part came from, so Save keeps or updates it rather
    // than creating a second profile under a taken name (#268)
    existingProfiles: found.existingProfiles,
    takenProfileNames: found.takenProfileNames,
    connectionProfileProviders: [...new Set(config.connectionProfiles.map((p) => p.provider))],
    profileAddresses: profileAddressesFrom(config),
  }
}

/** What Save & Complete writes, from the wizard's state. */
export function stackSaveInput(state: WizardState): StackSaveInput {
  const { cheapConfig, foundCheapConfig } = state
  const { apiKeyIds: foundKeys, baseUrls: foundAddresses } = state.foundConnections
  const baseUrls = Object.fromEntries(
    Object.keys(state.baseUrls).flatMap((provider) => {
      const address = addressOf(state, provider)
      return address ? [[provider, address]] : []
    }),
  )
  return {
    providerDisplayName: (provider) =>
      state.availableProviders.find((p) => p.id === provider)?.displayName || provider,
    apiKeyIds: Object.fromEntries(
      Object.entries(state.apiKeys).map(([provider, entry]) => [provider, entry.apiKeyId])
    ),
    baseUrls,
    unchangedKeys: new Set(Object.keys(foundKeys).filter((p) => state.apiKeys[p]?.apiKeyId === foundKeys[p])),
    unchangedAddresses: new Set(Object.keys(foundAddresses).filter((p) => baseUrls[p] === foundAddresses[p])),
    requiresApiKey: (provider) =>
      state.availableProviders.find((p) => p.id === provider)?.configRequirements.requiresApiKey ?? true,
    chatConfig: state.chatConfig,
    cheapConfig,
    backgroundUnchanged:
      foundCheapConfig !== null &&
      cheapConfig.strategy === foundCheapConfig.strategy &&
      cheapConfig.provider === foundCheapConfig.provider &&
      cheapConfig.model === foundCheapConfig.model,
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
