'use client'

/**
 * The image profile editor: `ProfileEditorShell` over an image draft, with
 * `ImageProfileFields` as its body. The model field lists what the provider
 * answers (with the key, or with none for a provider that needs none),
 * falling back to the plugin's built-in models. Mounted by the editor host per
 * opening (`useProfileEditor()`).
 *
 * @module components/profiles/ImageProfileEditor
 */

import { useEffect, useMemo, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useProviderModels } from '@/lib/hooks/use-provider-models'
import { queryKeys } from '@/lib/query/keys'
import type { ApiKeyRow, ImageProfileRow } from '@/lib/hooks/use-profiles'
import { ProfileEditorShell } from './ProfileEditorShell'
import { ImageProfileFields } from './ImageProfileFields'
import { useProfileDraft } from './use-profile-draft'
import { useSaveProfile } from './use-save-profile'
import { takenNamesFor } from './taken-names'
import {
  keyRequirement,
  outboundBaseUrl,
  providerRow,
  providersForKind,
  withProviderChosen,
  type ProfileProviderRow,
} from './provider-facts'

/** A provider as `GET /api/v1/providers` lists it, as far as the image editor reads one. */
export interface ImageProviderRow extends ProfileProviderRow {
  imageModels?: Array<{ id: string }>
}

interface ImageDraft {
  name: string
  provider: string
  apiKeyId: string
  baseUrl: string
  modelName: string
  parameters: Record<string, unknown>
  isDefault: boolean
  isDangerousCompatible: boolean
}

export interface ImageProfileEditorProps {
  profile: ImageProfileRow | null
  /** Provider to preselect on a new profile (a provider card's Add menu). Ignored when editing. */
  initialProvider?: string
  providers: ImageProviderRow[]
  providersLoadError?: string | null
  onRetryProviders?: () => void
  apiKeys: ApiKeyRow[]
  /** Every image profile: the names already taken. */
  profiles: ImageProfileRow[]
  onClose: () => void
  onSaved: () => void
}

/** The plugin's built-in models for a provider (its catalogue row's `imageModels`). */
function builtInModels(providers: ImageProviderRow[], provider: string): string[] {
  return (providerRow(providers, provider)?.imageModels ?? []).map((model) => model.id)
}

function openingDraft(
  profile: ImageProfileRow | null,
  initialProvider: string | undefined,
  providers: ImageProviderRow[],
  apiKeys: ApiKeyRow[],
): ImageDraft {
  if (profile) {
    return {
      name: profile.name,
      // A legacy name opens on the provider that now answers to it (GOOGLE_IMAGEN → GOOGLE).
      provider: providerRow(providers, profile.provider)?.name ?? profile.provider,
      apiKeyId: profile.apiKeyId || '',
      baseUrl: profile.baseUrl || '',
      modelName: profile.modelName || '',
      parameters: profile.parameters || {},
      isDefault: profile.isDefault || false,
      isDangerousCompatible: profile.isDangerousCompatible || false,
    }
  }
  const preset = initialProvider ? providerRow(providersForKind(providers, 'image'), initialProvider) : undefined
  const provider = initialProvider ? preset?.name ?? initialProvider : 'OPENAI'
  const blank: ImageDraft = {
    name: '',
    provider,
    apiKeyId: '',
    baseUrl: '',
    modelName: initialProvider ? builtInModels(providers, provider)[0] ?? '' : 'dall-e-3',
    parameters: {},
    isDefault: false,
    isDangerousCompatible: false,
  }
  return withProviderChosen(blank, provider, { rows: providers, keys: apiKeys, fromCard: !!initialProvider })
}

