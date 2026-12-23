/**
 * The connection profile's form: the rows it reads, its draft, how a stored
 * profile becomes a draft and how a draft becomes the body of a save. Pure;
 * shared by the React editor (`components/profiles/`, `components/settings/
 * connection-profiles/`) and the Angular one (5.0 port).
 *
 * @module lib/ui/profiles/connection-form
 */

import { DEFAULT_MULTI_CHARACTER_PREFILL } from '@/lib/llm/multi-character-prefill'
import { providerAcceptsApiKey, providerRequiresApiKey } from '@/lib/llm/api-key-support'
import { attachmentMimeTypes } from '@/lib/llm/attachment-support'
import {
  parseMaxImagesPerRequest,
  parseToolResultVerbatimTurns,
  resolveMaxImagesPerRequest,
  resolveToolResultVerbatimTurns,
} from '@/lib/llm/profile-limits'
import type { AutoConfigureResult } from '@/lib/services/auto-configure.types'
import { COURIER_PROVIDER_GROUP } from '@/lib/settings/provider-groups'
import {
  outboundApiKeyId,
  outboundBaseUrl,
  providerRow,
  withProviderChosen,
} from '@/lib/ui/profiles/provider-facts'
import type { AttachmentSupport, ProviderOptionsSchema, ThinkingTurnRule } from '@quilltap/plugin-sdk'
import { DEFAULT_MAX_IMAGES_PER_REQUEST, DEFAULT_TOOL_RESULT_VERBATIM_TURNS } from '@/lib/schemas/profile.types'
import type { ModelCapability } from '@/lib/schemas/profile.types'
import type { ProfileUsageCounters } from '@/lib/llm/profile-usage'
import type { ApiKeyRow } from '@/lib/query/entity-lists'

export type { ProviderOptionsSchema, ThinkingTurnRule }

/** An API key row, as every settings list reads it. */
export type ApiKey = ApiKeyRow

export interface Tag {
  id: string
  name: string
  createdAt?: string
}

/**
 * A tag as the connection-profiles **collection** endpoint sends it:
 * `enrichWithTags`'s `{ tagId, tag }` envelope, not a flat `Tag`.
 *
 * Declared rather than assumed because this field was typed `Tag[]` while the
 * wire carried envelopes, and `fetchJson<any>` meant nothing checked — so
 * `ProfileCard` read `tag.name` off the envelope and rendered every tag as an
 * empty pill (Bug 74, third layer). The item route's `?action=get-tags` answers
 * flat `Tag`s; these two shapes are not interchangeable.
 */
export interface EnrichedTag {
  tagId: string
  tag: Tag
}

export interface ProviderConfig {
  name: string
  displayName: string
  configRequirements: {
    requiresApiKey: boolean
    /**
     * Whether a key *may* be attached, as against `requiresApiKey`'s "must it
     * be?". Absent means the same answer as `requiresApiKey`; read it through
     * `providerAcceptsApiKey` rather than by hand (Bug 81).
     */
    acceptsApiKey?: boolean
    requiresBaseUrl: boolean
    baseUrlLabel?: string
    baseUrlDefault?: string
  }
  capabilities: {
    chat: boolean
    imageGeneration: boolean
    embeddings: boolean
    webSearch: boolean
    toolUse?: boolean
    /** Whether the provider accepts temperature / top_p (omitted means true) */
    samplingParameters?: boolean
  }
  /**
   * Provider-specific connection-profile options schema emitted by the
   * plugin's `getProviderOptionsSchema()` hook. `null` (or missing) means
   * the plugin declares no extra fields and the host should render no
   * provider-options panel.
   */
  optionsSchema?: ProviderOptionsSchema | null
  /**
   * The provider plugin's `thinkingTurnRule`: which `parameters` key switches
   * reasoning on or off, and which values mean which. Feeds
   * `evaluateThinkingTurn` so the editor can seed the multi-character prefill
   * box the way the server would (bug 85). Null when the plugin declares none.
   */
  thinkingTurnRule?: ThinkingTurnRule | null
  /**
   * Whether the provider's own server can be asked to download, load, unload
   * and delete models (llama.cpp in router mode). Shows the profile editor's
   * Manage Models button.
   */
  managesModels?: boolean
  /**
   * What attachments the provider's plugin can send with a chat request (the
   * provider catalogue's fact); null for a provider with no text part. Read it
   * through `attachmentMimeTypes` (`lib/llm/attachment-support.ts`).
   */
  attachmentSupport?: AttachmentSupport | null
}

