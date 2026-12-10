'use client'

/**
 * ModelManagerModal — what a provider's own server keeps in its cache, and the
 * levers to change it: send for a model, load it, unload it, delete it.
 *
 * Only a provider whose plugin manages models offers this (llama.cpp in router
 * mode; the provider listing's `managesModels`). Everything goes through
 * `POST /api/v1/models?action=…`, addressed by the provider, base URL and
 * stored key of the profile the modal was opened from.
 *
 * A download runs on the server, not here: the request returns as soon as the
 * server accepts it, and the list is re-read while anything is arriving or
 * loading so the meter keeps moving.
 */

import { useId, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BaseModal } from '@/components/ui/BaseModal'
import { Spinner } from '@/components/ui/Spinner'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { showConfirmation } from '@/lib/alert'
import { formatBytes } from '@/lib/utils/format-bytes'
import type { ManagedModel, ManagedModelStatus, ModelManagementAction, ModelServerState } from '@/lib/llm/model-management'

/** How often the list is re-read while a model is arriving or loading. */
const BUSY_POLL_MS = 1500
/** How often it is re-read otherwise, to notice changes made elsewhere. */
const IDLE_POLL_MS = 15000
/**
 * How long the brisk re-reading goes on after an action. The server accepts
 * an unload or a delete at once and carries it out a moment later, so the
 * first re-read still shows the old status.
 */
const SETTLE_MS = 10000

const BUSY_STATUSES: readonly ManagedModelStatus[] = ['downloading', 'loading']

const STATUS_LABELS: Record<ManagedModelStatus, string> = {
  downloading: 'Arriving',
  incomplete: 'Paused',
  unloaded: 'On the shelf',
  loading: 'Warming up',
  loaded: 'In memory',
  sleeping: 'Asleep',
  unknown: 'Unaccounted for',
}

const STATUS_BADGES: Record<ManagedModelStatus, string> = {
  downloading: 'qt-badge-info',
  incomplete: 'qt-badge-warning',
  unloaded: 'qt-badge-secondary',
  loading: 'qt-badge-info',
  loaded: 'qt-badge-success',
  sleeping: 'qt-badge-secondary',
  unknown: 'qt-badge-secondary',
}

export interface ModelManagerModalProps {
  isOpen: boolean
  onClose: () => void
  provider: string
  /** The provider's display name, for the title. */
  providerName: string
  baseUrl: string
  apiKeyId?: string | null
  /** The model the profile names now, so its row can say so. */
  currentModel?: string
  /** Put a model's name into the profile the modal was opened from. */
  onUseModel?: (modelId: string) => void
}

type ServerStateResponse = ModelServerState & { provider: string }

function downloadPercent(model: ManagedModel): number | null {
  if (!model.download || model.download.totalBytes <= 0) return null
  return Math.min(100, Math.floor((model.download.doneBytes / model.download.totalBytes) * 100))
}

function modelDetails(model: ManagedModel): string {
  const parts: string[] = []
  if (model.contextLength) parts.push(`${model.contextLength.toLocaleString()} tokens of context`)
  if (model.sizeBytes) parts.push(formatBytes(model.sizeBytes))
  if (model.supportsImages) parts.push('reads images')
  return parts.join(' · ')
}

