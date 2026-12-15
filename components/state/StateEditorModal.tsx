'use client'

import { useState, useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { showErrorToast, showSuccessToast } from '@/lib/toast'
import { BaseModal } from '@/components/ui/BaseModal'
import { showConfirmation } from '@/lib/alert'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useDraft } from '@/lib/hooks/use-draft'
import { Spinner } from '@/components/ui/Spinner'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

export type StateEntityType = 'chat' | 'project' | 'group' | 'general'

interface StateEditorModalProps {
  isOpen: boolean
  onClose: () => void
  entityType: StateEntityType
  /** Entity id. Ignored for the instance-wide 'general' tier. */
  entityId?: string
  entityName?: string
  onSuccess?: () => void
}

interface GroupTier {
  status: 'none' | 'single' | 'ambiguous'
  candidates: Array<{ id: string; name: string }>
  appliedGroupId?: string
}

const EMPTY_OBJECT: Record<string, unknown> = {}

interface StateResponse {
  state: Record<string, unknown>
  chatState?: Record<string, unknown>
  projectState?: Record<string, unknown> | null
  groupState?: Record<string, unknown> | null
  generalState?: Record<string, unknown> | null
  groupTier?: GroupTier
  projectId?: string
  /**
   * Project, group and General tiers: the store's `state.json` exists but
   * reads as `{}` (not JSON, or not an object) — its raw text and why (#700).
   */
  unreadable?: { raw: string; error: string } | null
}

/**
 * Per-entity-type wiring: the query key and the three action URLs. The chat
 * tier is the only one that surfaces inherited layers (project / group /
 * general) beneath its own state; the others edit a single tier directly.
 */
function endpointConfig(entityType: StateEntityType, entityId: string) {
  switch (entityType) {
    case 'chat':
      return {
        queryKey: queryKeys.chats.state(entityId),
        getUrl: `/api/v1/chats/${entityId}?action=get-state`,
        setUrl: `/api/v1/chats/${entityId}?action=set-state`,
        resetUrl: `/api/v1/chats/${entityId}?action=reset-state`,
        label: 'Chat',
      }
    case 'project':
      return {
        queryKey: queryKeys.projects.state(entityId),
        getUrl: `/api/v1/projects/${entityId}?action=get-state`,
        setUrl: `/api/v1/projects/${entityId}?action=set-state`,
        resetUrl: `/api/v1/projects/${entityId}?action=reset-state`,
        label: 'Project',
      }
    case 'group':
      return {
        queryKey: queryKeys.groups.state(entityId),
        getUrl: `/api/v1/groups/${entityId}?action=get-state`,
        setUrl: `/api/v1/groups/${entityId}?action=set-state`,
        resetUrl: `/api/v1/groups/${entityId}?action=reset-state`,
        label: 'Group',
      }
    case 'general':
      return {
        queryKey: queryKeys.settings.generalState,
        getUrl: `/api/v1/settings/general-state`,
        setUrl: `/api/v1/settings/general-state`,
        resetUrl: `/api/v1/settings/general-state`,
        label: 'General',
      }
  }
}

