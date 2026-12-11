'use client';

/**
 * "My Photos" gallery page. By default a deduped roll-up of every `photos/`
 * folder outside the character vaults (project stores, Quilltap General,
 * Quilltap Uploads); the album selector narrows it to any one store's album
 * instead — a character's vault, a project store, any document store. The
 * same image hard-linked into multiple albums collapses to a single card
 * with a "linked in N places" badge that expands to the full linker list in
 * the detail modal.
 *
 * Backed by `GET /api/v1/photos` (`album=` for one store, `?action=albums`
 * for the selector); see `lib/photos/user-gallery-service.ts` for the
 * aggregation logic.
 */

import { UncensoredBadge } from '@/components/images/UncensoredBadge';
import type { GenerationModeration } from '@/lib/schemas/file.types';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { EmptyStatePanel } from '@/components/ui/EmptyState';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { PhotoAlbumKind, PhotoAlbumOption } from '@/lib/photos/photo-album-options';
import { showConfirmation } from '@/lib/alert';
import { showErrorToast, showSuccessToast } from '@/lib/toast';
import { downloadFetchedFile } from '@/lib/download-utils';
import { copyImageToClipboard } from '@/lib/clipboard-utils';
import { useShare } from '@/hooks/useShare';
import { Icon } from '@/components/ui/icon';
import { useSubsystemBackgroundStyle } from '@/components/providers/theme-provider';
import { useOnTabActivated } from '@/components/workspace/workspace-tab-context';
import { BaseModal, ModalTitle } from '@/components/ui/BaseModal';
import { PageTitle } from '@/components/layout/PageTitle';
import { errorSentence } from '@/lib/api/contract/errors';

interface PhotoLinker {
  linkId: string;
  mountPointId: string;
  mountPointName: string;
  mountStoreType: 'character' | 'documents';
  relativePath: string;
  isPhotoAlbum: boolean;
  linkedAt: string;
  linkedBy: string | null;
  linkedById: string | null;
  caption: string | null;
  tags: string[];
}

interface PhotoLinkSummary {
  count: number;
  linkers: PhotoLinker[];
}

interface GalleryEntry {
  linkId: string;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  blobUrl: string;
  mimeType: string;
  sha256: string;
  fileSizeBytes: number;
  keptAt: string;
  caption: string | null;
  tags: string[];
  generationPromptExcerpt: string;
  relevanceScore?: number;
  linkSummary: PhotoLinkSummary;
  /** Set when an uncensored profile drew it; drives the Uncensored badge. */
  generationModeration?: GenerationModeration | null;
}

interface ListResponse {
  entries: GalleryEntry[];
  total: number;
  hasMore: boolean;
}

const PAGE_SIZE = 60;

/** Selector value for the operator's own roll-up (no single store). */
const MY_PHOTOS = '';

const ALBUM_GROUP_LABELS: Record<PhotoAlbumKind, string> = {
  character: 'Characters',
  project: 'Projects',
  'document-store': 'Document stores',
  general: 'Quilltap General',
};

/** Characters' albums are removed through their own door, which scrubs portrait pointers. */
function photoDeleteUrl(album: PhotoAlbumOption | null, linkId: string): string {
  return album?.kind === 'character' && album.characterId
    ? `/api/v1/characters/${album.characterId}/photos/${linkId}`
    : `/api/v1/photos/${linkId}`;
}

function buildListParams(albumId: string, query: string, offset: number): string {
  const params = new URLSearchParams();
  if (albumId) params.set('album', albumId);
  if (query.trim()) params.set('q', query.trim());
  params.set('limit', String(PAGE_SIZE));
  params.set('offset', String(offset));
  return params.toString();
}

