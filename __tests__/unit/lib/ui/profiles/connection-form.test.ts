/**
 * The connection profile's draft: how a stored or new profile opens, what
 * Auto-Configure changes, and the body a save sends (unset sampling knobs stay
 * unset, #256; no stale key or address follows a provider change).
 */

import {
  connectionProfileBody,
  initialFormState,
  openingConnectionDraft,
  outboundSamplingParameters,
  profileToFormData,
  providerRequirements,
  seedNewProfile,
  withAutoConfiguration,
  withParameter,
  type ApiKey,
  type ConnectionProfile,
  type ProfileFormData,
  type ProviderConfig,
} from '@/lib/ui/profiles/connection-form'
import type { AutoConfigureResult } from '@/lib/services/auto-configure.types'

const provider = (name: string, config: object = {}, capabilities: object = {}, extra: object = {}) =>
  ({
    name,
    displayName: name,
    configRequirements: { requiresApiKey: true, requiresBaseUrl: false, ...config },
    capabilities: { chat: true, imageGeneration: false, embeddings: false, webSearch: false, ...capabilities },
    ...extra,
  }) as ProviderConfig

const providers = [
  provider('OPENAI', {}, { toolUse: true, webSearch: true }, {
    attachmentSupport: { supportsAttachments: true, supportedMimeTypes: ['image/jpeg'] },
  }),
  provider('ANTHROPIC', {}, { samplingParameters: false }),
  provider('OLLAMA', { requiresApiKey: false, requiresBaseUrl: true, baseUrlDefault: 'http://localhost:11434' }),
]

const keys = [
  { id: 'key-openai', label: 'O', provider: 'OPENAI' },
  { id: 'key-anthropic', label: 'A', provider: 'ANTHROPIC' },
] as unknown as ApiKey[]

const stored = (over: Partial<ConnectionProfile> = {}) =>
  ({
    id: 'p1',
    name: 'Stored',
    provider: 'OPENAI',
    modelName: 'm-1',
    parameters: {},
    isDefault: false,
    ...over,
  }) as ConnectionProfile

const draft = (over: Partial<ProfileFormData> = {}): ProfileFormData => ({ ...initialFormState, name: 'N', modelName: 'm', ...over })
const body = (over: Partial<ProfileFormData> = {}) => connectionProfileBody(draft(over), providers, keys)

