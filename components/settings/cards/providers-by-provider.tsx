'use client'

/**
 * Providers → *By provider* view (D10).
 *
 * One collapsible card per configured provider — a provider with a key, or one
 * any connection, image or embedding profile names — showing its keys (the
 * same rows, and the same Test / Delete actions, the API Keys card shows), then
 * every profile that uses it with a kind badge and a persona badge, and an Add
 * menu that opens the existing key / profile modals with the provider
 * preselected. An *Add a provider* card closes the list.
 *
 * Every list is read once, here, through the same `queryKeys` the rest of the
 * page uses; the per-provider cards are views over that one read. The modals
 * are the kind cards' own, hosted once at this level.
 *
 * @module components/settings/cards/providers-by-provider
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import {
  useApiKeysQuery,
  useConnectionProfilesQuery,
  useEmbeddingProfilesQuery,
  useImageProfilesQuery,
  useProvidersQuery,
  providersLoadErrorMessage,
} from '@/lib/hooks/use-profiles'
import { getErrorMessage } from '@/lib/error-utils'
import { providerAcceptsApiKey } from '@/lib/llm/api-key-support'
import LoadingState from '@/components/ui/LoadingState'
import ErrorAlert from '@/components/ui/ErrorAlert'
import { Icon } from '@/components/ui/icon'
import { ProviderIcon } from '@/components/providers/ProviderIcon'
import { ItemActionMenu, type MenuEntryLike } from '@/components/item-browser/ItemActionMenu'
import { PersonaBadge } from '@/components/settings/PersonaBadge'
import type { SettingsPersona } from '@/lib/settings/registry'
import { ApiKeyModal } from '@/components/settings/api-keys/ApiKeyModal'
import { ApiKeyCard, type ApiKeyListItem } from '@/components/settings/api-keys/ApiKeyCard'
import { useApiKeyActions } from '@/components/settings/api-keys/hooks/useApiKeyActions'
import { useConnectionProfileModal } from '@/components/settings/connection-profiles/useConnectionProfileModal'
import type { ConnectionProfile, ProviderConfig } from '@/components/settings/connection-profiles/types'
import { ImageProfileModal } from '@/components/image-profiles/ImageProfileModal'
import { ProfileModal as EmbeddingProfileModal } from '@/components/settings/embedding-profiles/ProfileModal'
import { selectEmbeddingProviders } from '@/components/settings/embedding-profiles/hooks/useEmbeddingProfiles'
import type { EmbeddingModel, EmbeddingProfile } from '@/components/settings/embedding-profiles/types'
import {
  COURIER_PROVIDER_GROUP,
  groupByProvider,
  PROVIDER_PROFILE_KIND_LABELS,
  type ProviderGroup,
  type ProviderProfileKind,
} from './provider-groups'
import { slugify } from '@/lib/utils/slug'

/** An image profile as `GET /api/v1/image-profiles` lists it. */
interface ImageProfile {
  id: string
  name: string
  provider: string
  apiKeyId?: string
  baseUrl?: string
  modelName: string
  parameters: Record<string, any>
  isDefault: boolean
  isDangerousCompatible?: boolean
}

/** A provider as `GET /api/v1/providers` lists it (LLM and search plugins alike). */
type ProviderListing = ProviderConfig & { type?: string; kinds?: string[]; description?: string }

type Group = ProviderGroup<ApiKeyListItem, ConnectionProfile, ImageProfile, EmbeddingProfile>

/** Who answers for each row kind (D1's persona mixing, inside one card). */
const KIND_PERSONA: Record<ProviderProfileKind, SettingsPersona> = {
  connection: 'forge',
  image: 'lantern',
  embedding: 'commonplace-book',
}

const EMPTY: never[] = []

/** What the Courier's card is called; it is not a provider the list knows. */
const COURIER_DISPLAY_NAME = 'The Courier'

/** The Courier's card offers a Courier connection profile and nothing else. */
const COURIER_OFFERS: Record<'key' | ProviderProfileKind, boolean> = {
  key: false,
  connection: true,
  image: false,
  embedding: false,
}

/** The DOM id of a provider's card, so a link (an attention chip) can land on it. */
export function providerCardDomId(provider: string): string {
  return `provider-${slugify(provider, { trimSeparators: false })}`
}

type ModalRequest =
  | { kind: 'key'; provider?: string }
  | { kind: 'image'; provider?: string; profile?: ImageProfile }
  | { kind: 'embedding'; provider?: string; profile?: EmbeddingProfile }
  | null