export interface ConnectionProfile extends ProfileUsageCounters {
  id: string
  name: string
  /** Transport — 'api' (default) or 'courier' for manual / clipboard. */
  transport?: 'api' | 'courier'
  /** The Courier — delta-mode flag (default true). */
  courierDeltaMode?: boolean
  provider: string
  apiKeyId?: string
  baseUrl?: string
  modelName: string
  parameters: Record<string, any>
  isDefault: boolean
  isCheap?: boolean
  isDangerousCompatible?: boolean
  allowWebSearch?: boolean
  useNativeWebSearch?: boolean
  allowToolUse?: boolean
  /** Tool-call framing: native, simple-json, text-block, or auto. */
  pseudoToolMode?: 'auto' | 'native' | 'simple-json' | 'text-block'
  /**
   * Multi-character turn anchor: true prefills an assistant `[Name]` message,
   * false appends a prose instruction instead. Null/absent means never chosen
   * — resolve through `profileUsesNamePrefill` (off by default).
   */
  multiCharacterPrefill?: boolean | null
  supportsImageUpload?: boolean
  /** The most images sent in one request; resolve through `resolveMaxImagesPerRequest`. */
  maxImagesPerRequest?: number | null
  /** Turns a tool result stays in full (0 = never elided); resolve through `resolveToolResultVerbatimTurns`. */
  toolResultVerbatimTurns?: number | null
  modelClass?: string | null
  /** Where the class came from: derived from the limits, or chosen by hand. Null is unknown. */
  modelClassSource?: 'derived' | 'chosen' | null
  /** How capable the model is; null is not stated. */
  capability?: ModelCapability | null
  /** The understudy: another profile to try when this one's provider fails. */
  fallbackProfileId?: string | null
  /** Whether a stand-in at least as capable may be drafted automatically. */
  allowTierFallback?: boolean
  maxContext?: number | null
  sortIndex?: number
  apiKey?: ApiKey | null
  tags?: EnrichedTag[]
}

export interface ProfileFormData {
  name: string
  /**
   * Transport. 'api' = standard plugin-dispatched API call. 'courier' = manual
   * clipboard transport: the assembled request is rendered as Markdown for the
   * user to carry by hand to an external LLM and paste back. When 'courier',
   * provider/apiKeyId/baseUrl are ignored, all tool/web-search flags are
   * forced off server-side, and `modelName` is free-form informational text.
   */
  transport: 'api' | 'courier'
  /**
   * The Courier — delta mode. When true (default), after a character's first
   * successful Courier turn in a chat, subsequent placeholders render only
   * the delta since the last paste instead of the full context. The Salon
   * bubble keeps a full-context fallback alongside the delta. Ignored when
   * `transport === 'api'`.
   */
  courierDeltaMode: boolean
  provider: string
  apiKeyId: string
  baseUrl: string
  modelName: string
  /**
   * Sampling knobs. `null` means "unset": the profile stores no value and the
   * provider keeps its own default (#256). A save omits an unset knob rather
   * than inventing one.
   */
  temperature: number | null
  maxTokens: number | null
  topP: number | null
  isDefault: boolean
  isCheap: boolean
  isDangerousCompatible: boolean
  allowToolUse: boolean
  pseudoToolMode: 'auto' | 'native' | 'simple-json' | 'text-block'
  /**
   * Multi-character turn anchor. True sends the assistant `[Name]` prefill;
   * false anchors the turn with a prose instruction in the system prompt
   * instead. Seeded from the provider default when a profile has never
   * recorded a choice.
   */
  multiCharacterPrefill: boolean
  supportsImageUpload: boolean
  /** The most images sent in one request, as typed (validated on save). */
  maxImagesPerRequest: string
  /** Turns a tool result stays in full, as typed (validated on save). */
  toolResultVerbatimTurns: string
  allowWebSearch: boolean
  useNativeWebSearch: boolean
  modelClass: string
  /**
   * Where the class came from. `derived` after Auto-Configure sets it,
   * `chosen` once the operator picks one, empty when unknown or no class.
   */
  modelClassSource: '' | 'derived' | 'chosen'
  /** How capable the model is. Empty string means not stated. */
  capability: '' | ModelCapability
  /**
   * The understudy: the id of another profile to try when a call through this
   * one fails outright. Empty string means none named.
   */
  fallbackProfileId: string
  /**
   * Whether, once this profile and its understudy have both failed, Quilltap
   * may draft one further stand-in that is at least as capable.
   */
  allowTierFallback: boolean
  maxContext: string
  /**
   * Provider-specific options written by the schema-driven options panel.
   * Keys come from the active provider plugin's `getProviderOptionsSchema()`
   * and flow straight into the saved profile's `parameters` JSON blob.
   */
  parameters: Record<string, unknown>
}

