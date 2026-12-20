'use client'

/**
 * The connection profile's own fields, drawn inside `ProfileEditorShell` by
 * `ConnectionProfileEditor`: the transport (the Courier), the connection
 * probes (Connect, Fetch Models, Test Message, Auto-Configure, Manage
 * Models), the sampling parameters, the tool, vision and web-search switches,
 * the multi-character prefill, the model class and context, the fallback
 * understudy and the provider's options panel. The shared fields (name,
 * provider, key, address, model, default) are the shell's.
 *
 * The connection editor's sub-components stay where they were:
 * `ProviderOptionsPanel`, `ModelManagerModal` and `AutoConfigureSources` in
 * `components/settings/connection-profiles/`.
 *
 * @module components/profiles/ConnectionProfileFields
 */

import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import type { ConnectionProfileContextWindowResponse } from '@/lib/api/contract/responses/profiles'
import { MODEL_CLASSES, getModelClass } from '@/lib/llm/model-classes'
import { MODEL_CAPABILITIES, getModelCapability } from '@/lib/llm/model-capability'
import type { ModelCapability } from '@/lib/schemas/profile.types'
import { MAX_IMAGES_PER_REQUEST_CEILING, TOOL_RESULT_VERBATIM_TURNS_CEILING } from '@/lib/schemas/profile.types'
import type { AutoConfigureResult } from '@/lib/services/auto-configure.service'
import { AutoConfigureSources } from '@/components/settings/connection-profiles/AutoConfigureSources'
import { ProviderOptionsPanel } from '@/components/settings/connection-profiles/ProviderOptionsPanel'
import type {
  ConnectionProfile,
  ProfileFormData,
  ProviderOptionsSchema,
} from '@/components/settings/connection-profiles/types'
import type { ProviderRequirements } from '@/components/settings/connection-profiles/hooks/useProfileForm'
import type { ModelInfo } from '@/components/settings/model-selector'

type SetField = <K extends keyof ProfileFormData>(name: K, value: ProfileFormData[K]) => void

/** The transport choice, drawn first: the Courier hides every provider-backed field. */
export function ConnectionTransportField({
  transport,
  onChange,
}: {
  transport: ProfileFormData['transport']
  onChange: (transport: ProfileFormData['transport']) => void
}) {
  const isCourier = transport === 'courier'
  return (
    <div>
      <label htmlFor="transport" className="block qt-text-label mb-2">
        Transport *
      </label>
      <select
        id="transport"
        name="transport"
        value={transport}
        onChange={(e) => onChange(e.target.value as 'api' | 'courier')}
        className="qt-select"
      >
        <option value="api">API (provider-backed)</option>
        <option value="courier">The Courier (manual / clipboard)</option>
      </select>
      <p className="qt-text-xs mt-1">
        {isCourier
          ? 'Manual / clipboard mode. Quilltap will render each LLM call as Markdown for you to carry by hand to an external LLM. No API key, no tools — just copy out and paste back.'
          : 'Standard provider-backed mode. Quilltap calls the LLM directly using the API key and base URL you configure below.'}
      </p>
    </div>
  )
}

export interface ConnectionTestingState {
  connectLoading: boolean
  connectError: string | null
  fetchModelsLoading: boolean
  fetchModelsError: string | null
  testMessageLoading: boolean
  testMessageError: string | null
  autoConfigureLoading: boolean
  autoConfigureError: string | null
  isConnected: boolean
  connectionMessage: string | null
  modelsMessage: string | null
  testMessageResult: string | null
  autoConfigureMessage: string | null
  autoConfigureResult: AutoConfigureResult | null
}

