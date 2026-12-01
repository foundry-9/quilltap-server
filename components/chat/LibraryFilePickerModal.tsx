'use client'

/**
 * LibraryFilePickerModal Component
 *
 * Two-step modal for picking a file from anywhere the user has files —
 * the general shelves, their own photo gallery, project files, or any of the
 * database-backed document stores in the system — and attaching it to the
 * current chat. Every pick is a store file, pinned to the chat by a Librarian
 * announcement (`?action=attach-mount-file`).
 *
 * Step 1 ("scope"): pick a source.
 * Step 2 ("browse-project" | "browse-gallery" | "browse-mount"): browse the
 *   selected source. The Gallery view is a custom thumbnail grid backed by
 *   `/api/v1/photos`; a project or a document store opens in the
 *   Scriptorium's folder browser (pick mode). General is the Quilltap
 *   Uploads store, browsed like any other.
 */

import { useState, useEffect, useCallback } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { apiFetch, apiErrorMessage } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { useDocumentStoresQuery } from '@/lib/hooks/use-document-stores'
import { useProjectsQuery } from '@/lib/hooks/use-projects'
import { useCharacterPhotosQuery } from '@/components/images/embedded-gallery/hooks/useCharacterPhotosQuery'
import { showSuccessToast, showErrorToast } from '@/lib/toast'
import { BaseModal } from '@/components/ui/BaseModal'
import { HiddenImageTile, useImagesHidden } from '@/components/quick-hide/images-hidden-context'
import { DocumentStoreBrowser } from '@/components/document-browser/DocumentStoreBrowser'
import { ProjectStoreBrowser } from '@/components/document-browser/ProjectStoreBrowser'
import type { DocumentEntry } from '@/components/document-browser/useDocumentStoreSource'

interface LibraryFilePickerModalProps {
  isOpen: boolean
  onClose: () => void
  chatId: string
  /**
   * Called when a file (a store's, a project's, a general one or a gallery
   * photo) has been pinned to the chat via a Librarian announcement. There is
   * no composer-tray hand-off — the announcement is already in the
   * transcript — so the parent should refetch the chat to reveal it.
   */
  onMountFileAttached?: () => void
}

interface Project {
  id: string
  name: string
  icon?: string
  color?: string
}

interface MountPointSummary {
  id: string
  name: string
  mountType: 'filesystem' | 'obsidian' | 'database'
  storeType: 'documents' | 'character'
  enabled: boolean
  /** The Quilltap Uploads store: the picker's General source. */
  isUploadsStore?: boolean
}

interface GalleryEntry {
  linkId: string
  mountPointId: string
  relativePath: string
  fileName: string
  blobUrl: string
  mimeType: string | null
  caption: string | null
  keptAt: string
  generationPromptExcerpt?: string
}

interface GalleryResponse {
  entries: GalleryEntry[]
  total: number
  hasMore: boolean
}

interface PhotoAlbumOption {
  mountPointId: string
  name: string
  kind: 'character' | 'project' | 'document-store' | 'general'
  characterId?: string
  participantId?: string
  isUserCharacter?: boolean
  isDefault?: boolean
}

interface PhotoAlbumsResponse {
  albums: PhotoAlbumOption[]
}

type Step = 'scope' | 'browse-project' | 'browse-gallery' | 'browse-mount'

interface AttachMountFileVars {
  mountPointId: string
  relativePath: string
  /** The name the success toast gives the file. */
  displayName: string
  /** What was being attached, for the failure log. */
  what: 'file' | 'store file' | 'gallery photo'
  /** The toast when the server gives no reason. */
  failureToast: string
}

