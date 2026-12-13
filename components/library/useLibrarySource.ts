'use client'

/**
 * What a Library view shows, as the browser sees it. `useLibrarySource(view)`
 * reads the view's source through the existing endpoints and query keys and
 * normalises every file to a `LibraryEntry`:
 *
 *  - **a store** (`{ kind: 'store' }`, and My Photos with one album chosen):
 *    the store is resolved (`useStoreRefId`: by id, Quilltap Uploads, a
 *    project's own store, a character's vault), then its record (with its
 *    capabilities) and listing are read under `queryKeys.mountPoints.store(id)`,
 *    which the `mountPoints` realtime topic invalidates. A view rooted at a
 *    folder (a character's album, an album at `photos/`) lists only what is
 *    under it, with folders relative to it.
 *  - **My Photos' roll-up** (`photo-albums` with no album): `GET
 *    /api/v1/photos` a page at a time under `queryKeys.photos.list`, which the
 *    `photos` topic invalidates; a search goes to the server (the gallery's
 *    own search: prompt, caption, scene, tags).
 *  - **Avatar Rolls**: `GET /api/v1/characters/[id]/avatar-rolls` under
 *    `queryKeys.characters.avatarRolls(id)`.
 *
 * The last two are *flat*: files from several stores, no folders. Every
 * entry carries its own store and path, so every write is the existing
 * `/api/v1/mount-points` verb on that entry's store (`opsFor`), and a
 * write also invalidates the stores it touched at once, so the browser does
 * not wait on the socket for its own change. The album, roll and avatar
 * actions are the existing character routes; a delete is the source's own
 * door (`deleteUrl`), every one of which goes through `deleteStoredFile`.
 *
 * @module components/library/useLibrarySource
 */

import { useCallback, useMemo } from 'react'
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { queryKeys } from '@/lib/query/keys'
import { apiFetch } from '@/lib/query/fetcher'
import { buildMountFileItemUrl } from '@/components/files/mountBlobUrl'
import { folderName, isUnderFolder, joinFolder, parentFolder, rebaseFolder } from '@/lib/mount-index/item-folders'
import type { BrowserStore, StoreCapabilities } from '@/lib/folder-browser/document-actions'
import type { DocMountBrowserEntry, DocMountLinkLocation, LinkMetaSummary } from '@/lib/schemas/mount-index.types'
import type { GenerationModeration } from '@/lib/schemas/mount-index.types'
import { PHOTOS_FOLDER, type LibrarySource, type LibraryView, type StoreRef } from '@/lib/library/views'
import { useStoreRefId } from './store-ids'

/** A store's record as `GET /api/v1/mount-points/[id]` answers it. */
export interface DocumentStoreRecord extends BrowserStore {
  name: string
  basePath: string
  storeType: 'documents' | 'character'
  enabled: boolean
  capabilities: StoreCapabilities & { canConvert: boolean }
  includePatterns: string[]
  excludePatterns: string[]
  lastScannedAt: string | null
  scanStatus: 'idle' | 'scanning' | 'error'
  lastScanError: string | null
  conversionStatus: 'idle' | 'converting' | 'deconverting' | 'error'
  conversionError: string | null
  fileCount: number
  chunkCount: number
  totalSizeBytes: number
  embeddedChunkCount: number
  createdAt: string
  updatedAt: string
}

/** An Avatar Rolls entry's state: kept in the album, the portrait, shown in chats. */
export interface RollState {
  inAlbum: boolean
  isPortrait: boolean
  usedInChatCount: number
}

/** A listed file, with the folder the browser files it under and its meta. */
export type LibraryEntry = DocMountBrowserEntry & {
  /** The folder holding it, relative to the view's root (`''` at the top). */
  folder: string
  /** The link's meta (refactor 4.17 Phase 8), or null for a link with none. */
  meta: LinkMetaSummary | null
  /** Set when an uncensored profile drew it: the Uncensored badge. */
  moderation: GenerationModeration | null
  /** An Avatar Rolls entry's state; absent elsewhere. */
  roll?: RollState
  /** What the My Photos roll-up says of a picture (its detail card); absent elsewhere. */
  photo?: PhotoDetail
}