export function ProvidersByProvider({ focusProvider }: { focusProvider?: string | null } = {}) {
  const queryClient = useQueryClient()

  // One read per list, shared with every other reader of the same key
  // (`lib/hooks/use-profiles.ts`). A remount refetches, as a belt to the
  // writers' invalidation.
  const keysQuery = useApiKeysQuery<ApiKeyListItem>({ refetchOnMount: 'always' })
  const connectionQuery = useConnectionProfilesQuery<ConnectionProfile>({ refetchOnMount: 'always' })
  const imageQuery = useImageProfilesQuery<ImageProfile>({ refetchOnMount: 'always' })
  const embeddingQuery = useEmbeddingProfilesQuery<EmbeddingProfile>({ refetchOnMount: 'always' })
  const providersQuery = useProvidersQuery<ProviderListing>()

  const apiKeys = keysQuery.data ?? EMPTY
  const connectionProfiles = connectionQuery.data ?? EMPTY
  const imageProfiles = imageQuery.data ?? EMPTY
  const embeddingProfiles = embeddingQuery.data ?? EMPTY
  const providers = providersQuery.data ?? EMPTY

  const groups = useMemo(() => {
    const grouped = groupByProvider({
      keys: apiKeys,
      connection: connectionProfiles,
      image: imageProfiles,
      embedding: embeddingProfiles,
    })
    const label = (name: string) => providers.find((p) => p.name === name)?.displayName || name
    // The Courier calls no provider, so it stands apart: after every API provider.
    const isCourier = (name: string) => (name === COURIER_PROVIDER_GROUP ? 1 : 0)
    return grouped.sort(
      (a, b) => isCourier(a.provider) - isCourier(b.provider) || label(a.provider).localeCompare(label(b.provider)),
    )
  }, [apiKeys, connectionProfiles, imageProfiles, embeddingProfiles, providers])

  const displayName = useCallback(
    (name: string) =>
      name === COURIER_PROVIDER_GROUP
        ? COURIER_DISPLAY_NAME
        : providers.find((p) => p.name === name)?.displayName || name,
    [providers],
  )

  // --- Modals: the kind cards' own, hosted once here -------------------------

  const refreshKeys = useCallback(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.apiKeys.all }),
    [queryClient],
  )
  const keyActions = useApiKeyActions(refreshKeys)

  const [request, setRequest] = useState<ModalRequest>(null)
  // Bumped per opening: the image and embedding modals seed their forms at
  // mount, so each opening gets a fresh one.
  const [openSeq, setOpenSeq] = useState(0)
  const open = useCallback((next: NonNullable<ModalRequest>) => {
    setOpenSeq((n) => n + 1)
    setRequest(next)
  }, [])
  const closeModal = useCallback(() => setRequest(null), [])

  const providersLoadError = providersLoadErrorMessage(providersQuery.error)
  const { refetch: refetchProviders } = providersQuery
  const retryProviders = useCallback(() => void refetchProviders(), [refetchProviders])

  const connectionModal = useConnectionProfileModal({
    profiles: connectionProfiles,
    apiKeys,
    providers,
    providersLoadError,
    onRetryProviders: retryProviders,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.connectionProfiles.all })
      void refreshKeys()
    },
  })

  // The embedding modal's catalogue is read only once someone opens it.
  const wantsEmbeddingModal = request?.kind === 'embedding'
  const embeddingModelsQuery = useQuery({
    queryKey: queryKeys.embeddingProfiles.models,
    queryFn: ({ signal }) =>
      apiFetch<Record<string, EmbeddingModel[]>>('/api/v1/embedding-profiles?action=list-models', { signal }),
    enabled: wantsEmbeddingModal,
  })
  const embeddingProviders = useMemo(() => selectEmbeddingProviders(providers), [providers])
  const embeddingCatalogueSettled = !embeddingModelsQuery.isPending && !providersQuery.isPending

  // --- What the Add menu may offer for a provider ----------------------------

  const offers = useCallback(
    (provider: string): Record<'key' | ProviderProfileKind, boolean> => {
      if (provider === COURIER_PROVIDER_GROUP) return COURIER_OFFERS
      const listing = providers.find((p) => p.name === provider)
      // A provider the list does not know (not loaded, or a plugin gone) is not
      // evidence against any kind; the modal's own picker has the last word.
      // The embedding modal's picker lists only the catalogue's embedding
      // providers, so once the list has loaded an unknown name is not one.
      if (!listing) {
        return {
          key: true,
          connection: true,
          image: true,
          embedding: !providersQuery.data,
        }
      }
      const isLlm = (listing.type ?? 'llm') === 'llm'
      return {
        key: providerAcceptsApiKey(listing.configRequirements),
        connection: isLlm && listing.capabilities?.chat !== false,
        image: isLlm && listing.capabilities?.imageGeneration === true,
        embedding: listing.kinds ? listing.kinds.includes('embedding') : listing.capabilities?.embeddings === true,
      }
    },
    [providers, providersQuery.data],
  )

  const loadError = keysQuery.error || connectionQuery.error || imageQuery.error || embeddingQuery.error
  const loading =
    keysQuery.isPending || connectionQuery.isPending || imageQuery.isPending || embeddingQuery.isPending

  if (loading && !loadError) {
    return <LoadingState message="Loading providers..." />
  }

  return (
    <div className="space-y-4">
      {loadError && (
        <ErrorAlert
          message={getErrorMessage(loadError, 'Failed to load providers')}
          onRetry={() => {
            void keysQuery.refetch()
            void connectionQuery.refetch()
            void imageQuery.refetch()
            void embeddingQuery.refetch()
          }}
        />
      )}

      {keyActions.deleteError && <ErrorAlert message={keyActions.deleteError} />}

      {groups.map((group) => (
        <ProviderCard
          key={group.provider}
          focused={!!focusProvider && focusProvider === group.provider}
          group={group}
          displayName={displayName(group.provider)}
          keyActions={keyActions}
          offers={offers(group.provider)}
          onAdd={(kind) => {
            if (kind === 'connection') {
              connectionModal.openNew(group.provider)
            } else {
              open({ kind, provider: group.provider })
            }
          }}
          onOpenProfile={(entry) => {
            if (entry.kind === 'connection') {
              connectionModal.openEdit(entry.profile)
            } else if (entry.kind === 'image') {
              open({ kind: 'image', profile: entry.profile })
            } else {
              open({ kind: 'embedding', profile: entry.profile })
            }
          }}
        />
      ))}

      <AddProviderCard hasProviders={groups.length > 0} onAddKey={() => open({ kind: 'key' })} />

      {/* The kind cards' modals, unchanged */}
      <ApiKeyModal
        isOpen={request?.kind === 'key'}
        onClose={closeModal}
        onSuccess={() => void refreshKeys()}
        initialProvider={request?.kind === 'key' ? request.provider : undefined}
      />

      {connectionModal.modal}

      {request?.kind === 'image' && (
        <ImageProfileModal
          key={`image-${openSeq}`}
          isOpen
          onClose={closeModal}
          onSuccess={() => void queryClient.invalidateQueries({ queryKey: queryKeys.imageProfiles.all })}
          profile={request.profile}
          apiKeys={apiKeys}
          initialProvider={request.provider}
        />
      )}

      {request?.kind === 'embedding' && embeddingCatalogueSettled && (
        <EmbeddingProfileModal
          key={`embedding-${openSeq}`}
          isOpen
          onClose={closeModal}
          onSuccess={() => void queryClient.invalidateQueries({ queryKey: queryKeys.embeddingProfiles.all })}
          profile={request.profile ?? null}
          apiKeys={apiKeys}
          embeddingModels={embeddingModelsQuery.data ?? {}}
          embeddingProviders={embeddingProviders}
          providersLoadError={providersLoadError}
          onRetryProviders={retryProviders}
          initialProvider={request.provider}
        />
      )}
    </div>
  )
}

