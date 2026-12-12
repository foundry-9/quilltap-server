'use client';

/**
 * "My Photos": the Library browser with `photosView(album)` (refactor 4.17
 * spec 7 §5.10). By default the roll-up of every `photos/` folder outside the
 * character vaults (project stores, Quilltap General, Quilltap Uploads),
 * each picture listed once (`GET /api/v1/photos`); the album selector above
 * the browser narrows it to one store's album instead (a character's vault, a
 * project store, any document store), which the browser shows with its
 * folders and the store browser's ⋮ menu.
 *
 * The selector's albums come from `GET /api/v1/photos?action=albums`.
 */

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { PhotoAlbumKind, PhotoAlbumOption } from '@/lib/photos/photo-album-options';
import { useSubsystemBackgroundStyle } from '@/components/providers/theme-provider';
import { PageTitle } from '@/components/layout/PageTitle';
import { LibraryBrowser } from '@/components/library/LibraryBrowser';
import { photosView } from '@/lib/library/views';

/** Selector value for the operator's own roll-up (no single store). */
const MY_PHOTOS = '';

const ALBUM_GROUP_LABELS: Record<PhotoAlbumKind, string> = {
  character: 'Characters',
  project: 'Projects',
  'document-store': 'Document stores',
  general: 'Quilltap General',
};

export function PhotosView() {
  const [albumId, setAlbumId] = useState<string>(MY_PHOTOS);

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

  const view = useMemo(() => photosView(albumId || null), [albumId]);
  const bgStyle = useSubsystemBackgroundStyle('lantern');

  return (
    <div
      className="qt-page-container qt-text"
      style={bgStyle}
    >
      <header className="flex flex-wrap items-end justify-between gap-6 border-b qt-border-default/60 pb-6">
        <div className="max-w-2xl space-y-2">
          {album ? (
            <h1 className="qt-page-title">
              {album.kind === 'character' ? `${album.name}’s Photos` : album.name}
            </h1>
          ) : (
            <PageTitle kind="photos" className="qt-page-title" />
          )}
          <p className="qt-text-small">
            {album?.kind === 'character'
              ? `The pictures ${album.name} keeps in their own vault — kept photographs and promoted portraits alike.`
              : album
                ? 'The pictures filed in this store’s album.'
                : 'Every image you’ve kept, gathered from each project album, Quilltap General, and your private uploads — listed once and linked to wherever it lives. A character’s own album is a separate cabinet; choose it above to look inside.'}
          </p>
          <label className="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <span className="qt-text-muted">Album</span>
            <select
              className="qt-select w-auto min-w-[14rem]"
              value={albumId}
              onChange={(e) => setAlbumId(e.target.value)}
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
        </div>
        <Link href="/salon" className="qt-link text-sm whitespace-nowrap">
          ← Back to the Salon
        </Link>
      </header>

      <div className="mt-6">
        <LibraryBrowser key={albumId || 'my-photos'} view={view} />
      </div>
    </div>
  );
}