/** One place a picture's content is linked, as `GET /api/v1/photos` lists it. */
export interface PhotoLinker {
  linkId: string
  mountPointId: string
  mountPointName: string
  mountStoreType: 'character' | 'documents'
  relativePath: string
  linkedBy: string | null
}

/**
 * The roll-up's account of a picture, read by the server from the link, its
 * meta and the content's other links (never a `files` row): what My Photos'
 * detail card shows.
 */
export interface PhotoDetail {
  keptAt: string
  caption: string | null
  tags: string[]
  generationPromptExcerpt: string
  linkSummary: { count: number; linkers: PhotoLinker[] }
}

interface ListingResponse {
  files: DocMountBrowserEntry[]
  folders: string[]
}

/** One My Photos entry as `GET /api/v1/photos` answers it. */
interface PhotoRollupEntry {
  linkId: string
  mountPointId: string
  relativePath: string
  fileName: string
  mimeType: string | null
  sha256: string
  fileSizeBytes: number
  keptAt: string
  caption: string | null
  tags?: string[]
  generationPromptExcerpt?: string
  linkSummary?: { count: number; linkers?: PhotoLinker[] }
  generationModeration?: GenerationModeration | null
}

interface PhotoRollupPage {
  entries: PhotoRollupEntry[]
  total: number
  hasMore: boolean
}

/** One Avatar Rolls entry as `GET /api/v1/characters/[id]/avatar-rolls` answers it. */
interface AvatarRollListEntry {
  linkId: string
  albumLinkId: string | null
  mountPointId: string
  relativePath: string
  fileName: string
  mimeType: string | null
  fileSizeBytes: number
  createdAt: string
  sha256: string
  isPortrait: boolean
  usedInChatCount: number
  generationModeration?: GenerationModeration | null
}

interface AvatarRollListResponse {
  entries: AvatarRollListEntry[]
  total: number
  hasMore: boolean
}

/** The roll-up's page size, as `/photos` always read it. */
const PHOTO_PAGE_SIZE = 60

/** Avatar Rolls are read whole (the route's largest page). */
const ROLLS_LIMIT = 200

/** Fetch one store's record (shared by the browser, the detail page and the picker). */
export function fetchDocumentStore(id: string, signal?: AbortSignal): Promise<DocumentStoreRecord> {
  return apiFetch<{ mountPoint: DocumentStoreRecord }>(`/api/v1/mount-points/${encodeURIComponent(id)}`, {
    signal,
  }).then((r) => r.mountPoint)
}

/** Fetch one store's listing. */
export function fetchDocumentListing(id: string, signal?: AbortSignal): Promise<ListingResponse> {
  return apiFetch<ListingResponse>(`/api/v1/mount-points/${encodeURIComponent(id)}/files`, { signal })
}

/** The store's folders with their direct file counts, for the view math. */
export function folderTreeOf(
  folders: readonly string[],
  entries: readonly LibraryEntry[],
): Array<{ path: string; itemCount: number }> {
  const counts = new Map<string, number>()
  for (const e of entries) counts.set(e.folder.toLowerCase(), (counts.get(e.folder.toLowerCase()) ?? 0) + 1)
  return folders.map((path) => ({ path, itemCount: counts.get(path.toLowerCase()) ?? 0 }))
}

/**
 * A file from a flat source (the roll-up, the rolls) as a browser entry: the
 * link's place and what the source says of it; what only a store listing
 * knows (its content row, its conversion) takes the value a stored picture has.
 */
