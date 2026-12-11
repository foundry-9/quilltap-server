'use client'

/**
 * The one profile editor (refactor 4.17 profile kernel, §5.13): the frame and
 * every field the three kinds share — name, provider, API key, base URL,
 * model, the default box and a Test button — with the kind's own fields as
 * its children (`ConnectionProfileFields`, `ImageProfileFields`,
 * `EmbeddingProfileFields`).
 *
 * The shell is driven by the kind's editor (`ConnectionProfileEditor`,
 * `ImageProfileEditor`, `EmbeddingProfileEditor`), which holds the draft
 * (`useProfileDraft`), decides what a provider change resets, builds the
 * save's body and lists the models; the shell asks the catalogue rows the
 * same questions for every kind (`provider-facts.ts`): which providers the
 * picker lists, whether the key field shows and is starred, which stored keys
 * it offers, whether the address shows. Nothing outside `components/profiles/`
 * renders it: an editor is opened through `useProfileEditor()`.
 *
 * @module components/profiles/ProfileEditorShell
 */

import { useId, useState, type ReactNode } from 'react'
import { BaseModal, type ModalSize } from '@/components/ui/BaseModal'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import { FormActions } from '@/components/ui/FormActions'
import { ModelSelector, type ModelInfo } from '@/components/settings/model-selector'
import { useProviderProbe, type ProviderProbeInput, type ProviderProbeResponse } from '@/lib/hooks/use-provider-models'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { normalizeProfileName } from '@/lib/profiles/names'
import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds'
import {
  defaultBaseUrl,
  keyRequirement,
  keysForProvider,
  providerRow,
  providersForKind,
  takesBaseUrl,
  type ProfileKeyRow,
  type ProfileProviderRow,
  type SharedProfileDraft,
} from './provider-facts'

/** How wide each kind's editor is drawn (the connection editor has the most to show). */
const EDITOR_WIDTH: Record<ProfileKind, ModalSize | undefined> = {
  connection: '3xl',
  image: '2xl',
  embedding: undefined,
}

/**
 * Whether the name and provider (and the key and address) sit side by side,
 * as the connection editor has always drawn them; the image and embedding
 * editors stack them, at every width.
 */
const PAIRED_FIELDS: Record<ProfileKind, boolean> = {
  connection: true,
  image: false,
  embedding: false,
}

/** An example name, per kind. */
const NAME_PLACEHOLDER: Record<ProfileKind, string> = {
  connection: 'e.g., My GPT-4 Profile',
  image: 'e.g., DALL-E 3 HD',
  embedding: 'My OpenAI Embeddings',
}

/** "Connection profile" → "Connection Profile", as the dialog's title has it. */
function titleCase(label: string): string {
  return label.replace(/\b\w/g, (c) => c.toUpperCase())
}

/** The model field: a picker over a list when there is one, free text otherwise. */
export interface ShellModelField {
  /** Model ids to choose from; empty means the field is a free-text box. */
  models: string[]
  modelsWithInfo?: ModelInfo[]
  /** Free text even when a list exists (the connection editor's custom-model directive). */
  freeText?: boolean
  /** Ids the free-text box suggests (a `datalist`). */
  suggestions?: string[]
  /** The free-text box's example. */
  placeholder: string
  /** A list is being read: the picker waits. */
  loading?: boolean
  showFetchedCount?: boolean
  /** A line under the field about the chosen model (its dimensions, its description). */
  describe?: (modelId: string) => string | null | undefined
  /** A button beside the label that asks the provider for its list. */
  fetch?: { label: string; busyLabel: string; busy: boolean; disabled: boolean; title?: string; onClick: () => void }
  /** Why that list could not be had, shown above the picker. */
  error?: string | null
  /** Notes under the field (where the list came from). */
  status?: ReactNode
  onChange: (modelId: string) => void
}

/** The Test button: one probe of the provider through `useProviderProbe`. */
export interface ShellTest {
  /** What the probe sends; a change to it clears the last outcome. */
  input: ProviderProbeInput
  disabled: boolean
  title?: string
}

