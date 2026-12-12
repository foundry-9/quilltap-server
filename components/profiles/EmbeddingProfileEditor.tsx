'use client'

/**
 * The embedding profile editor: `ProfileEditorShell` over an embedding draft,
 * with `EmbeddingProfileFields` as its body. The model field lists the
 * plugin's declared models for the chosen provider, and a provider with its
 * own server (Ollama, llama.cpp) can be asked for the models it has
 * installed. A save that makes this the default has already queued the
 * re-embedding on the server (create and update alike); the editor says so
 * and refreshes the queue badges, and never queues a second one (#258).
 * Mounted by the editor host per opening (`useProfileEditor()`).
 *
 * @module components/profiles/EmbeddingProfileEditor
 */

import { useMemo, useState } from 'react'
import { useFetchProviderModels, useProviderModels } from '@/lib/hooks/use-provider-models'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { notifyQueueChange } from '@/components/layout/queue-status-badges'
import { showInfoToast } from '@/lib/toast'
import type { ApiKeyRow } from '@/lib/hooks/use-profiles'
import type { EmbeddingModel, EmbeddingProfile, EmbeddingProfileFormData } from '@/components/settings/embedding-profiles/types'
import { ProfileEditorShell } from './ProfileEditorShell'
import { EmbeddingProfileFields } from './EmbeddingProfileFields'
import { useProfileDraft } from './use-profile-draft'
import { useSaveProfile } from './use-save-profile'
import { takenNamesFor } from './taken-names'
import {
  keyRequirement,
  outboundBaseUrl,
  providerRow,
  providersForKind,
  takesBaseUrl,
  withProviderChosen,
  type ProfileProviderRow,
} from './provider-facts'

const NO_MODELS: EmbeddingModel[] = []

/** The built-in TF-IDF embedder: no model to choose, no vector size to set. */
const BUILTIN_PROVIDER = 'BUILTIN'
const BUILTIN_MODEL = 'tfidf-bm25-v1'

export interface EmbeddingProfileEditorProps {
  profile: EmbeddingProfile | null
  /** Provider to preselect on a new profile, honoured only when it provides embeddings. Ignored when editing. */
  initialProvider?: string
  providers: ProfileProviderRow[]
  providersLoadError?: string | null
  onRetryProviders?: () => void
  apiKeys: ApiKeyRow[]
  /** Every embedding profile: the names already taken. */
  profiles: EmbeddingProfile[]
  onClose: () => void
  onSaved: () => void
}

function openingDraft(
  profile: EmbeddingProfile | null,
  initialProvider: string | undefined,
  providers: ProfileProviderRow[],
  apiKeys: ApiKeyRow[],
): EmbeddingProfileFormData {
  if (profile) {
    return {
      name: profile.name || '',
      provider: profile.provider,
      apiKeyId: profile.apiKeyId || '',
      baseUrl: profile.baseUrl || '',
      modelName: profile.modelName || '',
      dimensions: profile.dimensions?.toString() || '',
      isDefault: profile.isDefault || false,
    }
  }
  const choices = providersForKind(providers, 'embedding')
  const preset = initialProvider ? choices.find((p) => p.name === initialProvider)?.name : undefined
  const provider = preset || choices[0]?.name || BUILTIN_PROVIDER
  const blank: EmbeddingProfileFormData = {
    name: '',
    provider,
    apiKeyId: '',
    baseUrl: '',
    modelName: '',
    dimensions: '',
    isDefault: false,
  }
  return withProviderChosen(blank, provider, { rows: providers, keys: apiKeys, fromCard: !!preset })
}

/** A line about a model: its name where it differs from its id, its size, its description. */
function describeModel(model: EmbeddingModel | undefined): string | null {
  if (!model) return null
  const parts = [
    model.name && model.name !== model.id ? model.name : null,
    model.dimensions ? `${model.dimensions} dimensions` : null,
    model.description || null,
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' — ') : null
}

