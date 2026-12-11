'use client'

import { useState, useEffect, useCallback } from 'react'
import { LoadingState } from '@/components/ui/LoadingState'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import { ProfileList } from './ProfileList'
import { useConnectionProfiles } from './hooks/useConnectionProfiles'
import { ProfileEditorHost, useProfileEditor } from '@/components/profiles/ProfileEditorHost'
import { fetchJson } from '@/lib/fetch-helpers'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import type { ConnectionProfile } from './types'
import { getErrorMessage } from '@/lib/error-utils'

/**
 * The Connection Profiles card ("By kind"): the list and its operations. A
 * profile opens in the shared profile editor (`useProfileEditor()`).
 */
export default function ConnectionProfilesTab() {
  return (
    <ProfileEditorHost>
      <ConnectionProfilesList />
    </ProfileEditorHost>
  )
}

function ConnectionProfilesList() {
  const editor = useProfileEditor()
  // Profile and UI state management
  const {
    profiles,
    apiKeys,
    providers,
    cheapDefaultProfileId,
    loading,
    error,
    deleting,
    refreshProfiles,
    handleDelete,
    triggerAutoAssociate,
    reorderProfiles,
    resetSort,
  } = useConnectionProfiles()

  const [deleteConfirming, setDeleteConfirming] = useState<string | null>(null)
  const [autoConfiguringId, setAutoConfiguringId] = useState<string | null>(null)

  // Trigger auto-association on mount (fire and forget). The callback is
  // stable, so this runs once.
  useEffect(() => {
    triggerAutoAssociate()
  }, [triggerAutoAssociate])

  const handleOpenModal = useCallback(() => editor.openNew('connection'), [editor])
  const handleEdit = useCallback((profile: ConnectionProfile) => editor.openEdit('connection', profile), [editor])

  const handleDeleteClick = useCallback(
    async (profileId: string) => {
      await handleDelete(profileId)
      setDeleteConfirming(null)
    },
    [handleDelete]
  )

  const handleAutoConfigureCard = useCallback(async (profileId: string) => {
    setAutoConfiguringId(profileId)
    try {
      const result = await fetchJson<any>(
        `/api/v1/connection-profiles/${profileId}?action=auto-configure`,
        { method: 'POST' }
      )
      if (!result.ok) {
        showErrorToast(result.error || 'Auto-configure failed')
      } else {
        const applied = result.data?.autoConfigureResult
        showSuccessToast(
          applied?.pseudoToolMode === 'simple-json'
            ? 'Profile auto-configured; this route has no native tool calling, so tools now use Simple JSON'
            : 'Profile auto-configured successfully'
        )
        void refreshProfiles()
      }
    } catch (err) {
      showErrorToast(getErrorMessage(err, 'Auto-configure failed'))
    } finally {
      setAutoConfiguringId(null)
    }
  }, [refreshProfiles])

  if (loading) {
    return <LoadingState message="Loading connection profiles..." />
  }

  return (
    <div>
      {error && (
        <ErrorAlert
          message={error}
          onRetry={() => void refreshProfiles()}
          className="mb-4"
        />
      )}

      {apiKeys.length === 0 && (
        <div className="qt-alert-warning mb-6">
          <p className="font-medium">No API keys found</p>
          <p className="qt-text-small">
            Add an API key on the Providers card, in the Connections group, before creating a connection profile.
          </p>
        </div>
      )}

      {/* Profiles List - always visible */}
      <ProfileList
        profiles={profiles}
        cheapDefaultProfileId={cheapDefaultProfileId}
        providers={providers}
        deleteConfirming={deleteConfirming}
        isDeleting={deleting}
        onEdit={handleEdit}
        onDelete={handleDeleteClick}
        onDeleteConfirmChange={setDeleteConfirming}
        onAddClick={handleOpenModal}
        onReorder={reorderProfiles}
        onResetSort={resetSort}
        onAutoConfigure={handleAutoConfigureCard}
        autoConfiguringId={autoConfiguringId}
      />
    </div>
  )
}