export interface ProfileEditorShellProps<D extends SharedProfileDraft> {
  kind: ProfileKind
  /** Editing a stored profile (Update), or making a new one (Create). */
  editing: boolean
  draft: D
  /** The draft differs from what the editor opened with (#516). */
  dirty: boolean
  /** Set one shared field the shell edits directly (name, key, address, default). */
  onSharedChange: <K extends 'name' | 'apiKeyId' | 'baseUrl' | 'isDefault'>(field: K, value: D[K]) => void
  /** A provider was picked; the kind's editor decides what follows from it. */
  onProviderChange: (provider: string) => void
  /** Every catalogue row (`GET /api/v1/providers`); the picker lists the kind's. */
  providers: readonly ProfileProviderRow[]
  /** Why the providers could not be read; the picker gives way to it, with Retry. */
  providersLoadError?: string | null
  onRetryProviders?: () => void
  apiKeys: readonly ProfileKeyRow[]
  /** Normalised names other profiles of this kind already hold. */
  takenNames: ReadonlySet<string>
  /** False hides the provider, key, address, model and test (the Courier). Default true. */
  providerBacked?: boolean
  /** A required key must be chosen before the profile saves (the image kind). */
  enforceKey?: boolean
  model: ShellModelField | null
  test?: ShellTest | null
  /** The kind's own fields are complete (beyond the name, which the shell checks). */
  canSave: boolean
  saving: boolean
  saveError: string | null
  onSubmit: () => void
  /** Cancel, or a confirmed close: the editor is discarded. */
  onClose: () => void
  /** Drawn before the name (the connection editor's transport). */
  lead?: ReactNode
  /** Drawn under the provider picker. */
  providerNote?: ReactNode
  /** Drawn after the key and address, before the model (the connection editor's probes). */
  testing?: ReactNode
  /** Drawn after the default box (tags). */
  trailing?: ReactNode
  /** Mounted inside the dialog after everything else (a child dialog). */
  overlays?: ReactNode
  children?: ReactNode
}

