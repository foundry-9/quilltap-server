import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, effect, inject, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { MAX_RECENT_DOCUMENTS } from '@/lib/chat-documents/constants';
import { getErrorMessage } from '@/lib/error-utils';
import type { LibraryEntry } from '@/lib/library/source';
import { storeView } from '@/lib/library/views';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  bucketStores,
  recentActionLabel,
  recentScopeLabel,
  type AccessibleStore,
  type AccessibleStoresResponse,
  type LibraryTarget,
  type MountPoint,
  type RecentDocument,
} from '@/lib/ui/document-mode/picker';

import { CollapsibleCard, CollapsibleCardIcon } from '../../ui/collapsible-card';
import { Icon, type IconName } from '../../ui/icon';
import { Modal } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import type { PickedDocument } from '../../workspace/doors';
import { LibraryBrowser } from '../library/library-browser';

/** One card of stores in the picker's right column. */
interface Shelf {
  id: string;
  title: string;
  description: string;
  icon: IconName;
  stores: readonly AccessibleStore[];
}

/**
 * Choosing a document to open: the port of `DocumentPickerModal`
 * (`components/chat/DocumentPickerModal.tsx`). First the source (a new blank
 * document, the project's or the general library, a recent document, a
 * store), then the store's files, through the Library browser in pick mode.
 *
 * `chatId` scopes it to what the chat can reach, with "Look everywhere" for
 * the rest. Null is the chat-less picker of the rail's Open Document: every
 * store, and no conversation is told of the open.
 *
 * Mount it while it is open: closing it forgets where it was.
 *
 * @example
 * @if (picking()) {
 *   <qt-document-picker-modal [chatId]="chatId()" [projectId]="projectId()" (picked)="open($event)" (closed)="picking.set(false)" />
 * }
 */
