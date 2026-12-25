/**
 * Cheap LLM Provider Selection
 * Sprint 2: Memory System - Cheap LLM Support
 *
 * This module provides intelligent selection of cost-effective LLM providers
 * for background tasks like memory extraction, summarization, and chat titling.
 * These tasks don't require the full power of expensive models.
 *
 * Now enhanced with real pricing data from provider APIs (Sprint 2.1).
 *
 * NOTE: Registered plugins provide cheapModels configuration via the provider
 * registry. The legacy fallback constants are imported from fallback-data.ts
 * and used only when no plugin is registered for a provider.
 *
 * @see lib/llm/fallback-data.ts for legacy fallback constants
 */

import { ConnectionProfile, Provider } from '@/lib/schemas/types'
import type { CheapLLMSettings } from '@/lib/schemas/settings.types'
import type { ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import { logger } from '@/lib/logger'
import {
  getAverageCostPer1M,
} from './pricing'
import { getCheapModelConfig } from '@/lib/plugins/provider-registry'
import { getResolvedCheapModel } from './cheap-model-resolver'
import { LEGACY_CHEAPEST_MODEL_MAP } from './fallback-data'
import { isLocalProvider } from './local-providers'
import { isLocalProfileReachable } from './local-reachability'
import { getDefaultBaseUrl } from '@/lib/plugins/provider-validation'
import { providerServes } from '@/lib/plugins/provider-catalogue'
import { isContextWindowKnown, resolveContextWindow, resolveMaxTokens } from './model-context-data'

/**
 * The profiles with every local one whose provider no loaded plugin serves
 * left out. Only local profiles are dropped: they are the ones the ladder
 * prefers by locality alone, and a dropped one must leave the pick exactly as
 * it would be had the profile never been stored.
 */
function withoutUnrunnableLocalProfiles(profiles: ConnectionProfile[]): ConnectionProfile[] {
  return profiles.filter(profile => {
    if (!isLocalProvider(profile.provider)) return true
    if (providerServes(profile.provider, 'chat')) return true
    logger.debug('[CheapLLM] Skipping a local profile whose provider plugin is not loaded', {
      context: 'getCheapLLMProvider',
      provider: profile.provider,
      connectionProfileId: profile.id,
    })
    return false
  })
}

/**
 * Strategy for selecting the cheap LLM provider
 */
export type CheapLLMStrategy = 'USER_DEFINED' | 'PROVIDER_CHEAPEST' | 'LOCAL_FIRST'

/**
 * Configuration for cheap LLM provider selection
 */
export interface CheapLLMConfig {
  /** Strategy for selecting the cheap LLM */
  strategy: CheapLLMStrategy
  /** If USER_DEFINED, the connection profile ID to use */
  userDefinedProfileId?: string
  /** Global default cheap profile ID - takes priority over strategy */
  defaultCheapProfileId?: string
  /** Whether to fall back to local models (Ollama) if available */
  fallbackToLocal: boolean
  /**
   * The Green Room's own profile for choosing opening outfits (`llm_choose`).
   * Unset = the cheap LLM. Read only by `selectGreenRoomLLM`
   * (`lib/chat/opening/green-room/model.ts`); the ladder ignores it.
   */
  outfitSelectionProfileId?: string
}

/**
 * Result of cheap LLM provider selection
 */
export interface CheapLLMSelection {
  /** The provider to use */
  provider: Provider
  /** The model name to use */
  modelName: string
  /** Base URL if required (e.g., for Ollama) */
  baseUrl?: string
  /** The connection profile ID to use for API key retrieval */
  connectionProfileId?: string
  /** Whether this is a local model (no API costs) */
  isLocal: boolean
  /**
   * The chosen profile's provider parameters (e.g. DeepSeek `thinking` /
   * `reasoning_effort`). Forwarded to the provider so per-model settings like
   * "reasoning off" actually take effect for cheap-LLM tasks. The task pipeline
   * still controls temperature / max-tokens at the top level; providers only
   * apply the allowlisted extras from this object.
   */
  profileParameters?: Record<string, unknown>
  /**
   * The profile's output ceiling (`resolveMaxTokens`: explicit `maxTokens`,
   * else its model class's `maxOutput`, else the default). Senders cap their
   * reasoning headroom at it so a full-budget request never overshoots what
   * the model accepts. Absent when the selection runs a model other than the
   * profile's own, whose ceiling the profile does not describe.
   */
  maxOutputTokens?: number
  /**
   * The window the model is known to have: the profile's stated Max Context,
   * or for Ollama the window every request asks the server to load. A task
   * whose prompt will not fit it is not sent (`sendToProvider`). Absent when
   * neither holds (a table's guess is not grounds to refuse background work)
   * or when the selection runs a model other than the profile's own.
   */
  contextWindow?: number
}

/**
 * Extract a connection profile's provider parameters (e.g. DeepSeek `thinking`
 * / `reasoning_effort`) as a plain record for forwarding as
 * `LLMParams.profileParameters`. Shared by every path that builds a provider
 * call from a profile — the cheap-LLM selection sites here and the direct
 * utility calls (auto-configure, wizards, optimizer, greeting, …) — so a
 * profile's "reasoning off" setting takes effect uniformly.
 *
 * For an Ollama profile that states a window this also sets `num_ctx`. Ollama
 * loads a model with the window the request names, and with its own default
 * when it names none, so without it the budgeter sizes prompts against one
 * window while the server truncates at another. An explicit `num_ctx` already
 * in the parameters blob stands; else the profile's Max Context is sent. A
 * profile that states neither sends none from here: the provider door
 * (`fillOllamaNumCtx`, `lib/llm/ollama-window.ts`) asks the server what it
 * would load and puts that on the request, and `resolveContextWindow` budgets
 * with the same figure (#778).
 */
export function profileParams(
  profile: Pick<ConnectionProfile, 'provider' | 'parameters'> & { maxContext?: number | null; modelName?: string }
): Record<string, unknown> | undefined {
  const params = profile.parameters
  const base = params && typeof params === 'object' ? (params as Record<string, unknown>) : undefined
  if (profile.provider === 'OLLAMA' && base?.num_ctx == null && profile.maxContext != null && profile.maxContext > 0) {
    return { ...(base ?? {}), num_ctx: profile.maxContext }
  }
  return base
}

/**
 * Build a {@link CheapLLMSelection} straight from a connection profile,
 * deriving `isLocal` from the provider and forwarding the profile's provider
 * parameters. This is the one place the selection shape is assembled — every
 * selection path (the ladder in {@link getCheapLLMProvider}, the uncensored
 * reroute, and the direct utility calls that pick a profile as-is) goes
 * through here.
 *
 * `localBaseUrlFallback` substitutes the provider's default address (its
 * plugin manifest's `baseUrlDefault`, via `getDefaultBaseUrl`) when a local
 * profile (see `lib/llm/local-providers.ts`) has no base URL of its own;
 * non-local profiles always keep their own base URL (or none).
 */
export function selectionFromProfile(
  profile: ConnectionProfile,
  options: { localBaseUrlFallback?: boolean } = {},
): CheapLLMSelection {
  const isLocal = isLocalProvider(profile.provider)
  const defaultBaseUrl = !profile.baseUrl && options.localBaseUrlFallback && isLocal
    ? getDefaultBaseUrl(profile.provider)
    : undefined
  const baseUrl = profile.baseUrl || defaultBaseUrl
  if (defaultBaseUrl) {
    logger.debug('[CheapLLM] Local profile has no base URL; using the plugin default', {
      profileId: profile.id,
      provider: profile.provider,
      baseUrl: defaultBaseUrl,
    })
  }
  return {
    provider: profile.provider,
    modelName: profile.modelName,
    baseUrl,
    connectionProfileId: profile.id,
    isLocal,
    profileParameters: profileParams(profile),
    maxOutputTokens: resolveMaxTokens(profile),
    // Ollama is loaded with the window the request names, so it is known once
    // the profile states one or its server has been asked. Until then it is
    // left out, and the task asks before it is sent (`sendToProvider`).
    contextWindow: profile.provider === 'OLLAMA' && isContextWindowKnown(profile.provider, profile.modelName, profile)
      ? resolveContextWindow(profile.provider, profile.modelName, profile)
      : typeof profile.maxContext === 'number' && profile.maxContext > 0 ? profile.maxContext : undefined,
  }
}

/**
 * Build a {@link CheapLLMConfig} from a chatSettings row (or fall back to the
 * defaults when the row or its `cheapLLMSettings` is absent). Shared so callers
 * don't repeat the same merge.
 */
export function buildCheapLLMConfig(
  chatSettings: { cheapLLMSettings?: CheapLLMSettings | null } | null | undefined,
): CheapLLMConfig {
  const settings = chatSettings?.cheapLLMSettings
  if (!settings) return DEFAULT_CHEAP_LLM_CONFIG
  return {
    ...DEFAULT_CHEAP_LLM_CONFIG,
    strategy: settings.strategy,
    fallbackToLocal: settings.fallbackToLocal,
    userDefinedProfileId: settings.userDefinedProfileId ?? undefined,
    defaultCheapProfileId: settings.defaultCheapProfileId ?? undefined,
    outfitSelectionProfileId: settings.outfitSelectionProfileId ?? undefined,
  }
}

/**
 * Default cheap LLM configuration
 */
export const DEFAULT_CHEAP_LLM_CONFIG: CheapLLMConfig = {
  strategy: 'PROVIDER_CHEAPEST',
  fallbackToLocal: true,
}

/**
 * Gets the cheapest model for a given provider.
 *
 * Order: the model the provider named at run time (`resolveDefaultModel`,
 * cached by `cheap-model-resolver`, needs the profile for its key), then the
 * plugin's static `defaultModel`, then the legacy map. Null when none of them
 * knows one — a provider that resolves at run time and has not answered yet.
 */
export function getCheapestModel(
  provider: Provider,
  profile?: Pick<ConnectionProfile, 'provider' | 'apiKeyId' | 'baseUrl'>,
): string | null {
  if (profile) {
    const resolved = getResolvedCheapModel(profile)
    if (resolved) return resolved
  }

  const registryConfig = getCheapModelConfig(provider)
  if (registryConfig?.defaultModel) {
    return registryConfig.defaultModel
  }

  return LEGACY_CHEAPEST_MODEL_MAP[provider] ?? null
}

/**
 * Selects the appropriate cheap LLM provider based on configuration
 *
 * Selection priority:
 * 1. Global defaultCheapProfileId if set
 * 2. USER_DEFINED strategy with userDefinedProfileId
 * 3. USER_DEFINED with no usable profile chosen: any profile flagged isCheap
 * 4. LOCAL_FIRST: the first local profile. Otherwise, with fallbackToLocal:
 *    the first local profile whose server is answering
 *    (`isLocalProfileReachable`, a cached check refreshed in the background)
 * 5. Fall back to current profile's cheapest model variant
 *
 * The strategy the operator picked is honoured: a profile flagged isCheap is
 * a User Defined candidate, never an override of Provider Cheapest or Local
 * First (which it used to be, silently, whatever the settings card said).
 *
 * @param currentProfile - The current connection profile being used for chat
 * @param config - Cheap LLM configuration
 * @param allProfiles - All available connection profiles (for USER_DEFINED strategy)
 * @returns The selected cheap LLM configuration
 */
export function getCheapLLMProvider(
  currentProfile: ConnectionProfile,
  config: CheapLLMConfig = DEFAULT_CHEAP_LLM_CONFIG,
  allProfiles: ConnectionProfile[] = []
): CheapLLMSelection {
  // A local profile whose provider plugin is switched off (or failed to load)
  // cannot run: it is treated as if it did not exist, so the pick goes the
  // way it goes for someone with no local model (#628).
  const availableProfiles = withoutUnrunnableLocalProfiles(allProfiles)

  // Priority 1: Global default cheap profile (always takes precedence if set)
  if (config.defaultCheapProfileId) {
    const defaultCheapProfile = availableProfiles.find(p => p.id === config.defaultCheapProfileId)
    if (defaultCheapProfile) {
      return selectionFromProfile(defaultCheapProfile)
    }
    // Global default not found, fall through to other strategies
  }

  // Priority 2: User-defined connection profile (USER_DEFINED strategy)
  if (config.strategy === 'USER_DEFINED' && config.userDefinedProfileId) {
    const userProfile = availableProfiles.find(p => p.id === config.userDefinedProfileId)
    if (userProfile) {
      return selectionFromProfile(userProfile)
    }
    // Fall through to next strategy if profile not found
    logger.warn('[CheapLLM] USER_DEFINED profile not found, falling through', {
      context: 'getCheapLLMProvider',
      userDefinedProfileId: config.userDefinedProfileId,
    })
  }

  // Priority 3: User Defined without a usable chosen profile — any profile
  // marked "cheap" (isCheap flag) stands in. Only for USER_DEFINED: the other
  // strategies say what they want, and the flag must not overrule them.
  const cheapProfiles = config.strategy === 'USER_DEFINED'
    ? availableProfiles.filter(p => p.isCheap === true)
    : []
  if (cheapProfiles.length > 0) {
    // Prefer local (Ollama, llama.cpp) cheap profiles for zero cost
    const localCheapProfile = cheapProfiles.find(p => isLocalProvider(p.provider))
    if (localCheapProfile) {
      return selectionFromProfile(localCheapProfile, { localBaseUrlFallback: true })
    }
    // Use the first available cheap profile
    return selectionFromProfile(cheapProfiles[0])
  }

  // Priority 4: a local profile (Ollama, llama.cpp).
  // LOCAL_FIRST asked for one outright, so the first local profile is taken
  // as it stands. "Fallback to Local" is a preference, not a demand: it takes
  // a local profile only while that profile's server is answering, so a
  // server that is switched off costs nothing but the provider's cheapest
  // model (#421).
  if (config.strategy === 'LOCAL_FIRST') {
    const localProfile = availableProfiles.find(p => isLocalProvider(p.provider))
    if (localProfile) {
      return selectionFromProfile(localProfile, { localBaseUrlFallback: true })
    }
    // No local profile exists: fall through to the cheapest provider.
  } else if (config.fallbackToLocal) {
    const reachableLocal = availableProfiles.find(
      p => isLocalProvider(p.provider) && isLocalProfileReachable(p)
    )
    if (reachableLocal) {
      logger.debug('[CheapLLM] Fallback to Local: using a local profile whose server is answering', {
        context: 'getCheapLLMProvider',
        strategy: config.strategy,
        provider: reachableLocal.provider,
        connectionProfileId: reachableLocal.id,
      })
      return selectionFromProfile(reachableLocal, { localBaseUrlFallback: true })
    }
  }

  // Priority 5: the provider's cheapest model, on the current profile.
  // Under PROVIDER_CHEAPEST (the default, and the setup wizard's "Auto") this
  // is the chosen path, not a fallback: a debug line rather than a warning on
  // every background call. Any other strategy that reaches here fell through,
  // which is worth the warning.
  const chosenPath = config.strategy === 'PROVIDER_CHEAPEST'

  // For a local provider, always use the current profile's model - all local
  // models are "free" and we can't assume what models the user has installed
  if (isLocalProvider(currentProfile.provider)) {
    return selectionFromProfile(currentProfile)
  }

  // Map current provider to its cheapest variant (fallback)
  const cheapModel = getCheapestModel(currentProfile.provider, currentProfile)

  // A provider that names its cheap model at run time may not have answered
  // yet (first background call of the process). The profile's own model is
  // certainly available, so use it this once; the lookup is under way.
  if (!cheapModel) {
    logger.debug('[CheapLLM] Cheap model not known yet; using the profile\'s own model', {
      context: 'getCheapLLMProvider',
      provider: currentProfile.provider,
      currentProfileModel: currentProfile.modelName,
    })
    return selectionFromProfile(currentProfile)
  }

  const logContext = {
    context: 'getCheapLLMProvider',
    strategy: config.strategy,
    provider: currentProfile.provider,
    cheapModel,
    currentProfileModel: currentProfile.modelName,
  }
  if (chosenPath) {
    logger.debug('[CheapLLM] Using the provider\'s cheapest model', logContext)
  } else {
    logger.warn('[CheapLLM] Using FALLBACK to cheapest model for current provider', logContext)
  }

  // The current profile, but on its provider's cheapest model. The profile's
  // output ceiling describes its own model, not this one, so it is dropped.
  return { ...selectionFromProfile(currentProfile), modelName: cheapModel, maxOutputTokens: undefined, contextWindow: undefined }
}

/**
 * Resolves an uncensored-compatible cheap LLM selection for Unmoderated chats.
 * When the Concierge policy routes a chat direct to the uncensored desk,
 * background tasks (memory extraction, title generation, context summaries,
 * etc.) should use an uncensored provider to avoid content refusals.
 *
 * @param standardSelection - The standard cheap LLM selection
 * @param isDangerousChat - Whether the chat is flagged as dangerous
 * @param conciergePolicy - The chat's resolved Concierge policy
 * @param availableProfiles - All available connection profiles for the user
 * @returns An uncensored CheapLLMSelection if applicable, otherwise the standard selection
 */
export function resolveUncensoredCheapLLMSelection(
  standardSelection: CheapLLMSelection,
  isDangerousChat: boolean,
  conciergePolicy: ResolvedConciergePolicy | undefined,
  availableProfiles: ConnectionProfile[]
): CheapLLMSelection {
  // Not a dangerous chat, or the policy does not route direct — use standard selection
  if (!isDangerousChat || !conciergePolicy || !conciergePolicy.routeDirect) {
    logger.debug('[CheapLLM] Uncensored cheap LLM selection not applicable; using standard selection', {
      isDangerousChat,
      conciergeSource: conciergePolicy?.source,
      routeDirect: conciergePolicy?.routeDirect ?? false,
    })
    return standardSelection
  }

  // Try the configured uncensored text profile first
  if (conciergePolicy.desk.textProfileId) {
    const uncensoredProfile = availableProfiles.find(p => p.id === conciergePolicy.desk.textProfileId)
    if (uncensoredProfile) {
      logger.debug('[CheapLLM] Using configured uncensored text profile for cheap LLM', { profileId: uncensoredProfile.id })
      return selectionFromProfile(uncensoredProfile, { localBaseUrlFallback: true })
    }
  }

  // Scan for any isDangerousCompatible profile
  const anyUncensored = availableProfiles.find(p => p.isDangerousCompatible === true)
  if (anyUncensored) {
    return selectionFromProfile(anyUncensored, { localBaseUrlFallback: true })
  }

  // Nothing found — fail open with standard selection
  return standardSelection
}

// ============================================================================
// PRICING-AWARE SELECTION (Sprint 2.1)
// ============================================================================

