'use client'

import { useEffect } from 'react'
import { SectionHeader } from '@/components/ui/SectionHeader'
import { LoadingState } from '@/components/ui/LoadingState'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import { useModalState } from '@/hooks/useModalState'
import { useEmbeddingProfiles } from './hooks/useEmbeddingProfiles'
import { ProfileModal } from './ProfileModal'
import { ProfileList } from './ProfileList'
import type { EmbeddingProfile } from './types'

/**
 * Main embedding profiles settings tab component
 */
export default function EmbeddingProfilesTab() {
  // Data hook
  const {
    profiles,
    apiKeys,
    embeddingModels,
    embeddingProviders,
    providersLoadError,
    retryProviders,
    loading: initialLoading,
    error: loadError,
    refreshProfiles,
    triggerAutoAssociate,
  } = useEmbeddingProfiles()

  const {
    isOpen: isModalOpen,
    payload: editingProfile,
    openModal,
    closeModal: handleCloseModal,
    handleSuccess: handleModalSuccess,
  } = useModalState<EmbeddingProfile>(() => refreshProfiles())

  // Trigger auto-association on mount (fire and forget). The callback is
  // stable, so this runs once.
  useEffect(() => {
    triggerAutoAssociate()
  }, [triggerAutoAssociate])

  const handleEdit = (profile: EmbeddingProfile) => openModal(profile)
  const handleOpenModal = () => openModal()

  // Show loading state during initial load
  if (initialLoading) {
    return <LoadingState message="Loading embedding profiles..." />
  }

  return (
    <div className="space-y-6">
      {/* Header with description and action */}
      <div>
        <SectionHeader
          title="Embedding Profiles"
          level="h2"
          action={{
            label: 'New Profile',
            onClick: handleOpenModal,
          }}
        />
        <p className="qt-text-small qt-text-secondary">
          Manage text embedding connections for semantic search (OpenAI or Ollama)
        </p>
      </div>

      {/* Load error alert */}
      {loadError && (
        <ErrorAlert
          message={loadError}
          onRetry={() => void refreshProfiles()}
        />
      )}

      {/* Profiles List - always visible */}
      <ProfileList
        profiles={profiles}
        onEdit={handleEdit}
        onAdd={handleOpenModal}
        onProfilesChange={refreshProfiles}
      />

      {/* Mounted only while open, so every opening starts fresh — a shared
          'new' key kept the last session's fetched models (#294) */}
      {isModalOpen && (
      <ProfileModal
        key={editingProfile?.id || 'new'}
        isOpen={isModalOpen}
        onClose={handleCloseModal}
        onSuccess={handleModalSuccess}
        profile={editingProfile}
        apiKeys={apiKeys}
        embeddingModels={embeddingModels}
        embeddingProviders={embeddingProviders}
        providersLoadError={providersLoadError}
        onRetryProviders={retryProviders}
      />
      )}
    </div>
  )
}
