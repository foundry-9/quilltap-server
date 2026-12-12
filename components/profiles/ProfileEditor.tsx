'use client'

/**
 * One opening of a profile editor, as the editor host asks for it: reads the
 * lists the editor works from (the provider catalogue, re-read on every
 * opening; the stored keys; the kind's own profiles) through the shared
 * queries, waits until each has answered or failed, and mounts the kind's
 * editor. A providers read that failed reaches the editor as its error with
 * Retry.
 *
 * @module components/profiles/ProfileEditor
 */

import { useCallback } from 'react'
import {
  providersLoadErrorMessage,
  useApiKeysQuery,
  useConnectionProfilesQuery,
  useEmbeddingProfilesQuery,
  useImageProfilesQuery,
  useProvidersQuery,
  type ApiKeyRow,
  type ImageProfileRow,
} from '@/lib/hooks/use-profiles'
import type { ProfileKind } from '@/lib/profiles/kinds'
import type { ConnectionProfile, ProviderConfig } from '@/components/settings/connection-profiles/types'
import type { EmbeddingProfile } from '@/components/settings/embedding-profiles/types'
import { ConnectionProfileEditor } from './ConnectionProfileEditor'
import { ImageProfileEditor, type ImageProviderRow } from './ImageProfileEditor'
import { EmbeddingProfileEditor } from './EmbeddingProfileEditor'

/** A row of each kind's list, as the editors read it. */
export interface ProfileRowOfKind {
  connection: ConnectionProfile
  image: ImageProfileRow
  embedding: EmbeddingProfile
}

/** What the host asks an editor to open. */
export type ProfileEditorRequest = {
  [K in ProfileKind]: {
    kind: K
    /** The stored profile to edit; null for a new one. */
    profile: ProfileRowOfKind[K] | null
    /** A new profile's provider (a provider card's Add menu). */
    provider?: string
  }
}[ProfileKind]

type CatalogueRow = ProviderConfig & ImageProviderRow

const NO_PROVIDERS: CatalogueRow[] = []
const NO_KEYS: ApiKeyRow[] = []
const NO_ROWS: never[] = []

export interface ProfileEditorProps {
  request: ProfileEditorRequest
  onClose: () => void
  /** A profile of `request.kind` was saved. */
  onSaved: () => void
}

export function ProfileEditor({ request, onClose, onSaved }: ProfileEditorProps) {
  const { kind } = request
  const providersQuery = useProvidersQuery<CatalogueRow>({ refetchOnMount: 'always' })
  const keysQuery = useApiKeysQuery<ApiKeyRow>()
  const connectionQuery = useConnectionProfilesQuery<ConnectionProfile>({ enabled: kind === 'connection' })
  const imageQuery = useImageProfilesQuery<ImageProfileRow>({ enabled: kind === 'image' })
  const embeddingQuery = useEmbeddingProfilesQuery<EmbeddingProfile>({ enabled: kind === 'embedding' })
  const profilesQuery = kind === 'connection' ? connectionQuery : kind === 'image' ? imageQuery : embeddingQuery

  const { refetch: refetchProviders } = providersQuery
  const retryProviders = useCallback(() => void refetchProviders(), [refetchProviders])

  // The editor computes what it opens with from these lists (the card's
  // provider, its only key), so it waits until each has answered or failed.
  if (providersQuery.isPending || keysQuery.isPending || profilesQuery.isPending) return null

  const shared = {
    initialProvider: request.provider,
    providers: providersQuery.data ?? NO_PROVIDERS,
    providersLoadError: providersLoadErrorMessage(providersQuery.error),
    onRetryProviders: retryProviders,
    apiKeys: keysQuery.data ?? NO_KEYS,
    onClose,
    onSaved,
  }

  switch (request.kind) {
    case 'connection':
      return (
        <ConnectionProfileEditor
          {...shared}
          profile={request.profile}
          profiles={connectionQuery.data ?? NO_ROWS}
        />
      )
    case 'image':
      return <ImageProfileEditor {...shared} profile={request.profile} profiles={imageQuery.data ?? NO_ROWS} />
    case 'embedding':
      return (
        <EmbeddingProfileEditor
          {...shared}
          profile={request.profile}
          profiles={embeddingQuery.data ?? NO_ROWS}
        />
      )
  }
}