function flatEntry(e: {
  id: string
  mountPointId: string
  relativePath: string
  fileName: string
  mimeType: string | null
  sha256: string
  fileSizeBytes: number
  createdAt: string
  description: string
  linkCount: number
  moderation: GenerationModeration | null
  roll?: RollState
  photo?: PhotoDetail
}): LibraryEntry {
  return {
    id: e.id,
    fileId: '',
    linkGroupId: null,
    mountPointId: e.mountPointId,
    relativePath: e.relativePath,
    fileName: e.fileName,
    folderId: null,
    originalFileName: null,
    originalMimeType: e.mimeType,
    description: e.description,
    descriptionUpdatedAt: null,
    conversionStatus: 'skipped',
    conversionError: null,
    plainTextLength: null,
    extractedTextSha256: null,
    extractionStatus: 'none',
    extractionError: null,
    chunkCount: 0,
    allowEmbed: true,
    allowCharacterRead: true,
    allowCharacterWrite: true,
    lastModified: e.createdAt,
    createdAt: e.createdAt,
    updatedAt: e.createdAt,
    sha256: e.sha256,
    fileSizeBytes: e.fileSizeBytes,
    fileType: 'blob',
    source: 'database',
    linkCount: e.linkCount,
    folder: '',
    meta: null,
    moderation: e.moderation,
    ...(e.roll ? { roll: e.roll } : {}),
    ...(e.photo ? { photo: e.photo } : {}),
  }
}

function photoEntry(e: PhotoRollupEntry): LibraryEntry {
  return flatEntry({
    id: e.linkId,
    mountPointId: e.mountPointId,
    relativePath: e.relativePath,
    fileName: e.fileName,
    mimeType: e.mimeType,
    sha256: e.sha256,
    fileSizeBytes: e.fileSizeBytes,
    createdAt: e.keptAt,
    description: e.caption ?? '',
    linkCount: e.linkSummary?.count ?? 1,
    moderation: e.generationModeration ?? null,
    photo: {
      keptAt: e.keptAt,
      caption: e.caption,
      tags: e.tags ?? [],
      generationPromptExcerpt: e.generationPromptExcerpt ?? '',
      linkSummary: { count: e.linkSummary?.count ?? 1, linkers: e.linkSummary?.linkers ?? [] },
    },
  })
}

function rollEntry(e: AvatarRollListEntry): LibraryEntry {
  return flatEntry({
    id: e.linkId,
    mountPointId: e.mountPointId,
    relativePath: e.relativePath,
    fileName: e.fileName,
    mimeType: e.mimeType,
    sha256: e.sha256,
    fileSizeBytes: e.fileSizeBytes,
    createdAt: e.createdAt,
    description: '',
    linkCount: 1,
    moderation: e.generationModeration ?? null,
    roll: { inAlbum: !!e.albumLinkId, isPortrait: e.isPortrait, usedInChatCount: e.usedInChatCount },
  })
}

function postAction<T>(storeId: string, action: string, body: unknown): Promise<T> {
  return apiFetch<T>(`/api/v1/mount-points/${encodeURIComponent(storeId)}?action=${action}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

/** Where a file op sends something: a store and a full path in it. */
export interface FileDestination {
  mountPointId: string
  path: string
}

/** The file and folder writes on one store, each settling what it touched. Paths are full store paths. */
function buildStoreOps(id: string, settle: (...others: Array<string | undefined>) => Promise<void>) {
  const withSettle =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>, touched?: (...args: A) => string | undefined) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args)
      } finally {
        await settle(touched?.(...args))
      }
    }

  return {
    createFolder: withSettle(async (path: string) => {
      await apiFetch(`/api/v1/mount-points/${encodeURIComponent(id)}/folders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path }),
      })
      return { name: folderName(path), path }
    }),
    renameFolder: withSettle(async (path: string, name: string) => {
      const toPath = joinFolder(parentFolder(path), name)
      await postAction(id, 'move-folder', { fromPath: path, toPath })
      return { name: folderName(toPath), path: toPath }
    }),
    deleteFolder: withSettle((path: string) =>
      postAction<{ deletedFiles?: number }>(id, 'delete-folder', { path, recursive: true }),
    ),
    moveFolder: withSettle(
      (fromPath: string, dest: FileDestination) =>
        postAction(id, 'move-folder', { fromPath, toPath: dest.path, destMountPointId: dest.mountPointId }),
      (_from, dest) => dest.mountPointId,
    ),
    copyFolder: withSettle(
      (fromPath: string, dest: FileDestination) =>
        postAction(id, 'copy-folder', { fromPath, toPath: dest.path, destMountPointId: dest.mountPointId }),
      (_from, dest) => dest.mountPointId,
    ),
    moveFile: withSettle(
      (sourcePath: string, dest: FileDestination) =>
        postAction(id, 'move-file', { sourcePath, destMountPointId: dest.mountPointId, destPath: dest.path }),
      (_from, dest) => dest.mountPointId,
    ),
    copyFile: withSettle(
      (sourcePath: string, dest: FileDestination) =>
        postAction(id, 'copy-file', { sourcePath, destMountPointId: dest.mountPointId, destPath: dest.path }),
      (_from, dest) => dest.mountPointId,
    ),
    linkFile: withSettle(
      (sourcePath: string, dest: FileDestination) =>
        postAction(id, 'link-file', { sourcePath, destMountPointId: dest.mountPointId, destPath: dest.path }),
      (_from, dest) => dest.mountPointId,
    ),
    unlinkFile: withSettle((path: string) => postAction(id, 'unlink-file', { path })),
    renameFile: withSettle((path: string, newPath: string) =>
      apiFetch(buildMountFileItemUrl(id, path), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rename: newPath }),
      }),
    ),
    describeFile: withSettle((path: string, description: string) =>
      apiFetch(buildMountFileItemUrl(id, path), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ description }),
      }),
    ),
    uploadFile: withSettle((path: string, file: File) => {
      const form = new FormData()
      form.set('file', file)
      // Uploading over an existing file replaces it; the item route only
      // does that when told to.
      form.set('force', 'true')
      return apiFetch(buildMountFileItemUrl(id, path), { method: 'PUT', body: form })
    }),
  }
}

