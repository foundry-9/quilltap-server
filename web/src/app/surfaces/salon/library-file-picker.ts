import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { LibraryEntry } from '@/lib/library/source';
import { characterAlbumView, photosView, projectFilesView, storeView, type LibraryView } from '@/lib/library/views';
import { storeMayBeRead, type StoreReading } from '@/lib/mount-index/capabilities';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectDocumentStores } from '../../data/document-stores';
import { injectProjects } from '../../data/projects';
import { Glyph } from '../../ui/glyph';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { LibraryBrowser } from '../library/library-browser';

interface ProjectRow {
  id: string;
  name: string;
  icon?: string;
  iconSvg?: string | null;
}

interface StoreRow extends StoreReading {
  id: string;
  name: string;
  storeType: 'documents' | 'character';
  isUploadsStore?: boolean;
}

interface AlbumRow {
  name: string;
  kind: string;
  characterId?: string;
  isUserCharacter?: boolean;
  isDefault?: boolean;
}

/** One place files are kept, as its card shows it. */
interface Source {
  id: string;
  icon: string;
  iconSvg?: string | null;
  title: string;
  subtitle?: string;
  /** The name the browser's title gives it. */
  name: string;
  view: LibraryView;
}

/**
 * Attaches a file from anywhere the operator keeps files. First a source is
 * chosen (Quilltap Uploads, the photos of whoever the operator plays, a group's
 * stores, a project, a store), then a file in it. The Librarian's announcement
 * pins it to the chat, so nothing goes in the composer: `attached` asks for the
 * chat to be read again.
 *
 * Mount it with `@if`: each opening starts at the sources.
 */