describe('profileToFormData', () => {
  it('leaves absent sampling values absent and resolves the other defaults', () => {
    const form = profileToFormData(stored())
    expect(form).toMatchObject({
      temperature: null,
      maxTokens: null,
      topP: null,
      transport: 'api',
      courierDeltaMode: true,
      apiKeyId: '',
      baseUrl: '',
      isCheap: false,
      isDangerousCompatible: false,
      allowToolUse: true,
      pseudoToolMode: 'auto',
      multiCharacterPrefill: false,
      supportsImageUpload: false,
      maxImagesPerRequest: '4',
      toolResultVerbatimTurns: '3',
      allowWebSearch: false,
      useNativeWebSearch: false,
      modelClass: '',
      modelClassSource: '',
      capability: '',
      fallbackProfileId: '',
      allowTierFallback: false,
      maxContext: '',
      parameters: {},
    })
  })

  it('keeps every stored value', () => {
    const form = profileToFormData(
      stored({
        transport: 'courier',
        courierDeltaMode: false,
        apiKeyId: 'k',
        baseUrl: 'u',
        parameters: { temperature: 0.4, max_tokens: 2048, top_p: 0.5, effort: 'low' },
        isCheap: true,
        isDangerousCompatible: true,
        allowToolUse: false,
        pseudoToolMode: 'native',
        multiCharacterPrefill: true,
        supportsImageUpload: true,
        maxImagesPerRequest: 7,
        toolResultVerbatimTurns: 0,
        allowWebSearch: true,
        useNativeWebSearch: true,
        modelClass: 'Deep',
        modelClassSource: 'chosen',
        capability: 'high' as never,
        fallbackProfileId: 'f',
        allowTierFallback: true,
        maxContext: 32000,
      }),
    )
    expect(form).toMatchObject({
      transport: 'courier',
      courierDeltaMode: false,
      apiKeyId: 'k',
      baseUrl: 'u',
      temperature: 0.4,
      maxTokens: 2048,
      topP: 0.5,
      isCheap: true,
      isDangerousCompatible: true,
      allowToolUse: false,
      pseudoToolMode: 'native',
      multiCharacterPrefill: true,
      supportsImageUpload: true,
      maxImagesPerRequest: '7',
      toolResultVerbatimTurns: '0',
      allowWebSearch: true,
      useNativeWebSearch: true,
      modelClass: 'Deep',
      modelClassSource: 'chosen',
      capability: 'high',
      fallbackProfileId: 'f',
      allowTierFallback: true,
      maxContext: '32000',
    })
    // The sampling keys are the form's own fields, not provider options.
    expect(form.parameters).toStrictEqual({ effort: 'low' })
  })

  it('flattens the old nested provider preferences', () => {
    expect(profileToFormData(stored({ parameters: { providerPreferences: { dataCollection: 'deny' } } })).parameters).toEqual({
      enableZDR: true,
    })
    expect(
      profileToFormData(stored({ parameters: { providerPreferences: { dataCollection: 'deny' }, enableZDR: false } })).parameters,
    ).toEqual({ enableZDR: false })
    expect(profileToFormData(stored({ parameters: { providerPreferences: { dataCollection: 'allow' } } })).parameters).toEqual({})
    expect(profileToFormData(stored({ parameters: undefined as never })).parameters).toEqual({})
  })
})

describe('provider facts', () => {
  it('reads a provider’s requirements, with defaults for an unknown one', () => {
    expect(providerRequirements(providers, 'OLLAMA')).toEqual({
      requiresApiKey: false,
      acceptsApiKey: false,
      requiresBaseUrl: true,
      supportsWebSearch: false,
      supportsToolUse: false,
      supportsSamplingParameters: true,
    })
    expect(providerRequirements(providers, 'OPENAI')).toMatchObject({ supportsWebSearch: true, supportsToolUse: true })
    expect(providerRequirements(providers, 'ANTHROPIC').supportsSamplingParameters).toBe(false)
    expect(providerRequirements([], 'OPENAI')).toEqual({
      requiresApiKey: true,
      acceptsApiKey: true,
      requiresBaseUrl: false,
      supportsWebSearch: false,
      supportsToolUse: false,
      supportsSamplingParameters: true,
    })
  })

  it('seeds a new profile’s tool use and images from the plugin', () => {
    expect(seedNewProfile(draft({ allowToolUse: false }), 'OPENAI', providers)).toMatchObject({
      allowToolUse: true,
      supportsImageUpload: true,
    })
    expect(seedNewProfile(draft({ supportsImageUpload: true }), 'OLLAMA', providers)).toMatchObject({
      allowToolUse: false,
      supportsImageUpload: false,
    })
  })
})

describe('outboundSamplingParameters', () => {
  const yes = { supportsSamplingParameters: true }

  it('sends the set knobs under their wire names', () => {
    expect(outboundSamplingParameters({ maxTokens: 10.9, temperature: 0, topP: 0.9 }, yes)).toEqual({
      max_tokens: 10,
      temperature: 0,
      top_p: 0.9,
    })
  })

  it('omits unset or unreadable knobs', () => {
    expect(outboundSamplingParameters({ maxTokens: null, temperature: NaN, topP: undefined as never }, yes)).toEqual({})
  })

  it('drops temperature and top_p for a provider that takes neither', () => {
    expect(
      outboundSamplingParameters({ maxTokens: 5, temperature: 1, topP: 1 }, { supportsSamplingParameters: false }),
    ).toEqual({ max_tokens: 5 })
  })
})

