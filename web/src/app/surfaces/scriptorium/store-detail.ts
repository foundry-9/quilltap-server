import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { ARCHIVED_OWNER_HINT, frozenHint, frozenNotice, type UpdateDocumentStoreData } from '@/lib/library/document-stores';
import { capabilitiesOf } from '@/lib/folder-browser/document-actions';
import { storeView } from '@/lib/library/views';
import { storeIsFrozen, storeMayBeRead } from '@/lib/mount-index/capabilities';
import { formatBytes } from '@/lib/utils/format-bytes';

import { Icon } from '../../ui/icon';
import { onTabActivated } from '../../workspace/workspace-tab';
import { LibraryBrowser } from '../library/library-browser';
import { injectDocumentStoreDetail } from './document-stores-data';
import { EditStoreDialog } from './edit-store-dialog';
import { StoreLeftoversNotice } from './store-leftovers-notice';

/**
 * One store's page: where it is kept, how its scan and embedding stand, its
 * patterns, and its files in the Library browser.
 *
 * Drawn in place of the store list, in the Scriptorium's own tab, so a
 * streaming chat in the other pane goes on. The caller makes a new one for
 * each store.
 */
@Component({
  selector: 'qt-store-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EditStoreDialog, Icon, LibraryBrowser, StoreLeftoversNotice],
  host: { class: 'contents' },
  template: `
    @if (detail.loading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="qt-section-title">Loading document store...</p>
      </div>
    } @else if (detail.store(); as store) {
      <div class="qt-page-container qt-text">
        <div class="mb-6">
          <button
            type="button"
            class="inline-flex items-center gap-1 text-sm qt-text-secondary hover:qt-text mb-4 transition-colors"
            (click)="closed.emit()"
          >
            <qt-icon name="chevron-left" class="w-4 h-4" />
            Back to The Scriptorium
          </button>

          <div class="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div class="flex items-center gap-3">
                <h1 class="qt-page-title">{{ store.name }}</h1>
                @if (frozen()) {
                  <span class="qt-badge-disabled inline-flex items-center" [attr.title]="hint()">Frozen</span>
                }
                @if (store.ownerArchived) {
                  <span class="qt-badge-disabled inline-flex items-center" [attr.title]="archivedHint">Archived</span>
                }
                @if (inDatabase()) {
                  <span class="qt-badge inline-flex items-center">Database-backed</span>
                }
              </div>
              @if (inDatabase()) {
                <p class="mt-1 qt-text-small text-xs italic">Stored encrypted in the mount-index database.</p>
              } @else {
                <p class="mt-1 qt-text-small font-mono text-xs">{{ store.basePath }}</p>
              }
            </div>
            <div class="flex gap-2">
              <button
                type="button"
                class="qt-button-secondary inline-flex items-center gap-1.5"
                [class]="scanBlocked() ? 'opacity-50 cursor-not-allowed' : ''"
                [attr.title]="inDatabase() ? 'Rechunk all documents in this database-backed store' : null"
                [disabled]="scanBlocked()"
                (click)="detail.scanStore()"
              >
                <qt-icon name="refresh" [class]="detail.scanning() ? 'w-4 h-4 animate-spin' : 'w-4 h-4'" />
                {{ detail.scanning() ? 'Scanning...' : inDatabase() ? 'Re-chunk' : 'Scan Now' }}
              </button>
              <button type="button" class="qt-button-secondary inline-flex items-center gap-1.5" (click)="editing.set(true)">
                <qt-icon name="pencil" class="w-4 h-4" />
                Edit
              </button>
            </div>
          </div>
        </div>

        @if (notice(); as said) {
          <p class="qt-alert-warning mb-6">{{ said }}</p>
        }

        @if (hasReadableFolder()) {
          <qt-store-leftovers-notice [storeId]="storeId()" [canRemove]="can().canDelete" [canKeep]="can().canWrite" />
        }

        <div class="grid grid-cols-2 gap-4 mb-8 sm:grid-cols-4">
          <div class="rounded-xl qt-bg-card border qt-border-default p-4">
            <div class="qt-heading-2 qt-text">{{ store.fileCount }}</div>
            <div class="text-xs qt-text-secondary">Indexed Files</div>
          </div>
          <div class="rounded-xl qt-bg-card border qt-border-default p-4">
            <div class="qt-heading-2 qt-text">{{ size() }}</div>
            <div class="text-xs qt-text-secondary">Total Size</div>
          </div>
          <div class="rounded-xl qt-bg-card border qt-border-default p-4">
            <div class="qt-label">{{ lastScanned() }}</div>
            <div class="text-xs qt-text-secondary">Last Scanned</div>
          </div>
          <div class="rounded-xl qt-bg-card border qt-border-default p-4">
            @if (store.chunkCount === 0) {
              <div class="qt-label qt-text-secondary">No chunks</div>
              <div class="text-xs qt-text-secondary">Embedding Status</div>
            } @else {
              <div class="flex items-center gap-1.5">
                @if (store.embeddedChunkCount === store.chunkCount) {
                  <span class="h-2 w-2 rounded-full qt-dot-success"></span>
                  <span class="qt-label qt-text-success">Complete</span>
                } @else {
                  <span class="h-2 w-2 animate-pulse rounded-full qt-dot-warning"></span>
                  <span class="qt-label qt-text-warning">{{ embeddedPercent() }}%</span>
                }
              </div>
              <div class="text-xs qt-text-secondary">{{ store.embeddedChunkCount }}/{{ store.chunkCount }} chunks embedded</div>
            }
          </div>
        </div>

        @if (store.scanStatus === 'error' && store.lastScanError) {
          <div class="mb-6 rounded-xl qt-border-destructive/30 qt-bg-destructive/10 border p-4">
            <h3 class="text-sm font-semibold qt-text-destructive mb-1">Last Scan Error</h3>
            <p class="text-sm qt-text-destructive">{{ store.lastScanError }}</p>
          </div>
        }

        <!-- A database-backed store takes any path, so it has no patterns. -->
        @if (!inDatabase()) {
          <div class="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div class="rounded-xl qt-bg-card border qt-border-default p-4">
              <h3 class="qt-text-secondary uppercase tracking-wider mb-2">Include Patterns</h3>
              <div class="flex flex-wrap gap-1.5">
                @for (pattern of store.includePatterns; track $index) {
                  <span class="inline-flex rounded qt-bg-success/10 qt-text-success px-2 py-0.5 text-xs font-mono">{{ pattern }}</span>
                }
              </div>
            </div>
            <div class="rounded-xl qt-bg-card border qt-border-default p-4">
              <h3 class="qt-text-secondary uppercase tracking-wider mb-2">Exclude Patterns</h3>
              <div class="flex flex-wrap gap-1.5">
                @for (pattern of store.excludePatterns; track $index) {
                  <span class="inline-flex rounded qt-bg-destructive/10 qt-text-destructive px-2 py-0.5 text-xs font-mono">{{ pattern }}</span>
                }
              </div>
            </div>
          </div>
        }

        <div class="border-t qt-border-default/60 pt-6">
          <h2 class="qt-heading-3 mb-4">Files</h2>
          <qt-library-browser [view]="view()" canOpenStores (storeOpened)="storeOpened.emit($event)" />
        </div>

        @if (editing()) {
          <qt-edit-store-dialog [store]="store" (submitted)="save($event)" (closed)="editing.set(false)" />
        }
      </div>
    } @else {
      <div class="flex min-h-screen items-center justify-center">
        <div class="text-center">
          <p class="text-lg qt-text-destructive mb-4">{{ detail.error() || 'Document store not found' }}</p>
          <button type="button" class="qt-button-secondary" (click)="closed.emit()">Back to The Scriptorium</button>
        </div>
      </div>
    }
  `,
})
export class StoreDetail {
  readonly storeId = input.required<string>();
  /** Back to the list. */
  readonly closed = output<void>();
  /** Open another store: the browser's "where else this appears" leads there. */
  readonly storeOpened = output<string>();