@Component({
  selector: 'qt-library-file-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, LibraryBrowser, Modal, ModalFooter, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="source() ? 'Browse Files — ' + source()!.name : 'Choose File Source'"
      maxWidth="4xl"
      [dirty]="false"
      [closeOnClickOutside]="!attaching()"
      [closeOnEscape]="!attaching()"
      (closed)="closed.emit()"
    >
      @if (source(); as open) {
        <div class="min-h-[50cqh] relative">
          @if (attaching()) {
            <div class="absolute inset-0 qt-bg-default/50 z-10 flex items-center justify-center">
              <p class="qt-text-secondary">Attaching…</p>
            </div>
          }
          <div class="p-2"><qt-library-browser [view]="open.view" picking scrollList (picked)="attach($event)" /></div>
        </div>
      } @else {
        <div class="space-y-4">
          <section class="space-y-2">
            @for (one of own(); track one.id) {
              <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ $implicit: one }" />
            }
          </section>
          @if (groupSources().length > 0) {
            <section class="space-y-2">
              <h3 class="qt-text-label">Group Files</h3>
              @for (one of groupSources(); track one.id) {
                <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ $implicit: one }" />
              }
            </section>
          }
          @if (groupStores.isLoading()) {
            <p class="qt-text-secondary py-2 text-center text-sm">Loading groups…</p>
          }
          @if (projectSources().length > 0) {
            <section class="space-y-2">
              <h3 class="qt-text-label">Projects</h3>
              @for (one of projectSources(); track one.id) {
                <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ $implicit: one }" />
              }
            </section>
          }
          @if (projects.isLoading()) {
            <p class="qt-text-secondary py-2 text-center text-sm">Loading projects…</p>
          }
          @if (storeSources().length > 0) {
            <section class="space-y-2">
              <h3 class="qt-text-label">Document Stores</h3>
              @for (one of storeSources(); track one.id) {
                <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ $implicit: one }" />
              }
            </section>
          }
          @if (stores.isLoading()) {
            <p class="qt-text-secondary py-2 text-center text-sm">Loading document stores…</p>
          }
        </div>
      }

      <ng-container qtModalFooter>
        <div class="flex" [class]="source() ? 'justify-between' : 'justify-end'">
          @if (source()) {
            <button type="button" class="qt-button qt-button-secondary" [disabled]="attaching()" (click)="source.set(null)">Back</button>
          }
          <button type="button" class="qt-button qt-button-secondary" [disabled]="attaching()" (click)="closed.emit()">Cancel</button>
        </div>
      </ng-container>
    </qt-modal>

    <ng-template #card let-one>
      <button
        type="button"
        class="qt-card w-full text-left p-4 hover:qt-bg-surface-hover transition-colors cursor-pointer flex items-center gap-3"
        (click)="source.set(one)"
      >
        <span class="text-xl inline-flex"><qt-glyph [svg]="one.iconSvg" [emoji]="one.icon" size="inherit" /></span>
        <div>
          <div class="font-medium qt-text">{{ one.title }}</div>
          @if (one.subtitle) {
            <div class="qt-text-muted text-sm">{{ one.subtitle }}</div>
          }
        </div>
      </button>
    </ng-template>
  `,
})
export class LibraryFilePicker {
  readonly chatId = input.required<string>();
  readonly closed = output<void>();
  readonly attached = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly source = signal<Source | null>(null);
  protected readonly attaching = signal(false);

  protected readonly projects = injectProjects<ProjectRow>();
  protected readonly stores = injectDocumentStores<StoreRow>();
  private readonly albums = injectQuery(() => ({
    queryKey: queryKeys.chats.photoAlbums(this.chatId()),
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      (await apiFetch<{ albums?: AlbumRow[] }>(`/api/v1/chats/${this.chatId()}?action=photo-albums`, { signal })).albums ?? [],
  }));
  /** The stores of the groups the operator's characters here belong to. */
  protected readonly groupStores = injectQuery(() => ({
    queryKey: queryKeys.chats.groupStores(this.chatId()),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ stores: StoreRow[] }>(`/api/v1/chats/${this.chatId()}?action=group-stores`, { signal }),
  }));

  protected readonly own = computed<Source[]>(() => {
    const uploads = (this.stores.data() ?? []).find((store) => store.isUploadsStore);
    const mine = (this.albums.data() ?? []).filter((album) => album.kind === 'character' && album.isUserCharacter);
    const persona = mine.find((album) => album.isDefault) ?? mine[0];
    return [
      ...(uploads
        ? [
            {
              id: 'uploads',
              icon: '📁',
              title: 'Quilltap Uploads',
              subtitle: 'Files not assigned to any project',
              name: 'Quilltap Uploads',
              view: storeView(uploads.id),
            },
          ]
        : []),
      {
        id: 'gallery',
        icon: '🖼️',
        title: persona?.name ? `${persona.name}'s Photos` : 'My Gallery',
        subtitle: persona?.name ? `Photos saved to ${persona.name}'s vault` : "Photos you've saved from chats",
        name: 'My Gallery',
        view: persona?.characterId ? characterAlbumView(persona.characterId) : photosView(),
      },
    ];
  });
  protected readonly groupSources = computed(() =>
    (this.groupStores.data()?.stores ?? []).map((store) => this.store(store, '👥', 'Shared with your group')),
  );
  protected readonly projectSources = computed<Source[]>(() =>
    (this.projects.data() ?? []).map((project) => ({
      id: project.id,
      icon: project.icon || '📂',
      iconSvg: project.iconSvg,
      title: project.name,
      name: project.name,
      view: projectFilesView(project.id),
    })),
  );
  /** The database-backed stores that may be read, but for characters' vaults, which are managed on their own pages. */
  protected readonly storeSources = computed(() =>
    (this.stores.data() ?? [])
      .filter((s) => storeMayBeRead(s) && s.mountType === 'database' && s.storeType !== 'character' && !s.isUploadsStore)
      .map((store) => this.store(store, '📚', 'Database-backed store')),
  );

  private store(store: StoreRow, icon: string, subtitle: string): Source {
    return { id: store.id, icon, title: store.name, subtitle, name: store.name, view: storeView(store.id) };
  }

  protected async attach({ mountPointId, relativePath, fileName }: LibraryEntry): Promise<void> {
    if (this.attaching()) return;
    this.attaching.set(true);
    try {
      await apiFetch(`/api/v1/chats/${this.chatId()}/files?action=attach-mount-file`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mountPointId, relativePath }),
      });
      this.toasts.success(`Attached "${fileName}" — the Librarian has noted it`);
      this.attached.emit();
      this.closed.emit();
    } catch (error) {
      const message = apiErrorMessage(error, '');
      console.error('[LibraryFilePicker] Failed to attach store file', {
        chatId: this.chatId(),
        mountPointId,
        relativePath,
        error: message,
      });
      this.toasts.error(message || 'Failed to attach file');
    } finally {
      this.attaching.set(false);
    }
  }
}