describe('connectionProfileBody', () => {
  it('sends the whole api draft', () => {
    expect(
      body({
        apiKeyId: 'key-openai',
        temperature: 0.4,
        maxTokens: null,
        topP: null,
        maxImagesPerRequest: '7',
        toolResultVerbatimTurns: '0',
        modelClass: 'Deep',
        modelClassSource: 'derived',
        capability: 'high' as never,
        fallbackProfileId: 'f',
        allowTierFallback: true,
        maxContext: '32000',
        parameters: { effort: 'low' },
        isDefault: true,
        isCheap: true,
        isDangerousCompatible: true,
        allowWebSearch: true,
        useNativeWebSearch: true,
        supportsImageUpload: true,
        multiCharacterPrefill: true,
        pseudoToolMode: 'text-block',
      }),
    ).toEqual({
      name: 'N',
      transport: 'api',
      provider: 'OPENAI',
      modelName: 'm',
      isDefault: true,
      isCheap: true,
      isDangerousCompatible: true,
      allowToolUse: true,
      pseudoToolMode: 'text-block',
      multiCharacterPrefill: true,
      supportsImageUpload: true,
      maxImagesPerRequest: 7,
      toolResultVerbatimTurns: 0,
      allowWebSearch: true,
      useNativeWebSearch: true,
      modelClass: 'Deep',
      modelClassSource: 'derived',
      capability: 'high',
      fallbackProfileId: 'f',
      allowTierFallback: true,
      maxContext: 32000,
      parameters: { temperature: 0.4, effort: 'low' },
      apiKeyId: 'key-openai',
      baseUrl: '',
    })
  })

  it('sends blanks as null and bad limits as the defaults', () => {
    expect(body({ maxImagesPerRequest: '0', toolResultVerbatimTurns: 'x', modelClassSource: 'chosen' })).toMatchObject({
      maxImagesPerRequest: 4,
      toolResultVerbatimTurns: 3,
      modelClass: null,
      modelClassSource: null,
      capability: null,
      fallbackProfileId: null,
      maxContext: null,
      apiKeyId: null,
    })
    expect(body({ modelClass: 'Deep' }).modelClassSource).toBeNull()
  })

  it('clears a key the chosen provider cannot use (Bug 76)', () => {
    expect(body({ provider: 'OLLAMA', apiKeyId: 'key-anthropic' }).apiKeyId).toBeNull()
    expect(body({ provider: 'OPENAI', apiKeyId: 'key-anthropic' }).apiKeyId).toBeNull()
  })

  it('clears an address the chosen provider does not take (Bug 73)', () => {
    expect(body({ baseUrl: 'http://localhost:11434' }).baseUrl).toBe('')
    expect(body({ provider: 'OLLAMA', baseUrl: 'http://localhost:11434' }).baseUrl).toBe('http://localhost:11434')
  })

  it('sends a Courier profile with every tool and failover switched off', () => {
    const courier = body({
      transport: 'courier',
      provider: '',
      modelName: '',
      apiKeyId: 'key-openai',
      isDefault: true,
      isCheap: true,
      isDangerousCompatible: true,
      allowWebSearch: true,
      multiCharacterPrefill: true,
      modelClass: 'Deep',
      fallbackProfileId: 'f',
      allowTierFallback: true,
    })
    expect(courier).toEqual({
      name: 'N',
      transport: 'courier',
      courierDeltaMode: true,
      provider: 'COURIER',
      modelName: 'Manual (clipboard)',
      apiKeyId: null,
      isDefault: true,
      isCheap: true,
      isDangerousCompatible: false,
      allowToolUse: false,
      multiCharacterPrefill: true,
      supportsImageUpload: false,
      allowWebSearch: false,
      useNativeWebSearch: false,
      modelClass: null,
      modelClassSource: null,
      capability: null,
      fallbackProfileId: null,
      allowTierFallback: false,
      maxContext: null,
      parameters: {},
    })
    expect(body({ transport: 'courier', courierDeltaMode: false, modelName: 'By hand' })).toMatchObject({
      courierDeltaMode: false,
      modelName: 'By hand',
      provider: 'OPENAI',
    })
  })
})