export function ProfileEditorShell<D extends SharedProfileDraft>({
  kind,
  editing,
  draft,
  dirty,
  onSharedChange,
  onProviderChange,
  providers,
  providersLoadError = null,
  onRetryProviders,
  apiKeys,
  takenNames,
  providerBacked = true,
  enforceKey = false,
  model,
  test,
  canSave,
  saving,
  saveError,
  onSubmit,
  onClose,
  lead,
  providerNote,
  testing,
  trailing,
  overlays,
  children,
}: ProfileEditorShellProps<D>) {
  const id = useId()
  const info = PROFILE_KIND_INFO[kind]
  const [keyNeeded, setKeyNeeded] = useState(false)

  const row = providerRow(providers, draft.provider)
  const choices = providersForKind(providers, kind)
  const requirement = keyRequirement(row)
  const offeredKeys = keysForProvider(apiKeys, draft.provider, providers)
  const showBaseUrl = takesBaseUrl(row)
  const showKey = requirement !== 'none'

  // Names are unique per kind, ignoring capitals and spaces; `takenNames`
  // leaves out the profile being edited, so its own name is free.
  const nameTaken = draft.name.trim().length > 0 && takenNames.has(normalizeProfileName(draft.name))
  const keyMissing = providerBacked && enforceKey && requirement === 'required' && !draft.apiKeyId
  const isValid = canSave && draft.name.trim().length > 0 && !nameTaken

  const handleSubmit = () => {
    if (keyMissing) {
      setKeyNeeded(true)
      return
    }
    onSubmit()
  }

  const footer = (
    <div className="w-full space-y-2">
      {saveError && (
        <div role="alert" className="qt-alert-error">
          <span aria-hidden="true">✗</span> {saveError}
        </div>
      )}
      <FormActions
        onCancel={onClose}
        onSubmit={handleSubmit}
        submitLabel={saving ? 'Saving...' : editing ? 'Update Profile' : 'Create Profile'}
        isLoading={saving}
        isDisabled={!isValid}
      />
    </div>
  )

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title={`${editing ? 'Edit' : 'Create'} ${titleCase(info.label)}`}
      maxWidth={EDITOR_WIDTH[kind]}
      dirty={dirty}
      footer={footer}
    >
      <div className="space-y-4">
        {lead}

        <div className={providerBacked && PAIRED_FIELDS[kind] ? 'grid grid-cols-2 gap-4' : 'space-y-4'}>
          <div>
            <label htmlFor={`${id}-name`} className="block qt-text-label mb-2">
              Name *
            </label>
            <input
              type="text"
              id={`${id}-name`}
              name="name"
              value={draft.name}
              onChange={(e) => onSharedChange('name', e.target.value as D['name'])}
              placeholder={NAME_PLACEHOLDER[kind]}
              className="qt-input"
              autoFocus
            />
            {nameTaken && (
              <p className="qt-text-destructive qt-text-xs mt-1">
                Another {info.noun} already bears this name. Names must be unique.
              </p>
            )}
          </div>

          {providerBacked && (
            <div>
              <label htmlFor={`${id}-provider`} className="block qt-text-label mb-2">
                Provider *
              </label>
              {providersLoadError ? (
                <ErrorAlert message={providersLoadError} onRetry={onRetryProviders} />
              ) : (
                <select
                  id={`${id}-provider`}
                  name="provider"
                  value={row && choices.includes(row) ? row.name : draft.provider}
                  onChange={(e) => {
                    setKeyNeeded(false)
                    onProviderChange(e.target.value)
                  }}
                  className="qt-select"
                >
                  {choices.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.displayName || p.name}
                    </option>
                  ))}
                </select>
              )}
              {providerNote}
            </div>
          )}
        </div>

        {providerBacked && (showKey || showBaseUrl) && (
          <div className={showKey && showBaseUrl && PAIRED_FIELDS[kind] ? 'grid grid-cols-2 gap-4' : 'space-y-4'}>
            {showKey && (
              <div>
                <label htmlFor={`${id}-api-key`} className="block qt-text-label mb-2">
                  {requirement === 'required' ? 'API Key *' : 'API Key'}
                </label>
                {/* Shown when the provider takes a key; starred when it demands
                    one. OpenAI-Compatible is where those differ: a hosted
                    endpoint needs a bearer token, a local llama.cpp has nowhere
                    to put one, so its field is offered and optional (Bug 81). */}
                <select
                  id={`${id}-api-key`}
                  name="apiKeyId"
                  value={draft.apiKeyId}
                  onChange={(e) => {
                    setKeyNeeded(false)
                    onSharedChange('apiKeyId', e.target.value as D['apiKeyId'])
                  }}
                  className="qt-select"
                >
                  <option value="">
                    {requirement === 'required' ? 'Select an API Key' : 'None — the endpoint needs no key'}
                  </option>
                  {offeredKeys.map((key) => (
                    <option key={key.id} value={key.id}>
                      {key.label}
                    </option>
                  ))}
                </select>
                {requirement === 'required' && offeredKeys.length === 0 && (
                  <p className="mt-1 qt-text-xs qt-text-secondary">
                    No {row?.displayName || draft.provider} API keys found. Add one on the Providers card, in the Connections group, first.
                  </p>
                )}
                {keyNeeded && keyMissing && (
                  <p role="alert" className="qt-text-destructive qt-text-small mt-1">
                    API key is required
                  </p>
                )}
              </div>
            )}

            {showBaseUrl && (
              <div>
                <label htmlFor={`${id}-base-url`} className="block qt-text-label mb-2">
                  Base URL *
                </label>
                <input
                  type="url"
                  id={`${id}-base-url`}
                  name="baseUrl"
                  value={draft.baseUrl}
                  onChange={(e) => onSharedChange('baseUrl', e.target.value as D['baseUrl'])}
                  placeholder={defaultBaseUrl(row) ?? 'http://localhost:11434'}
                  className="qt-input"
                />
              </div>
            )}
          </div>
        )}

        {providerBacked && testing}

        {providerBacked && model && <ProfileModelField id={`${id}-model`} value={draft.modelName} field={model} />}

        {providerBacked && test && <ProfileTestRow kind={kind} test={test} />}

        {children}

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id={`${id}-default`}
            name="isDefault"
            checked={draft.isDefault}
            onChange={(e) => onSharedChange('isDefault', e.target.checked as D['isDefault'])}
            className="qt-checkbox"
          />
          <label htmlFor={`${id}-default`} className="text-sm">
            Set as default {info.noun}
          </label>
        </div>

        {trailing}
      </div>
      {overlays}
    </BaseModal>
  )
}

