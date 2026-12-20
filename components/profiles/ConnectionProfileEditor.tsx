'use client'

/**
 * The connection profile editor: `ProfileEditorShell` driven by the
 * connection form (`useProfileForm`), with `ConnectionProfileFields` as its
 * body. Mounted by the editor host per opening (`useProfileEditor()`), so
 * every opening starts clean (#294).
 *
 * @module components/profiles/ConnectionProfileEditor
 */

import { useCallback, useMemo, useState } from 'react'
import { TagEditor } from '@/components/tags/tag-editor'
import { useProviderModels } from '@/lib/hooks/use-provider-models'
import { attachmentMimeTypes, describeNonImageAttachments } from '@/lib/llm/attachment-support'
import { providerAcceptsApiKey } from '@/lib/llm/api-key-support'
import { refusesAssistantPrefill } from '@/lib/llm/multi-character-prefill'
import { evaluateThinkingTurn } from '@/lib/llm/thinking-turn'
import { makeUniqueProfileName } from '@/lib/profiles/names'
import { COURIER_PROVIDER_GROUP } from '@/components/settings/cards/provider-groups'
import { ModelManagerModal } from '@/components/settings/connection-profiles/ModelManagerModal'
import { profileToFormData, useProfileForm } from '@/components/settings/connection-profiles/hooks/useProfileForm'
import {
  initialFormState,
  type ApiKey,
  type ConnectionProfile,
  type ProfileFormData,
  type ProviderConfig,
} from '@/components/settings/connection-profiles/types'
import type { ModelInfo } from '@/components/settings/model-selector'
import type { AutoConfigureResult } from '@/lib/services/auto-configure.service'
import { ProfileEditorShell } from './ProfileEditorShell'
import { ConnectionProfileFields, ConnectionTestingPanel, ConnectionTransportField } from './ConnectionProfileFields'
import { providerRow, takesBaseUrl, withProviderChosen } from './provider-facts'
import { takenNamesFor } from './taken-names'

export interface ConnectionProfileEditorProps {
  /** The profile to edit; null for a new one. */
  profile: ConnectionProfile | null
  /**
   * Provider to preselect on a new profile (a provider card's Add menu),
   * applied as if picked from the select; the Courier's card opens a Courier
   * profile. Ignored when editing.
   */
  initialProvider?: string
  providers: ProviderConfig[]
  providersLoadError?: string | null
  onRetryProviders?: () => void
  apiKeys: ApiKey[]
  /** Every connection profile: the names already taken, and the understudies. */
  profiles: ConnectionProfile[]
  onClose: () => void
  /** After a save; the host refreshes the lists. */
  onSaved: () => void
}

/**
 * A new profile's seeds from its provider: tool use and image attachments
 * start as the plugin declares them (a seed, never a clamp: the boxes stay
 * editable, Bug 71).
 */
function seedNewProfile(draft: ProfileFormData, provider: string, providers: ProviderConfig[]): ProfileFormData {
  const config = providerRow(providers, provider)
  return {
    ...draft,
    allowToolUse: config?.capabilities?.toolUse ?? false,
    supportsImageUpload: attachmentMimeTypes(config?.attachmentSupport).includes('image/jpeg'),
  }
}