export function ModelManagerModal({
  isOpen,
  onClose,
  provider,
  providerName,
  baseUrl,
  apiKeyId,
  currentModel,
  onUseModel,
}: ModelManagerModalProps) {
  const id = useId()
  const queryClient = useQueryClient()
  const [wanted, setWanted] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const settlingUntil = useRef(0)

  const keyId = apiKeyId || null
  const stateKey = queryKeys.providers.modelServer(provider, baseUrl, keyId)

  const serverState = useQuery({
    queryKey: stateKey,
    enabled: isOpen && !!baseUrl,
    queryFn: ({ signal }) =>
      apiFetch<ServerStateResponse>('/api/v1/models?action=server-state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, baseUrl, apiKeyId: keyId }),
        signal,
      }),
    refetchInterval: (query) =>
      Date.now() < settlingUntil.current ||
      query.state.data?.models.some((m) => BUSY_STATUSES.includes(m.status))
        ? BUSY_POLL_MS
        : IDLE_POLL_MS,
    retry: false,
  })

  const modelAction = useMutation({
    mutationFn: ({ action, model }: { action: ModelManagementAction; model: string }) =>
      apiFetch(`/api/v1/models?action=${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, baseUrl, apiKeyId: keyId, model }),
      }),
    onMutate: () => setActionError(null),
    onError: (err) => setActionError(apiErrorMessage(err, 'The server declined the request.')),
    onSettled: () => {
      settlingUntil.current = Date.now() + SETTLE_MS
      return queryClient.invalidateQueries({ queryKey: stateKey })
    },
  })

  const busyModel = modelAction.isPending ? modelAction.variables?.model : undefined

  const run = (action: ModelManagementAction, model: string) => modelAction.mutate({ action, model })

  const handleDownload = () => {
    const name = wanted.trim()
    if (!name || modelAction.isPending) return
    modelAction.mutate({ action: 'download', model: name }, { onSuccess: () => setWanted('') })
  }

  const handleRemove = async (model: ManagedModel) => {
    const confirmed = await showConfirmation({
      body: `Strike ${model.id} from the server's shelves? Should you want it again, it must be sent for afresh.`,
      confirmLabel: 'Remove model',
      tone: 'danger',
    })
    if (confirmed) run('remove', model.id)
  }

  const state = serverState.data
  const models = state?.models ?? []
  const loadedCount = models.filter((m) => m.status === 'loaded').length

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={`${providerName}: Models in Residence`}
      subtitle="What this server keeps on its shelves, and what it has in hand at present."
      maxWidth="2xl"
      footer={
        <button type="button" onClick={onClose} className="qt-button-secondary">
          Close
        </button>
      }
    >
      <div className="space-y-4">
        {serverState.isLoading && (
          <div className="flex items-center gap-2 qt-text-small">
            <Spinner /> Asking the server what it has…
          </div>
        )}

        {serverState.isError && (
          <div role="alert" className="qt-alert-error">
            {apiErrorMessage(serverState.error, 'The server could not be consulted.')}
          </div>
        )}

        {state && !state.manageable && (
          <div className="qt-alert-info">{state.reason}</div>
        )}

        {state?.manageable && (
          <>
            <div>
              <label className="qt-label mb-1" htmlFor={`${id}-wanted`}>
                Send for a model
              </label>
              <div className="flex gap-2">
                <input
                  id={`${id}-wanted`}
                  type="text"
                  value={wanted}
                  onChange={(e) => setWanted(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleDownload()
                  }}
                  className="qt-input flex-1"
                  placeholder="ggml-org/gemma-3-4b-it-GGUF:Q4_K_M"
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={!wanted.trim() || modelAction.isPending}
                  className="qt-button-primary"
                >
                  Fetch It
                </button>
              </div>
              <p className="qt-hint mt-1">
                A Hugging Face name, in the form user/model — add :quant to choose a size. The server does the
                fetching, and a large model may be some gigabytes in the arriving.
              </p>
            </div>

            {actionError && (
              <div role="alert" className="qt-alert-error">
                {actionError}
              </div>
            )}

            {models.length === 0 ? (
              <p className="qt-text-small qt-text-secondary">
                The shelves are bare. Send for a model above and it shall appear here.
              </p>
            ) : (
              <ul className="space-y-2" aria-label="Models on the server">
                {models.map((model) => {
                  const percent = downloadPercent(model)
                  const details = modelDetails(model)
                  const rowBusy = busyModel === model.id
                  return (
                    <li key={model.id} className="qt-card p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="qt-text-small font-medium break-all">{model.id}</span>
                            <span className={STATUS_BADGES[model.status]}>{STATUS_LABELS[model.status]}</span>
                            {currentModel === model.id && <span className="qt-badge-primary">This profile</span>}
                          </div>
                          {details && <p className="qt-text-xs qt-text-secondary mt-1">{details}</p>}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {rowBusy && <Spinner />}
                          {model.status === 'unloaded' && (
                            <button type="button" className="qt-button-secondary qt-button-sm" disabled={modelAction.isPending} onClick={() => run('load', model.id)}>
                              Load
                            </button>
                          )}
                          {(model.status === 'loaded' || model.status === 'sleeping') && (
                            <button type="button" className="qt-button-secondary qt-button-sm" disabled={modelAction.isPending} onClick={() => run('unload', model.id)}>
                              Unload
                            </button>
                          )}
                          {model.status === 'downloading' && (
                            <button type="button" className="qt-button-secondary qt-button-sm" disabled={modelAction.isPending} onClick={() => run('unload', model.id)}>
                              Pause
                            </button>
                          )}
                          {model.status === 'incomplete' && (
                            <button type="button" className="qt-button-secondary qt-button-sm" disabled={modelAction.isPending} onClick={() => run('download', model.id)}>
                              Resume
                            </button>
                          )}
                          {onUseModel && model.status !== 'downloading' && model.status !== 'incomplete' && currentModel !== model.id && (
                            <button type="button" className="qt-button-ghost qt-button-sm" onClick={() => onUseModel(model.id)}>
                              Use in Profile
                            </button>
                          )}
                          {model.canRemove && model.status !== 'downloading' && model.status !== 'loading' && (
                            <button type="button" className="qt-button-secondary qt-button-sm hover:qt-text-destructive" disabled={modelAction.isPending} onClick={() => handleRemove(model)}>
                              Delete
                            </button>
                          )}
                        </div>
                      </div>
                      {model.status === 'downloading' && (
                        <div className="mt-2">
                          <div
                            className="qt-progress qt-progress-sm"
                            role="progressbar"
                            aria-label={`Download of ${model.id}`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={percent ?? undefined}
                          >
                            <div
                              className={`qt-progress-fill ${percent === null ? 'qt-progress-indeterminate' : ''}`.trim()}
                              style={percent === null ? undefined : { width: `${percent}%` }}
                            />
                          </div>
                          <p className="qt-text-xs qt-text-secondary mt-1">
                            {model.download
                              ? `${formatBytes(model.download.doneBytes)} of ${formatBytes(model.download.totalBytes)} (${percent}%)`
                              : 'Awaiting word of its progress…'}
                          </p>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            <p className="qt-text-xs qt-text-secondary">
              {loadedCount} in memory
              {state.maxLoaded ? ` of the ${state.maxLoaded} this server will hold at once` : ''}.
              {state.autoload !== false
                ? ' A model on the shelf is loaded of its own accord the first time a profile calls for it.'
                : ' This server loads nothing unbidden: load a model here before a profile calls for it.'}
            </p>
          </>
        )}
      </div>
    </BaseModal>
  )
}

export default ModelManagerModal
