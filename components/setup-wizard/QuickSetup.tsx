'use client'

/**
 * Quick Setup — the express alternative to the first-run tour. One page takes
 * a name, one or more API keys (typed, or imported from a Quilltap key file)
 * and a chat model; Finish then creates the operator's profile, the default
 * chat profile and the memory-search profile, starts the embedding jobs and
 * hands over to the home page. Everything it leaves out — a Manual background
 * model, pictures, a provider that needs an address — is the full wizard's.
 *
 * @module components/setup-wizard/QuickSetup
 */

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Icon } from '@/components/ui/icon'
import { ModelSelector } from '@/components/settings/model-selector'
import type { ProviderInfo } from './useProviderWizardState'
import {
  createApiKey,
  fetchEmbeddingModels,
  fetchModels,
  fetchProviders,
  importApiKeyFile,
  listApiKeys,
  loadExistingConfig,
  startBuiltinEmbeddingJobs,
  testConnection,
  updateApiKeyValue,
} from './wizard-api'
import { planKeyValidation } from './key-validation'
import { existingProfilesFrom, saveStackConfiguration } from './save-configuration'
import { ARCHETYPES, DEFAULT_ARCHETYPE_ID, createUserProfile, hasUserCharacter } from './user-profile'
import {
  BUILTIN_EMBEDDING_VALUE,
  defaultEmbeddingValue,
  embeddingOptionsFor,
  firstActiveKeyByProvider,
  quickSetupProviders,
  type EmbeddingOption,
} from './quick-setup-plan'
import { ProviderTile } from './ProviderTile'
import { FirstRunStep, type FirstRunStepNumber } from './FirstRunStep'

interface QuickSetupProps {
  /** Called once everything is saved and the embedding jobs are under way. */
  onComplete: () => void
  /** First run's step line ("Step 3 of 3"); the `/setup/quick` page passes it. */
  firstRunStep?: FirstRunStepNumber
}

/** A key this page stored, and the text that was checked to store it. */
interface CheckedKey {
  apiKeyId: string
  key: string
  /** The key was already stored (same provider and value) and this page reused it (#646). */
  reused: boolean
}

const errorText = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback

export function QuickSetup({ onComplete, firstRunStep }: QuickSetupProps) {
  const id = useId()
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  // What the instance holds
  const [providers, setProviders] = useState<ProviderInfo[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  /** Null until known; a name is asked for only when no profile exists yet. */
  const [needsName, setNeedsName] = useState<boolean | null>(null)
  /** The stored key each provider's profiles will use. */
  const [storedKeys, setStoredKeys] = useState<Record<string, string>>({})

  // Name
  const [name, setName] = useState('')

  // Typed keys
  const [keyInputs, setKeyInputs] = useState<Record<string, string>>({})
  const [checkedKeys, setCheckedKeys] = useState<Record<string, CheckedKey>>({})
  const [keyErrors, setKeyErrors] = useState<Record<string, string>>({})
  const [checking, setChecking] = useState(false)

  // Imported keys
  const [importFile, setImportFile] = useState<{ name: string; data: unknown } | null>(null)
  const [importPassphrase, setImportPassphrase] = useState('')
  const [importing, setImporting] = useState(false)
  const [importNote, setImportNote] = useState<string | null>(null)
  const [importError, setImportError] = useState<string | null>(null)

  // Chat model
  const [chatProviderId, setChatProviderId] = useState('')
  const [chatModel, setChatModel] = useState('')
  const [models, setModels] = useState<Record<string, string[]>>({})
  const [modelsLoading, setModelsLoading] = useState<Record<string, boolean>>({})
  const [modelErrors, setModelErrors] = useState<Record<string, string>>({})

  // Memory search
  const [embeddingOptions, setEmbeddingOptions] = useState<Record<string, EmbeddingOption[]>>({})
  const [embeddingChoice, setEmbeddingChoice] = useState<string | null>(null)

  // Finish
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  // ------------------------------------------------------------------
  // Load
  // ------------------------------------------------------------------

  const refreshStoredKeys = useCallback(async () => {
    setStoredKeys(firstActiveKeyByProvider(await listApiKeys()))
  }, [])

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      const [providerList, hasProfile] = await Promise.all([fetchProviders(), hasUserCharacter()])
      await refreshStoredKeys()
      setProviders(providerList)
      setNeedsName(!hasProfile)
    } catch (err) {
      console.error('[QuickSetup] Failed to load', err)
      setLoadError(errorText(err, 'The establishment could not be reached.'))
    }
  }, [refreshStoredKeys])

  useEffect(() => {
    load()
  }, [load])

  const keyProviders = useMemo(() => quickSetupProviders(providers ?? []), [providers])
  const chatProviders = useMemo(
    () => keyProviders.filter((p) => p.capabilities.chat && storedKeys[p.id]),
    [keyProviders, storedKeys]
  )
  // The chat provider in force: the one picked, while it still has a key
  const chatProvider = chatProviders.find((p) => p.id === chatProviderId) ?? chatProviders[0]
  const activeChatProviderId = chatProvider?.id ?? ''
  const activeChatKeyId = activeChatProviderId ? storedKeys[activeChatProviderId] : undefined

  // ------------------------------------------------------------------
  // Chat models: fetched for the provider in force
  // ------------------------------------------------------------------

  const loadModels = useCallback(async (providerId: string, apiKeyId: string) => {
    setModelsLoading((prev) => ({ ...prev, [providerId]: true }))
    setModelErrors(({ [providerId]: _cleared, ...rest }) => rest)
    try {
      const fetched = await fetchModels(providerId, apiKeyId)
      setModels((prev) => ({ ...prev, [providerId]: fetched }))
    } catch (err) {
      setModelErrors((prev) => ({ ...prev, [providerId]: errorText(err, 'Failed to fetch models') }))
    } finally {
      setModelsLoading((prev) => ({ ...prev, [providerId]: false }))
    }
  }, [])

  useEffect(() => {
    if (!activeChatProviderId || !activeChatKeyId) return
    loadModels(activeChatProviderId, activeChatKeyId)
  }, [activeChatProviderId, activeChatKeyId, loadModels])

  // ------------------------------------------------------------------
  // Memory-search options: every embedding model of a provider with a key
  // ------------------------------------------------------------------

  const embeddingProviderIds = keyProviders
    .filter((p) => p.capabilities.embeddings && storedKeys[p.id])
    .map((p) => p.id)
    .join(',')

  useEffect(() => {
    let cancelled = false
    const wanted = keyProviders.filter((p) => embeddingProviderIds.split(',').includes(p.id))
    Promise.all(
      wanted.map(async (provider) => {
        try {
          return [provider.id, embeddingOptionsFor(provider, await fetchEmbeddingModels(provider.id))] as const
        } catch {
          // A provider the embedding list does not know offers nothing here
          return [provider.id, [] as EmbeddingOption[]] as const
        }
      })
    ).then((entries) => {
      if (!cancelled) setEmbeddingOptions(Object.fromEntries(entries))
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the id list; keyProviders is rebuilt when providers load and is read, not tracked
  }, [embeddingProviderIds])

  const allEmbeddingOptions = useMemo(
    () => keyProviders.flatMap((p) => embeddingOptions[p.id] ?? []),
    [keyProviders, embeddingOptions]
  )
  // Until the operator chooses, the page's own pick; a choice whose provider
  // lost its key falls back to it too.
  const embeddingValue =
    embeddingChoice !== null &&
    (embeddingChoice === BUILTIN_EMBEDDING_VALUE || allEmbeddingOptions.some((o) => o.value === embeddingChoice))
      ? embeddingChoice
      : defaultEmbeddingValue(allEmbeddingOptions)

  // ------------------------------------------------------------------
  // Keys: typed
  // ------------------------------------------------------------------

  /** Providers whose field holds a key that has not been checked as typed. */
  const uncheckedProviders = keyProviders.filter((p) => {
    const typed = (keyInputs[p.id] ?? '').trim()
    return typed !== '' && checkedKeys[p.id]?.key !== typed
  })

  const handleCheckKeys = useCallback(async () => {
    setChecking(true)
    const errors: Record<string, string> = {}
    for (const provider of uncheckedProviders) {
      const earlier = checkedKeys[provider.id]
      const plan = planKeyValidation({
        requiresKey: true,
        key: keyInputs[provider.id] ?? '',
        apiKeyId: earlier?.apiKeyId ?? null,
        // Only a key this page stored may be replaced; an imported or reused one never is
        storedByWizard: !!earlier && !earlier.reused,
      })
      if (plan.kind !== 'new') continue
      try {
        // Test first; nothing is stored unless the provider accepts the key.
        const result = await testConnection({ provider: provider.id, apiKey: plan.key })
        if (!result.valid) {
          errors[provider.id] = result.error || 'The provider did not accept this key.'
          continue
        }
        let apiKeyId = plan.replaceId
        let reused = false
        if (apiKeyId) {
          await updateApiKeyValue(apiKeyId, plan.key)
        } else {
          // A key already stored with this value is reused, not stored twice (#646).
          const created = await createApiKey(provider.id, `${provider.displayName} (Quick Setup)`, plan.key)
          apiKeyId = created.id
          reused = created.reused
        }
        const stored: CheckedKey = { apiKeyId, key: plan.key, reused }
        setCheckedKeys((prev) => ({ ...prev, [provider.id]: stored }))
        setStoredKeys((prev) => ({ ...prev, [provider.id]: stored.apiKeyId }))
      } catch (err) {
        errors[provider.id] = errorText(err, 'The key could not be checked.')
      }
    }
    setKeyErrors(errors)
    setChecking(false)
  }, [uncheckedProviders, checkedKeys, keyInputs])

  // ------------------------------------------------------------------
  // Keys: imported
  // ------------------------------------------------------------------

  const handleFileSelect = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    setImportNote(null)
    setImportError(null)
    if (!file) {
      setImportFile(null)
      return
    }
    try {
      const data = JSON.parse(await file.text())
      if (data?.format !== 'quilltap-apikeys') throw new Error('wrong format')
      setImportFile({ name: file.name, data })
    } catch {
      setImportFile(null)
      setImportError('That is not a Quilltap API-key export file.')
    }
  }, [])

  const handleImport = useCallback(async () => {
    if (!importFile || !importPassphrase) return
    setImporting(true)
    setImportNote(null)
    setImportError(null)
    try {
      const result = await importApiKeyFile(importFile.data, importPassphrase)
      await refreshStoredKeys()
      const parts = [`${result.imported} ${result.imported === 1 ? 'key' : 'keys'} brought aboard`]
      if (result.skipped > 0) parts.push(`${result.skipped} already on file`)
      setImportNote(`${parts.join(', ')}.`)
      if (result.errors.length > 0) setImportError(result.errors.join(' '))
      setImportFile(null)
      setImportPassphrase('')
      if (fileInputRef.current) fileInputRef.current.value = ''
    } catch (err) {
      setImportError(errorText(err, 'The key file could not be imported.'))
    } finally {
      setImporting(false)
    }
  }, [importFile, importPassphrase, refreshStoredKeys])

  // ------------------------------------------------------------------
  // Finish
  // ------------------------------------------------------------------

  const trimmedName = name.trim()
  const chatModels = models[activeChatProviderId] ?? []
  // A model picked for one provider is not a choice for another
  const activeChatModel = chatModels.includes(chatModel) ? chatModel : ''
  const canFinish =
    !saving &&
    !checking &&
    needsName !== null &&
    (!needsName || trimmedName !== '') &&
    uncheckedProviders.length === 0 &&
    !!activeChatProviderId &&
    !!activeChatModel

  const handleFinish = useCallback(async () => {
    if (!canFinish) return
    setSaving(true)
    setSaveError(null)
    try {
      if (needsName) {
        const archetype = ARCHETYPES.find((a) => a.id === DEFAULT_ARCHETYPE_ID) ?? ARCHETYPES[0]
        await createUserProfile(trimmedName, archetype)
        // A retry after a later failure must not make a second profile
        setNeedsName(false)
      }

      // Whatever an earlier, interrupted attempt already created is kept or
      // updated rather than created again under a taken name.
      const existing = await loadExistingConfig()
      const embedding = allEmbeddingOptions.find((o) => o.value === embeddingValue)?.config ?? null

      await saveStackConfiguration({
        providerDisplayName: (providerId) =>
          providers?.find((p) => p.id === providerId)?.displayName || providerId,
        apiKeyIds: storedKeys,
        baseUrls: {},
        chatConfig: { provider: activeChatProviderId, model: activeChatModel },
        cheapConfig: { strategy: 'PROVIDER_CHEAPEST' },
        embeddingConfig: embedding,
        imageConfig: null,
        ...existingProfilesFrom(existing),
      })

      // A new default embedding profile starts its own jobs when it is saved.
      // Built-in was made the default at first run, so its jobs are started
      // here. Best-effort: the instance works, and embeds later, without it.
      if (!embedding) {
        const builtin = existing.embeddingProfiles.find((p) => p.provider === 'BUILTIN' && p.isDefault)
        if (builtin) {
          await startBuiltinEmbeddingJobs(builtin.id).catch((err) => {
            console.error('[QuickSetup] Could not start the embedding jobs', err)
          })
        }
      }

      onComplete()
    } catch (err) {
      console.error('[QuickSetup] Failed to finish', err)
      setSaveError(errorText(err, 'The arrangements could not be saved.'))
      setSaving(false)
    }
  }, [
    canFinish,
    needsName,
    trimmedName,
    allEmbeddingOptions,
    embeddingValue,
    providers,
    storedKeys,
    activeChatProviderId,
    activeChatModel,
    onComplete,
  ])

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------

  if (loadError) {
    return (
      <div className="qt-auth-page flex items-center justify-center min-h-screen p-4">
        <div className="qt-card max-w-lg w-full p-6 space-y-4" role="alert">
          <h1 className="qt-heading-2">The Express Is Delayed</h1>
          <p className="qt-alert qt-alert-error text-sm">{loadError}</p>
          <button type="button" onClick={load} className="qt-button qt-button-primary w-full py-2">
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (providers === null || needsName === null) {
    return (
      <div className="qt-auth-page flex items-center justify-center min-h-screen">
        <div className="qt-spinner" role="status">
          <span className="sr-only">Loading</span>
        </div>
      </div>
    )
  }

  const busy = saving || checking || importing
  const hasAnyKey = Object.keys(storedKeys).length > 0
  const modelsBusy = !!modelsLoading[activeChatProviderId]
  const modelError = modelErrors[activeChatProviderId]

  return (
    <div className="qt-auth-page flex items-center justify-center min-h-screen p-4">
      <div className="qt-card max-w-2xl w-full p-6 space-y-8">
        <div>
          {firstRunStep && <FirstRunStep step={firstRunStep} />}
          <h1 className="qt-heading-2">The Express Route</h1>
          <p className="qt-text-muted mt-1">
            For those with a train to catch: a name, a key and a model, and the house sees to the
            rest. Everything arranged here may be rearranged at leisure in The Foundry.
          </p>
        </div>

        {/* Name */}
        {needsName && (
          <section className="space-y-2">
            <label htmlFor={`${id}-name`} className="qt-text-label block">
              What should we call you?
            </label>
            <input
              id={`${id}-name`}
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Enter your name"
              className="qt-input w-full p-2"
              disabled={saving}
              autoFocus
            />
            <p className="qt-text-xs qt-text-muted">
              Your characters will know you by it. Avatar and particulars can follow later, in Aurora.
            </p>
          </section>
        )}

        {/* Keys */}
        <section className="space-y-4">
          <div>
            <h2 className="font-semibold text-lg">Your Credentials</h2>
            <p className="qt-text-small qt-text-muted mt-1">
              One API key from a provider that can chat is all the house requires. Bring a key
              file from another Quilltap, type your keys in, or both.
            </p>
          </div>

          {/* Import */}
          <div className="qt-card p-4 space-y-3">
            <p id={`${id}-import-heading`} className="qt-text-label">Import a Quilltap key file</p>
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex-1 min-w-[12rem]">
                <label htmlFor={`${id}-import-file`} className="qt-text-xs qt-text-muted block mb-1">
                  Key file
                </label>
                <input
                  id={`${id}-import-file`}
                  ref={fileInputRef}
                  type="file"
                  accept=".json,application/json"
                  onChange={handleFileSelect}
                  className="qt-input w-full p-2"
                  disabled={busy}
                />
              </div>
              <div className="flex-1 min-w-[12rem]">
                <label htmlFor={`${id}-import-passphrase`} className="qt-text-xs qt-text-muted block mb-1">
                  The file&apos;s passphrase
                </label>
                <input
                  id={`${id}-import-passphrase`}
                  type="password"
                  value={importPassphrase}
                  onChange={(e) => setImportPassphrase(e.target.value)}
                  className="qt-input w-full p-2"
                  disabled={busy || !importFile}
                />
              </div>
              <button
                type="button"
                onClick={handleImport}
                disabled={busy || !importFile || !importPassphrase}
                className="qt-button qt-button-secondary"
              >
                {importing ? 'Importing...' : 'Import Keys'}
              </button>
            </div>
            {importNote && <p role="status" className="qt-alert qt-alert-info text-sm">{importNote}</p>}
            {importError && <p role="alert" className="qt-alert qt-alert-error text-sm">{importError}</p>}
          </div>

          {/* Typed */}
          <div className="space-y-3">
            <p className="qt-text-label">Or enter your keys</p>
            {keyProviders.map((provider) => {
              const typed = keyInputs[provider.id] ?? ''
              const onFile = !!storedKeys[provider.id]
              const pending = uncheckedProviders.some((p) => p.id === provider.id)
              const error = keyErrors[provider.id]
              return (
                <div key={provider.id}>
                  <div className="flex items-center gap-3">
                    <ProviderTile provider={provider} />
                    <label htmlFor={`${id}-key-${provider.id}`} className="w-32 flex-shrink-0 font-medium">
                      {provider.displayName}
                    </label>
                    <input
                      id={`${id}-key-${provider.id}`}
                      type="password"
                      value={typed}
                      onChange={(e) => {
                        setKeyInputs((prev) => ({ ...prev, [provider.id]: e.target.value }))
                        setKeyErrors(({ [provider.id]: _cleared, ...rest }) => rest)
                      }}
                      placeholder={onFile ? 'A key is on file' : provider.configRequirements.apiKeyLabel || 'API key'}
                      className="qt-input flex-1 min-w-0 p-2"
                      disabled={busy}
                      autoComplete="off"
                    />
                    <span className="w-5 flex-shrink-0">
                      {onFile && !pending && !error && (
                        <Icon name="check" className="w-5 h-5 qt-text-success" title="Key on file" />
                      )}
                    </span>
                  </div>
                  {error && <p role="alert" className="qt-text-xs qt-text-destructive mt-1 ml-11">{error}</p>}
                </div>
              )
            })}
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleCheckKeys}
                disabled={busy || uncheckedProviders.length === 0}
                className="qt-button qt-button-secondary"
              >
                {checking ? (
                  <span className="flex items-center gap-2">
                    <span className="qt-spinner-sm" />
                    Checking...
                  </span>
                ) : (
                  'Check Keys'
                )}
              </button>
              <span className="qt-text-xs qt-text-muted">
                Each key is tried against its provider, and kept only if it is accepted.
              </span>
            </div>
            <p className="qt-text-xs qt-text-muted">
              A provider that wants an address rather than a key — Ollama, llama.cpp, an
              OpenAI-compatible server — is a matter for{' '}
              <a href={needsName ? '/setup/profile' : '/setup/providers'} className="underline">
                the full tour
              </a>
              .
            </p>
          </div>
        </section>

        {/* Chat model */}
        <section className="space-y-3">
          <div>
            <h2 className="font-semibold text-lg">Your Conversationalist</h2>
            <p className="qt-text-small qt-text-muted mt-1">
              The model your characters shall speak through. Background chores go to the same
              provider&apos;s most economical model, without your having to ask.
            </p>
          </div>
          {chatProviders.length === 0 ? (
            <p className="qt-text-small qt-text-muted">
              {hasAnyKey
                ? 'None of the keys on file belongs to a provider that can chat. One more key, if you please.'
                : 'The models make their entrance once a key is on file.'}
            </p>
          ) : (
            <>
              {chatProviders.length > 1 && (
                <div>
                  <label htmlFor={`${id}-chat-provider`} className="qt-text-label block mb-1">
                    Provider
                  </label>
                  <select
                    id={`${id}-chat-provider`}
                    value={activeChatProviderId}
                    onChange={(e) => {
                      setChatProviderId(e.target.value)
                      setChatModel('')
                    }}
                    className="qt-select"
                    disabled={busy}
                  >
                    {chatProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.displayName}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {modelsBusy ? (
                <div className="flex items-center gap-2 py-2" role="status">
                  <span className="qt-spinner qt-spinner-sm" />
                  <span className="qt-text-muted qt-text-small">Fetching models...</span>
                </div>
              ) : modelError ? (
                <div className="space-y-2">
                  <div role="alert" className="qt-alert qt-alert-error">{modelError}</div>
                  <button
                    type="button"
                    onClick={() => activeChatKeyId && loadModels(activeChatProviderId, activeChatKeyId)}
                    className="qt-button qt-button-secondary qt-text-small"
                  >
                    Retry
                  </button>
                </div>
              ) : (
                <ModelSelector
                  models={chatModels}
                  value={activeChatModel}
                  onChange={setChatModel}
                  placeholder="Select or search a model"
                  label={`${chatProvider?.displayName ?? ''} chat model`}
                  disabled={busy || chatModels.length === 0}
                />
              )}
            </>
          )}
        </section>

        {/* Memory search */}
        {chatProviders.length > 0 && (
          <section className="space-y-2">
            <label htmlFor={`${id}-embedding`} className="font-semibold text-lg block">
              The Memory Engine
            </label>
            <p className="qt-text-small qt-text-muted">
              What files your characters&apos; memories so the right one may be found again. The
              filing begins the moment you finish, and carries on behind the scenes.
            </p>
            <select
              id={`${id}-embedding`}
              value={embeddingValue}
              onChange={(e) => setEmbeddingChoice(e.target.value)}
              className="qt-select"
              disabled={busy}
            >
              {allEmbeddingOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
              <option value={BUILTIN_EMBEDDING_VALUE}>Built-in (TF-IDF) — free, matches by shared words</option>
            </select>
          </section>
        )}

        {saveError && <p role="alert" className="qt-alert qt-alert-error text-sm">{saveError}</p>}

        <div className="space-y-2">
          <button
            type="button"
            onClick={handleFinish}
            disabled={!canFinish}
            className="qt-button qt-button-primary w-full py-2"
          >
            {saving ? 'Making the arrangements...' : 'Finish and Enter Quilltap'}
          </button>
          {uncheckedProviders.length > 0 && !checking && (
            <p className="qt-text-xs qt-text-muted text-center">
              A key has been typed but not yet checked. Check Keys first, or clear the field.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