/** The connection probes and what they answered, between the key and the model. */
export function ConnectionTestingPanel({
  state,
  reqs,
  formData,
  managesModels,
  onConnect,
  onFetchModels,
  onTestMessage,
  onAutoConfigure,
  onManageModels,
}: {
  state: ConnectionTestingState
  reqs: ProviderRequirements
  formData: ProfileFormData
  managesModels: boolean
  onConnect: () => void
  onFetchModels: () => void
  onTestMessage: () => void
  onAutoConfigure: () => void
  onManageModels: () => void
}) {
  const fetchDisabled =
    state.fetchModelsLoading ||
    (reqs.requiresBaseUrl && !formData.baseUrl) ||
    (reqs.requiresApiKey && !state.isConnected)

  return (
    <div className="border qt-border-default rounded-lg p-4 qt-bg-muted/50">
      <h4 className="font-medium text-sm mb-3">Connection Testing</h4>

      <div className="flex flex-wrap gap-3 mb-3">
        <button
          type="button"
          onClick={onConnect}
          disabled={state.connectLoading}
          className="qt-button-primary disabled:qt-bg-muted disabled:qt-text-secondary disabled:cursor-not-allowed"
        >
          {state.connectLoading ? 'Connecting...' : 'Connect'}
        </button>

        <button
          type="button"
          onClick={onFetchModels}
          disabled={fetchDisabled}
          className="qt-button-primary disabled:qt-bg-muted disabled:qt-text-secondary disabled:cursor-not-allowed"
        >
          {state.fetchModelsLoading ? 'Fetching...' : 'Fetch Models'}
        </button>

        <button
          type="button"
          onClick={onTestMessage}
          disabled={!state.isConnected || state.testMessageLoading || !formData.modelName}
          className="qt-button-primary disabled:qt-bg-muted disabled:qt-text-secondary disabled:cursor-not-allowed"
        >
          {state.testMessageLoading ? 'Testing...' : 'Test Message'}
        </button>

        <button
          type="button"
          onClick={onAutoConfigure}
          disabled={!formData.modelName || state.autoConfigureLoading}
          className="qt-button-primary disabled:qt-bg-muted disabled:qt-text-secondary disabled:cursor-not-allowed"
        >
          {state.autoConfigureLoading ? 'Auto-Configuring...' : 'Auto-Configure'}
        </button>

        {/* Only for a provider whose own server keeps a cache of models (llama.cpp). */}
        {managesModels && (
          <button
            type="button"
            onClick={onManageModels}
            disabled={!formData.baseUrl}
            className="qt-button-secondary disabled:qt-bg-muted disabled:qt-text-secondary disabled:cursor-not-allowed"
          >
            Manage Models
          </button>
        )}
      </div>

      {state.connectionMessage && (
        <div role="status" className="text-sm qt-alert-success">
          <span aria-hidden="true">✓</span> {state.connectionMessage}
        </div>
      )}

      {state.connectError && (
        <div role="alert" className="qt-alert-error">
          <span aria-hidden="true">✗</span> {state.connectError}
        </div>
      )}

      {state.fetchModelsError && (
        <div role="alert" className="qt-alert-error">
          <span aria-hidden="true">✗</span> {state.fetchModelsError}
        </div>
      )}

      {state.testMessageError && (
        <div role="alert" className="qt-alert-error">
          <span aria-hidden="true">✗</span> {state.testMessageError}
        </div>
      )}

      {state.autoConfigureError && (
        <div role="alert" className="qt-alert-error">
          <span aria-hidden="true">✗</span> {state.autoConfigureError}
        </div>
      )}

      {state.modelsMessage && <div className="text-sm qt-alert-info">✓ {state.modelsMessage}</div>}

      {state.testMessageResult && <div className="text-sm qt-alert-info">✓ {state.testMessageResult}</div>}

      {state.autoConfigureMessage && (
        <div className="text-sm qt-alert-success">
          {state.autoConfigureMessage}
          {state.autoConfigureResult && <AutoConfigureSources result={state.autoConfigureResult} />}
        </div>
      )}

      <p className="qt-text-xs mt-2">
        1. Click Connect to test the connection • 2. Fetch Models • 3. Test Message to verify
      </p>
    </div>
  )
}

