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
import { buildMountFileItemUrl } from '@/lib/files/mount-file-url'
import type { DocMountLinkLocation } from '@/lib/schemas/mount-index.types'
import {
  ROLLS_LIMIT,
  buildStoreOps,
  fetchDocumentListing,
  fetchDocumentStore,
  folderTreeOf,
  photoListParams,
  rollEntry,
  rollupEntries,
  storeListing,
  storeSourceOf,
  type AvatarRollListResponse,
  type LibraryEntry,
  type PhotoRollupPage,
} from '@/lib/library/source'
import type { LibrarySource, LibraryView } from '@/lib/library/views'
import { useStoreRefId } from './store-ids'

export {
  fetchDocumentListing,
  fetchDocumentStore,
  folderTreeOf,
  type DocumentStoreRecord,
  type FileDestination,
  type LibraryEntry,
  type LibraryStoreOps,
  type PhotoDetail,
  type PhotoLinker,
  type RollState,
} from '@/lib/library/source'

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
    if (storeSource) return storeListing(listingQuery.data, root)
    if (rollupActive) return { entries: rollupEntries(rollupQuery.data?.pages), folders: [] as string[] }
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