export type LibraryStoreOps = ReturnType<typeof buildStoreOps>

/** The store a source browses, when it browses one: its ref and the folder it is rooted at. */
function storeSourceOf(source: LibrarySource): { ref: StoreRef; root: string } | null {
  if (source.kind === 'store') return { ref: source.store, root: source.folder ?? '' }
  if (source.kind === 'photo-albums' && source.album) return { ref: { id: source.album }, root: PHOTOS_FOLDER }
  return null
}

/** The photo-albums roll-up's list parameters. */
function photoListParams(query: string, offset: number): string {
  const params = new URLSearchParams()
  if (query) params.set('q', query)
  params.set('limit', String(PHOTO_PAGE_SIZE))
  params.set('offset', String(offset))
  return params.toString()
}

/**
 * A view's files. `resolving` is true while a store is still being looked
 * up, and `unreachable` when that lookup failed; with neither, a store view's
 * null `storeId` means its store does not exist (Uploads never provisioned, a
 * project or a character with no store of its own). `search` is sent to the
 * server only by the roll-up; every other source is filtered in the browser.
 */
export function useLibrarySource(view: LibraryView, opts: { search?: string } = {}) {
  const queryClient = useQueryClient()
  const source = view.source
  // A view is often built inline (`characterAlbumView(id)`), so its source is
  // a new object each render: key the store source on its content.
  const sourceKey = JSON.stringify(source)
  const storeSource = useMemo(() => storeSourceOf(JSON.parse(sourceKey) as LibrarySource), [sourceKey])
  const rollCharacterId = source.kind === 'avatar-rolls' ? source.characterId : null
  const rollupActive = source.kind === 'photo-albums' && !source.album
  const search = rollupActive ? (opts.search ?? '').trim() : ''
  const characterId =
    source.kind === 'avatar-rolls'
      ? source.characterId
      : source.kind === 'store' && 'characterVault' in source.store
        ? source.store.characterVault
        : null

  // Hooks are never conditional: every read is called, only the source's is enabled.
  const resolved = useStoreRefId(storeSource?.ref ?? { id: '' })
  const storeId = storeSource ? resolved.storeId : null
  const id = storeId ?? ''

  const storeQuery = useQuery({
    queryKey: queryKeys.mountPoints.detail(id),
    queryFn: ({ signal }) => fetchDocumentStore(id, signal),
    enabled: Boolean(storeId),
  })

  const listingQuery = useQuery({
    queryKey: queryKeys.mountPoints.files(id),
    queryFn: ({ signal }) => fetchDocumentListing(id, signal),
    enabled: Boolean(storeId),
  })

  const rollupQuery = useInfiniteQuery({
    queryKey: queryKeys.photos.list({ album: '', q: search }),
    queryFn: ({ pageParam, signal }) =>
      apiFetch<PhotoRollupPage>(`/api/v1/photos?${photoListParams(search, pageParam)}`, { signal }),
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) =>
      lastPage.hasMore ? pages.reduce((n, page) => n + (page.entries?.length ?? 0), 0) : undefined,
    placeholderData: keepPreviousData,
    enabled: rollupActive,
  })

  const rollsQuery = useQuery({
    queryKey: queryKeys.characters.avatarRolls(rollCharacterId ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<AvatarRollListResponse>(`/api/v1/characters/${rollCharacterId}/avatar-rolls?limit=${ROLLS_LIMIT}`, { signal }),
    enabled: Boolean(rollCharacterId),
  })

  const root = storeSource?.root ?? ''

  const { entries, folders } = useMemo(() => {
    if (storeSource) {
      const inRoot = (path: string) => root === '' || isUnderFolder(path, root)
      const files = (listingQuery.data?.files ?? []).filter((f) => inRoot(parentFolder(f.relativePath)))
      return {
        entries: files.map<LibraryEntry>((f) => ({
          ...f,
          folder: rebaseFolder(parentFolder(f.relativePath), root, ''),
          meta: f.meta ?? null,
          moderation: f.meta?.generationModeration ?? null,
        })),
        folders: (listingQuery.data?.folders ?? [])
          .filter((folder) => root === '' || (isUnderFolder(folder, root) && folder.length > root.length))
          .map((folder) => rebaseFolder(folder, root, '')),
      }
    }
    if (rollupActive) {
      // Pages appended in order; a save mid-scroll can shift a link onto two pages.
      const seen = new Set<string>()
      const out: LibraryEntry[] = []
      for (const page of rollupQuery.data?.pages ?? []) {
        for (const e of page.entries ?? []) {
          if (seen.has(e.linkId)) continue
          seen.add(e.linkId)
          out.push(photoEntry(e))
        }
      }
      return { entries: out, folders: [] as string[] }
    }
    return { entries: (rollsQuery.data?.entries ?? []).map(rollEntry), folders: [] as string[] }
  }, [storeSource, root, rollupActive, listingQuery.data, rollupQuery.data, rollsQuery.data])

  const tree = useMemo(() => folderTreeOf(folders, entries), [folders, entries])

  /** After a write: the stores it touched, the store list's counts, and the source's own list. */
  const settle = useCallback(
    async (...touched: Array<string | undefined>) => {
      const ids = new Set(touched.filter((t): t is string => Boolean(t)))
      if (storeId) ids.add(storeId)
      const keys: Array<readonly unknown[]> = [
        ...Array.from(ids).map((s) => queryKeys.mountPoints.store(s)),
        queryKeys.mountPoints.lists,
      ]
      if (source.kind === 'photo-albums') keys.push(queryKeys.photos.all)
      if (characterId) {
        keys.push(
          queryKeys.characters.avatarRolls(characterId),
          queryKeys.characters.photos(characterId),
          queryKeys.characters.detail(characterId),
        )
      }
      await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })))
    },
    [storeId, source.kind, characterId, queryClient],
  )

  const ops = useMemo(() => buildStoreOps(id, settle), [id, settle])
  const opsFor = useCallback(
    (sid: string) => (sid === id ? ops : buildStoreOps(sid, (...others) => settle(sid, ...others))),
    [id, ops, settle],
  )

  /** The door an entry is deleted through: the roll route for a roll, else the store's item route. */
  const deleteUrl = useCallback(
    (entry: LibraryEntry): string =>
      rollCharacterId
        ? `/api/v1/characters/${encodeURIComponent(rollCharacterId)}/avatar-rolls/${encodeURIComponent(entry.id)}`
        : buildMountFileItemUrl(entry.mountPointId, entry.relativePath),
    [rollCharacterId],
  )

  /** Make a picture the character's avatar; answers the link id the portrait now names. */
  const setAvatar = useCallback(
    async (entry: LibraryEntry): Promise<string> => {
      if (!characterId) throw new Error('This view is not a character\'s')
      try {
        if (rollCharacterId) {
          const result = await apiFetch<{ linkId: string }>(
            `/api/v1/characters/${encodeURIComponent(rollCharacterId)}/avatar-rolls/${encodeURIComponent(entry.id)}?action=set-avatar`,
            { method: 'POST' },
          )
          return result.linkId
        }
        await apiFetch(`/api/v1/characters/${encodeURIComponent(characterId)}?action=avatar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageId: entry.id }),
        })
        return entry.id
      } finally {
        await settle(entry.mountPointId)
      }
    },
    [characterId, rollCharacterId, settle],
  )

  /** Keep an avatar roll in the character's album; answers whether it was there already. */
  const keepInAlbum = useCallback(
    async (entry: LibraryEntry): Promise<{ alreadyInAlbum: boolean }> => {
      if (!rollCharacterId) throw new Error('Only an avatar roll is kept in the album')
      try {
        const result = await apiFetch<{ alreadyInAlbum?: boolean }>(
          `/api/v1/characters/${encodeURIComponent(rollCharacterId)}/avatar-rolls/${encodeURIComponent(entry.id)}?action=save-to-album`,
          { method: 'POST' },
        )
        return { alreadyInAlbum: !!result.alreadyInAlbum }
      } finally {
        await settle(entry.mountPointId)
      }
    },
    [rollCharacterId, settle],
  )

  const listingLoading = storeSource
    ? listingQuery.isLoading
    : rollupActive
      ? rollupQuery.isPending || rollupQuery.isPlaceholderData
      : rollsQuery.isLoading
  const listingError = storeSource ? listingQuery.error : rollupActive ? rollupQuery.error : rollsQuery.error

  const { fetchNextPage, refetch: refetchRollup } = rollupQuery
  const more = rollupActive
    ? {
        hasMore: Boolean(rollupQuery.hasNextPage),
        loading: rollupQuery.isFetchingNextPage,
        failed: rollupQuery.isFetchNextPageError,
        load: () => void fetchNextPage(),
      }
    : null

  const { refetch: refetchStore } = storeQuery
  const { refetch: refetchListing } = listingQuery
  const { refetch: refetchRolls } = rollsQuery
  const refetch = useCallback(async () => {
    if (storeSource) await Promise.all([refetchStore(), refetchListing()])
    else if (rollupActive) await refetchRollup()
    else await refetchRolls()
  }, [storeSource, rollupActive, refetchStore, refetchListing, refetchRollup, refetchRolls])

  return {
    /** A store view browses one store's folders; the roll-up and the rolls are flat lists of files from many. */
    kind: (storeSource ? 'store' : 'flat') as 'store' | 'flat',
    storeId,
    resolving: storeSource ? resolved.isLoading : false,
    unreachable: storeSource ? resolved.isError : false,
    /** The folder the view is rooted at (`''` for the store's top). */
    root,
    store: storeQuery.data ?? null,
    storeLoading: storeQuery.isLoading,
    storeError: storeQuery.error,
    entries,
    folders,
    tree,
    listingLoading,
    listingError,
    /** The roll-up's next page, when there is one to read. */
    more,
    /** Total files the roll-up holds (its pages may not all be read yet). */
    total: rollupActive ? (rollupQuery.data?.pages[rollupQuery.data.pages.length - 1]?.total ?? entries.length) : entries.length,
    refetch,
    /** Re-read what a write outside the ops touched (a delete through its door): these stores, and the source's own list. */
    settle,
    /** Writes on the browsed store (folders, upload); file writes go through `opsFor(entry.mountPointId)`. */
    ops,
    opsFor,
    deleteUrl,
    /** The character the view's avatar actions act for. */
    characterId,
    setAvatar,
    keepInAlbum,
  }
}

export type LibrarySourceState = ReturnType<typeof useLibrarySource>

/** Where one file appears (`?action=links`), fetched only while asked for. */
export function useDocumentFileLinks(storeId: string, path: string | null) {
  return useQuery({
    queryKey: queryKeys.mountPoints.links(storeId, path ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<{ linkGroupId: string | null; locations: DocMountLinkLocation[] }>(
        `${buildMountFileItemUrl(storeId, path ?? '')}?action=links`,
        { signal },
      ),
    enabled: Boolean(path),
  })
}