export function EmbeddingProfileEditor({
  profile,
  initialProvider,
  providers,
  providersLoadError = null,
  onRetryProviders,
  apiKeys,
  profiles,
  onClose,
  onSaved,
}: EmbeddingProfileEditorProps) {
  const [opening] = useState(() => openingDraft(profile, initialProvider, providers, apiKeys))
  const { formData, setField, setFormData, dirty } = useProfileDraft<EmbeddingProfileFormData>(opening)
  const saveOp = useSaveProfile<{ id: string; reembeddingTriggered?: boolean }>('embedding')
  const editing = !!profile?.id
  const takenNames = useMemo(() => takenNamesFor(profiles, profile?.id), [profiles, profile?.id])

  const [fetchedModels, setFetchedModels] = useState<EmbeddingModel[]>([])
  // The provider the fetched list belongs to, so it is never offered for another
  const [fetchedModelsProvider, setFetchedModelsProvider] = useState<string | null>(null)
  const [fetchingModels, setFetchingModels] = useState(false)
  const [fetchModelsError, setFetchModelsError] = useState<string | null>(null)

  const row = providerRow(providers, formData.provider)
  const isBuiltin = formData.provider === BUILTIN_PROVIDER
  const requirement = keyRequirement(row)
  // Ollama-style providers with an address can be asked what they have installed.
  const canFetchModels = takesBaseUrl(row)
  const baseUrl = outboundBaseUrl(formData.provider, formData.baseUrl, providers)

  // The plugin's declared models for the chosen provider, through the
  // provider door (the built-in embedder has none to choose from).
  const declaredModelsQuery = useProviderModels(
    'embedding',
    formData.provider && !isBuiltin ? { provider: formData.provider, source: 'builtin' } : null,
  )
  const staticModels = (declaredModelsQuery.data?.modelsWithInfo ?? NO_MODELS) as EmbeddingModel[]
  const fetchProviderModels = useFetchProviderModels('embedding')

  // Fetched models first (they are installed), then the declared ones not among them.
  const fetchedForProvider = fetchedModelsProvider === formData.provider ? fetchedModels : []
  const currentModels =
    fetchedForProvider.length > 0
      ? [...fetchedForProvider, ...staticModels.filter((s) => !fetchedForProvider.some((f) => f.id === s.id))]
      : staticModels

  const handleModelSelect = (modelId: string) => {
    // The vector size follows the model when the list knows it.
    const known = staticModels.find((m) => m.id === modelId) ?? fetchedModels.find((m) => m.id === modelId)
    setFormData((prev) => ({
      ...prev,
      modelName: modelId,
      ...(known?.dimensions ? { dimensions: known.dimensions.toString() } : {}),
    }))
  }

  // A provider change starts the model afresh: no key but its only one, no
  // model, no vector size, and no list fetched from the last provider.
  const handleProviderChange = (next: string) => {
    setFormData((prev) =>
      withProviderChosen({ ...prev, apiKeyId: '', modelName: '', dimensions: '' }, next, {
        rows: providers,
        keys: apiKeys,
      }),
    )
    setFetchedModels([])
    setFetchedModelsProvider(null)
    setFetchModelsError(null)
  }

  const handleFetchModels = async () => {
    setFetchingModels(true)
    setFetchModelsError(null)
    const provider = formData.provider
    try {
      // The models the provider has installed, asked of the provider alone.
      const result = await fetchProviderModels({
        provider,
        apiKeyId: formData.apiKeyId || undefined,
        baseUrl: baseUrl || undefined,
        source: 'provider',
      })
      setFetchedModels(result.modelsWithInfo as EmbeddingModel[])
      setFetchedModelsProvider(provider)
    } catch (err) {
      setFetchModelsError(apiErrorMessage(err, 'Models could not be fetched'))
    } finally {
      setFetchingModels(false)
    }
  }

  const dimensions = formData.dimensions ? parseInt(formData.dimensions, 10) : null

  const handleSave = async () => {
    // Whether this save newly makes the profile the default
    const isNewlyDefault = !profile?.isDefault && formData.isDefault
    const result = await saveOp.save(profile?.id ?? null, {
      name: formData.name,
      provider: formData.provider,
      // `null`, never `undefined`: JSON drops an undefined key, and an absent
      // key on an edit means "leave it" — so a cleared field must be sent as
      // null to be cleared.
      apiKeyId: formData.apiKeyId || null,
      baseUrl: baseUrl || null,
      modelName: isBuiltin ? BUILTIN_MODEL : formData.modelName,
      dimensions,
      isDefault: formData.isDefault,
    })
    if (!result) return
    onSaved()
    // A save that makes this the default has already queued the re-embed on
    // the server. Say so and refresh the queue badges; never queue a second
    // one from here (#258).
    if (isNewlyDefault || result.data?.reembeddingTriggered) {
      notifyQueueChange()
      showInfoToast(
        'Re-embedding has begun with the new default profile. Help documentation goes first, then memories and conversations; the Emb badge in the header shows its progress.',
      )
    }
    onClose()
  }

  const modelChosenOrNotNeeded = isBuiltin || formData.modelName.trim().length > 0
  const keyChosenOrNotNeeded = !!formData.apiKeyId || requirement !== 'required'

  return (
    <ProfileEditorShell
      kind="embedding"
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
      providerNote={
        row?.description ? <p className="mt-1 qt-text-xs qt-text-warning">{row.description}</p> : null
      }
      model={
        isBuiltin
          ? null
          : {
              models: currentModels.map((m) => m.id),
              placeholder: canFetchModels ? 'nomic-embed-text' : 'text-embedding-3-small',
              describe: (modelId) => describeModel(currentModels.find((m) => m.id === modelId)),
              fetch: canFetchModels
                ? {
                    label: 'Fetch Installed Models',
                    busyLabel: 'Fetching...',
                    busy: fetchingModels,
                    disabled: fetchingModels,
                    onClick: () => void handleFetchModels(),
                  }
                : undefined,
              error: fetchModelsError,
              onChange: handleModelSelect,
            }
      }
      test={{
        input: {
          provider: formData.provider,
          apiKeyId: formData.apiKeyId || undefined,
          baseUrl: baseUrl || undefined,
          modelName: isBuiltin ? undefined : formData.modelName || undefined,
          dimensions,
        },
        disabled: !modelChosenOrNotNeeded || !keyChosenOrNotNeeded,
        title: !keyChosenOrNotNeeded
          ? 'Select an API key first'
          : !modelChosenOrNotNeeded
            ? 'Choose a model first'
            : 'Embed a line of text to see whether the provider answers',
      }}
      canSave={modelChosenOrNotNeeded}
      saving={saveOp.saving}
      saveError={saveOp.error}
      onSubmit={() => void handleSave()}
      onClose={onClose}
    >
      {!isBuiltin && (
        <EmbeddingProfileFields
          dimensions={formData.dimensions}
          onDimensionsChange={(value) => setField('dimensions', value)}
        />
      )}
    </ProfileEditorShell>
  )
}