/** What the editor opens with: the stored profile, or a new one with its card's provider chosen. */
function openingDraft(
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

export function ConnectionProfileEditor({
  profile,
  initialProvider,
  providers,
  providersLoadError = null,
  onRetryProviders,
  apiKeys,
  profiles,
  onClose,
  onSaved,
}: ConnectionProfileEditorProps) {
  const [opening] = useState(() => openingDraft(profile, initialProvider, providers, apiKeys))
  const {
    form,
    saveOp,
    connectOp,
    fetchModelsOp,
    testMessageOp,
    autoConfigureOp,
    getProviderRequirements,
    handleConnect,
    handleFetchModels,
    handleTestMessage,
    handleAutoConfigure,
    handleSubmit,
  } = useProfileForm(providers, apiKeys, opening)
  const { formData, setField, setFormData } = form
  const editing = !!profile?.id

  const takenNames = useMemo(() => takenNamesFor(profiles, profile?.id), [profiles, profile?.id])

  // Connection probes
  const [isConnected, setIsConnected] = useState(false)
  const [connectionMessage, setConnectionMessage] = useState<string | null>(null)
  // The fetched model list
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [fetchedModelsWithInfo, setFetchedModelsWithInfo] = useState<ModelInfo[]>([])
  const [modelsMessage, setModelsMessage] = useState<string | null>(null)
  const [testMessageResult, setTestMessageResult] = useState<string | null>(null)
  const [autoConfigureMessage, setAutoConfigureMessage] = useState<string | null>(null)
  const [autoConfigureResult, setAutoConfigureResult] = useState<AutoConfigureResult | null>(null)
  const [modelManagerOpen, setModelManagerOpen] = useState(false)

  // A stored row can carry a base URL its provider does not take — every
  // profile saved before Bug 73 was fixed, and any import. Reading the
  // requirement here rather than the row's truthiness keeps the edit-time
  // model fetch off the wrong endpoint; the next save clears the row. A
  // provider the list does not know about (not loaded, or the fetch failed)
  // keeps its stored URL — absence is not evidence. The same reading for the
  // key (Bug 76): the question is whether the provider *takes* a key (Bug 81).
  const savedProvider = profile ? providerRow(providers, profile.provider) : undefined
  const savedProviderTakesBaseUrl = !savedProvider || takesBaseUrl(savedProvider)
  const savedProviderTakesApiKey = !savedProvider || providerAcceptsApiKey(savedProvider.configRequirements)

  // Fetch the models when editing, through the provider door; a failure is
  // silent here (Fetch Models shows its own).
  const editModels = useProviderModels(
    'chat',
    editing && profile
      ? {
          provider: profile.provider,
          apiKeyId: (savedProviderTakesApiKey && profile.apiKeyId) || undefined,
          baseUrl: (savedProviderTakesBaseUrl && profile.baseUrl) || undefined,
        }
      : null,
  )
  const [appliedEditModels, setAppliedEditModels] = useState<unknown>(null)
  if (editModels.data && editModels.data !== appliedEditModels) {
    setAppliedEditModels(editModels.data)
    setFetchedModels(editModels.data.models || [])
    setFetchedModelsWithInfo((editModels.data.modelsWithInfo as ModelInfo[] | undefined) || [])
    setModelsMessage(`Found ${editModels.data.models?.length || 0} models`)
  }

  const handleConnectClick = useCallback(async () => {
    const result = await handleConnect((data) => {
      setIsConnected(true)
      setConnectionMessage(data.message || 'Connection successful!')
    })
    if (!result) {
      setIsConnected(false)
      setConnectionMessage(null)
    }
  }, [handleConnect])

  const handleFetchModelsClick = useCallback(async () => {
    const result = await handleFetchModels((data) => {
      setFetchedModels(data.models || [])
      setFetchedModelsWithInfo(data.modelsWithInfo || [])
      setModelsMessage(`Found ${data.models?.length || 0} models`)
    })
    if (!result) {
      setFetchedModels([])
      setModelsMessage(null)
    }
  }, [handleFetchModels])

  const handleTestMessageClick = useCallback(async () => {
    const result = await handleTestMessage((data) => {
      setTestMessageResult(data.message || 'Test message sent successfully!')
    })
    if (!result) {
      setTestMessageResult(null)
    }
  }, [handleTestMessage])

  const handleAutoConfigureClick = useCallback(async () => {
    const result = await handleAutoConfigure((data) => {
      const suggestions = data.suggestions
      setFormData((prev) => ({
        ...prev,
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
        (prev.pseudoToolMode === 'auto' || prev.pseudoToolMode === 'native')
          ? { pseudoToolMode: 'simple-json' as const }
          : {}),
      }))
      setAutoConfigureResult(suggestions)
      setAutoConfigureMessage('Configuration applied. Here is where each figure came from:')
    })
    if (!result) {
      setAutoConfigureMessage(null)
      setAutoConfigureResult(null)
    }
  }, [handleAutoConfigure, setFormData])

  const handleSave = () => {
    void handleSubmit(profile?.id || null, () => {
      onSaved()
      onClose()
    })
  }

  const selectedModelInfo =
    formData.modelName && fetchedModelsWithInfo.length > 0
      ? fetchedModelsWithInfo.find((m) => m.id === formData.modelName) || null
      : null

  const reqs = getProviderRequirements(formData.provider)
  const isCourier = formData.transport === 'courier'
  const activeProviderConfig = providerRow(providers, formData.provider)
  const optionsSchema = activeProviderConfig?.optionsSchema ?? null

  // Eligible understudies: anyone but this profile and the Courier profiles.
  // A cycle (A names B, B names A) is deliberately allowed — chains never
  // recurse, so B's own understudy is not followed and the cycle simply stops.
  const fallbackCandidates = profiles.filter((p) => p.id !== profile?.id && p.transport !== 'courier')
  const selectedFallbackProfile = formData.fallbackProfileId
    ? profiles.find((p) => p.id === formData.fallbackProfileId) ?? null
    : null
  // A soft warning, never a block: keys can arrive later, and a provider that
  // takes none at all is perfectly ready as it stands.
  const fallbackTargetHasKey = selectedFallbackProfile
    ? !!selectedFallbackProfile.apiKeyId ||
      !providerAcceptsApiKey(providerRow(providers, selectedFallbackProfile.provider)?.configRequirements)
    : true

  // Will this profile run a thinking turn? Same evaluator the server runs, fed
  // the plugin's declared rule and the selected model's static facts (bug 85).
  const runsThinkingTurn = evaluateThinkingTurn({
    rule: activeProviderConfig?.thinkingTurnRule ?? null,
    parameters: formData.parameters,
    model: selectedModelInfo,
  })
  const modelRefusesPrefill = refusesAssistantPrefill(formData.provider, formData.modelName)

  // Schema fields marked `affects: 'modelInput'` switch the model field to
  // free text; the panel writes the parameter, so reading it keeps them in step.
  const useCustomModelDirective = formData.parameters?.useCustomModel === true

  const setParameter = useCallback(
    (key: string, value: unknown) => {
      setFormData((prev) => {
        const next = { ...prev.parameters }
        if (value === undefined) {
          delete next[key]
        } else {
          next[key] = value
        }
        return { ...prev, parameters: next }
      })
    },
    [setFormData],
  )

  // A provider change keeps the key and the address the draft holds (they
  // stay inert while the provider cannot use them, Bugs 73 and 76), fills the
  // provider's default address, and seeds a new profile's tool and vision
  // switches from the plugin.
  const handleProviderChange = (newProvider: string) => {
    setFormData((prev) =>
      withProviderChosen(editing ? prev : seedNewProfile(prev, newProvider, providers), newProvider, {
        rows: providers,
        keys: apiKeys,
      }),
    )
  }

  // A new profile with no name is named after its provider and model; a
  // second profile on the same pair is suffixed until the name is free.
  const handleModelChange = (modelName: string) => {
    setFormData((prev) => {
      const next = { ...prev, modelName }
      if (!editing && !prev.name.trim() && modelName.trim()) {
        next.name = makeUniqueProfileName(`${prev.provider}/${modelName}`, takenNames)
      }
      return next
    })
  }

  return (
    <ProfileEditorShell
      kind="connection"
      editing={editing}
      draft={formData}
      dirty={form.dirty}
      onSharedChange={setField}
      onProviderChange={handleProviderChange}
      providers={providers}
      providersLoadError={providersLoadError}
      onRetryProviders={onRetryProviders}
      apiKeys={apiKeys}
      takenNames={takenNames}
      providerBacked={!isCourier}
      model={{
        models: fetchedModels,
        modelsWithInfo: fetchedModelsWithInfo,
        freeText: useCustomModelDirective,
        suggestions: useCustomModelDirective ? fetchedModels : undefined,
        placeholder: useCustomModelDirective ? 'e.g., openai/gpt-4-turbo' : 'e.g., gpt-4',
        showFetchedCount: true,
        onChange: handleModelChange,
      }}
      test={null}
      canSave={formData.modelName.trim().length > 0}
      saving={saveOp.saving}
      saveError={saveOp.error}
      onSubmit={handleSave}
      onClose={onClose}
      lead={<ConnectionTransportField transport={formData.transport} onChange={(t) => setField('transport', t)} />}
      providerNote={
        <p className="qt-text-xs mt-1">
          Non-image attachments: {describeNonImageAttachments(attachmentMimeTypes(activeProviderConfig?.attachmentSupport))}
        </p>
      }
      testing={
        <ConnectionTestingPanel
          state={{
            connectLoading: connectOp.loading,
            connectError: connectOp.error,
            fetchModelsLoading: fetchModelsOp.loading,
            fetchModelsError: fetchModelsOp.error,
            testMessageLoading: testMessageOp.loading,
            testMessageError: testMessageOp.error,
            autoConfigureLoading: autoConfigureOp.loading,
            autoConfigureError: autoConfigureOp.error,
            isConnected,
            connectionMessage,
            modelsMessage,
            testMessageResult,
            autoConfigureMessage,
            autoConfigureResult,
          }}
          reqs={reqs}
          formData={formData}
          managesModels={!!activeProviderConfig?.managesModels}
          onConnect={() => void handleConnectClick()}
          onFetchModels={() => void handleFetchModelsClick()}
          onTestMessage={() => void handleTestMessageClick()}
          onAutoConfigure={() => void handleAutoConfigureClick()}
          onManageModels={() => setModelManagerOpen(true)}
        />
      }
      trailing={
        editing && profile ? (
          <div className="pt-4">
            <TagEditor entityType="profile" entityId={profile.id} />
          </div>
        ) : null
      }
      overlays={
        // Mounted per opening, so a refused request's alert and a half-typed
        // name do not greet the next opening (perhaps against another server).
        !isCourier && activeProviderConfig?.managesModels && modelManagerOpen ? (
          <ModelManagerModal
            isOpen={modelManagerOpen}
            onClose={() => setModelManagerOpen(false)}
            provider={formData.provider}
            providerName={activeProviderConfig.displayName}
            baseUrl={formData.baseUrl}
            apiKeyId={formData.apiKeyId || null}
            currentModel={formData.modelName}
            onUseModel={(modelId) => {
              // The Model field is a picker over the fetched list once there is
              // one, and a picker cannot show a value it does not hold. A model
              // just downloaded is not in a list fetched earlier, so add it.
              setFetchedModels((prev) => (prev.length > 0 && !prev.includes(modelId) ? [...prev, modelId] : prev))
              handleModelChange(modelId)
              setModelManagerOpen(false)
            }}
          />
        ) : null
      }
    >
      <ConnectionProfileFields
        profileId={profile?.id}
        formData={formData}
        setField={setField}
        reqs={reqs}
        selectedModelInfo={selectedModelInfo}
        maxTokensLimit={selectedModelInfo?.maxOutputTokens || 128000}
        modelRefusesPrefill={modelRefusesPrefill}
        runsThinkingTurn={runsThinkingTurn}
        fallbackCandidates={fallbackCandidates}
        selectedFallbackProfile={selectedFallbackProfile}
        fallbackTargetHasKey={fallbackTargetHasKey}
        optionsSchema={optionsSchema}
        fetchedModels={fetchedModels}
        onSetParameter={setParameter}
      />
    </ProfileEditorShell>
  )
}
