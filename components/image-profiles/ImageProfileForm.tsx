'use client'

import { readErrorMessage } from '@/lib/fetch-helpers'
import { useState, useEffect, useCallback, useId, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { ImageLoraSpec, ImageLoraSupport, ProviderOptionsSchema } from '@quilltap/plugin-sdk'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { providersLoadErrorMessage, useProvidersQuery, type ApiKeyRow, type ImageProfileRow } from '@/lib/hooks/use-profiles'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import { providerAcceptsApiKey, providerRequiresApiKey, type ApiKeyConfigRequirements } from '@/lib/llm/api-key-support'
import { ImageProfileParameters } from './ImageProfileParameters'
import { LoraListEditor } from './LoraListEditor'
import { ProviderOptionsPanel } from '@/components/settings/connection-profiles/ProviderOptionsPanel'

type ApiKey = ApiKeyRow
type ImageProfile = ImageProfileRow

interface ImageProviderInfo {
  value: string
  label: string
  defaultModels: string[]
  apiKeyProvider: string
  legacyNames?: string[]
  /** Must a key be chosen before the profile saves (`configRequirements.requiresApiKey`)? */
  requiresApiKey: boolean
  /** May a key be chosen at all (`acceptsApiKey`, defaulting to `requiresApiKey`)? */
  acceptsApiKey: boolean
}

interface ImageProfileFormProps {
  profile?: ImageProfile
  apiKeys: ApiKey[]
  onSuccess?: () => void
  onCancel?: () => void
  /**
   * Provider to preselect on a new profile (the per-provider card's Add menu).
   * May be a key provider name: it is matched to an image provider by value or
   * by `apiKeyProvider` once the provider list loads. Ignored when editing.
   */
  initialProvider?: string
}

/** The image provider a preselected (key-)provider name means, if any. */
function matchImageProvider(name: string, providers: ImageProviderInfo[]): ImageProviderInfo | undefined {
  return providers.find((p) => p.value === name) ?? providers.find((p) => p.apiKeyProvider === name)
}

/** A provider as `GET /api/v1/providers` lists it, as far as this form reads one. */
interface ProviderCatalogueRow {
  name: string
  displayName?: string
  kinds?: string[]
  legacyNames?: string[]
  imageModels?: Array<{ id: string }>
  configRequirements?: ApiKeyConfigRequirements
}

/** The catalogue's image providers, in the shape this form works with. */
function selectImageProviders(rows: ProviderCatalogueRow[]): ImageProviderInfo[] {
  return rows
    .filter((row) => row.kinds?.includes('image'))
    .map((row) => ({
      value: row.name,
      label: row.displayName || row.name,
      defaultModels: (row.imageModels ?? []).map((model) => model.id),
      // API keys are registered under provider names
      apiKeyProvider: row.name,
      legacyNames: row.legacyNames ?? [],
      requiresApiKey: providerRequiresApiKey(row.configRequirements),
      acceptsApiKey: providerAcceptsApiKey(row.configRequirements),
    }))
}

const NO_IMAGE_PROVIDERS: ImageProviderInfo[] = []

// Build a legacy name mapping from provider data
function buildLegacyNameMap(providers: ImageProviderInfo[]): Record<string, string> {
  const map: Record<string, string> = {}
  for (const provider of providers) {
    if (provider.legacyNames) {
      for (const legacyName of provider.legacyNames) {
        map[legacyName] = provider.value
      }
    }
  }
  return map
}

// Normalize a provider name using the provider list, converting legacy names to current names
function normalizeProviderName(provider: string, providers: ImageProviderInfo[]): string {
  const legacyMap = buildLegacyNameMap(providers)
  return legacyMap[provider] || provider
}

export function ImageProfileForm({
  profile,
  apiKeys,
  onSuccess,
  onCancel,
  initialProvider,
}: ImageProfileFormProps) {
  const id = useId()
  // The image providers from the provider catalogue, re-read on every opening.
  // When the read fails the picker gives way to an error with Retry.
  const providersQuery = useProvidersQuery<ProviderCatalogueRow, ImageProviderInfo[]>({
    select: selectImageProviders,
    refetchOnMount: 'always',
  })
  const imageProviders = providersQuery.data ?? NO_IMAGE_PROVIDERS
  const isFetchingProviders = providersQuery.isPending
  const presetProvider = !profile && initialProvider
    ? matchImageProvider(initialProvider, imageProviders)
    : undefined
  const presetKeys = !profile && initialProvider
    ? apiKeys.filter((k) => k.provider === (presetProvider?.apiKeyProvider ?? initialProvider))
    : []
  const [formData, setFormData] = useState({
    name: profile?.name || '',
    // Provider will be normalized after providers are loaded
    provider: profile?.provider || (initialProvider ? presetProvider?.value ?? initialProvider : 'OPENAI'),
    apiKeyId: profile?.apiKeyId || (presetKeys.length === 1 ? presetKeys[0].id : ''),
    baseUrl: profile?.baseUrl || '',
    modelName: profile?.modelName || (initialProvider ? presetProvider?.defaultModels?.[0] ?? '' : 'dall-e-3'),
    parameters: profile?.parameters || {},
    isDefault: profile?.isDefault || false,
    isDangerousCompatible: profile?.isDangerousCompatible || false,
  })

  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [validationErrors, setValidationErrors] = useState<Record<string, string>>({})
  const [isFetchingModels, setIsFetchingModels] = useState(false)
  const [availableModels, setAvailableModels] = useState<string[]>([])
  const [modelsSource, setModelsSource] = useState<'provider' | 'builtin' | null>(null)
  const [modelsFetchError, setModelsFetchError] = useState<string | null>(null)
  const [isValidatingKey, setIsValidatingKey] = useState(false)
  const [keyValidationStatus, setKeyValidationStatus] = useState<string | null>(null)
  const queryClient = useQueryClient()

  // A preselected provider the list did not hold at the first render (it was
  // still loading) is matched against the loaded list, once.
  const [presetResolved, setPresetResolved] = useState(!initialProvider || !!profile || !!presetProvider)
  useEffect(() => {
    if (presetResolved || isFetchingProviders || !initialProvider) return
    const match = matchImageProvider(initialProvider, imageProviders)
    if (match) {
      const keys = apiKeys.filter((k) => k.provider === match.apiKeyProvider || k.provider === match.value)
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot reconciliation of a preset against the provider list that just loaded
      setFormData((prev) => ({
        ...prev,
        provider: match.value,
        modelName: match.defaultModels?.[0] || '',
        apiKeyId: prev.apiKeyId || (keys.length === 1 ? keys[0].id : ''),
      }))
    }
    setPresetResolved(true)
  }, [presetResolved, isFetchingProviders, initialProvider, imageProviders, apiKeys])

  // Normalize legacy provider names after providers are loaded
  useEffect(() => {
    if (!isFetchingProviders && formData.provider) {
      const normalizedProvider = normalizeProviderName(formData.provider, imageProviders)
      if (normalizedProvider !== formData.provider) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- user-editable local state must re-sync when upstream imageProviders changes (parent renders unconditionally)
        setFormData(prev => ({ ...prev, provider: normalizedProvider }))
      }
    }
  }, [isFetchingProviders, imageProviders, formData.provider])

  // Query the provider (or its plugin's built-in list) for image models.
  // Shared by the auto-load below and the explicit Fetch Models button.
  // Only the newest request may write the list: switching provider or key
  // mid-fetch must not let the slower, older answer land last (#295).
  const modelsRequestRef = useRef(0)
  const fetchModels = useCallback(async () => {
    const requestId = ++modelsRequestRef.current
    const isCurrent = () => requestId === modelsRequestRef.current
    try {
      setIsFetchingModels(true)
      setModelsFetchError(null)
      // Normalize provider name for API calls (e.g., GOOGLE_IMAGEN -> GOOGLE)
      const normalizedProvider = normalizeProviderName(formData.provider, imageProviders)
      const url = new URL('/api/v1/image-profiles', window.location.origin)
      url.searchParams.set('action', 'list-models')
      url.searchParams.set('provider', normalizedProvider)
      if (formData.apiKeyId) {
        url.searchParams.set('apiKeyId', formData.apiKeyId)
      }

      const res = await fetch(url.toString())
      if (!isCurrent()) return
      if (res.ok) {
        const data = await res.json()
        if (!isCurrent()) return
        setAvailableModels(data.models)
        setModelsSource(data.source === 'provider' ? 'provider' : 'builtin')
        setModelsFetchError(data.fetchError || null)
        if (data.source === 'provider') {
          // A plugin may build its options schema from a catalog it can only
          // load with an API key, so the first schema fetch on a cold cache
          // gets the generic answer; ask again now that catalog exists.
          void queryClient.invalidateQueries({ queryKey: queryKeys.imageProfiles.all })
        }
      } else {
        // Fall back to default models from provider info
        const providerInfo = imageProviders.find(p => p.value === normalizedProvider || p.value === formData.provider)
        setAvailableModels(providerInfo?.defaultModels || [])
        setModelsSource('builtin')
      }
    } catch {
      if (!isCurrent()) return
      // Fall back to default models on error
      const normalizedProvider = normalizeProviderName(formData.provider, imageProviders)
      const providerInfo = imageProviders.find(p => p.value === normalizedProvider || p.value === formData.provider)
      setAvailableModels(providerInfo?.defaultModels || [])
      setModelsSource('builtin')
    } finally {
      if (isCurrent()) setIsFetchingModels(false)
    }
  }, [formData.provider, formData.apiKeyId, imageProviders, queryClient])

  // Fetch available models when provider or API key changes
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- model list is server state re-synced whenever provider/key change; the same callback backs the explicit Fetch Models button
    fetchModels()
  }, [fetchModels])

  // Ask the provider's plugin what this model's options look like, and
  // whether it takes LoRA adapters. The schema is the plugin's answer for
  // *this* model — image gateways route to hundreds of models with different
  // legal sizes — so it is server state keyed on provider + model, re-synced
  // whenever either changes and again once a live catalog fetch lands
  // (`fetchModels` invalidates). A provider without the hook answers with a
  // null schema and the legacy hand-written panel below takes over; so does
  // a failed fetch, rather than leaving the previous provider's schema on
  // screen. While the next answer is in flight the previous one stays up only
  // if it came from the same provider: a model switch keeps its panel, but a
  // provider switch drops straight to the legacy panel rather than render the
  // old provider's schema and LoRA cap against the new one.
  const providerKey = normalizeProviderName(formData.provider, imageProviders)
  // The key field follows the provider's `configRequirements`, as the
  // connection editor's does: shown when the provider takes a key, required
  // when it demands one. A provider the list does not know (not loaded, or a
  // plugin gone) demands one.
  const currentProviderInfo = imageProviders.find(p => p.value === providerKey || p.value === formData.provider)
  const requiresApiKey = currentProviderInfo?.requiresApiKey ?? true
  const acceptsApiKey = currentProviderInfo?.acceptsApiKey ?? true
  const modelKey = formData.modelName
  const optionsSchemaQuery = useQuery({
    queryKey: queryKeys.imageProfiles.optionsSchema(providerKey, modelKey),
    queryFn: ({ signal }) => {
      const url = new URL('/api/v1/image-profiles', window.location.origin)
      url.searchParams.set('action', 'options-schema')
      url.searchParams.set('provider', providerKey)
      if (modelKey) {
        url.searchParams.set('model', modelKey)
      }
      return apiFetch<{ optionsSchema?: ProviderOptionsSchema | null; loraSupport?: ImageLoraSupport | null }>(
        url.toString(),
        { signal }
      )
    },
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[2] === providerKey ? previousData : undefined,
    retry: false,
  })
  const optionsSchema: ProviderOptionsSchema | null = optionsSchemaQuery.data?.optionsSchema ?? null
  const loraSupport: ImageLoraSupport | null = optionsSchemaQuery.data?.loraSupport ?? null

  const validateForm = (): boolean => {
    const errors: Record<string, string> = {}

    if (!formData.name.trim()) {
      errors.name = 'Profile name is required'
    }

    if (!formData.provider) {
      errors.provider = 'Provider is required'
    }

    if (!formData.modelName.trim()) {
      errors.modelName = 'Model name is required'
    }

    if (requiresApiKey && !formData.apiKeyId) {
      errors.apiKeyId = 'API key is required'
    }

    setValidationErrors(errors)
    return Object.keys(errors).length === 0
  }

  const handleProviderChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newProvider = e.target.value
    const providerInfo = imageProviders.find(p => p.value === newProvider)
    setFormData(prev => ({
      ...prev,
      provider: newProvider,
      modelName: providerInfo?.defaultModels?.[0] || '',
      apiKeyId: '', // Reset API key when switching providers
      parameters: {}, // Reset parameters when switching providers
    }))
    setKeyValidationStatus(null)
  }

  const handleApiKeyChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setFormData(prev => ({
      ...prev,
      apiKeyId: e.target.value,
    }))
    setKeyValidationStatus(null)
  }

  const handleValidateKey = async () => {
    if (!formData.apiKeyId) return

    try {
      setIsValidatingKey(true)
      const res = await fetch('/api/v1/image-profiles?action=validate-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: formData.provider,
          apiKeyId: formData.apiKeyId,
        }),
      })

      const data = await res.json()
      if (data.valid) {
        setKeyValidationStatus('✓ API key is valid')
      } else {
        setKeyValidationStatus(`✗ ${data.message || 'API key is invalid'}`)
      }
    } catch (err) {
      setKeyValidationStatus('✗ Failed to validate API key')
    } finally {
      setIsValidatingKey(false)
    }
  }

  const handleParametersChange = (params: Record<string, any>) => {
    setFormData(prev => ({
      ...prev,
      parameters: params,
    }))
  }

  const handleSetParameter = (key: string, value: unknown) => {
    setFormData(prev => {
      const next = { ...prev.parameters }
      // An empty box means "unset": storing '' would send a blank string to a
      // provider that reads the key's presence, not its truthiness.
      if (value === undefined || value === '') {
        delete next[key]
      } else {
        next[key] = value
      }
      return { ...prev, parameters: next }
    })
  }

  const currentLoras: ImageLoraSpec[] = Array.isArray(formData.parameters?.loras)
    ? (formData.parameters.loras as ImageLoraSpec[])
    : []

  const handleLorasChange = (loras: ImageLoraSpec[]) => {
    setFormData(prev => {
      const next = { ...prev.parameters }
      if (loras.length === 0) {
        delete next.loras
      } else {
        next.loras = loras
      }
      return { ...prev, parameters: next }
    })
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!validateForm()) {
      return
    }

    setLoading(true)
    setError(null)

    try {
      const url = profile
        ? `/api/v1/image-profiles/${profile.id}`
        : '/api/v1/image-profiles'

      const method = profile ? 'PUT' : 'POST'

      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(formData),
      })

      if (!res.ok) {
        const data = await res.json()
        throw new Error(readErrorMessage(data) || 'Failed to save image profile')
      }

      onSuccess?.()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'An error occurred')
    } finally {
      setLoading(false)
    }
  }

  const getAvailableApiKeys = () => {
    // Normalize the provider name to handle legacy values like GOOGLE_IMAGEN -> GOOGLE
    const normalizedProvider = normalizeProviderName(formData.provider, imageProviders)
    const providerInfo = imageProviders.find(p => p.value === normalizedProvider || p.value === formData.provider)
    const expectedKeyProvider = providerInfo?.apiKeyProvider || normalizedProvider

    return apiKeys.filter(key => {
      // Match API keys by the provider's expected key provider
      if (key.provider === expectedKeyProvider) return true
      // Also accept keys that match the normalized provider name
      if (key.provider === normalizedProvider) return true
      return false
    })
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {error && (
        <div className="qt-alert-error">
          {error}
        </div>
      )}

      {/* Profile Name */}
      <div>
        <label htmlFor={`${id}-name`} className="qt-label mb-1">
          Profile Name
        </label>
        <input
          id={`${id}-name`}
          type="text"
          value={formData.name}
          onChange={e => setFormData(prev => ({ ...prev, name: e.target.value }))}
          placeholder="e.g., DALL-E 3 HD"
          className="qt-input"
        />
        {validationErrors.name && (
          <p className="qt-text-destructive text-sm mt-1">{validationErrors.name}</p>
        )}
      </div>

      {/* Provider Selection */}
      <div>
        <label htmlFor={`${id}-provider`} className="qt-label mb-1">
          Provider
        </label>
        {providersQuery.isError ? (
          <ErrorAlert
            message={providersLoadErrorMessage(providersQuery.error) ?? ''}
            onRetry={() => void providersQuery.refetch()}
          />
        ) : (
          <select
            id={`${id}-provider`}
            value={formData.provider}
            onChange={handleProviderChange}
            className="qt-select"
            disabled={isFetchingProviders}
          >
            {imageProviders.map(p => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
        )}
        {validationErrors.provider && (
          <p className="qt-text-destructive text-sm mt-1">{validationErrors.provider}</p>
        )}
      </div>

      {/* API Key Selection — shown when the provider takes a key */}
      {acceptsApiKey && (
        <div>
          <label htmlFor={`${id}-apikey`} className="qt-label mb-1">
            API Key
          </label>
          <div className="flex gap-2">
            <select
              id={`${id}-apikey`}
              value={formData.apiKeyId}
              onChange={handleApiKeyChange}
              className="flex-1 qt-select"
            >
              <option value="">{requiresApiKey ? 'Select an API key' : 'None — the provider needs no key'}</option>
              {getAvailableApiKeys().map(key => (
                <option key={key.id} value={key.id}>
                  {key.label} ({key.provider})
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleValidateKey}
              disabled={!formData.apiKeyId || isValidatingKey}
              className="qt-button px-3 py-2 qt-button-primary"
            >
              {isValidatingKey ? 'Validating...' : 'Validate'}
            </button>
          </div>
          {validationErrors.apiKeyId && (
            <p className="qt-text-destructive text-sm mt-1">{validationErrors.apiKeyId}</p>
          )}
          {keyValidationStatus && (
            <p className={`text-sm mt-1 ${keyValidationStatus.startsWith('✓') ? 'qt-text-success' : 'qt-text-destructive'}`}>
              {keyValidationStatus}
            </p>
          )}
        </div>
      )}

      {/* Model Selection */}
      <div>
        <label htmlFor={`${id}-model`} className="qt-label mb-1">
          Model
        </label>
        <div className="flex gap-2">
          <select
            id={`${id}-model`}
            value={formData.modelName}
            onChange={e => setFormData(prev => ({ ...prev, modelName: e.target.value }))}
            disabled={isFetchingModels}
            className="flex-1 qt-select"
          >
            {(() => {
              const listed = availableModels.length > 0
                ? availableModels
                : (imageProviders.find(p => p.value === formData.provider)?.defaultModels || [])
              // Keep a saved model selectable even when the fetched list omits it
              const options = formData.modelName && !listed.includes(formData.modelName)
                ? [formData.modelName, ...listed]
                : listed
              return options.map(model => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))
            })()}
          </select>
          <button
            type="button"
            onClick={fetchModels}
            disabled={(requiresApiKey && !formData.apiKeyId) || isFetchingModels}
            title={formData.apiKeyId || !requiresApiKey ? 'Query the provider for its image models' : 'Select an API key first'}
            className="qt-button px-3 py-2 qt-button-primary"
          >
            {isFetchingModels ? 'Fetching...' : 'Fetch Models'}
          </button>
        </div>
        {!isFetchingModels && modelsSource === 'provider' && (
          <p className="qt-text-success text-sm mt-1">
            ✓ {availableModels.length} image {availableModels.length === 1 ? 'model' : 'models'} fetched from the provider
          </p>
        )}
        {!isFetchingModels && modelsSource === 'builtin' && (
          <p className="qt-text-xs mt-1">
            {modelsFetchError
              ? `Couldn't fetch from the provider (${modelsFetchError}) — showing the plugin's built-in list.`
              : formData.apiKeyId || !requiresApiKey
                ? "Showing the plugin's built-in model list."
                : "Showing the plugin's built-in model list — select an API key and Fetch Models to query the provider."}
          </p>
        )}
        {validationErrors.modelName && (
          <p className="qt-text-destructive text-sm mt-1">{validationErrors.modelName}</p>
        )}
      </div>

      {/* Provider-Specific Parameters.
          A plugin that declares an image options schema gets the shared,
          model-aware renderer — the same one the connection-profile editor
          uses. The hand-written switch below is only for providers whose
          plugins have not adopted the hook yet. */}
      {optionsSchema ? (
        <ProviderOptionsPanel
          schema={optionsSchema}
          parameters={formData.parameters}
          fetchedModels={availableModels}
          modelName={formData.modelName}
          onSetParameter={handleSetParameter}
        />
      ) : (
        <ImageProfileParameters
          provider={formData.provider}
          parameters={formData.parameters}
          onChange={handleParametersChange}
        />
      )}

      {/* LoRA adapters — shown only when this provider/model declares support */}
      <LoraListEditor
        support={loraSupport}
        loras={currentLoras}
        onChange={handleLorasChange}
        hfToken={
          typeof formData.parameters?.hf_api_token === 'string'
            ? formData.parameters.hf_api_token
            : undefined
        }
      />

      {/* Default Profile Checkbox */}
      <div className="flex items-center">
        <input
          type="checkbox"
          id="isDefault"
          checked={formData.isDefault}
          onChange={e => setFormData(prev => ({ ...prev, isDefault: e.target.checked }))}
          className="qt-checkbox"
        />
        <label htmlFor="isDefault" className="ml-2 text-sm qt-text">
          Set as default profile for image generation
        </label>
      </div>

      {/* Uncensored-Compatible Checkbox */}
      <div className="flex items-center">
        <input
          type="checkbox"
          id="isDangerousCompatible"
          checked={formData.isDangerousCompatible}
          onChange={e => setFormData(prev => ({ ...prev, isDangerousCompatible: e.target.checked }))}
          className="qt-checkbox"
        />
        <label htmlFor="isDangerousCompatible" className="ml-2 text-sm qt-text">
          Uncensored-compatible (suitable for dangerous/sensitive content routing)
        </label>
      </div>

      {/* Action Buttons */}
      <div className="flex gap-2 justify-end">
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="qt-button px-4 py-2 qt-button-secondary"
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          disabled={loading}
          className="qt-button px-4 py-2 qt-button-primary"
        >
          {loading ? 'Saving...' : profile ? 'Update' : 'Create'}
        </button>
      </div>
    </form>
  )
}