function ProfileModelField({ id, value, field }: { id: string; value: string; field: ShellModelField }) {
  const freeText = field.freeText || field.models.length === 0
  const listId = `${id}-suggestions`
  const description = value ? field.describe?.(value) : null
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <label htmlFor={id} className="qt-text-label">
          Model *
        </label>
        {field.fetch && (
          <button
            type="button"
            onClick={field.fetch.onClick}
            disabled={field.fetch.disabled}
            title={field.fetch.title}
            className="qt-button-ghost qt-button-sm"
          >
            {field.fetch.busy ? (
              <span className="flex items-center gap-1">
                <span className="qt-spinner-sm" />
                {field.fetch.busyLabel}
              </span>
            ) : (
              field.fetch.label
            )}
          </button>
        )}
      </div>
      {field.error && (
        <div role="alert" className="qt-alert-error mb-2">
          {field.error}
        </div>
      )}
      {freeText ? (
        <>
          <input
            type="text"
            id={id}
            name="modelName"
            value={value}
            onChange={(e) => field.onChange(e.target.value)}
            placeholder={field.placeholder}
            list={field.suggestions && field.suggestions.length > 0 ? listId : undefined}
            className="qt-input"
          />
          {field.suggestions && field.suggestions.length > 0 && (
            <datalist id={listId}>
              {field.suggestions.map((model) => (
                <option key={model} value={model} />
              ))}
            </datalist>
          )}
        </>
      ) : (
        <ModelSelector
          id={id}
          models={field.models}
          modelsWithInfo={field.modelsWithInfo}
          value={value}
          onChange={field.onChange}
          placeholder="Select or search a model"
          disabled={field.loading}
          required
          showFetchedCount={field.showFetchedCount}
        />
      )}
      {description && <p className="qt-text-xs mt-1">{description}</p>}
      {field.status}
    </div>
  )
}

/** What a passed probe says when the provider sent no sentence of its own. */
function passedText(result: ProviderProbeResponse): string {
  if (result.message) return result.message
  if (result.dimensions) return `The provider answers the bell with ${result.dimensions}-dimension vectors.`
  return 'The provider answers the bell.'
}

function ProfileTestRow({ kind, test }: { kind: ProfileKind; test: ShellTest }) {
  const probe = useProviderProbe(PROFILE_KIND_INFO[kind].capability)
  const signature = JSON.stringify(test.input)
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string; signature: string } | null>(null)
  // An outcome speaks only for the provider, key, address and model it tested.
  const shown = outcome && outcome.signature === signature ? outcome : null

  const run = async () => {
    try {
      const result = await probe.mutateAsync(test.input)
      setOutcome({
        ok: result.ok,
        text: result.ok ? passedText(result) : result.error || 'The provider did not pass the test.',
        signature,
      })
    } catch (err) {
      // A refused request carries its reason (a key that does not exist or
      // was saved for another provider, a provider that is not available).
      setOutcome({ ok: false, text: apiErrorMessage(err, 'The test could not be put to the provider.'), signature })
    }
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void run()}
          disabled={test.disabled || probe.isPending}
          title={test.title}
          className="qt-button-secondary qt-button-sm"
        >
          {probe.isPending ? 'Testing...' : 'Test'}
        </button>
        {shown && (
          <p
            role={shown.ok ? 'status' : 'alert'}
            className={`qt-text-small ${shown.ok ? 'qt-text-success' : 'qt-text-destructive'}`}
          >
            <span aria-hidden="true">{shown.ok ? '✓' : '✗'}</span> {shown.text}
          </p>
        )}
      </div>
    </div>
  )
}