  protected readonly detail = injectDocumentStoreDetail(this.storeId);
  protected readonly editing = signal(false);
  protected readonly view = computed(() => storeView(this.storeId()));

  protected readonly inDatabase = computed(() => this.detail.store()?.mountType === 'database');
  /** A folder that Quilltap may look into: what cut-off saves left there is shown. */
  protected readonly hasReadableFolder = computed(() => {
    const store = this.detail.store();
    return !!store && store.mountType !== 'database' && storeMayBeRead(store);
  });
  protected readonly can = computed(() => capabilitiesOf(this.detail.store()));
  protected readonly frozen = computed(() => {
    const store = this.detail.store();
    return !!store && storeIsFrozen(store);
  });
  protected readonly archivedHint = ARCHIVED_OWNER_HINT;
  protected readonly hint = computed(() => {
    const store = this.detail.store();
    return store ? frozenHint(store) : null;
  });
  protected readonly notice = computed(() => {
    const store = this.detail.store();
    return store ? frozenNotice(store) : null;
  });
  protected readonly scanBlocked = computed(() => this.detail.scanning() || this.detail.store()?.scanStatus === 'scanning');
  protected readonly size = computed(() => formatBytes(this.detail.store()?.totalSizeBytes ?? 0));
  protected readonly embeddedPercent = computed(() => {
    const store = this.detail.store();
    return store ? Math.round((store.embeddedChunkCount / store.chunkCount) * 100) : 0;
  });
  protected readonly lastScanned = computed(() => {
    const at = this.detail.store()?.lastScannedAt;
    return at ? new Date(at).toLocaleString() : 'Never';
  });

  constructor() {
    // Coming back to the tab reads the store and its listing again, in place.
    onTabActivated(() => void this.detail.refresh());
  }

  protected async save(data: UpdateDocumentStoreData): Promise<void> {
    if (await this.detail.updateStore(data)) this.editing.set(false);
  }
}