@Component({
  selector: 'qt-document-picker-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardIcon, Icon, LibraryBrowser, Modal, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="browsing() ? 'Select File' : 'Open Document'"
      [maxWidth]="browsing() ? 'lg' : '4xl'"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      @if (browsing(); as store) {
        <div class="flex flex-col" style="height: 60cqh">
          <div class="flex items-center gap-2 px-4 py-2 border-b qt-border">
            <button
              type="button"
              class="flex items-center gap-1 text-sm qt-text-secondary hover:qt-text-primary transition-colors"
              (click)="browsing.set(null)"
            >
              <qt-icon name="arrow-left" class="w-4 h-4" />
              Back
            </button>
            <span class="text-sm qt-text-muted">{{ browsingLabel() }}</span>
          </div>
          <div class="flex-1 overflow-y-auto">
            @for (shown of [store]; track shown.id) {
              <div class="p-2">
                <qt-library-browser
                  [view]="view(shown)"
                  picking
                  canOpenStores
                  [footerActions]="newHere"
                  (picked)="pickFile($event, shown)"
                  (storeOpened)="openOtherStore($event)"
                />
              </div>
            }
          </div>
        </div>
      } @else {
        <div class="flex flex-col gap-4 p-4 md:flex-row md:items-start">
          <div class="space-y-3 md:w-72 md:flex-shrink-0">
            <button
              type="button"
              class="w-full flex items-center gap-3 p-4 rounded-lg border border-dashed qt-border hover:qt-bg-surface-hover transition-colors text-left"
              (click)="pick({})"
            >
              <ng-container [ngTemplateOutlet]="source" [ngTemplateOutletContext]="{ icon: 'plus', title: 'New blank document', detail: 'Create an empty Markdown document' }" />
            </button>
            <!-- The chat's project's own store, and Quilltap General; each only where there is one. -->
            @if (projectId() && projectLibrary(); as library) {
              <button
                type="button"
                class="w-full flex items-center gap-3 p-4 rounded-lg border qt-border hover:qt-bg-surface-hover transition-colors text-left"
                (click)="browseLibrary(library)"
              >
                <ng-container [ngTemplateOutlet]="source" [ngTemplateOutletContext]="{ icon: 'folder', title: 'Project library', detail: (projectName() || 'Current project') + ' files' }" />
              </button>
            }
            @if (generalLibrary(); as library) {
              <button
                type="button"
                class="w-full flex items-center gap-3 p-4 rounded-lg border qt-border hover:qt-bg-surface-hover transition-colors text-left"
                (click)="browseLibrary(library)"
              >
                <ng-container [ngTemplateOutlet]="source" [ngTemplateOutletContext]="{ icon: 'scriptorium', title: 'General library', detail: 'Quilltap General, the store every chat shares' }" />
              </button>
            }

            <!-- This chat's first, then the others'. A card opens afresh when its list first has something in it. -->
            @for (some of [recent().length > 0]; track some) {
              <qt-collapsible-card title="Recent" description="Documents you've lately had open" [defaultOpen]="some">
                <qt-icon qtCollapsibleCardIcon name="clock" class="w-5 h-5" />
                <div class="space-y-1">
                  @for (doc of recent(); track doc.id) {
                    <button
                      type="button"
                      class="w-full flex items-center gap-3 px-4 py-3 rounded-lg border qt-border hover:qt-bg-surface-hover transition-colors text-left"
                      (click)="reopen(doc)"
                    >
                      <qt-icon [name]="doc.isActive ? 'file' : 'clock'" class="w-5 h-5 flex-shrink-0 qt-text-secondary" />
                      <div class="flex-1 min-w-0">
                        <div class="font-medium qt-text-primary truncate">{{ doc.displayTitle || doc.filePath }}</div>
                        <div class="text-xs qt-text-secondary">{{ actionLabel(doc) }} &middot; {{ scopeLabel(doc) }}</div>
                      </div>
                    </button>
                  } @empty {
                    <div class="px-3 py-2 text-sm qt-text-muted">No recent documents yet.</div>
                  }
                </div>
              </qt-collapsible-card>
            }
          </div>

          <!-- A gap, not space-y: a card draws no box of its own. -->
          <div class="flex-1 min-w-0 flex flex-col gap-2">
            @if (chatId() !== null) {
              <label class="flex items-start gap-3 px-1 pb-1 cursor-pointer">
                <input type="checkbox" class="qt-checkbox mt-0.5" [checked]="lookEverywhere()" (change)="lookEverywhere.set($any($event.target).checked)" />
                <span>
                  <span class="qt-label">Look everywhere</span>
                  <span class="block text-xs qt-text-secondary">Show every store, not just the ones reachable from this chat</span>
                </span>
              </label>
            }
            @for (shelf of shelves(); track shelf.id) {
              <qt-collapsible-card [title]="shelf.title" [description]="shelf.description" [defaultOpen]="shelf.stores.length > 0">
                <qt-icon qtCollapsibleCardIcon [name]="shelf.icon" class="w-5 h-5" />
                <div class="space-y-0.5">
                  @for (store of shelf.stores; track store.mountPointId) {
                    <button
                      type="button"
                      class="w-full flex items-center gap-3 px-3 py-2 rounded-md hover:qt-bg-surface-hover transition-colors text-left"
                      (click)="browsing.set({ id: store.mountPointId, name: store.name, type: store.mountType })"
                    >
                      <qt-icon name="file" class="w-4 h-4 flex-shrink-0 qt-text-secondary" />
                      <div class="flex-1 min-w-0">
                        <div class="text-sm qt-text-primary font-medium truncate" [title]="store.label">{{ store.label }}</div>
                      </div>
                      <qt-icon name="chevron-right" class="w-3 h-3 flex-shrink-0 qt-text-muted" />
                    </button>
                  } @empty {
                    <div class="px-3 py-2 text-sm qt-text-muted">None available here.</div>
                  }
                </div>
              </qt-collapsible-card>
            }
            @if (stores.isFetching()) {
              <div class="text-center py-2 qt-text-muted text-sm">Loading stores…</div>
            }
          </div>
        </div>
      }
    </qt-modal>

    <ng-template #source let-icon="icon" let-title="title" let-detail="detail">
      <div class="flex-shrink-0 w-10 h-10 rounded-lg flex items-center justify-center qt-bg-muted">
        <qt-icon [name]="icon" class="w-5 h-5 qt-text-secondary" />
      </div>
      <div>
        <div class="font-medium qt-text-primary">{{ title }}</div>
        <div class="text-sm qt-text-secondary">{{ detail }}</div>
      </div>
    </ng-template>
    <ng-template #newHere let-folder>
      <button type="button" class="qt-button-secondary qt-button-sm inline-flex items-center gap-1.5" (click)="newInFolder(folder)">
        <qt-icon name="file-plus" class="w-4 h-4" />
        New document here
      </button>
    </ng-template>
  `,
})
export class DocumentPickerModal {
  /** The chat whose reach scopes the picker; null for the chat-less one. */
  readonly chatId = input.required<string | null>();
  readonly projectId = input<string | null | undefined>(null);
  readonly projectName = input<string | null | undefined>(null);

  readonly picked = output<PickedDocument>();
  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);

  /** The store being browsed; null on the first step. */
  protected readonly browsing = signal<MountPoint | null>(null);
  protected readonly lookEverywhere = signal(false);
  /** The chat-less picker is always everywhere. */
  private readonly everywhere = computed(() => this.chatId() === null || this.lookEverywhere());

  protected readonly scopeLabel = recentScopeLabel;
  protected readonly actionLabel = recentActionLabel;

  // Both are read afresh each time the picker opens; one that fails leaves its shelves empty.
  protected readonly stores = injectQuery(() => {
    const chatId = this.chatId();
    const everywhere = this.lookEverywhere();
    return {
      queryKey: chatId ? queryKeys.chats.accessibleStores(chatId, everywhere) : queryKeys.documents.accessibleStores(),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<AccessibleStoresResponse>(
          chatId ? `/api/v1/chats/${chatId}?action=accessible-stores${everywhere ? '&all=true' : ''}` : '/api/v1/documents?action=accessible-stores',
          { signal },
        ),
      staleTime: 0,
    };
  });
  private readonly recents = injectQuery(() => {
    const chatId = this.chatId();
    return {
      queryKey: chatId ? queryKeys.chats.recentDocuments(chatId) : queryKeys.documents.recentDocuments(),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ documents?: RecentDocument[] }>(
          chatId ? `/api/v1/chats/${chatId}?action=recent-documents` : '/api/v1/documents?action=recent-documents',
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal },
        ),
      staleTime: 0,
    };
  });

  protected readonly projectLibrary = computed(() => this.stores.data()?.projectLibrary ?? null);
  protected readonly generalLibrary = computed(() => this.stores.data()?.generalLibrary ?? null);
  protected readonly recent = computed(() => (this.recents.data()?.documents ?? []).slice(0, MAX_RECENT_DOCUMENTS));

  protected readonly shelves = computed<Shelf[]>(() => {
    const everywhere = this.everywhere();
    const { characterVaults, groupStores, databaseStores, filesystemStores } = bucketStores(this.stores.data()?.stores ?? []);
    // A shelf that gains its first store, or is asked to look further, opens afresh.
    const shelf = (id: string, title: string, description: string, icon: IconName, stores: readonly AccessibleStore[]): Shelf => ({
      id: `${id}-${everywhere}-${stores.length > 0}`,
      title,
      description,
      icon,
      stores,
    });
    return [
      shelf('vaults', 'Character Vaults', everywhere ? 'Every character vault' : 'Vaults of characters in this chat', 'characters', characterVaults),
      ...(groupStores.length > 0 ? [shelf('group', 'Group Files', "Stores shared with characters' groups", 'users', groupStores)] : []),
      shelf(
        'db',
        'Database-backed document stores',
        everywhere ? 'Every store kept inside Quilltap' : 'Project stores kept inside Quilltap',
        'database',
        databaseStores,
      ),
      shelf(
        'fs',
        'Filesystem-backed document stores',
        everywhere ? 'Every store backed by folders on disk' : 'Project stores backed by folders on disk',
        'folder',
        filesystemStores,
      ),
    ];
  });

  protected readonly browsingLabel = computed(() => {
    const store = this.browsing();
    if (store?.id === this.projectLibrary()?.mountPointId) return this.projectName() || 'Project';
    if (store?.id === this.generalLibrary()?.mountPointId) return 'General Library';
    return store?.name || 'Document Store';
  });

  constructor() {
    effect(() => {
      const error = this.stores.error();
      if (error) console.error('[DocumentPickerModal] Failed to fetch accessible stores', { error: getErrorMessage(error) });
    });
  }

  protected view(store: MountPoint) {
    return storeView(store.id);
  }

  protected browseLibrary(library: LibraryTarget): void {
    this.browsing.set({ id: library.mountPointId, name: library.name, type: library.mountType });
  }

  protected pick(document: PickedDocument): void {
    this.picked.emit(document);
    this.closed.emit();
  }

  protected reopen(doc: RecentDocument): void {
    this.pick({ filePath: doc.filePath, scope: doc.scope, mountPoint: doc.mountPoint || undefined });
  }

  /** The store by its id: the open, the recent documents and the tab made from it then outlive a rename of the store. */
  protected pickFile(file: LibraryEntry, store: MountPoint): void {
    this.pick({ filePath: file.relativePath, scope: 'document_store', mountPoint: store.id });
  }

  /** A blank document in the folder being browsed; the server picks its name. */
  protected newInFolder(folder: string): void {
    const store = this.browsing();
    if (store) this.pick({ scope: 'document_store', mountPoint: store.id, targetFolder: folder || undefined });
  }

  /** "Where else this appears", then Go there: browse that store, if this chat can reach it. */
  protected openOtherStore(mountPointId: string): void {
    const store = this.stores.data()?.stores?.find((one) => one.mountPointId === mountPointId);
    const library = [this.projectLibrary(), this.generalLibrary()].find((one) => one?.mountPointId === mountPointId);
    const target = store ?? library;
    if (target) this.browseLibrary(target);
    else this.toasts.error("That store lies beyond this chat's reach. Tick Look everywhere to reach it.");
  }
}