// --- One provider -------------------------------------------------------------

interface ProviderCardProps {
  /** Open and scroll to this card whenever it becomes the target (an attention chip's). */
  focused?: boolean
  group: Group
  displayName: string
  keyActions: ReturnType<typeof useApiKeyActions>
  offers: Record<'key' | ProviderProfileKind, boolean>
  onAdd: (kind: 'key' | ProviderProfileKind) => void
  onOpenProfile: (entry: Group['profiles'][number]) => void
}

function ProviderCard({ focused, group, displayName, keyActions, offers, onAdd, onOpenProfile }: ProviderCardProps) {
  const [isOpen, setIsOpen] = useState(!!focused)
  const sectionRef = useRef<HTMLElement>(null)
  // A chip clicked while this card is already mounted must open it, not only
  // scroll to it (#287): adjust state during render when `focused` turns on.
  const [seenFocused, setSeenFocused] = useState(!!focused)
  if (!!focused !== seenFocused) {
    setSeenFocused(!!focused)
    if (focused) setIsOpen(true)
  }
  useEffect(() => {
    if (!focused) return
    requestAnimationFrame(() => sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }, [focused])
  const domId = providerCardDomId(group.provider)
  const bodyId = `${domId}-body`
  const headingId = `${domId}-heading`

  const isCourier = group.provider === COURIER_PROVIDER_GROUP
  const summary = [
    // The Courier carries requests by hand; a key count would only mislead.
    isCourier ? 'carried by hand' : group.keys.length === 1 ? '1 key' : `${group.keys.length} keys`,
    group.profiles.length === 1 ? '1 profile' : `${group.profiles.length} profiles`,
  ].join(' · ')

  const entries: MenuEntryLike[] = [
    { key: 'key', label: 'API key', onSelect: () => onAdd('key'), disabled: !offers.key },
    { key: 'connection', label: 'Connection profile', onSelect: () => onAdd('connection'), disabled: !offers.connection },
    { key: 'image', label: 'Image profile', onSelect: () => onAdd('image'), disabled: !offers.image },
    { key: 'embedding', label: 'Embedding profile', onSelect: () => onAdd('embedding'), disabled: !offers.embedding },
  ]

  return (
    <section ref={sectionRef} className="qt-settings-provider-card" id={domId} aria-labelledby={headingId} data-provider={group.provider}>
      <button
        type="button"
        className="qt-settings-provider-card-header"
        aria-expanded={isOpen}
        aria-controls={bodyId}
        onClick={() => setIsOpen((v) => !v)}
      >
        <span className="qt-settings-provider-card-identity">
          {!isCourier && <ProviderIcon provider={group.provider} decorative />}
          <span className="min-w-0">
            <span id={headingId} className="qt-settings-provider-card-title block">{displayName}</span>
            <span className="qt-settings-provider-card-summary block">{summary}</span>
          </span>
        </span>
        <Icon
          name="chevron-down"
          className={`w-5 h-5 qt-settings-provider-card-chevron ${isOpen ? 'qt-settings-provider-card-chevron-open' : ''}`}
        />
      </button>

      {isOpen && (
        <div className="qt-settings-provider-card-body" id={bodyId}>
          <div className="flex items-center justify-end">
            <ItemActionMenu
              entries={entries}
              label={`Add to ${displayName}`}
              trigger={{ content: '+ Add', ariaLabel: `Add to ${displayName}`, className: 'qt-button-secondary qt-button-sm' }}
            />
          </div>

          {group.keys.length > 0 && (
            <div>
              <h4 className="qt-text-label mb-2">Keys</h4>
              <div className="qt-card-grid-auto">
                {group.keys.map((key) => (
                  <ApiKeyCard
                    key={key.id}
                    apiKey={key}
                    actions={keyActions}
                    headerExtra={<PersonaBadge persona="saquel" />}
                  />
                ))}
              </div>
            </div>
          )}

          <div>
            <h4 className="qt-text-label mb-2">Profiles</h4>
            {group.profiles.length === 0 ? (
              <p className="qt-text-small qt-text-muted">No profiles use {displayName} yet.</p>
            ) : (
              <ul className="qt-settings-provider-profile-list">
                {group.profiles.map((entry) => (
                  <li key={`${entry.kind}-${entry.profile.id}`}>
                    <button
                      type="button"
                      className="qt-settings-provider-profile-row"
                      data-kind={entry.kind}
                      onClick={() => onOpenProfile(entry)}
                    >
                      <span className="qt-settings-provider-kind-badge">
                        {PROVIDER_PROFILE_KIND_LABELS[entry.kind]}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{entry.profile.name}</span>
                        {entry.profile.modelName && (
                          <span className="qt-settings-provider-profile-model block">{entry.profile.modelName}</span>
                        )}
                      </span>
                      <PersonaBadge persona={KIND_PERSONA[entry.kind]} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

// --- Add a provider -------------------------------------------------------------

function AddProviderCard({ hasProviders, onAddKey }: { hasProviders: boolean; onAddKey: () => void }) {
  return (
    <section className="qt-settings-provider-card qt-settings-provider-card-add p-4" aria-labelledby="provider-add-heading">
      <h4 id="provider-add-heading" className="qt-settings-provider-card-title">Add a provider</h4>
      <p className="qt-text-small qt-text-muted mt-1 mb-3">
        {hasProviders
          ? 'Bring another provider aboard with its key, or let the Setup Wizard walk you through it.'
          : 'No providers yet. Add a key, or let the Setup Wizard walk you through it.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="qt-button-primary qt-button-sm" onClick={onAddKey}>
          Add an API key
        </button>
        <Link href="/settings/wizard" className="qt-button-secondary qt-button-sm">
          Open the Setup Wizard
        </Link>
      </div>
    </section>
  )
}
