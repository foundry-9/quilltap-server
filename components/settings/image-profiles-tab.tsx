'use client'

import { useEffect, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAsyncOperation } from '@/hooks/useAsyncOperation'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useApiKeysQuery, useImageProfilesQuery, useProvidersQuery, type ApiKeyRow, type ImageProfileRow } from '@/lib/hooks/use-profiles'
import { isProfileUsable, type ProviderKeyFacts } from '@/lib/profiles/usability'
import { findProvider } from '@/components/providers/find-provider'
import { useAutoAssociate } from '@/hooks/useAutoAssociate'
import { useModalState } from '@/hooks/useModalState'
import { fetchJson } from '@/lib/fetch-helpers'
import { ProviderBadge } from '@/components/providers/ProviderIcon'
import { ImageProfileModal } from '@/components/image-profiles/ImageProfileModal'
import { SectionHeader } from '@/components/ui/SectionHeader'
import { LoadingState } from '@/components/ui/LoadingState'
import { ErrorAlert } from '@/components/ui/ErrorAlert'
import { EmptyState } from '@/components/ui/EmptyState'
import { MissingApiKeyBadge } from '@/components/ui/MissingApiKeyBadge'
import { SettingsCard, SettingsCardBadge, SettingsCardMetadata } from '@/components/ui/SettingsCard'
import { compareTitles } from '@/lib/utils/title-sort'

type ApiKey = ApiKeyRow
type ImageProfile = ImageProfileRow

/** A provider as `GET /api/v1/providers` lists it, as far as the key question reads one. */
interface ProviderKeyRow extends ProviderKeyFacts {
  name: string
  legacyNames?: string[]
}

const EMPTY_PROFILES: ImageProfile[] = []
const EMPTY_KEYS: ApiKey[] = []
const EMPTY_PROVIDERS: ProviderKeyRow[] = []

export default function ImageProfilesTab() {
  const queryClient = useQueryClient()
  // Shared lists: a profile created or deleted here shows in every picker.
  const profilesQuery = useImageProfilesQuery<ImageProfile>({ refetchOnMount: 'always' })
  const { data: apiKeys = EMPTY_KEYS } = useApiKeysQuery<ApiKey>()
  // Provider facts for the missing-key warning: a profile whose provider
  // needs no key is not missing one. Until they load, every provider needs one.
  const { data: providers = EMPTY_PROVIDERS } = useProvidersQuery<ProviderKeyRow>()
  const profiles = profilesQuery.data ?? EMPTY_PROFILES
  const loadingProfiles = profilesQuery.isPending
  const profilesError = profilesQuery.error ? apiErrorMessage(profilesQuery.error, 'Failed to load profiles') : null
  const [deleteConfirming, setDeleteConfirming] = useState<string | null>(null)

  const {
    loading: deletingProfile,
    error: deleteError,
    execute: executeDelete,
  } = useAsyncOperation<void>()

  const triggerAutoAssociate = useAutoAssociate()

  // Trigger auto-association on mount (fire and forget)
  useEffect(() => {
    triggerAutoAssociate()
  }, [triggerAutoAssociate])

  const refreshProfiles = () => queryClient.invalidateQueries({ queryKey: queryKeys.imageProfiles.all })

  const {
    isOpen: isModalOpen,
    payload: editingProfile,
    openModal: handleOpenModal,
    closeModal: handleCloseModal,
    handleSuccess: handleModalSuccess,
  } = useModalState<ImageProfile>(() => refreshProfiles())

  const handleDelete = async (id: string) => {
    const result = await executeDelete(async () => {
      const response = await fetchJson(`/api/v1/image-profiles/${id}`, { method: 'DELETE' })
      if (!response.ok) {
        throw new Error(response.error || 'Failed to delete profile')
      }
    })

    if (result !== null) {
      setDeleteConfirming(null)
      await refreshProfiles()
    }
  }

  if (loadingProfiles) {
    return <LoadingState message="Loading image profiles..." />
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <SectionHeader
          title="Image Generation Profiles"
          count={profiles.length}
          level="h2"
          action={{
            label: 'New Profile',
            onClick: () => handleOpenModal(),
          }}
        />
        <p className="qt-text-small">
          Manage profiles for different image generation providers
        </p>
      </div>

      {/* Error Alert */}
      {(profilesError || deleteError) && (
        <ErrorAlert
          message={profilesError || deleteError || 'An error occurred'}
          onRetry={() => void refreshProfiles()}
        />
      )}

      {/* Profiles List */}
      <div className="qt-card-grid-auto">
        {profiles.length === 0 ? (
          <EmptyState
            title="No image profiles yet"
            description="Create a profile to start generating images with AI"
            action={{
              label: 'Create First Profile',
              onClick: () => handleOpenModal(),
            }}
          />
        ) : (
          profiles.slice().sort((a, b) => compareTitles(a.name, b.name)).map(profile => {
            // Build badges array
            const badges: SettingsCardBadge[] = []
            if (profile.isDefault) {
              badges.push({ text: 'Default', variant: 'success' })
            }
            if (profile.isDangerousCompatible) {
              badges.push({ text: 'Uncensored', variant: 'destructive' })
            }

            // Build metadata array
            const metadata: SettingsCardMetadata[] = [
              { label: 'Model', value: <span className="font-mono text-sm qt-text">{profile.modelName}</span> },
            ]
            if (profile.apiKey) {
              metadata.push({ label: 'API Key', value: profile.apiKey.label })
            }

            return (
              <SettingsCard
                key={profile.id}
                title={profile.name}
                badges={badges}
                metadata={metadata}
                actions={[
                  { label: 'Edit', onClick: () => handleOpenModal(profile), variant: 'secondary' },
                ]}
                deleteConfig={{
                  isConfirming: deleteConfirming === profile.id,
                  onConfirmChange: (confirming) => setDeleteConfirming(confirming ? profile.id : null),
                  onConfirm: () => handleDelete(profile.id),
                  message: 'Delete this profile?',
                  confirmLabel: 'Delete profile',
                  isDeleting: deletingProfile,
                }}
              >
                {/* Provider badge and missing API key warning */}
                <div className="flex items-center gap-2 mt-1 mb-2">
                  <ProviderBadge provider={profile.provider} />
                  {!isProfileUsable({ apiKeyId: profile.apiKey?.id ?? null }, findProvider(providers, profile.provider)) && (
                    <MissingApiKeyBadge />
                  )}
                </div>

                {/* Parameters Display */}
                {Object.keys(profile.parameters).length > 0 && (
                  <div className="mt-3 pt-3 border-t qt-border-default">
                    <p className="qt-text-xs uppercase mb-2">Parameters</p>
                    <div className="space-y-1">
                      {Object.entries(profile.parameters).map(([key, value]) => (
                        <div key={key} className="qt-text-xs">
                          <span className="font-mono">{key}:</span>{' '}
                          <span className="qt-text">
                            {typeof value === 'string' ? value : JSON.stringify(value)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </SettingsCard>
            )
          })
        )}
      </div>

      {/* Image Profile Modal - key ensures remount when switching profiles */}
      <ImageProfileModal
        key={editingProfile?.id || 'new'}
        isOpen={isModalOpen}
        onClose={handleCloseModal}
        onSuccess={handleModalSuccess}
        profile={editingProfile || undefined}
        apiKeys={apiKeys}
      />
    </div>
  )
}