export default function LibraryFilePickerModal({
  isOpen,
  onClose,
  chatId,
  onMountFileAttached,
}: Readonly<LibraryFilePickerModalProps>) {
  const [step, setStep] = useState<Step>('scope')
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null)
  const [selectedScopeName, setSelectedScopeName] = useState<string>('')
  const [selectedMount, setSelectedMount] = useState<MountPointSummary | null>(null)

  const { data: projectsData, isLoading: projectsLoading } = useProjectsQuery<Project>({ enabled: isOpen })
  const projects = projectsData ?? []

  const { data: mountsData, isLoading: mountsLoading } =
    useDocumentStoresQuery<MountPointSummary>({ enabled: isOpen })
  // General is the Quilltap Uploads store; it gets its own card, so it is
  // left out of the store list below.
  const generalStore = (mountsData ?? []).find(mp => mp.isUploadsStore) ?? null
  // Show database-backed stores that aren't private character vaults — those
  // are managed via the character optimizer / Aurora tab and are conceptually
  // off-limits for the human composer.
  const docStores = (mountsData ?? []).filter(
    mp => mp.enabled && mp.mountType === 'database' && mp.storeType !== 'character' && !mp.isUploadsStore
  )

  // "My Gallery" routes to the user's active persona vault for this chat —
  // the same `photos/` folder Aurora's character page shows. Falls back to
  // the global Quilltap Uploads gallery when no user persona is set.
  const { data: albumsData } = useQuery({
    queryKey: queryKeys.chats.photoAlbums(chatId),
    queryFn: ({ signal }) =>
      apiFetch<PhotoAlbumsResponse>(`/api/v1/chats/${chatId}?action=photo-albums`, { signal }),
    enabled: isOpen,
  })

  // "Group Files" — document stores belonging to groups the user-persona
  // character(s) in this chat are members of.
  const { data: groupStoresData, isLoading: groupStoresLoading } = useQuery({
    queryKey: queryKeys.chats.groupStores(chatId),
    queryFn: ({ signal }) =>
      apiFetch<{ stores: MountPointSummary[] }>(`/api/v1/chats/${chatId}?action=group-stores`, { signal }),
    enabled: isOpen,
  })
  const groupStores = groupStoresData?.stores || []
  const userPersonaAlbum =
    albumsData?.albums.find(a => a.kind === 'character' && a.isUserCharacter && a.isDefault) ??
    albumsData?.albums.find(a => a.kind === 'character' && a.isUserCharacter) ??
    null

  // Reset state when modal closes (modal-reset pattern)
  useEffect(() => {
    if (!isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- modal reset fires only on open; parent renders unconditionally
      setStep('scope')
      setSelectedProjectId(null)
      setSelectedScopeName('')
      setSelectedMount(null)
    }
  }, [isOpen])

  // A Scriptorium file (a store's, a project's or a gallery photo) is pinned
  // to the chat by a Librarian announcement; there is no composer hand-off.
  const { mutate: attachMountFile, isPending: attachPending } = useMutation({
    mutationFn: (vars: AttachMountFileVars) =>
      apiFetch(`/api/v1/chats/${chatId}/files?action=attach-mount-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mountPointId: vars.mountPointId, relativePath: vars.relativePath }),
      }),
    onSuccess: (_data, vars) => {
      showSuccessToast(`Attached "${vars.displayName}" — the Librarian has noted it`)
      onMountFileAttached?.()
      onClose()
    },
    onError: (error, vars) => {
      const errorMessage = apiErrorMessage(error, '')
      console.error(`[LibraryFilePickerModal] Failed to attach ${vars.what}`, {
        chatId,
        mountPointId: vars.mountPointId,
        relativePath: vars.relativePath,
        error: errorMessage,
      })
      showErrorToast(errorMessage || vars.failureToast)
    },
  })

  const linking = attachPending

  const handleProjectScopeSelect = useCallback(
    (projectId: string, name: string) => {
      setSelectedProjectId(projectId)
      setSelectedScopeName(name)
      setSelectedMount(null)
      setStep('browse-project')
    },
    []
  )

  const handleGalleryScopeSelect = useCallback(() => {
    setSelectedScopeName('My Gallery')
    setStep('browse-gallery')
  }, [])

  const handleMountScopeSelect = useCallback((mount: MountPointSummary, name: string = mount.name) => {
    setSelectedMount(mount)
    setSelectedScopeName(name)
    setStep('browse-mount')
  }, [])

  // A file picked in the store browser (a project's store or any other).
  const handlePickEntry = useCallback(
    (entry: DocumentEntry) => {
      if (linking) return
      attachMountFile({
        mountPointId: entry.mountPointId,
        relativePath: entry.relativePath,
        displayName: entry.fileName,
        what: 'store file',
        failureToast: 'Failed to attach file',
      })
    },
    [linking, attachMountFile]
  )

  const handleGalleryPick = useCallback(
    (entry: GalleryEntry) => {
      if (linking) return
      attachMountFile({
        mountPointId: entry.mountPointId,
        relativePath: entry.relativePath,
        displayName: entry.caption || entry.fileName,
        what: 'gallery photo',
        failureToast: 'Failed to attach photo',
      })
    },
    [linking, attachMountFile]
  )

  const handleBack = useCallback(() => {
    setStep('scope')
    setSelectedMount(null)
  }, [])

  const title =
    step === 'scope'
      ? 'Choose File Source'
      : `Browse Files — ${selectedScopeName}`

  const footer =
    step !== 'scope' ? (
      <div className="flex justify-between">
        <button
          onClick={handleBack}
          disabled={linking}
          className="qt-button qt-button-secondary"
        >
          Back
        </button>
        <button
          onClick={onClose}
          disabled={linking}
          className="qt-button qt-button-secondary"
        >
          Cancel
        </button>
      </div>
    ) : (
      <div className="flex justify-end">
        <button onClick={onClose} className="qt-button qt-button-secondary">
          Cancel
        </button>
      </div>
    )

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title={title}
      footer={footer}
      maxWidth="4xl"
      closeOnClickOutside={!linking}
      closeOnEscape={!linking}
    >
      {step === 'scope' && (
        <ScopePicker
          projects={projects}
          docStores={docStores}
          groupStores={groupStores}
          projectsLoading={projectsLoading}
          mountsLoading={mountsLoading}
          groupStoresLoading={groupStoresLoading}
          userPersonaName={userPersonaAlbum?.name ?? null}
          onPickGeneral={generalStore ? () => handleMountScopeSelect(generalStore, 'General') : null}
          onPickGallery={handleGalleryScopeSelect}
          onPickProject={handleProjectScopeSelect}
          onPickMount={handleMountScopeSelect}
        />
      )}

      {step === 'browse-project' && selectedProjectId && (
        <div className="min-h-[50vh] relative">
          {linking && <LinkingOverlay />}
          <div className="p-2">
            <ProjectStoreBrowser projectId={selectedProjectId} onPickFile={handlePickEntry} scrollList />
          </div>
        </div>
      )}

      {step === 'browse-mount' && selectedMount && (
        <div className="min-h-[50vh] relative">
          {linking && <LinkingOverlay />}
          <div className="p-2">
            <DocumentStoreBrowser
              key={selectedMount.id}
              storeId={selectedMount.id}
              onPickFile={handlePickEntry}
              scrollList
            />
          </div>
        </div>
      )}

      {step === 'browse-gallery' && (
        <GalleryPanel
          userPersona={userPersonaAlbum}
          onPick={handleGalleryPick}
          linking={linking}
        />
      )}
    </BaseModal>
  )
}

function ScopePicker({
  projects,
  docStores,
  groupStores,
  projectsLoading,
  mountsLoading,
  groupStoresLoading,
  userPersonaName,
  onPickGeneral,
  onPickGallery,
  onPickProject,
  onPickMount,
}: {
  projects: Project[]
  docStores: MountPointSummary[]
  groupStores: MountPointSummary[]
  projectsLoading: boolean
  mountsLoading: boolean
  groupStoresLoading: boolean
  userPersonaName: string | null
  /** Null until the store list says which store is General. */
  onPickGeneral: (() => void) | null
  onPickGallery: () => void
  onPickProject: (id: string, name: string) => void
  onPickMount: (mount: MountPointSummary) => void
}) {
  const galleryTitle = userPersonaName ? `${userPersonaName}'s Photos` : 'My Gallery'
  const gallerySubtitle = userPersonaName
    ? `Photos saved to ${userPersonaName}'s vault`
    : "Photos you've saved from chats"
  return (
    <div className="space-y-4">
      <section className="space-y-2">
        {onPickGeneral && (
          <ScopeCard icon="📁" title="General" subtitle="Files not assigned to any project" onClick={onPickGeneral} />
        )}
        <ScopeCard icon="🖼️" title={galleryTitle} subtitle={gallerySubtitle} onClick={onPickGallery} />
      </section>

      {groupStores.length > 0 && (
        <section className="space-y-2">
          <h3 className="qt-text-label">Group Files</h3>
          {groupStores.map((store) => (
            <ScopeCard
              key={store.id}
              icon="👥"
              title={store.name}
              subtitle="Shared with your group"
              onClick={() => onPickMount(store)}
            />
          ))}
        </section>
      )}

      {groupStoresLoading && (
        <p className="qt-text-secondary py-2 text-center text-sm">Loading groups…</p>
      )}

      {projects.length > 0 && (
        <section className="space-y-2">
          <h3 className="qt-text-label">Projects</h3>
          {projects.map((project) => (
            <ScopeCard
              key={project.id}
              icon={project.icon || '📂'}
              title={project.name}
              onClick={() => onPickProject(project.id, project.name)}
            />
          ))}
        </section>
      )}

      {projectsLoading && (
        <p className="qt-text-secondary py-2 text-center text-sm">Loading projects…</p>
      )}

      {docStores.length > 0 && (
        <section className="space-y-2">
          <h3 className="qt-text-label">Document Stores</h3>
          {docStores.map((mount) => (
            <ScopeCard
              key={mount.id}
              icon="📚"
              title={mount.name}
              subtitle="Database-backed store"
              onClick={() => onPickMount(mount)}
            />
          ))}
        </section>
      )}

      {mountsLoading && (
        <p className="qt-text-secondary py-2 text-center text-sm">Loading document stores…</p>
      )}
    </div>
  )
}

function ScopeCard({
  icon,
  title,
  subtitle,
  onClick,
}: {
  icon: string
  title: string
  subtitle?: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      className="qt-card w-full text-left p-4 hover:qt-bg-surface-hover transition-colors cursor-pointer flex items-center gap-3"
    >
      <span className="text-xl">{icon}</span>
      <div>
        <div className="font-medium qt-text">{title}</div>
        {subtitle && <div className="qt-text-muted text-sm">{subtitle}</div>}
      </div>
    </button>
  )
}

function GalleryPanel({
  userPersona,
  onPick,
  linking,
}: {
  userPersona: PhotoAlbumOption | null
  onPick: (entry: GalleryEntry) => void
  linking: boolean
}) {
  // Same `photos/` folder Aurora's character page reads when a user persona is
  // set (its one album read); falls back to the global Quilltap Uploads gallery
  // otherwise. Only the query that applies is enabled.
  const personaCharacterId = userPersona?.characterId ?? ''
  const personaPhotos = useCharacterPhotosQuery(personaCharacterId, { enabled: Boolean(personaCharacterId) })
  const generalPhotos = useQuery({
    queryKey: queryKeys.photos.list({ limit: 200 }),
    queryFn: ({ signal }) => apiFetch<GalleryResponse>('/api/v1/photos?limit=200', { signal }),
    enabled: !personaCharacterId,
  })
  const { data, isLoading, error } = personaCharacterId ? personaPhotos : generalPhotos
  const entries: GalleryEntry[] = data?.entries ?? []
  // The Salon's quick-hide covers these thumbnails too (#290).
  const imagesHidden = useImagesHidden()

  if (isLoading) {
    return <p className="qt-text-secondary py-8 text-center">Loading your gallery…</p>
  }
  if (error) {
    return <p className="qt-text-destructive py-8 text-center">Couldn&rsquo;t load gallery: {String(error)}</p>
  }
  if (entries.length === 0) {
    return (
      <p className="qt-text-muted py-8 text-center text-sm">
        {userPersona
          ? `${userPersona.name}'s photo gallery is empty. Use Save Image on any chat message and pick ${userPersona.name} as the album to add photos here.`
          : 'Your gallery is empty. Save an image from any chat via "Save to my gallery" and it’ll appear here.'}
      </p>
    )
  }

  return (
    <div className="relative min-h-[50vh]">
      {linking && <LinkingOverlay />}
      <ul className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
        {entries.map((entry) => (
          <li key={entry.linkId}>
            <button
              type="button"
              onClick={() => onPick(entry)}
              disabled={linking}
              className="qt-card w-full text-left p-2 hover:qt-bg-surface-hover transition-colors cursor-pointer disabled:opacity-50"
              title={entry.caption || entry.fileName}
            >
              {imagesHidden ? (
                <span className="block h-32">
                  <HiddenImageTile label={entry.caption || entry.fileName} className="rounded" />
                </span>
              ) : (
                <img
                  src={entry.blobUrl}
                  alt={entry.caption || entry.fileName}
                  loading="lazy"
                  className="w-full h-32 object-cover rounded"
                />
              )}
              <p className="qt-text-xs qt-text-muted mt-2 truncate">
                {entry.caption || entry.generationPromptExcerpt || entry.fileName}
              </p>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

function LinkingOverlay() {
  return (
    <div className="absolute inset-0 bg-background/50 z-10 flex items-center justify-center">
      <p className="qt-text-secondary">Attaching…</p>
    </div>
  )
}