export default function StateEditorModal({
  isOpen,
  onClose,
  entityType,
  entityId = '',
  entityName,
  onSuccess,
}: Readonly<StateEditorModalProps>) {
  const id = useId()
  const cfg = endpointConfig(entityType, entityId)

  const [isEditing, setIsEditing] = useState(false)
  const [jsonError, setJsonError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [resetting, setResetting] = useState(false)

  // Fetch state via TanStack Query (gated by isOpen). `cfg.getUrl` is derived
  // from the same (entityType, entityId) inputs as `cfg.queryKey`, so the
  // factory key already uniquely identifies the request — don't append the raw
  // URL to a query-key factory value (keys are the single source of truth).
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- getUrl is a pure function of the same inputs as queryKey
  const { data: stateData, isPending: loading, refetch: mutateState } = useQuery({
    queryKey: cfg.queryKey,
    queryFn: ({ signal }) => apiFetch<StateResponse>(cfg.getUrl, { signal }),
    enabled: isOpen,
  })

  // Server values are read straight off the query; only the JSON text being
  // edited is a draft, so a background state change never overwrites it (#279).
  const state = stateData?.state || EMPTY_OBJECT
  const projectState = entityType === 'chat' ? stateData?.projectState || null : null
  const groupState = entityType === 'chat' ? stateData?.groupState || null : null
  const generalState = entityType === 'chat' ? stateData?.generalState || null : null
  const groupTier = entityType === 'chat' ? stateData?.groupTier || null : null
  // An unreadable state.json reads as `{}` on the server. Show its raw text,
  // never `{}`, so the user can mend it and an unedited save can't wipe it (#700).
  const unreadable = entityType === 'chat' ? null : stateData?.unreadable ?? null
  const serverText = unreadable ? unreadable.raw : JSON.stringify(state, null, 2)
  const [stateText, setStateText, textDraft] = useDraft(serverText)

  const handleTextChange = (value: string) => {
    setStateText(value)
    try {
      JSON.parse(value)
      setJsonError(null)
    } catch (e) {
      setJsonError(getErrorMessage(e, 'Invalid JSON'))
    }
  }

  const handleSave = async () => {
    if (unreadable && stateText === unreadable.raw) {
      showErrorToast('Mend the unreadable state before saving it')
      return
    }
    try {
      const newState = JSON.parse(stateText)

      if (typeof newState !== 'object' || newState === null || Array.isArray(newState)) {
        showErrorToast('State must be a JSON object')
        return
      }

      setSaving(true)

      const res = await fetch(cfg.setUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: newState }),
      })

      if (!res.ok) {
        const errorData = await res.json()
        throw new Error(errorSentence(errorData) ?? 'Failed to save state')
      }

      await mutateState()
      setStateText(JSON.stringify(newState, null, 2))
      setIsEditing(false)
      showSuccessToast('State saved')
      onSuccess?.()
    } catch (error) {
      console.error('[StateEditorModal] Failed to save state', {
        error: getErrorMessage(error),
      })
      showErrorToast(getErrorMessage(error, 'Failed to save state'))
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async () => {
    const confirmed = await showConfirmation({
      body: 'Sweep this state clean? Every key in it goes back to nothing, and it cannot be undone.',
      confirmLabel: 'Reset state',
      tone: 'danger',
    })
    if (!confirmed) return
    try {
      setResetting(true)

      const res = await fetch(cfg.resetUrl, { method: 'DELETE' })

      if (!res.ok) {
        const errorData = await res.json()
        throw new Error(errorSentence(errorData) ?? 'Failed to reset state')
      }

      await mutateState()
      setStateText(JSON.stringify({}, null, 2))
      setIsEditing(false)
      showSuccessToast('State reset')
      onSuccess?.()
    } catch (error) {
      console.error('[StateEditorModal] Failed to reset state', {
        error: getErrorMessage(error),
      })
      showErrorToast(getErrorMessage(error, 'Failed to reset state'))
    } finally {
      setResetting(false)
    }
  }

  const handleCancel = () => {
    textDraft.reset()
    setJsonError(null)
    setIsEditing(false)
  }

  const isLoading = loading || saving || resetting
  const hasState = Object.keys(state).length > 0 || unreadable !== null
  // Saving the unreadable text untouched would fail to parse at best, and the
  // file is the only copy of what it holds: require an edit first (#700).
  const unreadableUnedited = unreadable !== null && stateText === unreadable.raw

  const title = entityType === 'general'
    ? 'General State'
    : `${cfg.label} State${entityName ? ` - ${entityName}` : ''}`

  const footer = (
    <div className="flex justify-between gap-2">
      <div>
        {hasState && (
          <button
            onClick={() => void handleReset()}
            disabled={isLoading}
            className="qt-button qt-button-secondary hover:qt-text-destructive"
          >
            {resetting ? 'Resetting...' : 'Reset State'}
          </button>
        )}
      </div>
      <div className="flex gap-2">
        {isEditing ? (
          <>
            <button
              onClick={handleCancel}
              disabled={isLoading}
              className="qt-button qt-button-secondary"
            >
              Cancel
            </button>
            <button
              onClick={handleSave}
              disabled={isLoading || !!jsonError || unreadableUnedited}
              className="qt-button qt-button-primary"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </>
        ) : (
          <>
            <button
              onClick={onClose}
              disabled={isLoading}
              className="qt-button qt-button-secondary"
            >
              Close
            </button>
            <button
              onClick={() => setIsEditing(true)}
              disabled={isLoading}
              className="qt-button qt-button-primary"
            >
              Edit
            </button>
          </>
        )}
      </div>
    </div>
  )

  // Inherited-layer summaries shown only for the chat tier (the merged view).
  const inheritedLayers: Array<{ label: string; keys: string[] }> = []
  if (entityType === 'chat') {
    if (projectState && Object.keys(projectState).length > 0) {
      inheritedLayers.push({ label: 'project', keys: Object.keys(projectState) })
    }
    if (groupState && Object.keys(groupState).length > 0) {
      inheritedLayers.push({ label: 'group', keys: Object.keys(groupState) })
    }
    if (generalState && Object.keys(generalState).length > 0) {
      inheritedLayers.push({ label: 'general', keys: Object.keys(generalState) })
    }
  }
  const ambiguousGroups = entityType === 'chat' && groupTier?.status === 'ambiguous'

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      maxWidth="2xl"
      footer={footer}
      closeOnClickOutside={!isEditing}
    >
      {loading ? (
        <div className="qt-loading-state">
          <Spinner className="h-6 w-6" />
          <span className="ml-2">Loading state...</span>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Info section for chat state inheritance across the cascade */}
          {entityType === 'chat' && (inheritedLayers.length > 0 || ambiguousGroups) && (
            <div className="qt-text-xs p-3 qt-bg-muted rounded-md">
              <p className="mb-1">
                <strong>Note:</strong> The merged state below layers the cascade
                (chat over project over group over general — narrower tiers win).
              </p>
              {inheritedLayers.map((layer) => (
                <p key={layer.label} className="qt-text-secondary">
                  Inherited from {layer.label}: {layer.keys.join(', ')}
                </p>
              ))}
              {ambiguousGroups && (
                <p className="qt-text-secondary mt-1">
                  {groupTier!.candidates.length} groups apply — group state is not merged here.
                  Edit each group&rsquo;s state from its own page.
                </p>
              )}
            </div>
          )}

          {unreadable && (
            <div className="qt-alert-warning" role="alert">
              <p className="mb-1">
                <strong>This state.json cannot be read.</strong> Its contents are in a
                frightful muddle, so characters presently see this state as empty. The
                text below is the file exactly as it stands: set it right as proper JSON
                and save, and all will be well again.
              </p>
              <p className="qt-text-xs qt-text-secondary font-mono">{unreadable.error}</p>
            </div>
          )}

          {/* State editor */}
          <div>
            <label htmlFor={`${id}-state-json`} className="qt-label mb-2 flex items-center justify-between">
              <span>State (JSON)</span>
              {!hasState && !isEditing && (
                <span className="qt-text-xs qt-text-secondary">No state data</span>
              )}
            </label>
            <textarea
              id={`${id}-state-json`}
              value={stateText}
              onChange={(e) => handleTextChange(e.target.value)}
              readOnly={!isEditing}
              rows={12}
              className={`qt-textarea font-mono text-sm w-full ${
                isEditing ? '' : 'qt-bg-muted cursor-default'
              } ${jsonError ? 'qt-border-destructive' : ''}`}
              placeholder={isEditing ? '{\n  "key": "value"\n}' : 'No state data'}
            />
            {jsonError && isEditing && (
              <p className="qt-text-xs qt-text-destructive mt-1">
                {jsonError}
              </p>
            )}
          </div>

          {/* Help text */}
          <div className="qt-text-xs qt-text-secondary">
            <p className="mb-1">
              State is persistent JSON data that can be used for games, inventory tracking,
              session data, and other information.
            </p>
            <p>
              Keys starting with underscore (_) are user-only and will not be modified by AI.
            </p>
          </div>
        </div>
      )}
    </BaseModal>
  )
}