/**
 * Which context window the saved profile is budgeted against, and where the
 * figure came from (#778). It describes the profile as saved, so it changes
 * when the form is saved, not as it is typed in.
 */
function ContextWindowInForceNote({ profileId }: Readonly<{ profileId: string }>) {
  const { data } = useQuery({
    queryKey: queryKeys.connectionProfiles.contextWindow(profileId),
    queryFn: ({ signal }) =>
      apiFetch<ConnectionProfileContextWindowResponse>(
        `/api/v1/connection-profiles/${encodeURIComponent(profileId)}?action=context-window`,
        { signal },
      ),
  })
  if (!data) return null
  return <p className="qt-text-xs mt-1">{data.description}</p>
}

export interface ConnectionProfileFieldsProps {
  /** The saved profile being edited; absent while a new one is being made. */
  profileId?: string
  formData: ProfileFormData
  setField: SetField
  reqs: ProviderRequirements
  /** The selected model's facts, when a fetched list describes it. */
  selectedModelInfo: ModelInfo | null
  /** The highest Max Tokens the selected model reports (128,000 when unknown). */
  maxTokensLimit: number
  /** The model refuses an opened turn (Anthropic, or Claude anywhere). */
  modelRefusesPrefill: boolean
  /** The model reasons before it answers (the plugin's thinking rule). */
  runsThinkingTurn: boolean
  /** Profiles that may stand in for this one (not itself, not a Courier). */
  fallbackCandidates: ConnectionProfile[]
  selectedFallbackProfile: ConnectionProfile | null
  fallbackTargetHasKey: boolean
  optionsSchema: ProviderOptionsSchema | null
  fetchedModels: string[]
  onSetParameter: (key: string, value: unknown) => void
}

/** Everything a connection profile has beyond the shared fields. */
export function ConnectionProfileFields(props: ConnectionProfileFieldsProps) {
  return props.formData.transport === 'courier' ? <CourierFields {...props} /> : <ApiFields {...props} />
}

function CourierFields({ formData, setField }: ConnectionProfileFieldsProps) {
  return (
    <>
      <div>
        <label htmlFor="courierModelNameModal" className="block qt-text-label mb-2">
          Which LLM will you carry to? (informational)
        </label>
        <input
          type="text"
          id="courierModelNameModal"
          name="modelName"
          value={formData.modelName}
          onChange={(e) => setField('modelName', e.target.value)}
          placeholder="e.g., Claude Opus 4.7, ChatGPT o3, Local Llama via LM Studio"
          className="qt-input"
        />
        <p className="qt-text-xs mt-1">
          Free text — appears on the placeholder bubble so you remember which LLM to paste into. Quilltap does not validate or call it.
        </p>
      </div>

      <div className="space-y-2 pt-2">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="courierIsCheapModal"
            checked={formData.isCheap}
            onChange={(e) => setField('isCheap', e.target.checked)}
            className="qt-checkbox"
          />
          <label htmlFor="courierIsCheapModal" className="text-sm">
            Mark as cheap LLM (memory extraction, danger classification, etc.)
          </label>
        </div>
        <div className="flex items-start gap-2">
          <input
            type="checkbox"
            id="courierDeltaModeModal"
            checked={formData.courierDeltaMode}
            onChange={(e) => setField('courierDeltaMode', e.target.checked)}
            className="qt-checkbox mt-0.5"
          />
          <label htmlFor="courierDeltaModeModal" className="text-sm">
            <span className="block">Delta mode after first turn</span>
            <span className="qt-text-xs">After the character&apos;s first paste-back in a chat, render only what&apos;s new since the last reply — the desktop LLM remembers the rest. The bubble still keeps a full-context fallback you can swap to if your destination LLM has lost the conversation.</span>
          </label>
        </div>
      </div>

      <div className="qt-text-xs">
        The Courier does not expose tools, web search, or image uploads. Memories, character manifestos, scene state, and wardrobe context are all still bundled into the prompt as normal — the external LLM just doesn&apos;t have any way to call back into Quilltap.
      </div>
    </>
  )
}

