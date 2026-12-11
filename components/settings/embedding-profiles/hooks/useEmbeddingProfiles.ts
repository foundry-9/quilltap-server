'use client'

import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useAutoAssociate } from '@/hooks/useAutoAssociate'
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { providersLoadErrorMessage, useApiKeysQuery, useEmbeddingProfilesQuery, useProvidersQuery } from '@/lib/hooks/use-profiles'
import type { ApiKey, EmbeddingModel, EmbeddingProfile, EmbeddingProvider } from '../types'

/**
 * Provider info returned from the API
 */
export interface EmbeddingProviderInfo {
  name: EmbeddingProvider
  displayName: string
  requiresApiKey: boolean
  /**
   * The provider may hold a key without demanding one (a llama-server started
   * with `--api-key`). Absent means "the same answer as `requiresApiKey`".
   */
  acceptsApiKey?: boolean
  requiresBaseUrl: boolean
  /** Where the provider's server listens when Base URL is left empty. */
  baseUrlDefault?: string
  description?: string
}

interface UseEmbeddingProfilesResult {
  profiles: EmbeddingProfile[]
  apiKeys: ApiKey[]
  embeddingModels: Record<string, EmbeddingModel[]>
  /** Available embedding providers from the plugin system */
  embeddingProviders: EmbeddingProviderInfo[]
  /** Why the providers list could not be read (the modal shows it with Retry). */
  providersLoadError: string | null
  /** Read the providers list again. */
  retryProviders: () => void
  loading: boolean
  error: string | null
  /** Re-read the profile list everywhere it is shown. */
  refreshProfiles: () => Promise<void>
  triggerAutoAssociate: () => Promise<void>
}

/** A provider as `GET /api/v1/providers` lists it, as far as the embedding editor reads one. */
interface ProviderCatalogueRow {
  name: string
  displayName?: string
  description?: string
  kinds?: string[]
  configRequirements?: {
    requiresApiKey?: boolean
    acceptsApiKey?: boolean
    requiresBaseUrl?: boolean
    baseUrlDefault?: string
  }
}

/**
 * The provider catalogue's embedding providers, as the modal's provider
 * picker wants them. A `select` over the shared providers list
 * (`useProvidersQuery`), so every reader shares one request.
 */
export function selectEmbeddingProviders(rows: ProviderCatalogueRow[]): EmbeddingProviderInfo[] {
  return rows
    .filter((row) => row.kinds?.includes('embedding'))
    .map((row) => ({
      name: row.name as EmbeddingProvider,
      displayName: row.displayName || row.name,
      requiresApiKey: row.configRequirements?.requiresApiKey ?? false,
      ...(row.configRequirements?.acceptsApiKey !== undefined
        ? { acceptsApiKey: row.configRequirements.acceptsApiKey }
        : {}),
      requiresBaseUrl: row.configRequirements?.requiresBaseUrl ?? false,
      ...(row.configRequirements?.baseUrlDefault ? { baseUrlDefault: row.configRequirements.baseUrlDefault } : {}),
      ...(row.description ? { description: row.description } : {}),
    }))
}

const EMPTY_PROFILES: EmbeddingProfile[] = []
const EMPTY_KEYS: ApiKey[] = []
const EMPTY_MODELS: Record<string, EmbeddingModel[]> = {}
const EMPTY_PROVIDERS: EmbeddingProviderInfo[] = []

/**
 * The Settings "by kind" embedding-profiles tab's data. Every list is a
 * shared query (the same keys the by-provider card and the chat-settings
 * pickers read), so a profile created or deleted here shows everywhere.
 */
export function useEmbeddingProfiles(): UseEmbeddingProfilesResult {
  const queryClient = useQueryClient()
  const profilesQuery = useEmbeddingProfilesQuery<EmbeddingProfile>({ refetchOnMount: 'always' })
  const { data: apiKeys = EMPTY_KEYS } = useApiKeysQuery<ApiKey>()
  const { data: embeddingModels = EMPTY_MODELS } = useQuery({
    queryKey: queryKeys.embeddingProfiles.models,
    queryFn: ({ signal }) =>
      apiFetch<Record<string, EmbeddingModel[]>>('/api/v1/embedding-profiles?action=list-models', { signal }),
  })
  // The catalogue's embedding providers; when the read fails the modal says so.
  const providersQuery = useProvidersQuery<ProviderCatalogueRow, EmbeddingProviderInfo[]>({
    select: selectEmbeddingProviders,
  })
  const embeddingProviders = providersQuery.data ?? EMPTY_PROVIDERS
  const { refetch: refetchProviders } = providersQuery
  const retryProviders = useCallback(() => void refetchProviders(), [refetchProviders])

  const triggerAutoAssociate = useAutoAssociate()

  const refreshProfiles = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.embeddingProfiles.all })
  }, [queryClient])

  return {
    profiles: profilesQuery.data ?? EMPTY_PROFILES,
    apiKeys,
    embeddingModels,
    embeddingProviders,
    providersLoadError: providersLoadErrorMessage(providersQuery.error),
    retryProviders,
    loading: profilesQuery.isPending,
    error: profilesQuery.error ? apiErrorMessage(profilesQuery.error, 'Failed to fetch profiles') : null,
    refreshProfiles,
    triggerAutoAssociate,
  }
}
