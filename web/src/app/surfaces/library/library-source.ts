/**
 * What a Library view shows, as the browser sees it. The requests, the entry's
 * shape and the store writes are `lib/library/source.ts`; this binds them to
 * the query cache.
 *
 *  - **a store** (and My Photos with one album chosen) is resolved
 *    (`injectStoreRefId`), then its record and listing are read under
 *    `queryKeys.mountPoints.store(id)`. An album is listed from every folder it
 *    is filed in (`albumListing`);
 *  - **My Photos' roll-up** is `GET /api/v1/photos`, a page at a time; a
 *    search goes to the server;
 *  - **Avatar Rolls** is `GET /api/v1/characters/[id]/avatar-rolls`, whole.
 *
 * The last two are *flat*: files from several stores, no folders. Every write
 * settles the stores it touched and the source's own list at once.
 */

import { computed, inject } from '@angular/core';
import { injectInfiniteQuery, injectQuery, keepPreviousData, QueryClient } from '@tanstack/angular-query';

import { buildMountFileItemUrl } from '@/lib/files/mount-file-url';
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
  type LibraryStoreOps,
  type ListingResponse,
  type PhotoRollupPage,
} from '@/lib/library/source';
import { PHOTOS_FOLDER, viewCharacterId, type LibraryView } from '@/lib/library/views';
import { isUnderFolder, joinFolder, rebaseFolder } from '@/lib/mount-index/item-folders';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { DocMountLinkLocation } from '@/lib/schemas/mount-index.types';

import { injectStoreRefId } from './store-ids';

export type { DocumentStoreRecord, LibraryEntry } from '@/lib/library/source';

const NO_FOLDERS: string[] = [];

/**
 * `storeListing` for an album whose `photos` folder is a link to `linked`. The
 * pictures are filed there, and some can still be under `photos/`: uploads from
 * before the folder became a link. Both are the album's, relative to it. An entry
 * under `photos/` that is not an upload is what an earlier version left of the
 * file that is also listed where it really is, so it is not shown beside it.
 */
function albumListing(data: ListingResponse | undefined, linked: string): { entries: LibraryEntry[]; folders: string[] } {
  const placeOf = (entry: LibraryEntry) => foldStorePath(joinFolder(entry.folder, entry.fileName));
  const own = storeListing(data, linked);
  const typed = storeListing(data, PHOTOS_FOLDER);
  const places = new Set(own.entries.map(placeOf));
  const ids = new Set(own.entries.map((entry) => entry.id));
  const folders = new Map([...typed.folders, ...own.folders].map((folder) => [foldStorePath(folder), folder]));
  return {
    entries: [
      ...own.entries,
      ...typed.entries.filter((entry) => !ids.has(entry.id) && (entry.source === 'database' || !places.has(placeOf(entry)))),
    ],
    folders: [...folders.values()],
  };
}

/**
 * A view's files. `resolving` is true while a store is still being looked up,
 * and `unreachable` when that lookup failed; with neither, a store view's null
 * `storeId` means its store does not exist. `search` is sent to the server
 * only by the roll-up; every other source is filtered in the browser. Call it
 * in an injection context.
 */
