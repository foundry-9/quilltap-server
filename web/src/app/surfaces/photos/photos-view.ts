import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { photosView } from '@/lib/library/views';
import type { PhotoAlbumKind, PhotoAlbumOption } from '@/lib/photos/photo-album-options.types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { SUBSYSTEM_BACKDROP_REPORTER, injectSubsystemBackgroundStyle } from '../../theme/subsystem-info';
import { PageTitle } from '../../ui/page-title';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { LibraryBrowser } from '../library/library-browser';

const ALBUM_GROUP_LABELS: Record<PhotoAlbumKind, string> = {
  character: 'Characters',
  project: 'Projects',
  'document-store': 'Document stores',
  general: 'Quilltap General',
};

const NO_ALBUMS: PhotoAlbumOption[] = [];

/**
 * The Photos tab: My Photos, the roll-up of every album outside the character
 * vaults, or one store's album chosen above it, in the Library browser. The
 * port of `PhotosView` (`app/photos/PhotosView.tsx`).
 */
@Component({
  selector: 'qt-photos-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LibraryBrowser, PageTitle],
  // The page's picture joins the workspace's one arbitrated backdrop.
  providers: [{ provide: SUBSYSTEM_BACKDROP_REPORTER, useValue: (url: () => string | null) => reportWorkspaceBackdrop(url, () => false) }],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container qt-text" [style]="background()">
      <header class="flex flex-wrap items-end justify-between gap-6 border-b qt-border-default/60 pb-6">
        <div class="max-w-2xl space-y-2">
          @if (album(); as chosen) {
            <h1 class="qt-page-title">{{ chosen.kind === 'character' ? chosen.name + '’s Photos' : chosen.name }}</h1>
          } @else {
            <qt-page-title kind="photos" headingClass="qt-page-title" />
          }
          <p class="qt-text-small">
            @if (album(); as chosen) {
              @if (chosen.kind === 'character') {
                The pictures {{ chosen.name }} keeps in their own vault — kept photographs and promoted portraits alike.
              } @else {
                The pictures filed in this store’s album.
              }
            } @else {
              Every image you’ve kept, gathered from each project album, Quilltap General, and your private uploads — listed once and linked to wherever it lives. A character’s own album is a separate cabinet; choose it above to look inside.
            }
          </p>
          <label class="flex flex-wrap items-center gap-2 pt-1 text-sm">
            <span class="qt-text-muted">Album</span>
            <select #choice class="qt-select w-auto min-w-[14rem]" aria-label="Choose which album to show" (change)="albumId.set(choice.value)">
              <option value="" [selected]="albumId() === ''">My Photos</option>
              @for (group of groups(); track group.kind) {
                <optgroup [label]="group.label">
                  @for (option of group.albums; track option.mountPointId) {
                    <option [value]="option.mountPointId" [selected]="option.mountPointId === albumId()">{{ option.name }}</option>
                  }
                </optgroup>
              }
            </select>
          </label>
        </div>
        <a href="/salon" class="qt-link text-sm whitespace-nowrap">← Back to the Salon</a>
      </header>

      <div class="mt-6">
        @for (view of views(); track view.key) {
          <qt-library-browser [view]="view.view" />
        }
      </div>
    </div>
  `,
})
export class PhotosView {
  /** The album chosen; empty for the roll-up. */
  protected readonly albumId = signal('');
  private readonly albumsQuery = injectQuery(() => ({
    queryKey: queryKeys.photos.albums(),
    queryFn: ({ signal: aborted }: { signal: AbortSignal }) =>
      apiFetch<{ albums: PhotoAlbumOption[] }>('/api/v1/photos?action=albums', { signal: aborted }),
  }));
  private readonly albums = computed(() => this.albumsQuery.data()?.albums ?? NO_ALBUMS);
  protected readonly album = computed(() => this.albums().find((album) => album.mountPointId === this.albumId()) ?? null);
  protected readonly groups = computed(() => {
    const groups = new Map<PhotoAlbumKind, PhotoAlbumOption[]>();
    for (const option of this.albums()) groups.set(option.kind, [...(groups.get(option.kind) ?? []), option]);
    return [...groups].map(([kind, albums]) => ({ kind, label: ALBUM_GROUP_LABELS[kind], albums }));
  });
  /** One browser per album: another album starts afresh. */
  protected readonly views = computed(() => [{ key: this.albumId() || 'my-photos', view: photosView(this.albumId() || null) }]);
  protected readonly background = injectSubsystemBackgroundStyle('lantern');
}