describe('openingConnectionDraft', () => {
  it('opens a stored profile as it is', () => {
    expect(openingConnectionDraft(stored({ name: 'Mine' }), 'OLLAMA', providers, keys)).toMatchObject({
      name: 'Mine',
      provider: 'OPENAI',
    })
  })

  it('opens a plain new profile on the default provider, unseeded and with no key assumed', () => {
    expect(openingConnectionDraft(null, undefined, providers, [])).toEqual(initialFormState)
  })

  it('opens the Courier card as a Courier profile', () => {
    expect(openingConnectionDraft(null, 'COURIER', providers, keys)).toEqual({ ...initialFormState, transport: 'courier' })
  })

  it('opens a provider’s card seeded, with its address and only key', () => {
    expect(openingConnectionDraft(null, 'OPENAI', providers, keys)).toMatchObject({
      provider: 'OPENAI',
      apiKeyId: 'key-openai',
      supportsImageUpload: true,
    })
    expect(openingConnectionDraft(null, 'OLLAMA', providers, keys)).toMatchObject({
      provider: 'OLLAMA',
      baseUrl: 'http://localhost:11434',
      allowToolUse: false,
      apiKeyId: '',
    })
  })
})

describe('a card for a provider with an optional key', () => {
  it('chooses its only stored key', () => {
    const optional = [provider('OAC', { requiresApiKey: false, acceptsApiKey: true })]
    const own = [{ id: 'key-oac', label: 'T', provider: 'OAC' }] as unknown as ApiKey[]
    expect(openingConnectionDraft(null, 'OAC', optional, own).apiKeyId).toBe('key-oac')
  })
})

describe('withAutoConfiguration', () => {
  const found = (over: Partial<AutoConfigureResult> = {}) =>
    ({
      maxContext: 128000,
      maxTokens: 8000,
      temperature: 0.7,
      topP: 0.95,
      isDangerousCompatible: true,
      modelClass: 'Deep',
      capability: null,
      supportsImages: null,
      pseudoToolMode: null,
      ...over,
    }) as AutoConfigureResult

  it('lays the figures over the draft, leaving unknowns to the operator', () => {
    const next = withAutoConfiguration(draft({ capability: 'low' as never, supportsImageUpload: true }), found())
    expect(next).toMatchObject({
      temperature: 0.7,
      maxTokens: 8000,
      topP: 0.95,
      maxContext: '128000',
      modelClass: 'Deep',
      modelClassSource: 'derived',
      isDangerousCompatible: true,
      capability: 'low',
      supportsImageUpload: true,
      pseudoToolMode: 'auto',
    })
  })

  it('takes what was judged or catalogued', () => {
    const next = withAutoConfiguration(
      draft({ supportsImageUpload: true }),
      found({ capability: 'high' as never, supportsImages: false }),
    )
    expect(next).toMatchObject({ capability: 'high', supportsImageUpload: false })
  })

  it.each([
    ['auto', 'simple-json', 'simple-json'],
    ['native', 'simple-json', 'simple-json'],
    ['text-block', 'simple-json', 'text-block'],
    ['auto', 'native', 'auto'],
  ] as const)('moves a %s tool mode on a %s suggestion to %s', (from, suggested, to) => {
    const next = withAutoConfiguration(draft({ pseudoToolMode: from }), found({ pseudoToolMode: suggested as never }))
    expect(next.pseudoToolMode).toBe(to)
  })
})

describe('withParameter', () => {
  it('sets and unsets one provider option without touching the draft given', () => {
    const before = draft({ parameters: { a: 1, b: 2 } })
    expect(withParameter(before, 'a', false).parameters).toEqual({ a: false, b: 2 })
    expect(withParameter(before, 'b', undefined).parameters).toStrictEqual({ a: 1 })
    expect(before.parameters).toEqual({ a: 1, b: 2 })
  })
})