export function injectLibrarySource(view: () => LibraryView, options: { search?: () => string } = {}) {
  const queryClient = inject(QueryClient);
  // A view is often built inline, so its source is a new object each time:
  // key what follows from it on its content.
  const source = computed(() => view().source, { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const storeSource = computed(() => storeSourceOf(source()));
  const rollCharacterId = computed(() => {
    const current = source();
    return current.kind === 'avatar-rolls' ? current.characterId : null;
  });
  const rollupActive = computed(() => {
    const current = source();
    return current.kind === 'photo-albums' && !current.album;
  });
  const search = computed(() => (rollupActive() ? (options.search?.() ?? '').trim() : ''));
  /** The character the view's avatar actions act for. */
  const characterId = computed(() => viewCharacterId({ ...view(), source: source() }));

  const resolved = injectStoreRefId(() => storeSource()?.ref ?? { id: '' });
  const storeId = computed(() => (storeSource() ? resolved().storeId : null));
  const id = computed(() => storeId() ?? '');
  const root = computed(() => storeSource()?.root ?? '');

  const storeQuery = injectQuery(() => {
    const sid = id();
    return {
      queryKey: queryKeys.mountPoints.detail(sid),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchDocumentStore(sid, signal),
      enabled: sid !== '',
    };
  });
  const listingQuery = injectQuery(() => {
    const sid = id();
    return {
      queryKey: queryKeys.mountPoints.files(sid),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchDocumentListing(sid, signal),
      enabled: sid !== '',
    };
  });
  const rollupQuery = injectInfiniteQuery(() => {
    const q = search();
    return {
      queryKey: queryKeys.photos.list({ album: '', q }),
      queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
        apiFetch<PhotoRollupPage>(`/api/v1/photos?${photoListParams(q, pageParam)}`, { signal }),
      initialPageParam: 0,
      getNextPageParam: (lastPage: PhotoRollupPage, pages: PhotoRollupPage[]) =>
        lastPage.hasMore ? pages.reduce((n, page) => n + (page.entries?.length ?? 0), 0) : undefined,
      placeholderData: keepPreviousData,
      enabled: rollupActive(),
    };
  });
  const rollsQuery = injectQuery(() => {
    const roller = rollCharacterId();
    return {
      queryKey: queryKeys.characters.avatarRolls(roller ?? ''),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<AvatarRollListResponse>(`/api/v1/characters/${roller}/avatar-rolls?limit=${ROLLS_LIMIT}`, { signal }),
      enabled: Boolean(roller),
    };
  });

  /** Where the album being browsed is really filed, when its `photos` folder is a link. */
  const linkedAlbum = computed(() => (root() === PHOTOS_FOLDER ? (listingQuery.data()?.albumFolder ?? null) : null));

  const listed = computed((): { entries: LibraryEntry[]; folders: string[] } => {
    if (storeSource()) {
      const linked = linkedAlbum();
      return linked ? albumListing(listingQuery.data(), linked) : storeListing(listingQuery.data(), root());
    }
    if (rollupActive()) return { entries: rollupEntries(rollupQuery.data()?.pages), folders: NO_FOLDERS };
    return { entries: (rollsQuery.data()?.entries ?? []).map(rollEntry), folders: NO_FOLDERS };
  });
  const entries = computed(() => listed().entries);
  const folders = computed(() => listed().folders);

  /** After a write: the stores it touched, the store list's counts, and the source's own list. */
  const settle = async (...touched: Array<string | undefined>): Promise<void> => {
    const ids = new Set(touched.filter((t): t is string => Boolean(t)));
    const own = storeId();
    if (own) ids.add(own);
    const keys: Array<readonly unknown[]> = [...[...ids].map((s) => queryKeys.mountPoints.store(s)), queryKeys.mountPoints.lists];
    if (source().kind === 'photo-albums') keys.push(queryKeys.photos.all);
    const character = characterId();
    if (character) {
      keys.push(
        queryKeys.characters.avatarRolls(character),
        queryKeys.characters.photos(character),
        queryKeys.characters.detail(character),
      );
    }
    await Promise.all(keys.map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  };

  /** The file and folder writes on one store. */
  const opsFor = (sid: string): LibraryStoreOps => buildStoreOps(sid, (...others) => settle(sid, ...others));

  return {
    /** A store view browses one store's folders; the roll-up and the rolls are flat lists of files from many. */
    kind: computed((): 'store' | 'flat' => (storeSource() ? 'store' : 'flat')),
    storeId,
    resolving: computed(() => (storeSource() ? resolved().isLoading : false)),
    unreachable: computed(() => (storeSource() ? resolved().isError : false)),
    /** The folder the view is rooted at (`''` for the store's top). */
    root,
    /** A folder of the view by the path the store lists it under, which for a linked album is not under `root`. */
    listedFolder: (folder: string): string => joinFolder(linkedAlbum() ?? root(), folder),
    /** A folder of the store as the view shows it, or null when it is outside the view. */
    folderInView: (storeFolder: string): string | null => {
      const place = [root(), linkedAlbum()].find((top) => top !== null && isUnderFolder(storeFolder, top));
      return place == null ? null : rebaseFolder(storeFolder, place, '');
    },
    store: computed(() => storeQuery.data() ?? null),
    storeLoading: storeQuery.isLoading,
    storeError: storeQuery.error,
    entries,
    folders,
    tree: computed(() => folderTreeOf(folders(), entries())),
    listingLoading: computed(() =>
      storeSource()
        ? listingQuery.isLoading()
        : rollupActive()
          ? rollupQuery.isPending() || rollupQuery.isPlaceholderData()
          : rollsQuery.isLoading(),
    ),
    listingError: computed(() => (storeSource() ? listingQuery.error() : rollupActive() ? rollupQuery.error() : rollsQuery.error())),
    /** The roll-up's next page, when there may be one to read; null for every other source. */
    more: computed(() =>
      rollupActive()
        ? {
            hasMore: Boolean(rollupQuery.hasNextPage()),
            loading: rollupQuery.isFetchingNextPage(),
            failed: rollupQuery.isFetchNextPageError(),
          }
        : null,
    ),
    loadMore: () => void rollupQuery.fetchNextPage(),
    /** The files the source holds in all (the roll-up's pages may not all be read yet). */
    total: computed(() => (rollupActive() ? (rollupQuery.data()?.pages.at(-1)?.total ?? entries().length) : entries().length)),
    refetch: async (): Promise<void> => {
      if (storeSource()) await Promise.all([storeQuery.refetch(), listingQuery.refetch()]);
      else if (rollupActive()) await rollupQuery.refetch();
      else await rollsQuery.refetch();
    },
    /** Re-read what a write outside the ops touched (a delete through its door). */
    settle,
    /** Writes on the browsed store (folders, upload); a file's writes go through `opsFor(entry.mountPointId)`. */
    ops: computed(() => opsFor(id())),
    opsFor,
    /** The door an entry is deleted through: the roll route for a roll, else the store's item route. */
    deleteUrl: (entry: LibraryEntry): string => {
      const roller = rollCharacterId();
      return roller
        ? `/api/v1/characters/${encodeURIComponent(roller)}/avatar-rolls/${encodeURIComponent(entry.id)}`
        : buildMountFileItemUrl(entry.mountPointId, entry.relativePath);
    },
    characterId,
    /** Make a picture the character's avatar; answers the link id the portrait now names. */
    setAvatar: async (entry: LibraryEntry): Promise<string> => {
      const character = characterId();
      if (!character) throw new Error("This view is not a character's");
      try {
        if (rollCharacterId()) {
          const result = await apiFetch<{ linkId: string }>(
            `/api/v1/characters/${encodeURIComponent(character)}/avatar-rolls/${encodeURIComponent(entry.id)}?action=set-avatar`,
            { method: 'POST' },
          );
          return result.linkId;
        }
        await apiFetch(`/api/v1/characters/${encodeURIComponent(character)}?action=avatar`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageId: entry.id }),
        });
        return entry.id;
      } finally {
        await settle(entry.mountPointId);
      }
    },
    /** Keep an avatar roll in the character's album; answers whether it was there already. */
    keepInAlbum: async (entry: LibraryEntry): Promise<{ alreadyInAlbum: boolean }> => {
      const roller = rollCharacterId();
      if (!roller) throw new Error('Only an avatar roll is kept in the album');
      try {
        const result = await apiFetch<{ alreadyInAlbum?: boolean }>(
          `/api/v1/characters/${encodeURIComponent(roller)}/avatar-rolls/${encodeURIComponent(entry.id)}?action=save-to-album`,
          { method: 'POST' },
        );
        return { alreadyInAlbum: !!result.alreadyInAlbum };
      } finally {
        await settle(entry.mountPointId);
      }
    },
  };
}

export type LibrarySourceState = ReturnType<typeof injectLibrarySource>;

/** Where one file appears (`?action=links`), read only while asked for. */
export function injectDocumentFileLinks(storeId: () => string, path: () => string | null) {
  return injectQuery(() => {
    const store = storeId();
    const file = path();
    return {
      queryKey: queryKeys.mountPoints.links(store, file ?? ''),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ linkGroupId: string | null; locations: DocMountLinkLocation[] }>(
          `${buildMountFileItemUrl(store, file ?? '')}?action=links`,
          { signal },
        ),
      enabled: Boolean(file),
    };
  });
}