export function PhotosView() {
  const [query, setQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [selected, setSelected] = useState<GalleryEntry | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [albumId, setAlbumId] = useState<string>(MY_PHOTOS);
  const queryClient = useQueryClient();

  const { data: albumData } = useQuery({
    queryKey: queryKeys.photos.albums(),
    queryFn: ({ signal }) => apiFetch<{ albums: PhotoAlbumOption[] }>('/api/v1/photos?action=albums', { signal }),
  });
  const albums = useMemo(() => albumData?.albums ?? [], [albumData]);
  const album = useMemo(
    () => (albumId ? albums.find(a => a.mountPointId === albumId) ?? null : null),
    [albumId, albums]
  );
  const albumGroups = useMemo(() => {
    const groups = new Map<PhotoAlbumKind, PhotoAlbumOption[]>();
    for (const option of albums) {
      const list = groups.get(option.kind) ?? [];
      list.push(option);
      groups.set(option.kind, list);
    }
    return Array.from(groups.entries());
  }, [albums]);

  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const bgStyle = useSubsystemBackgroundStyle('lantern');

  // The gallery, a page at a time. The album and the applied search are the
  // key, so a page for an earlier search can never land in a newer one; the
  // previous grid stays up while a new search's first page loads.
  const listKey = queryKeys.photos.list({ album: albumId, q: appliedQuery.trim() });
  const listQuery = useInfiniteQuery({
    queryKey: listKey,
    queryFn: async ({ pageParam, signal }) => {
      try {
        return await apiFetch<ListResponse>(`/api/v1/photos?${buildListParams(albumId, appliedQuery, pageParam)}`, { signal });
      } catch (err) {
        if (err instanceof ApiFetchError) {
          throw new Error(pageParam === 0 ? `Failed to load gallery (${err.status})` : `Failed to load more (${err.status})`);
        }
        throw err;
      }
    },
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) =>
      lastPage.hasMore ? pages.reduce((n, page) => n + (page.entries?.length ?? 0), 0) : undefined,
    placeholderData: keepPreviousData,
  });
  const { data, hasNextPage, isFetchingNextPage: loadingMore, fetchNextPage, refetch } = listQuery;
  const loading = listQuery.isPending || listQuery.isPlaceholderData;
  const hasMore = Boolean(hasNextPage);
  // A failed next page stops the automatic loading until the user asks again:
  // the observer would otherwise re-fire on the still-visible sentinel as
  // fast as each request failed (#350). A new search is a new key and clears it.
  const loadMoreFailed = listQuery.isFetchNextPageError;

  // Pages appended in order. Defensive de-dupe: if the underlying ordering
  // shifted (a save happened mid-scroll), the same linkId could appear twice.
  const entries = useMemo<GalleryEntry[]>(() => {
    const seen = new Set<string>();
    const out: GalleryEntry[] = [];
    for (const page of data?.pages ?? []) {
      for (const entry of page.entries ?? []) {
        if (seen.has(entry.linkId)) continue;
        seen.add(entry.linkId);
        out.push(entry);
      }
    }
    return out;
  }, [data]);
  const lastPage = data?.pages[data.pages.length - 1];
  const total = lastPage
    ? (typeof lastPage.total === 'number' ? lastPage.total : entries.length)
    : 0;
  const error = deleteError ?? (listQuery.error ? listQuery.error.message || 'Failed to load gallery' : null);

  // Navigating back to this tab re-reads the gallery in place (silently — the
  // current grid stays up while it loads).
  useOnTabActivated(() => {
    void refetch();
  });

  const loadMore = useCallback(async () => {
    if (loadingMore || loading || !hasMore || loadMoreFailed) return;
    await fetchNextPage();
  }, [hasMore, loading, loadingMore, loadMoreFailed, fetchNextPage]);

  const retryLoadMore = useCallback(() => {
    void fetchNextPage();
  }, [fetchNextPage]);

  // IntersectionObserver — fires loadMore when the sentinel scrolls into
  // view. rootMargin pre-loads the next page before the user hits the
  // bottom, so scrolling feels continuous.
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel) return;
    const observer = new IntersectionObserver(
      (entriesObs) => {
        if (entriesObs.some(e => e.isIntersecting)) {
          loadMore();
        }
      },
      { rootMargin: '600px 0px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [loadMore]);

  const handleSearch = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      setDeleteError(null);
      setAppliedQuery(query);
    },
    [query]
  );

  const handleDelete = useCallback(
    async (linkId: string) => {
      const confirmed = await showConfirmation({
        body: 'Remove this photo from this album? Other albums that link the same image will keep their copy.',
        confirmLabel: 'Remove from album',
        tone: 'danger',
      });
      if (!confirmed) return;
      setDeleting(linkId);
      try {
        const res = await fetch(photoDeleteUrl(album, linkId), { method: 'DELETE' });
        if (!res.ok) {
          const json = await res.json().catch(() => ({}));
          throw new Error(errorSentence(json) ?? `Failed to delete (${res.status})`);
        }
        queryClient.setQueryData<InfiniteData<ListResponse, number>>(listKey, (prev) =>
          prev && {
            ...prev,
            pages: prev.pages.map((page) => ({
              ...page,
              entries: (page.entries ?? []).filter(e => e.linkId !== linkId),
              total: typeof page.total === 'number' ? Math.max(0, page.total - 1) : page.total,
            })),
          }
        );
        if (selected?.linkId === linkId) setSelected(null);
      } catch (err) {
        setDeleteError(err instanceof Error ? err.message : 'Failed to delete');
      } finally {
        setDeleting(null);
      }
    },
    // `listKey` is rebuilt each render from albumId and appliedQuery.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- albumId and appliedQuery are listKey's inputs
    [album, selected, queryClient, albumId, appliedQuery]
  );

  const counterLabel = useMemo(() => {
    if (loading && entries.length === 0) return 'Loading…';
    if (appliedQuery && total > 0) return `${total} ${total === 1 ? 'match' : 'matches'} for “${appliedQuery}”`;
    if (appliedQuery) return `No matches for “${appliedQuery}”`;
    if (total === 0) return 'No photos yet';
    return `${total} ${total === 1 ? 'photo' : 'photos'}`;
  }, [loading, entries.length, total, appliedQuery]);

  const emptyState = entries.length === 0 && !loading && !error;

  return (
    <div
      className="qt-page-container qt-text"
      style={bgStyle}
    >
      <header className="flex flex-wrap items-end justify-between gap-6 border-b qt-border-default/60 pb-6">
        <div className="max-w-2xl space-y-2">
          {album ? (
            <h1 className="qt-page-title">
              {album.kind === 'character' ? `${album.name}\u2019s Photos` : album.name}
            </h1>
          ) : (
            <PageTitle kind="photos" className="qt-page-title" />
          )}
          <p className="qt-text-small">
            {album?.kind === 'character'
              ? `The pictures ${album.name} keeps in their own vault \u2014 kept photographs and promoted portraits alike.`
              : album
                ? 'The pictures filed in this store\u2019s album.'
                : 'Every image you\u2019ve kept, gathered from each project album, Quilltap General, and your private uploads \u2014 listed once and linked to wherever it lives. A character\u2019s own album is a separate cabinet; choose it above to look inside.'}
          </p>
          <label className="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <span className="qt-text-muted">Album</span>
            <select
              className="qt-select w-auto min-w-[14rem]"
              value={albumId}
              onChange={(e) => {
                setDeleteError(null);
                setAlbumId(e.target.value);
                setSelected(null);
              }}
              aria-label="Choose which album to show"
            >
              <option value={MY_PHOTOS}>My Photos</option>
              {albumGroups.map(([kind, options]) => (
                <optgroup key={kind} label={ALBUM_GROUP_LABELS[kind]}>
                  {options.map((option) => (
                    <option key={option.mountPointId} value={option.mountPointId}>
                      {option.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          </label>
          <p className="qt-text-muted text-xs uppercase tracking-wide">
            {counterLabel}
          </p>
        </div>
        <Link href="/salon" className="qt-link text-sm whitespace-nowrap">
          ← Back to the Salon
        </Link>
      </header>

      <form onSubmit={handleSearch} className="mt-8 flex flex-wrap gap-3">
        <div className="relative flex-1 min-w-[16rem]">
          <span
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center qt-text-muted"
            aria-hidden="true"
          >
            🔍
          </span>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by prompt, caption, scene, or tag…"
            className="qt-input pl-9"
            aria-label="Search your photos"
          />
        </div>
        <button type="submit" className="qt-button-primary">Search</button>
        {appliedQuery && (
          <button
            type="button"
            className="qt-button-secondary"
            onClick={() => {
              setQuery('');
              setAppliedQuery('');
            }}
          >
            Clear
          </button>
        )}
      </form>

      {error && (
        <div className="qt-alert-error mt-6" role="alert">
          {error}
        </div>
      )}

      {loading && entries.length === 0 && (
        <div className="mt-12 flex items-center justify-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 qt-border-primary" />
        </div>
      )}

      {emptyState && appliedQuery && (
        <EmptyStatePanel spacious>
          <h2 className="qt-heading-3 mb-3">Nothing matches that search</h2>
          <p className="qt-text-small max-w-md mx-auto">
            No photo&rsquo;s prompt, caption, scene, or tags pair convincingly with &ldquo;{appliedQuery}&rdquo;. Try a different phrasing or clear the search to browse everything.
          </p>
          <button
            type="button"
            className="qt-link mt-6 inline-block text-sm"
            onClick={() => {
              setQuery('');
              setAppliedQuery('');
            }}
          >
            Clear search ↺
          </button>
        </EmptyStatePanel>
      )}

      {emptyState && !appliedQuery && (
        <EmptyStatePanel spacious>
          <h2 className="qt-heading-3 mb-3">Nothing pinned to the wall yet</h2>
          <p className="qt-text-small max-w-md mx-auto">
            Save an image from any chat — the &ldquo;Save image&rdquo; button on a message tucks it into the album of your choice, and it&rsquo;ll appear here the moment it&rsquo;s filed.
          </p>
          <Link href="/salon" className="qt-link mt-6 inline-block text-sm">
            Take me to the Salon →
          </Link>
        </EmptyStatePanel>
      )}

      {entries.length > 0 && (
        <>
          <ul className="mt-8 grid grid-cols-2 gap-5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5">
            {entries.map((entry) => (
              <PhotoCard
                key={entry.linkId}
                entry={entry}
                onClick={() => setSelected(entry)}
              />
            ))}
          </ul>

          <div ref={sentinelRef} aria-hidden="true" className="h-1" />

          {loadingMore && (
            <div className="mt-8 flex items-center justify-center gap-3 qt-text-muted text-sm">
              <span className="inline-block h-4 w-4 animate-spin rounded-full border-b-2 qt-border-primary" />
              Loading more photos…
            </div>
          )}

          {loadMoreFailed && !loadingMore && (
            <div className="mt-8 flex items-center justify-center">
              <button type="button" className="qt-button qt-button-secondary qt-button-sm" onClick={retryLoadMore}>
                Try again
              </button>
            </div>
          )}

          {!hasMore && !loadingMore && entries.length >= PAGE_SIZE && (
            <p className="mt-10 text-center qt-text-muted text-xs uppercase tracking-wider">
              {entries.length === total
                ? `That’s all ${total} of them.`
                : `End of the gallery — ${entries.length} of ${total} shown.`}
            </p>
          )}
        </>
      )}

      {selected && (
        <PhotoDetailModal
          entry={selected}
          deleting={deleting === selected.linkId}
          onClose={() => setSelected(null)}
          onDelete={() => handleDelete(selected.linkId)}
        />
      )}
    </div>
  );
}

function PhotoCard({ entry, onClick }: { entry: GalleryEntry; onClick: () => void }) {
  const primaryCaption = entry.caption || entry.generationPromptExcerpt || entry.fileName;
  const primaryLinker = entry.linkSummary.linkers.find(l => l.linkId === entry.linkId)
    ?? entry.linkSummary.linkers[0];
  const linkerLabel = primaryLinker
    ? primaryLinker.linkedBy ?? primaryLinker.mountPointName
    : 'Unfiled';

  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="group relative flex w-full flex-col overflow-hidden rounded-2xl border qt-border-default/60 qt-bg-card/90 text-left qt-shadow-sm transition-all hover:-translate-y-0.5 hover:qt-border-primary/60 hover:qt-shadow-md focus-visible:outline-none focus-visible:ring-2 qt-focus-ring"
        aria-label={primaryCaption}
      >
        <div className="relative aspect-square w-full overflow-hidden qt-bg-muted/40">
          <img
            src={entry.blobUrl}
            alt={primaryCaption}
            loading="lazy"
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
          <UncensoredBadge moderation={entry.generationModeration} className="absolute left-2 top-2" />
          {entry.linkSummary.count > 1 && (
            <span
              className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-full qt-bg-card/90 px-2.5 py-1 text-xs font-medium qt-text-primary backdrop-blur-sm qt-shadow-sm"
              title={`Hard-linked in ${entry.linkSummary.count} places`}
            >
              <span aria-hidden="true">🔗</span>
              {entry.linkSummary.count}
            </span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1.5 px-4 py-3">
          <p className="line-clamp-2 text-sm font-medium qt-text" title={primaryCaption}>
            {primaryCaption}
          </p>
          <p className="qt-text-muted truncate text-xs" title={linkerLabel}>
            {linkerLabel}
          </p>
        </div>
      </button>
    </li>
  );
}

function PhotoDetailModal({
  entry,
  deleting,
  onClose,
  onDelete,
}: {
  entry: GalleryEntry;
  deleting: boolean;
  onClose: () => void;
  onDelete: () => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const share = useShare();

  const handleDownload = useCallback(async () => {
    setDownloading(true);
    try {
      await downloadFetchedFile(entry.blobUrl, entry.fileName);
    } catch (err) {
      console.error('Failed to download photo:', { error: err instanceof Error ? err.message : String(err) });
      showErrorToast('Failed to download photo');
    } finally {
      setDownloading(false);
    }
  }, [entry.blobUrl, entry.fileName]);

  const handleCopy = useCallback(async () => {
    try {
      await copyImageToClipboard(entry.blobUrl);
      showSuccessToast('Image copied to clipboard');
    } catch (err) {
      console.error('Failed to copy photo to clipboard:', { error: err instanceof Error ? err.message : String(err) });
      showErrorToast('Failed to copy image to clipboard');
    }
  }, [entry.blobUrl]);

  const primaryCaption = entry.caption || entry.fileName;

  return (
    <BaseModal
      isOpen
      onClose={onClose}
      headerless
      maxWidth="5xl"
     
      className="relative overflow-hidden rounded-2xl border qt-border-default qt-bg-card qt-shadow-lg"
      bodyClassName=""
    >
      <header className="flex items-start justify-between gap-4 border-b qt-border-default/60 px-6 py-4">
        <div className="min-w-0">
          <ModalTitle className="qt-heading-3 truncate">
            {primaryCaption}
          </ModalTitle>
          <p className="qt-text-muted mt-1 text-xs">
            Saved {new Date(entry.keptAt).toLocaleString()}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="qt-button-secondary qt-text-muted px-3 py-1 text-lg leading-none"
        >
          ×
        </button>
      </header>
      <div className="grid max-h-[calc(90vh-9rem)] gap-6 overflow-y-auto px-6 py-5 md:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="relative flex items-start justify-center">
          <img
            src={entry.blobUrl}
            alt={primaryCaption}
            className="max-h-[70vh] w-full rounded-xl object-contain qt-shadow-sm"
          />
          <UncensoredBadge moderation={entry.generationModeration} className="absolute left-2 top-2" />
        </div>
        <div className="space-y-5">
          {entry.generationPromptExcerpt && (
            <Section title="Original prompt">
              <p className="qt-text-small leading-relaxed">{entry.generationPromptExcerpt}</p>
            </Section>
          )}

          {entry.tags.length > 0 && (
            <Section title="Tags">
              <div className="flex flex-wrap gap-1.5">
                {entry.tags.map((t) => (
                  <span key={t} className="qt-badge qt-badge-secondary">{t}</span>
                ))}
              </div>
            </Section>
          )}

          <Section
            title={`Linked in ${entry.linkSummary.count} ${entry.linkSummary.count === 1 ? 'place' : 'places'}`}
          >
            <ul className="space-y-2">
              {entry.linkSummary.linkers.map((linker) => (
                <li
                  key={linker.linkId}
                  className="rounded-lg border qt-border-default/50 qt-bg-muted/40 px-3 py-2 text-sm"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="truncate font-medium qt-text">
                      {linker.linkedBy ?? linker.mountPointName}
                    </span>
                    <span className="qt-badge qt-badge-secondary whitespace-nowrap text-[10px] uppercase">
                      {linker.mountStoreType === 'character' ? 'Vault' : 'Album'}
                    </span>
                  </div>
                  <p className="qt-text-muted mt-1 break-all font-mono text-xs">
                    {linker.relativePath}
                  </p>
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Identity">
            <p className="qt-text-muted break-all font-mono text-[11px]">
              sha256: {entry.sha256}
            </p>
            <p className="qt-text-muted break-all font-mono text-[11px]">
              linkId: {entry.linkId}
            </p>
          </Section>
        </div>
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t qt-border-default/60 px-6 py-4">
        <button
          type="button"
          className="qt-button qt-button-secondary hover:qt-text-destructive"
          onClick={onDelete}
          disabled={deleting}
        >
          {deleting ? 'Removing…' : 'Remove from this album'}
        </button>
        <div className="flex items-center gap-3">
          <button
            type="button"
            className="qt-button-secondary inline-flex items-center gap-2"
            onClick={handleDownload}
            disabled={downloading}
          >
            <Icon name="download" className="h-4 w-4" aria-hidden="true" />
            {downloading ? 'Downloading…' : 'Download'}
          </button>
          <button
            type="button"
            className="qt-button-secondary inline-flex items-center gap-2"
            onClick={handleCopy}
            title="Copy image to clipboard"
          >
            <Icon name="copy" className="h-4 w-4" aria-hidden="true" />
            Copy
          </button>
          {share.canShareFile(entry.fileName, entry.mimeType) && (
            <button
              type="button"
              className="qt-button-secondary inline-flex items-center gap-2"
              onClick={(e) =>
                void share.shareFile(
                  { url: entry.blobUrl, filename: entry.fileName, mimeType: entry.mimeType },
                  e.currentTarget,
                )
              }
            >
              <Icon name="share" className="h-4 w-4" aria-hidden="true" />
              Share…
            </button>
          )}
          <button type="button" className="qt-button-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </footer>
    </BaseModal>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <h3 className="qt-text-muted mb-2 text-[11px] font-semibold uppercase tracking-wider">
        {title}
      </h3>
      <div className="space-y-1">{children}</div>
    </div>
  );
}
