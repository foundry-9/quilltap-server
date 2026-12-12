'use client'

import { useCallback } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useAutoAssociate } from '@/hooks/useAutoAssociate'
import { apiErrorMessage } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useEmbeddingProfilesQuery } from '@/lib/hooks/use-profiles'
import type { EmbeddingProfile } from '../types'

interface UseEmbeddingProfilesResult {
  profiles: EmbeddingProfile[]
  loading: boolean
  error: string | null
  /** Re-read the profile list everywhere it is shown. */
  refreshProfiles: () => Promise<void>
  triggerAutoAssociate: () => Promise<void>
}

const EMPTY_PROFILES: EmbeddingProfile[] = []

/**
 * The Settings "by kind" embedding-profiles tab's data. The list is a shared
 * query (the same key the by-provider card and the chat-settings pickers
 * read), so a profile created or deleted here shows everywhere. The editor
 * reads its own providers and keys (`components/profiles/`).
 */
export function useEmbeddingProfiles(): UseEmbeddingProfilesResult {
  const queryClient = useQueryClient()
  const profilesQuery = useEmbeddingProfilesQuery<EmbeddingProfile>({ refetchOnMount: 'always' })

  const triggerAutoAssociate = useAutoAssociate()

  const refreshProfiles = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.embeddingProfiles.all })
  }, [queryClient])

  return {
    profiles: profilesQuery.data ?? EMPTY_PROFILES,
    loading: profilesQuery.isPending,
    error: profilesQuery.error ? apiErrorMessage(profilesQuery.error, 'Failed to fetch profiles') : null,
    refreshProfiles,
    triggerAutoAssociate,
  }
}