export function ImageProfileEditor({
  profile,
  initialProvider,
  providers,
  providersLoadError = null,
  onRetryProviders,
  apiKeys,
  profiles,
  onClose,
  onSaved,
}: ImageProfileEditorProps) {
  const [opening] = useState(() => openingDraft(profile, initialProvider, providers, apiKeys))
  const { formData, setField, setFormData, dirty } = useProfileDraft<ImageDraft>(opening)
  const saveOp = useSaveProfile('image')
  const queryClient = useQueryClient()
  const editing = !!profile?.id
  const takenNames = useMemo(() => takenNamesFor(profiles, profile?.id), [profiles, profile?.id])

  const provider = providerRow(providers, formData.provider)?.name ?? formData.provider
  const requirement = keyRequirement(providerRow(providers, formData.provider))
  const baseUrl = outboundBaseUrl(formData.provider, formData.baseUrl, providers)

  // The provider's image models (or its plugin's built-in list), through the
  // provider door, whenever the provider, key or address changes; Fetch
  // Models asks again. A list the request could not get falls back to the
  // plugin's built-in models.
  const modelsQuery = useProviderModels('image', {
    provider,
    apiKeyId: formData.apiKeyId || undefined,
    baseUrl: baseUrl || undefined,
  })
  const isFetchingModels = modelsQuery.isFetching
  const fallbackModels = builtInModels(providers, formData.provider)
  const availableModels: string[] = modelsQuery.data
    ? modelsQuery.data.models ?? fallbackModels
    : modelsQuery.isError
      ? fallbackModels
      : []
  const modelsSource: 'provider' | 'builtin' | null = modelsQuery.data
    ? modelsQuery.data.source === 'provider'
      ? 'provider'
      : 'builtin'
    : modelsQuery.isError
      ? 'builtin'
      : null
  const modelsFetchError = modelsQuery.data?.fetchError || null
  const liveModelsData = modelsQuery.data?.source === 'provider' ? modelsQuery.data : null
  useEffect(() => {
    if (!liveModelsData) return
    // A plugin may build its options schema from a catalog it can only load
    // with an API key, so the first schema fetch on a cold cache gets the
    // generic answer; ask again now that catalog exists.
    void queryClient.invalidateQueries({ queryKey: queryKeys.imageProfiles.all })
  }, [liveModelsData, queryClient])

  // The picker lists the provider's answer, else the built-in list, and
  // always the saved model, even when the list omits it.
  const listed = availableModels.length > 0 ? availableModels : fallbackModels
  const pickerModels =
    formData.modelName && !listed.includes(formData.modelName) ? [formData.modelName, ...listed] : listed
  const keyChosenOrNotNeeded = !!formData.apiKeyId || requirement !== 'required'

  // A provider change starts the profile afresh on that provider: its first
  // built-in model, no key but its only one, no options.
  const handleProviderChange = (next: string) => {
    setFormData((prev) =>
      withProviderChosen(
        { ...prev, modelName: builtInModels(providers, next)[0] || '', apiKeyId: '', parameters: {} },
        next,
        { rows: providers, keys: apiKeys },
      ),
    )
  }

  const handleSave = async () => {
    const result = await saveOp.save(profile?.id ?? null, { ...formData, baseUrl })
    if (result) {
      onSaved()
      onClose()
    }
  }

  return (
    <ProfileEditorShell
      kind="image"
      editing={editing}
      draft={formData}
      dirty={dirty}
      onSharedChange={setField}
      onProviderChange={handleProviderChange}
      providers={providers}
      providersLoadError={providersLoadError}
      onRetryProviders={onRetryProviders}
      apiKeys={apiKeys}
      takenNames={takenNames}
      enforceKey
      model={{
        models: pickerModels,
        placeholder: 'e.g., dall-e-3',
        loading: isFetchingModels,
        fetch: {
          label: 'Fetch Models',
          busyLabel: 'Fetching...',
          busy: isFetchingModels,
          disabled: !keyChosenOrNotNeeded || isFetchingModels,
          title: keyChosenOrNotNeeded ? 'Query the provider for its image models' : 'Select an API key first',
          onClick: () => void modelsQuery.refetch(),
        },
        status: (
          <>
            {!isFetchingModels && modelsSource === 'provider' && (
              <p className="qt-text-success qt-text-small mt-1">
                ✓ {availableModels.length} image {availableModels.length === 1 ? 'model' : 'models'} fetched from the provider
              </p>
            )}
            {!isFetchingModels && modelsSource === 'builtin' && (
              <p className="qt-text-xs mt-1">
                {modelsFetchError
                  ? `Couldn't fetch from the provider (${modelsFetchError}) — showing the plugin's built-in list.`
                  : keyChosenOrNotNeeded
                    ? "Showing the plugin's built-in model list."
                    : "Showing the plugin's built-in model list — select an API key and Fetch Models to query the provider."}
              </p>
            )}
          </>
        ),
        onChange: (modelName) => setField('modelName', modelName),
      }}
      test={{
        input: { provider, apiKeyId: formData.apiKeyId || undefined, baseUrl: baseUrl || undefined },
        disabled: !keyChosenOrNotNeeded,
        title: keyChosenOrNotNeeded ? 'Ask the provider whether it answers' : 'Select an API key first',
      }}
      canSave={!!formData.provider && formData.modelName.trim().length > 0}
      saving={saveOp.saving}
      saveError={saveOp.error}
      onSubmit={() => void handleSave()}
      onClose={onClose}
    >
      <ImageProfileFields
        provider={provider}
        draftProvider={formData.provider}
        modelName={formData.modelName}
        parameters={formData.parameters}
        isDangerousCompatible={formData.isDangerousCompatible}
        availableModels={availableModels}
        onParametersChange={(parameters) => setField('parameters', parameters)}
        onDangerousCompatibleChange={(value) => setField('isDangerousCompatible', value)}
      />
    </ProfileEditorShell>
  )
}