function ApiFields({
  profileId,
  formData,
  setField,
  reqs,
  selectedModelInfo,
  maxTokensLimit,
  modelRefusesPrefill,
  runsThinkingTurn,
  fallbackCandidates,
  selectedFallbackProfile,
  fallbackTargetHasKey,
  optionsSchema,
  fetchedModels,
  onSetParameter,
}: ConnectionProfileFieldsProps) {
  return (
    <>
      {/* Model Parameters */}
      <div className="border-t qt-border-default pt-4">
        <h4 className="font-medium text-sm mb-3">Model Parameters (Optional)</h4>
        {!reqs.supportsSamplingParameters && (
          <p className="qt-text-xs mb-3">
            This provider chooses its own temperature and Top P; only the token ceiling is yours to set.
          </p>
        )}
        <div className={reqs.supportsSamplingParameters ? 'grid grid-cols-3 gap-4' : 'grid grid-cols-1 gap-4'}>
          {reqs.supportsSamplingParameters && (
            <div>
              <label htmlFor="temperature" className="block qt-text-label mb-2">
                Temperature ({formData.temperature ?? 'provider default'})
              </label>
              <input
                type="range"
                id="temperature"
                min="0"
                max="2"
                step="0.1"
                value={formData.temperature ?? 1}
                onChange={(e) => setField('temperature', parseFloat(e.target.value))}
                className="qt-range w-full"
              />
              <p className="qt-text-xs mt-1">0 = deterministic, 2 = creative</p>
              {formData.temperature !== null && (
                <button
                  type="button"
                  onClick={() => setField('temperature', null)}
                  className="qt-button-ghost qt-text-xs mt-1"
                >
                  Use provider default
                </button>
              )}
            </div>
          )}

          <div>
            <label htmlFor="maxTokens" className="block qt-text-label mb-2">
              Max Tokens
            </label>
            <input
              type="number"
              id="maxTokens"
              value={formData.maxTokens ?? ''}
              onChange={(e) => {
                const parsed = parseInt(e.target.value)
                // Emptied means unset: the provider's own ceiling applies (#256).
                setField('maxTokens', Number.isFinite(parsed) ? parsed : null)
              }}
              placeholder="Provider default"
              min="1"
              max={maxTokensLimit}
              className="qt-input"
            />
            <p className="qt-text-xs mt-1">
              {selectedModelInfo?.maxOutputTokens
                ? `Reported model limit: ${selectedModelInfo.maxOutputTokens.toLocaleString()}`
                : 'Max output tokens'}
            </p>
          </div>

          {reqs.supportsSamplingParameters && (
            <div>
              <label htmlFor="topP" className="block qt-text-label mb-2">
                Top P ({formData.topP ?? 'provider default'})
              </label>
              <input
                type="range"
                id="topP"
                min="0"
                max="1"
                step="0.05"
                value={formData.topP ?? 1}
                onChange={(e) => setField('topP', parseFloat(e.target.value))}
                className="qt-range w-full"
              />
              <p className="qt-text-xs mt-1">Nucleus sampling (0-1)</p>
              {formData.topP !== null && (
                <button
                  type="button"
                  onClick={() => setField('topP', null)}
                  className="qt-button-ghost qt-text-xs mt-1"
                >
                  Use provider default
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Checkboxes (the default box is the shell's) */}
      <div className="space-y-2 pt-2">
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="isCheap"
            checked={formData.isCheap}
            onChange={(e) => setField('isCheap', e.target.checked)}
            className="qt-checkbox"
          />
          <label htmlFor="isCheap" className="text-sm">
            Mark as cheap LLM (for cost-effective tasks)
          </label>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="isDangerousCompatible"
            checked={formData.isDangerousCompatible}
            onChange={(e) => setField('isDangerousCompatible', e.target.checked)}
            className="qt-checkbox"
          />
          <label htmlFor="isDangerousCompatible" className="text-sm">
            Uncensored-compatible (suitable for dangerous/sensitive content routing)
          </label>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="allowToolUse"
            checked={formData.allowToolUse}
            onChange={(e) => setField('allowToolUse', e.target.checked)}
            className="qt-checkbox"
          />
          <label htmlFor="allowToolUse" className="text-sm">
            Allow tool use (overrides chat and project tool settings when disabled)
          </label>
        </div>
        {!reqs.supportsToolUse && (
          <p className="qt-text-xs ml-6">
            This provider does not advertise tool support, so new profiles start with it off.
            If your endpoint does speak native function calling — llama-server with
            <code> --jinja</code>, vLLM, LM Studio — you may turn it on regardless.
          </p>
        )}
        {formData.allowToolUse && (
          <div className="flex flex-col gap-1 ml-6">
            <label htmlFor="pseudoToolMode" className="text-sm">
              Tool format
            </label>
            <select
              id="pseudoToolMode"
              value={formData.pseudoToolMode}
              onChange={(e) =>
                setField('pseudoToolMode', e.target.value as 'auto' | 'native' | 'simple-json' | 'text-block')
              }
              className="qt-select w-full max-w-md"
              title="How tool calls are framed on the wire. Auto picks the right format for the model; simple-json is the new pseudo-tool surface for models without native function calling; text-block is the legacy format kept for compatibility."
            >
              <option value="auto">Auto (recommended)</option>
              <option value="native">Native function calling</option>
              <option value="simple-json">Simple JSON (&lt;tool_call&gt;…)</option>
              <option value="text-block">Text-block ([[TOOL ...]]) — legacy</option>
            </select>
            <p className="qt-text-xs mt-1">
              Auto: native for capable models, otherwise simple JSON. Override only if your model needs a particular dialect.
            </p>
            <label htmlFor="toolResultVerbatimTurns" className="qt-text-label mt-3">
              Keep tool results in full for (turns)
            </label>
            <input
              type="number"
              id="toolResultVerbatimTurns"
              name="toolResultVerbatimTurns"
              value={formData.toolResultVerbatimTurns}
              onChange={(e) => setField('toolResultVerbatimTurns', e.target.value)}
              min="0"
              max={TOOL_RESULT_VERBATIM_TURNS_CEILING}
              step="1"
              className="qt-input w-full max-w-xs"
              aria-describedby="toolResultVerbatimTurns-hint"
            />
            <p id="toolResultVerbatimTurns-hint" className="qt-text-xs mt-1">
              After this many turns, an old search or reading is folded down to a one-line note
              and the model must ask again to see it. Fewer turns keep the conversation lean; but
              each fold rewrites the history behind it, which spoils a prompt cache from that
              point. Set 0 to keep every result in full — kindest to a cached model.
            </p>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="multiCharacterPrefill"
              checked={formData.multiCharacterPrefill}
              onChange={(e) => setField('multiCharacterPrefill', e.target.checked)}
              className="qt-checkbox"
            />
            <label htmlFor="multiCharacterPrefill" className="text-sm">
              Announce the speaker in multi-character scenes ([Name] prefill)
            </label>
          </div>
          <p className="qt-text-xs ml-6">
            Ticked, a multi-character turn is handed to the model already opened with{' '}
            <code>[Name]</code>, so it can only continue that character&apos;s line. Unticked, the
            same instruction is given in prose and the model is left to begin the turn itself —
            the default, and quite enough for any modern model. Tick it only for a weaker model
            that insists on speaking for the whole company; never for one that refuses an opened
            turn, swallows its reasoning behind one, or answers it with gibberish.
          </p>
          {formData.multiCharacterPrefill && modelRefusesPrefill && (
            <p className="qt-text-xs qt-text-warning ml-6">
              Recent Claude models — whether reached through Anthropic or by way of a
              go-between such as OpenRouter — reject a request handed over mid-turn and will
              return an error on every multi-character reply. Leave this unticked unless you
              know your model tolerates it.
            </p>
          )}
          {formData.multiCharacterPrefill && !modelRefusesPrefill && runsThinkingTurn && (
            <p className="qt-text-xs qt-text-warning ml-6">
              This model reasons before it answers, and a turn handed over already opened
              sits badly with that: some providers refuse the request outright, others
              quietly swallow the reasoning altogether. A model that deliberates over whose
              turn it is rarely needs the name put in its mouth — leave this unticked unless
              you have watched yours cope.
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="supportsImageUpload"
            checked={formData.supportsImageUpload}
            onChange={(e) => setField('supportsImageUpload', e.target.checked)}
            className="qt-checkbox"
          />
          <label htmlFor="supportsImageUpload" className="text-sm">
            Supports image attachments (vision input)
          </label>
        </div>
        {formData.supportsImageUpload && (
          <div className="ml-6">
            <label htmlFor="maxImagesPerRequest" className="block qt-text-label mb-2">
              Most images per request
            </label>
            <input
              type="number"
              id="maxImagesPerRequest"
              name="maxImagesPerRequest"
              value={formData.maxImagesPerRequest}
              onChange={(e) => setField('maxImagesPerRequest', e.target.value)}
              min="1"
              max={MAX_IMAGES_PER_REQUEST_CEILING}
              step="1"
              className="qt-input"
              aria-describedby="maxImagesPerRequest-hint"
            />
            <p id="maxImagesPerRequest-hint" className="qt-text-xs mt-1">
              Some models refuse a request with more than a handful of pictures. When a turn
              gathers more than this, the newest are sent and the rest are described in words.
            </p>
          </div>
        )}
        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="allowWebSearch"
            checked={formData.allowWebSearch}
            onChange={(e) => setField('allowWebSearch', e.target.checked)}
            className="qt-checkbox"
          />
          <label htmlFor="allowWebSearch" className="text-sm">
            Allow web search tool
          </label>
        </div>
        {reqs.supportsWebSearch && (
          <div className="flex items-center gap-2">
            <input
              type="checkbox"
              id="useNativeWebSearch"
              checked={formData.useNativeWebSearch}
              onChange={(e) => setField('useNativeWebSearch', e.target.checked)}
              className="qt-checkbox"
            />
            <label htmlFor="useNativeWebSearch" className="text-sm">
              Use provider native web search
            </label>
          </div>
        )}
      </div>

      {/* Model Class and Max Context */}
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label htmlFor="modelClass" className="block qt-text-label mb-2">
            Model Class
          </label>
          <select
            id="modelClass"
            name="modelClass"
            value={formData.modelClass}
            onChange={(e) => {
              // A class picked here is the operator's own, whatever set the last one.
              setField('modelClass', e.target.value)
              setField('modelClassSource', e.target.value ? 'chosen' : '')
            }}
            className="qt-select"
          >
            <option value="">(None)</option>
            {MODEL_CLASSES.map((mc) => (
              <option key={mc.name} value={mc.name}>
                {mc.name} (Tier {mc.tier})
              </option>
            ))}
          </select>
          {formData.modelClass && (() => {
            const mc = getModelClass(formData.modelClass)
            if (!mc) return null
            return (
              <p className="qt-text-xs mt-1">
                Context: {mc.maxContext.toLocaleString()} | Output: {mc.maxOutput.toLocaleString()} | Tags: {mc.tags.join(', ')}
                {formData.modelClassSource === 'derived' && (
                  <> | Measured from the limits by Auto-Configure</>
                )}
                {formData.modelClassSource === 'chosen' && <> | Chosen by hand</>}
              </p>
            )
          })()}
          <p className="qt-text-xs mt-1">
            A class is the measure of a model&apos;s hat — how much it can hold at
            once — and says nothing of the head beneath it.
          </p>
        </div>
        <div>
          <label htmlFor="maxContext" className="block qt-text-label mb-2">
            Max Context (tokens)
          </label>
          <input
            type="number"
            id="maxContext"
            name="maxContext"
            value={formData.maxContext}
            onChange={(e) => setField('maxContext', e.target.value)}
            placeholder="e.g., 128000"
            min="1"
            className="qt-input"
          />
          <p className="qt-text-xs mt-1">
            Override context window size. Leave blank to use provider default.
          </p>
          {profileId && <ContextWindowInForceNote profileId={profileId} />}
        </div>
      </div>

      {/* Capability — how strong the model is, as distinct from how large. */}
      <div>
        <label htmlFor="capability" className="block qt-text-label mb-2">
          Capability
        </label>
        <select
          id="capability"
          name="capability"
          value={formData.capability}
          onChange={(e) => setField('capability', e.target.value as '' | ModelCapability)}
          className="qt-select"
        >
          <option value="">(Not stated)</option>
          {MODEL_CAPABILITIES.map((level) => (
            <option key={level.name} value={level.name}>
              {level.label}
            </option>
          ))}
        </select>
        <p className="qt-text-xs mt-1">
          {getModelCapability(formData.capability)
            ? `${getModelCapability(formData.capability)?.label}: ${getModelCapability(formData.capability)?.description}.`
            : 'How formidable a mind this connection engages: a light and nimble errand-runner, a dependable workhorse, or the maker\u2019s flagship. Auto-Configure will venture an opinion; yours outranks it.'}
        </p>
      </div>

      {/* Fallback — the understudies. API transport only: a Courier request is
          carried by hand, so nothing about it can stand in automatically. Sits
          next to Capability and Model Class because the stand-in toggle below
          is only as good as those fields. */}
      <div className="qt-card p-4 space-y-3">
        <div>
          <h4 className="qt-text-label">Fallback</h4>
          <p className="qt-text-xs mt-1">
            Should this connection be indisposed — a refused key, a rate limit, a
            provider gone dark — the show need not come down. Name an understudy and
            the call is passed along without a word to anyone.
          </p>
        </div>

        <div>
          <label htmlFor="fallbackProfileId" className="block qt-text-label mb-2">
            Understudy
          </label>
          <select
            id="fallbackProfileId"
            name="fallbackProfileId"
            value={formData.fallbackProfileId}
            onChange={(e) => setField('fallbackProfileId', e.target.value)}
            className="qt-select"
          >
            <option value="">(None — the call simply fails)</option>
            {fallbackCandidates.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.provider} {p.modelName}
              </option>
            ))}
          </select>
          {selectedFallbackProfile && !fallbackTargetHasKey && (
            <p className="qt-text-xs qt-text-warning mt-1">
              {selectedFallbackProfile.name} has no API key attached yet. The
              understudy will be skipped until one arrives.
            </p>
          )}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="checkbox"
            id="allowTierFallback"
            name="allowTierFallback"
            checked={formData.allowTierFallback}
            onChange={(e) => setField('allowTierFallback', e.target.checked)}
            className="qt-checkbox"
          />
          <label htmlFor="allowTierFallback" className="text-sm">
            Draft a stand-in from the company when both named players are indisposed
          </label>
        </div>
        <p className="qt-text-xs">
          One further attempt, and one only: a connection at least as capable,
          preferring a different provider than the one that just failed. A
          connection marked cheap is never sent on for one that is not.
          {!formData.capability && (
            <>
              {' '}
              State a Capability above and the choice will be a great deal better
              informed — without one, the understudy is judged by the size of its
              Model Class alone{!formData.modelClass && (
                <>, and with neither, only your other unclassified connections are eligible</>
              )}.
            </>
          )}
        </p>
      </div>

      {/* Provider-specific options — schema-driven, supplied by the active plugin */}
      {optionsSchema && (
        <ProviderOptionsPanel
          schema={optionsSchema}
          parameters={formData.parameters}
          fetchedModels={fetchedModels}
          modelName={formData.modelName}
          onSetParameter={onSetParameter}
        />
      )}
    </>
  )
}