export const initialFormState: ProfileFormData = {
  name: '',
  transport: 'api',
  courierDeltaMode: true,
  provider: 'OPENAI',
  apiKeyId: '',
  baseUrl: '',
  modelName: '',
  temperature: 1,
  maxTokens: 4096,
  topP: 1,
  isDefault: false,
  isCheap: false,
  isDangerousCompatible: false,
  allowToolUse: true,
  pseudoToolMode: 'auto',
  multiCharacterPrefill: false,
  supportsImageUpload: false,
  maxImagesPerRequest: String(DEFAULT_MAX_IMAGES_PER_REQUEST),
  toolResultVerbatimTurns: String(DEFAULT_TOOL_RESULT_VERBATIM_TURNS),
  allowWebSearch: false,
  useNativeWebSearch: false,
  modelClass: '',
  modelClassSource: '',
  capability: '',
  fallbackProfileId: '',
  allowTierFallback: false,
  maxContext: '',
  parameters: {},
}

/** A sampling field as a number, or null when it is unset or unparseable. */
function finiteOrNull(value: number | null | undefined, parse: (raw: string) => number): number | null {
  if (value === null || value === undefined) return null
  const parsed = parse(String(value))
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * A stored connection profile as the editor's draft: what the dialog opens
 * with when it edits one.
 */
export function profileToFormData(profile: ConnectionProfile): ProfileFormData {
  // Build the provider-options `parameters` map for the schema renderer.
  // Strip top-level form-managed keys (temperature/max_tokens/top_p)
  // and translate the legacy OpenRouter nested `providerPreferences`
  // shape into the flat keys the new schema exposes.
  const rawParams: Record<string, unknown> = { ...(profile.parameters ?? {}) }
  const TOP_LEVEL_KEYS = ['temperature', 'max_tokens', 'top_p'] as const
  for (const key of TOP_LEVEL_KEYS) delete rawParams[key]
  const legacyPrefs = rawParams.providerPreferences as
    | { dataCollection?: 'allow' | 'deny'; order?: string[] }
    | undefined
  if (legacyPrefs?.dataCollection === 'deny' && rawParams.enableZDR === undefined) {
    rawParams.enableZDR = true
  }
  delete rawParams.providerPreferences

  return {
    name: profile.name,
    transport: profile.transport ?? 'api',
    courierDeltaMode: profile.courierDeltaMode ?? true,
    provider: profile.provider,
    apiKeyId: profile.apiKeyId || '',
    baseUrl: profile.baseUrl || '',
    modelName: profile.modelName,
    // Absent stays absent: the provider's own default applies (#256).
    temperature: profile.parameters?.temperature ?? null,
    maxTokens: profile.parameters?.max_tokens ?? null,
    topP: profile.parameters?.top_p ?? null,
    isDefault: profile.isDefault,
    isCheap: profile.isCheap ?? false,
    isDangerousCompatible: profile.isDangerousCompatible ?? false,
    allowToolUse: profile.allowToolUse ?? true,
    pseudoToolMode: profile.pseudoToolMode ?? 'auto',
    // Null means the profile predates the field (or arrived by import);
    // it resolves to the default, as the server does.
    multiCharacterPrefill: profile.multiCharacterPrefill ?? DEFAULT_MULTI_CHARACTER_PREFILL,
    supportsImageUpload: profile.supportsImageUpload ?? false,
    maxImagesPerRequest: String(resolveMaxImagesPerRequest(profile)),
    toolResultVerbatimTurns: String(resolveToolResultVerbatimTurns(profile)),
    allowWebSearch: profile.allowWebSearch ?? false,
    useNativeWebSearch: profile.useNativeWebSearch ?? false,
    modelClass: profile.modelClass ?? '',
    modelClassSource: profile.modelClassSource ?? '',
    capability: profile.capability ?? '',
    fallbackProfileId: profile.fallbackProfileId ?? '',
    allowTierFallback: profile.allowTierFallback ?? false,
    maxContext: profile.maxContext ? String(profile.maxContext) : '',
    parameters: rawParams,
  }
}

/** What the form needs to know about a provider (defaults when it is unknown). */
export interface ProviderRequirements {
  requiresApiKey: boolean
  acceptsApiKey: boolean
  requiresBaseUrl: boolean
  supportsWebSearch: boolean
  supportsToolUse: boolean
  supportsSamplingParameters: boolean
}

/** A provider's requirements by name; defaults when the provider is not found. */
export function providerRequirements(providers: readonly ProviderConfig[], providerName: string): ProviderRequirements {
  const provider = providerRow(providers, providerName)
  return {
    requiresApiKey: providerRequiresApiKey(provider?.configRequirements),
    acceptsApiKey: providerAcceptsApiKey(provider?.configRequirements),
    requiresBaseUrl: provider?.configRequirements?.requiresBaseUrl ?? false,
    supportsWebSearch: provider?.capabilities?.webSearch ?? false,
    supportsToolUse: provider?.capabilities?.toolUse ?? false,
    supportsSamplingParameters: provider?.capabilities?.samplingParameters ?? true,
  }
}

/**
 * The editor's sampling controls as they are allowed to leave the form.
 * `temperature` / `top_p` are dropped for a provider that declares
 * `capabilities.samplingParameters: false` (the sliders are hidden there).
 * A knob left unset (null, or not a finite number) is omitted, so the
 * provider keeps its own default — a profile made with `parameters: {}` must
 * not come back from an unrelated edit capped at an invented ceiling (#256).
 */
export function outboundSamplingParameters(
  formData: Pick<ProfileFormData, 'maxTokens' | 'temperature' | 'topP'>,
  requirements: Pick<ProviderRequirements, 'supportsSamplingParameters'>,
): Record<string, number> {
  const out: Record<string, number> = {}
  const maxTokens = finiteOrNull(formData.maxTokens, parseInt)
  if (maxTokens !== null) out.max_tokens = maxTokens
  if (requirements.supportsSamplingParameters) {
    const temperature = finiteOrNull(formData.temperature, parseFloat)
    const topP = finiteOrNull(formData.topP, parseFloat)
    if (temperature !== null) out.temperature = temperature
    if (topP !== null) out.top_p = topP
  }
  return out
}

/** The body of a save (`POST` or `PUT`), built from the draft. */
export function connectionProfileBody(
  formData: ProfileFormData,
  providers: readonly ProviderConfig[],
  apiKeys: readonly ApiKey[],
): Record<string, unknown> {
  // The Courier transport: minimal request body. provider/apiKey/baseUrl
  // are not used by the server in this mode; modelName is free-form
  // informational text the user enters to identify which external LLM they
  // intend to copy the prompt to.
  if (formData.transport === 'courier') {
    return {
      name: formData.name,
      transport: 'courier',
      courierDeltaMode: formData.courierDeltaMode !== false,
      // Free-text label preserved as the provider field for display in
      // lists/badges; the server treats it as informational only.
      provider: formData.provider || 'COURIER',
      modelName: formData.modelName || 'Manual (clipboard)',
      apiKeyId: null,
      isDefault: formData.isDefault,
      isCheap: formData.isCheap,
      isDangerousCompatible: false,
      allowToolUse: false,
      // Not a tool flag — the Courier renders the same assembled context for
      // the user to carry by hand, so the turn anchor still applies.
      multiCharacterPrefill: formData.multiCharacterPrefill,
      supportsImageUpload: false,
      allowWebSearch: false,
      useNativeWebSearch: false,
      modelClass: null,
      modelClassSource: null,
      capability: null,
      // A Courier request is carried by hand. Nothing about that route can
      // fail over automatically, so it neither names an understudy nor
      // accepts a drafted one.
      fallbackProfileId: null,
      allowTierFallback: false,
      maxContext: null,
      parameters: {},
    }
  }

  // Base parameters carry sampling controls; provider-specific options
  // come from the schema-driven `parameters` form field, which already
  // matches the wire-side key names each plugin reads.
  const parameters: Record<string, unknown> = {
    ...outboundSamplingParameters(formData, providerRequirements(providers, formData.provider)),
    ...formData.parameters,
  }

  const requestBody: Record<string, unknown> = {
    name: formData.name,
    transport: 'api',
    provider: formData.provider,
    modelName: formData.modelName,
    isDefault: formData.isDefault,
    isCheap: formData.isCheap,
    isDangerousCompatible: formData.isDangerousCompatible,
    allowToolUse: formData.allowToolUse,
    pseudoToolMode: formData.pseudoToolMode,
    multiCharacterPrefill: formData.multiCharacterPrefill,
    supportsImageUpload: formData.supportsImageUpload,
    maxImagesPerRequest:
      parseMaxImagesPerRequest(formData.maxImagesPerRequest) ?? DEFAULT_MAX_IMAGES_PER_REQUEST,
    toolResultVerbatimTurns:
      parseToolResultVerbatimTurns(formData.toolResultVerbatimTurns) ?? DEFAULT_TOOL_RESULT_VERBATIM_TURNS,
    allowWebSearch: formData.allowWebSearch,
    useNativeWebSearch: formData.useNativeWebSearch,
    modelClass: formData.modelClass || null,
    // Empty is "unknown": the server keeps the stored source for a class
    // that has not changed, and records a changed one as chosen.
    modelClassSource: (formData.modelClass && formData.modelClassSource) || null,
    capability: formData.capability || null,
    fallbackProfileId: formData.fallbackProfileId || null,
    allowTierFallback: formData.allowTierFallback,
    maxContext: formData.maxContext ? parseInt(formData.maxContext, 10) : null,
    parameters,
  }

  // Always sent, never conditionally: `null` is how the row is *cleared* of a
  // key the current provider cannot use, so a profile that carried one across
  // a provider change — or arrived that way by import — heals on its next
  // save rather than being refused forever (Bug 76). Both handlers map a
  // null/absent value to a cleared column.
  requestBody.apiKeyId = outboundApiKeyId(formData.provider, formData.apiKeyId, providers, apiKeys) || null

  // Always sent, never conditionally: an empty string is how the row is
  // *cleared* of a base URL the current provider does not take, so a profile
  // that picked one up from an earlier provider heals on its next save
  // rather than staying broken and invisible (Bug 73). Both the create and
  // the update handler map a falsy value to NULL.
  requestBody.baseUrl = outboundBaseUrl(formData.provider, formData.baseUrl, providers)

  return requestBody
}

/**
 * A new profile's seeds from its provider: tool use and image attachments
 * start as the plugin declares them (a seed, never a clamp: the boxes stay
 * editable, Bug 71).
 */
export function seedNewProfile(draft: ProfileFormData, provider: string, providers: ProviderConfig[]): ProfileFormData {
  const config = providerRow(providers, provider)
  return {
    ...draft,
    allowToolUse: config?.capabilities?.toolUse ?? false,
    supportsImageUpload: attachmentMimeTypes(config?.attachmentSupport).includes('image/jpeg'),
  }
}

/** What the editor opens with: the stored profile, or a new one with its card's provider chosen. */
export function openingConnectionDraft(
  profile: ConnectionProfile | null,
  initialProvider: string | undefined,
  providers: ProviderConfig[],
  apiKeys: ApiKey[],
): ProfileFormData {
  if (profile) return profileToFormData(profile)
  // The Courier's card opens a Courier profile, not a provider-backed one.
  if (initialProvider === COURIER_PROVIDER_GROUP) return { ...initialFormState, transport: 'courier' }
  const provider = initialProvider ?? initialFormState.provider
  const seeded = initialProvider ? seedNewProfile(initialFormState, provider, providers) : initialFormState
  return withProviderChosen(seeded, provider, { rows: providers, keys: apiKeys, fromCard: !!initialProvider })
}

/** The draft with Auto-Configure's figures laid over it. */
export function withAutoConfiguration(draft: ProfileFormData, suggestions: AutoConfigureResult): ProfileFormData {
  return {
    ...draft,
    temperature: suggestions.temperature,
    maxTokens: suggestions.maxTokens,
    topP: suggestions.topP,
    maxContext: String(suggestions.maxContext),
    modelClass: suggestions.modelClass,
    modelClassSource: 'derived' as const,
    // Only what the analysis judged: an unknown leaves the operator's choice.
    ...(suggestions.capability !== null ? { capability: suggestions.capability } : {}),
    isDangerousCompatible: suggestions.isDangerousCompatible,
    // Only what a catalog states: an unknown leaves the operator's choice.
    ...(suggestions.supportsImages !== null ? { supportsImageUpload: suggestions.supportsImages } : {}),
    // Tool mode only moves toward Simple JSON, and never off a mode picked by hand.
    ...(suggestions.pseudoToolMode === 'simple-json' &&
    (draft.pseudoToolMode === 'auto' || draft.pseudoToolMode === 'native')
      ? { pseudoToolMode: 'simple-json' as const }
      : {}),
  }
}

/** The draft with one of the provider's own options set; `undefined` unsets it. */
export function withParameter(draft: ProfileFormData, key: string, value: unknown): ProfileFormData {
  const next = { ...draft.parameters }
  if (value === undefined) {
    delete next[key]
  } else {
    next[key] = value
  }
  return { ...draft, parameters: next }
}
